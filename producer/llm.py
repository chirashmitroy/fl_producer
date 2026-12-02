"""Multi-provider LLM router with retry and automatic fallback."""
from __future__ import annotations
import time

from .config import (PROVIDERS, FALLBACK_ORDER, TEMPERATURE,
                     MAX_TOKENS, LOCAL_NUM_CTX)

# `openai` costs ~600ms to import. Deferring it until the first request
# means the window paints immediately instead of waiting on it.
_clients: dict = {}


class AllProvidersFailed(RuntimeError):
    pass


def _client(name: str):
    if name not in _clients:
        from openai import OpenAI          # lazy — see note above
        p = PROVIDERS[name]
        if not p["key"]:
            raise RuntimeError(
                f"{name} has no API key. Add GEMINI_KEY to your .env file.")
        _clients[name] = OpenAI(base_url=p["base"], api_key=p["key"],
                                timeout=180.0)
    return _clients[name]


def _once(messages, tools, name):
    p = PROVIDERS[name]
    kwargs = dict(model=p["model"], messages=messages, tools=tools,
                  tool_choice="auto", temperature=TEMPERATURE,
                  max_tokens=MAX_TOKENS)
    if p["local"]:
        kwargs["extra_body"] = {"options": {"num_ctx": LOCAL_NUM_CTX}}
    return _client(name).chat.completions.create(**kwargs)


def complete(messages, tools, preferred: str, log=print):
    """Try the preferred provider, then the rest. Returns (message, provider)."""
    chain = [preferred] + [p for p in FALLBACK_ORDER if p != preferred]
    errors: list[str] = []

    for name in chain:
        if name not in PROVIDERS:
            continue
        for attempt in range(3):
            try:
                r = _once(messages, tools, name)
                if name != preferred:
                    log(f"  [fell back to {name}]")
                return r.choices[0].message, name
            except Exception as e:
                s = str(e)
                low = s.lower()
                # Trust the HTTP status when the SDK gives us one. Substring
                # matching on the message is unreliable: Google's 404 body
                # contains "migrate", which naively matches "rate".
                code = getattr(e, "status_code", None) or \
                    getattr(getattr(e, "response", None), "status_code", None)

                if code == 429 or "resource_exhausted" in low or \
                        "rate limit" in low or "quota" in low:
                    wait = 5 * (attempt + 1)
                    log(f"  [{name} rate limited — retry in {wait}s]")
                    time.sleep(wait)
                    continue

                if code == 404 or "not found" in low or "no longer available" in low:
                    model = PROVIDERS[name]["model"]
                    errors.append(f"{name}: model '{model}' not available")
                    log(f"  [{name}: model '{model}' doesn't exist or was "
                        f"retired — update it in .env]")
                    break

                if code in (401, 403) or "api key" in low or "unauthorized" in low:
                    errors.append(f"{name}: auth failed")
                    log(f"  [{name} auth failed — check your key in .env]")
                    break

                if any(k in low for k in
                       ("connection", "refused", "timeout", "unreachable")):
                    errors.append(f"{name}: unreachable")
                    log(f"  [{name} unreachable — is Ollama running?]")
                    break

                errors.append(f"{name}: {s[:100]}")
                log(f"  [{name} error: {s[:140]}]")
                break
        else:
            errors.append(f"{name}: rate limited after 3 tries")

    raise AllProvidersFailed(
        "All providers failed:\n  " + "\n  ".join(errors)
        + "\n\nCheck: GEMINI_KEY in .env, and that Ollama is running for "
          "local models.")
