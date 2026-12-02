"""Tool schemas for Equation Studio.

Kept apart from registry.py so the studio can be added to the agent with two
lines there. The descriptions carry the equation language itself — the model
has never seen it, so the schema has to teach it.
"""
from __future__ import annotations

from . import studio_tools as st

EQ_LANGUAGE = (
    "EQUATION LANGUAGE — one expression, evaluated once per step.\n"
    "Variables: x = position in beats; i or step = step number; bar; beat; "
    "y = lane (terrain mode only); loop = loop length in beats; "
    "prog = 0..1 through the loop. Any single letter you use (a, k, n ...) "
    "becomes a slider the user can turn.\n"
    "Functions: sin cos tan atan2 exp ln log log2 sqrt abs floor ceil round "
    "sign fract pow mod min max clamp | saw tri sq pulse(x,width) | "
    "rnd(n) noise(x) gauss(x,mid,width) | euclid(i,hits,steps) | "
    "pick(i, a,b,c...) picks from a list by index | sum(...) | "
    "if(test, a, b). Constants: pi tau e phi. Comparisons give 1 or 0.\n"
    "Examples: 'pick(i, 0,3,5,7)' walks a four-note figure; "
    "'euclid(i,5,16)' spreads 5 hits over 16 steps; "
    "'floor(sin(x*0.5)*4)' is a slow sine melody; "
    "'i%4==0' fires on every fourth step."
)

MODE_HELP = (
    "notes = the value is a scale degree (0 = root). "
    "hits = fires whenever the value reaches `threshold`; the pitch is fixed "
    "by hit_degree, which is what drums want. "
    "terrain = the equation is read across every lane y and notes appear "
    "wherever it beats the threshold, giving chords and clouds. "
    "curve = like notes, and the zq value chooses which layer plays."
)


def _fn(name, description, properties, required):
    return {"type": "function", "function": {
        "name": name, "description": description,
        "parameters": {"type": "object", "properties": properties,
                       "required": required}}}


STUDIO_SCHEMAS = [
    _fn("studio_project",
        ("Set Equation Studio's project settings — tempo, key, scale, length. "
         "Do this before adding tracks so the equations are heard in the right "
         "key. The studio shares these with the rest of the session."),
        {
            "bpm": {"type": "number"},
            "key": {"type": "string",
                    "description": "note name: F, C#, Bb ..."},
            "scale": {"type": "string",
                      "description": ("minor, major, dorian, phrygian, lydian, "
                                      "mixolydian, harmonic_minor, "
                                      "pentatonic_min, pentatonic_maj, blues, "
                                      "whole, hirajoshi, arabic, chromatic")},
            "bars": {"type": "integer", "description": "loop length, 1-32"},
            "swing": {"type": "number", "description": "0 straight to 1"},
            "name": {"type": "string"},
        },
        []),

    _fn("studio_track",
        ("Create or rewrite one track in Equation Studio from an equation. "
         "Tracks are matched by name, so calling it again with the same name "
         "edits that track instead of adding another. Use this when the user "
         "wants something generative, evolving or mathematical — a pattern "
         "that changes over the loop rather than a fixed one.\n\n"
         + EQ_LANGUAGE + "\n\nMODES: " + MODE_HELP),
        {
            "name": {"type": "string", "description": "track name, e.g. Kick"},
            "equation": {"type": "string",
                         "description": "the main formula — see the language above"},
            "mode": {"type": "string", "enum": list(st.MODES)},
            "res": {"type": "integer",
                    "description": "steps per beat: 2=8ths, 4=16ths, 8=32nds"},
            "instrument": {"type": "string",
                           "description": ("one voice. Drums: "
                                           + ", ".join(st.DRUM_INSTS)
                                           + ". Pitched: pluck, bass, lead, pad, "
                                             "keys, bell, and others the studio has.")},
            "layers": {"type": "array", "items": {"type": "string"},
                       "description": "several voices stacked on this track"},
            "gate": {"type": "string",
                     "description": "formula; the step is silent when it is below 0.5"},
            "threshold": {"type": "number",
                          "description": "hits/terrain: the level a value must reach"},
            "hit_degree": {"type": "integer",
                           "description": "hits mode: the fixed scale degree"},
            "chord": {"type": "string",
                      "enum": ["single", "octave", "power", "triad",
                               "seventh", "sus", "open"]},
            "lanes": {"type": "integer", "description": "terrain mode: 1-24"},
            "length": {"type": "number",
                       "description": "note length as a fraction of a step, 0-1"},
            "volume_eq": {"type": "string",
                          "description": "formula for velocity, 0-1"},
            "filter_eq": {"type": "string",
                          "description": "formula for filter movement, 0-1"},
            "pan_eq": {"type": "string", "description": "formula for pan, -1 to 1"},
            "params": {"type": "object",
                       "description": "starting values for the single-letter sliders"},
            "mute": {"type": "boolean"},
        },
        ["name"]),

    _fn("studio_read",
        ("Read what is in Equation Studio right now, including anything the "
         "user changed by hand. Do this before editing a track you did not "
         "create, so you keep their work."),
        {}, []),

    _fn("studio_remove_track",
        "Delete a track from Equation Studio.",
        {"name": {"type": "string"}}, ["name"]),

    _fn("studio_preset",
        ("Load one of Equation Studio's built-in presets as a starting point, "
         "then edit its tracks. Replaces everything currently loaded."),
        {"name": {"type": "string",
                  "description": "e.g. Minor Groove, Euclid Groove, 808 Slide, "
                                 "Neon Night Drive"}},
        ["name"]),

    _fn("studio_transport",
        "Start or stop playback in Equation Studio so the user hears the change.",
        {"action": {"type": "string", "enum": ["play", "stop"]}}, []),

    _fn("studio_to_midi",
        ("Render the Equation Studio song to .mid files in FL Studio's watched "
         "folder — one file per track, drums already mapped to GM so they drop "
         "straight onto FPC. Swing and note length match what the studio plays. "
         "Use this once the equations sound right."),
        {"name": {"type": "string", "description": "folder name for the export"}},
        []),
]

STUDIO_IMPL = {
    "studio_project": st.studio_project,
    "studio_track": st.studio_track,
    "studio_read": st.studio_read,
    "studio_remove_track": st.studio_remove_track,
    "studio_preset": st.studio_preset,
    "studio_transport": st.studio_transport,
    "studio_to_midi": st.studio_to_midi,
}
