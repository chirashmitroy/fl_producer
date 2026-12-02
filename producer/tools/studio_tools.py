"""Agent tools for Equation Studio.

These drive the studio that is open in the Csnister window: set the project,
write equations onto tracks, hear them, and send the result to FL Studio as
MIDI. Every call waits for the studio's answer so a bad formula comes back as
an error the agent can correct rather than silently doing nothing.
"""
from __future__ import annotations

from ..studio.link import LINK

# Equation Studio's own scale ids, and the names a producer is likely to say.
ES_SCALES = {
    "minor": "minor", "major": "major", "dorian": "dorian",
    "phrygian": "phrygian", "lydian": "lydian", "mixolydian": "mixo",
    "mixo": "mixo", "harmonic_minor": "harm", "harm": "harm",
    "pentatonic_min": "pmin", "pmin": "pmin", "minor_pentatonic": "pmin",
    "pentatonic_maj": "pmaj", "pmaj": "pmaj", "major_pentatonic": "pmaj",
    "blues": "blues", "whole": "whole", "whole_tone": "whole",
    "hirajoshi": "hira", "hira": "hira", "arabic": "arab", "arab": "arab",
    "chromatic": "chrom", "chrom": "chrom",
}
KEY_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
KEY_TO_INT = {
    "C": 0, "B#": 0, "C#": 1, "DB": 1, "D": 2, "D#": 3, "EB": 3, "E": 4,
    "FB": 4, "F": 5, "E#": 5, "F#": 6, "GB": 6, "G": 7, "G#": 8, "AB": 8,
    "A": 9, "A#": 10, "BB": 10, "B": 11, "CB": 11,
}
MODES = ("notes", "hits", "terrain", "curve")
DRUM_INSTS = ("kick", "snare", "clap", "hat", "ohat", "tom", "rim",
              "cowbell", "crash", "shaker")


def _scale(name):
    if name is None:
        return None
    key = str(name).strip().lower().replace(" ", "_").replace("-", "_")
    if key not in ES_SCALES:
        raise ValueError(
            f"Unknown scale '{name}'. Studio scales: minor, major, dorian, "
            "phrygian, lydian, mixolydian, harmonic_minor, pentatonic_min, "
            "pentatonic_maj, blues, whole, hirajoshi, arabic, chromatic.")
    return ES_SCALES[key]


def _key(value):
    if value is None:
        return None
    if isinstance(value, (int, float)):
        return max(0, min(11, int(value)))
    k = str(value).strip().upper()
    if k not in KEY_TO_INT:
        raise ValueError(
            f"Unknown key '{value}'. Use a note name like F, C#, Bb.")
    return KEY_TO_INT[k]


def _fail(reply: dict) -> str:
    return "ERROR: " + str(reply.get("error") or "The studio refused that.")


def _describe(state: dict, lead: str) -> str:
    if not state:
        return lead
    rows = []
    for t in state.get("tracks", []):
        bits = [f"{t.get('name')}: {t.get('mode')}, 1/{t.get('res')}"]
        if t.get("eq"):
            bits.append(f"eq={t['eq']}")
        if t.get("gate"):
            bits.append(f"gate={t['gate']}")
        insts = ", ".join(l.get("inst", "?") for l in t.get("layers", []))
        if insts:
            bits.append(f"[{insts}]")
        if t.get("mute"):
            bits.append("MUTED")
        rows.append("  - " + "  ".join(bits))
    head = (f"{state.get('bpm')} BPM, {state.get('keyName')} "
            f"{state.get('scaleName')}, {state.get('bars')} bars, "
            f"swing {state.get('swing')}")
    return "\n".join([lead, head] + (rows or ["  (no tracks yet)"]))


# ------------------------------------------------------------------ tools
def studio_project(bpm=None, key=None, scale=None, bars=None,
                   swing=None, name=None):
    """Set the studio's project-wide settings."""
    project = {}
    if bpm is not None:
        project["bpm"] = float(bpm)
    if key is not None:
        project["key"] = _key(key)
    if scale is not None:
        project["scale"] = _scale(scale)
    if bars is not None:
        project["bars"] = int(bars)
    if swing is not None:
        project["swing"] = float(swing)
    if name is not None:
        project["name"] = str(name)
    if not project:
        return "Nothing to change — pass at least one setting."

    r = LINK.request("project", project=project)
    if not r.get("ok"):
        return _fail(r)
    return _describe(r.get("state"), "Studio updated.")


def studio_track(name, equation=None, gate=None, mode=None, res=None,
                 instrument=None, layers=None, chord=None, threshold=None,
                 lanes=None, length=None, hit_degree=None, volume_eq=None,
                 filter_eq=None, pan_eq=None, params=None, mute=None):
    """Create or rewrite one track. Matching by name, so calling twice edits."""
    spec = {"name": str(name)}
    if equation is not None:
        spec["eq"] = str(equation)
    if gate is not None:
        spec["gate"] = str(gate)
    if volume_eq is not None:
        spec["volq"] = str(volume_eq)
    if filter_eq is not None:
        spec["filtq"] = str(filter_eq)
    if pan_eq is not None:
        spec["panq"] = str(pan_eq)
    if mode is not None:
        if str(mode) not in MODES:
            raise ValueError(f"mode must be one of: {', '.join(MODES)}")
        spec["mode"] = str(mode)
    if res is not None:
        spec["res"] = int(res)
    if chord is not None:
        spec["chord"] = str(chord)
    if threshold is not None:
        spec["thr"] = float(threshold)
    if lanes is not None:
        spec["lanes"] = int(lanes)
    if length is not None:
        spec["len"] = float(length)
    if hit_degree is not None:
        spec["hitDeg"] = int(hit_degree)
    if mute is not None:
        spec["mute"] = bool(mute)
    if isinstance(params, dict):
        spec["params"] = params
    if layers:
        spec["layers"] = [str(i) for i in layers]
    elif instrument:
        spec["inst"] = str(instrument)

    r = LINK.request("track", spec=spec)
    if not r.get("ok"):
        return _fail(r)

    verb = "Added" if r.get("made") else "Updated"
    lead = f"{verb} track '{name}'."
    if r.get("formulaError"):
        lead += (f"\nFORMULA ERROR: {r['formulaError']} — the track exists but "
                 "makes no sound until the equation parses. Fix and resend.")
    return _describe(r.get("state"), lead)


def studio_remove_track(name):
    """Delete a track from the studio."""
    r = LINK.request("removeTrack", track=str(name))
    if not r.get("ok"):
        return _fail(r)
    return _describe(r.get("state"), f"Removed '{name}'.")


def studio_read():
    """What is in the studio right now, including the user's own edits."""
    r = LINK.request("state", timeout=8.0)
    if r.get("ok"):
        return _describe(r.get("state"), "Studio contents:")
    cached = LINK.snapshot()
    if cached:
        return _describe(cached, "Studio (last known, tab may be closed):")
    return _fail(r)


def studio_preset(name):
    """Load one of the studio's built-in presets as a starting point."""
    r = LINK.request("preset", name=str(name))
    if not r.get("ok"):
        return _fail(r)
    return _describe(r.get("state"), f"Loaded preset '{name}'.")


def studio_transport(action="play"):
    """Start or stop studio playback so the user hears the change."""
    act = str(action).lower()
    if act not in ("play", "stop"):
        raise ValueError("action must be 'play' or 'stop'.")
    r = LINK.request(act)
    return "Playing." if act == "play" and r.get("ok") else (
        "Stopped." if r.get("ok") else _fail(r))


def studio_to_midi(name=None):
    """Render the studio song to .mid files in FL Studio's watched folder."""
    r = LINK.request("export", name=name, timeout=25.0)
    if not r.get("ok"):
        return _fail(r)
    res = r.get("result") or {}
    return res.get("summary") or "Exported."
