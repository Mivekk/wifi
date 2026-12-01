"""wi-sense manager: control the ESP32 CSI nodes, stream live CSI over WebSocket, record to disk.

Run:  python server.py [--port 8765] [--no-record]
Then open http://localhost:8765  (share with the team e.g. `ngrok http 8765`).
Set WISENSE_TOKEN=<secret> to require ?token=<secret> on every request (recommended with ngrok).
"""
from __future__ import annotations

import argparse
import asyncio
import hmac
import json
import logging
import os
import re
import time
from pathlib import Path

from aiohttp import WSMsgType, web

from boards import ROLES, Board, BoardManager, parse_csi
from recorder import Recorder

ROOT = Path(__file__).resolve().parent
REPO = ROOT.parent
log = logging.getLogger("server")

CLIENT_QUEUE = 2000  # messages buffered per WebSocket client before dropping oldest


class Client:
    def __init__(self, ws: web.WebSocketResponse, fmt: str, csi: bool, remote: str):
        self.ws = ws
        self.fmt = fmt  # "json" or "line"
        self.csi = csi
        self.remote = remote
        self.queue: asyncio.Queue = asyncio.Queue(maxsize=CLIENT_QUEUE)
        self.dropped = 0

    def push(self, msg: str) -> None:
        if self.queue.full():
            try:
                self.queue.get_nowait()
                self.dropped += 1
            except asyncio.QueueEmpty:
                pass
        self.queue.put_nowait(msg)


class App:
    def __init__(self, args):
        self.args = args
        self.token = os.environ.get("WISENSE_TOKEN") or None
        self.clients: set[Client] = set()
        self.recorder = Recorder(Path(args.data_dir), args.max_file_mb * 1024 * 1024,
                                 int(args.max_total_gb * 1024 ** 3))
        self.boards: BoardManager | None = None
        self.events: list[dict] = []  # recent log shown in the UI
        self._state_dirty = True
        self.started = time.time()

    # ---------- board callbacks ----------
    def on_line(self, b: Board, line: str, t: float) -> None:
        src = b.mac or b.port
        self.recorder.write(src, line, t)
        if line.startswith("CSI_DATA"):
            want_json = any(c.csi and c.fmt == "json" for c in self.clients)
            want_line = any(c.csi and c.fmt == "line" for c in self.clients)
            if want_json:
                d = parse_csi(line)
                if d:
                    d.update(type="csi", t=round(t * 1000, 1), rx=b.name, rx_mac=b.mac,
                             tx=self.boards.name_of_mac(d["tx_mac"]))
                    msg = json.dumps(d, separators=(",", ":"))
                    for c in self.clients:
                        if c.csi and c.fmt == "json":
                            c.push(msg)
            if want_line:
                msg = f"{int(t * 1000)},{src},{line}"
                for c in self.clients:
                    if c.csi and c.fmt == "line":
                        c.push(msg)
        elif line.startswith(("OK ", "ERR ", "BOOT")):
            self.log_event("board", board=b.name or b.port, text=line)
        elif line.startswith(("STATS", "PEER")):
            self._state_dirty = True

    def on_change(self) -> None:
        self._state_dirty = True

    def log_event(self, kind: str, **data) -> None:
        ev = {"t": round(time.time() * 1000), "kind": kind, **data}
        self.events = (self.events + [ev])[-100:]
        self.recorder.event(kind, **data)
        self.broadcast({"type": "event", **ev})
        log.info("event %s %s", kind, data)

    # ---------- state ----------
    def state(self) -> dict:
        return {
            "type": "state",
            "t": round(time.time() * 1000),
            "boards": [b.public() for b in sorted(self.boards.boards.values(), key=lambda x: x.name or x.port)],
            "recording": self.recorder.state(),
            "clients": [{"remote": c.remote, "fmt": c.fmt, "csi": c.csi, "dropped": c.dropped} for c in self.clients],
            "uptime_s": round(time.time() - self.started),
        }

    def broadcast(self, obj: dict) -> None:
        msg = json.dumps(obj, separators=(",", ":"))
        for c in self.clients:
            if c.fmt == "json":
                c.push(msg)

    # ---------- commands (shared by WebSocket and REST) ----------
    def command(self, m: dict) -> dict:
        cmd = m.get("cmd")
        bm = self.boards
        if cmd == "role":
            role = str(m.get("role", "")).upper()
            b = bm.find(str(m.get("board", "")))
            if role not in ROLES or not b:
                return {"ok": False, "error": "need board and role in " + "/".join(ROLES)}
            ok = b.send(f"ROLE {role}")
            self.log_event("role", board=b.name, mac=b.mac, role=role, by=m.get("_by"))
            return {"ok": ok}
        if cmd == "roles":  # {"cmd":"roles","roles":{"A":"TX","B":"RX","C":"OFF"}}
            res = {}
            for bid, role in (m.get("roles") or {}).items():
                res[bid] = self.command({"cmd": "role", "board": bid, "role": role, "_by": m.get("_by")})["ok"]
            return {"ok": all(res.values()), "result": res}
        if cmd == "channel":
            ch = int(m.get("ch", 0))
            if not 1 <= ch <= 13:
                return {"ok": False, "error": "ch 1..13"}
            for b in bm.connected():  # all boards must share the channel
                b.send(f"CH {ch}")
            self.log_event("channel", ch=ch, by=m.get("_by"))
            return {"ok": True}
        if cmd == "rate":
            rate = int(m.get("rate", 0))
            if not 1 <= rate <= 200:
                return {"ok": False, "error": "rate 1..200"}
            targets = [bm.find(str(m["board"]))] if m.get("board") else bm.connected()
            for b in filter(None, targets):
                b.send(f"RATE {rate}")
            self.log_event("rate", rate=rate, board=m.get("board"), by=m.get("_by"))
            return {"ok": True}
        if cmd == "filter":
            mode = str(m.get("mode", "OURS")).upper()
            targets = [bm.find(str(m["board"]))] if m.get("board") else bm.connected()
            for b in filter(None, targets):
                b.send(f"FILTER {mode}")
            self.log_event("filter", mode=mode, board=m.get("board"), by=m.get("_by"))
            return {"ok": True}
        if cmd == "rename":
            ok = bm.rename(str(m.get("board", "")), str(m.get("name", "")).strip())
            self._state_dirty = True
            return {"ok": ok}
        if cmd == "record":
            if m.get("on"):
                self.recorder.start()
            else:
                self.recorder.event("record_stop", by=m.get("_by"))
                self.recorder.stop()
            self.log_event("record", on=bool(m.get("on")), by=m.get("_by"))
            return {"ok": True}
        if cmd == "mark":  # ground-truth annotation, lands in the recording
            self.log_event("mark", label=str(m.get("label", ""))[:200], by=m.get("_by"))
            return {"ok": True}
        if cmd == "raw":  # send any firmware command to one board
            b = bm.find(str(m.get("board", "")))
            text = str(m.get("text", ""))
            if not b or not re.fullmatch(r"[A-Za-z0-9 ]{1,40}", text):
                return {"ok": False, "error": "need board and alphanumeric text"}
            return {"ok": b.send(text)}
        return {"ok": False, "error": f"unknown cmd {cmd!r}"}

    # ---------- background loops ----------
    async def scan_loop(self) -> None:
        while True:
            await asyncio.get_running_loop().run_in_executor(None, self.boards.scan)
            for b in self.boards.connected():
                if not b.mac:
                    b.send("STATUS")
            await asyncio.sleep(2)

    async def state_loop(self) -> None:
        while True:
            await asyncio.sleep(1)
            self.broadcast(self.state())

    # ---------- HTTP ----------
    def _authorized(self, request: web.Request) -> bool:
        if not self.token:
            return True
        given = (request.query.get("token") or request.cookies.get("wisense_token")
                 or request.headers.get("Authorization", "").removeprefix("Bearer ").strip())
        return bool(given) and hmac.compare_digest(given, self.token)

    @web.middleware
    async def auth_mw(self, request: web.Request, handler):
        if not self._authorized(request):
            return web.Response(status=401, text="401: add ?token=<WISENSE_TOKEN> to the URL\n")
        resp = await handler(request)
        if self.token and request.query.get("token") and isinstance(resp, web.Response) and not resp.prepared:
            resp.set_cookie("wisense_token", self.token, httponly=True, samesite="Strict")
        return resp

    async def index(self, request):
        return web.FileResponse(ROOT / "static" / "index.html")

    async def api_state(self, request):
        return web.json_response({**self.state(), "events": self.events})

    async def api_cmd(self, request):
        m = await request.json()
        m["_by"] = request.remote
        return web.json_response(self.command(m))

    async def api_recordings(self, request):
        return web.json_response({"files": self.recorder.files(), **self.recorder.state()})

    async def get_recording(self, request):
        name = request.match_info["name"]
        if not re.fullmatch(r"csi_[0-9_\-]+\.csv", name):
            raise web.HTTPNotFound()
        path = self.recorder.dir / name
        if not path.is_file():
            raise web.HTTPNotFound()
        return web.FileResponse(path, headers={"Content-Disposition": f'attachment; filename="{name}"'})

    async def ws_handler(self, request):
        ws = web.WebSocketResponse(heartbeat=20, max_msg_size=1 << 16)
        await ws.prepare(request)
        fmt = request.query.get("fmt", "json")
        if fmt not in ("json", "line"):
            fmt = "json"
        remote = request.headers.get("X-Forwarded-For", request.remote or "?")
        c = Client(ws, fmt, request.query.get("csi", "1") != "0", remote)
        self.clients.add(c)
        log.info("client %s connected (fmt=%s csi=%s), %d total", remote, fmt, c.csi, len(self.clients))
        if fmt == "json":
            c.push(json.dumps({**self.state(), "events": self.events}, separators=(",", ":")))
        sender = asyncio.create_task(self._ws_sender(c))
        try:
            async for msg in ws:
                if msg.type != WSMsgType.TEXT:
                    continue
                try:
                    m = json.loads(msg.data)
                    m["_by"] = remote
                    reply = self.command(m)
                except (ValueError, TypeError) as e:
                    reply = {"ok": False, "error": str(e)}
                if fmt == "json":
                    c.push(json.dumps({"type": "reply", "req": m.get("id") if isinstance(m, dict) else None, **reply}))
        finally:
            self.clients.discard(c)
            sender.cancel()
            log.info("client %s left, %d total", remote, len(self.clients))
        return ws

    async def _ws_sender(self, c: Client) -> None:
        try:
            while True:
                msg = await c.queue.get()
                await c.ws.send_str(msg)
        except (ConnectionResetError, asyncio.CancelledError, RuntimeError):
            pass

    # ---------- lifecycle ----------
    async def on_startup(self, app):
        loop = asyncio.get_running_loop()
        self.boards = BoardManager(loop, ROOT / "boards.json", self.on_line, self.on_change)
        if self.args.record:
            self.recorder.start()
        self.recorder.event("app_start")
        app["tasks"] = [asyncio.create_task(self.scan_loop()), asyncio.create_task(self.state_loop())]

    async def on_cleanup(self, app):
        for t in app["tasks"]:
            t.cancel()
        self.boards.release_all()
        self.recorder.event("app_stop")
        self.recorder.stop()

    def build(self) -> web.Application:
        app = web.Application(middlewares=[self.auth_mw])
        app.router.add_get("/", self.index)
        app.router.add_get("/ws", self.ws_handler)
        app.router.add_get("/api/state", self.api_state)
        app.router.add_post("/api/cmd", self.api_cmd)
        app.router.add_get("/api/recordings", self.api_recordings)
        app.router.add_get("/recordings/{name}", self.get_recording)
        app.router.add_static("/static", ROOT / "static")
        app.on_startup.append(self.on_startup)
        app.on_cleanup.append(self.on_cleanup)
        return app


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--host", default="0.0.0.0")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--data-dir", default=str(REPO / "data" / "recordings"))
    ap.add_argument("--no-record", dest="record", action="store_false", help="do not start recording at launch")
    ap.add_argument("--max-file-mb", type=int, default=20)
    ap.add_argument("--max-total-gb", type=float, default=2.0)
    args = ap.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(message)s", datefmt="%H:%M:%S")
    app = App(args)
    if not app.token:
        log.warning("WISENSE_TOKEN not set: anyone who can reach the port can control the boards")
    web.run_app(app.build(), host=args.host, port=args.port, print=lambda s: log.info(s))


if __name__ == "__main__":
    main()
