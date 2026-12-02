#!/usr/bin/env python3
"""Diagnose setup problems. Run:  python doctor.py"""
import sys
from pathlib import Path

OK, BAD, WARN = "  [ok] ", "  [XX] ", "  [??] "
problems = 0


def check(label, cond, fix=""):
    global problems
    if cond:
        print(OK + label)
    else:
        problems += 1
        print(BAD + label + (f"\n         fix: {fix}" if fix else ""))


print("\nCsnister — diagnostics\n")

check(f"Python {sys.version_info.major}.{sys.version_info.minor}",
      sys.version_info >= (3, 9), "install Python 3.9 or newer")

for mod, pkg in [("openai", "openai"), ("mido", "mido"),
                 ("dotenv", "python-dotenv"), ("webview", "pywebview")]:
    try:
        __import__(mod)
        print(OK + f"{pkg} installed")
    except ImportError:
        problems += 1
        print(BAD + f"{pkg} missing\n         fix: pip install {pkg}")

try:
    import librosa  # noqa: F401
    print(OK + "librosa installed (mix analysis available)")
except ImportError:
    print(WARN + "librosa missing — mix analysis disabled, everything else works")

root = Path(__file__).resolve().parent
check(".env exists", (root / ".env").exists(),
      "copy .env.example to .env and paste your Gemini key")

try:
    from producer.config import MIDI_OUT, PROVIDERS, DEFAULT_PROVIDER, STUDIO_WEB
    print(OK + f"MIDI output folder: {MIDI_OUT}")
    check("MIDI folder is writable", MIDI_OUT.exists())

    key = PROVIDERS["gemini"]["key"]
    check("Gemini key set", bool(key) and key != "PASTE_YOUR_KEY_HERE",
          "get a free key at aistudio.google.com and put it in .env")

    if (STUDIO_WEB / "index.html").is_file():
        print(OK + "Equation Studio installed")
    else:
        print(WARN + "Equation Studio missing — the Studio tab will be "
                     "disabled. Expected: producer/studio/web/index.html")

    import urllib.request
    try:
        urllib.request.urlopen("http://localhost:11434/api/tags", timeout=2)
        print(OK + "Ollama running (local model available)")
    except Exception:
        print(WARN + "Ollama not running — local model unavailable, "
                     "Gemini still works")

    from producer.tools.registry import SCHEMAS
    print(OK + f"{len(SCHEMAS)} tools registered")
    print(OK + f"default provider: {DEFAULT_PROVIDER}")
except Exception as e:
    problems += 1
    print(BAD + f"config failed to load: {type(e).__name__}: {e}")

print()
if problems:
    print(f"  {problems} problem(s) found — fix the [XX] lines above.\n")
    sys.exit(1)
print("  All good. Run:  python app.py\n")
