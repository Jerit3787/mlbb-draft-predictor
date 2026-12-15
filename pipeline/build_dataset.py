"""Assemble processed datasets from cached Rone Arena raw responses."""

from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from . import config
from .fantasy import (
    _lanes_from_lane_body,
    parse_builds,
    parse_heroes,
    parse_pair_matrices,
)
from .fetch import load_raw, raw_exists
from .pro import parse_pro_games


def _normalize_name(name: Any) -> str:
    cleaned = re.sub(r"[^a-z0-9]+", "", str(name or "").lower())
    return config.HERO_NAME_ALIASES.get(cleaned, cleaned)


def _write_json(path: Path, payload: Any) -> None:
    with path.open("w", encoding="utf-8") as handle:
        json.dump(payload, handle, ensure_ascii=False, indent=2, sort_keys=True)
        handle.write("\n")


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def build_all(raw_dir: str | Path, processed_dir: str | Path) -> dict:
    raw_dir = Path(raw_dir)
    processed_dir = Path(processed_dir)
    processed_dir.mkdir(parents=True, exist_ok=True)

    heroes_body = load_raw(raw_dir, "heroes")
    positions_body = load_raw(raw_dir, "positions")
    rank_body = load_raw(raw_dir, "rank_mythic")
    equipment_body = load_raw(raw_dir, "equipment")
    spells_body = load_raw(raw_dir, "spells")
    emblems_body = load_raw(raw_dir, "emblems")

    # First pass gives us hero IDs and lane eligibility known from positions.
    base_heroes = parse_heroes(heroes_body, positions_body, {}, {}, lane_bodies={})

    lane_bodies: dict[int, Any] = {}
    lane_timelines: dict[tuple[int, str], Any] = {}
    builds_bodies: dict[tuple[int, str], Any] = {}
    teammates_bodies: dict[int, Any] = {}
    counters_bodies: dict[int, Any] = {}

    for base in base_heroes:
        hero_id = int(base["id"])
        code = f"{hero_id:03d}"

        lane_body = None
        lane_cache = f"hero_{code}_lane"
        if raw_exists(raw_dir, lane_cache):
            lane_body = load_raw(raw_dir, lane_cache)
            lane_bodies[hero_id] = lane_body

        lanes = list(base.get("lanes") or [])
        if not lanes and lane_body is not None:
            lanes = _lanes_from_lane_body(lane_body)

        for lane in lanes:
            timeline_cache = f"hero_{code}_{lane}_timeline"
            if raw_exists(raw_dir, timeline_cache):
                lane_timelines[(hero_id, lane)] = load_raw(raw_dir, timeline_cache)
            builds_cache = f"hero_{code}_{lane}_builds"
            if raw_exists(raw_dir, builds_cache):
                builds_bodies[(hero_id, lane)] = load_raw(raw_dir, builds_cache)

        teammates_cache = f"hero_{code}_teammates"
        if raw_exists(raw_dir, teammates_cache):
            teammates_bodies[hero_id] = load_raw(raw_dir, teammates_cache)
        counters_cache = f"hero_{code}_counters"
        if raw_exists(raw_dir, counters_cache):
            counters_bodies[hero_id] = load_raw(raw_dir, counters_cache)

    heroes = parse_heroes(
        heroes_body,
        positions_body,
        rank_body,
        lane_timelines,
        lane_bodies=lane_bodies,
    )
    hero_ids = [int(h["id"]) for h in heroes]
    ally_matrix, counter_matrix = parse_pair_matrices(
        hero_ids, heroes, teammates_bodies, counters_bodies
    )
    builds = parse_builds(heroes, builds_bodies, equipment_body, spells_body, emblems_body)

    stats: dict[str, int] = {}
    raw_games = parse_pro_games(raw_dir, stats=stats)
    for key in ("no_winner", "invalid_lineup", "duplicate"):
        stats.setdefault(key, 0)
    stats.setdefault("unknown_hero", 0)

    lookup = {_normalize_name(hero["name"]): int(hero["id"]) for hero in heroes}
    valid_games: list[dict] = []
    unresolved: set[str] = set()
    for game in raw_games:
        names = list(game["team1_heroes"]) + list(game["team2_heroes"])
        ids: list[int] = []
        unknown = False
        for name in names:
            hero_id = lookup.get(_normalize_name(name))
            if hero_id is None:
                unresolved.add(name)
                unknown = True
            else:
                ids.append(hero_id)
        if unknown:
            stats["unknown_hero"] += 1
            continue
        if len(set(ids[:5])) != 5 or len(set(ids[5:])) != 5 or len(set(ids)) != 10:
            stats["invalid_lineup"] += 1
            continue
        valid_games.append(game)

    leagues = {league: 0 for league in config.LEAGUES}
    winner_sources = {"team_flag": 0, "series_inference": 0}
    for game in valid_games:
        league = game["league"]
        if league in leagues:
            leagues[league] += 1
        source = game.get("winner_source")
        if source in winner_sources:
            winner_sources[source] += 1

    skipped_games = (
        stats.get("no_winner", 0)
        + stats.get("invalid_lineup", 0)
        + stats.get("duplicate", 0)
        + stats.get("unknown_hero", 0)
    )
    summary = {
        "builtAt": _utc_now(),
        "heroCount": len(heroes),
        "proGameCount": len(valid_games),
        "proSeriesCount": len({game["series_id"] for game in valid_games}),
        "leagues": leagues,
        "winnerSources": winner_sources,
        "skippedGames": skipped_games,
        "unresolvedHeroes": sorted(unresolved),
    }

    _write_json(processed_dir / "heroes.json", heroes)
    _write_json(
        processed_dir / "meta.json",
        {
            "heroIds": hero_ids,
            "allyMatrix": ally_matrix,
            "counterMatrix": counter_matrix,
        },
    )
    _write_json(processed_dir / "builds.json", builds)
    _write_json(processed_dir / "pro_games.json", valid_games)
    _write_json(processed_dir / "dataset_summary.json", summary)
    return summary
