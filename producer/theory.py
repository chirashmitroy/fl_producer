"""Music theory primitives."""
from __future__ import annotations

NOTE_TO_PC = {
    'C': 0, 'B#': 0, 'C#': 1, 'Db': 1, 'D': 2, 'D#': 3, 'Eb': 3,
    'E': 4, 'Fb': 4, 'F': 5, 'E#': 5, 'F#': 6, 'Gb': 6, 'G': 7,
    'G#': 8, 'Ab': 8, 'A': 9, 'A#': 10, 'Bb': 10, 'B': 11, 'Cb': 11,
}
PC_TO_NOTE = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']

SCALES = {
    'major':          [0, 2, 4, 5, 7, 9, 11],
    'minor':          [0, 2, 3, 5, 7, 8, 10],
    'harmonic_minor': [0, 2, 3, 5, 7, 8, 11],
    'melodic_minor':  [0, 2, 3, 5, 7, 9, 11],
    'dorian':         [0, 2, 3, 5, 7, 9, 10],
    'phrygian':       [0, 1, 3, 5, 7, 8, 10],
    'lydian':         [0, 2, 4, 6, 7, 9, 11],
    'mixolydian':     [0, 2, 4, 5, 7, 9, 10],
    'locrian':        [0, 1, 3, 5, 6, 8, 10],
    'pentatonic_min': [0, 3, 5, 7, 10],
    'pentatonic_maj': [0, 2, 4, 7, 9],
    'blues':          [0, 3, 5, 6, 7, 10],
    'phrygian_dom':   [0, 1, 4, 5, 7, 8, 10],
}

CHORDS = {
    '5': [0, 7], 'maj': [0, 4, 7], 'min': [0, 3, 7], 'dim': [0, 3, 6],
    'aug': [0, 4, 8], 'sus2': [0, 2, 7], 'sus4': [0, 5, 7],
    'maj6': [0, 4, 7, 9], 'min6': [0, 3, 7, 9], 'maj7': [0, 4, 7, 11],
    'min7': [0, 3, 7, 10], '7': [0, 4, 7, 10], 'min7b5': [0, 3, 6, 10],
    'dim7': [0, 3, 6, 9], 'add9': [0, 4, 7, 14], 'minadd9': [0, 3, 7, 14],
    'maj9': [0, 4, 7, 11, 14], 'min9': [0, 3, 7, 10, 14], '9': [0, 4, 7, 10, 14],
    'min11': [0, 3, 7, 10, 14, 17], 'maj13': [0, 4, 7, 11, 14, 21],
    '7sus4': [0, 5, 7, 10],
}

GM_DRUMS = {
    'kick': 36, 'kick2': 35, 'snare': 38, 'snare2': 40, 'clap': 39,
    'rim': 37, 'chh': 42, 'phh': 44, 'ohh': 46, 'crash': 49, 'crash2': 57,
    'ride': 51, 'ride_bell': 53, 'tom_low': 45, 'tom_mid': 47,
    'tom_high': 50, 'tamb': 54, 'cowbell': 56, 'shaker': 70,
    'perc': 63, 'conga': 64, 'conga_low': 65, 'triangle': 81, 'clave': 75,
}

VELOCITY = {'X': 118, 'x': 94, 'o': 58, 'A': 127}


def pitch_of(root: str, octave: int) -> int:
    if root not in NOTE_TO_PC:
        raise ValueError(f"Unknown root '{root}'.")
    return NOTE_TO_PC[root] + 12 * (int(octave) + 1)


def degree_semitones(scale: str, degree: int) -> int:
    if scale not in SCALES:
        raise ValueError(f"Unknown scale '{scale}'. Options: {', '.join(SCALES)}")
    sc = SCALES[scale]
    idx = int(degree) - 1
    return sc[idx % len(sc)] + 12 * (idx // len(sc))


def chord_tones(root, scale, degree, quality, octave=3, inversion=0, voicing='close'):
    if quality not in CHORDS:
        raise ValueError(f"Unknown chord '{quality}'.")
    base = pitch_of(root, octave) + degree_semitones(scale, degree)
    tones = [base + s for s in CHORDS[quality]]
    for _ in range(max(0, int(inversion))):
        tones = tones[1:] + [tones[0] + 12]
    if voicing == 'spread' and len(tones) > 2:
        tones[1] -= 12
    elif voicing == 'drop2' and len(tones) >= 4:
        tones[-2] -= 12
    elif voicing == 'open' and len(tones) >= 3:
        tones = [tones[0] - 12] + tones[1:]
    return sorted(tones)
