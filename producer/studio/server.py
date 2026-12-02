"""Local HTTP server for Csnister.

Serving the chat shell and Equation Studio from one origin is what makes the
integration work: the studio runs in a same-origin iframe, so state passes
freely between them, and the studio's own API calls land here in Python
instead of needing the original Node backend.

Bound to 127.0.0.1 only; nothing is reachable from the network.
"""
from __future__ import annotations
import json
import mimetypes
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from ..config import STUDIO_WEB, STUDIO_PORT
from . import songs as store
from . import midi_bridge
from .link import LINK

UI_DIR = Path(__file__).resolve().parent.parent / "ui"
MAX_BODY = 2 * 1024 * 1024

mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("text/css", ".css")


def _safe_join(base: Path, rel: str) -> Path | None:
    """Resolve rel under base, refusing anything that escapes it."""
    try:
        target = (base / rel.lstrip("/")).resolve()
        target.relative_to(base.resolve())
    except (ValueError, OSError):
        return None
    return target


class Handler(BaseHTTPRequestHandler):
    server_version = "Csnister"
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        pass                      # keep the console clean

    # ------------------------------------------------------------ helpers
    def _send(self, code, body: bytes, ctype: str, cache: bool = False):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control",
                         "public, max-age=3600" if cache else "no-store")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _json(self, code, obj):
        self._send(code, json.dumps(obj).encode("utf-8"),
                   "application/json; charset=utf-8")

    def _err(self, code, msg):
        self._json(code, {"error": msg})

    def _no_content(self):
        self.send_response(204)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n <= 0:
            return {}
        if n > MAX_BODY:
            raise store.StoreError(f"Body too large ({n // 1024} KB).")
        return json.loads(self.rfile.read(n).decode("utf-8"))

    def _file(self, path: Path | None):
        if path is None:
            self._err(403, "Forbidden")
            return
        if not path.is_file():
            self._err(404, "Not found")
            return
        ctype = mimetypes.guess_type(str(path))[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype.endswith(("javascript", "json")):
            ctype += "; charset=utf-8"
        self._send(200, path.read_bytes(), ctype,
                   cache=path.suffix in (".js", ".css", ".woff2", ".png", ".svg"))

    @staticmethod
    def _api_path(p: str) -> str | None:
        """Both the shell (/api/...) and the studio (/studio/api/...) land here."""
        for prefix in ("/api/", "/studio/api/"):
            if p.startswith(prefix):
                return p[len(prefix):]
        return None

    # --------------------------------------------------------------- GET
    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        p = self.path.split("?", 1)[0]
        api = self._api_path(p)
        if api is not None:
            self._api_get(api)
            return
        if p in ("/", "/index.html"):
            self._file(UI_DIR / "index.html")
            return
        if p in ("/studio", "/studio/"):
            self._file(STUDIO_WEB / "index.html")
            return
        if p.startswith("/studio/"):
            self._file(_safe_join(STUDIO_WEB, p[len("/studio/"):]))
            return
        self._file(_safe_join(UI_DIR, p))

    def _api_get(self, r: str):
        # The studio probes for this exact name before using the backend.
        if r == "health":
            self._json(200, {"ok": True, "name": "equation-studio",
                             "host": "csnister"})
        elif r == "songs":
            self._json(200, {"songs": store.all_summaries()})
        elif r.startswith("songs/"):
            doc = store.read(r[len("songs/"):])
            self._json(200, doc) if doc else self._err(404, "Song not found")
        elif r == "gallery":
            # Local build: no sharing, so the gallery mirrors your own songs.
            self._json(200, {"items": store.all_summaries()})
        elif r.startswith("gallery/"):
            doc = store.read(r[len("gallery/"):])
            self._json(200, doc) if doc else self._err(404, "Not found")
        elif r == "fl/state":
            self._json(200, {"live": LINK.snapshot(), "fresh": LINK.is_fresh()})
        else:
            self._err(404, "Unknown endpoint")

    # -------------------------------------------------------------- POST
    def do_POST(self):
        r = self._api_path(self.path.split("?", 1)[0])
        if r is None:
            self._err(404, "Unknown endpoint")
            return
        try:
            body = self._body()
            if r == "fl/midi":
                self._json(200, midi_bridge.render(body))
            elif r == "fl/state":
                LINK.update_live(body)
                self._json(200, {"ok": True})
            elif r == "gallery":
                proj = body.get("project", body)
                name = body.get("name") or "shared"
                doc = store.write(store.slugify(name), name, proj)
                self._json(201, {"id": doc["id"], "deleteToken": doc["id"]})
            else:
                self._err(404, "Unknown endpoint")
        except (store.StoreError, ValueError) as e:
            self._err(400, str(e))
        except json.JSONDecodeError:
            self._err(400, "Body was not valid JSON.")
        except Exception as e:
            self._err(500, f"{type(e).__name__}: {e}")

    # --------------------------------------------------------------- PUT
    def do_PUT(self):
        r = self._api_path(self.path.split("?", 1)[0])
        if r is None or not r.startswith("songs/"):
            self._err(404, "Unknown endpoint")
            return
        try:
            body = self._body()
            doc = store.write(r[len("songs/"):], body.get("name"),
                              body.get("project"))
            self._json(200, store.summary(doc))
        except (store.StoreError, ValueError) as e:
            self._err(400, str(e))
        except json.JSONDecodeError:
            self._err(400, "Body was not valid JSON.")

    # ------------------------------------------------------------ DELETE
    def do_DELETE(self):
        r = self._api_path(self.path.split("?", 1)[0])
        if r is None:
            self._err(404, "Unknown endpoint")
            return
        if r.startswith("songs/") or r.startswith("gallery/"):
            ok = store.remove(r.split("/", 1)[1])
            self._no_content() if ok else self._err(404, "Not found")
        else:
            self._err(404, "Unknown endpoint")


_server: ThreadingHTTPServer | None = None
_url: str = ""


def start(port: int | None = None) -> str:
    """Start the server on a daemon thread. Returns the base URL."""
    global _server, _url
    if _server is not None:
        return _url
    want = STUDIO_PORT if port is None else int(port)
    _server = ThreadingHTTPServer(("127.0.0.1", want), Handler)
    _server.daemon_threads = True
    _url = f"http://127.0.0.1:{_server.server_address[1]}"
    threading.Thread(target=_server.serve_forever, daemon=True,
                     name="csnister-http").start()
    return _url


def stop() -> None:
    global _server, _url
    if _server is not None:
        _server.shutdown()
        _server.server_close()
        _server, _url = None, ""


def studio_available() -> bool:
    return (STUDIO_WEB / "index.html").is_file()
