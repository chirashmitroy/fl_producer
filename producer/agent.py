"""Agent: conversation state and the tool-execution loop."""
from __future__ import annotations
import json
import re
import uuid
from difflib import get_close_matches

from .config import DEFAULT_PROVIDER, PROVIDERS, MAX_TOOL_ROUNDS
from .persona import system_prompt
from .memory import Memory
from .llm import complete, AllProvidersFailed
from .tools.registry import SCHEMAS, build_impl

# Valid parameter names per tool, for repairing mangled keys.
_PARAMS = {sc["function"]["name"]:
           set(sc["function"]["parameters"].get("properties", {}))
           for sc in SCHEMAS}

_DECODER = json.JSONDecoder()


def _clean_args(tool: str, args: dict) -> dict:
    """Repair argument keys before calling.

    Small models emit keys with stray whitespace ('o ctave') or slight
    misspellings. Erroring on those wastes a tool round and they often repeat
    the same mistake, so fix what is unambiguous instead.
    """
    valid = _PARAMS.get(tool)
    if not valid or not isinstance(args, dict):
        return args
    out = {}
    for k, v in args.items():
        key = re.sub(r"\s+", "", str(k))
        if key not in valid:
            near = get_close_matches(key, valid, n=1, cutoff=0.75)
            if near:
                key = near[0]
        out[key] = v
    return out


class _FakeCall:
    """Mimics the OpenAI tool_call shape for calls recovered from text."""

    def __init__(self, name, arguments):
        self.id = "recovered_" + uuid.uuid4().hex[:8]
        self.function = type("F", (), {"name": name, "arguments": arguments})()


def _recover_tool_calls(content: str, valid: set):
    """Pull tool calls out of raw model text.

    Local models wrap calls in whatever tag they feel like — <tool_call>,
    <EXPLANATION>, a markdown fence, or nothing. So don't match on tags: scan
    for JSON objects and keep the ones that name a real tool.
    """
    if not content or "{" not in content:
        return [], []

    found, spans, i = [], [], 0
    while True:
        i = content.find("{", i)
        if i < 0:
            break
        try:
            obj, end = _DECODER.raw_decode(content, i)
        except ValueError:
            i += 1
            continue
        if isinstance(obj, dict) and obj.get("name") in valid:
            args = obj.get("arguments", obj.get("parameters", {}))
            if not isinstance(args, dict):
                args = {}
            found.append(_FakeCall(obj["name"], json.dumps(args)))
            spans.append((i, end))
        i = end
    return found, spans


def _strip_spans(text: str, spans) -> str:
    """Remove recovered JSON (and tag junk around it) from the prose."""
    for a, b in reversed(spans):
        text = text[:a] + text[b:]
    text = re.sub(r"</?[A-Za-z_]+>", " ", text)
    text = re.sub(r"```(?:json)?", " ", text)
    return re.sub(r"\s{2,}", " ", text).strip()


class Agent:
    def __init__(self, project: str = "default", provider: str | None = None,
                 log=print):
        self.log = log
        self.provider = provider or DEFAULT_PROVIDER
        self.load_project(project)

    # ------------------------------------------------------------ state
    def load_project(self, project: str) -> None:
        self.memory = Memory(project)
        self.impl = build_impl(self.memory)
        self.messages = [{"role": "system",
                          "content": system_prompt(self.memory.briefing())}]
        resumed = self.memory.resume_messages()
        if resumed:
            self.messages.extend(resumed)
            self.log(f"  [resumed {len(resumed)} messages from "
                     f"'{self.memory.project}']")

    def refresh_system(self) -> None:
        """Re-inject memory into the system prompt after facts change."""
        self.messages[0] = {"role": "system",
                            "content": system_prompt(self.memory.briefing())}

    def reset(self) -> None:
        self.messages = [{"role": "system",
                          "content": system_prompt(self.memory.briefing())}]

    def set_provider(self, name: str) -> bool:
        if name in PROVIDERS:
            self.provider = name
            return True
        return False

    # ------------------------------------------------------------- loop
    def send(self, user_text: str) -> None:
        self.messages.append({"role": "user", "content": user_text})
        self.memory.record_turn("user", user_text)

        for _ in range(MAX_TOOL_ROUNDS):
            try:
                msg, used = complete(self.messages, SCHEMAS, self.provider,
                                     self.log)
            except AllProvidersFailed as e:
                self.log(f"\n{e}")
                return

            dumped = msg.model_dump(exclude_none=True)
            tool_calls = msg.tool_calls
            content = msg.content

            # Local models sometimes print the call instead of making it.
            if not tool_calls and content:
                recovered, spans = _recover_tool_calls(content, set(self.impl))
                if recovered:
                    tool_calls = recovered
                    content = _strip_spans(content, spans)
                    dumped["content"] = content or None
                    dumped["tool_calls"] = [
                        {"id": t.id, "type": "function",
                         "function": {"name": t.function.name,
                                      "arguments": t.function.arguments}}
                        for t in recovered]
                    self.log(f"  [recovered {len(recovered)} tool call(s) "
                             "from model text]")

            self.messages.append(dumped)

            if content:
                self.log("\n" + content)
                self.memory.record_turn("assistant", content)

            if not tool_calls:
                return

            touched_memory = False
            for tc in tool_calls:
                name = tc.function.name
                fn = self.impl.get(name)
                if fn is None:
                    result = f"ERROR: no such tool '{name}'."
                    self.log(f"  [!] unknown tool {name}")
                else:
                    try:
                        args = json.loads(tc.function.arguments or "{}")
                        args = _clean_args(name, args)
                        result = fn(**args)
                        self.log(f"  [+] {name}: {str(result).splitlines()[0]}")
                        if name in ("remember", "remember_preference"):
                            touched_memory = True
                    except TypeError as e:
                        result = (f"ERROR: wrong arguments for {name}: {e}. "
                                  "Check the schema and retry.")
                        self.log(f"  [!] {name}: {e}")
                    except Exception as e:
                        result = (f"ERROR: {type(e).__name__}: {e}. "
                                  "Fix the arguments and retry.")
                        self.log(f"  [!] {name}: {e}")

                self.messages.append({
                    "role": "tool", "tool_call_id": tc.id, "name": name,
                    "content": json.dumps(result, default=str)[:4000],
                })

            if touched_memory:
                self.refresh_system()

        self.log("  [hit the tool-call limit — ask again to continue]")
