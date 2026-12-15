#!/usr/bin/env python3
"""localGPT gateway: pairs phones with QR codes and forwards a fixed set of authenticated
routes to the model server (and optional services) already running on this machine.

Python 3.9+ standard library only. `qrcode` is used for terminal QR codes when installed.
Commands: setup, serve, start, stop, status, pair, devices, revoke. See server/gateway/README.md.
"""
from __future__ import annotations

import argparse
import getpass
import hashlib
import hmac
import http.client
import ipaddress
import json
import os
import re
import select
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

VERSION = 1
HOME = Path(os.environ.get("LOCALGPT_HOME", Path.home() / ".localgpt-gateway"))
REPO = Path(__file__).resolve().parents[2]
DEFAULT_PORT = 8765
VIEW_TTL = 3600
PAIR_TTL = 600
MAX_PAIR_FAILURES = 10
MAX_CLIENT_FAILURES = 5
MAX_BODY = 64 * 1024 * 1024
CODE_ALPHABET = "ABCDEFGHJKMNPQRSTVWXYZ23456789"  # no 0/O, 1/I/L, U

# Local OpenAI-compatible servers, probed on 127.0.0.1 in this order.
UPSTREAMS = [("Ollama", 11434), ("llama.cpp", 8080), ("llama.cpp", 8081), ("LM Studio", 1234), ("vLLM", 8000)]

# Every route the gateway forwards. Anything else is a 404: this is not an open proxy.
_ID = r"[A-Za-z0-9_.-]+"
LLM_ROUTES = [("GET", r"/v1/models"), ("POST", r"/v1/chat/completions"), ("GET", r"/props")]
SERVICES = {
    "tts": {
        "label": "Voice synthesis (Kokoro)",
        "port": 8880,
        "health": "/v1/audio/voices",
        "docker": ["docker", "run", "-d", "--name", "localgpt-tts", "--restart", "unless-stopped",
                   "-p", "127.0.0.1:8880:8880", "ghcr.io/remsky/kokoro-fastapi-cpu:latest"],
        "download": "a ~2-3 GB container image that includes the Kokoro voice model",
        "routes": [("POST", r"/v1/audio/speech"), ("GET", r"/v1/audio/voices")],
    },
    "stt": {
        "label": "Transcription (speaches / faster-whisper)",
        "port": 9000,
        "health": "/v1/models",
        "docker": ["docker", "run", "-d", "--name", "localgpt-stt", "--restart", "unless-stopped",
                   "-p", "127.0.0.1:9000:8000", "ghcr.io/speaches-ai/speaches:latest-cpu"],
        "download": "a ~2 GB container image; Whisper weights are fetched by speaches when you first use a model",
        "routes": [("POST", r"/v1/audio/transcriptions"), ("GET", r"/v1/models")],
    },
    "embeddings": {
        "label": "Embeddings for past-chat recall (EmbeddingGemma)",
        "port": 9300,
        "health": "/v1/models",
        "compose": "server/embeddings",
        "needs": "server/embeddings/models/embeddinggemma-300M-Q8_0.gguf",
        "download": "the pinned llama.cpp image (~100 MB); download the 330 MB model yourself first (server/embeddings/README.md)",
        "routes": [("POST", r"/v1/embeddings")],
    },
    "browser": {
        "label": "Browser agent",
        "port": 9100,
        "health": "/health",
        "compose": "server/browser-agent",
        "download": "a ~2 GB image build with Chromium",
        "routes": [("GET", r"/health"), ("POST", r"/run"),
                   ("POST", rf"/run/{_ID}/(takeover|stop|resume|input)"),
                   ("GET", rf"/run/{_ID}(/events|/live|/screenshot\.jpg|/view)?")],
    },
    "code": {
        "label": "Code sandbox (Python and shell in Docker)",
        "port": 9200,
        "health": "/health",
        "compose": "server/code-runner",
        "download": "a ~2 GB image build with the Python data stack",
        "routes": [("GET", r"/health"), ("POST", rf"/sessions/{_ID}/exec"), ("GET", rf"/exec/{_ID}"),
                   ("POST", rf"/exec/{_ID}/stop"), ("GET", rf"/sessions/{_ID}/files"),
                   ("POST", rf"/sessions/{_ID}/files"), ("GET", rf"/sessions/{_ID}/files/.+"),
                   ("DELETE", rf"/sessions/{_ID}")],
    },
}
# The browser's live view is a WebView: its page, image stream and input posts can't carry a bearer
# header, so an authenticated page load sets a cookie scoped to that one run.
VIEW_PATH = re.compile(rf"^/svc/browser/run/({_ID})/(view|live|input)$")
TAILNET = ipaddress.ip_network("100.64.0.0/10")


# ---------- small helpers ----------

def now() -> int:
    return int(time.time())


def sha(s: str) -> str:
    return hashlib.sha256(s.encode()).hexdigest()


def normalize_url(url: str) -> str:
    """Server root without trailing slashes or a trailing /v1, so `/v1/...` routes can be appended."""
    url = url.strip().rstrip("/")
    if url and "://" not in url:
        url = "http://" + url
    if not url:
        return ""
    parsed = urllib.parse.urlsplit(url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname or parsed.username is not None or parsed.query or parsed.fragment:
        raise SystemExit("Use an HTTP or HTTPS server address without credentials, query strings or fragments.")
    return re.sub(r"/v1(?:/models|/chat/completions)?$", "", url, flags=re.I).rstrip("/")


def is_private_http(url: str) -> bool:
    """True for plain HTTP that leaves this machine outside a Tailscale tailnet."""
    u = urllib.parse.urlsplit(url)
    if u.scheme != "http":
        return False
    host = (u.hostname or "").lower()
    if host in ("localhost",) or host.endswith(".ts.net"):
        return False
    try:
        ip = ipaddress.ip_address(host)
        return not (ip.is_loopback or ip in TAILNET)
    except ValueError:
        return True


def write_private(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    tmp = path.with_suffix(".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(data, f, indent=2)
    os.replace(tmp, path)


def read_json(path: Path, default):
    try:
        return json.loads(path.read_text())
    except FileNotFoundError:
        return default


def http_get(url: str, key: str = "", timeout: float = 1.5):
    """(status, parsed JSON or None). Raises OSError when nothing listens."""
    u = urllib.parse.urlsplit(url)
    conn_cls = http.client.HTTPSConnection if u.scheme == "https" else http.client.HTTPConnection
    conn = conn_cls(u.hostname, u.port, timeout=timeout)
    try:
        conn.request("GET", (u.path or "/") + (f"?{u.query}" if u.query else ""),
                     headers={"Authorization": f"Bearer {key}"} if key else {})
        r = conn.getresponse()
        body = r.read(2_000_000)
        try:
            return r.status, json.loads(body)
        except ValueError:
            return r.status, None
    finally:
        conn.close()


def list_models(upstream: str, key: str = "") -> list[str]:
    status, j = http_get(f"{upstream}/v1/models", key, timeout=5)
    if status == 401 or status == 403:
        raise PermissionError("the model server wants an API key (--upstream-key-env)")
    if status != 200 or not isinstance(j, dict):
        raise OSError(f"{upstream}/v1/models answered HTTP {status}")
    if not isinstance(j.get("data"), list):
        raise OSError("Expected a model list at /v1/models")
    return [m["id"] for m in j["data"] if isinstance(m, dict) and m.get("id")]


def detect_upstreams(host: str = "127.0.0.1") -> list[dict]:
    found = []
    for label, port in UPSTREAMS:
        base = f"http://{host}:{port}"
        try:
            status, j = http_get(f"{base}/v1/models", timeout=1)
        except OSError:
            continue
        if status in (401, 403):
            found.append({"label": label, "url": base, "models": [], "needs_key": True})
        elif status == 200 and isinstance(j, dict) and isinstance(j.get("data"), list):
            try:  # llama-server answers /props; label it correctly whatever its port
                if http_get(f"{base}/props", timeout=1)[0] == 200:
                    label = "llama.cpp"
            except OSError:
                pass
            found.append({"label": label, "url": base, "models": [m.get("id", "?") for m in j["data"]]})
    return found


def tailscale_ip() -> str | None:
    exe = shutil.which("tailscale") or (
        "/Applications/Tailscale.app/Contents/MacOS/Tailscale"
        if Path("/Applications/Tailscale.app/Contents/MacOS/Tailscale").exists() else None)
    if not exe:
        return None
    try:
        out = subprocess.run([exe, "ip", "-4"], capture_output=True, text=True, timeout=5).stdout.split()
        return out[0] if out else None
    except (OSError, subprocess.TimeoutExpired):
        return None


def lan_ip() -> str | None:
    # UDP connect picks the outgoing interface without sending a packet.
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("10.254.254.254", 1))
        ip = s.getsockname()[0]
        return None if ip.startswith("127.") else ip
    except OSError:
        return None
    finally:
        s.close()


# ---------- gateway state (owned by the serving process) ----------

class Gateway:
    def __init__(self, config: dict, home: Path = HOME):
        self.config = config
        self.home = home
        self.devices: list[dict] = read_json(home / "devices.json", [])
        self.codes: dict[str, int] = {}  # sha(code) -> expiry
        self.pair_failures = 0
        self.failed_clients: dict[str, tuple[int, int]] = {}
        self.view_secret = os.urandom(32)
        self.lock = threading.Lock()
        self.routes = [(m, re.compile(f"^{p}$"), None) for m, p in LLM_ROUTES]
        for name, url in config.get("services", {}).items():
            for m, p in SERVICES[name]["routes"]:
                self.routes.append((m, re.compile(f"^/svc/{name}{p}$"), name))

    def save_devices(self):
        write_private(self.home / "devices.json", self.devices)

    def new_code(self, ttl: int = PAIR_TTL) -> str:
        raw = "".join(CODE_ALPHABET[b % len(CODE_ALPHABET)] for b in os.urandom(12))
        with self.lock:
            self.codes = {h: exp for h, exp in self.codes.items() if exp > now()}
            self.codes[sha(raw)] = now() + ttl
            self.pair_failures = 0
        return f"{raw[:4]}-{raw[4:8]}-{raw[8:]}"

    def redeem(self, code: str, name: str, client: str = "local") -> dict | None:
        h = sha(re.sub(r"[^A-Z0-9]", "", code.upper()))
        with self.lock:
            ts = now()
            if not self.codes:
                return None
            self.failed_clients = {ip: item for ip, item in self.failed_clients.items() if item[1] > ts}
            count, until = self.failed_clients.get(client, (0, ts + 60))
            if count >= MAX_CLIENT_FAILURES:
                raise BlockingIOError("Too many attempts. Wait a minute before trying again.")
            exp = self.codes.pop(h, 0)  # single use: gone whether or not it was still valid
            if exp <= now():
                self.failed_clients[client] = (count + 1, until)
                self.pair_failures += 1
                if self.pair_failures >= MAX_PAIR_FAILURES:
                    self.codes.clear()  # guessing: invalidate everything outstanding
                return None
            token = "lgd_" + os.urandom(32).hex()
            device = {"id": os.urandom(6).hex(), "name": name[:60] or "Phone", "token_sha256": sha(token),
                      "created": now(), "last_seen": now()}
            self.devices.append(device)
            self.save_devices()
        return {"device_id": device["id"], "token": token}

    def device_for(self, token: str) -> dict | None:
        h = sha(token)
        for d in self.devices:
            if hmac.compare_digest(d["token_sha256"], h):
                d["last_seen"] = now()
                return d
        return None

    def revoke(self, device_id: str) -> bool:
        with self.lock:
            before = len(self.devices)
            self.devices = [d for d in self.devices if d["id"] != device_id]
            if len(self.devices) == before:
                return False
            self.save_devices()
            return True

    def view_cookie(self, device_id: str, rid: str, expiry: int | None = None) -> str:
        if expiry is None:
            expiry = now() + VIEW_TTL
        mac = hmac.new(self.view_secret, f"{device_id}:{rid}:{expiry}".encode(), hashlib.sha256).hexdigest()
        return f"{device_id}.{expiry}.{mac}"

    def device_for_cookie(self, value: str, rid: str) -> dict | None:
        match = re.fullmatch(r"([0-9a-f]{12})\.([0-9]{1,12})\.[0-9a-f]{64}", value)
        if not match:
            return None
        device_id, expiry = match[1], int(match[2])
        if expiry <= now() or not hmac.compare_digest(value, self.view_cookie(device_id, rid, expiry)):
            return None
        return next((d for d in self.devices if d["id"] == device_id), None)

    def info(self) -> dict:
        return {"service": "localgpt-gateway", "version": VERSION,
                "upstream": self.config["upstream"].get("label", "OpenAI-compatible"),
                "services": sorted(self.config.get("services", {}))}

    def link(self, code: str) -> str:
        q = urllib.parse.urlencode({"url": self.config["advertise"], "code": code})
        return f"localgpt://connect?{q}"


class Handler(BaseHTTPRequestHandler):
    timeout = 30
    server_version = "localgpt-gateway"
    gw: Gateway  # set on the subclass made by make_server

    def log_message(self, fmt, *args):  # no request lines with query strings or codes in logs
        pass

    # --- responses ---
    def send_json(self, status: int, body: dict, headers: dict | None = None):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(data)

    def error(self, status: int, message: str):
        self.send_json(status, {"error": {"message": message, "type": "localgpt_gateway"}})

    def read_body(self) -> bytes | None:
        if self.headers.get("Transfer-Encoding", "").lower() == "chunked":
            out = bytearray()
            while True:
                size = int(self.rfile.readline(128).split(b";")[0].strip() or b"0", 16)
                if size < 0 or size > MAX_BODY - len(out):
                    return None
                if size == 0:
                    self.rfile.readline()
                    return bytes(out)
                out += self.rfile.read(size)
                self.rfile.readline()
                if len(out) > MAX_BODY:
                    return None
        n = int(self.headers.get("Content-Length") or 0)
        return None if not 0 <= n <= MAX_BODY else self.rfile.read(n)

    def json_body(self) -> dict:
        try:
            body = json.loads(self.read_body() or b"{}")
            return body if isinstance(body, dict) else {}
        except ValueError:
            return {}

    def bearer(self) -> str:
        auth = self.headers.get("Authorization", "")
        return auth[7:].strip() if auth.lower().startswith("bearer ") else ""

    def is_admin(self) -> bool:
        loopback = ipaddress.ip_address(self.client_address[0]).is_loopback
        token = self.headers.get("X-Admin-Token", "")
        return loopback and bool(token) and hmac.compare_digest(token, self.gw.config["admin_token"])

    # --- dispatch ---
    def do_GET(self):
        self.dispatch("GET")

    def do_POST(self):
        self.dispatch("POST")

    def do_DELETE(self):
        self.dispatch("DELETE")

    def dispatch(self, method: str):
        gw = self.gw
        path, _, query = self.path.partition("?")
        if ".." in urllib.parse.unquote(path) or "//" in path:
            return self.error(400, "Bad path")
        try:
            if path == "/localgpt/health" and method == "GET":
                return self.send_json(200, {"service": "localgpt-gateway", "version": VERSION})
            if path == "/localgpt/pair" and method == "POST":
                body = self.json_body()
                try:
                    got = gw.redeem(str(body.get("code", "")), str(body.get("name", "Phone")), self.client_address[0])
                except BlockingIOError as e:
                    return self.error(429, str(e))
                if not got:
                    return self.error(401, "This pairing code is wrong, expired or already used. Run `./install.sh pair` for a new one.")
                return self.send_json(200, {**got, **gw.info()})
            if path.startswith("/localgpt/admin/"):
                return self.admin(method, path)

            cookie_device = None
            view = VIEW_PATH.match(path)
            token = self.bearer()
            device = gw.device_for(token) if token else None
            if not device and view:
                cookie = self.headers.get("Cookie", "")
                m = re.search(r"(?:^|;\s*)lgv=([^;]+)", cookie)
                cookie_device = m and gw.device_for_cookie(m.group(1), view.group(1))
            if not device and not cookie_device:
                return self.error(401, "This phone isn't paired with the gateway. Pair again in Settings → Connection.")

            if path == "/localgpt/info" and method == "GET":
                return self.send_json(200, gw.info())
            if path == "/localgpt/device" and method == "DELETE":
                gw.revoke(device["id"]) if device else None
                return self.send_json(200, {"ok": True})

            for m, rx, svc in gw.routes:
                if m == method and rx.match(path):
                    break
            else:
                return self.error(404, "Not a gateway route")
            if svc is None:
                base, key, upstream_path = gw.config["upstream"]["url"], gw.config["upstream"].get("key", ""), path
            else:
                base, key, upstream_path = gw.config["services"][svc], "", path[len(f"/svc/{svc}"):]
            extra = {}
            if view and device and view.group(2) == "view":
                secure = "; Secure" if gw.config["advertise"].startswith("https") else ""
                extra["Set-Cookie"] = (f"lgv={gw.view_cookie(device['id'], view.group(1))}; "
                                       f"Path=/svc/browser/run/{view.group(1)}/; Max-Age={VIEW_TTL}; HttpOnly; SameSite=Strict{secure}")
            self.forward(method, base, upstream_path + (f"?{query}" if query else ""), key, extra)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def admin(self, method: str, path: str):
        gw = self.gw
        if not self.is_admin():
            return self.error(403, "Admin routes are for this machine only")
        if path == "/localgpt/admin/pair" and method == "POST":
            ttl = max(60, min(int(self.json_body().get("ttl") or PAIR_TTL), 3600))
            code = gw.new_code(ttl)
            return self.send_json(200, {"code": code, "link": gw.link(code), "url": gw.config["advertise"], "expires_in": ttl})
        if path == "/localgpt/admin/devices" and method == "GET":
            return self.send_json(200, {"devices": [{k: d[k] for k in ("id", "name", "created", "last_seen")} for d in gw.devices]})
        m = re.match(r"^/localgpt/admin/devices/([0-9a-f]+)$", path)
        if m and method == "DELETE":
            return self.send_json(200 if gw.revoke(m.group(1)) else 404, {"ok": True})
        return self.error(404, "Unknown admin route")

    # --- forwarding ---
    def forward(self, method: str, base: str, path: str, key: str, extra_headers: dict):
        body = self.read_body() if method in ("POST", "PUT") else None
        if body is None and method in ("POST", "PUT"):
            return self.error(413, "Request too large")
        u = urllib.parse.urlsplit(base)
        conn_cls = http.client.HTTPSConnection if u.scheme == "https" else http.client.HTTPConnection
        conn = conn_cls(u.hostname, u.port, timeout=600)
        headers = {k: v for k, v in self.headers.items() if k.lower() in ("content-type", "accept", "accept-language")}
        if key:
            headers["Authorization"] = f"Bearer {key}"  # the device token never goes upstream
        done = threading.Event()
        try:
            conn.request(method, (u.path or "") + path, body=body, headers=headers)
            # Cancellation: if the phone hangs up (stop button, lost network), drop the upstream request so the
            # model stops generating, even while it is still silent during prompt processing.
            threading.Thread(target=self.watch_client, args=(conn, done), daemon=True).start()
            resp = conn.getresponse()
        except OSError as e:
            done.set()
            conn.close()
            where = "model server" if base == self.gw.config["upstream"]["url"] else "service"
            return self.error(502, f"The {where} at {base} isn't reachable: {e}")
        try:
            self.send_response(resp.status)
            for k, v in resp.getheaders():
                if k.lower() in ("content-type", "cache-control", "content-disposition", "content-length", "x-accel-buffering"):
                    self.send_header(k, v)
            for k, v in extra_headers.items():
                self.send_header(k, v)
            self.send_header("Connection", "close")
            self.end_headers()
            self.wfile.flush()
            while True:
                chunk = resp.read1(65536)
                if not chunk:
                    break
                self.wfile.write(chunk)
                self.wfile.flush()
        except (OSError, http.client.HTTPException):
            pass  # either side went away; closing below ends the other side too
        finally:
            done.set()
            conn.close()
            self.close_connection = True

    def watch_client(self, conn: http.client.HTTPConnection, done: threading.Event):
        sock = self.connection
        while not done.is_set():
            try:
                ready, _, _ = select.select([sock], [], [], 0.25)
                if ready and not sock.recv(1, socket.MSG_PEEK):
                    if conn.sock:
                        conn.sock.shutdown(socket.SHUT_RDWR)
                    return
            except (OSError, ValueError):
                return


def make_server(gw: Gateway, host: str, port: int) -> ThreadingHTTPServer:
    handler = type("BoundHandler", (Handler,), {"gw": gw})
    family = socket.AF_INET6 if ":" in host else socket.AF_INET
    server_cls = type("Server", (ThreadingHTTPServer,), {"address_family": family, "daemon_threads": True})
    return server_cls((host, port), handler)


# ---------- CLI ----------

def load_config() -> dict:
    cfg = read_json(HOME / "config.json", None)
    if not cfg:
        sys.exit("Not set up yet. Run ./install.sh first.")
    return cfg


def ask(prompt: str, default: str = "") -> str:
    try:
        got = input(f"{prompt}{f' [{default}]' if default else ''}: ").strip()
    except EOFError:
        got = ""
    return got or default


def interactive() -> bool:
    return sys.stdin.isatty()


def choose_upstream(args) -> dict:
    key = os.environ.get(args.upstream_key_env, "") if args.upstream_key_env else ""
    if args.upstream:
        url = normalize_url(args.upstream)
        return {"url": url, "key": key, "label": "Custom", "models": safe_models(url, key)}
    found = detect_upstreams()
    if not found:
        print("No model server found on localhost ports " + ", ".join(str(p) for _, p in UPSTREAMS) + ".")
        if not interactive():
            sys.exit("Start Ollama, llama.cpp, LM Studio or vLLM, or pass --upstream http://host:port")
        url = normalize_url(ask("Model server URL (OpenAI-compatible)"))
        if not url:
            sys.exit("A model server is required.")
        return {"url": url, "key": key, "label": "Custom", "models": safe_models(url, key)}
    for i, f in enumerate(found, 1):
        extra = "needs an API key" if f.get("needs_key") else f"{len(f['models'])} model(s)"
        print(f"  {i}. {f['label']} at {f['url']} ({extra})")
    pick = found[0]
    if len(found) > 1 and interactive():
        pick = found[int(ask("Use which server", "1")) - 1]
    if pick.get("needs_key") and not key and interactive():
        key = getpass.getpass("API key for the model server (hidden): ").strip()
    return {**pick, "key": key, "models": pick["models"] or safe_models(pick["url"], key)}


def safe_models(url: str, key: str) -> list[str]:
    try:
        return list_models(url, key)
    except (OSError, PermissionError) as e:
        print(f"  Warning: couldn't list models at {url}: {e}")
        return []


def choose_network(args) -> tuple[str, str, bool]:
    """(bind host, advertised URL, trusted HTTP)."""
    port = args.port
    if args.advertise:
        url = normalize_url(args.advertise)
        if url.startswith("http://") and is_private_http(url) and not args.trust_http:
            sys.exit("An http:// address outside Tailscale sends chats unencrypted. Use https://, or add --trust-http if this network is yours.")
        parsed = urllib.parse.urlsplit(url)
        host = parsed.hostname
        if parsed.scheme == "https" or host in ("localhost", "10.0.2.2"):
            host = "127.0.0.1"
        if parsed.scheme == "http" and not args.bind and (parsed.port or 80) != port:
            sys.exit(f"Use --port {parsed.port or 80} to match the advertised HTTP address, or set --bind for a proxy.")
        return args.bind or host, url, args.trust_http
    network = args.network
    ts = tailscale_ip()
    if not network:
        if interactive():
            print("How will your phone reach this machine?")
            print(f"  1. Tailscale{f' ({ts}) - encrypted, recommended' if ts else ' (not running here)'}")
            print("  2. Wi-Fi / LAN over plain HTTP - only on a network you trust")
            print("  3. My own HTTPS address (reverse proxy or tunnel to this port)")
            network = {"1": "tailscale", "2": "lan", "3": "https"}.get(ask("Choose", "1" if ts else "2"), "tailscale")
        else:
            network = "tailscale" if ts else ""
            if not network:
                sys.exit("Pass --network lan --trust-http, --network tailscale, or --advertise https://your.domain")
    if network == "tailscale":
        if not ts:
            sys.exit("Tailscale isn't running on this machine (`tailscale ip -4` gave nothing).")
        return ts, f"http://{ts}:{port}", False
    if network == "lan":
        ip = lan_ip()
        if not ip:
            sys.exit("Couldn't find this machine's Wi-Fi/LAN address.")
        trusted = args.trust_http
        if not trusted and interactive():
            print("Plain HTTP on Wi-Fi: anyone on this network can read your chats and the device token.")
            trusted = ask("Is this a network you trust? (yes/no)", "no").lower() in ("y", "yes")
        if not trusted:
            sys.exit("Not trusted. Use Tailscale or an HTTPS address, or add --trust-http.")
        return ip, f"http://{ip}:{port}", True
    url = normalize_url(args.advertise or ask("Your HTTPS address (it should forward to 127.0.0.1:%d)" % port))
    if not url.startswith("https://"):
        sys.exit("The custom address must start with https://")
    return "127.0.0.1", url, False


def setup_services(args, upstream: dict) -> dict:
    chosen: list[str] = [s for s in (args.services or "").split(",") if s and s != "none"]
    explicit = dict(kv.split("=", 1) for kv in args.service_url or [])
    for name in [*chosen, *explicit]:
        if name not in SERVICES:
            sys.exit(f"Unknown service '{name}'. Choose from: {', '.join(SERVICES)}")
    if args.services is None and not explicit and interactive():
        print("Optional services (all off unless you pick them; each stays private behind the gateway):")
        for i, (name, s) in enumerate(SERVICES.items(), 1):
            print(f"  {i}. {name:<10} {s['label']}")
        picks = ask("Numbers to enable, comma separated, or Enter for none")
        names = list(SERVICES)
        chosen = [names[int(p) - 1] for p in picks.replace(" ", "").split(",") if p.isdigit() and 0 < int(p) <= len(names)]
    out = {name: normalize_url(url) for name, url in explicit.items()}
    for name in chosen:
        if name in out:
            continue
        s = SERVICES[name]
        url = f"http://127.0.0.1:{s['port']}"
        if service_up(url, s["health"]):
            print(f"  {name}: already running at {url}")
            out[name] = url
            continue
        if launch_service(name, s, upstream, args.yes):
            out[name] = url
    return out


def service_up(url: str, health: str) -> bool:
    try:
        return http_get(url + health, timeout=1)[0] < 500
    except OSError:
        return False


def launch_service(name: str, s: dict, upstream: dict, yes: bool) -> bool:
    if not shutil.which("docker"):
        print(f"  {name}: Docker isn't installed, so it can't be started here. Start it on 127.0.0.1:{s['port']}, then rerun ./install.sh.")
        return False
    if s.get("needs") and not (REPO / s["needs"]).exists():
        print(f"  {name}: missing {s['needs']}. See {s['compose']}/README.md, then rerun ./install.sh.")
        return False
    print(f"  {name}: starting it downloads {s['download']}.")
    if not yes and not (interactive() and ask("  Download and start it now? (yes/no)", "no").lower() in ("y", "yes")):
        print(f"  {name}: skipped.")
        return False
    env = {**os.environ, "LLM_URL": upstream["url"]}
    cmd = s.get("docker") or ["docker", "compose", "up", "-d", "--build"]
    cwd = REPO / s["compose"] if s.get("compose") else None
    if subprocess.run(cmd, cwd=cwd, env=env).returncode != 0:
        print(f"  {name}: Docker failed; leaving it off.")
        return False
    print(f"  {name}: started on 127.0.0.1:{s['port']} (it may take a minute to answer).")
    return True


def cmd_setup(args):
    print("localGPT gateway setup")
    upstream = choose_upstream(args)
    models = upstream.pop("models", [])
    upstream.pop("needs_key", None)
    print(f"Model server: {upstream['url']}" + (f" · models: {', '.join(models[:8])}" if models else ""))
    bind, advertise, trusted = choose_network(args)
    old = read_json(HOME / "config.json", {}) or {}
    cfg = {
        "port": args.port, "bind": bind, "advertise": advertise, "trusted_http": trusted,
        "upstream": upstream, "services": setup_services(args, upstream),
        "admin_token": old.get("admin_token") or os.urandom(24).hex(),
    }
    write_private(HOME / "config.json", cfg)
    print(f"Saved {HOME / 'config.json'} · phone address {advertise}")


def cmd_serve(args):
    cfg = load_config()
    if is_private_http(cfg["advertise"]) and not cfg.get("trusted_http"):
        sys.exit("Refusing plain HTTP outside Tailscale without --trust-http. Rerun ./install.sh.")
    gw = Gateway(cfg)
    servers = [make_server(gw, cfg["bind"], cfg["port"])]
    if cfg["bind"] not in ("127.0.0.1", "0.0.0.0", "::"):
        servers.append(make_server(gw, "127.0.0.1", cfg["port"]))  # admin commands talk to loopback
    for s in servers[1:]:
        threading.Thread(target=s.serve_forever, daemon=True).start()
    print(f"localGPT gateway on {cfg['bind']}:{cfg['port']} → {cfg['upstream']['url']}"
          f" · services: {', '.join(cfg.get('services') or ['none'])}", flush=True)
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    servers[0].serve_forever()


def admin_call(method: str, path: str, body: dict | None = None) -> dict:
    cfg = load_config()
    conn = http.client.HTTPConnection("127.0.0.1", cfg["port"], timeout=5)
    try:
        conn.request(method, path, body=json.dumps(body or {}), headers={"X-Admin-Token": cfg["admin_token"], "Content-Type": "application/json"})
        r = conn.getresponse()
        data = json.loads(r.read() or b"{}")
    except OSError:
        sys.exit("The gateway isn't running. Start it with ./install.sh or `gateway.py start`.")
    finally:
        conn.close()
    if r.status >= 400:
        sys.exit(data.get("error", {}).get("message", f"HTTP {r.status}"))
    return data


def print_qr(text: str) -> None:
    try:
        import qrcode  # optional, installed into the gateway venv by install.sh
        qr = qrcode.QRCode(border=2)
        qr.add_data(text)
        qr.print_ascii(invert=True)
        return
    except ImportError:
        pass
    if shutil.which("qrencode"):
        subprocess.run(["qrencode", "-t", "ANSIUTF8", "-m", "2", text])
        return
    print("(No QR library found: paste the link below into the app instead.)")


def cmd_pair(args):
    got = admin_call("POST", "/localgpt/admin/pair", {"ttl": args.ttl})
    print("\nScan with localGPT on your phone (Connect → Scan QR):\n")
    print_qr(got["link"])
    print(f"\nOr paste this link in the app:\n  {got['link']}")
    print(f"Or type it by hand:  address {got['url']}  ·  code {got['code']}")
    print(f"The code works once and expires in {got['expires_in'] // 60} minutes.\n")


def cmd_devices(args):
    devices = admin_call("GET", "/localgpt/admin/devices")["devices"]
    if not devices:
        print("No paired devices.")
    for d in devices:
        seen = time.strftime("%Y-%m-%d %H:%M", time.localtime(d["last_seen"]))
        print(f"{d['id']}  {d['name']:<24} last seen {seen}")


def cmd_revoke(args):
    admin_call("DELETE", f"/localgpt/admin/devices/{args.id}")
    print(f"Revoked {args.id}. That phone can no longer connect.")


def pid_alive() -> int | None:
    try:
        pid = int((HOME / "gateway.pid").read_text())
        if pid <= 1:
            return None
        # A stale pid file after reboot must never stop another application.
        command = subprocess.run(["ps", "-p", str(pid), "-o", "command="], capture_output=True, text=True)
        if not command.stdout.strip().endswith(f" {Path(__file__).resolve()} serve"):
            return None
        os.kill(pid, 0)
        return pid
    except (OSError, ValueError):
        return None


def cmd_stop(args):
    pid = pid_alive()
    if pid:
        os.kill(pid, signal.SIGTERM)
        for _ in range(50):
            if not pid_alive():
                break
            time.sleep(0.1)
        print("Gateway stopped.")
    (HOME / "gateway.pid").unlink(missing_ok=True)


def cmd_start(args):
    cfg = load_config()
    cmd_stop(args)
    log = os.fdopen(os.open(HOME / "gateway.log", os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600), "ab")
    p = subprocess.Popen([sys.executable, str(Path(__file__).resolve()), "serve"], stdout=log, stderr=log,
                         stdin=subprocess.DEVNULL, start_new_session=True)
    (HOME / "gateway.pid").write_text(str(p.pid))
    for _ in range(50):
        try:
            if http_get(f"http://127.0.0.1:{cfg['port']}/localgpt/health", timeout=0.5)[0] == 200:
                print(f"Gateway running (pid {p.pid}) · logs: {HOME / 'gateway.log'}")
                return
        except OSError:
            pass
        if p.poll() is not None:
            break
        time.sleep(0.1)
    sys.exit(f"The gateway didn't start. See {HOME / 'gateway.log'}")


def cmd_status(args):
    cfg = load_config()
    pid = pid_alive()
    print(f"Gateway: {'running (pid %d)' % pid if pid else 'stopped'} · phone address {cfg['advertise']}")
    print(f"Model server: {cfg['upstream']['url']} · services: {', '.join(cfg.get('services') or ['none'])}")


def main(argv=None):
    p = argparse.ArgumentParser(prog="gateway.py", description=__doc__.split("\n")[0])
    sub = p.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("setup", help="detect the model server and write the config")
    s.add_argument("--upstream", help="OpenAI-compatible server, e.g. http://127.0.0.1:11434 (default: detect)")
    s.add_argument("--upstream-key-env", metavar="VAR", help="environment variable holding the upstream API key")
    s.add_argument("--network", choices=["tailscale", "lan", "https"])
    s.add_argument("--advertise", help="address the phone uses, e.g. https://gpt.example.com")
    s.add_argument("--bind", help="listen address (default depends on --network)")
    s.add_argument("--port", type=int, default=DEFAULT_PORT)
    s.add_argument("--trust-http", action="store_true", help="allow plain HTTP on a network you trust")
    s.add_argument("--services", help=f"comma list of optional services: {','.join(SERVICES)} (default: none)")
    s.add_argument("--service-url", action="append", metavar="NAME=URL", help="use an already running service")
    s.add_argument("--yes", action="store_true", help="agree to the container downloads the chosen services need")
    s.set_defaults(fn=cmd_setup)
    for name, fn, help_ in [("serve", cmd_serve, "run in the foreground"), ("start", cmd_start, "run in the background"),
                            ("stop", cmd_stop, "stop the background gateway"), ("status", cmd_status, "show the config"),
                            ("devices", cmd_devices, "list paired phones")]:
        sub.add_parser(name, help=help_).set_defaults(fn=fn)
    s = sub.add_parser("pair", help="show a single-use pairing QR code")
    s.add_argument("--ttl", type=int, default=PAIR_TTL, help="seconds the code stays valid (60-3600)")
    s.set_defaults(fn=cmd_pair)
    s = sub.add_parser("revoke", help="unpair a phone")
    s.add_argument("id")
    s.set_defaults(fn=cmd_revoke)
    args = p.parse_args(argv)
    args.fn(args)


if __name__ == "__main__":
    main()
