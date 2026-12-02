"""Song store for Equation Studio — a drop-in replacement for the Node backend.

One JSON file per song in STUDIO_SONGS, in the same `{id, name, updatedAt,
project}` shape the Express routes used, so the studio's own Library tab works
unchanged. Writes are atomic and every project is size-capped and stripped of
unknown keys, matching the old `lib/validate.js` contract.
"""
from __future__ import annotations
import json
import os
import re
import tempfile
from datetime import datetime, timezone
from pathlib import Path

from ..config import STUDIO_SONGS

MAX_BYTES = 300 * 1024
MAX_TRACKS = 16
MAX_LAYERS = 8
MAX_AUTOS = 24
MAX_NAME = 60

ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,59}$")
_SLUG = re.compile(r"[^a-z0-9]+")

TRACK_KEYS = {
    "id", "name", "hue", "eq", "gate", "volq", "filtq", "panq", "zq",
    "mode", "lanes", "res", "chord", "len", "thr", "hitDeg", "vol", "pan",
    "mute", "solo", "params", "layers",
}
LAYER_KEYS = {"id", "inst", "p", "vol", "pan", "oct", "rev", "dly", "drive", "mute"}
AUTO_KEYS = {"id", "tid", "tname", "lid", "target", "param", "eq", "min", "max", "on"}
PROJECT_KEYS = {"bpm", "key", "scale", "bars", "swing", "master", "fx",
                "tracks", "autos", "name"}


class StoreError(ValueError):
    """Bad input — surfaced to the studio as a 400 with this message."""


def slugify(name: str) -> str:
    s = _SLUG.sub("-", str(name or "").lower()).strip("-")
    return s[:50] or "song"


def _pick(d: dict, allowed: set) -> dict:
    return {k: v for k, v in d.items()
            if k in allowed and not str(k).startswith("_")}


def _num(v, lo, hi, default):
    try:
        return max(lo, min(hi, float(v)))
    except (TypeError, ValueError):
        return default


def validate_project(proj) -> dict:
    """Strip unknown keys and enforce caps. Raises StoreError when unusable."""
    if not isinstance(proj, dict):
        raise StoreError("Project must be a JSON object.")
    if not isinstance(proj.get("tracks"), list):
        raise StoreError("Project needs a 'tracks' list.")

    out = _pick(proj, PROJECT_KEYS)
    out["bpm"] = _num(out.get("bpm"), 20, 300, 96)
    out["key"] = int(_num(out.get("key"), 0, 11, 0))
    out["scale"] = str(out.get("scale", "minor"))[:24]
    out["bars"] = int(_num(out.get("bars"), 1, 32, 2))
    out["swing"] = _num(out.get("swing"), 0, 1, 0)
    out["master"] = _num(out.get("master"), 0, 1.5, 0.8)
    if not isinstance(out.get("fx"), dict):
        out.pop("fx", None)
    if "name" in out:
        out["name"] = str(out["name"])[:MAX_NAME]

    tracks = []
    for t in out["tracks"][:MAX_TRACKS]:
        if not isinstance(t, dict):
            continue
        ct = _pick(t, TRACK_KEYS)
        layers = ct.get("layers") or []
        clean = []
        for l in layers[:MAX_LAYERS]:
            # the studio also accepts the compact ["inst", {...}] form
            if isinstance(l, list) and l:
                clean.append(l[:2])
            elif isinstance(l, dict):
                clean.append(_pick(l, LAYER_KEYS))
        ct["layers"] = clean
        tracks.append(ct)
    out["tracks"] = tracks

    autos = out.get("autos")
    out["autos"] = [_pick(a, AUTO_KEYS) for a in (autos or [])[:MAX_AUTOS]
                    if isinstance(a, dict)]

    if len(json.dumps(out).encode("utf-8")) > MAX_BYTES:
        raise StoreError(
            f"Song is over the {MAX_BYTES // 1024} KB limit. "
            "Remove some tracks or automation lanes.")
    return out


def _path(song_id: str) -> Path:
    return STUDIO_SONGS / f"{song_id}.json"


def check_id(song_id: str) -> str:
    sid = str(song_id or "").strip()
    if not ID_RE.match(sid):
        raise StoreError("Invalid song id.")
    return sid


def write(song_id: str, name: str, project: dict) -> dict:
    """Atomic write so a crash mid-save cannot truncate a song."""
    sid = check_id(song_id)
    clean = validate_project(project)
    doc = {
        "id": sid,
        "name": (str(name or "").strip()[:MAX_NAME] or sid),
        "updatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "project": clean,
    }
    STUDIO_SONGS.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=str(STUDIO_SONGS), suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(doc, fh, indent=2, ensure_ascii=False)
        os.replace(tmp, _path(sid))
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise
    return doc


def read(song_id: str) -> dict | None:
    try:
        sid = check_id(song_id)
    except StoreError:
        return None
    p = _path(sid)
    if not p.is_file():
        return None
    try:
        doc = json.loads(p.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError):
        return None
    return doc if isinstance(doc, dict) and isinstance(doc.get("project"), dict) else None


def remove(song_id: str) -> bool:
    try:
        p = _path(check_id(song_id))
    except StoreError:
        return False
    if p.is_file():
        p.unlink()
        return True
    return False


def summary(doc: dict) -> dict:
    proj = doc.get("project") or {}
    return {
        "id": doc.get("id"),
        "name": doc.get("name"),
        "updatedAt": doc.get("updatedAt"),
        "tracks": len(proj.get("tracks") or []),
        "bpm": proj.get("bpm"),
    }


def all_summaries() -> list[dict]:
    rows = []
    for p in STUDIO_SONGS.glob("*.json"):
        doc = read(p.stem)
        if doc:
            rows.append(summary(doc))
    rows.sort(key=lambda r: str(r.get("updatedAt") or ""), reverse=True)
    return rows
