"""Audio analysis for mix critique and reference matching."""
from __future__ import annotations
from pathlib import Path


def analyze_audio(path: str) -> dict:
    """Analyze a bounced WAV/MP3: tempo, key, band balance, dynamics."""
    p = Path(str(path).strip().strip('"').strip("'"))
    if not p.exists():
        return {"error": f"File not found: {p}. Bounce it from FL first "
                         "(File > Export > WAV)."}
    try:
        import numpy as np
        import librosa
    except ImportError:
        return {"error": "librosa not installed. Run: pip install librosa soundfile"}

    y, sr = librosa.load(str(p), sr=44100, mono=True)
    if len(y) < sr * 0.5:
        return {"error": "Clip shorter than 0.5s — nothing to analyze."}

    tempo, _ = librosa.beat.beat_track(y=y, sr=sr)
    tempo = float(np.atleast_1d(tempo)[0])

    chroma = librosa.feature.chroma_cqt(y=y, sr=sr).mean(axis=1)
    keys = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
    root_i = int(np.argmax(chroma))
    maj = sum(chroma[(root_i + i) % 12] for i in (0, 4, 7))
    mnr = sum(chroma[(root_i + i) % 12] for i in (0, 3, 7))
    mode = "major" if maj >= mnr else "minor"

    S = np.abs(librosa.stft(y, n_fft=4096))
    freqs = librosa.fft_frequencies(sr=sr, n_fft=4096)
    bands = {"sub_20_60": (20, 60), "bass_60_250": (60, 250),
             "low_mid_250_500": (250, 500), "mid_500_2k": (500, 2000),
             "high_mid_2k_6k": (2000, 6000), "air_6k_20k": (6000, 20000)}
    energy = {}
    for label, (lo, hi) in bands.items():
        m = (freqs >= lo) & (freqs < hi)
        energy[label] = round(float(20 * np.log10(S[m].mean() + 1e-9)), 1)

    peak = float(np.max(np.abs(y)))
    rms = float(np.sqrt(np.mean(y ** 2)))
    crest = 20 * np.log10(peak / (rms + 1e-9))

    if crest < 7:
        verdict = "OVER-COMPRESSED — under 7dB crest, will sound flat and fatiguing"
    elif crest > 18:
        verdict = "UNDER-COMPRESSED — over 18dB crest, lacks glue and loudness"
    else:
        verdict = "healthy dynamic range"

    return {
        "duration_sec": round(len(y) / sr, 1),
        "tempo_bpm": round(tempo, 1),
        "key_guess": f"{keys[root_i]} {mode}",
        "band_energy_db": energy,
        "peak_dbfs": round(20 * np.log10(peak + 1e-9), 2),
        "rms_dbfs": round(20 * np.log10(rms + 1e-9), 2),
        "crest_factor_db": round(crest, 2),
        "dynamics_verdict": verdict,
        "spectral_centroid_hz": round(
            float(librosa.feature.spectral_centroid(y=y, sr=sr).mean()), 0),
        "clipping": bool(peak >= 0.999),
    }
