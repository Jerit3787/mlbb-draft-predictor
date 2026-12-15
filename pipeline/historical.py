"""Load the historical Liquipedia-derived MLBB tournament game dataset.

Source: LiTianYeoh/MLBB_Tournament_Analysis (analysis/data/consolidated_game_data_20240505.csv),
a consolidation of Liquipedia Mobile Legends tournament pages. Licensed CC BY-SA 3.0.
"""

from __future__ import annotations

import ast
import csv
import hashlib
import math
from collections import Counter
from datetime import datetime
from pathlib import Path

from . import config
from .names import normalize_name


def _tuple(value):
    try:
        parsed = ast.literal_eval(value or "")
    except (ValueError, SyntaxError):
        return []
    return list(parsed) if isinstance(parsed, (tuple, list)) else []


def _date(raw):
    text = str(raw or "").strip()
    if not text:
        return None
    try:
        return datetime.strptime(text, "%Y%m%d").strftime("%Y-%m-%d")
    except ValueError:
        return None


def _number(value):
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def _read_tournaments(path):
    result = {}
    path = Path(path)
    with path.open(encoding="utf-8", newline="") as handle:
        for row in csv.DictReader(handle):
            code = str(row.get("tournament_code") or "").strip()
            if not code:
                continue
            result[code] = {
                "name": str(row.get("tournament_name") or "").strip(),
                "tier": str(row.get("tier") or "").strip(),
                "url": str(row.get("url") or "").strip(),
                "patch": str(row.get("patch_code") or "").strip(),
            }
    return result


def load_historical_games(games_path, tournaments_path, heroes):
    games_path = Path(games_path)
    tournaments_path = Path(tournaments_path)
    raw_bytes = games_path.read_bytes()
    tournament_bytes = tournaments_path.read_bytes()
    tournaments = _read_tournaments(tournaments_path)
    lookup = {normalize_name(hero["name"]): str(hero["name"]) for hero in heroes}

    def resolve(names):
        resolved = []
        for name in names:
            canonical = lookup.get(normalize_name(name))
            if canonical is not None:
                resolved.append(canonical)
        return resolved

    skipped = Counter()
    unresolved_picks = set()
    unresolved_ban_names = set()
    games = []
    raw_rows = 0

    with games_path.open(encoding="utf-8", newline="") as handle:
        for row in csv.DictReader(handle):
            raw_rows += 1
            date = _date(row.get("date"))
            if date is None:
                skipped["bad_date"] += 1
                continue
            t1_picks_raw = _tuple(row.get("t1_picks"))
            t2_picks_raw = _tuple(row.get("t2_picks"))
            t1_bans_raw = _tuple(row.get("t1_bans"))
            t2_bans_raw = _tuple(row.get("t2_bans"))
            t1_picks = [lookup.get(normalize_name(name)) for name in t1_picks_raw]
            t2_picks = [lookup.get(normalize_name(name)) for name in t2_picks_raw]
            unknown_picks = [
                name
                for name, canonical in zip(t1_picks_raw + t2_picks_raw, t1_picks + t2_picks)
                if canonical is None
            ]
            if unknown_picks:
                skipped["unresolved_pick"] += 1
                for name in unknown_picks:
                    unresolved_picks.add(str(name).strip().lower())
                continue
            if len(t1_picks) != 5 or len(t2_picks) != 5:
                skipped["bad_count"] += 1
                continue
            if len(set(t1_picks)) != 5 or len(set(t2_picks)) != 5:
                skipped["dup_pick"] += 1
                continue
            if set(t1_picks) & set(t2_picks):
                skipped["pick_both"] += 1
                continue

            t1_bans = []
            raw_unknown_bans = []
            for name in t1_bans_raw:
                canonical = lookup.get(normalize_name(name))
                if canonical is None:
                    raw_unknown_bans.append(str(name).strip().lower())
                else:
                    t1_bans.append(canonical)
            t2_bans = []
            for name in t2_bans_raw:
                canonical = lookup.get(normalize_name(name))
                if canonical is None:
                    raw_unknown_bans.append(str(name).strip().lower())
                else:
                    t2_bans.append(canonical)
            picked = set(t1_picks) | set(t2_picks)
            if picked & (set(t1_bans) | set(t2_bans)):
                skipped["pick_and_ban"] += 1
                continue
            if len(set(t1_bans)) != len(t1_bans) or len(set(t2_bans)) != len(t2_bans):
                skipped["dup_ban"] += 1
                continue

            side1 = str(row.get("t1_side") or "").strip().lower()
            side2 = str(row.get("t2_side") or "").strip().lower()
            if side1 not in ("blue", "red") or side2 not in ("blue", "red") or side1 == side2:
                skipped["bad_side"] += 1
                continue
            result1 = _number(row.get("t1_result"))
            result2 = _number(row.get("t2_result"))
            if (
                result1 not in (0.0, 1.0)
                or result2 not in (0.0, 1.0)
                or result1 == result2
            ):
                skipped["bad_result"] += 1
                continue

            tournament_code = str(row.get("tournament_code") or "").strip()
            info = tournaments.get(tournament_code, {})
            tournament_name = info.get("name") or f"Tournament {tournament_code}"
            tier = info.get("tier") or ""
            source_url = info.get("url") or ""
            patch = info.get("patch") or ""
            t1_name = str(row.get("t1_name") or "").strip()
            t2_name = str(row.get("t2_name") or "").strip()
            pair = "|".join(sorted([t1_name.lower(), t2_name.lower()]))
            game_number_raw = str(row.get("game_no") or "").strip()
            try:
                game_number = int(float(game_number_raw))
            except ValueError:
                game_number = game_number_raw
            series_id = f"{tournament_code}:{date}:{pair}"
            game_id = f"liquipedia-historical:{tournament_code}:{date}:{game_number}:{t1_name}:{t2_name}"
            duration = _number(row.get("game_time_sec"))
            bestof = _number(row.get("match_format_BON"))
            if side1 == "blue":
                blue_team, red_team = t1_name, t2_name
                blue_picks, red_picks = t1_picks, t2_picks
                blue_bans, red_bans = t1_bans, t2_bans
                blue_win = int(result1 == 1.0)
            else:
                blue_team, red_team = t2_name, t1_name
                blue_picks, red_picks = t2_picks, t1_picks
                blue_bans, red_bans = t2_bans, t1_bans
                blue_win = int(result2 == 1.0)

            unresolved_ban_names.update(raw_unknown_bans)
            games.append(
                {
                    "game_id": game_id,
                    "source": config.HISTORICAL_SOURCE,
                    "tournament_code": tournament_code,
                    "tournament": tournament_name,
                    "tier": tier,
                    "stage": str(row.get("tournament_stage") or "").strip(),
                    "date": date,
                    "game_number": game_number,
                    "series_id": series_id,
                    "blue_team": blue_team,
                    "red_team": red_team,
                    "blue_heroes": blue_picks,
                    "red_heroes": red_picks,
                    "blue_bans": blue_bans,
                    "red_bans": red_bans,
                    "blue_win": blue_win,
                    "duration_seconds": int(duration) if duration is not None and duration >= 0 else None,
                    "best_of": int(bestof) if bestof is not None and bestof > 0 else None,
                    "patch": patch,
                    "source_url": source_url,
                }
            )

    dates = sorted(game["date"] for game in games)
    tiers = Counter(game["tier"] or "unknown" for game in games)
    heroes_with_picks = {
        name for game in games for name in game["blue_heroes"] + game["red_heroes"]
    }
    summary = {
        "source": config.HISTORICAL_SOURCE,
        "retrievedAt": config.HISTORICAL_RETRIEVED_AT,
        "rawRows": raw_rows,
        "games": len(games),
        "skippedRows": sum(skipped.values()),
        "skippedReasons": dict(sorted(skipped.items())),
        "unresolvedPicks": sorted(unresolved_picks),
        "unresolvedBanNames": sorted(unresolved_ban_names),
        "tournaments": len({game["tournament_code"] for game in games}),
        "tiers": dict(sorted(tiers.items())),
        "dateRange": {
            "oldest": dates[0] if dates else None,
            "latest": dates[-1] if dates else None,
        },
        "blueWinRate": (
            sum(game["blue_win"] for game in games) / len(games) if games else None
        ),
        "heroesWithPicks": len(heroes_with_picks),
        "gamesSha256": hashlib.sha256(raw_bytes).hexdigest(),
        "tournamentsSha256": hashlib.sha256(tournament_bytes).hexdigest(),
    }
    return {"games": games, "summary": summary}


def compute_historical_team_stats(games):
    teams = {}

    def team_entry(name):
        if name not in teams:
            teams[name] = {
                "games": 0,
                "wins": 0,
                "blueGames": 0,
                "blueWins": 0,
                "redGames": 0,
                "redWins": 0,
                "tournamentCodes": set(),
                "firstDate": None,
                "lastDate": None,
            }
        return teams[name]

    for game in games:
        blue_win = int(game["blue_win"])
        for side, name, won in (
            ("blue", game["blue_team"], blue_win == 1),
            ("red", game["red_team"], blue_win == 0),
        ):
            if not name:
                continue
            entry = team_entry(name)
            entry["games"] += 1
            entry["wins"] += int(won)
            entry[f"{side}Games"] += 1
            entry[f"{side}Wins"] += int(won)
            entry["tournamentCodes"].add(game["tournament_code"])
            date = game["date"]
            if entry["firstDate"] is None or date < entry["firstDate"]:
                entry["firstDate"] = date
            if entry["lastDate"] is None or date > entry["lastDate"]:
                entry["lastDate"] = date

    result = {}
    for name, entry in teams.items():
        result[name] = {
            "games": entry["games"],
            "wins": entry["wins"],
            "winRate": entry["wins"] / entry["games"] if entry["games"] else None,
            "blueGames": entry["blueGames"],
            "blueWins": entry["blueWins"],
            "redGames": entry["redGames"],
            "redWins": entry["redWins"],
            "tournaments": len(entry["tournamentCodes"]),
            "firstDate": entry["firstDate"],
            "lastDate": entry["lastDate"],
        }
    return result


def compute_historical_hero_stats(games, heroes):
    by_name = {str(hero["name"]): str(hero["id"]) for hero in heroes}
    counts = {
        str(hero["id"]): {"picks": 0, "wins": 0, "bans": 0} for hero in heroes
    }
    total = len(games)
    for game in games:
        blue_win = int(game["blue_win"])
        for side, picks in (("blue", game["blue_heroes"]), ("red", game["red_heroes"])):
            won = blue_win if side == "blue" else 1 - blue_win
            for name in picks:
                entry = counts.get(by_name.get(name, ""))
                if entry is not None:
                    entry["picks"] += 1
                    entry["wins"] += won
        for name in game.get("blue_bans", []) + game.get("red_bans", []):
            entry = counts.get(by_name.get(name, ""))
            if entry is not None:
                entry["bans"] += 1

    stats = {}
    for hero in heroes:
        key = str(hero["id"])
        entry = counts[key]
        picks, wins, bans = entry["picks"], entry["wins"], entry["bans"]
        pick_rate = picks / total if total else 0.0
        ban_rate = bans / total if total else 0.0
        stats[key] = {
            "picks": picks,
            "wins": wins,
            "winRate": wins / picks if picks else None,
            "pickRate": pick_rate,
            "bans": bans,
            "banRate": ban_rate,
            "presence": pick_rate + ban_rate,
        }
    return stats
