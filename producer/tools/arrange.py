"""Full-song arrangement: genre-correct grooves, velocity curves, fills,
automation."""
from __future__ import annotations
from difflib import get_close_matches

from ..theory import chord_tones, pitch_of, degree_semitones, GM_DRUMS, SCALES
from ..midi_engine import write_midi
from ..config import MIDI_OUT
from .. import groove as gv

SECTION_PRESETS = {
    "intro":      {"drums": "sparse",  "bass": False, "chords": True,
                   "lead": False, "intensity": 0.72},
    "build":      {"drums": "rolling", "bass": True,  "chords": True,
                   "lead": False, "intensity": 0.88},
    "verse":      {"drums": "medium",  "bass": True,  "chords": True,
                   "lead": False, "intensity": 0.85},
    "pre_chorus": {"drums": "rolling", "bass": True,  "chords": True,
                   "lead": False, "intensity": 0.92},
    "chorus":     {"drums": "full",    "bass": True,  "chords": True,
                   "lead": True,  "intensity": 1.0},
    "hook":       {"drums": "full",    "bass": True,  "chords": True,
                   "lead": True,  "intensity": 1.0},
    "drop":       {"drums": "full",    "bass": True,  "chords": True,
                   "lead": True,  "intensity": 1.0},
    "bridge":     {"drums": "medium",  "bass": True,  "chords": True,
                   "lead": True,  "intensity": 0.78},
    "breakdown":  {"drums": "none",    "bass": False, "chords": True,
                   "lead": True,  "intensity": 0.7},
    "outro":      {"drums": "sparse",  "bass": False, "chords": True,
                   "lead": False, "intensity": 0.68},
}

DEFAULT_DEGREES = [1, 6, 4, 5]

# Models invent section names ('chorus_drop', 'climax'). Erroring just makes
# them retry the same word, so map near-misses onto a real section.
SECTION_ALIASES = {
    "chorus_drop": "drop", "main_drop": "drop", "climax": "drop",
    "final_drop": "drop", "big_drop": "drop", "peak": "drop",
    "buildup": "build", "build_up": "build", "riser": "build",
    "prechorus": "pre_chorus", "pre-chorus": "pre_chorus",
    "refrain": "chorus", "main": "chorus", "hook_drop": "hook",
    "middle8": "bridge", "middle_8": "bridge", "interlude": "bridge",
    "break": "breakdown", "breakdown_section": "breakdown",
    "intro_section": "intro", "outro_section": "outro", "ending": "outro",
    "verse1": "verse", "verse2": "verse", "verse_1": "verse", "verse_2": "verse",
}


def _resolve_section(name: str) -> str:
    key = str(name).strip().lower().replace(" ", "_").replace("-", "_")
    if key in SECTION_PRESETS:
        return key
    if key in SECTION_ALIASES:
        return SECTION_ALIASES[key]
    for word, target in (("drop", "drop"), ("chorus", "chorus"),
                         ("hook", "hook"), ("verse", "verse"),
                         ("build", "build"), ("break", "breakdown"),
                         ("bridge", "bridge"), ("intro", "intro"),
                         ("outro", "outro")):
        if word in key:
            return target
    near = get_close_matches(key, list(SECTION_PRESETS), n=1, cutoff=0.6)
    if near:
        return near[0]
    raise ValueError(f"Section '{name}' means nothing to me. Use one of: "
                     + ", ".join(SECTION_PRESETS))


def _auto_quality(scale: str, degree: int) -> str:
    sc = SCALES[scale]
    if len(sc) < 7:                       # pentatonic / blues
        return "sus2" if degree % 2 else "min"
    third = degree_semitones(scale, degree + 2) - degree_semitones(scale, degree)
    fifth = degree_semitones(scale, degree + 4) - degree_semitones(scale, degree)
    if fifth == 6:
        return "dim"
    return "min" if third == 3 else "maj"


def _drum_notes(kit, bars, grid, intensity, fill_last_bar):
    """Render a kit across `bars` with shaped velocities and an optional fill."""
    bps = 4.0 / grid
    notes = []
    for bar in range(bars):
        active = dict(kit)
        if fill_last_bar and bar == bars - 1:
            for inst, pat in gv.fill_for(grid).items():
                if any(c != "." for c in pat):
                    active[inst] = pat
        for inst, pat in active.items():
            if inst not in GM_DRUMS:
                continue
            pitch = GM_DRUMS[inst]
            run = 0
            for i, ch in enumerate(pat):
                if ch == ".":
                    run = 0
                    continue
                run += 1
                notes.append({
                    "pitch": pitch,
                    "start_beats": bar * 4.0 + i * bps,
                    "dur_beats": bps * 0.88,
                    "vel": gv.shape(inst, ch, i, grid, run, intensity),
                })
    return notes


def arrangement(name, root, scale, bpm, genre=None, degrees=None,
                qualities=None, sections=None, bars_per_chord=1, swing=None,
                bass_octave=1, chord_octave=3, lead_octave=5,
                automate_filter=True):
    """Generate a complete arrangement as a folder of MIDI files.

    `genre` drives the drum grid, groove, swing and bass style — a trap track
    gets syncopated 32nd-grid drums and long 808s, not four-on-the-floor.
    """
    g_key = gv.resolve(genre)
    g = gv.GENRES[g_key]
    grid = g["grid"]
    swing = g["swing"] if swing is None else float(swing)
    bass_style = g["bass"]

    # Be forgiving: models routinely omit these or mismatch the lengths.
    degrees = list(degrees) if degrees else list(DEFAULT_DEGREES)
    if not qualities:
        qualities = [_auto_quality(scale, d) for d in degrees]
    qualities = list(qualities)
    if len(qualities) < len(degrees):
        qualities += [qualities[i % len(qualities)]
                      for i in range(len(degrees) - len(qualities))]
    else:
        qualities = qualities[:len(degrees)]

    sections = sections or [
        ["intro", 16], ["build", 16], ["drop", 32],
        ["breakdown", 16], ["drop", 32], ["outro", 16],
    ]

    folder = f"{name}_arrangement"
    written, timeline, cursor = [], [], 0
    remapped = []
    prog_len = len(degrees) * int(bars_per_chord)

    for idx, sec in enumerate(sections):
        if not isinstance(sec, (list, tuple)) or len(sec) < 2:
            raise ValueError(
                f"Section {sec!r} must be [name, bar_count], e.g. ['drop', 32].")
        requested = str(sec[0])
        sec_name = _resolve_section(requested)
        preset = SECTION_PRESETS[sec_name]
        if sec_name != requested.strip().lower():
            remapped.append(f"{requested} -> {sec_name}")
        bars = int(sec[1])

        tag = f"{idx+1:02d}_{sec_name}"
        intensity = preset["intensity"]
        timeline.append(f"bar {cursor+1}-{cursor+bars}: {sec_name} ({bars} bars)")
        reps = max(1, bars // max(1, prog_len))

        kit = g["levels"].get(preset["drums"], {})
        if kit:
            fill = sec_name in ("build", "verse", "chorus", "drop",
                                "pre_chorus", "hook", "bridge")
            notes = _drum_notes(kit, bars, grid, intensity, fill)
            if notes:
                p = write_midi(f"{tag}_drums", notes, bpm, swing=swing,
                               subfolder=folder)
                written.append(p.name)

        if preset["chords"]:
            notes, beat = [], 0.0
            for _ in range(reps):
                for deg, qual in zip(degrees, qualities):
                    dur = int(bars_per_chord) * 4.0
                    for pt in chord_tones(root, scale, deg, qual, chord_octave):
                        notes.append({"pitch": pt, "start_beats": beat,
                                      "dur_beats": dur * 0.97,
                                      "vel": int(78 * intensity)})
                    beat += dur
            if notes:
                cc = None
                if automate_filter and sec_name in ("build", "pre_chorus"):
                    cc = [{"cc": 74, "steps": 64,
                           "points": [[0, 30], [bars * 4, 120]]}]
                elif automate_filter and sec_name == "breakdown":
                    cc = [{"cc": 74, "steps": 48,
                           "points": [[0, 110], [bars * 4, 45]]}]
                p = write_midi(f"{tag}_chords", notes, bpm, subfolder=folder,
                               cc_curves=cc)
                written.append(p.name)

        if preset["bass"]:
            notes = []
            for start, dur, vscale in gv.bass_events(bass_style, bars, grid=grid):
                bar_i = int(start // 4)
                deg = degrees[(bar_i // int(bars_per_chord)) % len(degrees)]
                pitch = pitch_of(root, bass_octave) + degree_semitones(scale, deg)
                notes.append({"pitch": pitch, "start_beats": start,
                              "dur_beats": dur,
                              "vel": int(max(30, min(127,
                                                     110 * vscale * intensity)))})
            if notes:
                p = write_midi(f"{tag}_bass", notes, bpm, swing=swing,
                               subfolder=folder)
                written.append(p.name)

        if preset["lead"]:
            notes, beat, rate = [], 0.0, 0.25
            for _ in range(reps):
                for deg, qual in zip(degrees, qualities):
                    tones = chord_tones(root, scale, deg, qual, lead_octave)
                    span = int(bars_per_chord) * 4.0
                    for k in range(int(span / rate)):
                        v = 102 if k % 4 == 0 else (88 if k % 2 == 0 else 76)
                        notes.append({"pitch": tones[k % len(tones)],
                                      "start_beats": beat + k * rate,
                                      "dur_beats": rate * 0.8,
                                      "vel": int(v * intensity)})
                    beat += span
            if notes:
                p = write_midi(f"{tag}_lead", notes, bpm, subfolder=folder,
                               humanize_ms=6, swing=swing)
                written.append(p.name)

        cursor += bars

    minutes = (cursor * 4) / float(bpm)
    lines = [
        f"Arrangement '{name}' — {cursor} bars, ~{minutes:.1f} min at {bpm} BPM",
        f"Groove: {gv.info(g_key)}",
        f"Folder: {MIDI_OUT / folder}",
        "Timeline:",
        *[f"  {t}" for t in timeline],
        f"Files written ({len(written)}):",
        *[f"  {w}" for w in written],
        "",
    ]
    if remapped:
        lines.append("Renamed sections: " + "; ".join(remapped))
    lines += [
        "Baked in: velocity curves, swing, end-of-section fills, and CC74 "
        "filter automation on build/pre-chorus/breakdown chords.",
        "DO BY HAND: 808 slide notes, tape stops, pitch bends.",
    ]
    return "\n".join(lines)
