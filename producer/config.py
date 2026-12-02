"""Configuration: paths, providers, env."""
from __future__ import annotations
import os
from pathlib import Path
from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parent.parent
load_dotenv(ROOT / ".env")


def _path(env_key: str, default: Path) -> Path:
    raw = os.getenv(env_key, "").strip().strip('"').strip("'")
    p = Path(raw) if raw else default
    p.mkdir(parents=True, exist_ok=True)
    return p


MIDI_OUT = _path("MIDI_OUT_DIR", ROOT / "midi_out")
SESSION_DIR = _path("SESSION_DIR", ROOT / "sessions")

# ---- Equation Studio -----------------------------------------------------
# Songs the studio saves (replaces the Node backend's data/ folder).
STUDIO_SONGS = _path("STUDIO_SONG_DIR", ROOT / "studio_songs")
# Built Equation Studio assets, served from the local HTTP server.
STUDIO_WEB = Path(__file__).resolve().parent / "studio" / "web"
# 0 = pick any free port. Only ever bound to 127.0.0.1.
STUDIO_PORT = int(os.getenv("STUDIO_PORT", "0"))

PPQ = 480
MAX_TOOL_ROUNDS = 14

PROVIDERS: dict[str, dict] = {
    "gemini": {
        "base": "https://generativelanguage.googleapis.com/v1beta/openai/",
        "key": os.getenv("GEMINI_KEY", "").strip(),
        "model": os.getenv("GEMINI_MODEL", "gemini-3.6-flash").strip(),
        "label": "Gemini Flash — cloud, best musical judgment",
        "local": False,
    },
    "qwen": {
        "base": os.getenv("OLLAMA_BASE", "http://localhost:11434/v1"),
        "key": "ollama",
        "model": os.getenv("QWEN_MODEL", "csnister-qwen"),
        "label": "Qwen 3.5 9B — local, offline",
        "local": True,
    },
}

DEFAULT_PROVIDER = os.getenv("DEFAULT_PROVIDER", "gemini").strip().lower()
if DEFAULT_PROVIDER not in PROVIDERS:
    DEFAULT_PROVIDER = "gemini"

FALLBACK_ORDER = ["gemini", "qwen"]

TEMPERATURE = float(os.getenv("TEMPERATURE", "0.85"))
MAX_TOKENS = int(os.getenv("MAX_TOKENS", "8000"))
LOCAL_NUM_CTX = int(os.getenv("LOCAL_NUM_CTX", "12288"))


def available() -> list[str]:
    return [n for n, p in PROVIDERS.items() if p["local"] or p["key"]]
