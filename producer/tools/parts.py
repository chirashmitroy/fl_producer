"""Generators for individual musical parts."""
from __future__ import annotations
import random

from ..theory import (SCALES, CHORDS, GM_DRUMS, VELOCITY, NOTE_TO_PC,
                      pitch_of, degree_semitones, chord_tones)
from ..midi_engine import write_midi, describe


def _norm_scale(scale):
    """Models sometimes pass ["pentatonic_min"] instead of "pentatonic_min"."""
    if isinstance(scale, (list, tuple)):
        if not scale:
            raise ValueError("scale is empty. Pass a single scale name string.")
        scale = scale[0]
    return str(scale).strip()


def _norm_root(root):
    """Strip chord suffixes — root must be a note name, not a chord name."""
    r = str(root).strip()
    if r in NOTE_TO_PC:
        return r
    for cand in (r[:2], r[:1]):     # 'F#m5' -> 'F#', 'Ebmin' -> 'Eb'
        if cand in NOTE_TO_PC:
            return cand
    raise ValueError(
        f"root '{root}' is not a note name. Use just the letter and accidental, "
        "e.g. F#, Eb, A — never a chord name like F#m5 or Ebmin.")


def _steps_to_notes(root, scale, steps, octave, default_vel):
    scale = _norm_scale(scale)
    root = _norm_root(root)
    notes = []
    for i, st in enumerate(steps):
        if not isinstance(st, (list, tuple)) or len(st) < 3:
            raise ValueError(
                f"Step {i} is {st!r}. Each step must be "
                "[degree_or_null, start_beat, duration_beats, velocity].")
        deg, start, dur = st[0], st[1], st[2]
        vel = st[3] if len(st) > 3 else default_vel
        if deg is None:
            continue

        # Velocity is MIDI 1-127. Models routinely put dB values (-4, -6)
        # here, which silently clamp to 1 and produce an inaudible file.
        try:
            vel = int(vel)
        except (TypeError, ValueError):
            raise ValueError(
                f"Step {i} has velocity {vel!r}. Velocity must be a number "
                "from 1 to 127.")
        if vel < 1 or vel > 127:
            raise ValueError(
                f"Step {i} has velocity {vel}. Velocity is MIDI loudness from "
                "1 to 127 — NOT decibels. A hard 808 hit is about 110, a ghost "
                "note about 60. Re-send with values in that range.")
        if float(dur) <= 0:
            raise ValueError(
                f"Step {i} has duration {dur}. Duration is in beats and must "
                "be greater than 0 (0.5 = an eighth note).")

        notes.append({
            "pitch": pitch_of(root, octave) + degree_semitones(scale, deg),
            "start_beats": float(start),
            "dur_beats": float(dur),
            "vel": vel,
        })
    if not notes:
        raise ValueError("All steps were rests — nothing to write.")
    return notes


def _density_note(notes, label):
    """Flag output too sparse to be usable, with the fix."""
    span = max((n["start_beats"] + n["dur_beats"]) for n in notes)
    bars = max(1.0, span / 4.0)
    per_bar = len(notes) / bars
    if per_bar < 2:
        return (f"\nWARNING: only {len(notes)} notes across {bars:.0f} bar(s) — "
                f"{per_bar:.1f} per bar. That is too sparse to hear as a "
                f"{label}. Send more steps: a bar has beats 0-4, so a busy part "
                "needs roughly 4-8 steps per bar.")
    return f"\nCOVERS: {bars:.0f} bar(s), {per_bar:.1f} notes per bar."


# --------------------------------------------------------------- tools
def chord_progression(name, root, scale, degrees, qualities, bpm,
                      bars_each=1, octave=3, voicing="close",
                      inversions=None, subfolder=None):
    """Block-chord progression."""
    scale = _norm_scale(scale)
    root = _norm_root(root)
    if len(degrees) != len(qualities):
        raise ValueError(
            f"degrees has {len(degrees)} items but qualities has "
            f"{len(qualities)}. They must be the same length.")
    inversions = list(inversions or []) + [0] * len(degrees)
    notes, beat = [], 0.0
    dur = float(bars_each) * 4.0

    for i, (deg, qual) in enumerate(zip(degrees, qualities)):
        for p in chord_tones(root, scale, deg, qual, octave,
                             inversions[i], voicing):
            notes.append({"pitch": p, "start_beats": beat,
                          "dur_beats": dur * 0.97, "vel": 80})
        beat += dur

    return describe(write_midi(name, notes, bpm, subfolder=subfolder),
                    len(notes))


def drum_pattern(name, pattern, bpm, bars=1, step_div=16,
                 swing=0.0, subfolder=None):
    """pattern: {'kick': 'X...x...X...x...'}  X=accent x=normal o=ghost .=rest"""
    beats_per_step = 4.0 / int(step_div)
    notes = []

    for inst, grid in pattern.items():
        key = str(inst).lower().strip()
        if key not in GM_DRUMS:
            raise ValueError(
                f"Unknown drum '{inst}'. Options: {', '.join(sorted(GM_DRUMS))}")
        pitch = GM_DRUMS[key]
        for bar in range(int(bars)):
            for i, ch in enumerate(str(grid)):
                if ch == ".":
                    continue
                if ch not in VELOCITY:
                    raise ValueError(
                        f"Bad character '{ch}' in '{inst}'. Use X, x, o or .")
                notes.append({
                    "pitch": pitch,
                    "start_beats": bar * 4.0 + i * beats_per_step,
                    "dur_beats": beats_per_step * 0.9,
                    "vel": VELOCITY[ch],
                })

    if not notes:
        raise ValueError("Pattern is all rests — nothing to write.")
    return describe(write_midi(name, notes, bpm, swing=swing,
                               subfolder=subfolder), len(notes))


def bassline(name, root, scale, steps, bpm, octave=1,
             swing=0.0, subfolder=None):
    notes = _steps_to_notes(root, scale, steps, octave, 105)
    for n in notes:
        n["dur_beats"] *= 0.92          # avoid overlap smearing the sub
    path = write_midi(name, notes, bpm, swing=swing, subfolder=subfolder)
    return describe(path, len(notes)) + _density_note(notes, "bassline")


def melody(name, root, scale, steps, bpm, octave=5,
           swing=0.0, humanize=8, subfolder=None):
    notes = _steps_to_notes(root, scale, steps, octave, 95)
    path = write_midi(name, notes, bpm, swing=swing,
                      humanize_ms=int(humanize), subfolder=subfolder)
    return describe(path, len(notes)) + _density_note(notes, "melody")


def arpeggio(name, root, scale, degrees, qualities, bpm, pattern="up",
             rate=0.25, bars_each=1, octave=4, octave_span=1,
             gate=0.85, subfolder=None):
    """Arpeggiate a progression at a fixed rate."""
    scale = _norm_scale(scale)
    root = _norm_root(root)
    if len(degrees) != len(qualities):
        raise ValueError("degrees and qualities must be the same length.")
    notes, beat = [], 0.0
    total = float(bars_each) * 4.0
    rate = float(rate)
    if rate <= 0:
        raise ValueError("rate must be > 0 (0.25 = 16th note).")

    for deg, qual in zip(degrees, qualities):
        tones = chord_tones(root, scale, deg, qual, octave)
        seq = []
        for o in range(max(1, int(octave_span))):
            seq += [t + 12 * o for t in tones]
        if pattern == "down":
            seq = seq[::-1]
        elif pattern == "updown" and len(seq) > 2:
            seq = seq + seq[-2:0:-1]
        elif pattern == "random":
            seq = seq[:]
            random.shuffle(seq)

        for i in range(int(round(total / rate))):
            notes.append({
                "pitch": seq[i % len(seq)],
                "start_beats": beat + i * rate,
                "dur_beats": rate * float(gate),
                "vel": 104 if i % 4 == 0 else 84,
            })
        beat += total

    return describe(write_midi(name, notes, bpm, subfolder=subfolder),
                    len(notes))


def genre_groove(name, genre, bpm, bars=4, density="full",
                 fill_last_bar=True, subfolder=None):
    """Drum loop using a genre's authentic pattern, velocity curve and swing."""
    from .. import groove as gv
    from .arrange import _drum_notes

    key = gv.resolve(genre)
    g = gv.GENRES[key]
    kit = g["levels"].get(str(density).lower())
    if not kit:
        raise ValueError(
            "density must be one of: "
            + ", ".join(k for k in g["levels"] if k != "none"))
    notes = _drum_notes(kit, int(bars), g["grid"], 1.0, bool(fill_last_bar))
    path = write_midi(name, notes, bpm, swing=g["swing"], subfolder=subfolder)
    fill_txt = "an end-of-loop fill" if fill_last_bar else "no fill"
    return (f"{describe(path, len(notes))}\n"
            f"GROOVE: {gv.info(key)}\n"
            f"CONTAINS: {int(bars)} bars at {density} density, per-hit velocity "
            f"variation, swing {g['swing']}, {fill_txt}.\n"
            "DOES NOT CONTAIN: any intro ramp, volume automation, filter "
            "automation, or density change over time. Every bar is the same "
            "density. Do not claim otherwise.")


def automation_curve(name, cc, points, bpm, steps=64, subfolder=None):
    """Write a standalone MIDI CC automation clip.

    points: [[beat, value_0_127], ...]. In FL, right-click any knob ->
    'Link to controller' and move it, then drop this clip on that channel.
    Common: CC74 filter cutoff, CC71 resonance, CC11 expression, CC1 modwheel.
    """
    pts = [[float(b), int(v)] for b, v in points]
    if len(pts) < 2:
        raise ValueError("Need at least 2 points, e.g. [[0,30],[16,120]].")
    last_beat = max(b for b, _ in pts)
    anchor = [{"pitch": 60, "start_beats": 0.0,
               "dur_beats": max(0.25, last_beat), "vel": 1}]
    path = write_midi(name, anchor, bpm, subfolder=subfolder,
                      cc_curves=[{"cc": int(cc), "points": pts,
                                  "steps": int(steps)}])
    return (f"Wrote CC{int(cc)} automation over {last_beat:.0f} beats -> "
            f"{path.name} in {path.parent}. Link it in FL: right-click the "
            "target knob -> Link to controller.")
