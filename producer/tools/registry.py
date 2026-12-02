"""Tool registry: JSON schemas + implementations, in one place."""
from __future__ import annotations

from ..theory import SCALES, CHORDS, GM_DRUMS
from . import parts, audio, arrange
from .. import memory as mem
from .. import groove as gv
from .studio_schemas import STUDIO_SCHEMAS, STUDIO_IMPL

_SCALES = list(SCALES)
_CHORDS = list(CHORDS)
_DRUMS = sorted(GM_DRUMS)
_GENRES = list(gv.GENRES)


def _fn(name, description, properties, required):
    return {"type": "function", "function": {
        "name": name, "description": description,
        "parameters": {"type": "object", "properties": properties,
                       "required": required}}}


SCHEMAS = [
    _fn("chord_progression",
        "Generate a block-chord progression as a MIDI file.",
        {
            "name": {"type": "string", "description": "short filename, no spaces"},
            "root": {"type": "string",
                     "description": ("note name ONLY — F, C#, Bb. Never a chord "
                                     "name like F#m5 or Ebmin.")},
            "scale": {"type": "string", "enum": _SCALES},
            "degrees": {"type": "array", "items": {"type": "integer"},
                        "description": "scale degrees, e.g. [1,6,3,7]"},
            "qualities": {"type": "array",
                          "items": {"type": "string", "enum": _CHORDS},
                          "description": "one per degree, same length"},
            "bpm": {"type": "number"},
            "bars_each": {"type": "number", "description": "bars per chord, default 1"},
            "octave": {"type": "integer", "description": "default 3"},
            "voicing": {"type": "string",
                        "enum": ["close", "spread", "drop2", "open"]},
            "inversions": {"type": "array", "items": {"type": "integer"}},
        },
        ["name", "root", "scale", "degrees", "qualities", "bpm"]),

    _fn("drum_pattern",
        ("Generate a drum pattern. 'pattern' maps an instrument to a step "
         "string: X=accent, x=normal, o=ghost, .=rest. String length should "
         "equal step_div. Example: {'kick':'X...x...X...x...',"
         "'chh':'..x...x...x...x.','clap':'....X.......X...'}. "
         "Instruments: " + ", ".join(_DRUMS)),
        {
            "name": {"type": "string"},
            "pattern": {"type": "object",
                        "additionalProperties": {"type": "string"}},
            "bpm": {"type": "number"},
            "bars": {"type": "integer", "description": "default 1"},
            "step_div": {"type": "integer", "enum": [8, 16, 32],
                         "description": "steps per bar, default 16"},
            "swing": {"type": "number",
                      "description": "0.5 straight, 0.58 subtle, 0.66 heavy"},
        },
        ["name", "pattern", "bpm"]),

    _fn("bassline",
        ("Generate a bassline. 'steps' is a list of "
         "[scale_degree_or_null, start_beat, duration_beats, velocity]. "
         "Bar 1 spans beats 0-4, bar 2 spans 4-8. null = rest. "
         "VELOCITY IS MIDI LOUDNESS 1-127, NOT DECIBELS — a hard 808 is ~110, "
         "a ghost note ~60. Never pass a negative number. "
         "Example: [[1,0,0.75,110],[1,1.5,0.5,95],[6,2,1,105],[7,3,1,100]]"),
        {
            "name": {"type": "string"},
            "root": {"type": "string",
                     "description": "note name ONLY — F, C#, Bb."},
            "scale": {"type": "string", "enum": _SCALES},
            "steps": {"type": "array", "items": {"type": "array"}},
            "bpm": {"type": "number"},
            "octave": {"type": "integer", "description": "default 1"},
            "swing": {"type": "number"},
        },
        ["name", "root", "scale", "steps", "bpm"]),

    _fn("melody",
        ("Generate a melody. 'steps' is a list of "
         "[scale_degree_or_null, start_beat, duration_beats, velocity]. "
         "null = rest. VELOCITY IS MIDI LOUDNESS 1-127, NOT DECIBELS. "
         "Example: [[1,0,0.5,100],[3,0.5,0.5,90],[null,1,0.5,0],[5,1.5,1.0,110]]"),
        {
            "name": {"type": "string"},
            "root": {"type": "string",
                     "description": "note name ONLY — F, C#, Bb."},
            "scale": {"type": "string", "enum": _SCALES},
            "steps": {"type": "array", "items": {"type": "array"}},
            "bpm": {"type": "number"},
            "octave": {"type": "integer", "description": "default 5"},
            "swing": {"type": "number"},
            "humanize": {"type": "integer", "description": "ms jitter, default 8"},
        },
        ["name", "root", "scale", "steps", "bpm"]),

    _fn("arpeggio",
        "Generate an arpeggiated progression MIDI file.",
        {
            "name": {"type": "string"},
            "root": {"type": "string",
                     "description": "note name ONLY — F, C#, Bb."},
            "scale": {"type": "string", "enum": _SCALES},
            "degrees": {"type": "array", "items": {"type": "integer"}},
            "qualities": {"type": "array",
                          "items": {"type": "string", "enum": _CHORDS}},
            "bpm": {"type": "number"},
            "pattern": {"type": "string",
                        "enum": ["up", "down", "updown", "random"]},
            "rate": {"type": "number",
                     "description": "note length in beats: 0.25=16th, 0.125=32nd"},
            "bars_each": {"type": "number"},
            "octave": {"type": "integer", "description": "default 4"},
            "octave_span": {"type": "integer", "description": "octaves covered"},
            "gate": {"type": "number", "description": "note length ratio, default 0.85"},
        },
        ["name", "root", "scale", "degrees", "qualities", "bpm"]),

    _fn("arrangement",
        ("Generate a COMPLETE song arrangement as a folder of MIDI files — one "
         "set per section, with density, velocity curves, swing, end-of-section "
         "fills and CC74 filter automation applied automatically. Use this when "
         "the user wants a full track, not a loop.\n"
         "ALWAYS pass `genre` — it decides the drum grid, groove, swing and bass "
         "style. Trap gets syncopated 32nd-grid drums and long 808s; house gets "
         "four-on-the-floor and offbeat bass. Getting this wrong makes the whole "
         "track feel like the wrong genre.\n"
         "'sections' is a list of [name, bars]. Section names: intro, build, "
         "verse, pre_chorus, chorus, hook, drop, bridge, breakdown, outro.\n"
         "Song-form (pop/hip-hop): [['intro',8],['verse',16],['pre_chorus',8],"
         "['hook',16],['verse',16],['bridge',8],['hook',16],['outro',8]]\n"
         "Dance-form (house/techno): [['intro',16],['build',16],['drop',32],"
         "['breakdown',16],['drop',32],['outro',16]]\n"
         "degrees/qualities are optional — sensible ones are derived from the "
         "scale."),
        {
            "name": {"type": "string"},
            "root": {"type": "string",
                     "description": "note name ONLY — F, C#, Bb."},
            "scale": {"type": "string", "enum": _SCALES},
            "bpm": {"type": "number"},
            "genre": {"type": "string",
                      "description": ("groove to use. Known: " + ", ".join(_GENRES)
                                      + ". Free text also works — 'C-pop hip hop', "
                                        "'lofi', 'melodic techno' all map correctly.")},
            "degrees": {"type": "array", "items": {"type": "integer"}},
            "qualities": {"type": "array",
                          "items": {"type": "string", "enum": _CHORDS}},
            "sections": {"type": "array", "items": {"type": "array"}},
            "bars_per_chord": {"type": "integer", "description": "default 1"},
            "swing": {"type": "number",
                      "description": "override the genre default (0.5 straight)"},
            "bass_octave": {"type": "integer"},
            "chord_octave": {"type": "integer"},
            "lead_octave": {"type": "integer"},
            "automate_filter": {"type": "boolean"},
        },
        ["name", "root", "scale", "bpm", "genre"]),

    _fn("genre_groove",
        ("Generate a drum loop using a genre's authentic pattern, velocity curve "
         "and swing. Prefer this over drum_pattern when the user names a genre — "
         "it already knows the correct grid and groove."),
        {
            "name": {"type": "string"},
            "genre": {"type": "string",
                      "description": "e.g. trap, drill, boom_bap, house, techno, "
                                     "dnb, afrobeats, reggaeton, amapiano, pop"},
            "bpm": {"type": "number"},
            "bars": {"type": "integer", "description": "default 4"},
            "density": {"type": "string",
                        "enum": ["sparse", "medium", "rolling", "full"]},
            "fill_last_bar": {"type": "boolean"},
        },
        ["name", "genre", "bpm"]),

    _fn("automation_curve",
        ("Write a MIDI CC automation clip — a filter sweep, swell, or riser. "
         "In FL: right-click the target knob, 'Link to controller', then drop "
         "this clip on that channel. CC74 cutoff, CC71 resonance, CC11 "
         "expression, CC1 modwheel."),
        {
            "name": {"type": "string"},
            "cc": {"type": "integer", "description": "74 = filter cutoff"},
            "points": {"type": "array", "items": {"type": "array"},
                       "description": "[[beat, value_0_127], ...] e.g. [[0,25],[16,120]]"},
            "bpm": {"type": "number"},
            "steps": {"type": "integer", "description": "resolution, default 64"},
        },
        ["name", "cc", "points", "bpm"]),

    _fn("analyze_audio",
        ("Analyze a bounced WAV/MP3 for mix critique: tempo, key, frequency band "
         "balance, peak/RMS/crest factor, clipping."),
        {"path": {"type": "string", "description": "full path to the audio file"}},
        ["path"]),

    _fn("remember",
        ("Save a fact about THIS project (bpm, key, genre, reference artists, a "
         "decision made). Call this whenever the user establishes something that "
         "should persist across sessions."),
        {
            "key": {"type": "string",
                    "description": "e.g. bpm, key, genre, references, or 'note'"},
            "value": {"type": "string"},
        },
        ["key", "value"]),

    _fn("remember_preference",
        ("Save a STANDING preference about how this user likes to work — applies "
         "to every project. e.g. 'hates supersaw leads', 'always wants swing "
         "above 56%', 'mixes on Yamaha HS5s'."),
        {"text": {"type": "string"}},
        ["text"]),
] + STUDIO_SCHEMAS


def build_impl(memory: "mem.Memory") -> dict:
    """Bind implementations to the active project memory."""

    def _gen(fn):
        def wrapped(**kw):
            result = fn(**kw)
            memory.add_file(str(result).splitlines()[0])
            return result
        return wrapped

    def remember(key, value):
        if str(key).lower() in ("note", "decision"):
            memory.add_note(value)
            return f"Noted: {value}"
        memory.set_fact(key, value)
        return f"Remembered {key} = {value}"

    return {
        "chord_progression": _gen(parts.chord_progression),
        "drum_pattern": _gen(parts.drum_pattern),
        "bassline": _gen(parts.bassline),
        "melody": _gen(parts.melody),
        "arpeggio": _gen(parts.arpeggio),
        "arrangement": _gen(arrange.arrangement),
        "genre_groove": _gen(parts.genre_groove),
        "automation_curve": _gen(parts.automation_curve),
        "analyze_audio": audio.analyze_audio,
        "remember": remember,
        "remember_preference": mem.add_preference,
        **STUDIO_IMPL,
    }
