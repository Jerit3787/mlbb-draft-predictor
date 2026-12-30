"""Collect ranked MLBB drafts from streamers' YouTube past streams.

The collector lists a channel's past live streams with ``yt-dlp``, downloads a
low-resolution video, samples keyframes with ``ffmpeg``, classifies screens with
RapidOCR, matches hero icons against the Rone portraits and writes ranked games
(5 picks + bans per side + winner) into a game CSV compatible with the rest of
the data pipeline. Raw video and intermediate files stay in ``data/raw/youtube``.
"""

from __future__ import annotations

import re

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
