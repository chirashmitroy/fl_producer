"""The link between the agent and the live studio in the browser.

Agent tools run on a worker thread and cannot touch the page directly, so
they post commands here; the desktop shell forwards them to the studio
iframe and routes the answer back. Tools block on that answer on purpose —
a mistyped equation only shows up in the studio's reply, and the agent needs
to see it to fix itself.
"""
from __future__ import annotations
import threading
import time
import uuid


class StudioLink:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._live: dict = {}
        self._at: float = 0.0
        self._push = None               # set by the desktop shell
        self._queue: list[dict] = []    # commands raised before the page was up
        self._waits: dict[str, dict] = {}

    # -------------------------------------------------- browser -> python
    def update_live(self, state: dict) -> None:
        if isinstance(state, dict) and state:
            with self._lock:
                self._live = state
                self._at = time.time()

    def snapshot(self) -> dict:
        with self._lock:
            return dict(self._live)

    def is_fresh(self, within: float = 60.0) -> bool:
        with self._lock:
            return bool(self._live) and (time.time() - self._at) < within

    def resolve(self, req_id: str, reply: dict) -> None:
        """Called when the shell relays a studio.reply."""
        with self._lock:
            slot = self._waits.get(str(req_id))
            if slot is None:
                return
            slot["reply"] = reply
        slot["event"].set()

    # -------------------------------------------------- python -> browser
    def set_pusher(self, fn) -> None:
        with self._lock:
            self._push = fn
            pending, self._queue = self._queue, []
        for cmd in pending:
            try:
                fn(cmd)
            except Exception:
                pass

    def connected(self) -> bool:
        with self._lock:
            return self._push is not None

    def send(self, cmd: dict) -> bool:
        with self._lock:
            fn = self._push
            if fn is None:
                self._queue.append(cmd)
                return False
        try:
            fn(cmd)
            return True
        except Exception:
            return False

    def request(self, action: str, timeout: float = 12.0, **payload) -> dict:
        """Send a command and wait for the studio's answer."""
        req_id = uuid.uuid4().hex[:12]
        event = threading.Event()
        with self._lock:
            self._waits[req_id] = {"event": event, "reply": None}
        cmd = dict(payload)
        cmd.update({"type": "csnister.cmd", "action": action, "id": req_id})

        if not self.send(cmd):
            with self._lock:
                self._waits.pop(req_id, None)
            return {"ok": False,
                    "error": "The studio tab is not open yet. Ask the user to "
                             "click Studio in the header, then try again."}

        if not event.wait(timeout):
            with self._lock:
                self._waits.pop(req_id, None)
            return {"ok": False,
                    "error": f"The studio did not answer within {timeout:g}s. "
                             "It may still be loading."}

        with self._lock:
            slot = self._waits.pop(req_id, None)
        return (slot or {}).get("reply") or {"ok": False, "error": "Empty reply."}


LINK = StudioLink()
