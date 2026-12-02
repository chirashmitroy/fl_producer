"""Turn an Equation Studio render into .mid files in FL Studio's folder.

The studio evaluates its own formulas — that logic lives in the browser and
stays there. It sends a flat note list per track with swing already applied,
so what FL receives is exactly what the studio played.
"""
from __future__ import annotations
import re
from pathlib import Path

from ..config import MIDI_OUT
from ..midi_engine import write_midi

_SAFE = re.compile(r"[^A-Za-z0-9_-]+")

# Equation Studio instruments -> General MIDI, which is what FPC expects.
ES_DRUM_TO_GM = {
    "kick": 36, "snare": 38, "clap": 39, "hat": 42, "ohat": 46,
    "tom": 45, "rim": 37, "cowbell": 56, "crash": 49, "shaker": 70,
}

MAX_TRACKS = 24
MAX_NOTES = 20000


def _clean(name: str) -> str:
    return _SAFE.sub("_", str(name)).strip("_")[:40] or "track"


def _notes_from(raw) -> list[dict]:
    out = []
    for n in raw or []:
        try:
            pitch = int(n["pitch"])
            start = float(n["start"])
            dur = float(n["dur"])
            vel = int(n.get("vel", 100))
        except (KeyError, TypeError, ValueError):
            continue
        if not (0 <= pitch <= 127) or dur <= 0 or start < 0:
            continue
        out.append({"pitch": pitch, "start_beats": start,
                    "dur_beats": dur, "vel": max(1, min(127, vel))})
    return out


def render(payload: dict, out_dir: Path | None = None) -> dict:
    """payload: {name, bpm, bars, tracks:[{name, drum, notes:[...]}]}

    Returns a summary dict; raises ValueError when there is nothing to write.
    """
    if not isinstance(payload, dict):
        raise ValueError("Expected a JSON object.")

    bpm = float(payload.get("bpm") or 120)
    if not 20 <= bpm <= 300:
        raise ValueError(f"bpm {bpm} is out of range (20-300).")

    song = _clean(payload.get("name") or "studio")
    tracks = payload.get("tracks") or []
    if not isinstance(tracks, list) or not tracks:
        raise ValueError("No tracks to export. Add a track in the studio first.")

    folder = f"{song}_studio"
    base = Path(out_dir) if out_dir else MIDI_OUT
    written, total, skipped = [], 0, []

    for i, t in enumerate(tracks[:MAX_TRACKS]):
        if not isinstance(t, dict):
            continue
        notes = _notes_from(t.get("notes"))[:MAX_NOTES]
        label = _clean(t.get("name") or f"track{i+1}")
        if not notes:
            skipped.append(label)
            continue
        kind = "drums" if t.get("drum") else "melodic"
        path = write_midi(f"{i+1:02d}_{label}_{kind}", notes, bpm,
                          subfolder=folder, out_dir=base)
        written.append(path.name)
        total += len(notes)

    if not written:
        raise ValueError(
            "Every track was silent. Lower the track's threshold, or check the "
            "equation returns values above it.")

    span = max((n["start"] + n["dur"])
               for t in tracks if isinstance(t, dict)
               for n in (t.get("notes") or [])
               if isinstance(n, dict) and "start" in n and "dur" in n)
    bars = span / 4.0

    lines = [
        f"OK. {total} notes across {len(written)} track(s).",
        f"FOLDER: {base / folder}",
        f"COVERS: {bars:.1f} bar(s) at {bpm:g} BPM.",
        "Files: " + ", ".join(written),
        "Refer to these by FILENAME only — they are in the FL browser under "
        "the AI folder, inside " + folder + ".",
    ]
    if skipped:
        lines.append("Silent, not written: " + ", ".join(skipped))

    return {"ok": True, "folder": folder, "files": written,
            "notes": total, "bars": round(bars, 2), "summary": "\n".join(lines)}
