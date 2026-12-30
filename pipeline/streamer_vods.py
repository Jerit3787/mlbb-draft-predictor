"""Collect ranked MLBB drafts from streamers' YouTube past streams.

The collector lists a channel's past live streams with ``yt-dlp``, downloads a
low-resolution video, samples keyframes with ``ffmpeg``, classifies screens with
RapidOCR, matches hero icons against the Rone portraits and writes ranked games
(5 picks + bans per side + winner) into a game CSV compatible with the rest of
the data pipeline. Raw video and intermediate files stay in ``data/raw/youtube``.
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import re
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

from . import config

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
)
GRID_TABS = ("SEMUA", "TANK", "FIGHTER", "ASSASSIN", "MARKSMAN", "MAGE", "SUPPORT")
LOBBY_PHRASES = ("MULAI GAME", "MULAI", "RANKED", "PERINGKAT", "MENCARI LAWAN")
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
    if all(tab in tokens for tab in GRID_TABS):
        return "draft"
    if any(phrase in joined for phrase in LOBBY_PHRASES):
        return "lobby"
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


def _has_rank_signal(words: list[str]) -> bool:
    joined = _joined(words)
    return bool(_RANK_TIER_RE.search(joined) or _RANK_COUNTER_RE.search(joined))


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
    if _has_rank_signal(lobby_words):
        evidence = "lobby_rank_badge"
    else:
        result_end = result[-1]["t"]
        post_words = [
            word
            for frame in screens
            if frame.get("screen") == "lobby" and result_end <= frame["t"] <= result_end + 180
            for word in (frame.get("words") or [])
        ]
        if _has_rank_signal(post_words):
            evidence = "post_result_rank"
    if not evidence:
        return False, ""
    if _placeholders_present(session):
        evidence += "+placeholders"
    return True, evidence


SLOT_MIN_SCORE = 0.75
SLOT_MIN_MARGIN = 0.08
ICON_SIZE = 64
_MASK_RADIUS = 28.0
_YY, _XX = np.mgrid[0:ICON_SIZE, 0:ICON_SIZE]
_CENTER = (ICON_SIZE - 1) / 2.0
_ICON_MASK = (((_XX - _CENTER) ** 2 + (_YY - _CENTER) ** 2) <= _MASK_RADIUS**2).astype(np.float32)


def _r(x0: float, y0: float, x1: float, y1: float) -> tuple[float, float, float, float]:
    return (round(x0, 4), round(y0, 4), round(x1, 4), round(y1, 4))


_PICK_Y = [
    (0.0833, 0.2222),
    (0.2153, 0.3542),
    (0.3472, 0.4861),
    (0.4792, 0.6181),
    (0.6111, 0.7500),
]
_BAN_X_BLUE = [
    (0.0289, 0.0648),
    (0.0734, 0.1094),
    (0.1180, 0.1539),
    (0.1625, 0.1984),
    (0.2070, 0.2430),
]
_BAN_X_RED = [
    (0.7570, 0.7930),
    (0.8016, 0.8375),
    (0.8461, 0.8820),
    (0.8906, 0.9266),
    (0.9352, 0.9711),
]
LAYOUT_FULL_720P: dict[str, list[tuple[float, float, float, float]]] = {
    "blue_picks": [_r(0.0375, y0, 0.1156, y1) for y0, y1 in _PICK_Y],
    "red_picks": [_r(0.8844, y0, 0.9625, y1) for y0, y1 in _PICK_Y],
    "blue_bans": [_r(x0, 0.0042, x1, 0.0681) for x0, x1 in _BAN_X_BLUE],
    "red_bans": [_r(x0, 0.0042, x1, 0.0681) for x0, x1 in _BAN_X_RED],
}
LAYOUT_KEYS = ("blue_picks", "red_picks", "blue_bans", "red_bans")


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
        for rect in rects[key]:
            crop = crop_rect(frame_rgb, scale_rect(rect, width, height))
            hero_id, score, margin = match_icon(crop, templates)
            group.append(
                {
                    "hero_id": hero_id,
                    "hero": names_by_id.get(hero_id, str(hero_id)),
                    "score": round(score, 4),
                    "margin": round(margin, 4),
                    "accepted": bool(score >= SLOT_MIN_SCORE and margin >= SLOT_MIN_MARGIN),
                }
            )
        slots[key] = group
    return slots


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


def extract_game_from_candidates(
    candidate_frames: list[dict],
    load_frame: Callable[[float], np.ndarray],
    templates: dict[int, np.ndarray],
    names_by_id: dict[int, str],
    known_names: set[str],
    header: dict,
    layout: dict[str, list[tuple[float, float, float, float]]] | None = None,
) -> tuple[dict | None, str]:
    """Try candidate frames newest to oldest; return the first valid game row."""
    reason = "no_candidate"
    for frame in candidate_frames:
        slots = extract_slots(load_frame(float(frame["t"])), templates, names_by_id, layout)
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
        picks_both = set(blue_heroes) | set(red_heroes)
        blue_bans, blue_complete = filter_bans(slots["blue_bans"], picks_both, known_names)
        red_bans, red_complete = filter_bans(slots["red_bans"], picks_both, known_names)
        kept_ban_scores = [
            slot["score"]
            for key, kept in (("blue_bans", blue_bans), ("red_bans", red_bans))
            for slot in slots[key]
            if slot["accepted"] and slot["hero"] in kept
        ]
        confidence = min(
            [slot["score"] for slot in blue_pick_slots + red_pick_slots] + kept_ban_scores
        )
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
            "draft_end_s": draft_end_s,
        }
        return game, ""
    return None, reason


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
) -> dict:
    """Pair drafts with results, verify ranked mode and extract validated games."""
    sessions = group_events(screens, "draft")
    results = group_events(screens, "result")
    pairs = pair_drafts_with_results(sessions, results)
    skipped: Counter = Counter()

    paired_sessions = {id(pair["session"]) for pair in pairs}
    paired_results = {id(pair["result"]) for pair in pairs}
    for session in sessions:
        if id(session) not in paired_sessions:
            skipped["no_result"] += 1
    for result in results:
        if id(result) not in paired_results:
            skipped["unmatched_result"] += 1

    games: list[dict] = []
    for pair in pairs:
        session = pair["session"]
        ok, evidence = verify_ranked(screens, session, pair["result"])
        if not ok:
            skipped["unranked_or_unverified_mode"] += 1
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
        game, reason = extract_game_from_candidates(
            candidates, load_frame, templates, names_by_id, known_names, header, layout
        )
        if game is None:
            skipped[reason] += 1
            continue
        game["result_t"] = pair["result_s"]
        games.append(game)

    return {
        "games": games,
        "skipped": dict(sorted(skipped.items())),
        "draft_sessions": len(sessions),
        "result_events": len(results),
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
        slots = extract_slots(frame, templates, names_by_id, layout)
        cell_w, cell_h, icon = 200, 130, 96
        sheet = Image.new("RGB", (cell_w * 5, cell_h * 4), (18, 18, 24))
        draw = ImageDraw.Draw(sheet)
        row = 0
        for key in LAYOUT_KEYS:
            side, _, kind_key = key.partition("_")
            kind = "pick" if kind_key.startswith("pick") else "ban"
            for index, slot in enumerate(slots[key], start=1):
                rect = (layout or LAYOUT_FULL_720P)[key][index - 1]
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
]
_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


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
    channels: dict[tuple[str, str], dict] = {}

    for payload in videos:
        meta = payload.get("meta") or {}
        video_id = str(payload.get("video_id") or "")
        channel_name = str(meta.get("channel") or "")
        channel_id = str(meta.get("channel_id") or "")
        draft_sessions += int(payload.get("draft_sessions") or 0)
        result_events += int(payload.get("result_events") or 0)
        sampled_frames += int(payload.get("screenFrames") or 0)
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
