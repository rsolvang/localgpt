"""Browser agent for localGPT: the vision model on llama-server drives a real Chrome; the phone watches and can take over."""

import asyncio
import base64
import io
import json
import os
import re
import secrets
import time
from urllib.parse import urlparse

import httpx
from fastapi import FastAPI, HTTPException
from fastapi.responses import HTMLResponse, Response, StreamingResponse
from patchright.async_api import async_playwright
from PIL import Image, ImageDraw, ImageFont
from pydantic import BaseModel

LLM_URL = os.environ.get("LLM_URL", "http://127.0.0.1:11434").rstrip("/")
PROFILE = os.environ.get("PROFILE_DIR", "/data/profile")
MAX_STEPS = int(os.environ.get("MAX_STEPS", "40"))
RUN_TIMEOUT = float(os.environ.get("RUN_TIMEOUT_S", "600"))
PAUSE_TIMEOUT = float(os.environ.get("PAUSE_TIMEOUT_S", "300"))
# software WebGL keeps rendering a page's animations on the CPU, even with no one watching
IDLE_CLOSE = float(os.environ.get("IDLE_CLOSE_S", "120"))
THINK = os.environ.get("THINK") == "1"
BLOCKED = {d.strip().lower() for d in os.environ.get("BLOCKED_DOMAINS", "").split(",") if d.strip()}
# a desktop window, so sites serve their full desktop layouts (the phone's live view fits it to width and zooms);
# no viewport or UA emulation: the real desktop Chrome, mouse only. WINDOW * SCALE must fit the Xvfb screen (1280x2200)
WINDOW = tuple(int(v) for v in os.environ.get("WINDOW", "1280,900").split(","))
SCALE = float(os.environ.get("SCALE", "1"))
# image tokens grow with pixels: the model's screenshots are narrowed to this (ids and the 0-1000 grid don't care)
MODEL_WIDTH = int(os.environ.get("MODEL_WIDTH", "1024"))
KEEP_SHOTS = 2
FPS = 5

SYSTEM = """You control a Chrome browser to complete the user's task. After each action you get a screenshot of the page.
Things you can act on have numbered boxes in the screenshot, listed under it as [number] with their text and field values. Act on them by id.
Use x/y only for something without a number: a 0-1000 grid over the screenshot, x from 0 (left edge) to 1000 (right edge), y from 0 (top) to 1000 (bottom).
- One action per turn, based on the newest screenshot. Each action's result says what it actually hit or changed; trust it over the picture. If an action changed nothing, don't repeat it as is: try another way.
- type into a field by its id: it replaces the field's text. Dropdown lists take one of their options as the text. To fill several fields at once, use fill.
- Fields that suggest as you type rarely match your text exactly: click the closest suggestion. If none fits, type a shorter query instead of scrolling the list.
- To look for something on the page, use find rather than scrolling: it searches the parts out of view too.
- Use goto with a direct URL when you know one (for example a search results URL).
- Call ask_user, and wait, before logging in, entering passwords or personal details, paying or buying, sending messages, posting, or deleting anything, and when a CAPTCHA or bot check appears. Never try to solve a CAPTCHA.
- Whenever the user has to do something on the page (log in, type something, pick an option), call ask_user, never done: done closes the browser, so they could no longer act. After they hand back, continue the task.
- Call done only when nothing is left to do in the browser: the task is complete, or clearly impossible. The answer holds the facts the user asked for, short and specific."""


def tool(name: str, desc: str, props: dict, required: list[str]):
    return {"type": "function", "function": {"name": name, "description": desc, "parameters": {"type": "object", "properties": props, "required": required}}}


INTENT = {"intent": {"type": "string", "description": "What this action is for, in a few words, shown to the user (e.g. 'Open the search box')"}}
XY = {"x": {"type": "number", "description": "0-1000, left to right"}, "y": {"type": "number", "description": "0-1000, top to bottom"}}
ID = {"id": {"type": "integer", "description": "The element's number in the screenshot"}}
DONE = tool(
    "done",
    "Finish the task, close the browser and report the result. If the user still has to do anything on the page, call ask_user instead.",
    {"answer": {"type": "string", "description": "The result: what you found or did, with the key facts"}},
    ["answer"],
)
TOOLS = [
    tool("click", "Click an element by id, or a point by x/y.", {**ID, **XY, **INTENT}, ["intent"]),
    tool("type", "Type into a field by id (or into the focused field), replacing its text. For a dropdown list, give one of its options.", {**ID, "text": {"type": "string"}, "enter": {"type": "boolean", "description": "press Enter after typing"}, **INTENT}, ["text", "intent"]),
    tool(
        "fill",
        "Fill several fields in one go, in order. Fields whose suggestions must be picked (addresses, places) are better done one by one with type. Checkboxes and radio buttons: click them.",
        {"fields": {"type": "array", "items": {"type": "object", "properties": {"id": {"type": "integer"}, "value": {"type": "string"}}, "required": ["id", "value"]}}, **INTENT},
        ["fields", "intent"],
    ),
    tool("find", "Search the page's text, including parts out of view, and scroll to a match.", {"text": {"type": "string"}, "n": {"type": "integer", "description": "Which match to scroll to, from 1"}, **INTENT}, ["text", "intent"]),
    tool(
        "scroll",
        "Scroll the page, or the list or panel at an element or point; top and bottom jump to the page's ends. To look for something, use find instead.",
        {"direction": {"type": "string", "enum": ["up", "down", "top", "bottom"]}, **ID, **XY, **INTENT},
        ["direction", "intent"],
    ),
    tool("key", "Press a key or shortcut, e.g. Enter, Escape, Tab, PageDown, Control+A.", {"key": {"type": "string"}, **INTENT}, ["key", "intent"]),
    tool("goto", "Open a URL.", {"url": {"type": "string"}, **INTENT}, ["url", "intent"]),
    tool("back", "Go back to the previous page.", INTENT, ["intent"]),
    tool("wait", "Wait 2 seconds for the page to load or change.", INTENT, ["intent"]),
    tool("ask_user", "Pause and hand the browser to the user (login, payment, sending, personal details, CAPTCHA). Continues when they are done.", {"reason": {"type": "string", "description": "What the user needs to do, one short sentence"}}, ["reason"]),
    DONE,
]


class Fail(Exception):
    pass


class Signal:
    """Wakes every waiter on fire(). Take `next()` before reading state, then wait on it, so no fire is missed."""

    def __init__(self):
        self._ev = asyncio.Event()

    def fire(self):
        self._ev.set()
        self._ev = asyncio.Event()

    def next(self):
        return self._ev


async def wait(ev: asyncio.Event, timeout: float):
    try:
        await asyncio.wait_for(ev.wait(), timeout)
    except asyncio.TimeoutError:
        pass


class Run:
    def __init__(self, task: str, url: str | None):
        self.id = secrets.token_urlsafe(9)
        self.task, self.start_url = task, url
        self.status = "running"  # running | needs_user | done | stopped | error
        self.reason: str | None = None
        self.answer: str | None = None
        self.error: str | None = None
        self.steps: list[dict] = []
        self.url = ""
        self.vw, self.vh = WINDOW[0], WINDOW[1] - 143  # Chrome's toolbar; replaced by the measured size at the first screenshot
        self.frame: bytes | None = None
        self.shot: bytes | None = None
        self.marks: list[list[int]] = []  # [x, y, w, h] of each numbered element in the model's newest screenshot
        self.mark_lines: list[str] = []
        self.mark_refs: list[tuple] = []  # (frame, its own index, frame x, frame y) per numbered element
        self.changed, self.frames = Signal(), Signal()
        self.resume = asyncio.Event()
        self.started = time.monotonic()
        self.paused_s = 0.0
        self.handle: asyncio.Task | None = None
        self.manual = False  # the user driving a finished run's page, no model

    @property
    def active(self):
        return self.handle is not None and not self.handle.done()

    @property
    def over(self):
        return self.status in ("done", "stopped", "error")

    def state(self):
        return {"id": self.id, "task": self.task, "manual": self.manual, "status": self.status, "reason": self.reason, "url": self.url, "steps": self.steps, "answer": self.answer, "error": self.error, "width": self.vw, "height": self.vh}

    def set(self, **kw):
        for k, v in kw.items():
            setattr(self, k, v)
        self.changed.fire()

    def pause(self, reason: str):
        self.resume.clear()
        self.set(status="needs_user", reason=reason)

    async def wait_resume(self):
        t = time.monotonic()
        try:
            await asyncio.wait_for(self.resume.wait(), PAUSE_TIMEOUT)
        except asyncio.TimeoutError:
            raise Fail("Waited too long for you to continue")
        finally:
            self.paused_s += time.monotonic() - t
        self.set(status="running", reason=None)


runs: dict[str, Run] = {}
http = httpx.AsyncClient(timeout=httpx.Timeout(240, connect=10))


def blocked(url: str):
    host = (urlparse(url).hostname or "").lower()
    return any(host == d or host.endswith("." + d) for d in BLOCKED)


class Browser:
    """One Chrome with one persistent profile (cookies such as Cloudflare clearance carry over), closed once no run has used it for IDLE_CLOSE."""

    def __init__(self):
        self.pw = None
        self.ctx = None
        self.lock = asyncio.Lock()
        self.idle_gen = 0

    def close_later(self):
        self.idle_gen += 1
        asyncio.create_task(self._close_if_idle(self.idle_gen))

    async def _close_if_idle(self, gen: int):
        await asyncio.sleep(IDLE_CLOSE)
        async with self.lock:
            if gen != self.idle_gen or self.ctx is None or any(r.active for r in runs.values()):
                return
            ctx, self.ctx = self.ctx, None
            inflight.clear()
            try:
                await ctx.close()
            except Exception:
                pass

    async def page(self):
        async with self.lock:
            if self.ctx is None:
                self.pw = self.pw or await async_playwright().start()
                self.ctx = await self.pw.chromium.launch_persistent_context(
                    PROFILE,
                    channel="chrome",
                    headless=False,
                    no_viewport=True,
                    accept_downloads=False,
                    # no GPU on the virtual display: software WebGL, since a browser without WebGL stands out more
                    args=[
                        f"--window-size={WINDOW[0]},{WINDOW[1]}",
                        "--window-position=0,0",
                        f"--force-device-scale-factor={SCALE}",
                        "--use-angle=swiftshader",
                        "--enable-unsafe-swiftshader",
                    ],
                )
                self.ctx.on("close", lambda _: setattr(self, "ctx", None))
                self.ctx.on("page", lambda p: asyncio.create_task(self._popup(p)))
                if BLOCKED:
                    await self.ctx.route("**/*", self._guard)
            pages = self.ctx.pages
            page = pages[0] if pages else await self.ctx.new_page()
            for p in pages[1:]:
                await p.close()
            watch(page)
            return page

    async def _guard(self, route):
        if route.request.is_navigation_request() and blocked(route.request.url):
            await route.abort("blockedbyclient")
        else:
            await route.continue_()

    async def _popup(self, p):
        # keep the agent (and the stream) on one tab: open popups in the main tab instead
        main = self.ctx.pages[0] if self.ctx and self.ctx.pages else None
        if main is None or p is main:
            return
        try:
            await p.wait_for_load_state("commit", timeout=5000)
        except Exception:
            pass
        url = p.url
        await p.close()
        if url.startswith("http"):
            await main.goto(url, wait_until="domcontentloaded")


browser = Browser()
app = FastAPI()


async def start_cast(run: Run, page):
    cdp = await page.context.new_cdp_session(page)

    async def on_frame(p):
        run.frame = base64.b64decode(p["data"])
        run.frames.fire()
        try:
            await cdp.send("Page.screencastFrameAck", {"sessionId": p["sessionId"]})
        except Exception:
            pass

    cdp.on("Page.screencastFrame", lambda p: asyncio.create_task(on_frame(p)))
    # quality for reading text once the phone zooms in
    await cdp.send("Page.startScreencast", {"format": "jpeg", "quality": 70, "maxWidth": int(WINDOW[0] * SCALE), "maxHeight": int(WINDOW[1] * SCALE)})
    return cdp


async def snap(run: Run, page) -> bytes:
    for attempt in range(4):
        try:
            run.vw, run.vh = await page.evaluate("[innerWidth, innerHeight]")
            shot = await page.screenshot(type="jpeg", quality=70, scale="css", timeout=15000)
            break
        except Exception:
            # a click can start a navigation after the page looked settled
            if attempt == 3:
                raise
            await settle(page)
    run.shot, run.url = shot, page.url
    if run.frame is None:
        run.frame = shot
        run.frames.fire()
    return shot


inflight: dict = {}  # page -> {request: start time}, for page loads and fetch/XHR


def watch(page):
    if page in inflight:
        return
    live = inflight[page] = {}

    def start(r):
        if r.resource_type in ("document", "fetch", "xhr"):
            now = time.monotonic()
            for old in [k for k, t in live.items() if now - t > 60]:  # long polls never finish
                live.pop(old, None)
            live[r] = now

    page.on("request", start)
    page.on("requestfinished", lambda r: live.pop(r, None))
    page.on("requestfailed", lambda r: live.pop(r, None))


# resolves once the DOM has stopped changing for `ms` (results rendering, lists opening), or after a cap on busy pages
QUIET_JS = """(ms) => new Promise(done => {
  let t;
  const o = new MutationObserver(() => { clearTimeout(t); t = setTimeout(end, ms); });
  const cap = setTimeout(end, 1500);
  function end() { o.disconnect(); clearTimeout(t); clearTimeout(cap); done(true); }
  o.observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class', 'hidden', 'disabled', 'aria-expanded', 'aria-busy'] });
  t = setTimeout(end, ms);
})"""


async def settle(page, cap: float = 4):
    """Waits for what an action set off: a page load, the requests it started, then the DOM they change."""
    t0 = time.monotonic()
    await asyncio.sleep(0.15)  # let a click's navigation or request begin
    live = inflight.get(page, {})
    while True:
        left = cap - (time.monotonic() - t0)
        try:
            await page.wait_for_load_state("domcontentloaded", timeout=max(left, 0.5) * 1000)
        except Exception:
            pass
        # requests from just before this call count too: the action that started them came right before it
        if left <= 0 or not any(t > t0 - 1.5 for t in list(live.values())):
            break
        await asyncio.sleep(0.1)
    try:
        await asyncio.wait_for(page.evaluate(QUIET_JS, 300), 2)
    except Exception:
        pass


async def challenged(page):
    try:
        title = (await page.title()).lower()
    except Exception:
        return False
    if any(s in title for s in ("just a moment", "attention required", "verify you are human", "are you a robot")):
        return True
    return any("hcaptcha.com/captcha" in f.url for f in page.frames)


async def handle_challenge(run: Run, page):
    """A bot check usually clears by itself in real Chrome; if it doesn't, the user taps through it."""
    for _ in range(10):
        if not await challenged(page):
            return
        await asyncio.sleep(1)
    run.pause("Bot check: complete it on the page, then tap Continue")
    await run.wait_resume()
    await settle(page)


async def goto(page, url: str):
    url = (url or "").strip()
    if not re.match(r"^[a-z][a-z0-9+.-]*://", url, re.I):
        url = "https://" + url
    if urlparse(url).scheme not in ("http", "https"):
        raise Fail("Only http and https pages can be opened")
    if blocked(url):
        raise Fail(f"{urlparse(url).hostname} is blocked")
    await page.goto(url, wait_until="domcontentloaded", timeout=30000)


KEYS = {"enter": "Enter", "return": "Enter", "esc": "Escape", "escape": "Escape", "tab": "Tab", "backspace": "Backspace", "delete": "Delete", "space": "Space",
        "pagedown": "PageDown", "pageup": "PageUp", "home": "Home", "end": "End", "up": "ArrowUp", "down": "ArrowDown", "left": "ArrowLeft", "right": "ArrowRight",
        "ctrl": "Control", "control": "Control", "cmd": "Meta", "meta": "Meta", "alt": "Alt", "shift": "Shift"}


def norm_key(k: str):
    return "+".join(KEYS.get(p.strip().lower(), p.strip() if len(p.strip()) == 1 else p.strip().capitalize()) for p in str(k or "Enter").split("+"))


def num(v, default=500.0):
    try:
        return float(v)
    except (TypeError, ValueError):
        return default


def point(run: Run, a: dict):
    x = min(max(num(a.get("x")), 0), 1000) / 1000 * run.vw
    y = min(max(num(a.get("y")), 0), 1000) / 1000 * run.vh
    return x, y


def describe(name: str, a: dict):
    if a.get("intent"):
        return str(a["intent"])[:120]
    return {
        "click": "Click",
        "type": f"Type “{str(a.get('text', ''))[:40]}”",
        "scroll": f"Scroll {a.get('direction', 'down')}",
        "key": f"Press {a.get('key', '')}",
        "goto": f"Open {urlparse(str(a.get('url', ''))).hostname or a.get('url', '')}",
        "fill": "Fill in the form",
        "find": f"Find “{str(a.get('text', ''))[:40]}”",
        "back": "Go back",
        "wait": "Wait",
        "ask_user": str(a.get("reason", "Waiting for you")),
    }.get(name, name)


# Reads the DOM under the model's actions, so each tool result says what was hit, what a field holds, whether a scroll moved:
# from screenshots alone a 27B model can't tell a missed click or a stuck scroll from progress
PAGE_JS = r"""([op, x, y, text]) => {
  const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
  const DATE = ['date', 'time', 'datetime-local', 'month', 'week'];
  const TEXT = ['text', 'search', 'email', 'tel', 'url', 'number', 'password'];
  const kind = e => !e ? null : e.tagName === 'SELECT' ? 'dropdown' : e.tagName === 'TEXTAREA' ? 'text'
    : e.tagName === 'INPUT' ? (DATE.includes(e.type) ? e.type : e.type === 'number' ? 'number' : TEXT.includes(e.type) ? 'text' : null)
    : e.isContentEditable ? 'text' : null;
  // a <label> wrapping its control would otherwise read out the control's text too (every option of a select)
  const own = l => l && [...l.childNodes].filter(n => !['SELECT', 'INPUT', 'TEXTAREA'].includes(n.tagName)).map(n => n.textContent).join(' ');
  const label = e => clean(e.getAttribute('aria-label') || own(e.labels && e.labels[0]) || e.placeholder || e.name || e.id).slice(0, 50);
  const field = e => {
    const k = kind(e);
    if (!k) return null;
    const value = k === 'dropdown' ? (e.selectedOptions[0] ? e.selectedOptions[0].text : '') : e.type === 'password' ? '•'.repeat(e.value.length) : e.tagName === 'INPUT' || e.tagName === 'TEXTAREA' ? e.value : e.innerText;
    const f = { kind: k, label: label(e), value: clean(value).slice(0, 80) };
    if (k === 'dropdown') f.options = [...e.options].map(o => clean(o.text)).filter(Boolean).slice(0, 30);
    return f;
  };
  const active = () => {
    const e = document.activeElement;
    return e && e.tagName === 'IFRAME' ? { kind: 'frame' } : field(e);
  };
  if (op === 'focus') return active();
  if (op === 'at') {
    const el = document.elementFromPoint(x, y);
    if (!el) return null;
    const t = el.closest('a,button,input,select,textarea,label,summary,[role],[onclick],[contenteditable=true]') || el;
    const what = t.tagName === 'A' ? 'link' : t.getAttribute('role') || t.tagName.toLowerCase();
    const name = kind(t) ? label(t) : clean(t.getAttribute('aria-label') || t.innerText || t.value || t.title || t.alt).slice(0, 60);
    return { what, name, select: t.tagName === 'SELECT' };
  }
  if (op === 'scroll') {
    let s = 0;
    for (let e = document.elementFromPoint(x, y); e; e = e.parentElement) s += e.scrollTop;
    const d = document.scrollingElement || document.documentElement;
    return [Math.round(s), Math.round(d.scrollTop), Math.max(0, d.scrollHeight - innerHeight)];
  }
  const center = r => [Math.min(Math.max(r.left + r.width / 2, 1), innerWidth - 1), Math.min(Math.max(r.top + r.height / 2, 1), innerHeight - 1)];
  // on top at one of a few points across it: a floating label often covers a field's middle
  const onTop = (e, r) => [0.5, 0.2, 0.8].some(fx => {
    const t = document.elementFromPoint(Math.min(Math.max(r.left + r.width * fx, 1), innerWidth - 1), center(r)[1]);
    return t && (t === e || e.contains(t) || (t.closest('label') && t.closest('label').control === e));
  });
  if (op === 'marks') {
    // what the model can act on, numbered: picking a number beats estimating coordinates for a 27B model
    const EXPLICIT = 'a[href],button,input,select,textarea,summary,[contenteditable=true],[onclick],[role=button],[role=link],[role=checkbox],[role=radio],[role=switch],[role=tab],[role=option],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=combobox],[role=textbox],[role=searchbox],[role=slider],[role=spinbutton]';
    const pointer = e => getComputedStyle(e).cursor === 'pointer';
    const shown = e => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width >= 4 && r.height >= 4 && s.visibility !== 'hidden' && +s.opacity > 0; };
    const els = [], lines = [], rects = [];
    for (const e of document.body ? document.body.querySelectorAll('*') : []) {
      if (els.length >= 80) break;
      const r = e.getBoundingClientRect();
      if (r.width < 4 || r.height < 4 || r.bottom <= 0 || r.right <= 0 || r.top >= innerHeight || r.left >= innerWidth || r.width * r.height > innerWidth * innerHeight / 2) continue;
      const explicit = e.matches(EXPLICIT);
      // custom checkboxes: a styled label over a hidden input
      const proxy = e.tagName === 'LABEL' && e.control && ['checkbox', 'radio'].includes(e.control.type) && !shown(e.control);
      // anything else clickable shows a pointer; only its outermost element counts (the cursor is inherited)
      if (!explicit && !proxy && !(pointer(e) && !(e.parentElement && pointer(e.parentElement)))) continue;
      if (e.disabled || (e.tagName === 'INPUT' && e.type === 'hidden') || !shown(e)) continue;
      if (!explicit && els.some(o => o.contains(e))) continue;
      if (!onTop(e, r)) continue;
      const f = field(e), c = proxy ? e.control : e, type = c.tagName === 'INPUT' ? c.type : '';
      let line;
      if (f) {
        line = `${f.kind} field “${f.label || 'unlabeled'}”` + (f.value ? ` = “${f.value}”` : ' (empty)');
        if (f.options) line += ` options: ${f.options.slice(0, 10).join(' | ')}${f.options.length > 10 ? ' …' : ''}`;
      } else {
        const role = e.getAttribute('role');
        const what = ['checkbox', 'radio'].includes(type) ? type : role || (e.tagName === 'A' ? 'link' : ['BUTTON', 'SUMMARY'].includes(e.tagName) || ['submit', 'button', 'reset'].includes(type) ? 'button' : 'clickable');
        const img = e.querySelector('img[alt]');
        const name = clean(e.getAttribute('aria-label') || (e.tagName === 'INPUT' ? label(e) || e.value : e.innerText) || e.title || (img && img.alt) || (proxy ? label(c) : '')).slice(0, 60);
        const state = ['checkbox', 'radio'].includes(type) ? (c.checked ? ' (checked)' : ' (not checked)')
          : e.getAttribute('aria-checked') === 'true' || e.getAttribute('aria-selected') === 'true' ? ' (selected)' : e.getAttribute('aria-expanded') === 'true' ? ' (open)' : '';
        line = what + (name ? ` “${name}”` : '') + state;
      }
      els.push(e);
      lines.push(line);
      rects.push([r.left, r.top, r.width, r.height].map(Math.round));
    }
    globalThis.__marks = els;
    return { lines, rects };
  }
  if (op === 'mark') {
    // element x of the last marks, where it is now (the page may have moved); with text 'focus', a field covered
    // by something (a suggestion list from the field before) gets focus directly, since a click would hit the cover
    const e = (globalThis.__marks || [])[x - 1];
    if (!e || !e.isConnected) return null;
    let r = e.getBoundingClientRect();
    if (r.bottom < 0 || r.top > innerHeight) { e.scrollIntoView({ block: 'center' }); r = e.getBoundingClientRect(); }
    if (!r.width) return null;
    const covered = !onTop(e, r);
    if (covered && text === 'focus' && kind(e)) { e.focus(); return [...center(r), true]; }
    return [...center(r), false];
  }
  if (op === 'watch') {
    // around typing: what the page adds or rewrites is the suggestion list, out-of-view entries included
    if (globalThis.__obs) globalThis.__obs.disconnect();
    const seen = globalThis.__changed = new Set();
    globalThis.__obs = new MutationObserver(ms => {
      for (const m of ms) {
        for (const n of m.addedNodes) seen.add(n.nodeType === 1 ? n : n.parentElement);
        if (m.type === 'characterData') seen.add(m.target.parentElement);
      }
    });
    globalThis.__obs.observe(document, { subtree: true, childList: true, characterData: true });
    return true;
  }
  if (op === 'added') {
    if (globalThis.__obs) globalThis.__obs.disconnect();
    globalThis.__obs = null;
    const fieldEl = document.activeElement, fr = fieldEl && fieldEl.getBoundingClientRect();
    const isItem = e => e.matches('[role=option],li,a,[onclick]') || getComputedStyle(e).cursor === 'pointer';
    const picked = [], texts = [];
    for (const root of globalThis.__changed || []) {
      if (!root || !root.isConnected) continue;
      for (const e of [root, ...root.querySelectorAll('*')]) {
        if (picked.length >= 40) break;
        if (e === fieldEl || e.contains(fieldEl) || picked.some(p => p.contains(e)) || !isItem(e)) continue;
        const t = clean(e.innerText);
        const r = e.getBoundingClientRect();
        // near the field: a suggestion list opens next to it, other page updates don't count
        if (!t || t.length > 150 || !r.width || !r.height || (fr && (r.top > fr.bottom + 600 || r.bottom < fr.top - 400))) continue;
        picked.push(e);
        if (!texts.includes(t)) texts.push(t);
      }
    }
    globalThis.__changed = null;
    return texts;
  }
  if (op === 'find') {
    const want = clean(text).toLowerCase();
    const has = e => clean(e.innerText).toLowerCase().includes(want);
    if (!want || !document.body || !has(document.body)) return { count: 0 };
    // the deepest elements holding the text, so a match split over tags (MPV <b>5</b>) still counts once
    const hits = [];
    const walk = e => { for (const c of e.children) { if (!has(c)) continue; const n = hits.length; walk(c); if (hits.length === n) hits.push(c); } };
    walk(document.body);
    const vis = hits.filter(h => { const r = h.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
    if (!vis.length) return { count: 0, hidden: hits.length };
    const i = Math.min(Math.max(y | 0, 1), vis.length) - 1;
    if (y) vis[i].scrollIntoView({ block: 'center' });  // match y; 0 only counts
    // the match with what surrounds it (a label's price sits in the next element): widen to an ancestor with some text
    const snip = h => {
      let e = h;
      for (let i = 0; i < 4 && e.parentElement && clean(e.innerText).length < 80; i++) e = e.parentElement;
      const t = clean(e.innerText), k = t.toLowerCase().indexOf(want);
      return t.slice(Math.max(0, k - 60), k + want.length + 80);
    };
    return { count: vis.length, at: i + 1, snippets: vis.slice(0, 6).map(snip) };
  }
  if (op === 'select') {
    const e = document.activeElement;
    if (!e) return false;
    if (e.isContentEditable && e.tagName !== 'INPUT') {
      const r = document.createRange();
      r.selectNodeContents(e);
      getSelection().removeAllRanges();
      getSelection().addRange(r);
      return true;
    }
    try { e.select(); return true; } catch { return false; }
  }
  if (op === 'set') {
    // native pickers (dates, select lists) can't be typed into reliably and never show in screenshots
    const e = document.activeElement;
    if (!e || !['SELECT', 'INPUT'].includes(e.tagName)) return null;
    if (e.tagName === 'SELECT') {
      const want = clean(text).toLowerCase(), opts = [...e.options];
      const o = opts.find(o => clean(o.text).toLowerCase() === want) || opts.find(o => clean(o.text).toLowerCase().includes(want)) || opts.find(o => o.value.toLowerCase() === want);
      if (!o) return field(e);
      e.value = o.value;
    } else {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, text);
    }
    e.dispatchEvent(new Event('input', { bubbles: true }));
    e.dispatchEvent(new Event('change', { bubbles: true }));
    return field(e);
  }
}"""

FORMATS = {"date": "YYYY-MM-DD", "time": "HH:MM (24-hour)", "datetime-local": "YYYY-MM-DDTHH:MM", "month": "YYYY-MM", "week": "YYYY-Www"}


async def probe(page, op: str, x: float = 0, y: float = 0, text: str = ""):
    try:
        return await page.evaluate(PAGE_JS, [op, x, y, text])
    except Exception:
        return None


def show_field(f: dict, how: bool = False) -> str:
    if f["kind"] == "frame":
        return "a field inside an embedded frame"
    s = f"the {f['kind']} field “{f['label'] or 'unlabeled'}”, " + (f"holding “{f['value']}”" if f["value"] else "empty")
    if not how:
        return s
    if f["kind"] == "dropdown":
        s += ". Its options: " + " | ".join(f.get("options") or []) + ". Type one of them"
    elif f["kind"] in FORMATS:
        s += f". Type the value as {FORMATS[f['kind']]}"
    return s


async def frame_boxes(run: Run, page) -> list[tuple]:
    """Embedded frames on screen and where they sit in the page: booking widgets, payments and logins often live in one."""
    out = []
    for f in page.frames[1:]:
        try:
            b = await (await f.frame_element()).bounding_box()
        except Exception:
            continue
        if b and b["width"] * b["height"] >= 2500 and b["y"] < run.vh and b["y"] + b["height"] > 0 and b["x"] < run.vw and b["x"] + b["width"] > 0:
            out.append((f, b["x"], b["y"], b["width"], b["height"]))
    return out[:6]


async def frame_at(run: Run, page, x: float, y: float) -> tuple:
    """The frame drawn at a point, with the point in its own coordinates."""
    hit = await probe(page, "at", x, y)
    if hit and hit["what"] == "iframe":
        inside = [b for b in await frame_boxes(run, page) if b[1] <= x < b[1] + b[3] and b[2] <= y < b[2] + b[4]]
        if inside:
            f, fx, fy, _, _ = min(inside, key=lambda b: b[3] * b[4])  # the innermost
            return f, x - fx, y - fy
    return page.main_frame, x, y


async def focused_frame(page) -> tuple:
    """The frame holding keyboard focus, and its focused field."""
    frame = page.main_frame
    f = await probe(frame, "focus")
    while f and f["kind"] == "frame":
        child = None
        for c in frame.child_frames:
            try:
                if await c.evaluate("document.hasFocus()"):
                    child = c
                    break
            except Exception:
                pass
        if child is None:
            break
        frame, f = child, await probe(child, "focus")
    return frame, f


async def all_marks(run: Run, page) -> tuple[list, list, list]:
    lines, rects, refs = [], [], []
    for frame, fx, fy in [(page.main_frame, 0, 0)] + [(b[0], b[1], b[2]) for b in await frame_boxes(run, page)]:
        m = await probe(frame, "marks")
        for i, (line, (x, y, w, h)) in enumerate(zip(*(m["lines"], m["rects"]) if m else ((), ())), 1):
            x, y = x + fx, y + fy
            if len(lines) < 80 and y < run.vh and y + h > 0 and x < run.vw and x + w > 0:
                lines.append(line)
                rects.append([round(x), round(y), w, h])
                refs.append((frame, i, fx, fy))
    return lines, rects, refs


async def locate(run: Run, page, a: dict, focus: bool = False, need: bool = True) -> tuple[float, float, bool]:
    """Where to act: an element's current center by id, else the x/y point. True when a covered field got focus instead."""
    if a.get("id") in (None, ""):
        if need and a.get("x") is None and a.get("y") is None:
            raise Fail("Give the element's id, or x and y")
        return (*point(run, a), False)
    n = int(num(a.get("id"), 0))
    if not 1 <= n <= len(run.marks):
        raise Fail(f"There's no element [{a.get('id')}] in the newest screenshot")
    frame, i, fx, fy = run.mark_refs[n - 1]
    at = await probe(frame, "mark", i, text="focus" if focus else "")
    if at:
        return at[0] + fx, at[1] + fy, at[2]
    x, y, w, h = run.marks[n - 1]  # gone from the page since: where it was
    return x + w / 2, y + h / 2, False


def mark_line(run: Run, a: dict) -> str:
    n = int(num(a.get("id"), 0))
    return run.mark_lines[n - 1] if 1 <= n <= len(run.mark_lines) else ""


async def click_at(run: Run, page, x: float, y: float) -> dict | None:
    frame, lx, ly = await frame_at(run, page, x, y)
    hit = await probe(frame, "at", lx, ly)
    await page.mouse.click(x, y)
    if hit and hit["select"]:
        await page.keyboard.press("Escape")  # its native list is never in the screenshot; type picks from it
    await settle(page)
    return hit


async def click(run: Run, page, a: dict) -> str:
    x, y, _ = await locate(run, page, a)
    hit = await click_at(run, page, x, y)
    line = re.sub(r" \((not checked|checked|selected|open)\)$", "", mark_line(run, a))  # the state from before the click
    out = f"Clicked [{a['id']}] {line}." if line else f"Clicked {hit['what']} “{hit['name']}”." if hit and hit["name"] else "Clicked."
    _, f = await focused_frame(page)
    return out + (f" Focus is in {show_field(f, how=True)}." if f else "")


async def type_text(run: Run, page, a: dict, hint: bool = True) -> str:
    text = str(a.get("text", ""))
    if a.get("id") not in (None, ""):
        x, y, focused = await locate(run, page, a, focus=True)
        if not focused:
            await click_at(run, page, x, y)
    frame, f = await focused_frame(page)
    if not f:
        return "Nothing typed: no text field has focus. Give the field's id."
    if f["kind"] == "dropdown" or f["kind"] in FORMATS:
        f = await probe(frame, "set", text=text)
    else:
        await probe(frame, "watch")
        # Exactly one real keystroke, carrying the final text: suggestion lists fire a search per key event and
        # often show whichever answer lands last, so per-letter typing (or a Ctrl+A to clear) leaves stale results.
        # The old text is selected without key events and replaced by the insert.
        if f.get("value") and not await probe(frame, "select"):
            await page.keyboard.press("Control+A")
        if not text:
            await page.keyboard.press("Backspace")
        if len(text) > 1:
            await page.keyboard.insert_text(text[:-1])
        if text:
            await page.keyboard.type(text[-1])
    if a.get("enter") is True:
        await page.keyboard.press("Enter")
    await settle(page)
    after = await probe(frame, "focus")
    suggestions = (await probe(frame, "added") or []) if f["kind"] not in ("dropdown", *FORMATS) else []
    if not after:
        return "Typed."
    out = f"Typed. Now {show_field(after)}."
    if after["kind"] == "dropdown" and after["value"].lower() != text.strip().lower():
        out += " That option wasn't found. Its options: " + " | ".join(after.get("options") or [])
    elif suggestions:
        # all of them, the ones scrolled out of view in the list too: scrolling a list to look is what loops
        shown = " | ".join(f"“{s[:90]}”" for s in suggestions[:12]) + (f" and {len(suggestions) - 12} more" if len(suggestions) > 12 else "")
        out += f" Suggestions ({len(suggestions)}, the whole list): {shown}. Click the closest one; if none fits, type a shorter query."
    elif hint and after["kind"] == "text" and not a.get("enter"):
        out += " If suggestions opened, click the closest one."
    return out


async def fill(run: Run, page, a: dict) -> str:
    items = a.get("fields")
    if isinstance(items, str):  # some models send nested arguments as a JSON string
        items = parse_args('{"f": ' + items + "}").get("f")
    items = [i for i in items or [] if isinstance(i, dict)][:15]
    if not items:
        return "Not done: give the fields as a list of {id, value}."
    out = []
    for i in items:
        try:
            r = await type_text(run, page, {"id": i.get("id"), "text": str(i.get("value", ""))}, hint=False)
        except Fail as e:
            r = f"Not done: {e}"
        out.append(f"[{i.get('id')}] {r}")
    return " ".join(out)


async def find(page, a: dict) -> str:
    text = str(a.get("text", "")).strip()
    if not text:
        return "Not done: give the text to find."
    counts = []
    for frame in page.frames:
        r = await probe(frame, "find", 0, 0, text)
        if r:
            counts.append((frame, r))
    total = sum(r["count"] for _, r in counts)
    if not total:
        out = f"“{text}” isn't in this page's text, out of view included (text in images or parts not loaded yet isn't searched)."
        if hidden := sum(r.get("hidden", 0) for _, r in counts):
            out += f" It is in {hidden} hidden part(s): collapsed sections, closed menus or other tabs."
        return out
    want = min(max(int(num(a.get("n"), 1)), 1), total)
    before = 0
    for frame, r in counts:
        if want <= before + r["count"]:
            break
        before += r["count"]
    if frame is not page.main_frame:
        try:
            await (await frame.frame_element()).scroll_into_view_if_needed(timeout=3000)
        except Exception:
            pass
    await probe(frame, "find", 0, want - before, text)
    await settle(page)
    snippets = [s for _, c in counts for s in c.get("snippets", [])]
    out = f"Found {total} match{'es' if total > 1 else ''}. Scrolled to match {want}: “{r['snippets'][want - before - 1] if want - before <= len(r['snippets']) else text}”."
    if total > 1:
        out += " Matches: " + " | ".join(f"“{s}”" for s in snippets[:6]) + (" …" if total > 6 else "")
    return out


async def scroll(run: Run, page, a: dict) -> str:
    x, y, _ = await locate(run, page, a, need=False)
    frame, lx, ly = await frame_at(run, page, x, y)
    before = await probe(frame, "scroll", lx, ly)
    page_before = await probe(page, "scroll", x, y)
    direction = a.get("direction")
    up = direction in ("up", "top")
    if direction in ("top", "bottom"):
        await frame.evaluate("(top) => scrollTo(0, top ? 0 : document.scrollingElement.scrollHeight)", direction == "top")
        if frame is not page.main_frame:
            await page.evaluate("(top) => scrollTo(0, top ? 0 : document.scrollingElement.scrollHeight)", direction == "top")
    else:
        await page.mouse.move(x, y)
        await page.mouse.wheel(0, -600 if up else 600)
    await settle(page)
    after = await probe(frame, "scroll", lx, ly)
    page_after = await probe(page, "scroll", x, y)
    if not before or not after or not page_before or not page_after:
        return "ok"
    top, end = page_after[1], page_after[2]
    where = "fits on one screen" if end < 4 else "is at the top" if top < 4 else "is at the bottom" if top > end - 4 else f"is {round(100 * top / end)}% down"
    if after[0] == before[0] and page_after[0] == page_before[0]:
        return f"Nothing moved: this spot can't scroll {'up' if up else 'down'} any further. The page {where}."
    if top == page_before[1]:
        return f"Scrolled a list, panel or embedded frame inside the page. The page itself {where}."
    return f"Scrolled. The page {where}."


async def act(run: Run, page, name: str, a: dict) -> str:
    try:
        if name == "click":
            return await click(run, page, a)
        elif name == "type":
            return await type_text(run, page, a)
        elif name == "fill":
            return await fill(run, page, a)
        elif name == "find":
            return await find(page, a)
        elif name == "scroll":
            return await scroll(run, page, a)
        elif name == "key":
            await page.keyboard.press(norm_key(a.get("key")))
        elif name == "goto":
            await goto(page, str(a.get("url", "")))
        elif name == "back":
            await page.go_back(timeout=15000)
        elif name == "wait":
            await asyncio.sleep(2)
        elif name == "ask_user":
            run.pause(str(a.get("reason") or "The agent needs you"))
            await run.wait_resume()
            await settle(page)
            return "The user finished and handed the browser back. Continue from the new screenshot."
        else:
            return f"Unknown action {name}"
    except Fail as e:
        return f"Not done: {e}"
    except Exception as e:
        return f"Action failed: {str(e).splitlines()[0][:200]}"
    await settle(page)
    return "ok"


def parse_args(raw) -> dict:
    if isinstance(raw, dict):
        return raw
    raw = raw or "{}"
    for end in ("", '"}', "}"):  # arguments cut off at max_tokens
        try:
            j = json.loads(raw + end)
            return j if isinstance(j, dict) else {}
        except json.JSONDecodeError:
            pass
    return {k: v for k, v in re.findall(r'"(\w+)"\s*:\s*"?([^",}]*)', raw)}


async def ask_model(msgs: list, tools: list) -> tuple[str, str, dict]:
    body = {
        "messages": msgs,
        "tools": tools,
        "tool_choice": "required",
        "temperature": 0.2,
        "max_tokens": 4096 if THINK else 1536,  # done's answer can be long
        "chat_template_kwargs": {"enable_thinking": THINK},
    }
    try:
        r = await http.post(f"{LLM_URL}/v1/chat/completions", json=body)
    except httpx.HTTPError as e:
        raise Fail(f"Can't reach the model server ({type(e).__name__})")
    if r.status_code != 200:
        raise Fail(f"Model server error (HTTP {r.status_code}): {r.text[:200]}")
    m = r.json()["choices"][0]["message"]
    calls = m.get("tool_calls") or []
    if calls:
        f = calls[0]["function"]
        return calls[0].get("id") or secrets.token_hex(4), f["name"], parse_args(f.get("arguments"))
    text = (m.get("content") or "").strip()
    return secrets.token_hex(4), "done", {"answer": text or "I couldn't finish the task."}


MARK_COLORS = ("#e6194b", "#3cb44b", "#4363d8", "#f58231", "#911eb4", "#008080", "#9a6324", "#d6007a")
MARK_FONT = ImageFont.load_default(size=11)


def model_image(shot: bytes, rects: list[list[int]]) -> bytes:
    """The screenshot the model sees: at most MODEL_WIDTH wide, with the numbered boxes."""
    im = Image.open(io.BytesIO(shot)).convert("RGB")
    k = min(1.0, MODEL_WIDTH / im.width)
    if k == 1 and not rects:
        return shot
    if k < 1:
        im = im.resize((round(im.width * k), round(im.height * k)), Image.LANCZOS)
    d = ImageDraw.Draw(im)
    for i, (x, y, w, h) in enumerate(([round(v * k) for v in r] for r in rects), 1):
        c = MARK_COLORS[i % len(MARK_COLORS)]
        d.rectangle([x, y, x + w - 1, y + h - 1], outline=c, width=1)
        _, _, tw, th = d.textbbox((0, 0), str(i), font=MARK_FONT)
        # the tag sits just above the box, inside it when the box is at the top edge
        ty = y - th - 3 if y >= th + 3 else y
        d.rectangle([x, ty, x + tw + 3, ty + th + 2], fill=c)
        d.text((x + 2, ty), str(i), fill="white", font=MARK_FONT)
    out = io.BytesIO()
    im.save(out, "JPEG", quality=75)
    return out.getvalue()


ELEMENTS = "Elements:\n"


def trim_images(msgs: list):
    """Only the newest screenshots stay in the prompt; older ones cost context and add little. Element lists only in the newest: older ids are stale."""
    seen = 0
    for m in reversed(msgs):
        if m["role"] != "user" or not isinstance(m["content"], list):
            continue
        seen += 1
        if seen > 1:
            m["content"] = [p for p in m["content"] if not (p["type"] == "text" and p["text"].startswith(ELEMENTS))]
        if seen > KEEP_SHOTS:
            m["content"] = [p if p["type"] == "text" else {"type": "text", "text": "[older screenshot omitted]"} for p in m["content"]]


def scroll_loop(acts: list[tuple[str, str, str]]) -> int:
    """Length of the current run of scrolls if it has turned into a loop, else 0: back and forth, very long,
    or stuck in a list or panel (a suggestion list scrolled through is rarely where the answer is)."""
    streak = next((i for i, act in enumerate(reversed(acts)) if act[0] != "scroll"), len(acts))
    tail = acts[len(acts) - streak :]
    dirs = ['"up"' in args for _, args, _ in tail]
    turns = sum(a != b for a, b in zip(dirs, dirs[1:]))
    inner = next((i for i, (_, _, r) in enumerate(reversed(tail)) if not r.startswith(("Scrolled a list", "Nothing moved"))), streak)
    return streak if turns >= 2 or streak >= 8 or inner >= 3 else 0


def act_key(run: Run, name: str, a: dict) -> str:
    """An action's identity for spotting repeats: ids are per screenshot, so by the element they named."""
    k = {key: v for key, v in a.items() if key != "intent"}
    if "id" in k:
        k["id"] = mark_line(run, a) or k["id"]
    return json.dumps(k, sort_keys=True, ensure_ascii=False)


def repeat_note(acts: list[tuple[str, str, str]]) -> str:
    """With only the newest screenshots in context the model forgets what it already tried, and loops."""
    if n := scroll_loop(acts):
        return f" That's {n} scrolls in a row, so scrolling is off for the next few steps. To look for something use find; if it isn't on this page, call done and say so, or try another way (a menu, the site's search, another page)."
    if len(acts) >= 2 and acts[-1][:2] == acts[-2][:2] and acts[-1][0] not in ("wait", "scroll"):
        return " That's the same action as your last one. If it didn't work then, do something else."
    return ""


async def agent(run: Run):
    cdp = None
    try:
        page = await browser.page()
        cdp = await start_cast(run, page)
        leftover = not run.start_url and page.url not in ("", "about:blank")
        if run.start_url:
            await goto(page, run.start_url)
            await settle(page)
        msgs: list = [{"role": "system", "content": SYSTEM}]
        n = 0
        prev: bytes | None = None
        done_acts: list[tuple[str, str, str]] = []  # (action, identity, result)
        no_scroll_until = 0
        while True:
            if time.monotonic() - run.started - run.paused_s > RUN_TIMEOUT:
                raise Fail("The task took too long")
            if run.status == "needs_user":  # the user took over
                await run.wait_resume()
            await handle_challenge(run, page)
            shot = await snap(run, page)
            last = n >= MAX_STEPS
            try:
                title = await page.title()
            except Exception:
                title = ""
            text = (f"Task: {run.task}\n\n" if n == 0 else "") + f"Page: {page.url}\nTitle: {title}"
            if n == 0 and leftover:
                text += "\nThis page was left open by an earlier task: anything already filled in came from that task, not from you."
            if shot == prev and done_acts and done_acts[-1][0] not in ("wait", "ask_user"):
                text += "\nThe page looks exactly as it did before your last action."
            prev = shot
            if last:
                text += "\n\nStep limit reached. Call done now with what you found so far."
            run.mark_lines, run.marks, run.mark_refs = await all_marks(run, page)
            image = await asyncio.to_thread(model_image, shot, run.marks)
            content = [{"type": "text", "text": text}, {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64," + base64.b64encode(image).decode()}}]
            if run.mark_lines:
                content.append({"type": "text", "text": ELEMENTS + "\n".join(f"[{i}] {line}" for i, line in enumerate(run.mark_lines, 1))})
            msgs.append({"role": "user", "content": content})
            trim_images(msgs)
            # warnings alone don't break a scroll loop: the model copies its own last calls
            tools = [DONE] if last else [t for t in TOOLS if t["function"]["name"] != "scroll"] if n < no_scroll_until else TOOLS
            cid, name, a = await ask_model(msgs, tools)
            if run.status == "needs_user":
                msgs.pop()  # the user changed the page while the model was looking at it
                continue
            msgs.append({"role": "assistant", "content": None, "tool_calls": [{"id": cid, "type": "function", "function": {"name": name, "arguments": json.dumps(a)}}]})
            if name == "done":
                run.answer = str(a.get("answer", "")).strip() or "Done."
                break
            n += 1
            run.steps.append({"n": n, "action": name, "text": describe(name, a)})
            run.set(url=page.url)
            key = act_key(run, name, a)
            result = await act(run, page, name, a)
            done_acts.append((name, key, result))
            result += repeat_note(done_acts)
            if scroll_loop(done_acts):
                no_scroll_until = n + 3
            print(f"[{run.id}] {n} {name} {json.dumps(a, ensure_ascii=False)[:300]} -> {result[:500]}", flush=True)
            msgs.append({"role": "tool", "tool_call_id": cid, "content": result})
        await snap(run, page)
        run.set(status="done", reason=None)
    except asyncio.CancelledError:
        # the final screenshot should show what the user did after the agent's last look
        try:
            await asyncio.wait_for(snap(run, browser.ctx.pages[0]), 4)
        except BaseException:
            pass
        run.set(status="stopped", reason=None)
    except Fail as e:
        run.set(status="error", reason=None, error=str(e))
    except Exception as e:
        run.set(status="error", reason=None, error=f"{type(e).__name__}: {str(e).splitlines()[0][:200]}")
    finally:
        if cdp:
            try:
                await cdp.send("Page.stopScreencast")
                await cdp.detach()
            except Exception:
                pass
        run.frames.fire()


async def manual(run: Run):
    """The user alone on the page a finished run left behind, until they tap Done or close the view."""
    cdp = page = None
    try:
        page = await browser.page()
        if run.url and page.url in ("", "about:blank"):  # Chrome was closed while idle
            await goto(page, run.url)
            await settle(page)
        cdp = await start_cast(run, page)
        await snap(run, page)
        run.pause("You're in control. Tap Done when you're finished")
        try:
            await run.wait_resume()
        except Fail:
            pass
        await snap(run, page)
        run.set(status="done", reason=None, answer="The user finished on their own.")
    except asyncio.CancelledError:
        run.set(status="stopped", reason=None)
    except Exception as e:
        run.set(status="error", reason=None, error=f"{type(e).__name__}: {str(e).splitlines()[0][:200]}")
    finally:
        if cdp:
            try:
                await cdp.send("Page.stopScreencast")
                await cdp.detach()
            except Exception:
                pass
        run.frames.fire()


def get(rid: str) -> Run:
    run = runs.get(rid)
    if not run:
        raise HTTPException(404, "No such run")
    return run


class RunReq(BaseModel):
    task: str
    url: str | None = None


@app.get("/health")
async def health():
    try:
        r = await http.get(f"{LLM_URL}/props", timeout=5)
        props = r.json()
        model = os.path.basename(props.get("model_path", "")) or "?"
        vision = bool(props.get("modalities", {}).get("vision"))
    except Exception:
        model, vision = None, False
    return {"ok": True, "model": model, "vision": vision, "browser": browser.ctx is not None, "maxSteps": MAX_STEPS}


@app.post("/run")
async def start(req: RunReq):
    if not req.task.strip():
        raise HTTPException(400, "Empty task")
    return {"id": launch(Run(req.task.strip(), (req.url or "").strip() or None), agent).id}


def launch(run: Run, body) -> Run:
    # one browser, one run: a new one replaces whatever was running
    for old in runs.values():
        if old.active:
            old.handle.cancel()
    while len(runs) >= 10:
        runs.pop(next(iter(runs)))
    runs[run.id] = run
    run.handle = asyncio.create_task(body(run))
    run.handle.add_done_callback(lambda _: browser.close_later())
    return run


@app.post("/run/{rid}/takeover")
async def takeover(rid: str):
    """Hands the user the page a finished run left, as long as no other run has driven the browser since."""
    run = get(rid)
    ids = list(runs)
    if any(r.active for r in runs.values()):
        raise HTTPException(409, "The browser is busy with another task")
    if any(not runs[i].manual for i in ids[ids.index(rid) + 1 :]):
        raise HTTPException(410, "The browser has moved on to another task")
    m = Run(run.task, None)
    m.manual, m.url = True, run.url
    return {"id": launch(m, manual).id}


@app.get("/run/{rid}")
async def state(rid: str):
    return get(rid).state()


@app.get("/run/{rid}/events")
async def events(rid: str):
    run = get(rid)

    async def gen():
        while True:
            ev = run.changed.next()
            yield f"data: {json.dumps(run.state())}\n\n"
            if run.over:
                return
            await wait(ev, 15)
            if not ev.is_set():
                yield ": ping\n\n"

    return StreamingResponse(gen(), media_type="text/event-stream", headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})


@app.get("/run/{rid}/live")
async def live(rid: str):
    run = get(rid)

    async def gen():
        sent, at = None, 0.0
        while True:
            ev = run.frames.next()
            # resend now and then: some viewers only paint a part once the next one starts
            if run.frame is not None and (run.frame is not sent or time.monotonic() - at > 2):
                sent, at = run.frame, time.monotonic()
                yield b"--frame\r\nContent-Type: image/jpeg\r\nContent-Length: %d\r\n\r\n" % len(sent) + sent + b"\r\n"
                if run.over:
                    return
                await asyncio.sleep(1 / FPS)
                continue
            if run.over and run.frame is None:
                return
            await wait(ev, 1)

    return StreamingResponse(gen(), media_type="multipart/x-mixed-replace; boundary=frame", headers={"Cache-Control": "no-store"})


@app.get("/run/{rid}/screenshot.jpg")
async def screenshot(rid: str):
    run = get(rid)
    if not run.shot:
        raise HTTPException(404, "No screenshot yet")
    return Response(run.shot, media_type="image/jpeg", headers={"Cache-Control": "no-store"})


@app.post("/run/{rid}/stop")
async def stop(rid: str):
    run = get(rid)
    if run.active:
        run.handle.cancel()
    return {"ok": True}


@app.post("/run/{rid}/resume")
async def resume(rid: str):
    run = get(rid)
    if run.status == "needs_user":
        run.resume.set()
    return {"ok": True}


class Input(BaseModel):
    type: str  # tap | scroll | type | edit | key | back
    x: float = 0.5
    y: float = 0.5
    dy: float = 0
    text: str = ""
    key: str = ""
    backspaces: int = 0


# after a tap: is a text field focused? If so, put the caret at its end, so the phone keyboard can mirror edits
FOCUS_JS = """() => {
  const e = document.activeElement;
  if (!e) return null;
  const skip = ['button','checkbox','radio','submit','reset','file','image','range','color','hidden'];
  const field = (e.tagName === 'INPUT' && !skip.includes(e.type)) || e.tagName === 'TEXTAREA';
  if (!field && !e.isContentEditable) return null;
  if (field) { try { e.setSelectionRange(e.value.length, e.value.length); } catch {} }
  const r = e.getBoundingClientRect();
  // search boxes are often one-line textareas: only a tall field is really multiline (Enter = new line)
  const multiline = (e.tagName === 'TEXTAREA' || e.isContentEditable) && r.height > 56;
  return { value: field ? e.value : e.innerText, password: e.type === 'password', multiline,
           hint: e.placeholder || e.getAttribute('aria-label') || '', kind: e.tagName === 'INPUT' ? e.type : '',
           top: r.top / innerHeight, bottom: r.bottom / innerHeight, left: r.left / innerWidth, right: r.right / innerWidth };
}"""


async def focused_field(page):
    try:
        return await page.evaluate(FOCUS_JS)
    except Exception:
        return None


@app.post("/run/{rid}/input")
async def user_input(rid: str, i: Input):
    """The user acting on the page from the live view. Any input pauses the agent until they tap Continue."""
    run = get(rid)
    if run.over or browser.ctx is None or not browser.ctx.pages:
        raise HTTPException(409, "The run has ended")
    if run.status == "running":
        run.pause("You took over. Tap Continue to hand back")
    page = browser.ctx.pages[0]
    if i.type == "tap":
        await page.mouse.click(min(max(i.x, 0), 1) * run.vw, min(max(i.y, 0), 1) * run.vh)
        await asyncio.sleep(0.12)
        return {"ok": True, "field": await focused_field(page)}
    if i.type == "scroll":
        await page.mouse.move(min(max(i.x, 0), 1) * run.vw, min(max(i.y, 0), 1) * run.vh)
        await page.mouse.wheel(0, i.dy * run.vh)
    elif i.type == "type":
        await page.keyboard.type(i.text, delay=20)
    elif i.type == "edit":
        for _ in range(min(max(i.backspaces, 0), 500)):
            await page.keyboard.press("Backspace")
        if i.text:
            await page.keyboard.type(i.text, delay=15)
    elif i.type == "key":
        await page.keyboard.press(norm_key(i.key))
    elif i.type == "back":
        try:
            await page.go_back(timeout=10000)
        except Exception:
            pass
    else:
        raise HTTPException(400, "Unknown input")
    return {"ok": True}


VIEW = """<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<style>
html,body{margin:0;height:100%;background:#000;overflow:hidden;overscroll-behavior:none}
#s{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;overflow:hidden;touch-action:none}
img{display:block;max-width:100%;max-height:100%;transform-origin:0 0;will-change:transform;touch-action:none;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none}
body.cover{background:#fff}
body.cover #s{align-items:flex-start}
body.cover img{width:100%;max-height:none}
.dot{position:absolute;width:30px;height:30px;margin:-15px 0 0 -15px;border-radius:50%;background:rgba(122,162,255,.55);pointer-events:none;animation:f .45s ease-out forwards}
@keyframes f{to{transform:scale(1.9);opacity:0}}
</style></head><body><div id="s"><img id="v" src="live" draggable="false" alt=""></div><script>
const v=document.getElementById('v'),s=document.getElementById('s');
const preview=new URLSearchParams(location.search).get('fit')==='cover';
if(preview)document.body.className='cover';
v.onerror=()=>setTimeout(()=>{v.src='live?t='+Date.now()},1500);
const post=m=>window.ReactNativeWebView&&window.ReactNativeWebView.postMessage(JSON.stringify(m));
const send=b=>fetch('input',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)}).then(r=>r.json()).catch(()=>({}));
// the drawn page, transform included: taps map to page fractions at any zoom and pan
const frac=(x,y)=>{const r=v.getBoundingClientRect();return{x:(x-r.left)/r.width,y:(y-r.top)/r.height}};
// zoom and pan: a transform on the stream, which is laid out fitted (to width, for a desktop page on a phone)
let z={s:1,x:0,y:0},zoomed=false,saved=null,field=null;
const apply=()=>{v.style.transform=`translate(${z.x}px,${z.y}px) scale(${z.s})`;const on=z.s>1.01;if(on!==zoomed){zoomed=on;post({type:'zoom',zoomed:on})}};
// keeps the page on screen, centered on an axis where it fits; returns how far y was pushed back
const clamp=()=>{
  const axis=(p,len,c,off)=>{const n=len*z.s;return n<=c?(c-n)/2-off:Math.min(Math.max(p,c-n-off),-off)};
  const y=axis(z.y,v.offsetHeight,s.clientHeight,v.offsetTop);
  z.x=axis(z.x,v.offsetWidth,s.clientWidth,v.offsetLeft);
  const over=z.y-y;z.y=y;apply();return over;
};
// to scale n, keeping the page point under px,py where it is
const zoomAt=(px,py,n)=>{n=Math.min(Math.max(n,1),4);z.x=px-v.offsetLeft-(px-v.offsetLeft-z.x)*n/z.s;z.y=py-v.offsetTop-(py-v.offsetTop-z.y)*n/z.s;z.s=n};
const animate=f=>{v.style.transition='transform .22s ease-out';f();clamp();setTimeout(()=>{v.style.transition=''},250)};
window.fit=()=>animate(()=>{z={s:1,x:0,y:0}});
window.zoom=()=>animate(()=>zoomAt(s.clientWidth/2,Math.max(v.offsetTop+z.y,0),2.5));
// typing: zoomed to the field and panned so it sits above the phone keyboard; the view from before comes back after
const reveal=()=>{
  if(!field||!(field.right>field.left))return;
  const w=v.offsetWidth,h=v.offsetHeight,c=s.clientWidth;
  z.s=Math.max(Math.min(c*0.9/((field.right-field.left)*w),3),z.s);
  z.x=c/2-v.offsetLeft-(field.left+field.right)/2*w*z.s;
  z.y=s.clientHeight*0.25-v.offsetTop-field.top*h*z.s;
  clamp();
};
window.typing=(on,f)=>{if(on){saved=saved||{...z};field=f||null;reveal()}else{field=null;if(saved)z=saved;saved=null;clamp()}};
if(!preview){
  // the phone keyboard shrinks the view; the first frame sets the page's size
  const ro=new ResizeObserver(()=>{clamp();reveal()});ro.observe(s);ro.observe(v);
  const pts=new Map();
  let d=null,pinch=null,acc=0,t=0;
  const two=()=>{const [a,b]=[...pts.values()];return{x:(a.x+b.x)/2,y:(a.y+b.y)/2,d:Math.hypot(a.x-b.x,a.y-b.y)}};
  s.addEventListener('pointerdown',e=>{
    s.setPointerCapture(e.pointerId);pts.set(e.pointerId,{x:e.clientX,y:e.clientY});
    if(pts.size===1)d={x:e.clientX,y:e.clientY,lx:e.clientX,ly:e.clientY,moved:false};
    else if(pts.size===2){if(d)d.moved=true;pinch=two()}  // a second finger makes it a pinch, never a tap
  });
  s.addEventListener('pointermove',e=>{
    if(!pts.has(e.pointerId))return;
    pts.set(e.pointerId,{x:e.clientX,y:e.clientY});
    if(pinch&&pts.size>=2){const m=two();zoomAt(m.x,m.y,z.s*m.d/Math.max(pinch.d,1));z.x+=m.x-pinch.x;z.y+=m.y-pinch.y;pinch=m;clamp();return}
    if(!d)return;
    if(Math.hypot(e.clientX-d.x,e.clientY-d.y)>10)d.moved=true;
    if(!d.moved)return;
    z.x+=e.clientX-d.lx;z.y+=e.clientY-d.ly;d.lx=e.clientX;d.ly=e.clientY;
    // pans the zoomed view; what goes past its edge (all of it when the page fits) scrolls the real page
    const over=clamp();
    if(!over)return;
    acc-=over/v.getBoundingClientRect().height;
    if(!t){const q=frac(d.x,d.y);t=setTimeout(()=>{send({type:'scroll',x:q.x,y:q.y,dy:acc});acc=0;t=0},80)}
  });
  const up=e=>{
    if(!pts.delete(e.pointerId))return;
    if(pts.size===1){const p=[...pts.values()][0];pinch=null;if(d){d.lx=p.x;d.ly=p.y}return}
    if(pts.size)return;
    pinch=null;
    const p=frac(e.clientX,e.clientY);
    if(d&&!d.moved&&e.type==='pointerup'&&p.x>=0&&p.x<=1&&p.y>=0&&p.y<=1){
      post({type:'tap'});
      send({type:'tap',x:p.x,y:p.y}).then(j=>post({type:'field',field:j.field||null}));
      const o=document.createElement('div');o.className='dot';o.style.left=e.clientX+'px';o.style.top=e.clientY+'px';document.body.appendChild(o);setTimeout(()=>o.remove(),500);
    }
    d=null;
  };
  s.addEventListener('pointerup',up);
  s.addEventListener('pointercancel',up);
}
</script></body></html>"""


@app.get("/run/{rid}/view")
async def view(rid: str):
    get(rid)
    return HTMLResponse(VIEW, headers={"Cache-Control": "no-store"})
