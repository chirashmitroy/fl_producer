"""Csnister desktop app — native window, HTML/CSS front end, Python backend.

The page is served over a local HTTP server rather than loaded from a file,
which is what lets Equation Studio run in a same-origin iframe beside the
chat and share state with it.
"""
from __future__ import annotations
import json
import queue
import subprocess
import sys
import threading
from pathlib import Path

import webview

from .config import MIDI_OUT, PROVIDERS
from .agent import Agent
from .memory import list_projects, load_preferences
from .studio import server as studio_server
from .studio.link import LINK

UI_FILE = Path(__file__).parent / "ui" / "index.html"

# The window is kept at module level, NOT on the Api instance. pywebview
# introspects the js_api object to build the JS bridge, and a Window reachable
# from it sends that walk into window.native.AccessibilityObject.Bounds.Empty…
# until it blows the recursion limit. Same reason every other piece of state
# on Api is underscore-prefixed.
_WINDOW: "webview.Window | None" = None


class Api:
    """Exposed to JavaScript as window.pywebview.api.

    Only the public methods below should be public — anything else becomes
    part of the JS bridge surface.
    """

    def __init__(self, project: str = "default"):
        self._ready = threading.Event()
        # Every push to JS goes through this queue and one pump thread.
        # Calling evaluate_js inline from a JS-invoked method deadlocks:
        # JavaScript is still awaiting that call while pywebview waits to run
        # the new one. The pump keeps pushes off the calling thread and
        # preserves ordering.
        self._outbox: queue.Queue = queue.Queue()
        threading.Thread(target=self._pump, daemon=True).start()
        self._agent = Agent(project=project, log=self._emit)
        LINK.set_pusher(self._to_studio)

    # ------------------------------------------------------- js bridge
    def _pump(self) -> None:
        while True:
            code = self._outbox.get()
            self._ready.wait()
            win = _WINDOW
            if win is None:
                continue
            try:
                win.evaluate_js(code)
            except Exception:
                pass

    def _js(self, code: str) -> None:
        self._outbox.put(code)

    def _emit(self, text: str) -> None:
        """Agent log callback — may fire from a worker thread."""
        self._js(f"window.push({json.dumps(str(text))})")

    def _busy(self, on: bool, label: str = "") -> None:
        self._js(f"window.setBusy({json.dumps(bool(on))}, {json.dumps(label)})")

    def _to_studio(self, cmd: dict) -> None:
        """Forward an agent command into the studio iframe."""
        self._js(f"window.csnisterStudio && window.csnisterStudio.cmd("
                 f"{json.dumps(json.dumps(cmd))})")

    def _work(self, text: str) -> None:
        try:
            self._agent.send(text)
        except Exception as e:
            self._emit(f"[!] {type(e).__name__}: {e}")
        finally:
            self._busy(False, "ready")

    @staticmethod
    def _prewarm() -> None:
        try:
            import openai  # noqa: F401
        except Exception:
            pass

    # ------------------------------------------------------ js-callable
    def mark_ready(self) -> None:
        self._ready.set()
        # Window is up — pull the heavy import in behind it so the first
        # message doesn't pay the ~600ms openai cost.
        threading.Thread(target=self._prewarm, daemon=True).start()

    def get_state(self) -> dict:
        return {
            "provider": self._agent.provider,
            "providers": [{"id": k, "label": v["label"], "model": v["model"]}
                          for k, v in PROVIDERS.items()],
            "project": self._agent.memory.project,
            "projects": list_projects() or ["default"],
            "midi_out": str(MIDI_OUT),
            "studio": studio_server.studio_available(),
        }

    def send(self, text: str) -> bool:
        threading.Thread(target=self._work, args=(str(text),),
                         daemon=True).start()
        return True

    def set_model(self, name: str) -> bool:
        if self._agent.set_provider(str(name)):
            self._emit(f"[model -> {name} ({PROVIDERS[name]['model']})]")
            return True
        return False

    def set_project(self, name: str) -> bool:
        name = str(name).strip()
        if not name:
            return False
        self._agent.load_project(name)
        self._emit(f"[project -> {self._agent.memory.project}]")
        return True

    def show_memory(self) -> None:
        self._emit("[" + (self._agent.memory.briefing()
                          or "nothing remembered yet") + "]")

    def show_prefs(self) -> None:
        prefs = load_preferences()
        body = "\n".join(f"  - {p}" for p in prefs) if prefs \
            else "  none learned yet"
        self._emit("[Standing preferences:\n" + body + "]")

    def clear_chat(self) -> None:
        self._agent.reset()

    def open_midi(self) -> None:
        path = Path(MIDI_OUT)
        try:
            if sys.platform == "win32":
                subprocess.Popen(["explorer", str(path)])
            elif sys.platform == "darwin":
                subprocess.Popen(["open", str(path)])
            else:
                subprocess.Popen(["xdg-open", str(path)])
        except Exception as e:
            self._emit(f"[!] couldn't open folder: {e}")

    # ------------------------------------------------- studio -> python
    def studio_reply(self, payload: str) -> None:
        """A studio command finished; hand the answer to the waiting tool."""
        try:
            msg = json.loads(payload) if isinstance(payload, str) else payload
        except (json.JSONDecodeError, TypeError):
            return
        if isinstance(msg, dict) and msg.get("id"):
            LINK.resolve(msg["id"], msg)

    def studio_state(self, payload: str) -> None:
        """The studio's contents changed; cache them for the agent to read."""
        try:
            state = json.loads(payload) if isinstance(payload, str) else payload
        except (json.JSONDecodeError, TypeError):
            return
        if not isinstance(state, dict):
            return
        LINK.update_live(state)
        self._sync_memory(state)

    def _sync_memory(self, state: dict) -> None:
        """Keep tempo and key in project memory, so chat and studio agree.

        Only writes when a value actually changed — memory saves to disk on
        every set_fact and the studio pushes state on every edit.
        """
        facts = self._agent.memory.data.get("facts", {})
        wanted = {}
        if state.get("bpm"):
            wanted["bpm"] = str(int(float(state["bpm"])))
        if state.get("keyName") and state.get("scaleName"):
            wanted["key"] = f"{state['keyName']} {state['scaleName']}".lower()
        changed = False
        for k, v in wanted.items():
            if str(facts.get(k, "")).lower() != v.lower():
                self._agent.memory.set_fact(k, v)
                changed = True
        if changed:
            self._agent.refresh_system()


def main(project: str = "default") -> None:
    global _WINDOW

    if not UI_FILE.exists():
        raise SystemExit(f"UI file missing: {UI_FILE}")

    url = studio_server.start()
    api = Api(project)
    _WINDOW = webview.create_window(
        "Csnister — FL Studio AI Producer",
        url,
        js_api=api,
        width=1280, height=820,
        min_size=(900, 600),
        background_color="#06060B",
        text_select=True,
    )
    try:
        webview.start(api.mark_ready, debug=False)
    finally:
        studio_server.stop()
