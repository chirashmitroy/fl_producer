"""MIDI file writer: swing, humanization, CC automation, safe naming."""
from __future__ import annotations
import random
import re
from datetime import datetime
from pathlib import Path

import mido
from mido import Message, MidiFile, MidiTrack, MetaMessage

from .config import MIDI_OUT, PPQ

_SAFE = re.compile(r"[^A-Za-z0-9_-]+")


def _safe_name(name: str) -> str:
    s = _SAFE.sub("_", str(name)).strip("_")
    return s[:48] or "untitled"


def _apply_swing(start_beats: float, swing: float) -> float:
    if not swing or swing <= 0.5:
        return start_beats
    pos16 = start_beats * 4.0
    nearest = round(pos16)
    if abs(pos16 - nearest) < 1e-6 and int(nearest) % 2 == 1:
        return (pos16 + (swing - 0.5) * 0.5) / 4.0
    return start_beats


def _cc_messages(curves, ppq: int):
    out = []
    for c in curves or []:
        cc = int(c.get("cc", 74))
        pts = sorted((float(b), int(v)) for b, v in c.get("points", []))
        if len(pts) < 2:
            continue
        steps = int(c.get("steps", 48))
        first, last = pts[0][0], pts[-1][0]
        span = max(1e-6, last - first)
        for i in range(steps + 1):
            beat = first + span * i / steps
            val = pts[-1][1]
            for j in range(len(pts) - 1):
                b0, v0 = pts[j]
                b1, v1 = pts[j + 1]
                if b0 <= beat <= b1:
                    t = 0 if b1 == b0 else (beat - b0) / (b1 - b0)
                    val = int(round(v0 + (v1 - v0) * t))
                    break
            out.append((int(round(beat * ppq)),
                        Message("control_change", control=cc,
                                value=max(0, min(127, val)), channel=0)))
    return out


def write_midi(name: str, notes: list[dict], bpm: float,
               swing: float = 0.0, humanize_ms: int = 0,
               subfolder: str | None = None, cc_curves=None,
               out_dir: Path | None = None) -> Path:
    """notes: [{pitch, start_beats, dur_beats, vel}] -> written .mid path."""
    if not notes:
        raise ValueError("No notes to write — the pattern produced nothing.")

    base = Path(out_dir) if out_dir else MIDI_OUT
    folder = base / subfolder if subfolder else base
    folder.mkdir(parents=True, exist_ok=True)

    mf = MidiFile(ticks_per_beat=PPQ)
    tr = MidiTrack()
    mf.tracks.append(tr)
    tr.append(MetaMessage("track_name", name=_safe_name(name)))
    tr.append(MetaMessage("set_tempo", tempo=mido.bpm2tempo(float(bpm))))

    ticks_per_ms = (PPQ * float(bpm)) / 60000.0
    events: list[tuple[int, int, int, int]] = []

    for n in notes:
        start = _apply_swing(float(n["start_beats"]), swing)
        s = int(round(start * PPQ))
        if humanize_ms:
            s += int(random.uniform(-humanize_ms, humanize_ms) * ticks_per_ms)
        s = max(0, s)
        dur_ticks = max(1, int(round(float(n["dur_beats"]) * PPQ)))
        vel = max(1, min(127, int(n.get("vel", 100))))
        pitch = max(0, min(127, int(n["pitch"])))
        events.append((s, 1, pitch, vel))
        events.append((s + dur_ticks, 0, pitch, 0))

    events.sort(key=lambda e: (e[0], e[1]))

    merged = [(t, 0, Message("note_on" if on else "note_off",
                             note=p, velocity=v, time=0, channel=0))
              for t, on, p, v in events]
    merged += [(t, -1, m) for t, m in _cc_messages(cc_curves, PPQ)]
    merged.sort(key=lambda e: (e[0], e[1]))

    last = 0
    for tick, _prio, msg in merged:
        msg.time = tick - last
        tr.append(msg)
        last = tick

    stamp = datetime.now().strftime("%H%M%S")
    path = folder / f"{_safe_name(name)}_{stamp}.mid"
    mf.save(path)
    return path


def describe(path: Path, count: int) -> str:
    """Tool-result text. States the path once and forbids restating it."""
    return (f"OK. {count} notes written.\n"
            f"FILENAME: {path.name}\n"
            f"FOLDER: {path.parent}\n"
            "When telling the user, refer to it by FILENAME only. Do NOT retype "
            "the folder path — you will get it wrong and they will not find the "
            "file. Say it is in their FL browser under the AI folder.")
