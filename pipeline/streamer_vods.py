"""Collect ranked MLBB drafts from streamers' YouTube past streams.

The collector lists a channel's past live streams with ``yt-dlp``, downloads a
low-resolution video, samples keyframes with ``ffmpeg``, classifies screens with
RapidOCR, matches hero icons against the Moonton portraits and writes ranked games
(5 picks + bans per side + winner) into a game CSV compatible with the rest of
the data pipeline. Raw video and intermediate files stay in ``data/raw/youtube``.
"""

from __future__ import annotations

import argparse
import bisect
import csv
import hashlib
import io
import json
import math
import multiprocessing
import os
import re
import shutil
import statistics
import subprocess
import sys
import tempfile
from collections import Counter
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

from . import config
from .names import normalize_name

RESULT_TOKENS = ("VICTORY", "DEFEAT")
DRAFT_PHRASES = (
    "FASE BAN",
    "TIM LAWAN MEMILIH",
    "TIMMU MEMILIH",
    "MUSUH MEMILIH",
    "HARUS BAN",
    "PERLIHATKAN DAHULU",
    "BAN PHASE",
    "ENEMY IS PICKING",
    "YOUR TEAM IS PICKING",
    "ALLY TEAM PICK",
    "ENEMY TEAM PICK",
    "YOUR TEAM HAS THE FIRST PICK",
    "WHO TO BAN",
    "SELECTING HERO",
)
GRID_TABS = ("SEMUA", "TANK", "FIGHTER", "ASSASSIN", "MARKSMAN", "MAGE", "SUPPORT")
LOBBY_PHRASES = ("MULAI GAME", "MULAI", "RANKED", "PERINGKAT", "MENCARI LAWAN")
POSTGAME_PHRASES = ("MVP", "SCOREBOARD", "KDA", "TOTAL GOLD", "MATCH RESULT", "DAMAGE DEALT")
RANK_TIERS = (
    "MYTHIC",
    "IMMORTAL",
    "LEGEND",
    "EPIC",
    "GRANDMASTER",
    "MASTER",
    "ELITE",
    "WARRIOR",
    "GLORY",
    "HONOR",
)

_RESULT_RE = re.compile(r"(?<![A-Z0-9])(?:" + "|".join(RESULT_TOKENS) + r")(?![A-Z0-9])")
_RANK_TIER_RE = re.compile(r"(?<![A-Z0-9])(?:" + "|".join(RANK_TIERS) + r")(?![A-Z0-9])")
_RANK_COUNTER_RE = re.compile(r"\bRANK\s*\d+\b|\b\d+\s*(?:★|STAR)\b|\bMMR\b")


def _norm(text: str) -> str:
    cleaned = re.sub(r"[^A-Z0-9★ ]+", " ", str(text).upper())
    return " ".join(cleaned.split())


def _joined(words: list[str]) -> str:
    return " ".join(part for part in (_norm(word) for word in words) if part)


def classify_screen(words: list[str]) -> str:
    """Return ``result``, ``draft``, ``lobby`` or ``other`` from OCR words."""
    joined = _joined(words)
    if not joined:
        return "other"
    if _RESULT_RE.search(joined):
        return "result"
    if any(phrase in joined for phrase in DRAFT_PHRASES):
        return "draft"
    tokens = set(joined.split())
    role_tabs = GRID_TABS[1:]
    if ("SEMUA" in tokens or "ALL" in tokens) and all(tab in tokens for tab in role_tabs):
        return "draft"
    if any(phrase in joined for phrase in LOBBY_PHRASES):
        return "lobby"
    if any(phrase in joined for phrase in POSTGAME_PHRASES):
        return "postgame"
    return "other"


def group_events(screens: list[dict], screen: str, max_gap_s: float = 60.0) -> list[list[dict]]:
    """Group frames of one screen type, splitting when the time gap is too large."""
    frames = sorted((f for f in screens if f.get("screen") == screen), key=lambda f: f["t"])
    groups: list[list[dict]] = []
    for frame in frames:
        if groups and frame["t"] - groups[-1][-1]["t"] <= max_gap_s:
            groups[-1].append(frame)
        else:
            groups.append([frame])
    return groups


def _result_winner(frames: list[dict]) -> int:
    blue_win = 0
    for frame in frames:
        joined = _joined(frame.get("words") or [])
        if re.search(r"(?<![A-Z0-9])VICTORY(?![A-Z0-9])", joined):
            blue_win = 1
        elif re.search(r"(?<![A-Z0-9])DEFEAT(?![A-Z0-9])", joined):
            blue_win = 0
    return blue_win


def pair_drafts_with_results(
    sessions: list[list[dict]],
    results: list[list[dict]],
    min_gap_s: float = 120.0,
    max_gap_s: float = 2700.0,
) -> list[dict]:
    """Pair each result event with the latest unpaired draft that ended before it."""
    pairs: list[dict] = []
    used: set[int] = set()
    ordered_results = sorted(results, key=lambda event: event[0]["t"])
    for result in ordered_results:
        result_t = result[0]["t"]
        best_index = None
        best_end = None
        for index, session in enumerate(sessions):
            if index in used or not session:
                continue
            end_s = session[-1]["t"]
            gap = result_t - end_s
            if end_s <= result_t and min_gap_s <= gap <= max_gap_s:
                if best_end is None or end_s > best_end:
                    best_end = end_s
                    best_index = index
        if best_index is None:
            continue
        used.add(best_index)
        session = sessions[best_index]
        pairs.append(
            {
                "session": session,
                "result": result,
                "start_s": session[0]["t"],
                "end_s": session[-1]["t"],
                "result_s": result_t,
                "blue_win": _result_winner(result),
            }
        )
    return pairs


_RANKED_MODE_RE = re.compile(r"(?<![A-Z0-9])RANKED(?![A-Z0-9])")


def _rank_signal_kind(words: list[str]) -> str | None:
    joined = _joined(words)
    if _RANK_TIER_RE.search(joined) or _RANK_COUNTER_RE.search(joined):
        return "badge"
    if _RANKED_MODE_RE.search(joined):
        return "mode"
    return None


def _placeholders_present(session: list[dict]) -> bool:
    joined = _joined([word for frame in session for word in (frame.get("words") or [])])
    return all(f"PLAYER {i}" in joined for i in range(1, 6))


def verify_ranked(screens: list[dict], session: list[dict], result: list[dict]) -> tuple[bool, str]:
    """Require a ranked lobby signal (or post-result rank/MMR signal)."""
    start = session[0]["t"]
    lobby_words = [
        word
        for frame in screens
        if frame.get("screen") == "lobby" and start - 600 <= frame["t"] < start
        for word in (frame.get("words") or [])
    ]
    evidence = ""
    lobby_kind = _rank_signal_kind(lobby_words)
    if lobby_kind == "badge":
        evidence = "lobby_rank_badge"
    elif lobby_kind == "mode":
        evidence = "lobby_ranked_mode"
    else:
        result_end = result[-1]["t"]
        post_words = [
            word
            for frame in screens
            if frame.get("screen") == "lobby" and result_end <= frame["t"] <= result_end + 180
            for word in (frame.get("words") or [])
        ]
        if _rank_signal_kind(post_words):
            evidence = "post_result_rank"
    if not evidence:
        return False, ""
    if _placeholders_present(session):
        evidence += "+placeholders"
    return True, evidence


SLOT_MIN_SCORE = 0.75
SLOT_MIN_MARGIN = 0.08
# Some hero portraits (Gloo, Saber, Minotaur, Lukas, ...) score 0.62-0.75
# with a large margin, while empty/question-mark slots stay below 0.6 or have
# a small margin (< 0.1); accept the former without loosening the margin rule.
SLOT_FALLBACK_SCORE = 0.62
SLOT_FALLBACK_MARGIN = 0.15
# Empty ban slots are smooth red/blue gradients (grayscale std ~1-4); real
# hero icons have texture (std > ~7). Reject near-uniform crops even when a
# gradient happens to correlate with a portrait.
SLOT_MIN_TEXTURE = 5.0


def _slot_quality_ok(score: float, margin: float) -> bool:
    if score >= SLOT_MIN_SCORE and margin >= SLOT_MIN_MARGIN:
        return True
    return score >= SLOT_FALLBACK_SCORE and margin >= SLOT_FALLBACK_MARGIN


def _slot_texture_ok(crop_rgb: np.ndarray) -> bool:
    image = np.asarray(crop_rgb, dtype=np.float32)
    if image.size == 0:
        return False
    gray = image.mean(axis=2) if image.ndim == 3 else image
    return float(gray.std()) >= SLOT_MIN_TEXTURE
# Below 480p the 26-28px ban circles shrink to ~20px and template scores drift
# into the accept range by chance (640x360 Dagon VODs), so bans are left empty.
MIN_BAN_MATCH_WIDTH = 700
ICON_SIZE = 64
_MASK_RADIUS = 28.0
_YY, _XX = np.mgrid[0:ICON_SIZE, 0:ICON_SIZE]
_CENTER = (ICON_SIZE - 1) / 2.0
_ICON_MASK = (((_XX - _CENTER) ** 2 + (_YY - _CENTER) ** 2) <= _MASK_RADIUS**2).astype(np.float32)


def _r(x0: float, y0: float, x1: float, y1: float) -> tuple[float, float, float, float]:
    return (round(x0, 4), round(y0, 4), round(x1, 4), round(y1, 4))


# Calibrated on a real 854x480 Sorman draft frame: tight face boxes for the ally
# pick circles, the enemy banner cards, and the 28px top ban icons.
LAYOUT_FULL_720P: dict[str, list[tuple[float, float, float, float]]] = {
    "blue_picks": [
        _r(0.0492, 0.1021, 0.1030, 0.1979),
        _r(0.0492, 0.2438, 0.1030, 0.3396),
        _r(0.0492, 0.3833, 0.1030, 0.4792),
        _r(0.0492, 0.5187, 0.1030, 0.6146),
        _r(0.0492, 0.6625, 0.1030, 0.7583),
    ],
    "red_picks": [
        _r(0.8782, 0.0979, 0.9532, 0.2021),
        _r(0.8782, 0.2396, 0.9532, 0.3438),
        _r(0.8782, 0.3792, 0.9532, 0.4833),
        _r(0.8782, 0.5146, 0.9532, 0.6188),
        _r(0.8782, 0.6583, 0.9532, 0.7625),
    ],
    "blue_bans": [
        _r(0.0340, 0.0062, 0.0667, 0.0646),
        _r(0.0826, 0.0062, 0.1153, 0.0646),
        _r(0.1311, 0.0062, 0.1639, 0.0646),
        _r(0.1803, 0.0062, 0.2131, 0.0646),
        _r(0.2289, 0.0062, 0.2617, 0.0646),
    ],
    "red_bans": [
        _r(0.7412, 0.0062, 0.7740, 0.0646),
        _r(0.7892, 0.0062, 0.8220, 0.0646),
        _r(0.8384, 0.0062, 0.8712, 0.0646),
        _r(0.8876, 0.0062, 0.9204, 0.0646),
        _r(0.9368, 0.0062, 0.9696, 0.0646),
    ],
}
LAYOUT_KEYS = ("blue_picks", "red_picks", "blue_bans", "red_bans")


def _r_px(x0: float, y0: float, x1: float, y1: float, width: int = 854, height: int = 480) -> tuple[float, float, float, float]:
    """Normalize a pixel box measured on an 854x480 draft frame."""
    return _r(x0 / width, y0 / height, x1 / width, y1 / height)


# Second UI scale seen on HIKARI Mlbb (854x480): smaller 26px ban circles inset
# from the corners (ally group x 46-229, enemy group x 623-806, y 6-32).
LAYOUT_COMPACT_480P: dict[str, list[tuple[float, float, float, float]]] = {
    "blue_picks": LAYOUT_FULL_720P["blue_picks"],
    "red_picks": LAYOUT_FULL_720P["red_picks"],
    "blue_bans": [
        _r_px(46 + i * 39.25, 6, 72 + i * 39.25, 32) for i in range(5)
    ],
    "red_bans": [
        _r_px(623 + i * 39.25, 6, 649 + i * 39.25, 32) for i in range(5)
    ],
}
# Soloz (854x480): wider top ban row, 30px circles at y 3-33, centers x
# 42 + i*43.25 (ally) and 640 + i*43 (enemy).
LAYOUT_WIDE_480P: dict[str, list[tuple[float, float, float, float]]] = {
    "blue_picks": LAYOUT_FULL_720P["blue_picks"],
    "red_picks": LAYOUT_FULL_720P["red_picks"],
    "blue_bans": [
        _r_px(42 + i * 43.25 - 15, 3, 42 + i * 43.25 + 15, 33) for i in range(5)
    ],
    "red_bans": [
        _r_px(640 + i * 43 - 15, 3, 640 + i * 43 + 15, 33) for i in range(5)
    ],
}
# MAKDI OFFICIAL (854x480): game viewport shifted down ~28px by a stream
# header, 28px ban circles at y 32-60, centers x 69 + i*40.25 (ally) and
# 624 + i*40.25 (enemy).
LAYOUT_SHIFTED_480P: dict[str, list[tuple[float, float, float, float]]] = {
    "blue_picks": LAYOUT_FULL_720P["blue_picks"],
    "red_picks": LAYOUT_FULL_720P["red_picks"],
    "blue_bans": [
        _r_px(69 + i * 40.25 - 14, 32, 69 + i * 40.25 + 14, 60) for i in range(5)
    ],
    "red_bans": [
        _r_px(624 + i * 40.25 - 14, 32, 624 + i * 40.25 + 14, 60) for i in range(5)
    ],
}
# MAKDI OFFICIAL at Epic rank (3 bans per side, still shifted down): 30px
# circles at y 32-62, centers x 72 + i*49.5 (ally) and 683 + i*49.5 (enemy).
LAYOUT_SHIFTED_3BAN: dict[str, list[tuple[float, float, float, float]]] = {
    "blue_picks": LAYOUT_FULL_720P["blue_picks"],
    "red_picks": LAYOUT_FULL_720P["red_picks"],
    "blue_bans": [
        _r_px(72 + i * 49.5 - 15, 32, 72 + i * 49.5 + 15, 62) for i in range(3)
    ],
    "red_bans": [
        _r_px(683 + i * 49.5 - 15, 32, 683 + i * 49.5 + 15, 62) for i in range(3)
    ],
}
# Soloz at Epic rank (854x480, 3 bans per side): 30px circles at y 4-34,
# centers x 46 + i*53 (ally) and 702 + i*53 (enemy).
LAYOUT_WIDE_3BAN: dict[str, list[tuple[float, float, float, float]]] = {
    "blue_picks": LAYOUT_FULL_720P["blue_picks"],
    "red_picks": LAYOUT_FULL_720P["red_picks"],
    "blue_bans": [
        _r_px(46 + i * 53 - 15, 4, 46 + i * 53 + 15, 34) for i in range(3)
    ],
    "red_bans": [
        _r_px(702 + i * 53 - 15, 4, 702 + i * 53 + 15, 34) for i in range(3)
    ],
}
# DJY (854x480): game viewport under a stream header; 28px ban circles at
# y 46-74, centers x 56 + i*40.25 (ally) and 637 + i*40.25 (enemy).
LAYOUT_DJY_480P: dict[str, list[tuple[float, float, float, float]]] = {
    "blue_picks": LAYOUT_FULL_720P["blue_picks"],
    "red_picks": LAYOUT_FULL_720P["red_picks"],
    "blue_bans": [
        _r_px(56 + i * 40.25 - 14, 46, 56 + i * 40.25 + 14, 74) for i in range(5)
    ],
    "red_bans": [
        _r_px(637 + i * 40.25 - 14, 46, 637 + i * 40.25 + 14, 74) for i in range(5)
    ],
}
# FredoSameon Buddies (854x480): game viewport shifted under a stream header;
# 30px ban circles at y 36-66, centers x 71 + i*40.25 (ally) and 623 + i*40.25
# (enemy).
LAYOUT_FREDO_480P: dict[str, list[tuple[float, float, float, float]]] = {
    "blue_picks": LAYOUT_FULL_720P["blue_picks"],
    "red_picks": LAYOUT_FULL_720P["red_picks"],
    "blue_bans": [
        _r_px(71 + i * 40.25 - 15, 36, 71 + i * 40.25 + 15, 66) for i in range(5)
    ],
    "red_bans": [
        _r_px(623 + i * 40.25 - 15, 36, 623 + i * 40.25 + 15, 66) for i in range(5)
    ],
}
LAYOUTS: tuple[dict[str, list[tuple[float, float, float, float]]], ...] = (
    LAYOUT_FULL_720P,
    LAYOUT_COMPACT_480P,
    LAYOUT_WIDE_480P,
    LAYOUT_SHIFTED_480P,
    LAYOUT_SHIFTED_3BAN,
    LAYOUT_WIDE_3BAN,
    LAYOUT_DJY_480P,
    LAYOUT_FREDO_480P,
)


def scale_rect(rect: tuple[float, float, float, float], width: int, height: int) -> tuple[int, int, int, int]:
    """Turn a normalized (x0, y0, x1, y1) rect into pixel bounds for a frame size."""
    x0 = max(0, min(width - 1, int(round(rect[0] * width))))
    y0 = max(0, min(height - 1, int(round(rect[1] * height))))
    x1 = max(x0 + 1, min(width, int(round(rect[2] * width))))
    y1 = max(y0 + 1, min(height, int(round(rect[3] * height))))
    return x0, y0, x1, y1


def crop_rect(image_rgb: np.ndarray, rect_scaled: tuple[int, int, int, int]) -> np.ndarray:
    """Crop pixel bounds from an RGB frame."""
    x0, y0, x1, y1 = rect_scaled
    return np.asarray(image_rgb)[y0:y1, x0:x1].copy()


def prepare_icon(image_rgb: np.ndarray) -> np.ndarray:
    """Resize a hero icon to 64x64 gray, zero-mean and L2-normalised inside a circle mask."""
    image = Image.fromarray(np.asarray(image_rgb, dtype=np.uint8)).convert("RGB")
    resized = image.resize((ICON_SIZE, ICON_SIZE), Image.BILINEAR).filter(ImageFilter.GaussianBlur(1.2))
    gray = np.asarray(resized.convert("L"), dtype=np.float32)
    masked = gray * _ICON_MASK
    if _ICON_MASK.any():
        masked = masked - float(masked[_ICON_MASK > 0].mean()) * _ICON_MASK
    norm = float(np.sqrt(np.sum(masked * masked)))
    if norm > 1e-6:
        masked = masked / norm
    return masked.astype(np.float32).ravel()


def ensure_hero_templates(
    root: Path,
    entries: list[dict],
    fetcher: Callable[[str], bytes] | None = None,
) -> dict[int, np.ndarray]:
    """Load cached hero portraits (downloading missing ones) as prepared templates."""
    root = Path(root)
    hero_dir = root / "heroes"
    hero_dir.mkdir(parents=True, exist_ok=True)

    def default_fetch(url: str) -> bytes:
        import requests

        response = requests.get(url, headers={"User-Agent": "Mozilla/5.0"}, timeout=30)
        response.raise_for_status()
        return response.content

    fetch = fetcher or default_fetch
    templates: dict[int, np.ndarray] = {}
    for entry in entries:
        hero_id = int(entry["id"])
        path = hero_dir / f"{hero_id}.png"
        if not path.is_file() or path.stat().st_size == 0:
            path.write_bytes(fetch(str(entry["portrait"])))
        with Image.open(path) as img:
            templates[hero_id] = prepare_icon(np.asarray(img.convert("RGB")))
    return templates


def load_hero_entries(heroes_path: Path | None = None) -> list[dict]:
    """Read hero id/name/portrait entries from the processed heroes file."""
    path = Path(heroes_path) if heroes_path is not None else config.DATA_PROCESSED / "heroes.json"
    raw = json.loads(path.read_text(encoding="utf-8"))
    return [
        {"id": int(item["id"]), "name": str(item["name"]), "portrait": str(item.get("portrait") or "")}
        for item in raw
    ]


def _match_scores(crop_rgb: np.ndarray, templates: dict[int, np.ndarray]) -> tuple[int, float, float]:
    vector = prepare_icon(crop_rgb)
    ids = list(templates.keys())
    matrix = np.stack([np.asarray(templates[hero_id], dtype=np.float32) for hero_id in ids])
    scores = matrix @ vector
    order = np.argsort(scores)[::-1]
    best = int(order[0])
    best_score = float(scores[best])
    second_score = float(scores[order[1]]) if len(order) > 1 else 0.0
    return int(ids[best]), best_score, best_score - second_score


def match_icon(crop_rgb: np.ndarray, templates: dict[int, np.ndarray]) -> tuple[int, float, float]:
    """Return ``(hero_id, score, margin)`` for the best template match."""
    return _match_scores(crop_rgb, templates)


def extract_slots(
    frame_rgb: np.ndarray,
    templates: dict[int, np.ndarray],
    names_by_id: dict[int, str],
    layout: dict[str, list[tuple[float, float, float, float]]] | None = None,
) -> dict[str, list[dict]]:
    """Match the 20 draft slots (picks and bans on both sides) to hero templates."""
    rects = LAYOUT_FULL_720P if layout is None else layout
    height, width = np.asarray(frame_rgb).shape[:2]
    slots: dict[str, list[dict]] = {}
    for key in LAYOUT_KEYS:
        group = []
        ban_unreadable = key.endswith("_bans") and width < MIN_BAN_MATCH_WIDTH
        for rect in rects[key]:
            crop = crop_rect(frame_rgb, scale_rect(rect, width, height))
            hero_id, score, margin = match_icon(crop, templates)
            group.append(
                {
                    "hero_id": hero_id,
                    "hero": names_by_id.get(hero_id, str(hero_id)),
                    "score": round(score, 4),
                    "margin": round(margin, 4),
                    "accepted": bool(
                        not ban_unreadable
                        and _slot_texture_ok(crop)
                        and _slot_quality_ok(score, margin)
                    ),
                }
            )
        slots[key] = group
    return slots


def _layout_evidence(slots: dict[str, list[dict]]) -> tuple[int, float]:
    accepted = [
        slot
        for key in ("blue_bans", "red_bans")
        for slot in slots[key]
        if slot.get("accepted")
    ]
    return len(accepted), round(sum(float(slot["score"]) for slot in accepted), 4)


def detect_layout(
    frame_rgb: np.ndarray,
    templates: dict[int, np.ndarray],
    names_by_id: dict[int, str],
    layouts: tuple[dict[str, list[tuple[float, float, float, float]]], ...] = LAYOUTS,
) -> dict[str, list[tuple[float, float, float, float]]]:
    """Pick the calibrated draft layout that best explains this frame's ban row."""
    if len(layouts) == 1:
        return layouts[0]
    scored = []
    for index, candidate in enumerate(layouts):
        slots = extract_slots(frame_rgb, templates, names_by_id, candidate)
        scored.append((_layout_evidence(slots), index, candidate))
    scored.sort(key=lambda item: item[0], reverse=True)
    return scored[0][2]


def validate_picks(blue_picks: list[str], red_picks: list[str], known_names: set[str]) -> tuple[bool, str]:
    """Validate a draft's ten picks; mirrors the Liquipedia loader's pick rules."""
    if any(name not in known_names for name in list(blue_picks) + list(red_picks)):
        return False, "unresolved_pick"
    if len(blue_picks) != 5 or len(red_picks) != 5:
        return False, "bad_count"
    if len(set(blue_picks)) != 5 or len(set(red_picks)) != 5:
        return False, "dup_pick"
    if set(blue_picks) & set(red_picks):
        return False, "pick_both"
    return True, "ok"


def choose_candidate_frames(session: list[dict], max_tail_s: float = 30.0) -> list[dict]:
    """Candidate draft frames: the last ``max_tail_s`` seconds of a session, newest first."""
    if not session:
        return []
    last_t = session[-1]["t"]
    candidates = [frame for frame in session if frame["t"] >= last_t - max_tail_s]
    return sorted(candidates, key=lambda frame: frame["t"], reverse=True)


def filter_bans(
    bans: list[dict],
    picks_both: set[str],
    known_names: set[str],
) -> tuple[list[str], bool]:
    """Keep accepted, known bans that do not collide with picks or repeat on the same side."""
    kept: list[str] = []
    accepted = [slot for slot in bans if slot.get("accepted")]
    for slot in accepted:
        hero = slot.get("hero")
        if hero in known_names and hero not in picks_both and hero not in kept:
            kept.append(hero)
    complete = len(accepted) == 5 and len(kept) == 5
    return kept, complete


def _hero_lookup(known_names: set[str]) -> dict[str, str]:
    return {normalize_name(name): name for name in known_names}


def _levenshtein_up_to(first: str, second: str, limit: int = 2) -> int:
    if abs(len(first) - len(second)) > limit:
        return limit + 1
    previous = list(range(len(second) + 1))
    for i, ch_first in enumerate(first, start=1):
        current = [i] + [0] * len(second)
        row_min = current[0]
        for j, ch_second in enumerate(second, start=1):
            cost = 0 if ch_first == ch_second else 1
            current[j] = min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost)
            row_min = min(row_min, current[j])
        if row_min > limit:
            return limit + 1
        previous = current
    return previous[-1]


def resolve_hero_match(
    text: str,
    known_names: set[str],
    lookup: dict[str, str] | None = None,
) -> tuple[str, int] | None:
    """Resolve an OCR hero name to ``(canonical, edits)``; up to two unique-min edits."""
    lookup = lookup if lookup is not None else _hero_lookup(known_names)
    norm = normalize_name(text)
    if not norm:
        return None
    if norm in lookup:
        return lookup[norm], 0
    if len(norm) < 4:
        return None
    scored: list[tuple[int, str]] = []
    for name in known_names:
        norm_name = normalize_name(name)
        if abs(len(norm_name) - len(norm)) > 2:
            continue
        distance = _levenshtein_up_to(norm, norm_name, 2)
        if distance <= 2:
            scored.append((distance, name))
    if not scored:
        return None
    best_distance = min(distance for distance, _ in scored)
    best_names = [name for distance, name in scored if distance == best_distance]
    if len(best_names) == 1:
        return best_names[0], best_distance
    return None


def resolve_hero_text(text: str, known_names: set[str], lookup: dict[str, str] | None = None) -> str | None:
    """Resolve an OCR hero name, allowing up to two typo edits when the best match is unique."""
    match = resolve_hero_match(text, known_names, lookup)
    return match[0] if match else None


_TOP_ROW_BAND = (0.15, 0.50)
_BOTTOM_ROW_BAND = (0.50, 0.90)


def parse_loading_picks(
    lines: list[dict],
    height: float,
    known_names: set[str],
    width: float | None = None,
) -> tuple[list[str], list[str]] | None:
    """Read the 10 hero names from a loading-screen OCR frame as (top_row, bottom_row).

    Each side's hero names sit on one horizontal line between the skin line above
    and the player line below. Skin names can fuzzy-collide with hero names (a
    "Taurus" skin vs Aulus), so candidates are clustered by y into text rows and
    the best 5-column row wins (preferring exact names over typo matches).
    """
    if not lines or not height:
        return None
    lookup = _hero_lookup(known_names)
    width = float(width) if width else float(height) * 16.0 / 9.0
    rows: dict[str, list[dict]] = {"top": [], "bottom": []}
    for line in lines:
        box = line.get("box")
        text = line.get("text") or ""
        if not box or len(box) != 4:
            continue
        match = resolve_hero_match(text, known_names, lookup)
        if not match:
            continue
        canonical, distance = match
        center_y = (float(box[1]) + float(box[3])) / 2.0
        rel = center_y / float(height)
        center_x = (float(box[0]) + float(box[2])) / 2.0
        item = {
            "x": center_x,
            "rel": rel,
            "hero": canonical,
            "distance": distance,
            "score": float(line.get("score") or 0.0),
        }
        if _TOP_ROW_BAND[0] <= rel <= _TOP_ROW_BAND[1]:
            rows["top"].append(item)
        elif _BOTTOM_ROW_BAND[0] <= rel <= _BOTTOM_ROW_BAND[1]:
            rows["bottom"].append(item)

    def best_row(items: list[dict]) -> list[str] | None:
        if not items:
            return None
        clusters: list[list[dict]] = []
        for item in sorted(items, key=lambda entry: entry["rel"]):
            if not clusters or item["rel"] - clusters[-1][-1]["rel"] > 0.012:
                clusters.append([item])
            else:
                clusters[-1].append(item)
        best: tuple[tuple, list[str]] | None = None
        for cluster in clusters:
            columns: list[list[dict]] = []
            for item in sorted(cluster, key=lambda entry: entry["x"]):
                if not columns or item["x"] - columns[-1][-1]["x"] > width * 0.05:
                    columns.append([item])
                else:
                    columns[-1].append(item)
            chosen = []
            for column in columns:
                column.sort(key=lambda entry: (entry["distance"], -entry["score"], entry["rel"]))
                chosen.append(column[0])
            if len(chosen) != 5:
                continue
            names = [item["hero"] for item in chosen]
            if len(set(names)) != 5:
                continue
            key = (
                sum(item["distance"] for item in chosen),
                -sum(item["score"] for item in chosen),
            )
            if best is None or key < best[0]:
                best = (key, names)
        return best[1] if best else None

    top_heroes = best_row(rows["top"])
    bottom_heroes = best_row(rows["bottom"])
    if top_heroes is None or bottom_heroes is None or set(top_heroes) & set(bottom_heroes):
        return None
    return top_heroes, bottom_heroes


_UI_STOPWORDS = {
    "PLAYER",
    "TEAM",
    "ALLY",
    "ENEMY",
    "PICK",
    "PICKS",
    "BAN",
    "BANS",
    "PHASE",
    "FIRST",
    "SECOND",
    "YOUR",
    "HAS",
    "THE",
    "TAP",
    "ENTER",
    "SHOW",
    "SELECTING",
    "HERO",
    "HEROES",
    "MATCH",
    "STARTING",
    "SOON",
    "PROCEED",
    "JUNGLE",
    "JUNGLING",
    "TIPS",
    "ALL",
    "TANK",
    "FIGHTER",
    "ASSASSIN",
    "MARKSMAN",
    "MAGE",
    "SUPPORT",
    "WAITING",
    "OTHERS",
    "ESTIMATED",
    "SELECTION",
    "COMPLETE",
    "POSITIONS",
    "HAVE",
    "BEEN",
    "SWAPPED",
    "SYSTEM",
    "NOTICE",
    "CURRENTLY",
    "HELPING",
    "GAME",
    "RANKED",
    "MYTHIC",
    "MODE",
    "LOBBY",
    "RETURN",
    "STAR",
    "PROTECTION",
    "POINTS",
    "ONLY",
}


def _name_tokens(text: str) -> set[str]:
    return {tok for tok in re.findall(r"[A-Z0-9]{4,}", _norm(text))}


def draft_ally_tokens(session: list[dict], known_names: set[str]) -> set[str]:
    """Player-name tokens from the draft screen's left (ally) column only."""
    hero_norms = set(_hero_lookup(known_names))
    tokens: set[str] = set()
    for frame in session:
        size = frame.get("size")
        width = float(size[0]) if size and len(size) == 2 else 0.0
        if not width:
            continue
        for line in frame.get("lines") or []:
            box = line.get("box")
            if not box or len(box) != 4:
                continue
            center_x = (float(box[0]) + float(box[2])) / 2.0
            if center_x >= width * 0.27:
                continue
            for token in _name_tokens(line.get("text") or ""):
                if token in _UI_STOPWORDS or normalize_name(token) in hero_norms:
                    continue
                tokens.add(token)
    return tokens


def choose_ally_row(
    draft_words: list[str],
    lines: list[dict],
    height: float,
    known_names: set[str],
    top_rel: float | None = None,
    bottom_rel: float | None = None,
    ally_tokens: set[str] | None = None,
) -> str:
    """Return ``top`` or ``bottom`` for the loading row holding the streamer's team.

    When the parsed hero rows' vertical positions are known, only the player-name
    line just under each hero row (hero_rel + 0.012..0.05) is compared, so stream
    chat overlays at the bottom of the video cannot outvote the real names.
    """
    hero_norms = set(_hero_lookup(known_names))
    draft_tokens: set[str] = set(ally_tokens or ())
    if not draft_tokens:
        for word in draft_words or []:
            for token in _name_tokens(word):
                if token in _UI_STOPWORDS or normalize_name(token) in hero_norms:
                    continue
                draft_tokens.add(token)
    if not draft_tokens or not height:
        return "bottom"
    top_tokens: set[str] = set()
    bottom_tokens: set[str] = set()
    have_rows = top_rel is not None and bottom_rel is not None
    for line in lines:
        box = line.get("box")
        if not box or len(box) != 4:
            continue
        rel = (float(box[1]) + float(box[3])) / 2.0 / float(height)
        tokens = {
            token
            for token in _name_tokens(line.get("text") or "")
            if token not in _UI_STOPWORDS and normalize_name(token) not in hero_norms
        }
        if not tokens:
            continue
        if have_rows:
            if top_rel + 0.012 <= rel <= top_rel + 0.05:
                top_tokens |= tokens
            elif bottom_rel + 0.012 <= rel <= bottom_rel + 0.05:
                bottom_tokens |= tokens
        elif rel < 0.5:
            top_tokens |= tokens
        else:
            bottom_tokens |= tokens
    top_score = len(draft_tokens & top_tokens)
    bottom_score = len(draft_tokens & bottom_tokens)
    if top_score > bottom_score:
        return "top"
    return "bottom"


_NON_LOADING_HINTS = (
    "BATTLE SETUP",
    "PRO SETUPS",
    "MY SETUPS",
    "MY SELUPS",
    "ATTACK DEFEND",
    "WIN RATE",
    "IN USE",
)


def _looks_like_non_loading(words: list[str] | None) -> bool:
    joined = " ".join(words or [])
    return any(hint in joined for hint in _NON_LOADING_HINTS)


_SETUP_OVERLAY_HINTS = ("MY SETUPS", "PRO SETUPS", "MY SELUPS")


def _looks_like_setup_overlay(words: list[str] | None) -> bool:
    joined = " ".join(words or [])
    return any(hint in joined for hint in _SETUP_OVERLAY_HINTS)


def find_loading_picks(
    screens: list[dict],
    draft_end_s: float,
    known_names: set[str],
    draft_words: list[str] | None = None,
    window_s: float = 240.0,
    ocr=None,
    frames_dir: Path | None = None,
    draft_ally_tokens: set[str] | None = None,
    ocr_2x_cache: dict | None = None,
) -> tuple[list[str], list[str], float] | None:
    """Find a loading screen after a draft and return (blue_picks, red_picks, t)."""
    ordered_screens = sorted(screens, key=lambda item: float(item["t"]))
    for frame in ordered_screens:
        t = float(frame["t"])
        if t < draft_end_s or t > draft_end_s + window_s:
            continue
        size = frame.get("size")
        lines = frame.get("lines") or []
        if not size or len(size) != 2:
            continue
        height = float(size[1])
        used_lines = lines
        used_height = height
        parsed = parse_loading_picks(lines, height, known_names, width=float(size[0])) if lines else None
        if (
            parsed is None
            and ocr is not None
            and frames_dir is not None
            and frame.get("frame")
            and len(lines) >= 3
            and not _looks_like_non_loading(frame.get("words"))
        ):
            frame_name = str(frame["frame"])
            frame_path = Path(frames_dir) / frame_name
            lines_2x = ocr_2x_cache.get(frame_name) if ocr_2x_cache is not None else None
            if lines_2x is None and frame_path.is_file():
                with Image.open(frame_path) as img:
                    upscaled = img.convert("RGB").resize(
                        (img.width * 2, img.height * 2), Image.LANCZOS
                    )
                lines_2x = ocr.read_lines(np.asarray(upscaled))
                if ocr_2x_cache is not None:
                    ocr_2x_cache[frame_name] = lines_2x
            if lines_2x:
                parsed = parse_loading_picks(
                    lines_2x, height * 2.0, known_names, width=float(size[0]) * 2.0
                )
                if parsed is not None:
                    used_lines = lines_2x
                    used_height = height * 2.0
        if parsed is None:
            continue
        top_heroes, bottom_heroes = parsed
        if draft_words or draft_ally_tokens:
            lookup = _hero_lookup(known_names)
            top_rels: list[float] = []
            bottom_rels: list[float] = []
            for line in used_lines:
                box = line.get("box")
                match = resolve_hero_match(line.get("text") or "", known_names, lookup)
                if not match or not box or len(box) != 4:
                    continue
                rel = (float(box[1]) + float(box[3])) / 2.0 / used_height
                if match[0] in top_heroes and _TOP_ROW_BAND[0] <= rel <= _TOP_ROW_BAND[1]:
                    top_rels.append(rel)
                elif match[0] in bottom_heroes and _BOTTOM_ROW_BAND[0] <= rel <= _BOTTOM_ROW_BAND[1]:
                    bottom_rels.append(rel)
            ally_row = choose_ally_row(
                draft_words,
                used_lines,
                used_height,
                known_names,
                top_rel=statistics.median(top_rels) if top_rels else None,
                bottom_rel=statistics.median(bottom_rels) if bottom_rels else None,
                ally_tokens=draft_ally_tokens,
            )
        else:
            ally_row = "bottom"
        if ally_row == "top":
            return top_heroes, bottom_heroes, t
        return bottom_heroes, top_heroes, t
    return None


def extract_game_from_candidates(
    candidate_frames: list[dict],
    load_frame: Callable[[float], np.ndarray],
    templates: dict[int, np.ndarray],
    names_by_id: dict[int, str],
    known_names: set[str],
    header: dict,
    layout: dict[str, list[tuple[float, float, float, float]]] | None = None,
    loading_picks: tuple[list[str], list[str]] | None = None,
) -> tuple[dict | None, str]:
    """Try candidate frames newest to oldest; return the first valid game row.

    Picks come from the loading-screen OCR when given (reliable for both sides);
    otherwise the draft pick slots are matched against the hero templates. Bans
    always come from the draft frame's top ban slots.
    """
    reason = "no_candidate"
    best_partial: dict | None = None
    usable_frames = [
        frame for frame in candidate_frames if not _looks_like_setup_overlay(frame.get("words"))
    ]
    for frame in usable_frames or candidate_frames:
        frame_rgb = load_frame(float(frame["t"]))
        frame_layout = layout if layout is not None else detect_layout(frame_rgb, templates, names_by_id)
        slots = extract_slots(frame_rgb, templates, names_by_id, frame_layout)
        if loading_picks is not None:
            blue_heroes, red_heroes = list(loading_picks[0]), list(loading_picks[1])
            picks_source = "loading_ocr"
            pick_slots: list[dict] = []
            ok, pick_reason = validate_picks(blue_heroes, red_heroes, known_names)
            if not ok:
                reason = pick_reason
                continue
        else:
            blue_pick_slots = [slot for slot in slots["blue_picks"] if slot["accepted"]]
            red_pick_slots = [slot for slot in slots["red_picks"] if slot["accepted"]]
            if len(blue_pick_slots) != 5 or len(red_pick_slots) != 5:
                reason = "low_pick_confidence"
                continue
            blue_heroes = [slot["hero"] for slot in blue_pick_slots]
            red_heroes = [slot["hero"] for slot in red_pick_slots]
            ok, pick_reason = validate_picks(blue_heroes, red_heroes, known_names)
            if not ok:
                reason = pick_reason
                continue
            picks_source = "icon_match"
            pick_slots = blue_pick_slots + red_pick_slots
        picks_both = set(blue_heroes) | set(red_heroes)
        blue_bans, blue_complete = filter_bans(slots["blue_bans"], picks_both, known_names)
        red_bans, red_complete = filter_bans(slots["red_bans"], picks_both, known_names)
        kept_ban_scores = [
            float(slot["score"])
            for key, kept in (("blue_bans", blue_bans), ("red_bans", red_bans))
            for slot in slots[key]
            if slot["accepted"] and slot["hero"] in kept
        ]
        confidence_values = [float(slot["score"]) for slot in pick_slots] + kept_ban_scores
        confidence = min(confidence_values) if confidence_values else 1.0
        draft_end_s = float(header["draft_end_s"])
        game = {
            "game_id": header["game_id"],
            "source": "youtube",
            "date": header["date"],
            "blue_team": header["blue_team"],
            "red_team": "",
            "blue_heroes": blue_heroes,
            "red_heroes": red_heroes,
            "blue_bans": blue_bans,
            "red_bans": red_bans,
            "blue_win": int(header["blue_win"]),
            "tournament": "Ranked",
            "tier": "",
            "page": "",
            "series_id": header["video_id"],
            "game_number": int(header["game_number"]),
            "duration_seconds": "",
            "best_of": "",
            "map_name": "",
            "source_url": header["source_url"],
            "channel": header["channel"],
            "channel_id": header["channel_id"],
            "video_id": header["video_id"],
            "timestamp_s": round(draft_end_s, 1),
            "mode": "ranked",
            "ranked_evidence": header["ranked_evidence"],
            "bans_complete": bool(blue_complete and red_complete),
            "match_confidence": round(float(confidence), 3),
            "picks_source": picks_source,
            "draft_end_s": draft_end_s,
        }
        if blue_complete and red_complete:
            return game, ""
        if best_partial is None or (
            len(blue_bans) + len(red_bans)
            > len(best_partial["blue_bans"]) + len(best_partial["red_bans"])
        ):
            best_partial = game
    if best_partial is not None:
        return best_partial, ""
    return None, reason


def _unique_words(words: list[str]) -> list[str]:
    return list(dict.fromkeys(words))


def estimate_pick_orders(
    session: list[dict],
    load_frame: Callable[[float], np.ndarray],
    templates: dict[int, np.ndarray],
    names_by_id: dict[int, str],
    blue_heroes: list[str],
    red_heroes: list[str],
    layout: dict[str, list[tuple[float, float, float, float]]] | None = None,
) -> tuple[list[str], list[str]]:
    """Approximate pick order from when each final hero first appears in session frames."""
    wanted = {"blue_picks": set(blue_heroes), "red_picks": set(red_heroes)}
    first_seen: dict[str, dict[str, float]] = {"blue_picks": {}, "red_picks": {}}
    for frame in sorted(session, key=lambda item: item["t"]):
        frame_rgb = load_frame(float(frame["t"]))
        frame_layout = layout if layout is not None else detect_layout(frame_rgb, templates, names_by_id)
        slots = extract_slots(frame_rgb, templates, names_by_id, frame_layout)
        for key, heroes in wanted.items():
            seen = first_seen[key]
            for slot in slots[key]:
                if slot["accepted"] and slot["hero"] in heroes and slot["hero"] not in seen:
                    seen[slot["hero"]] = float(frame["t"])

    def ordered(key: str, final: list[str]) -> list[str]:
        seen = first_seen[key]
        if len(seen) < 5:
            return []
        return sorted(final, key=lambda hero: seen.get(hero, float("inf")))

    return ordered("blue_picks", blue_heroes), ordered("red_picks", red_heroes)


def extract_games(
    screens: list[dict],
    meta: dict,
    channel: str,
    video_id: str,
    load_frame: Callable[[float], np.ndarray],
    templates: dict[int, np.ndarray],
    names_by_id: dict[int, str],
    known_names: set[str],
    layout: dict[str, list[tuple[float, float, float, float]]] | None = None,
    ocr=None,
    frames_dir: Path | None = None,
    ocr_2x_cache: dict | None = None,
    estimate_orders: bool = True,
) -> dict:
    """Pair drafts with results, verify ranked mode and extract validated games."""
    sessions = group_events(screens, "draft")
    results = group_events(screens, "result", max_gap_s=120.0)
    pairs = pair_drafts_with_results(sessions, results)
    skipped: Counter = Counter()
    pair_by_session = {id(pair["session"]): pair for pair in pairs}
    paired_results = {id(pair["result"]) for pair in pairs}

    unmatched_results = [
        {
            "t": float(result[0]["t"]),
            "words": _unique_words([word for frame in result for word in (frame.get("words") or [])]),
        }
        for result in results
        if id(result) not in paired_results
    ]
    if unmatched_results:
        skipped["unmatched_result"] = len(unmatched_results)

    games: list[dict] = []
    events: list[dict] = []
    for session in sessions:
        pair = pair_by_session.get(id(session))
        event = {
            "start_s": float(session[0]["t"]),
            "end_s": float(session[-1]["t"]),
            "result_t": float(pair["result_s"]) if pair else None,
            "ranked": None,
            "evidence": "",
            "outcome": "",
        }
        if pair is None:
            skipped["no_result"] += 1
            event["outcome"] = "no_result"
            events.append(event)
            continue
        ok, evidence = verify_ranked(screens, session, pair["result"])
        event["ranked"] = ok
        event["evidence"] = evidence
        if not ok:
            skipped["unranked_or_unverified_mode"] += 1
            event["outcome"] = "unranked_or_unverified_mode"
            events.append(event)
            continue
        draft_end_s = float(pair["end_s"])
        game_number = len(games) + 1
        header = {
            "game_id": f"youtube:{video_id}:{int(draft_end_s)}",
            "date": meta.get("upload_date", ""),
            "blue_team": channel,
            "channel": channel,
            "channel_id": meta.get("channel_id", ""),
            "video_id": video_id,
            "game_number": game_number,
            "source_url": f"https://www.youtube.com/watch?v={video_id}&t={int(draft_end_s)}s",
            "ranked_evidence": evidence,
            "blue_win": pair["blue_win"],
            "draft_end_s": draft_end_s,
        }
        candidates = choose_candidate_frames(session)
        draft_words = [word for frame in session for word in (frame.get("words") or [])]
        loading = find_loading_picks(
            screens,
            draft_end_s,
            known_names,
            draft_words=draft_words,
            ocr=ocr,
            frames_dir=frames_dir,
            draft_ally_tokens=draft_ally_tokens(session, known_names),
            ocr_2x_cache=ocr_2x_cache,
        )
        loading_picks = (loading[0], loading[1]) if loading else None
        game, reason = extract_game_from_candidates(
            candidates,
            load_frame,
            templates,
            names_by_id,
            known_names,
            header,
            layout,
            loading_picks=loading_picks,
        )
        if game is None:
            skipped[reason] += 1
            event["outcome"] = reason
            events.append(event)
            continue
        if estimate_orders:
            blue_order, red_order = estimate_pick_orders(
                session,
                load_frame,
                templates,
                names_by_id,
                game["blue_heroes"],
                game["red_heroes"],
                layout,
            )
        else:
            blue_order, red_order = [], []
        game.update(
            {
                "draft_start_s": float(pair["start_s"]),
                "draft_duration_s": round(float(pair["end_s"]) - float(pair["start_s"]), 1),
                "result_t": float(pair["result_s"]),
                "result_words": _unique_words(
                    [word for frame in pair["result"] for word in (frame.get("words") or [])]
                ),
                "blue_pick_order": blue_order,
                "red_pick_order": red_order,
                "postgame_t": [
                    float(frame["t"])
                    for frame in screens
                    if frame.get("screen") == "postgame"
                    and float(pair["result_s"]) <= float(frame["t"]) <= float(pair["result_s"]) + 180.0
                ],
                "loading_t": float(loading[2]) if loading else None,
            }
        )
        event["outcome"] = "game"
        events.append(event)
        games.append(game)

    return {
        "games": games,
        "skipped": dict(sorted(skipped.items())),
        "draft_sessions": len(sessions),
        "result_events": len(results),
        "events": events,
        "unmatched_results": unmatched_results,
    }


def write_review_sheets(
    review_dir: Path,
    games: list[dict],
    load_frame: Callable[[float], np.ndarray],
    templates: dict[int, np.ndarray],
    names_by_id: dict[int, str],
    layout: dict[str, list[tuple[float, float, float, float]]] | None = None,
) -> list[Path]:
    """Write one contact sheet per game showing the 20 slot crops and matched heroes."""
    review_dir = Path(review_dir)
    review_dir.mkdir(parents=True, exist_ok=True)
    font = ImageFont.load_default()
    paths: list[Path] = []
    for game in games:
        draft_end_s = float(game.get("draft_end_s", game.get("timestamp_s", 0.0)))
        frame = np.asarray(load_frame(draft_end_s))
        height, width = frame.shape[:2]
        frame_layout = layout if layout is not None else detect_layout(frame, templates, names_by_id)
        slots = extract_slots(frame, templates, names_by_id, frame_layout)
        cell_w, cell_h, icon = 200, 130, 96
        sheet = Image.new("RGB", (cell_w * 5, cell_h * 4), (18, 18, 24))
        draw = ImageDraw.Draw(sheet)
        row = 0
        for key in LAYOUT_KEYS:
            side, _, kind_key = key.partition("_")
            kind = "pick" if kind_key.startswith("pick") else "ban"
            for index, slot in enumerate(slots[key], start=1):
                rect = frame_layout[key][index - 1]
                crop = crop_rect(frame, scale_rect(rect, width, height))
                tile = Image.fromarray(np.asarray(crop, dtype=np.uint8)).resize((icon, icon))
                x = (index - 1) * cell_w
                y = row * cell_h
                sheet.paste(tile, (x + 5, y + 5))
                label = f"{side}_{kind}{index}: {slot['hero']} {slot['score']:.2f}"
                draw.text((x + 5, y + icon + 10), label, fill=(230, 230, 230), font=font)
            row += 1
        path = review_dir / f"{int(game['game_number']):02d}.png"
        sheet.save(path)
        paths.append(path)
    return paths


# Published, so nothing here may hold on-screen text: it shows other players' nicknames.
CSV_COLUMNS = [
    "game_id",
    "source",
    "date",
    "blue_team",
    "red_team",
    "blue_heroes",
    "red_heroes",
    "blue_bans",
    "red_bans",
    "blue_win",
    "tournament",
    "tier",
    "page",
    "series_id",
    "game_number",
    "duration_seconds",
    "best_of",
    "map_name",
    "source_url",
    "channel",
    "channel_id",
    "video_id",
    "timestamp_s",
    "mode",
    "ranked_evidence",
    "bans_complete",
    "match_confidence",
    "draft_start_s",
    "draft_duration_s",
    "result_t",
    "blue_pick_order",
    "red_pick_order",
    "picks_source",
]
_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _num(value) -> str:
    if value is None or value == "":
        return ""
    return f"{float(value):g}"


def validate_game_row(game: dict, known_names: set[str]) -> tuple[bool, str]:
    """Validate one game row with the same rules as the Liquipedia scrape loader."""
    date = str(game.get("date") or "")
    if not _DATE_RE.match(date):
        return False, "bad_date"
    blue_heroes = list(game.get("blue_heroes") or [])
    red_heroes = list(game.get("red_heroes") or [])
    if any(name not in known_names for name in blue_heroes + red_heroes):
        return False, "unresolved_pick"
    if len(blue_heroes) != 5 or len(red_heroes) != 5:
        return False, "bad_count"
    if len(set(blue_heroes)) != 5 or len(set(red_heroes)) != 5:
        return False, "dup_pick"
    if set(blue_heroes) & set(red_heroes):
        return False, "pick_both"
    blue_bans = list(game.get("blue_bans") or [])
    red_bans = list(game.get("red_bans") or [])
    if any(name not in known_names for name in blue_bans + red_bans):
        return False, "unresolved_pick"
    picks = set(blue_heroes) | set(red_heroes)
    if picks & (set(blue_bans) | set(red_bans)):
        return False, "pick_and_ban"
    if len(set(blue_bans)) != len(blue_bans) or len(set(red_bans)) != len(red_bans):
        return False, "dup_ban"
    try:
        blue_win = int(game.get("blue_win"))
    except (TypeError, ValueError):
        return False, "bad_result"
    if blue_win not in (0, 1):
        return False, "bad_result"
    return True, "ok"


def game_key(game: dict) -> tuple:
    """Canonical dedupe key: date, both lineups and the winner."""
    return (
        str(game.get("date") or ""),
        tuple(sorted(game.get("blue_heroes") or [])),
        tuple(sorted(game.get("red_heroes") or [])),
        int(game.get("blue_win")),
    )


def _csv_row(game: dict) -> dict:
    timestamp = float(game.get("timestamp_s", 0.0))
    return {
        "game_id": game.get("game_id", ""),
        "source": game.get("source", "youtube"),
        "date": game.get("date", ""),
        "blue_team": game.get("blue_team", ""),
        "red_team": game.get("red_team", ""),
        "blue_heroes": json.dumps(list(game.get("blue_heroes") or []), ensure_ascii=False),
        "red_heroes": json.dumps(list(game.get("red_heroes") or []), ensure_ascii=False),
        "blue_bans": json.dumps(list(game.get("blue_bans") or []), ensure_ascii=False),
        "red_bans": json.dumps(list(game.get("red_bans") or []), ensure_ascii=False),
        "blue_win": int(game.get("blue_win")),
        "tournament": game.get("tournament", ""),
        "tier": game.get("tier", ""),
        "page": game.get("page", ""),
        "series_id": game.get("series_id", ""),
        "game_number": game.get("game_number", ""),
        "duration_seconds": game.get("duration_seconds", ""),
        "best_of": game.get("best_of", ""),
        "map_name": game.get("map_name", ""),
        "source_url": game.get("source_url", ""),
        "channel": game.get("channel", ""),
        "channel_id": game.get("channel_id", ""),
        "video_id": game.get("video_id", ""),
        "timestamp_s": f"{timestamp:g}",
        "mode": game.get("mode", "ranked"),
        "ranked_evidence": game.get("ranked_evidence", ""),
        "bans_complete": "true" if game.get("bans_complete") else "false",
        "match_confidence": f"{float(game.get('match_confidence', 0.0)):.3f}",
        "draft_start_s": _num(game.get("draft_start_s")),
        "draft_duration_s": _num(game.get("draft_duration_s")),
        "result_t": _num(game.get("result_t")),
        "blue_pick_order": json.dumps(list(game.get("blue_pick_order") or []), ensure_ascii=False),
        "red_pick_order": json.dumps(list(game.get("red_pick_order") or []), ensure_ascii=False),
        "picks_source": game.get("picks_source", ""),
    }


def build_dataset(
    raw_root: Path,
    external_dir: Path,
    heroes_path: Path | None = None,
    generated_at: str | None = None,
) -> dict:
    """Validate, dedupe and write the CSV + summary from cached per-video games."""
    raw_root = Path(raw_root)
    external_dir = Path(external_dir)
    external_dir.mkdir(parents=True, exist_ok=True)
    entries = load_hero_entries(heroes_path)
    known_names = {entry["name"] for entry in entries}

    videos: list[dict] = []
    for games_path in sorted(raw_root.glob("videos/*/games.json")):
        try:
            payload = json.loads(games_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if not isinstance(payload, dict):
            continue
        payload.setdefault("video_id", games_path.parent.name)
        payload.setdefault("meta", {})
        videos.append(payload)
    videos.sort(
        key=lambda payload: (
            str(payload["meta"].get("upload_date") or ""),
            str(payload.get("video_id") or ""),
        ),
        reverse=True,
    )

    rows: list[dict] = []
    seen: set[tuple] = set()
    duplicates = 0
    skipped: Counter = Counter()
    draft_sessions = 0
    result_events = 0
    sampled_frames = 0
    raw_video_bytes = 0
    frame_files = 0
    ocr_lines = 0
    channels: dict[tuple[str, str], dict] = {}

    for payload in videos:
        meta = payload.get("meta") or {}
        video_id = str(payload.get("video_id") or "")
        channel_name = str(meta.get("channel") or "")
        channel_id = str(meta.get("channel_id") or "")
        draft_sessions += int(payload.get("draft_sessions") or 0)
        result_events += int(payload.get("result_events") or 0)
        sampled_frames += int(payload.get("screenFrames") or 0)
        raw_video_bytes += int(payload.get("videoBytes") or 0)
        frame_files += int(payload.get("frameFiles") or 0)
        ocr_lines += int(payload.get("ocrLines") or 0)
        for reason, count in (payload.get("skipped") or {}).items():
            skipped[str(reason)] += int(count)
        channel_entry = channels.setdefault(
            (channel_id, channel_name),
            {"id": channel_id, "name": channel_name, "videos": 0, "games": 0},
        )
        channel_entry["videos"] += 1
        for game in payload.get("games") or []:
            if not isinstance(game, dict):
                continue
            ok, reason = validate_game_row(game, known_names)
            if not ok:
                skipped[reason] += 1
                continue
            key = game_key(game)
            if key in seen:
                duplicates += 1
                continue
            seen.add(key)
            rows.append(_csv_row(game))
            channel_entry["games"] += 1

    buffer = io.StringIO()
    writer = csv.DictWriter(buffer, fieldnames=CSV_COLUMNS, lineterminator="\n")
    writer.writeheader()
    for row in rows:
        writer.writerow(row)
    csv_bytes = buffer.getvalue().encode("utf-8")
    csv_path = external_dir / "youtube_streamer_games.csv"
    csv_path.write_bytes(csv_bytes)

    dates = sorted(str(row["date"]) for row in rows)
    blue_wins = sum(int(row["blue_win"]) for row in rows)
    heroes_with_picks = {
        hero
        for row in rows
        for hero in json.loads(row["blue_heroes"]) + json.loads(row["red_heroes"])
    }
    summary = {
        "source": "youtube-streams",
        "generatedAt": generated_at or datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "channels": sorted(channels.values(), key=lambda item: (item["name"], item["id"])),
        "videosScanned": len(videos),
        "sampledFrames": sampled_frames,
        "rawVideoBytes": raw_video_bytes,
        "frameFiles": frame_files,
        "ocrLines": ocr_lines,
        "draftSessions": draft_sessions,
        "resultEvents": result_events,
        "gamesWritten": len(rows),
        "duplicates": duplicates,
        "skippedReasons": dict(sorted(skipped.items())),
        "dateRange": {
            "oldest": dates[0] if dates else None,
            "latest": dates[-1] if dates else None,
        },
        "blueWinRate": (blue_wins / len(rows)) if rows else None,
        "heroesWithPicks": len(heroes_with_picks),
        "csvSha256": hashlib.sha256(csv_bytes).hexdigest(),
    }
    summary_path = external_dir / "youtube_streamer_summary.json"
    summary_path.write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    return summary


MIN_DURATION_S = 1200
YOUTUBE_ROOT = config.DATA_RAW / "youtube"
INITIAL_CHANNELS = (
    {"id": "UCKDyQSOOZkO-pVMssEjqhqQ", "name": "Sorman"},
    {"id": "UCa4Wknt_b-s_Zr15ezGXykA", "name": "Dagon Gaming"},
    {"id": "UCkXKSVgwhwGVsE8_1nznbGg", "name": "HIKARI Mlbb"},
    {"id": "UCgu3P8n4f5CPNLWDaKqVcQA", "name": "MAKDI OFFICIAL"},
    {"id": "UCC-2ycjovzKIFCDWL667_vw", "name": "Soloz"},
    {"id": "UCESmqqsRWsicB9yqXZ_w04w", "name": "DJY"},
    {"id": "UCA8mA5NUWYPI4PWNpnFS38g", "name": "FredoSameon Buddies"},
    {"id": "UCX81jryo_QvUXXcGmryVr8Q", "name": "Zapitive Gaming"},
    {"id": "UC9xeCUvN7W5Ujl61YDAbxGw", "name": "CalmRage"},
    {"id": "UCmSGPpkgT01QB_gZEwJWDNw", "name": "KroX playss"},
    {"id": "UCzkMZV7P2cag5l77-coKC2g", "name": "VIRAL GORD"},
    {"id": "UCJg_IeUgiGWrul7tnhL22VQ", "name": "ITZ DUBEY GAMER"},
    {"id": "UC98F-LZAxGThGaDHmWN5r0g", "name": "Drax guyz"},
    {"id": "UC57jGWArTpyARR_t1gXfp8A", "name": "Gaming Rexx"},
    {"id": "UCkP9AibvWrfAuacrPu8wlkg", "name": "CODE001 GAMING"},
)
_CHANNEL_ID_RE = re.compile(r"UC[\w-]{22}")
_SHOWINFO_RE = re.compile(r"n:\s*(\d+).*?pts_time:([0-9.]+)")


def run_cmd(cmd: list[str]) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, capture_output=True, check=False)


def video_url(video_id: str) -> str:
    return f"https://www.youtube.com/watch?v={video_id}"


def channel_streams_url(channel: str) -> str:
    text = str(channel).strip()
    if text.startswith("http://") or text.startswith("https://"):
        base = text.rstrip("/")
        if base.endswith("/streams"):
            return base
        return base + "/streams"
    if re.fullmatch(r"UC[\w-]{22}", text):
        return f"https://www.youtube.com/channel/{text}/streams"
    handle = text if text.startswith("@") else "@" + text
    return f"https://www.youtube.com/{handle}/streams"


def _decode(data: bytes | str | None) -> str:
    if data is None:
        return ""
    if isinstance(data, bytes):
        return data.decode("utf-8", errors="replace")
    return data


def _require_ok(proc: subprocess.CompletedProcess, what: str) -> None:
    if proc.returncode != 0:
        raise RuntimeError(f"{what} failed ({proc.returncode}): {_decode(proc.stderr).strip()[-400:]}")


def list_channel_streams(channel: str, limit: int = 10, runner=run_cmd) -> dict:
    """List a channel's past streams (long enough to hold matches), newest first."""
    url = channel_streams_url(channel)
    cmd = [
        "yt-dlp",
        "--flat-playlist",
        "--print",
        "%(id)s\t%(channel_id)s\t%(duration)s\t%(title)s",
        url,
    ]
    proc = runner(cmd)
    _require_ok(proc, "yt-dlp list")
    entries: list[dict] = []
    channel_id = ""
    for line in _decode(proc.stdout).splitlines():
        line = line.strip()
        if not line:
            continue
        parts = line.split("\t", 3)
        if len(parts) < 4:
            continue
        video_id, cid, raw_duration, title = parts
        try:
            duration_s = float(raw_duration)
        except ValueError:
            continue
        if duration_s < MIN_DURATION_S:
            continue
        if cid and cid != "NA" and not channel_id:
            channel_id = cid
        entries.append(
            {
                "video_id": video_id,
                "title": title,
                "duration_s": duration_s,
                "url": video_url(video_id),
            }
        )
        if len(entries) >= max(1, int(limit)):
            break
    if not channel_id:
        match = _CHANNEL_ID_RE.search(url)
        channel_id = match.group(0) if match else ""
    if not entries:
        raise RuntimeError(f"no eligible past streams found for {channel}")
    return {"channel_id": channel_id, "channel_arg": channel, "entries": entries}


def fetch_video_meta(video_id: str, runner=run_cmd) -> dict:
    """Fetch title, upload date, duration, channel and channel id for one video."""
    cmd = [
        "yt-dlp",
        "--skip-download",
        "--print",
        "%(title)s\t%(upload_date)s\t%(duration)s\t%(channel)s\t%(channel_id)s",
        video_url(video_id),
    ]
    proc = runner(cmd)
    _require_ok(proc, "yt-dlp metadata")
    line = next((ln for ln in _decode(proc.stdout).splitlines() if ln.strip()), "")
    parts = line.split("\t", 4)
    if len(parts) < 5:
        raise RuntimeError(f"unexpected metadata output for {video_id}")
    title, raw_date, raw_duration, channel, channel_id = parts
    raw_date = raw_date.strip()
    if re.fullmatch(r"\d{8}", raw_date):
        upload_date = f"{raw_date[:4]}-{raw_date[4:6]}-{raw_date[6:8]}"
    else:
        upload_date = raw_date[:10]
    try:
        duration_s = float(raw_duration)
    except ValueError:
        duration_s = 0.0
    return {
        "video_id": video_id,
        "title": title.strip(),
        "upload_date": upload_date,
        "duration_s": duration_s,
        "channel": channel.strip(),
        "channel_id": "" if channel_id.strip() == "NA" else channel_id.strip(),
    }


def get_video_meta(video_id: str, raw_root: Path, runner=run_cmd) -> dict:
    """Return cached meta.json when present, otherwise fetch and cache it."""
    meta_path = Path(raw_root) / "videos" / video_id / "meta.json"
    if meta_path.is_file():
        try:
            cached = json.loads(meta_path.read_text(encoding="utf-8"))
            if isinstance(cached, dict) and cached.get("video_id") == video_id:
                return cached
        except (OSError, ValueError):
            pass
    meta = fetch_video_meta(video_id, runner=runner)
    meta_path.parent.mkdir(parents=True, exist_ok=True)
    meta_path.write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
    return meta


def download_video(video_id: str, video_dir: Path, runner=run_cmd, redownload: bool = False) -> Path:
    """Download a low-resolution video-only copy, reusing an existing file."""
    video_dir = Path(video_dir)
    video_dir.mkdir(parents=True, exist_ok=True)
    path = video_dir / "video.mp4"
    if path.is_file() and path.stat().st_size > 0 and not redownload:
        return path
    if path.exists():
        path.unlink()
    cmd = [
        "yt-dlp",
        "-f",
        "bv*[height<=480][ext=mp4]/bv*[height<=480]/b[height<=480]",
        "--no-playlist",
        "-o",
        str(path),
        video_url(video_id),
    ]
    proc = runner(cmd)
    _require_ok(proc, "yt-dlp download")
    if not path.is_file() or path.stat().st_size == 0:
        raise RuntimeError(f"yt-dlp did not write {path}")
    return path


def _run_frame_pass(
    video_path: Path,
    frames_dir: Path,
    input_args: list[str],
    video_filter: str,
    runner,
) -> list[tuple[float, Path]]:
    frames_dir.mkdir(parents=True, exist_ok=True)
    for old in frames_dir.iterdir():
        if old.is_file():
            old.unlink()
    vf = f"{video_filter},showinfo" if video_filter else "showinfo"
    cmd = [
        "ffmpeg",
        "-hide_banner",
        "-v",
        "info",
        *input_args,
        "-vf",
        vf,
        "-fps_mode",
        "vfr",
        "-q:v",
        "2",
        str(frames_dir / "frame_%06d.jpg"),
    ]
    proc = runner(cmd)
    _require_ok(proc, "ffmpeg frames")
    stderr = _decode(proc.stderr)
    stamps = sorted((int(n), float(t)) for n, t in _SHOWINFO_RE.findall(stderr))
    files = sorted(frames_dir.glob("frame_*.jpg"))
    result: list[tuple[float, Path]] = []
    for n, t in stamps:
        if n < len(files):
            result.append((t, files[n]))
    return result


def _resolve_sample_workers(sample_workers: int | None) -> int:
    """Auto sampling workers: up to 4 (6+ ffmpeg decoders contend for CPU and slow down)."""
    if sample_workers is not None and int(sample_workers) > 0:
        return int(sample_workers)
    cpu = os.cpu_count() or 2
    return max(1, min(4, cpu // 2))


def _sample_frames_chunked(
    video_path: Path,
    frames_dir: Path,
    duration_s: float,
    workers: int,
    runner,
) -> list[tuple[float, Path]]:
    """Split a long video into 4 s-aligned time ranges and sample them with parallel ffmpeg runs."""
    chunk_len = max(4, int(math.ceil(duration_s / workers / 4.0) * 4))
    chunks: list[tuple[int, int, int | None]] = []
    index = 0
    while True:
        start = index * chunk_len
        if start >= duration_s:
            break
        # The last chunk reads to EOF so a slightly short metadata duration never drops frames.
        length: int | None = None if start + chunk_len >= duration_s else chunk_len
        chunks.append((index, start, length))
        index += 1
    if len(chunks) < 2:
        return _run_frame_pass(
            video_path,
            frames_dir,
            ["-i", str(video_path)],
            "fps=1/4",
            runner,
        )
    frames_dir.mkdir(parents=True, exist_ok=True)
    for old in frames_dir.iterdir():
        if old.is_file():
            old.unlink()
    temp_root = Path(tempfile.mkdtemp(prefix=".frames-", dir=str(frames_dir.parent)))

    def run_chunk(chunk: tuple[int, int, int | None]) -> list[tuple[float, Path]]:
        idx, start, length = chunk
        chunk_dir = temp_root / f"chunk_{idx:03d}"
        chunk_dir.mkdir(parents=True, exist_ok=True)
        input_args = ["-ss", str(start)]
        if length is not None:
            input_args += ["-t", str(length)]
        input_args += ["-i", str(video_path)]
        cmd = [
            "ffmpeg",
            "-hide_banner",
            "-v",
            "info",
            *input_args,
            "-vf",
            "fps=1/4,showinfo",
            "-fps_mode",
            "vfr",
            "-q:v",
            "2",
            str(chunk_dir / "frame_%06d.jpg"),
        ]
        proc = runner(cmd)
        _require_ok(proc, "ffmpeg frames")
        stderr = _decode(proc.stderr)
        stamps = sorted((int(n), float(t)) for n, t in _SHOWINFO_RE.findall(stderr))
        files = sorted(chunk_dir.glob("frame_*.jpg"))
        pairs: list[tuple[float, Path]] = []
        for n, t in stamps:
            if 0 <= n < len(files):
                pairs.append((start + t, files[n]))
        return pairs

    try:
        with ThreadPoolExecutor(max_workers=min(workers, len(chunks))) as pool:
            chunk_results = list(pool.map(run_chunk, chunks))
        merged: list[tuple[float, Path]] = []
        for pairs in chunk_results:
            merged.extend(pairs)
        merged.sort(key=lambda item: item[0])
        unique: list[tuple[float, Path]] = []
        for t, path in merged:
            if unique and abs(t - unique[-1][0]) <= 0.01:
                continue
            unique.append((t, path))
        result: list[tuple[float, Path]] = []
        for i, (t, path) in enumerate(unique, 1):
            dest = frames_dir / f"frame_{i:06d}.jpg"
            shutil.move(str(path), str(dest))
            result.append((t, dest))
        return result
    finally:
        shutil.rmtree(temp_root, ignore_errors=True)


def sample_frames(
    video_path: Path,
    frames_dir: Path,
    duration_s: float,
    runner=run_cmd,
    sample_workers: int = 0,
) -> list[tuple[float, Path]]:
    """Sample native-resolution JPEG frames every 4 seconds (chunked in parallel for long videos)."""
    workers = _resolve_sample_workers(sample_workers)
    if workers > 1 and float(duration_s or 0) >= 600.0:
        return _sample_frames_chunked(
            Path(video_path),
            Path(frames_dir),
            float(duration_s),
            workers,
            runner,
        )
    return _run_frame_pass(
        Path(video_path),
        Path(frames_dir),
        ["-i", str(video_path)],
        "fps=1/4",
        runner,
    )


def load_frame_rgb(video_path: Path, t: float, runner=run_cmd) -> np.ndarray:
    """Decode a single full-resolution frame at timestamp ``t`` as an RGB array."""
    cmd = [
        "ffmpeg",
        "-v",
        "error",
        "-ss",
        f"{float(t):.3f}",
        "-i",
        str(video_path),
        "-frames:v",
        "1",
        "-f",
        "image2pipe",
        "-vcodec",
        "png",
        "-",
    ]
    proc = runner(cmd)
    _require_ok(proc, "ffmpeg frame")
    if not proc.stdout:
        raise RuntimeError(f"ffmpeg produced no frame at {t}")
    image = Image.open(io.BytesIO(proc.stdout)).convert("RGB")
    return np.asarray(image).copy()


def cached_frame_loader(
    screens: list[dict],
    frames_dir: Path,
    fallback: Callable[[float], np.ndarray] | None = None,
    max_gap_s: float = 2.5,
) -> Callable[[float], np.ndarray]:
    """Load a frame from the already-saved 4 s JPEGs, falling back to ffmpeg if needed."""
    frames_dir = Path(frames_dir)
    frames: list[tuple[float, Path]] = []
    for entry in screens:
        name = entry.get("frame")
        if not name:
            continue
        path = frames_dir / str(name)
        if path.is_file():
            frames.append((float(entry["t"]), path))
    frames.sort(key=lambda item: item[0])
    times = [t for t, _ in frames]

    def load(t: float) -> np.ndarray:
        t = float(t)
        if frames:
            idx = bisect.bisect_left(times, t)
            best: int | None = None
            for cand in (idx - 1, idx):
                if 0 <= cand < len(frames):
                    if best is None or abs(times[cand] - t) < abs(times[best] - t):
                        best = cand
            if best is not None and abs(times[best] - t) <= max_gap_s:
                with Image.open(frames[best][1]) as img:
                    return np.asarray(img.convert("RGB")).copy()
        if fallback is None:
            raise FileNotFoundError(f"no cached frame near {t:.1f}s")
        return fallback(t)

    return load


class RapidOcr:
    """Thin lazy wrapper around RapidOCR returning normalised uppercase words."""

    def __init__(self):
        self._engine = None

    def _get_engine(self):
        if self._engine is None:
            from rapidocr import RapidOCR

            self._engine = RapidOCR()
        return self._engine

    def read_lines(self, image) -> list[dict]:
        engine = self._get_engine()
        if isinstance(image, (str, Path)):
            with Image.open(image) as img:
                height = img.height
            result = engine(str(image))
        else:
            arr = np.asarray(image)
            height = int(arr.shape[0])
            payload = arr
            if arr.ndim == 3 and arr.shape[2] == 3:
                payload = np.ascontiguousarray(arr[..., ::-1])
            result = engine(payload)
        txts = getattr(result, "txts", None) or []
        scores = getattr(result, "scores", None) or []
        boxes = getattr(result, "boxes", None)
        if boxes is None:
            boxes = [None] * len(txts)
        return _ocr_lines_from_result(txts, scores, boxes, height)

    def read_words(self, image) -> list[str]:
        if isinstance(image, (str, Path)):
            with Image.open(image) as img:
                height = img.height
        else:
            height = int(np.asarray(image).shape[0])
        return _words_from_lines(self.read_lines(image), height)


def _ocr_lines_from_result(txts, scores, boxes, height: int) -> list[dict]:
    """Normalise raw OCR results into lines with original text, score and bbox."""
    lines: list[dict] = []
    box_list = boxes if boxes is not None else [None] * len(txts)
    for text, score, box in zip(txts, scores, box_list):
        try:
            confidence = float(score)
        except (TypeError, ValueError):
            confidence = 0.0
        if confidence < 0.5:
            continue
        norm = _norm(text)
        if not norm:
            continue
        bbox = None
        if box is not None:
            points = np.asarray(box, dtype=float)
            if points.ndim == 1 and points.shape[0] == 4:
                bbox = [round(float(value), 1) for value in points]
            elif points.ndim == 2 and points.shape[0] >= 2 and points.shape[1] >= 2:
                bbox = [
                    round(float(points[:, 0].min()), 1),
                    round(float(points[:, 1].min()), 1),
                    round(float(points[:, 0].max()), 1),
                    round(float(points[:, 1].max()), 1),
                ]
        lines.append({"text": norm, "raw": str(text), "score": round(confidence, 3), "box": bbox})
    return lines


def _words_from_lines(lines: list[dict], height: int) -> list[str]:
    """Line texts, dropping result tokens whose box is too small to be the banner."""
    words: list[str] = []
    for line in lines:
        text = line.get("text") or ""
        if not text:
            continue
        if _RESULT_RE.search(text):
            bbox = line.get("box")
            if not bbox:
                continue
            if float(bbox[3]) - float(bbox[1]) < 0.06 * height:
                continue
        words.append(text)
    return words


def _vision_box_to_pixels(box, width: int, height: int) -> list[float]:
    """Convert Vision's normalised bottom-left bbox (x, y, w, h) to [x0, y0, x1, y1]."""
    x, y, w, h = (float(value) for value in box)
    x0 = x * width
    x1 = (x + w) * width
    y0 = (1.0 - (y + h)) * height
    y1 = (1.0 - y) * height
    return [round(x0, 1), round(y0, 1), round(x1, 1), round(y1, 1)]


def _vision_lines_from_results(items, width: int, height: int) -> list[dict]:
    texts = []
    scores = []
    boxes = []
    for text, confidence, box in items:
        texts.append(text)
        scores.append(confidence)
        boxes.append(_vision_box_to_pixels(box, width, height))
    return _ocr_lines_from_result(texts, scores, boxes, height)


class AppleVisionOcr:
    """macOS Vision OCR (Neural Engine/GPU): about 20x faster than RapidOCR on Apple Silicon."""

    def __init__(self, languages=("en-US",), use_language_correction: bool = True):
        self._languages = list(languages)
        self._use_language_correction = bool(use_language_correction)
        self._vision = None
        self._nsurl = None
        self._nsdata = None

    def config(self) -> dict:
        return {
            "languages": tuple(self._languages),
            "use_language_correction": self._use_language_correction,
        }

    @property
    def cache_tag(self) -> str:
        return "apple:" + ",".join(self._languages) + f":corr{int(self._use_language_correction)}"

    def _load(self):
        if self._vision is None:
            import Vision
            from Foundation import NSData, NSURL

            self._vision = Vision
            self._nsurl = NSURL
            self._nsdata = NSData
        return self._vision, self._nsurl, self._nsdata

    def _request(self, handler) -> list[tuple]:
        vision, _, _ = self._load()
        request = vision.VNRecognizeTextRequest.alloc().init()
        request.setRecognitionLevel_(vision.VNRequestTextRecognitionLevelAccurate)
        request.setRecognitionLanguages_(self._languages)
        request.setUsesLanguageCorrection_(self._use_language_correction)
        ok, error = handler.performRequests_error_([request], None)
        if not ok:
            raise RuntimeError(f"Vision OCR failed: {error}")
        items = []
        for observation in request.results() or []:
            candidates = observation.topCandidates_(1)
            if not candidates:
                continue
            best = candidates[0]
            bb = observation.boundingBox()
            items.append(
                (
                    str(best.string()),
                    float(best.confidence()),
                    (float(bb.origin.x), float(bb.origin.y), float(bb.size.width), float(bb.size.height)),
                )
            )
        return items

    def read_lines(self, image) -> list[dict]:
        vision, nsurl, nsdata = self._load()
        if isinstance(image, (str, Path)):
            with Image.open(image) as img:
                width, height = img.size
            handler = vision.VNImageRequestHandler.alloc().initWithURL_options_(
                nsurl.fileURLWithPath_(str(image)), None
            )
        else:
            arr = np.asarray(image)
            height, width = int(arr.shape[0]), int(arr.shape[1])
            buf = io.BytesIO()
            Image.fromarray(np.asarray(arr, dtype=np.uint8)).save(buf, format="PNG")
            raw = buf.getvalue()
            handler = vision.VNImageRequestHandler.alloc().initWithData_options_(
                nsdata.dataWithBytes_length_(raw, len(raw)), None
            )
        return _vision_lines_from_results(self._request(handler), width, height)

    def read_words(self, image) -> list[str]:
        if isinstance(image, (str, Path)):
            with Image.open(image) as img:
                height = img.height
        else:
            height = int(np.asarray(image).shape[0])
        return _words_from_lines(self.read_lines(image), height)


def make_ocr():
    """Prefer Apple Vision OCR on macOS; fall back to RapidOCR elsewhere."""
    if sys.platform == "darwin":
        try:
            import Vision  # noqa: F401
        except Exception:
            pass
        else:
            return AppleVisionOcr()
    return RapidOcr()


_OCR_WORKER = None


def _resolve_ocr_workers(ocr_workers: int | None) -> int:
    """Auto OCR workers: up to 6 on big machines (Vision keeps improving to ~6 procs)."""
    if ocr_workers is not None and int(ocr_workers) > 0:
        return int(ocr_workers)
    cpu = os.cpu_count() or 2
    return max(1, min(6, cpu - 2))


def _read_frame_words(ocr, frame_path: str) -> tuple[list[dict], list[str], int, int]:
    with Image.open(frame_path) as img:
        width, height = img.size
    if hasattr(ocr, "read_lines"):
        lines = ocr.read_lines(frame_path)
        words = _words_from_lines(lines, height)
    else:
        lines = []
        words = ocr.read_words(frame_path)
    return lines, words, width, height


def _init_ocr_worker(config: dict) -> None:
    global _OCR_WORKER
    if config.get("kind") == "apple_vision":
        _OCR_WORKER = AppleVisionOcr(
            languages=tuple(config.get("languages") or ("en-US",)),
            use_language_correction=bool(config.get("use_language_correction", True)),
        )
    else:
        _OCR_WORKER = RapidOcr()


def _ocr_frame_task(frame_path: str) -> tuple[list[dict], list[str], int, int]:
    global _OCR_WORKER
    if _OCR_WORKER is None:
        _OCR_WORKER = make_ocr()
    return _read_frame_words(_OCR_WORKER, frame_path)


def _ocr_frame_batch(
    frame_paths: list[str],
    ocr,
    ocr_workers: int | None = 0,
) -> list[tuple[list[dict], list[str], int, int]]:
    workers = _resolve_ocr_workers(ocr_workers)
    if isinstance(ocr, AppleVisionOcr) and workers > 1 and len(frame_paths) > 1:
        config = {"kind": "apple_vision", **ocr.config()}
        context = multiprocessing.get_context("spawn")
        with ProcessPoolExecutor(
            max_workers=workers,
            mp_context=context,
            initializer=_init_ocr_worker,
            initargs=(config,),
        ) as pool:
            return list(pool.map(_ocr_frame_task, frame_paths, chunksize=8))
    return [_read_frame_words(ocr, path) for path in frame_paths]


def scan_video_screens(
    video_path: Path,
    video_dir: Path,
    ocr,
    duration_s: float,
    runner=run_cmd,
    force: bool = False,
    ocr_workers: int = 0,
    sample_workers: int = 0,
) -> list[dict]:
    """OCR sampled frames into cached screen classifications with full raw lines."""
    video_dir = Path(video_dir)
    screens_path = video_dir / "screens.jsonl"
    if screens_path.is_file() and not force:
        cached = []
        for line in screens_path.read_text(encoding="utf-8").splitlines():
            if line.strip():
                entry = json.loads(line)
                entry["screen"] = classify_screen(entry.get("words") or [])
                cached.append(entry)
        return cached
    sampled = sample_frames(
        Path(video_path),
        video_dir / "frames",
        duration_s,
        runner=runner,
        sample_workers=sample_workers,
    )
    scanned = _ocr_frame_batch([str(frame_path) for _, frame_path in sampled], ocr, ocr_workers)
    screens: list[dict] = []
    for (t, frame_path), (lines, words, width, height) in zip(sampled, scanned):
        screens.append(
            {
                "t": float(t),
                "screen": classify_screen(words),
                "words": words,
                "lines": lines,
                "frame": Path(frame_path).name,
                "size": [width, height],
            }
        )
    video_dir.mkdir(parents=True, exist_ok=True)
    with screens_path.open("w", encoding="utf-8") as handle:
        for entry in screens:
            handle.write(json.dumps(entry, ensure_ascii=False) + "\n")
    return screens


def process_video(
    video_id: str,
    meta: dict,
    raw_root: Path,
    ocr,
    templates: dict[int, np.ndarray],
    names_by_id: dict[int, str],
    known_names: set[str],
    channel_name: str,
    runner=run_cmd,
    review: bool = False,
    force: bool = False,
    redownload: bool = False,
    ocr_workers: int = 0,
    sample_workers: int = 0,
    estimate_orders: bool = False,
    keep_video: bool = False,
) -> dict:
    """Run download → screen scan → extraction for one video and cache games.json.

    The downloaded ``video.mp4`` is removed after a successful run unless
    ``keep_video`` is set; the sampled frames, OCR cache and games.json stay,
    so cached screens can be re-extracted without downloading again.
    """
    raw_root = Path(raw_root)
    video_dir = raw_root / "videos" / video_id
    video_dir.mkdir(parents=True, exist_ok=True)
    (video_dir / "meta.json").write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
    video_path = video_dir / "video.mp4"
    games_path = video_dir / "games.json"
    existing_payload: dict = {}
    if games_path.is_file():
        try:
            loaded = json.loads(games_path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                existing_payload = loaded
        except ValueError:
            existing_payload = {}
    frames_dir = video_dir / "frames"
    screens_path = video_dir / "screens.jsonl"
    frames_ok = frames_dir.is_dir() and any(frames_dir.glob("*.jpg"))
    rescan = bool(force or redownload or not frames_ok)
    reuse_cached = screens_path.is_file() and frames_ok and not rescan
    have_video = False
    if reuse_cached:
        have_video = video_path.is_file() and video_path.stat().st_size > 0
    else:
        video_path = download_video(video_id, video_dir, runner=runner, redownload=redownload)
        have_video = True
    screens = scan_video_screens(
        video_path,
        video_dir,
        ocr,
        float(meta.get("duration_s") or 0),
        runner=runner,
        force=rescan,
        ocr_workers=ocr_workers,
        sample_workers=sample_workers,
    )
    ocr_2x_path = video_dir / "ocr_2x_cache.json"
    ocr_2x_tag = getattr(ocr, "cache_tag", "") or type(ocr).__name__
    ocr_2x_cache: dict = {}
    if ocr_2x_path.is_file():
        try:
            stored = json.loads(ocr_2x_path.read_text(encoding="utf-8"))
            if (
                isinstance(stored, dict)
                and stored.get("tag") == ocr_2x_tag
                and isinstance(stored.get("frames"), dict)
            ):
                ocr_2x_cache = stored["frames"]
        except ValueError:
            ocr_2x_cache = {}

    def fallback_frame(t: float) -> np.ndarray:
        if not have_video or not video_path.is_file():
            raise FileNotFoundError(
                f"video for {video_id} was removed; rerun with --redownload to fetch it"
            )
        return load_frame_rgb(video_path, t, runner=runner)

    load_frame = cached_frame_loader(screens, frames_dir, fallback=fallback_frame)
    out = extract_games(
        screens,
        meta,
        channel_name,
        video_id,
        load_frame,
        templates,
        names_by_id,
        known_names,
        ocr=ocr,
        frames_dir=frames_dir,
        ocr_2x_cache=ocr_2x_cache,
        estimate_orders=estimate_orders,
    )
    if ocr_2x_cache:
        ocr_2x_path.write_text(
            json.dumps({"tag": ocr_2x_tag, "frames": ocr_2x_cache}, ensure_ascii=False) + "\n",
            encoding="utf-8",
        )
    frame_files = len(list(frames_dir.glob("*.jpg"))) if frames_dir.is_dir() else 0
    ocr_lines = sum(len(frame.get("lines") or []) for frame in screens)
    if have_video and video_path.is_file():
        video_bytes = video_path.stat().st_size
    else:
        video_bytes = int(existing_payload.get("videoBytes") or 0)
    payload = {
        "video_id": video_id,
        "meta": meta,
        "games": out["games"],
        "skipped": out["skipped"],
        "draft_sessions": out["draft_sessions"],
        "result_events": out["result_events"],
        "events": out.get("events", []),
        "unmatched_results": out.get("unmatched_results", []),
        "screenFrames": len(screens),
        "frameFiles": frame_files,
        "ocrLines": ocr_lines,
        "videoBytes": video_bytes,
    }
    games_path.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    if review:
        write_review_sheets(video_dir / "review", out["games"], load_frame, templates, names_by_id)
    if not keep_video and have_video and video_path.is_file():
        video_path.unlink()
    return payload


def _channel_id_from_arg(channel: str) -> str:
    match = _CHANNEL_ID_RE.search(str(channel))
    return match.group(0) if match else ""


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m pipeline.streamer_vods")
    sub = parser.add_subparsers(dest="command", required=True)

    p_list = sub.add_parser("list", help="list a channel's long past streams")
    p_list.add_argument("--channel", required=True)
    p_list.add_argument("--limit", type=int, default=10)

    p_collect = sub.add_parser("collect", help="download, scan and extract videos")
    p_collect.add_argument("--channel", required=True)
    p_collect.add_argument("--limit", type=int, default=2)
    p_collect.add_argument("--video", action="append", default=[])
    p_collect.add_argument("--force", action="store_true")
    p_collect.add_argument("--redownload", action="store_true")
    p_collect.add_argument("--keep-video", action="store_true", help="keep the downloaded video.mp4 after processing")
    p_collect.add_argument("--review", action="store_true")
    p_collect.add_argument("--no-build", action="store_true")
    p_collect.add_argument("--ocr-workers", type=int, default=0, help="parallel OCR processes (0=auto, 1=serial)")
    p_collect.add_argument(
        "--sample-workers",
        type=int,
        default=0,
        help="parallel ffmpeg sampling chunks for long videos (0=auto, 1=serial)",
    )
    p_collect.add_argument("--pick-orders", action="store_true", help="also estimate pick orders (slow)")

    sub.add_parser("build", help="build the CSV and summary from cached games")
    args = parser.parse_args(argv)

    raw_root = YOUTUBE_ROOT
    if args.command == "list":
        payload = list_channel_streams(args.channel, limit=args.limit)
        channels_dir = raw_root / "channels"
        channels_dir.mkdir(parents=True, exist_ok=True)
        channel_id = payload["channel_id"] or _channel_id_from_arg(args.channel) or "channel"
        (channels_dir / f"{channel_id}.json").write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
        print(json.dumps(payload, indent=2))
        return 0

    if args.command == "build":
        summary = build_dataset(raw_root, config.EXTERNAL_DIR)
        print(json.dumps(summary, indent=2))
        return 0

    entries = load_hero_entries()
    templates = ensure_hero_templates(raw_root, entries)
    names_by_id = {entry["id"]: entry["name"] for entry in entries}
    known_names = {entry["name"] for entry in entries}
    ocr = make_ocr()

    cached_payload = None
    channel_cache = None
    channel_id = _channel_id_from_arg(args.channel)
    if channel_id:
        channel_cache = raw_root / "channels" / f"{channel_id}.json"
        if channel_cache.is_file():
            try:
                cached_payload = json.loads(channel_cache.read_text(encoding="utf-8"))
            except ValueError:
                cached_payload = None

    if args.video:
        video_ids = list(args.video)
    else:
        if cached_payload is None:
            cached_payload = list_channel_streams(args.channel, limit=max(args.limit, 10))
            channel_cache = raw_root / "channels" / f"{cached_payload['channel_id'] or 'channel'}.json"
            channel_cache.parent.mkdir(parents=True, exist_ok=True)
            channel_cache.write_text(json.dumps(cached_payload, indent=2) + "\n", encoding="utf-8")
        video_ids = [entry["video_id"] for entry in cached_payload.get("entries", [])[: args.limit]]

    results = []
    for video_id in video_ids:
        meta = get_video_meta(video_id, raw_root)
        channel_name = meta.get("channel") or ""
        payload = process_video(
            video_id,
            meta,
            raw_root,
            ocr,
            templates,
            names_by_id,
            known_names,
            channel_name,
            review=args.review,
            force=args.force,
            redownload=args.redownload,
            ocr_workers=args.ocr_workers,
            sample_workers=args.sample_workers,
            estimate_orders=args.pick_orders,
            keep_video=args.keep_video,
        )
        results.append(
            {
                "video_id": video_id,
                "games": len(payload["games"]),
                "skipped": payload["skipped"],
            }
        )
    if args.no_build:
        print(json.dumps(results, indent=2))
    else:
        summary = build_dataset(raw_root, config.EXTERNAL_DIR)
        print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
