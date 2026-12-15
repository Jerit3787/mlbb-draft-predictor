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
from .fetch import load_raw_envelope, raw_exists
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

    fetched_times: list[str] = []

    def read_body(cache_name: str) -> Any:
        envelope = load_raw_envelope(raw_dir, cache_name)
        fetched = envelope.get("fetchedAt")
        if isinstance(fetched, str) and fetched:
            fetched_times.append(fetched)
        return envelope.get("body", {})

    heroes_body = read_body("heroes")
    positions_body = read_body("positions")
    rank_body = read_body("rank_mythic")
    equipment_body = read_body("equipment")
    spells_body = read_body("spells")
    emblems_body = read_body("emblems")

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
            lane_body = read_body(lane_cache)
            lane_bodies[hero_id] = lane_body

        lanes = list(base.get("lanes") or [])
        if not lanes and lane_body is not None:
            lanes = _lanes_from_lane_body(lane_body)

        for lane in lanes:
            timeline_cache = f"hero_{code}_{lane}_timeline"
            if raw_exists(raw_dir, timeline_cache):
                lane_timelines[(hero_id, lane)] = read_body(timeline_cache)
            builds_cache = f"hero_{code}_{lane}_builds"
            if raw_exists(raw_dir, builds_cache):
                builds_bodies[(hero_id, lane)] = read_body(builds_cache)

        teammates_cache = f"hero_{code}_teammates"
        if raw_exists(raw_dir, teammates_cache):
            teammates_bodies[hero_id] = read_body(teammates_cache)
        counters_cache = f"hero_{code}_counters"
        if raw_exists(raw_dir, counters_cache):
            counters_bodies[hero_id] = read_body(counters_cache)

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
    raw_games = parse_pro_games(raw_dir, stats=stats, fetched_times=fetched_times)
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
    built_at = _utc_now()
    if fetched_times:
        ordered_fetches = sorted(fetched_times)
        fetched_oldest = ordered_fetches[0]
        fetched_latest = ordered_fetches[-1]
        snapshot_date = fetched_oldest[:10] if len(fetched_oldest) >= 10 else built_at[:10]
    else:
        fetched_oldest = built_at
        fetched_latest = built_at
        snapshot_date = built_at[:10]

    summary = {
        "builtAt": built_at,
        "snapshotDate": snapshot_date,
        "dataFetchedOldest": fetched_oldest,
        "dataFetchedLatest": fetched_latest,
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
