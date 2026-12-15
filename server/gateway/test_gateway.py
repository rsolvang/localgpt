"""Gateway tests against a mock OpenAI-compatible upstream. Run: python3 -m unittest server/gateway/test_gateway.py"""
import http.client
import json
import os
import socket
import stat
import sys
import tempfile
import threading
import time
import unittest
from types import SimpleNamespace
from unittest.mock import patch
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import gateway  # noqa: E402

UPSTREAM_KEY = "upstream-secret"


class Upstream(BaseHTTPRequestHandler):
    seen: list = []
    cancelled = threading.Event()
    finished = threading.Event()

    def log_message(self, *a):
        pass

    def reply(self, status, body, ctype="application/json"):
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        Upstream.seen.append((self.command, self.path, dict(self.headers)))
        if self.path == "/v1/models":
            if self.headers.get("Authorization") != f"Bearer {UPSTREAM_KEY}":
                return self.reply(401, {"error": {"message": "missing key"}})
            return self.reply(200, {"object": "list", "data": [{"id": "qwen3-8b"}, {"id": "llama3.2"}]})
        if self.path.startswith("/run/abc123/"):
            return self.reply(200, b"<html>view</html>", "text/html")
        self.reply(404, {"error": "not found"})  # no /props, like Ollama or LM Studio

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
        Upstream.seen.append((self.command, self.path, dict(self.headers)))
        if self.path == "/v1/audio/speech":
            return self.reply(200, b"ID3-mp3-bytes", "audio/mpeg")
        if body.get("model") == "missing":
            return self.reply(404, {"error": {"message": "model 'missing' not found"}})
        n, gap = (200, 0.05) if body.get("model") == "slow" else (4, 0.15)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        try:
            for i in range(n):
                self.wfile.write(f'data: {{"choices":[{{"delta":{{"content":"t{i} "}}}}]}}\n\n'.encode())
                self.wfile.flush()
                time.sleep(gap)
            self.wfile.write(b"data: [DONE]\n\n")
            Upstream.finished.set()
        except OSError:
            Upstream.cancelled.set()


def serve(server):
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


class GatewayTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.up = serve(ThreadingHTTPServer(("127.0.0.1", 0), Upstream))
        up_url = f"http://127.0.0.1:{cls.up.server_address[1]}"
        cls.home = Path(tempfile.mkdtemp())
        cls.cfg = {
            "port": 0, "bind": "127.0.0.1", "advertise": "http://100.101.102.103:8765", "trusted_http": False,
            "upstream": {"url": up_url, "key": UPSTREAM_KEY, "label": "Ollama"},
            "services": {"tts": up_url, "browser": up_url},
            "admin_token": "admintoken",
        }
        cls.gw = gateway.Gateway(cls.cfg, home=cls.home)
        cls.server = serve(gateway.make_server(cls.gw, "127.0.0.1", 0))
        cls.port = cls.server.server_address[1]

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.up.shutdown()
        cls.up.server_close()

    def request(self, method, path, body=None, token=None, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        h = dict(headers or {})
        if token:
            h["Authorization"] = f"Bearer {token}"
        if body is not None:
            h["Content-Type"] = "application/json"
        conn.request(method, path, body=json.dumps(body) if body is not None else None, headers=h)
        r = conn.getresponse()
        data = r.read()
        conn.close()
        return r.status, data, r

    def pair(self, name="Pixel"):
        code = self.gw.new_code()
        status, data, _ = self.request("POST", "/localgpt/pair", {"code": code, "name": name})
        self.assertEqual(status, 200, data)
        return code, json.loads(data)

    def test_health_is_public_and_info_needs_auth(self):
        self.assertEqual(self.request("GET", "/localgpt/health")[0], 200)
        self.assertEqual(self.request("GET", "/localgpt/info")[0], 401)
        self.assertEqual(self.request("GET", "/v1/models", token="lgd_nope")[0], 401)

    def test_pairing_is_single_use_and_stores_only_hashes(self):
        code, got = self.pair()
        self.assertTrue(got["token"].startswith("lgd_"))
        self.assertEqual(got["services"], ["browser", "tts"])
        replay = self.request("POST", "/localgpt/pair", {"code": code, "name": "Attacker"})
        self.assertEqual(replay[0], 401)
        # lower case and missing dashes are accepted for hand-typed codes
        code2 = self.gw.new_code()
        self.assertEqual(self.request("POST", "/localgpt/pair", {"code": code2.replace("-", "").lower()})[0], 200)
        stored = (self.home / "devices.json").read_text()
        self.assertNotIn(got["token"], stored)
        self.assertEqual(stat.S_IMODE(os.stat(self.home / "devices.json").st_mode), 0o600)

    def test_expired_code_is_rejected(self):
        code = self.gw.new_code()
        self.gw.codes = {h: 0 for h in self.gw.codes}
        self.assertEqual(self.request("POST", "/localgpt/pair", {"code": code})[0], 401)

    def test_one_client_cannot_exhaust_every_pairing_code(self):
        with patch.dict(self.gw.failed_clients, clear=True):
            code = self.gw.new_code()
            for _ in range(gateway.MAX_CLIENT_FAILURES):
                self.assertEqual(self.request("POST", "/localgpt/pair", {"code": "wrong"})[0], 401)
            self.assertEqual(self.request("POST", "/localgpt/pair", {"code": code})[0], 429)
            self.assertIsNotNone(self.gw.redeem(code, "Other phone", "192.168.1.2"))
            with patch.object(gateway, "now", return_value=gateway.now() + 61):
                self.pair()
        self.gw.failed_clients.clear()

    def test_distributed_guessing_invalidates_outstanding_codes(self):
        code = self.gw.new_code()
        for i in range(gateway.MAX_PAIR_FAILURES):
            self.gw.redeem("wrong", "phone", f"client-{i}")
        self.assertIsNone(self.gw.redeem(code, "phone"))


    def test_models_inject_upstream_key_and_never_forward_device_token(self):
        _, got = self.pair()
        status, data, _ = self.request("GET", "/v1/models", token=got["token"])
        self.assertEqual(status, 200)
        self.assertEqual([m["id"] for m in json.loads(data)["data"]], ["qwen3-8b", "llama3.2"])
        sent = [h for m, p, h in Upstream.seen if p == "/v1/models"][-1]
        self.assertEqual(sent["Authorization"], f"Bearer {UPSTREAM_KEY}")
        self.assertNotIn(got["token"], json.dumps(Upstream.seen))

    def test_missing_props_passes_through_as_404(self):
        _, got = self.pair()
        self.assertEqual(self.request("GET", "/props", token=got["token"])[0], 404)

    def test_streams_incrementally(self):
        _, got = self.pair()
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        start = time.time()
        conn.request("POST", "/v1/chat/completions", body=json.dumps({"model": "m", "stream": True}),
                      headers={"Authorization": f"Bearer {got['token']}", "Content-Type": "application/json"})
        r = conn.getresponse()
        self.assertEqual(r.status, 200)
        self.assertEqual(r.getheader("Content-Type"), "text/event-stream")
        first = r.read1(65536)
        first_at = time.time() - start
        rest = r.read()
        total = time.time() - start
        conn.close()
        self.assertIn(b"t0", first)
        self.assertLess(first_at, 0.3)  # arrived before the upstream finished (4 x 150 ms)
        self.assertGreater(total, 0.5)
        self.assertIn(b"[DONE]", first + rest)

    def test_upstream_errors_keep_status_and_body(self):
        _, got = self.pair()
        status, data, _ = self.request("POST", "/v1/chat/completions", {"model": "missing"}, token=got["token"])
        self.assertEqual(status, 404)
        self.assertEqual(json.loads(data)["error"]["message"], "model 'missing' not found")

    def test_client_hangup_cancels_upstream(self):
        _, got = self.pair()
        Upstream.cancelled.clear()
        s = socket.create_connection(("127.0.0.1", self.port))
        body = json.dumps({"model": "slow"})
        s.sendall((f"POST /v1/chat/completions HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer {got['token']}\r\n"
                   f"Content-Type: application/json\r\nContent-Length: {len(body)}\r\n\r\n{body}").encode())
        self.assertIn(b"200", s.recv(4096))
        s.close()
        self.assertTrue(Upstream.cancelled.wait(3), "upstream kept generating after the phone hung up")

    def test_only_fixed_routes_are_forwarded(self):
        _, got = self.pair()
        t = got["token"]
        self.assertEqual(self.request("GET", "/etc/passwd", token=t)[0], 404)
        self.assertEqual(self.request("GET", "/v1/chat/completions", token=t)[0], 404)  # wrong method
        self.assertEqual(self.request("GET", "/svc/code/health", token=t)[0], 404)  # service not enabled
        self.assertEqual(self.request("GET", "/svc/browser/run/x/..%2f..%2fadmin", token=t)[0], 400)
        self.assertEqual(self.request("GET", "http://example.com/v1/models", token=t)[0], 400)  # absolute-form target: not a proxy
        status, data, r = self.request("POST", "/svc/tts/v1/audio/speech", {"input": "hi"}, token=t)
        self.assertEqual((status, data, r.getheader("Content-Type")), (200, b"ID3-mp3-bytes", "audio/mpeg"))

    def test_browser_view_cookie_is_scoped_to_one_run(self):
        _, got = self.pair()
        status, _, r = self.request("GET", "/svc/browser/run/abc123/view", token=got["token"])
        self.assertEqual(status, 200)
        cookie = r.getheader("Set-Cookie").split(";")[0]
        self.assertIn("Path=/svc/browser/run/abc123/", r.getheader("Set-Cookie"))
        self.assertEqual(self.request("GET", "/svc/browser/run/abc123/live", headers={"Cookie": cookie})[0], 200)
        self.assertEqual(self.request("GET", "/svc/browser/run/other/live", headers={"Cookie": cookie})[0], 401)
        self.assertEqual(self.request("GET", "/svc/browser/run/abc123/events", headers={"Cookie": cookie})[0], 401)

        with patch.object(gateway, "now", return_value=gateway.now() + gateway.VIEW_TTL + 1):
            self.assertEqual(self.request("GET", "/svc/browser/run/abc123/live", headers={"Cookie": cookie})[0], 401)

    def test_revoked_device_loses_access(self):
        _, got = self.pair()
        self.assertEqual(self.request("GET", "/localgpt/info", token=got["token"])[0], 200)
        self.assertEqual(self.request("DELETE", "/localgpt/device", token=got["token"])[0], 200)
        self.assertEqual(self.request("GET", "/localgpt/info", token=got["token"])[0], 401)

    def test_admin_needs_the_admin_token(self):
        self.assertEqual(self.request("POST", "/localgpt/admin/pair", {})[0], 403)
        status, data, _ = self.request("POST", "/localgpt/admin/pair", {"ttl": 120}, headers={"X-Admin-Token": "admintoken"})
        self.assertEqual(status, 200)
        link = json.loads(data)["link"]
        self.assertTrue(link.startswith("localgpt://connect?url=http%3A%2F%2F100.101.102.103%3A8765&code="))
        _, data, _ = self.request("GET", "/localgpt/admin/devices", headers={"X-Admin-Token": "admintoken"})
        self.assertNotIn("token_sha256", data.decode())

    def test_unreachable_upstream_is_a_clear_502(self):
        gw = gateway.Gateway({**self.cfg, "upstream": {"url": "http://127.0.0.1:1", "label": "x"}}, home=self.home)
        srv = serve(gateway.make_server(gw, "127.0.0.1", 0))
        token = gw.redeem(gw.new_code(), "p")["token"]
        conn = http.client.HTTPConnection("127.0.0.1", srv.server_address[1], timeout=5)
        conn.request("GET", "/v1/models", headers={"Authorization": f"Bearer {token}"})
        r = conn.getresponse()
        self.assertEqual(r.status, 502)
        self.assertIn("isn't reachable", json.loads(r.read())["error"]["message"])
        srv.shutdown()
        srv.server_close()

    def test_detects_upstream_and_models(self):
        port = self.up.server_address[1]
        orig = gateway.UPSTREAMS
        gateway.UPSTREAMS = [("Ollama", 1), ("LM Studio", port)]
        try:
            found = gateway.detect_upstreams()
        finally:
            gateway.UPSTREAMS = orig
        self.assertEqual(found, [{"label": "LM Studio", "url": f"http://127.0.0.1:{port}", "models": [], "needs_key": True}])
        self.assertEqual(gateway.list_models(found[0]["url"], UPSTREAM_KEY), ["qwen3-8b", "llama3.2"])


class UrlTest(unittest.TestCase):
    def test_normalize(self):
        self.assertEqual(gateway.normalize_url("http://localhost:1234/v1/"), "http://localhost:1234")
        self.assertEqual(gateway.normalize_url("192.168.1.5:11434"), "http://192.168.1.5:11434")

    def test_plain_http_outside_tailnet_is_flagged(self):
        self.assertTrue(gateway.is_private_http("http://192.168.1.5:8765"))
        self.assertTrue(gateway.is_private_http("http://my-pc.local:8765"))
        self.assertFalse(gateway.is_private_http("http://100.90.1.2:8765"))
        self.assertFalse(gateway.is_private_http("http://box.tail1234.ts.net:8765"))
        self.assertFalse(gateway.is_private_http("https://gpt.example.com"))



class AddressTests(unittest.TestCase):
    def test_advertised_http_binds_the_selected_interface(self):
        for host in ("192.168.1.4", "100.100.101.2", "127.0.0.1"):
            args = SimpleNamespace(advertise=f"http://{host}:8765", port=8765, trust_http=True, bind=None)
            self.assertEqual(gateway.choose_network(args)[0], host)
        args.advertise = "https://proxy.example.org"
        self.assertEqual(gateway.choose_network(args)[0], "127.0.0.1")

    def test_full_endpoint(self):
        for tail in ('/v1/chat/completions/', '/v1/models', '/v1'):
            self.assertEqual(gateway.normalize_url('https://example.org/local' + tail), 'https://example.org/local')

    def test_secrets_do_not_belong_in_urls(self):
        for url in ('https://user:password@host', 'https://host?token=example', 'file:///path'):
            with self.assertRaises(SystemExit):
                gateway.normalize_url(url)


if __name__ == "__main__":
    unittest.main()
