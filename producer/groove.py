"""Genre-aware grooves: drum patterns, velocity shaping, fills, bass styles.

Patterns are step strings whose length equals the genre's `grid` (steps per
bar).  X = accent   x = normal   o = ghost   . = rest
Velocity is not taken literally from those characters — `shape()` applies a
per-genre accent curve and humanization so the result breathes.
"""
from __future__ import annotations
import random

# grid   : steps per bar (16 = 16th notes, 32 = 32nd notes)
# swing  : 0.5 straight, 0.54 subtle, 0.58 moderate, 0.62+ heavy
# bass   : which bassline style to use (see bass_events)
# levels : density presets — must include none/sparse/medium/rolling/full
GENRES: dict[str, dict] = {

    "trap": {
        "grid": 32, "swing": 0.52, "bass": "eight_o_eight", "bpm": (130, 160),
        "levels": {
            "none":    {},
            "sparse":  {"chh": "x.......x.......x.......x......."},
            "medium":  {"kick": "X.............x.....x...........",
                        "clap": "................X...............",
                        "chh":  "x.x.x.x.x.x.x.x.x.x.x.x.x.x.x.x."},
            "rolling": {"kick": "X.............x.....x.....x.....",
                        "clap": "................X...............",
                        "chh":  "x.x.x.x.x.x.x.x.x.x.x.x.xxxxxxxx",
                        "rim":  "....o.......o.......o.......o..."},
            "full":    {"kick": "X.............x.....x.....x.....",
                        "clap": "................X...............",
                        "chh":  "x.x.x.x.xxxxx.x.x.x.x.x.xxxxxxxx",
                        "ohh":  "......x...............x.........",
                        "rim":  "....o.......o.......o.......o...",
                        "shaker": "..x...x...x...x...x...x...x...x."},
        },
    },

    "drill": {
        "grid": 32, "swing": 0.55, "bass": "eight_o_eight", "bpm": (138, 150),
        "levels": {
            "none":    {},
            "sparse":  {"chh": "x...x...x...x...x...x...x...x..."},
            "medium":  {"kick": "X...........x.......X...x.......",
                        "snare": "................X...............",
                        "chh":  "x.x.x.x.x.x.x.x.x.x.x.x.x.x.x.x."},
            "rolling": {"kick": "X...........x.......X...x...x...",
                        "snare": "................X.......X.......",
                        "chh":  "x.x.x.xxx.x.x.x.x.x.x.xxx.x.x.x.",
                        "rim":  "........o...............o......."},
            "full":    {"kick": "X...x.......x.......X...x...x...",
                        "snare": "................X.......X...X...",
                        "chh":  "x.xxx.x.x.x.xxx.x.xxx.x.xxxxx.x.",
                        "ohh":  "..............x...............x.",
                        "rim":  "........o...............o......."},
        },
    },

    "boom_bap": {
        "grid": 16, "swing": 0.58, "bass": "root_fifth", "bpm": (82, 96),
        "levels": {
            "none":    {},
            "sparse":  {"kick": "X...............", "chh": "x.x.x.x.x.x.x.x."},
            "medium":  {"kick": "X.......X.......",
                        "snare": "....X.......X...",
                        "chh":  "x.x.x.x.x.x.x.x."},
            "rolling": {"kick": "X.....X.X.......",
                        "snare": "....X.......X...",
                        "chh":  "x.xox.x.x.xox.x."},
            "full":    {"kick": "X.....X.X.....X.",
                        "snare": "....X.......X...",
                        "chh":  "x.xox.x.x.xox.xo",
                        "ohh":  "......x.......x.",
                        "rim":  "..o.......o....."},
        },
    },

    "house": {
        "grid": 16, "swing": 0.54, "bass": "offbeat", "bpm": (118, 128),
        "levels": {
            "none":    {},
            "sparse":  {"kick": "X...X...X...X..."},
            "medium":  {"kick": "X...X...X...X...",
                        "chh":  "..x...x...x...x.",
                        "clap": "....X.......X..."},
            "rolling": {"kick": "X...X...X...X...",
                        "chh":  "..x...x...x...x.",
                        "ohh":  "......x.......x.",
                        "clap": "....X.......X...",
                        "shaker": "x.x.x.x.x.x.x.x."},
            "full":    {"kick": "X...X...X...X...",
                        "chh":  "..x...x...x...x.",
                        "ohh":  "......x.......x.",
                        "clap": "....X.......X...",
                        "perc": "..o...o.o...o..o",
                        "shaker": "x.x.x.x.x.x.x.x."},
        },
    },

    "techno": {
        "grid": 16, "swing": 0.50, "bass": "rolling", "bpm": (125, 140),
        "levels": {
            "none":    {},
            "sparse":  {"kick": "X...............", "chh": "....x.......x..."},
            "medium":  {"kick": "X...X...X...X...", "chh": "..x...x...x...x."},
            "rolling": {"kick": "X...X...X...X...",
                        "chh":  "x.x.x.x.x.x.xxxx",
                        "clap": "....X.......X...",
                        "rim":  "..o...o...o...o."},
            "full":    {"kick": "X...X...X...X...",
                        "chh":  "..x...x...x...x.",
                        "ohh":  "......x.......x.",
                        "clap": "....X.......X...",
                        "perc": "..o...o.o...o..o",
                        "shaker": "x.x.x.x.x.x.x.x."},
        },
    },

    "dnb": {
        "grid": 16, "swing": 0.52, "bass": "sub_long", "bpm": (168, 176),
        "levels": {
            "none":    {},
            "sparse":  {"chh": "x.x.x.x.x.x.x.x."},
            "medium":  {"kick": "X.........X.....",
                        "snare": "....X.......X...",
                        "chh":  "x.x.x.x.x.x.x.x."},
            "rolling": {"kick": "X.........X...X.",
                        "snare": "....X.......X...",
                        "chh":  "x.xox.xox.xox.xo",
                        "ride": "..x...x...x...x."},
            "full":    {"kick": "X...o.....X...X.",
                        "snare": "....X..o....X..o",
                        "chh":  "x.xox.xox.xox.xo",
                        "ohh":  "......x.......x.",
                        "ride": "..x...x...x...x."},
        },
    },

    "afrobeats": {
        "grid": 16, "swing": 0.56, "bass": "offbeat", "bpm": (100, 112),
        "levels": {
            "none":    {},
            "sparse":  {"kick": "X.......X.......", "shaker": "..x...x...x...x."},
            "medium":  {"kick": "X.....X.X.....X.",
                        "clap": "....X.......X...",
                        "shaker": "x.x.x.x.x.x.x.x."},
            "rolling": {"kick": "X.....X.X.....X.",
                        "clap": "....X.......X...",
                        "conga": "..o.o...o.o.o...",
                        "shaker": "x.x.x.x.x.x.x.x."},
            "full":    {"kick": "X.....X.X.....X.",
                        "clap": "....X.......X...",
                        "conga": "..o.o...o.o.o..o",
                        "rim":  "......x.......x.",
                        "shaker": "x.xox.xox.xox.xo"},
        },
    },

    "reggaeton": {
        "grid": 16, "swing": 0.54, "bass": "dembow", "bpm": (88, 100),
        "levels": {
            "none":    {},
            "sparse":  {"kick": "X.......X......."},
            "medium":  {"kick": "X.......X.......",
                        "snare": "...X..X...X..X..",
                        "chh":  "x.x.x.x.x.x.x.x."},
            "rolling": {"kick": "X.......X.......",
                        "snare": "...X..X...X..X..",
                        "chh":  "x.x.x.x.x.x.x.x.",
                        "perc": "..o...o...o...o."},
            "full":    {"kick": "X.......X.......",
                        "snare": "...X..X...X..X..",
                        "chh":  "x.xox.xox.xox.xo",
                        "ohh":  "......x.......x.",
                        "conga": "..o.o...o.o.o..o"},
        },
    },

    "amapiano": {
        "grid": 16, "swing": 0.57, "bass": "log_drum", "bpm": (110, 118),
        "levels": {
            "none":    {},
            "sparse":  {"kick": "X...X...X...X...", "shaker": "..x...x...x...x."},
            "medium":  {"kick": "X...X...X...X...",
                        "chh":  "..x...x...x...x.",
                        "rim":  "....o.......o..."},
            "rolling": {"kick": "X...X...X...X...",
                        "chh":  "x.x.x.x.x.x.x.x.",
                        "rim":  "....o.......o...",
                        "shaker": "..x...x...x...x."},
            "full":    {"kick": "X...X...X...X...",
                        "chh":  "x.xox.xox.xox.xo",
                        "ohh":  "......x.......x.",
                        "rim":  "....o.......o...",
                        "perc": "..o...o.o...o..o",
                        "shaker": "x.x.x.x.x.x.x.x."},
        },
    },

    "pop": {
        "grid": 16, "swing": 0.52, "bass": "root_eighths", "bpm": (100, 120),
        "levels": {
            "none":    {},
            "sparse":  {"kick": "X.......X.......", "chh": "x.x.x.x.x.x.x.x."},
            "medium":  {"kick": "X.......X.......",
                        "snare": "....X.......X...",
                        "chh":  "x.x.x.x.x.x.x.x."},
            "rolling": {"kick": "X.....X.X.......",
                        "snare": "....X.......X...",
                        "chh":  "x.x.x.x.x.x.x.x.",
                        "shaker": "..x...x...x...x."},
            "full":    {"kick": "X.....X.X.......",
                        "snare": "....X.......X...",
                        "chh":  "x.x.x.x.x.x.x.x.",
                        "ohh":  "......x.......x.",
                        "clap": "....X.......X...",
                        "tamb": "..x...x...x...x."},
        },
    },
}

# Free text the model is likely to use, mapped onto a real groove.
ALIASES = {
    "hip hop": "trap", "hiphop": "trap", "rap": "trap", "c-pop": "trap",
    "cpop": "trap", "c-pop hip hop": "trap", "mandopop": "pop",
    "uk drill": "drill", "bronx drill": "drill", "jersey": "drill",
    "boombap": "boom_bap", "boom bap": "boom_bap", "lofi": "boom_bap",
    "lo-fi": "boom_bap", "jazz hop": "boom_bap",
    "deep house": "house", "tech house": "house", "melodic house": "house",
    "afro house": "afrobeats", "amapiano": "amapiano",
    "melodic techno": "techno", "minimal": "techno", "industrial": "techno",
    "drum and bass": "dnb", "drum & bass": "dnb", "jungle": "dnb",
    "liquid": "dnb", "neurofunk": "dnb",
    "afrobeat": "afrobeats", "afro": "afrobeats",
    "latin": "reggaeton", "dembow": "reggaeton",
    "edm": "house", "electronic": "house", "dance": "house",
}


def resolve(genre: str | None) -> str:
    """Map anything the model says onto a known groove. Defaults to house."""
    if not genre:
        return "house"
    g = str(genre).strip().lower().replace("_", " ")
    if g.replace(" ", "_") in GENRES:
        return g.replace(" ", "_")
    if g in ALIASES:
        return ALIASES[g]
    for key, target in ALIASES.items():
        if key in g:
            return target
    for key in GENRES:
        if key.replace("_", " ") in g:
            return key
    return "house"


# ------------------------------------------------------ velocity shaping
BASE_VEL = {"X": 116, "x": 94, "o": 58}

# `down` boosts beat one, `alt` dips the offbeat, `decay` tapers a roll.
ACCENT = {
    "kick":   {"down": 8, "jitter": 4},
    "snare":  {"down": 4, "jitter": 5},
    "clap":   {"down": 4, "jitter": 5},
    "chh":    {"down": 6, "alt": 12, "decay": True, "jitter": 7},
    "ohh":    {"down": 4, "jitter": 6},
    "ride":   {"down": 5, "alt": 8, "jitter": 6},
    "shaker": {"alt": 10, "jitter": 8},
    "perc":   {"alt": 6, "jitter": 8},
    "rim":    {"alt": 6, "jitter": 7},
    "conga":  {"alt": 8, "jitter": 8},
    "tamb":   {"alt": 8, "jitter": 7},
}


def shape(inst: str, char: str, step: int, grid: int,
          run_len: int = 0, intensity: float = 1.0) -> int:
    """Velocity for one hit — accents, roll decay and human jitter."""
    v = BASE_VEL.get(char, 94)
    cfg = ACCENT.get(inst, {"jitter": 5})
    per_beat = grid / 4

    if step % grid == 0:
        v += cfg.get("down", 0)
    elif step % per_beat == 0:
        v += cfg.get("down", 0) * 0.4

    if "alt" in cfg and (step // max(1, per_beat / 4)) % 2:
        v -= cfg["alt"]

    if cfg.get("decay") and run_len > 1:
        v -= min(26, run_len * 5)

    v += random.uniform(-cfg.get("jitter", 5), cfg.get("jitter", 5))
    v *= intensity
    return int(max(20, min(127, v)))


# --------------------------------------------------------------- fills
FILLS = {
    16: {"snare": "............xxxX",
         "tom_high": "............x...",
         "tom_mid":  ".............x..",
         "tom_low":  "..............x."},
    32: {"snare": "........................xxxxxxxX",
         "tom_high": "........................xx......",
         "tom_mid":  "..........................xx....",
         "tom_low":  "............................xx.."},
}


def fill_for(grid: int) -> dict:
    return dict(FILLS.get(grid, FILLS[16]))


# ---------------------------------------------------------- bass styles
def bass_events(style: str, bars: int, kick_grid: str | None = None,
                grid: int = 16) -> list[tuple[float, float, float]]:
    """[(start_beat, duration_beats, velocity_scale)] for one section.

    Each style mirrors how the bass actually behaves in that genre, rather
    than running the same eighth-note pulse everywhere.
    """
    out: list[tuple[float, float, float]] = []

    for bar in range(bars):
        b = bar * 4.0

        if style == "eight_o_eight":
            # long 808s locked to the kick, with a pickup before the bar
            out += [(b + 0.0, 1.75, 1.0), (b + 2.0, 1.25, 0.92)]
            if bar % 2 == 1:
                out.append((b + 3.5, 0.5, 0.85))

        elif style == "offbeat":
            for k in range(4):
                out.append((b + k + 0.5, 0.45, 0.95 if k % 2 else 1.0))

        elif style == "rolling":
            for k in range(8):
                out.append((b + k * 0.5, 0.42, 1.0 if k % 2 == 0 else 0.88))

        elif style == "root_fifth":
            out += [(b + 0.0, 0.9, 1.0), (b + 1.5, 0.4, 0.85),
                    (b + 2.0, 0.9, 0.95), (b + 3.5, 0.4, 0.8)]

        elif style == "sub_long":
            out.append((b + 0.0, 3.8, 1.0))

        elif style == "dembow":
            out += [(b + 0.0, 0.7, 1.0), (b + 1.5, 0.4, 0.85),
                    (b + 2.0, 0.7, 0.95), (b + 3.0, 0.9, 0.9)]

        elif style == "log_drum":
            out += [(b + 0.0, 0.4, 1.0), (b + 0.75, 0.3, 0.8),
                    (b + 1.5, 0.4, 0.9), (b + 2.5, 0.3, 0.85),
                    (b + 3.0, 0.6, 0.95)]

        else:  # root_eighths
            for k in range(8):
                out.append((b + k * 0.5, 0.45, 1.0 if k % 2 == 0 else 0.86))

    return out


def info(genre: str) -> str:
    g = GENRES[resolve(genre)]
    lo, hi = g["bpm"]
    return (f"{resolve(genre)}: grid 1/{g['grid']}, swing {g['swing']}, "
            f"bass '{g['bass']}', typical {lo}-{hi} BPM")
