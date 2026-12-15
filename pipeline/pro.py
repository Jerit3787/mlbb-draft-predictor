"""Parsers for Rone Arena esports schedules and match details."""

from __future__ import annotations

import math
import re
from pathlib import Path
from typing import Any, Iterator

from . import config
from .fetch import load_raw_envelope, raw_exists


def slugify_id(value: Any) -> str:
    return re.sub(r"[^A-Za-z0-9]+", "_", str(value)).strip("_")


def match_cache_name(league: str, match_id: Any) -> str:
    return f"esports_{league}_match_{slugify_id(match_id)}"


def _as_int(value: Any) -> int | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        number = int(value)
    except (TypeError, ValueError):
        return None
    return number


def _iter_matches(body: Any) -> Iterator[dict]:
    if not isinstance(body, dict):
        return
    weeks = body.get("weeks")
    if isinstance(weeks, list):
        for week in weeks:
            if not isinstance(week, dict):
                continue
            for day in week.get("days") or []:
                if not isinstance(day, dict):
                    continue
                for match in day.get("matches") or []:
                    if isinstance(match, dict):
                        yield match
    for day in body.get("days") or []:
        if not isinstance(day, dict):
            continue
        for match in day.get("matches") or []:
            if isinstance(match, dict):
                yield match


def collect_series(league: str, schedule_body: Any, playoffs_body: Any) -> list[dict]:
    """Collect finished, match-id-bearing series from a league's schedule and playoffs."""
    seen: set[str] = set()
    series: list[dict] = []
    for body in (schedule_body, playoffs_body):
        for match in _iter_matches(body):
            if match.get("status") != "finished":
                continue
            match_id = match.get("match_id")
            if match_id is None or str(match_id).strip() == "":
                continue
            key = str(match_id)
            if key in seen:
                continue
            team1 = (match.get("team1") or {}).get("name") or ""
            team2 = (match.get("team2") or {}).get("name") or ""
            winner = match.get("winner")
            series_winner = winner if winner in ("team1", "team2") else None
            seen.add(key)
            series.append(
                {
                    "league": league,
                    "match_id": key,
                    "date": match.get("start_at") or "",
                    "team1": str(team1),
                    "team2": str(team2),
                    "score1": _as_int(match.get("score1")),
                    "score2": _as_int(match.get("score2")),
                    "series_winner": series_winner,
                    "best_of": _as_int(match.get("best_of")),
                }
            )
    series.sort(key=lambda item: (item["date"], item["match_id"]))
    return series


def _parse_duration(value: Any) -> int | None:
    if not isinstance(value, str):
        return None
    parts = value.strip().split(":")
    try:
        numbers = [int(part) for part in parts]
    except ValueError:
        return None
    if len(numbers) == 2:
        return numbers[0] * 60 + numbers[1]
    if len(numbers) == 3:
        return numbers[0] * 3600 + numbers[1] * 60 + numbers[2]
    return None


def _duration_seconds(game: dict) -> int | None:
    estimate = game.get("duration_estimate_seconds")
    if isinstance(estimate, (int, float)) and not isinstance(estimate, bool) and math.isfinite(estimate):
        return int(estimate)
    parsed = _parse_duration(game.get("duration"))
    if parsed is not None:
        return parsed
    return _parse_duration(game.get("duration_estimate"))


def _side_for_team_index(index: int) -> int:
    # winner_side is 1 for the first team listed in the game, 0 for the second.
    return 1 if index == 0 else 0


def parse_match_games(series: dict, detail_body: Any) -> list[dict]:
    """Turn one match detail into game rows, inferring PH winners only when certain."""
    if not isinstance(detail_body, dict):
        return []
    games = detail_body.get("games")
    if not isinstance(games, list):
        return []

    league = series.get("league") or ""
    match_id = str(series.get("match_id") or "")
    series_id = f"{league}:{match_id}"
    team1_sched = series.get("team1")
    team2_sched = series.get("team2")
    score1 = _as_int(series.get("score1"))
    score2 = _as_int(series.get("score2"))
    schedule_winner = series.get("series_winner")
    if schedule_winner == "team1" and team1_sched:
        series_winner_name = team1_sched
    elif schedule_winner == "team2" and team2_sched:
        series_winner_name = team2_sched
    else:
        series_winner_name = None

    total_expected = None
    if score1 is not None and score2 is not None:
        total_expected = score1 + score2
    names_match = (
        bool(team1_sched)
        and bool(team2_sched)
        and team1_sched != team2_sched
    )

    rows: list[dict] = []
    last_index = len(games) - 1

    for index, game in enumerate(games):
        if not isinstance(game, dict):
            continue
        teams = game.get("teams")
        if not isinstance(teams, list) or len(teams) != 2:
            continue
        teams = [team if isinstance(team, dict) else {} for team in teams]
        names = [str((team.get("team") or {}).get("name") or "") for team in teams]
        heroes_by_team = []
        for team in teams:
            players = team.get("players") if isinstance(team.get("players"), list) else []
            heroes_by_team.append(
                [
                    str((p.get("hero") or {}).get("name") or "")
                    for p in players
                    if isinstance(p, dict)
                ]
            )

        winner_index: int | None = None
        winner_source: str | None = None
        true_flags = [i for i, team in enumerate(teams) if team.get("winner") is True]
        flag_conflict = len(true_flags) > 1

        if len(true_flags) == 1:
            winner_index = true_flags[0]
            winner_source = "team_flag"
        elif not flag_conflict:
            inferable = (
                series_winner_name is not None
                and total_expected is not None
                and total_expected == len(games)
                and names_match
                and (team1_sched in names)
                and (team2_sched in names)
                and score1 is not None
                and score2 is not None
            )
            if inferable:
                if schedule_winner == "team1":
                    winner_score, loser_score = score1, score2
                else:
                    winner_score, loser_score = score2, score1
                winning_name: str | None = None
                if winner_score > loser_score:
                    if loser_score == 0:
                        # Every game of a sweep belongs to the series winner.
                        winning_name = series_winner_name
                    elif index == last_index:
                        # Only the deciding game is certain in a non-sweep.
                        winning_name = series_winner_name
                if winning_name is not None and winning_name in names:
                    winner_index = names.index(winning_name)

        if winner_index is not None:
            winner_side = _side_for_team_index(winner_index)
            if winner_source is None:
                winner_source = "series_inference"
        else:
            winner_side = None
            winner_source = None

        number = _as_int(game.get("number"))
        if number is None:
            number = index + 1
        rows.append(
            {
                "game_id": f"{series_id}:{number}",
                "league": league,
                "series_id": series_id,
                "game_number": number,
                "date": series.get("date") or "",
                "team1": names[0],
                "team2": names[1],
                "team1_heroes": heroes_by_team[0],
                "team2_heroes": heroes_by_team[1],
                "winner_side": winner_side,
                "winner_source": winner_source,
                "duration_seconds": _duration_seconds(game),
                "source_match_id": match_id,
            }
        )
    return rows


def _valid_lineup(heroes: Any) -> bool:
    return (
        isinstance(heroes, list)
        and len(heroes) == 5
        and all(isinstance(name, str) and name.strip() for name in heroes)
        and len(set(heroes)) == 5
    )


def _new_stats(stats: dict | None) -> dict:
    if stats is None:
        return {}
    for key in (
        "raw_games",
        "no_winner",
        "invalid_lineup",
        "missing_detail",
        "duplicate",
    ):
        stats.setdefault(key, 0)
    return stats


def parse_pro_games(
    raw_dir: str | Path,
    stats: dict | None = None,
    fetched_times: list[str] | None = None,
) -> list[dict]:
    """Read cached pro match details and return valid games with a known winner.

    When fetched_times is provided, the fetchedAt timestamp of every raw envelope read
    is appended so the dataset summary can record when the underlying data was fetched.
    """
    raw_dir = Path(raw_dir)
    stats = _new_stats(stats)
    valid: list[dict] = []
    seen_games: set[str] = set()

    def read_body(cache_name: str) -> Any:
        envelope = load_raw_envelope(raw_dir, cache_name)
        if fetched_times is not None:
            fetched = envelope.get("fetchedAt")
            if isinstance(fetched, str) and fetched:
                fetched_times.append(fetched)
        return envelope.get("body", {})

    for league in config.LEAGUES:
        sched_name = f"esports_{league}_schedule"
        playoff_name = f"esports_{league}_playoffs"
        if not raw_exists(raw_dir, sched_name) and not raw_exists(raw_dir, playoff_name):
            continue
        schedule_body = read_body(sched_name) if raw_exists(raw_dir, sched_name) else {}
        playoffs_body = read_body(playoff_name) if raw_exists(raw_dir, playoff_name) else {}

        for series in collect_series(league, schedule_body, playoffs_body):
            cache_name = match_cache_name(league, series["match_id"])
            if not raw_exists(raw_dir, cache_name):
                stats["missing_detail"] += 1
                continue
            detail = read_body(cache_name)
            for row in parse_match_games(series, detail):
                stats["raw_games"] += 1
                if row["winner_side"] is None:
                    stats["no_winner"] += 1
                    continue
                h1 = row["team1_heroes"]
                h2 = row["team2_heroes"]
                if not (_valid_lineup(h1) and _valid_lineup(h2)) or len(set(h1) | set(h2)) != 10:
                    stats["invalid_lineup"] += 1
                    continue
                if row["game_id"] in seen_games:
                    stats["duplicate"] += 1
                    continue
                seen_games.add(row["game_id"])
                valid.append(row)

    valid.sort(key=lambda item: (item.get("date") or "", item["game_id"]))
    return valid
