"""Persistent memory: projects, learned preferences, conversation history."""
from __future__ import annotations
import json
import re
from datetime import datetime
from pathlib import Path

from .config import SESSION_DIR

_SAFE = re.compile(r"[^A-Za-z0-9_-]+")
PREFS_FILE = SESSION_DIR / "_preferences.json"
MAX_HISTORY = 60          # messages kept on disk per project


def _slug(name: str) -> str:
    return _SAFE.sub("_", str(name)).strip("_").lower()[:40] or "untitled"


class Memory:
    """One project = one JSON file. Preferences are global across projects."""

    def __init__(self, project: str = "default"):
        self.project = _slug(project)
        self.path = SESSION_DIR / f"{self.project}.json"
        self.data = self._load()

    # ---------------------------------------------------------------- io
    def _load(self) -> dict:
        if self.path.exists():
            try:
                return json.loads(self.path.read_text(encoding="utf-8"))
            except (json.JSONDecodeError, OSError):
                pass
        return {
            "project": self.project,
            "created": datetime.now().isoformat(timespec="seconds"),
            "facts": {},        # bpm, key, genre, references...
            "files": [],        # generated MIDI
            "notes": [],        # freeform decisions
            "history": [],      # trimmed conversation
        }

    def save(self) -> None:
        self.data["updated"] = datetime.now().isoformat(timespec="seconds")
        try:
            self.path.write_text(
                json.dumps(self.data, indent=2, ensure_ascii=False),
                encoding="utf-8")
        except OSError:
            pass            # memory is best-effort, never load-bearing

    # ------------------------------------------------------------ writes
    def set_fact(self, key: str, value) -> None:
        self.data["facts"][str(key)] = value
        self.save()

    def add_note(self, text: str) -> None:
        self.data["notes"].append({
            "at": datetime.now().isoformat(timespec="seconds"),
            "text": str(text)[:500],
        })
        self.data["notes"] = self.data["notes"][-40:]
        self.save()

    def add_file(self, description: str) -> None:
        self.data["files"].append({
            "at": datetime.now().strftime("%Y-%m-%d %H:%M"),
            "what": str(description)[:300],
        })
        self.data["files"] = self.data["files"][-60:]
        self.save()

    def record_turn(self, role: str, content: str) -> None:
        if not content:
            return
        self.data["history"].append({"role": role, "content": str(content)[:2000]})
        self.data["history"] = self.data["history"][-MAX_HISTORY:]
        self.save()

    # ------------------------------------------------------------- reads
    def briefing(self) -> str:
        """Compact context block injected into the system prompt."""
        f = self.data.get("facts", {})
        parts = [f"PROJECT: {self.project}"]
        if f:
            parts.append("Known: " + ", ".join(f"{k}={v}" for k, v in f.items()))
        notes = self.data.get("notes", [])[-6:]
        if notes:
            parts.append("Decisions so far:")
            parts += [f"  - {n['text']}" for n in notes]
        files = self.data.get("files", [])[-8:]
        if files:
            parts.append("Recently generated:")
            parts += [f"  - {x['what']}" for x in files]
        prefs = load_preferences()
        if prefs:
            parts.append("User's standing preferences (learned):")
            parts += [f"  - {p}" for p in prefs[-12:]]
        return "\n".join(parts)

    def resume_messages(self, limit: int = 12) -> list[dict]:
        out = []
        for h in self.data.get("history", [])[-limit:]:
            if h.get("role") in ("user", "assistant") and h.get("content"):
                out.append({"role": h["role"], "content": h["content"]})
        return out

    def summary(self) -> str:
        return (f"{self.project} | facts: {len(self.data.get('facts', {}))} | "
                f"files: {len(self.data.get('files', []))} | "
                f"notes: {len(self.data.get('notes', []))}")


# ------------------------------------------------------- global prefs
def load_preferences() -> list[str]:
    if PREFS_FILE.exists():
        try:
            return json.loads(PREFS_FILE.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, OSError):
            return []
    return []


def add_preference(text: str) -> str:
    prefs = load_preferences()
    text = str(text).strip()[:300]
    if text and text not in prefs:
        prefs.append(text)
        try:
            PREFS_FILE.write_text(
                json.dumps(prefs[-50:], indent=2, ensure_ascii=False),
                encoding="utf-8")
        except OSError:
            return "Could not save that preference."
        return f"Saved preference: {text}"
    return "Already knew that."


def list_projects() -> list[str]:
    return sorted(p.stem for p in SESSION_DIR.glob("*.json")
                  if not p.stem.startswith("_"))
