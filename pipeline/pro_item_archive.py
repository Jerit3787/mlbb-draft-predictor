"""Committed archive of finished pro matches: heroes, final items and winners.

Rone only lists the current season, and ``data/raw`` is never committed. Without this
archive, pro item evidence would shrink whenever a season rolls over or a clean machine
(the weekly job) rebuilds the bundle. Matches are merged by cache name and never removed.
"""

from __future__ import annotations

import json
import re
from datetime import date
from pathlib import Path
from typing import Any

MATCH_FILE_RE = re.compile(r"^extra_esports_(id|ph|my)_match_.+\.json$")
SCHEDULE_FILE_RE = re.compile(r"^extra_esports_([a-z]+)_(schedule|playoffs)\.json$")
# Items and winners can be filled in after match day, so recent matches are fetched again.
SETTLED_AFTER_DAYS = 14


def _load_body(path: Path) -> Any:
    with path.open("r", encoding="utf-8") as handle:
        return (json.load(handle) or {}).get("body")


def _match_dates(raw_dir: Path) -> dict[str, str]:
    """Match cache stem -> match day (YYYY-MM-DD), from the cached schedule and playoffs files."""
    from .rone_expand import _safe  # cache-name rule shared with the fetcher

    dates: dict[str, str] = {}

    def walk(value: Any, league: str) -> None:
        if isinstance(value, dict):
            match_id = value.get("match_id")
            start = value.get("start_at")
            if match_id not in (None, "") and isinstance(start, str) and len(start) >= 10:
                dates[f"extra_esports_{league}_match_{_safe(match_id)}"] = start[:10]
            for item in value.values():
                if isinstance(item, (dict, list)):
                    walk(item, league)
        elif isinstance(value, list):
            for item in value:
                walk(item, league)

    for path in sorted(raw_dir.glob("extra_esports_*.json")):
        found = SCHEDULE_FILE_RE.match(path.name)
        if found:
            walk(_load_body(path), found.group(1))
    return dates


def _compact_team(team: dict) -> dict:
    winner = team.get("winner")
    players = []
    for player in team.get("players") or []:
        player = player or {}
        name = str((player.get("hero") or {}).get("name") or "")
        ids = [str((item or {}).get("id") or "") for item in player.get("items") or []]
        players.append([name, [item_id for item_id in ids if item_id]])
    return {"win": winner if isinstance(winner, bool) else None, "players": players}


def matches_from_raw(raw_dir: str | Path) -> dict[str, dict]:
    """Compact every cached match that has at least one two-team game."""
    raw_dir = Path(raw_dir)
    if not raw_dir.is_dir():
        return {}
    dates = _match_dates(raw_dir)
    matches: dict[str, dict] = {}
    for path in sorted(raw_dir.glob("extra_esports_*_match_*.json")):
        if not MATCH_FILE_RE.match(path.name):
            continue
        body = _load_body(path)
        games = []
        for game in (body.get("games") if isinstance(body, dict) else None) or []:
            teams = game.get("teams") if isinstance(game, dict) else None
            if isinstance(teams, list) and len(teams) == 2:
                games.append({"n": game.get("number"), "teams": [_compact_team(team) for team in teams]})
        if games:
            matches[path.stem] = {"date": dates.get(path.stem), "games": games}
    return matches


def _fullness(record: dict) -> tuple[int, int, int]:
    """(games, item slots, known winners): how much a copy of a match knows."""
    teams = [team for game in record["games"] for team in game["teams"]]
    return (
        len(record["games"]),
        sum(len(items) for team in teams for _, items in team["players"]),
        sum(1 for team in teams if team["win"] is not None),
    )


def merge_matches(old: dict[str, dict], new: dict[str, dict]) -> dict[str, dict]:
    """Union by match; a repeated match is replaced only by a copy that knows at least as much."""
    merged = dict(old)
    for key, record in new.items():
        known = merged.get(key)
        if known is None:
            merged[key] = record
        elif all(a >= b for a, b in zip(_fullness(record), _fullness(known))):
            merged[key] = {**record, "date": record["date"] or known["date"]}
    return merged


def is_settled(record: dict, today: date) -> bool:
    try:
        played = date.fromisoformat(str(record.get("date")))
    except ValueError:
        return False
    return (today - played).days >= SETTLED_AFTER_DAYS


def load_archive(path: str | Path | None) -> dict[str, dict]:
    if path is None or not Path(path).is_file():
        return {}
    return json.loads(Path(path).read_text(encoding="utf-8"))["matches"]


def save_archive(path: str | Path, matches: dict[str, dict]) -> None:
    """One match per line, so weekly diffs show only the matches that were added."""
    rows = ",\n".join(
        f"{json.dumps(key)}:{json.dumps(matches[key], ensure_ascii=False, separators=(',', ':'))}"
        for key in sorted(matches)
    )
    Path(path).write_bytes(f'{{"matches":{{\n{rows}\n}}}}\n'.encode("utf-8"))


def update_archive(raw_dir: str | Path, path: str | Path) -> dict:
    old = load_archive(path)
    merged = merge_matches(old, matches_from_raw(raw_dir))
    if merged != old:
        save_archive(path, merged)
    return {
        "matches": len(merged),
        "games": sum(len(record["games"]) for record in merged.values()),
        "added": len(merged) - len(old),
    }
