"""Local web view of the promise store: `oweit ui`.

Reads and updates the same SQLite file the CLI uses, through the same store functions
(done, snooze). It never calls an LLM.
"""

import json
import mimetypes
import secrets
import shutil
import sqlite3
import tempfile
import threading
import webbrowser
from datetime import date, datetime, time, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import unquote, urlsplit

from oweit import busy, schedule, store

UI_DIR = Path(__file__).parent / "ui"
DEMO_FILE = Path(__file__).parent / "demo" / "promises.json"
SOON_DAYS = 7
SNOOZE_CHOICES = (1, 7)
CSP = (
    "default-src 'self'; img-src 'self' data: blob:; style-src 'self'; script-src 'self'; "
    "font-src 'self'; connect-src 'self'"
)


def _group(row, today: date) -> str:
    if row["status"] == "done":
        return "kept"
    if not row["due"]:
        return "none"
    due = date.fromisoformat(row["due"])
    return "soon" if due <= today + timedelta(days=SOON_DAYS) else "later"


def _header(conn, cfg: dict, now: datetime) -> dict:
    """When the next reminder is due and whether right now is a good time. Read-only."""
    day = now.date().isoformat()
    row = conn.execute("SELECT * FROM days WHERE day=?", (day,)).fetchone()
    nxt = conn.execute(
        "SELECT MIN(remind_on) FROM promises WHERE status='open' AND remind_on>?", (day,)
    ).fetchone()[0]
    out: dict = {"reminder": None, "now": None}
    if row and row["sent_at"]:
        sent = datetime.fromisoformat(row["sent_at"])
        out["reminder"] = f"Reminded you today at {sent:%H:%M}."
        if nxt:
            out["reminder"] += f" Next one: {date.fromisoformat(nxt):%a %d %b}."
    elif row:
        slot = datetime.fromisoformat(row["slot"])
        out["reminder"] = f"Today's reminder is planned for {slot:%H:%M}."
    elif nxt or conn.execute("SELECT 1 FROM promises WHERE status='open'").fetchone():
        due_today = conn.execute(
            "SELECT 1 FROM promises WHERE status='open' AND remind_on<=?", (day,)
        ).fetchone()
        out["reminder"] = (
            "Next reminder: today, on the next check."
            if due_today
            else f"Next reminder: {date.fromisoformat(nxt):%a %d %b}."
        )
    try:
        s = schedule.Settings.from_config(cfg)
    except (ValueError, KeyError):
        return out
    why = busy.reason()
    if not (s.day_start <= now.time() < s.day_end):
        out["now"] = f"Quiet hours: reminders wait until {s.day_start:%H:%M}."
    elif why:
        out["now"] = f"Busy right now ({'Do Not Disturb' if why == 'dnd' else 'full screen'})."
    else:
        out["now"] = f"Free to be reminded (day runs {s.day_start:%H:%M} to {s.day_end:%H:%M})."
    return out


def snapshot(db: Path, cfg: dict, now: datetime | None = None) -> dict:
    now = now or datetime.now()
    out = {
        "db": str(db),
        "today": now.date().isoformat(),
        "imported": False,
        "promises": [],
        "header": {"reminder": None, "now": None},
    }
    if db.is_dir():
        raise OSError(f"{db} is a folder, not a database file")
    if not db.exists():
        return out
    conn = store.connect(db)
    try:
        rows = store.promises(conn, include_done=True)
        out["imported"] = bool(rows) or bool(conn.execute("SELECT 1 FROM seen").fetchone())
        out["promises"] = [
            {
                "id": r["id"],
                "to": r["to_whom"],
                "what": r["what"],
                "quote": r["quote"] or r["what"],
                "channel": r["source"],
                "said": r["msg_ts"],
                "due": r["due"],
                "remind_on": r["remind_on"],
                "group": _group(r, now.date()),
            }
            for r in rows
        ]
        out["header"] = _header(conn, cfg, now)
    finally:
        conn.close()
    return out


class Session:
    """Which database the server reads. `start_demo` swaps it for a throwaway synthetic copy."""

    def __init__(self, db: str | Path):
        self.db = Path(db)
        self.demo_dir: Path | None = None
        self._lock = threading.Lock()

    @property
    def demo(self) -> bool:
        return self.demo_dir is not None

    def start_demo(self) -> None:
        with self._lock:
            if self.demo_dir:
                return
            self.demo_dir = Path(tempfile.mkdtemp(prefix="oweit-demo-"))
            self.db = self.demo_dir / "demo.db"
            build_demo(self.db)

    def cleanup(self) -> None:
        with self._lock:
            if self.demo_dir:
                shutil.rmtree(self.demo_dir, ignore_errors=True)
                self.demo_dir = None


def build_demo(path: Path) -> None:
    """Synthetic promises through the store API. No LLM, no real data."""
    today = date.today()
    conn = store.connect(path)
    try:
        for i, e in enumerate(json.loads(DEMO_FILE.read_text(encoding="utf-8"))):
            due = today + timedelta(days=e["due"]) if e["due"] is not None else None
            said = datetime.combine(today - timedelta(days=e["said_days_ago"]), time(20, 5))
            p = SimpleNamespace(to=e["to"], what=e["what"], due=due, quote=e["quote"])
            store.add_promise(conn, f"demo:{i}", e["channel"], said, p, today)
            if e["done"]:
                conn.execute("UPDATE promises SET status='done' WHERE key=?", (f"demo:{i}",))
        conn.commit()
    finally:
        conn.close()


def make_handler(session: Session, cfg: dict, token: str, port_of):
    class Handler(BaseHTTPRequestHandler):
        server_version = "oweit"

        def log_message(self, *args):
            pass

        def _send(self, code: int, body: bytes, ctype: str) -> None:
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Content-Security-Policy", CSP)
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def _json(self, code: int, obj) -> None:
            self._send(code, json.dumps(obj).encode(), "application/json; charset=utf-8")

        def _allowed(self) -> bool:
            port = port_of()
            return self.headers.get("Host") in (f"127.0.0.1:{port}", f"localhost:{port}")

        def _authed(self) -> bool:
            return secrets.compare_digest(self.headers.get("X-Token", ""), token)

        def do_GET(self):
            if not self._allowed():
                return self._json(403, {"error": "bad host"})
            path = unquote(urlsplit(self.path).path)
            if path == "/api/state":
                if not self._authed():
                    return self._json(403, {"error": "bad token"})
                try:
                    return self._json(200, snapshot(session.db, cfg) | {"demo": session.demo})
                except (sqlite3.Error, OSError) as e:
                    return self._json(500, {"error": str(e), "db": str(session.db)})
            if path.startswith("/api/"):
                return self._json(404, {"error": "not found"})
            self._static(path)

        def _static(self, path: str) -> None:
            target = (UI_DIR / ("index.html" if path == "/" else path.lstrip("/"))).resolve()
            if not target.is_relative_to(UI_DIR.resolve()) or not target.is_file():
                return self._json(404, {"error": "not found"})
            ctype = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
            if target.suffix == ".woff2":
                ctype = "font/woff2"
            elif ctype.startswith("text/") or ctype.endswith("javascript"):
                ctype += "; charset=utf-8"
            self._send(200, target.read_bytes(), ctype)

        def do_POST(self):
            if not self._allowed():
                return self._json(403, {"error": "bad host"})
            if not self._authed():
                return self._json(403, {"error": "bad token"})
            path = urlsplit(self.path).path
            if path == "/api/demo":
                session.start_demo()
                return self._json(200, {"ok": True})
            if path not in ("/api/done", "/api/snooze"):
                return self._json(404, {"error": "not found"})
            try:
                n = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(min(n, 4096)) or b"{}")
                pid, days = body["id"], body.get("days")
                if not isinstance(pid, int) or isinstance(pid, bool):
                    raise ValueError
                if path == "/api/snooze" and days not in SNOOZE_CHOICES:
                    raise ValueError
            except (ValueError, KeyError, TypeError):
                return self._json(400, {"error": "bad request"})
            try:
                conn = store.connect(session.db)
                try:
                    if path == "/api/done":
                        ok = store.set_done(conn, pid)
                    else:
                        ok = store.snooze(conn, pid, date.today() + timedelta(days=days))
                    conn.commit()
                finally:
                    conn.close()
            except (sqlite3.Error, OSError) as e:
                return self._json(500, {"error": str(e), "db": str(session.db)})
            self._json(200 if ok else 404, {"ok": ok})

    return Handler


def make_server(
    db: str | Path, cfg: dict, port: int = 0, demo: bool = False
) -> tuple[ThreadingHTTPServer, str]:
    token = secrets.token_urlsafe(32)
    session = Session(db)
    if demo:
        session.start_demo()  # never opens `db`
    handler = make_handler(session, cfg, token, lambda: httpd.server_address[1])
    httpd = ThreadingHTTPServer(("127.0.0.1", port), handler)
    httpd.session = session
    return httpd, token


def serve(
    db: str | Path, cfg: dict, port: int = 0, open_browser: bool = True, demo: bool = False
) -> None:
    httpd, token = make_server(db, cfg, port, demo)
    url = f"http://127.0.0.1:{httpd.server_address[1]}/"
    where = "demo data, deleted on exit" if demo else f"database: {db}"
    print(f"oweit ui on {url}  ({where})", flush=True)
    print("Ctrl+C to stop.", flush=True)
    if open_browser:
        webbrowser.open(f"{url}#t={token}")
    else:
        print(f"Open {url}#t={token}", flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()
        httpd.session.cleanup()
