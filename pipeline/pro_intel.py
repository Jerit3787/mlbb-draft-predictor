"""Descriptive Pro Draft Intelligence: 2025-2026 S+A duos/counters and MPL ID S18 lane splits."""

from __future__ import annotations

import csv
from collections import Counter
from pathlib import Path
from typing import Any

from . import config
from .names import normalize_name

PICK_SLOT_TO_LANE: dict[int, str] = {
    1: "exp",
    2: "jungle",
    3: "mid",
    4: "roam",
    5: "gold",
}

_LANE_ORDER = {lane: idx for idx, lane in enumerate(config.LANES)}


def _hero_id_lookup(heroes: list[dict]) -> dict[str, int]:
    lookup: dict[str, int] = {}
    for hero in heroes:
        norm = normalize_name(str(hero.get("name") or ""))
        if norm:
            lookup[norm] = int(hero["id"])
    return lookup


def _resolve_hero_id(name: Any, lookup: dict[str, int]) -> int | None:
    norm = normalize_name(str(name or ""))
    if not norm:
        return None
    canonical = config.HERO_NAME_ALIASES.get(norm, norm)
    return lookup.get(canonical)


def compute_pro_matchups(
    pro_games: list[dict],
    heroes: list[dict],
    *,
    min_date: str = config.PRO_INTEL_MIN_DATE,
    min_games: int = 20,
    shrink_k: float = 25.0,
    top_n: int = 3,
) -> dict[str, Any]:
    """Compute empirical-Bayes shrunk top pro duos and toughest pro opponents per hero."""
    lookup = _hero_id_lookup(heroes)
    hero_stats: dict[int, list[int]] = {}  # hero_id -> [wins, games]
    ally_stats: dict[tuple[int, int], list[int]] = {}
    opp_stats: dict[tuple[int, int], list[int]] = {}
    used_games = 0

    for game in pro_games:
        date = str(game.get("date") or "").strip()[:10]
        if min_date and (not date or date < str(min_date)):
            continue
        winner = game.get("blue_win")
        if isinstance(winner, bool) or winner not in (0, 1):
            continue
        blue_raw = game.get("blue_heroes") or []
        red_raw = game.get("red_heroes") or []
        if len(blue_raw) != 5 or len(red_raw) != 5:
            continue
        blue_ids = [_resolve_hero_id(name, lookup) for name in blue_raw]
        red_ids = [_resolve_hero_id(name, lookup) for name in red_raw]
        if any(hid is None for hid in blue_ids) or any(hid is None for hid in red_ids):
            continue
        blue: list[int] = [int(hid) for hid in blue_ids if hid is not None]
        red: list[int] = [int(hid) for hid in red_ids if hid is not None]
        if len(set(blue)) != 5 or len(set(red)) != 5 or (set(blue) & set(red)):
            continue

        used_games += 1
        blue_win = int(winner)
        for side, won in ((blue, blue_win), (red, 1 - blue_win)):
            for hid in side:
                entry = hero_stats.get(hid)
                if entry is None:
                    hero_stats[hid] = [won, 1]
                else:
                    entry[0] += won
                    entry[1] += 1
            for i in range(len(side)):
                a = side[i]
                for j in range(i + 1, len(side)):
                    b = side[j]
                    for pair in ((a, b), (b, a)):
                        entry = ally_stats.get(pair)
                        if entry is None:
                            ally_stats[pair] = [won, 1]
                        else:
                            entry[0] += won
                            entry[1] += 1

        for a in blue:
            for b in red:
                entry_ab = opp_stats.get((a, b))
                if entry_ab is None:
                    opp_stats[(a, b)] = [blue_win, 1]
                else:
                    entry_ab[0] += blue_win
                    entry_ab[1] += 1
                entry_ba = opp_stats.get((b, a))
                if entry_ba is None:
                    opp_stats[(b, a)] = [1 - blue_win, 1]
                else:
                    entry_ba[0] += 1 - blue_win
                    entry_ba[1] += 1

    # Group pairs by anchor hero id for O(pairs) ranking.
    allies_by_hero: dict[int, list[tuple[int, int, int]]] = {}
    for (a, b), (wins, count) in ally_stats.items():
        if count >= min_games:
            allies_by_hero.setdefault(a, []).append((b, wins, count))
    opps_by_hero: dict[int, list[tuple[int, int, int]]] = {}
    for (a, b), (wins, count) in opp_stats.items():
        if count >= min_games:
            opps_by_hero.setdefault(a, []).append((b, wins, count))

    by_hero_id: dict[int, dict[str, Any]] = {}
    heroes_with_duos = 0
    heroes_with_counters = 0

    for hero_id in sorted(hero_stats):
        total_wins, total_games = hero_stats[hero_id]
        if total_games <= 0:
            continue
        base_wr = total_wins / total_games

        duo_candidates: list[tuple[float, int, int, float, float]] = []
        for other_id, wins, count in allies_by_hero.get(hero_id, ()):
            pair_wr = wins / count
            raw_lift = pair_wr - base_wr
            shrunk = (count / (count + float(shrink_k))) * raw_lift
            if shrunk > 1e-9:
                duo_candidates.append((shrunk, count, other_id, pair_wr, raw_lift))
        duo_candidates.sort(key=lambda item: (-item[0], -item[1], item[2]))
        duos = [
            {
                "heroId": int(other_id),
                "games": int(count),
                "winRate": round(pair_wr, 4),
                "liftPp": round(raw_lift * 100.0, 1),
            }
            for _shrunk, count, other_id, pair_wr, raw_lift in duo_candidates[:top_n]
        ]

        counter_candidates: list[tuple[float, int, int, float, float]] = []
        for other_id, wins, count in opps_by_hero.get(hero_id, ()):
            pair_wr = wins / count
            raw_lift = pair_wr - base_wr
            shrunk = (count / (count + float(shrink_k))) * raw_lift
            if shrunk < -1e-9:
                counter_candidates.append((shrunk, count, other_id, pair_wr, raw_lift))
        counter_candidates.sort(key=lambda item: (item[0], -item[1], item[2]))
        counters = [
            {
                "heroId": int(other_id),
                "games": int(count),
                "winRate": round(pair_wr, 4),
                "liftPp": round(raw_lift * 100.0, 1),
            }
            for _shrunk, count, other_id, pair_wr, raw_lift in counter_candidates[:top_n]
        ]

        if not duos and not counters:
            continue
        if duos:
            heroes_with_duos += 1
        if counters:
            heroes_with_counters += 1
        by_hero_id[hero_id] = {
            "games": int(total_games),
            "winRate": round(base_wr, 4),
            "duos": duos,
            "counters": counters,
        }

    return {
        "summary": {
            "games": used_games,
            "minDate": str(min_date),
            "minGames": int(min_games),
            "shrinkK": float(shrink_k),
            "heroesWithDuos": heroes_with_duos,
            "heroesWithCounters": heroes_with_counters,
        },
        "byHeroId": by_hero_id,
    }


def load_pro_lane_splits(
    drafts_csv_path: str | Path | None,
    heroes: list[dict],
    *,
    min_games: int = 5,
) -> dict[str, Any] | None:
    """Load MPL ID S18 per-hero lane splits from mpl-drafts.csv (pick_slot 1..5 -> lane)."""
    if drafts_csv_path is None:
        return None
    path = Path(drafts_csv_path)
    if not path.is_file():
        return None

    lookup = _hero_id_lookup(heroes)
    lane_counts: dict[int, Counter[str]] = {}
    distinct_games: set[tuple[str, str]] = set()

    with path.open("r", encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle)
        for row in reader:
            match_id = str(row.get("match_id") or "").strip()
            game_no = str(row.get("game_no") or "").strip()
            if match_id and game_no:
                distinct_games.add((match_id, game_no))
            try:
                slot = int(str(row.get("pick_slot") or "").strip())
            except ValueError:
                continue
            lane = PICK_SLOT_TO_LANE.get(slot)
            if lane is None:
                continue
            hero_id = _resolve_hero_id(row.get("hero_name"), lookup)
            if hero_id is None:
                continue
            lane_counts.setdefault(hero_id, Counter())[lane] += 1

    by_hero_id: dict[int, dict[str, Any]] = {}
    for hero_id in sorted(lane_counts):
        counts = lane_counts[hero_id]
        total = int(sum(counts.values()))
        if total < int(min_games):
            continue
        ordered_lanes = sorted(
            counts.items(),
            key=lambda item: (-item[1], _LANE_ORDER.get(item[0], 99)),
        )
        by_hero_id[hero_id] = {
            "games": total,
            "lanes": [
                {
                    "lane": lane,
                    "games": int(count),
                    "share": round(count / total, 3),
                }
                for lane, count in ordered_lanes
            ],
        }

    return {
        "summary": {
            "source": "MPL Indonesia S18 (id-mpl.com via MPLAnalisis)",
            "license": "CC BY 4.0",
            "games": len(distinct_games),
            "heroesCovered": len(by_hero_id),
        },
        "byHeroId": by_hero_id,
    }
