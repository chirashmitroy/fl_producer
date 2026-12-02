"""Terminal interface — the fallback when you don't want the window."""
from __future__ import annotations
import sys

from .config import MIDI_OUT, SESSION_DIR, PROVIDERS, available
from .agent import Agent
from .memory import list_projects, load_preferences

BANNER = r"""
  ___  ___  _  _  ___  ___  _____  ___  ___
 / __|/ __|| \| ||_ _|/ __||_   _|| __|| _ \
| (__ \__ \| .` | | | \__ \  | |  | _| |   /
 \___||___/|_|\_||___||___/  |_|  |___||_|_\
           FL Studio AI Producer
"""

HELP = """
  /model <name>      switch LLM (gemini, qwen)
  /models            list providers
  /project <name>    switch or start a project (remembers separately)
  /projects          list saved projects
  /memory            show what it remembers about this project
  /prefs             show learned standing preferences
  /clear             clear conversation (keeps memory)
  /out               show the MIDI output folder
  /help              this
  quit               exit

  The Studio tools need the desktop window (python app.py) — the terminal
  has no browser to run Equation Studio in.
"""


def main(argv: list[str] | None = None) -> int:
    argv = argv if argv is not None else sys.argv[1:]
    project = argv[0] if argv else "default"

    if not available():
        print("No providers configured. Add GEMINI_KEY to .env, "
              "or install Ollama for local models.")
        return 1

    agent = Agent(project=project)
    print(BANNER)
    print(f"  provider : {agent.provider} ({PROVIDERS[agent.provider]['model']})")
    print(f"  project  : {agent.memory.project}")
    print(f"  midi out : {MIDI_OUT}")
    print(f"  sessions : {SESSION_DIR}")
    print("  /help for commands\n")

    while True:
        try:
            line = input("\n> ").strip()
        except (EOFError, KeyboardInterrupt):
            print()
            break
        if not line:
            continue
        if line.lower() in ("quit", "exit", "/quit", "/exit"):
            break

        if line.startswith("/"):
            parts = line.split(maxsplit=1)
            cmd = parts[0].lower()
            arg = parts[1].strip() if len(parts) > 1 else ""
            if cmd == "/help":
                print(HELP)
            elif cmd == "/models":
                for k, v in PROVIDERS.items():
                    mark = "*" if k == agent.provider else " "
                    ready = "" if (v["local"] or v["key"]) else "  (no key)"
                    print(f" {mark} {k:8} {v['label']}{ready}")
            elif cmd == "/model":
                print(f"  -> {arg} ({PROVIDERS[arg]['model']})"
                      if agent.set_provider(arg)
                      else f"  unknown. options: {', '.join(PROVIDERS)}")
            elif cmd == "/project":
                if not arg:
                    print("  usage: /project <name>")
                else:
                    agent.load_project(arg)
                    print(f"  -> project '{agent.memory.project}'")
            elif cmd == "/projects":
                names = list_projects()
                print("  " + ("\n  ".join(names) if names else "(none yet)"))
            elif cmd == "/memory":
                print("\n" + (agent.memory.briefing() or "  (nothing yet)"))
            elif cmd == "/prefs":
                prefs = load_preferences()
                print("  " + ("\n  ".join(prefs) if prefs else "(none learned yet)"))
            elif cmd == "/clear":
                agent.reset()
                print("  conversation cleared (memory kept)")
            elif cmd == "/out":
                print(f"  {MIDI_OUT}")
            else:
                print("  unknown command — /help")
            continue

        agent.send(line)

    print("later.")
    return 0
