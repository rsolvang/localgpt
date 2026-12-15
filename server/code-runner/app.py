"""Code sandbox for localGPT: the chat model runs Python (a Jupyter kernel per chat, so state persists) and shell commands here."""

import asyncio
import mimetypes
import os
import queue
import re
import secrets
import shutil
import signal
import sys
import time
from pathlib import Path

from fastapi import FastAPI, HTTPException, UploadFile
from fastapi.responses import FileResponse
from jupyter_client.manager import AsyncKernelManager
from pydantic import BaseModel

WORK = Path(os.environ.get("WORK_DIR", "/work"))
KERNEL = os.environ.get("KERNEL_NAME", "sandbox")
RUN_TIMEOUT = float(os.environ.get("RUN_TIMEOUT_S", "120"))
MAX_TIMEOUT = float(os.environ.get("MAX_TIMEOUT_S", "600"))
# an idle kernel keeps its memory; the files outlive it
KERNEL_IDLE = float(os.environ.get("KERNEL_IDLE_S", "1800"))
KEEP_DAYS = float(os.environ.get("KEEP_DAYS", "14"))
MAX_OUTPUT = 512_000
MAX_UPLOAD = 100 * 1024 * 1024
MAX_FILES_LISTED = 40
ANSI = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")
SID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")

SETUP = """
%matplotlib inline
import warnings as _w
_w.filterwarnings("ignore", category=DeprecationWarning)
try:
    import matplotlib as _m
    _m.rcParams["figure.dpi"] = 144
    _m.rcParams["savefig.bbox"] = "tight"
except Exception:
    pass
try:
    import pandas as _pd
    _pd.set_option("display.width", 120)
    _pd.set_option("display.max_columns", 40)
    _pd.set_option("display.max_rows", 60)
except Exception:
    pass
del _w
"""

app = FastAPI()


class Signal:
    """Wakes every waiter on fire(). Take `next()` before reading state, then wait on it, so no fire is missed."""

    def __init__(self):
        self._ev = asyncio.Event()

    def fire(self):
        self._ev.set()
        self._ev = asyncio.Event()

    def next(self):
        return self._ev


def snapshot(root: Path) -> dict[str, tuple[float, int]]:
    """Visible files under `root` (hidden names and caches skipped), path → (mtime, size)."""
    out: dict[str, tuple[float, int]] = {}
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if not d.startswith(".") and d not in ("__pycache__", "node_modules", "venv", ".venv")]
        for f in filenames:
            if f.startswith("."):
                continue
            p = Path(dirpath, f)
            try:
                st = p.stat()
            except OSError:
                continue
            out[str(p.relative_to(root))] = (st.st_mtime, st.st_size)
            if len(out) >= 5000:
                return out
    return out


def file_info(root: Path, rel: str) -> dict:
    p = root / rel
    st = p.stat()
    return {"name": rel, "size": st.st_size, "mime": mimetypes.guess_type(rel)[0] or "application/octet-stream"}


def inside(root: Path, rel: str) -> Path:
    p = (root / rel).resolve()
    if p != root.resolve() and root.resolve() not in p.parents:
        raise HTTPException(400, "bad path")
    return p


class Exec:
    def __init__(self, session: "Session", language: str, code: str, timeout: float):
        self.id = secrets.token_urlsafe(9)
        self.session, self.language, self.code, self.timeout = session, language, code, timeout
        self.status = "queued"  # queued | running | done | error | timeout | stopped
        self.output: list[dict] = []  # {"type": stdout|stderr|result|error, "text"}
        self.size = 0
        self.images: list[dict] = []
        self.files: list[dict] = []
        self.notes: list[str] = []
        self.started = time.time()
        self.ms: int | None = None
        self.version = 0
        self.changed = Signal()
        self.stop = asyncio.Event()
        self.ended_at: float | None = None

    def bump(self):
        self.version += 1
        self.changed.fire()

    def emit(self, kind: str, text: str):
        text = ANSI.sub("", text)
        if not text:
            return
        if self.size >= MAX_OUTPUT:
            return
        if self.size + len(text) > MAX_OUTPUT:
            text = text[: MAX_OUTPUT - self.size] + "\n[output truncated]\n"
        self.size += len(text)
        if self.output and self.output[-1]["type"] == kind:
            self.output[-1]["text"] += text
        else:
            self.output.append({"type": kind, "text": text})
        self.bump()

    def state(self):
        return {
            "id": self.id,
            "version": self.version,
            "status": self.status,
            "language": self.language,
            "output": self.output,
            "images": self.images,
            "files": self.files,
            "notes": self.notes,
            "ms": self.ms,
            "ended": self.ended_at is not None,
        }


class Session:
    def __init__(self, sid: str):
        self.sid = sid
        self.dir = WORK / sid
        self.dir.mkdir(parents=True, exist_ok=True)
        (self.dir / ".out").mkdir(exist_ok=True)
        self.km: AsyncKernelManager | None = None
        self.kc = None
        self.lock = asyncio.Lock()
        self.used = time.monotonic()
        self.had_kernel = False

    def touch(self):
        self.used = time.monotonic()
        try:
            os.utime(self.dir)
        except OSError:
            pass

    async def kernel(self, ex: Exec):
        if self.km is not None and await self.km.is_alive():
            return self.kc
        await self.shutdown()
        if self.had_kernel:
            ex.notes.append("The Python session had ended (idle, out of memory or killed), so it was restarted: variables and imports are gone, files are kept.")
        km = AsyncKernelManager(kernel_name=KERNEL)
        env = {k: v for k, v in os.environ.items() if not k.startswith(("UVICORN", "JPY_"))}
        env.update({"MPLBACKEND": "module://matplotlib_inline.backend_inline", "PYTHONUNBUFFERED": "1"})
        await km.start_kernel(cwd=str(self.dir), env=env)
        kc = km.client()
        kc.start_channels()
        try:
            await kc.wait_for_ready(timeout=60)
        except Exception:
            kc.stop_channels()
            await km.shutdown_kernel(now=True)
            raise
        self.km, self.kc, self.had_kernel = km, kc, True
        await self.run_silent(SETUP)
        return kc

    async def run_silent(self, code: str):
        msg_id = self.kc.execute(code, silent=True, store_history=False)
        end = time.monotonic() + 30
        while time.monotonic() < end:
            try:
                msg = await self.kc.get_iopub_msg(timeout=1)
            except queue.Empty:
                continue
            if msg["parent_header"].get("msg_id") == msg_id and msg["msg_type"] == "status" and msg["content"]["execution_state"] == "idle":
                return

    async def shutdown(self):
        if self.kc is not None:
            try:
                self.kc.stop_channels()
            except Exception:
                pass
        if self.km is not None:
            try:
                await self.km.shutdown_kernel(now=True)
            except Exception:
                pass
        self.km = self.kc = None


sessions: dict[str, Session] = {}
execs: dict[str, Exec] = {}


def session(sid: str) -> Session:
    if not SID.match(sid):
        raise HTTPException(400, "bad session id")
    s = sessions.get(sid)
    if s is None:
        s = sessions[sid] = Session(sid)
    s.touch()
    return s


def save_image(ex: Exec, b64: str, ext: str):
    import base64

    from PIL import Image

    s = ex.session
    name = f".out/{ex.id}-{len(ex.images) + 1}.{ext}"
    p = s.dir / name
    p.write_bytes(base64.b64decode(b64))
    w = h = None
    try:
        with Image.open(p) as im:
            w, h = im.size
    except Exception:
        pass
    ex.images.append({"name": name, "width": w, "height": h})
    ex.bump()


async def run_python(ex: Exec, s: Session):
    kc = await s.kernel(ex)
    msg_id = kc.execute(ex.code, store_history=True, allow_stdin=False)
    deadline = time.monotonic() + ex.timeout
    last_alive = time.monotonic()
    while True:
        if ex.stop.is_set() or time.monotonic() > deadline:
            ex.status = "stopped" if ex.stop.is_set() else "timeout"
            await s.km.interrupt_kernel()
            # the interrupt usually lands within a moment; a kernel stuck in C code gets restarted
            end = time.monotonic() + 5
            idle = False
            while time.monotonic() < end and not idle:
                try:
                    msg = await kc.get_iopub_msg(timeout=0.5)
                except queue.Empty:
                    continue
                if msg["parent_header"].get("msg_id") == msg_id and msg["msg_type"] == "status" and msg["content"]["execution_state"] == "idle":
                    idle = True
            if not idle:
                await s.shutdown()
                ex.notes.append("The Python session didn't respond to the interrupt and was restarted: variables are gone, files are kept.")
            return
        try:
            msg = await kc.get_iopub_msg(timeout=0.5)
        except queue.Empty:
            if time.monotonic() - last_alive > 2:
                last_alive = time.monotonic()
                if not await s.km.is_alive():
                    ex.status = "error"
                    ex.emit("error", "The Python process died (most likely out of memory). Variables are gone; files are kept.\n")
                    await s.shutdown()
                    return
            continue
        if msg["parent_header"].get("msg_id") != msg_id:
            continue
        t, c = msg["msg_type"], msg["content"]
        if t == "stream":
            ex.emit("stderr" if c.get("name") == "stderr" else "stdout", c.get("text", ""))
        elif t in ("execute_result", "display_data"):
            data = c.get("data", {})
            if "image/png" in data:
                save_image(ex, data["image/png"], "png")
            elif "image/jpeg" in data:
                save_image(ex, data["image/jpeg"], "jpg")
            elif "text/plain" in data:
                ex.emit("result", data["text/plain"].rstrip("\n") + "\n")
        elif t == "error":
            ex.status = "error"
            ex.emit("error", "\n".join(c.get("traceback") or [f"{c.get('ename')}: {c.get('evalue')}"]) + "\n")
        elif t == "status" and c.get("execution_state") == "idle":
            if ex.status == "running":
                ex.status = "done"
            return


async def run_shell(ex: Exec, s: Session):
    proc = await asyncio.create_subprocess_exec(
        "bash",
        "-c",
        ex.code,
        cwd=str(s.dir),
        stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
        start_new_session=True,
    )

    async def pump(stream, kind):
        while True:
            chunk = await stream.read(4096)
            if not chunk:
                return
            ex.emit(kind, chunk.decode("utf-8", "replace"))

    pumps = asyncio.gather(pump(proc.stdout, "stdout"), pump(proc.stderr, "stderr"))
    waiter = asyncio.ensure_future(proc.wait())
    stopper = asyncio.ensure_future(ex.stop.wait())
    done, _ = await asyncio.wait({waiter, stopper}, timeout=ex.timeout, return_when=asyncio.FIRST_COMPLETED)
    if waiter not in done:
        ex.status = "stopped" if stopper in done else "timeout"
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        await waiter
    stopper.cancel()
    try:
        await asyncio.wait_for(pumps, 5)
    except asyncio.TimeoutError:
        pass
    if ex.status == "running":
        code = proc.returncode
        ex.status = "done" if code == 0 else "error"
        if code:
            ex.emit("error", f"[exit code {code}]\n")


async def execute(ex: Exec):
    s = ex.session
    async with s.lock:
        if ex.stop.is_set():
            ex.status = "stopped"
        else:
            before = await asyncio.to_thread(snapshot, s.dir)
            ex.status = "running"
            ex.started = time.time()
            ex.bump()
            try:
                await (run_python if ex.language == "python" else run_shell)(ex, s)
            except Exception as e:
                ex.status = "error"
                ex.emit("error", f"The sandbox failed: {e}\n")
            after = await asyncio.to_thread(snapshot, s.dir)
            changed = sorted((k for k, v in after.items() if before.get(k) != v), key=lambda k: -after[k][0])
            ex.files = [file_info(s.dir, k) for k in changed[:MAX_FILES_LISTED]]
            if len(changed) > MAX_FILES_LISTED:
                ex.notes.append(f"{len(changed) - MAX_FILES_LISTED} more files changed.")
            ex.ms = int((time.time() - ex.started) * 1000)
        s.touch()
    ex.ended_at = time.time()
    ex.bump()


class ExecBody(BaseModel):
    code: str
    language: str = "python"
    timeout: float | None = None


@app.get("/health")
async def health():
    return {"ok": True, "python": sys.version.split()[0], "sessions": sum(1 for s in sessions.values() if s.km is not None)}


@app.post("/sessions/{sid}/exec")
async def start_exec(sid: str, body: ExecBody):
    s = session(sid)
    lang = {"py": "python", "python3": "python", "sh": "bash", "shell": "bash"}.get(body.language.lower(), body.language.lower())
    if lang not in ("python", "bash"):
        raise HTTPException(400, "language must be python or bash")
    ex = Exec(s, lang, body.code, min(MAX_TIMEOUT, body.timeout or RUN_TIMEOUT))
    execs[ex.id] = ex
    asyncio.create_task(execute(ex))
    return {"id": ex.id}


@app.get("/exec/{eid}")
async def get_exec(eid: str, since: int = -1, wait: float = 20):
    ex = execs.get(eid)
    if ex is None:
        raise HTTPException(404, "unknown run")
    if ex.version <= since and ex.ended_at is None:
        ev = ex.changed.next()
        try:
            await asyncio.wait_for(ev.wait(), min(wait, 30))
            # let a burst of output gather into one response
            await asyncio.sleep(0.25)
        except asyncio.TimeoutError:
            pass
    return ex.state()


@app.post("/exec/{eid}/stop")
async def stop_exec(eid: str):
    ex = execs.get(eid)
    if ex is None:
        raise HTTPException(404, "unknown run")
    ex.stop.set()
    return {"ok": True}


@app.get("/sessions/{sid}/files")
async def list_files(sid: str):
    s = session(sid)
    snap = await asyncio.to_thread(snapshot, s.dir)
    return [{"name": k, "size": v[1]} for k, v in sorted(snap.items())]


@app.post("/sessions/{sid}/files")
async def upload(sid: str, file: UploadFile):
    s = session(sid)
    name = Path(file.filename or "upload").name.strip() or "upload"
    dest = inside(s.dir, name)
    size = 0
    with dest.open("wb") as f:
        while chunk := await file.read(1 << 20):
            size += len(chunk)
            if size > MAX_UPLOAD:
                f.close()
                dest.unlink(missing_ok=True)
                raise HTTPException(413, "file too large")
            f.write(chunk)
    return {"name": name, "size": size}


@app.get("/sessions/{sid}/files/{rel:path}")
async def download(sid: str, rel: str):
    s = session(sid)
    p = inside(s.dir, rel)
    if not p.is_file():
        raise HTTPException(404, "no such file")
    return FileResponse(p, media_type=mimetypes.guess_type(p.name)[0] or "application/octet-stream", filename=p.name)


@app.delete("/sessions/{sid}")
async def delete_session(sid: str):
    s = session(sid)
    await s.shutdown()
    sessions.pop(sid, None)
    shutil.rmtree(s.dir, ignore_errors=True)
    return {"ok": True}


async def reaper():
    while True:
        await asyncio.sleep(60)
        now = time.monotonic()
        for s in list(sessions.values()):
            if s.km is not None and not s.lock.locked() and now - s.used > KERNEL_IDLE:
                await s.shutdown()
        for eid, ex in list(execs.items()):
            if ex.ended_at and time.time() - ex.ended_at > 3600:
                execs.pop(eid, None)
        cutoff = time.time() - KEEP_DAYS * 86400
        for d in WORK.iterdir() if WORK.exists() else []:
            try:
                if d.is_dir() and d.stat().st_mtime < cutoff and not (d.name in sessions and sessions[d.name].km is not None):
                    sessions.pop(d.name, None)
                    shutil.rmtree(d, ignore_errors=True)
            except OSError:
                pass


@app.on_event("startup")
async def startup():
    WORK.mkdir(parents=True, exist_ok=True)
    asyncio.create_task(reaper())


@app.on_event("shutdown")
async def on_shutdown():
    for s in sessions.values():
        await s.shutdown()
