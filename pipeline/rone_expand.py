"""Fetch and summarize the public expanded game-data surface (direct Moonton GMS).

This is an auxiliary data-collection command; it does not change the model or app bundle.
Everything is cached under data/raw/ and compact summaries are written to data/processed/.
"""

from __future__ import annotations

import argparse
import json
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from . import config
from .fetch import RoneClient, load_raw, raw_exists, wait_budget, write_raw
from .moonton import HERO_SKILL_COMBOS, HERO_SOURCE, MoontonClient, skill_combos_bulk_query
from .pro_item_archive import is_settled, load_archive


EXTRA_GLOBAL = [
    ("/heroes/wallpapers", {"size": 300}, "wallpapers"),
    ("/addon/ip", None, "addon_ip"),
    ("/academy/meta/version", {"size": 50, "order": "desc"}, "academy_meta_version"),
    ("/academy/heroes/catalog", {"size": 300}, "academy_catalog"),
    ("/academy/roles", {"size": 300}, "academy_roles"),
    ("/academy/equipment/expanded", {"size": 300}, "academy_equipment_expanded"),
    ("/academy/ranks", {"size": 300}, "academy_ranks"),
    ("/academy/recommended", {"size": 300}, "academy_recommended"),
    ("/academy/heroes", {"size": 300}, "academy_heroes"),
    ("/academy/heroes/ratings", None, "academy_hero_ratings"),
]
# Rank snapshots across every public ladder and time window.
for _rank in ("epic", "legend", "mythic", "honor", "glory"):
    for _days in (1, 3, 7, 15, 30):
        EXTRA_GLOBAL.append(
            (
                "/heroes/rank",
                {
                    "days": _days,
                    "rank": _rank,
                    "sort_field": "win_rate",
                    "sort_order": "desc",
                    "size": 300,
                },
                f"rank_{_rank}_{_days}",
            )
        )

EXTRA_HERO = [
    ("/heroes/{id}/stats", None, "stats"),
    ("/heroes/{id}/skill-combos", {"size": 50}, "skill_combos"),
    ("/heroes/{id}/trends", {"rank": "all", "past-days": "7", "size": 50}, "trends"),
    ("/heroes/{id}/relations", {"size": 50}, "relations"),
    ("/heroes/{id}/counters", {"size": 50}, "counters"),
    ("/heroes/{id}/compatibility", {"size": 50}, "compatibility"),
    ("/academy/heroes/{id}/stats", {"size": 50}, "academy_stats"),
    ("/academy/heroes/{id}/trends", {"rank": "all", "days": "7", "size": 50}, "academy_trends"),
    ("/academy/heroes/{id}/recommended", {"size": 50}, "academy_recommended"),
    ("/heroes/{id}/wallpapers", {"size": 12}, "hero_wallpapers"),
]

ESPORTS_BASE = [
    ("/esports/{league}/schedule", None, "schedule"),
    ("/esports/{league}/playoffs", None, "playoffs"),
    ("/esports/{league}/standings", None, "standings"),
    ("/esports/{league}/teams", None, "teams"),
    ("/esports/{league}/statistics/teams", None, "statistics_teams"),
    ("/esports/{league}/statistics/players", None, "statistics_players"),
    ("/esports/{league}/statistics/heroes", None, "statistics_heroes"),
]
ESPORTS_OPTIONAL = {
    "id": [
        ("/esports/id/statistics/hero-pools", None, "statistics_hero_pools"),
        ("/esports/id/statistics/player-pools", None, "statistics_player_pools"),
        ("/esports/id/statistics/mvp", None, "statistics_mvp"),
    ],
    "ph": [],
    "my": [("/esports/my/statistics/savage-maniac", None, "statistics_savage_maniac")],
    "kh": [
        ("/esports/kh/statistics/hero-pools", None, "statistics_hero_pools"),
        ("/esports/kh/statistics/player-pools", None, "statistics_player_pools"),
        ("/esports/kh/statistics/mvp", None, "statistics_mvp"),
    ],
}
ESPORTS_LEAGUES = ("id", "ph", "my", "kh")
ESPORTS_PLAYER_DETAIL_LEAGUES = {"kh"}


def _walk_ids(value: Any, keys: set[str], found: set[str]) -> None:
    if isinstance(value, dict):
        for key, item in value.items():
            if key in keys and item not in (None, ""):
                found.add(str(item))
            else:
                _walk_ids(item, keys, found)
    elif isinstance(value, list):
        for item in value:
            _walk_ids(item, keys, found)


def _played_match_ids(value: Any, found: set[str]) -> None:
    """Match ids from a schedule/playoffs body, skipping matches not yet played: an
    unplayed match has no games, and caching that empty body would hide it for good."""
    if isinstance(value, dict):
        match_id = next((value[k] for k in ("match_id", "matchId", "match_slug") if value.get(k) not in (None, "")), None)
        if match_id is not None and value.get("status") in (None, "", "finished"):
            found.add(str(match_id))
        for item in value.values():
            if isinstance(item, (dict, list)):
                _played_match_ids(item, found)
    elif isinstance(value, list):
        for item in value:
            _played_match_ids(item, found)


def _safe(value: str) -> str:
    return re.sub(r"[^a-zA-Z0-9_-]+", "_", str(value)).strip("_") or "unknown"


class _PipelineClient:
    """Route game data to Moonton GMS directly; keep Rone only for MPL pages."""

    def __init__(self, raw_dir: Path, max_retries: int = 0):
        self.moonton = MoontonClient(
            raw_dir=raw_dir,
            max_retries=max_retries,
            timeout=30.0,
            wait_budget=wait_budget(),
        )
        self.rone = RoneClient(
            raw_dir=raw_dir,
            min_interval=config.MIN_REQUEST_INTERVAL,
            max_retries=max_retries,
            upstream_backoff=0.25,
            timeout=15.0,
            wait_budget=wait_budget(),
        )

    def _is_esports_or_legacy(self, path: str) -> bool:
        return path.startswith("/esports/") or path in ("/addon/ip", "/academy/heroes/ratings")

    def get_json(self, path, params=None, *, cache_name, force=False):
        if self._is_esports_or_legacy(path):
            return self.rone.get_json(path, params=params, cache_name=cache_name, force=force)
        return self.moonton.get_json(path, params=params, cache_name=cache_name, force=force)

    def post_source(self, source, endpoint, payload, *, cache_name, force=False):
        return self.moonton.post_source(source, endpoint, payload, cache_name=cache_name, force=force)

    def collect(self, source, endpoint, payload, **kwargs):
        return self.moonton.collect(source, endpoint, payload, **kwargs)


def _default_client(raw_dir: Path, max_retries: int = 0) -> _PipelineClient:
    return _PipelineClient(raw_dir, max_retries=max_retries)


def _cached_getter(
    raw_dir: Path,
    client,
    force: bool,
    counts: dict,
    errors: list,
    *,
    max_fetches: int | None = None,
    deferred: list | None = None,
    progress=None,
):
    """A cache-first ``get(path, params, cache_name)`` that never raises."""

    def get(path, params, cache_name):
        counts["planned"] += 1
        existed = raw_exists(raw_dir, cache_name)
        if (
            not existed
            and not force
            and max_fetches is not None
            and counts["fetched"] >= max_fetches
        ):
            counts["deferred"] = counts.get("deferred", 0) + 1
            if deferred is not None:
                deferred.append({"path": path, "cacheName": cache_name})
            return None
        try:
            body = client.get_json(path, params=params, cache_name=cache_name, force=force)
        except Exception as exc:  # noqa: BLE001 - one unavailable endpoint must not stop the catalog
            counts["failed"] += 1
            errors.append(
                {
                    "path": path,
                    "params": params,
                    "cacheName": cache_name,
                    "error": f"{type(exc).__name__}: {exc}",
                }
            )
            return None
        counts["requests"] += 1
        if existed and not force:
            counts["cached"] += 1
        else:
            counts["fetched"] += 1
            if progress is not None:
                progress(cache_name, counts)
        return body

    return get


def _hero_ids_from_cache(raw_dir: Path) -> list[int]:
    if not raw_exists(raw_dir, "heroes"):
        return []
    ids: set[int] = set()
    for record in _first_records(load_raw(raw_dir, "heroes")):
        data = record.get("data") if isinstance(record, dict) else None
        if isinstance(data, dict) and str(data.get("hero_id") or "").isdigit():
            ids.add(int(data["hero_id"]))
    return sorted(ids)


ITEM_SOURCE_LEAGUES = ("id", "ph", "my")
ITEM_SOURCE_RETRIES = 2


def _get_pro_matches(get, archive_path) -> None:
    today = datetime.now(timezone.utc).date()
    settled = {key for key, record in load_archive(archive_path).items() if is_settled(record, today)}
    for league in ITEM_SOURCE_LEAGUES:
        match_ids: set[str] = set()
        for suffix in ("schedule", "playoffs"):
            body = get(f"/esports/{league}/{suffix}", None, f"extra_esports_{league}_{suffix}")
            _played_match_ids(body, match_ids)
        for match_id in sorted(match_ids):
            cache_name = f"extra_esports_{league}_match_{_safe(match_id)}"
            if cache_name not in settled:
                get(f"/esports/{league}/matches/{match_id}", None, cache_name)


def fetch_pro_matches(raw_dir=config.DATA_RAW, client=None, force=False, *, archive_path=None) -> dict:
    """Only the pro match part of ``fetch_item_sources``."""
    raw_dir = Path(raw_dir)
    client = client or _default_client(raw_dir, max_retries=ITEM_SOURCE_RETRIES)
    counts = {"planned": 0, "requests": 0, "cached": 0, "fetched": 0, "failed": 0}
    errors: list = []
    _get_pro_matches(_cached_getter(raw_dir, client, force, counts, errors), archive_path)
    return {**counts, "errors": errors}


def fetch_item_sources(raw_dir=config.DATA_RAW, client=None, force=False, *, archive_path=None) -> dict:
    """Phase 3 inputs, cache-first, under the same ``extra_*`` names as ``fetch_expanded``:
    the item catalogue, each hero's player guides and skill combos, and pro items.

    Hero/item data comes directly from Moonton GMS.  Pro match details still
    use the league-site proxy until their scraper is moved in-tree; matches
    already settled in the archive are never requested again, even with ``force``.
    """
    raw_dir = Path(raw_dir)
    client = client or _default_client(raw_dir, max_retries=ITEM_SOURCE_RETRIES)
    counts = {"planned": 0, "requests": 0, "cached": 0, "fetched": 0, "failed": 0}
    errors: list = []
    get = _cached_getter(raw_dir, client, force, counts, errors)

    get("/academy/equipment/expanded", {"size": 300}, "extra_global_academy_equipment_expanded")
    hero_ids = _hero_ids_from_cache(raw_dir)
    for hero_id in hero_ids:
        get(
            f"/academy/heroes/{hero_id}/recommended",
            {"size": 50},
            f"extra_hero_{hero_id:03d}_academy_recommended",
        )

    combo_targets = [(hero_id, f"extra_hero_{hero_id:03d}_skill_combos") for hero_id in hero_ids]
    need_combos = force or any(not raw_exists(raw_dir, cache) for _, cache in combo_targets)
    if combo_targets and need_combos and hasattr(client, "collect"):
        counts["planned"] += len(combo_targets)
        combo_records = None
        try:
            combo_records = client.collect(HERO_SOURCE, HERO_SKILL_COMBOS, skill_combos_bulk_query())
        except Exception as exc:  # noqa: BLE001 - keep other item sources even if one fails
            counts["failed"] += len(combo_targets)
            errors.append(
                {
                    "path": "/heroes/{id}/skill-combos",
                    "cacheName": "extra_hero_skill_combos",
                    "error": f"{type(exc).__name__}: {exc}",
                }
            )
        if combo_records is not None:
            grouped: dict[int, list[dict]] = {}
            for record in combo_records:
                data = record.get("data") if isinstance(record.get("data"), dict) else {}
                try:
                    hero_id = int(data.get("hero_id"))
                except (TypeError, ValueError):
                    continue
                grouped.setdefault(hero_id, []).append(record)
            fetched_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
            for hero_id, cache_name in combo_targets:
                existed = raw_exists(raw_dir, cache_name)
                if existed and not force:
                    counts["requests"] += 1
                    counts["cached"] += 1
                    continue
                selected = grouped.get(hero_id, [])[:50]
                body = {
                    "code": 0,
                    "message": "OK",
                    "data": {"records": selected, "total": len(selected)},
                }
                write_raw(raw_dir, cache_name, path=f"/heroes/{hero_id}/skill-combos", body=body, fetched_at=fetched_at)
                counts["requests"] += 1
                counts["fetched"] += 1
    else:
        for hero_id, cache_name in combo_targets:
            get(f"/heroes/{hero_id}/skill-combos", None, cache_name)

    _get_pro_matches(get, archive_path)
    return {**{key: counts[key] for key in ("fetched", "cached", "requests", "failed")}, "errors": errors}


def fetch_expanded(
    raw_dir=config.DATA_RAW,
    client=None,
    force=False,
    *,
    scope="all",
    league_filter=None,
    max_fetches=None,
    progress=None,
):
    if scope not in ("all", "global", "heroes", "esports"):
        raise ValueError(f"Unknown fetch scope: {scope}")
    if league_filter is not None and league_filter not in ESPORTS_LEAGUES:
        raise ValueError(f"Unknown esports league: {league_filter}")
    raw_dir = Path(raw_dir)
    client = client or _default_client(raw_dir)
    counts = {"planned": 0, "requests": 0, "cached": 0, "fetched": 0, "failed": 0, "deferred": 0}
    errors = []
    deferred = []
    get = _cached_getter(
        raw_dir,
        client,
        force,
        counts,
        errors,
        max_fetches=max_fetches,
        deferred=deferred,
        progress=progress,
    )

    if scope in ("all", "global"):
        for path, params, suffix in EXTRA_GLOBAL:
            get(path, params, f"extra_global_{suffix}")

    if scope in ("all", "heroes"):
        heroes = json.loads((config.DATA_PROCESSED / "heroes.json").read_text(encoding="utf-8"))
        for hero in heroes:
            hero_id = int(hero["id"])
            code = f"{hero_id:03d}"
            for template, params, suffix in EXTRA_HERO:
                get(
                    template.format(id=hero_id),
                    params,
                    f"extra_hero_{code}_{suffix}",
                )

    if scope in ("all", "esports"):
        leagues = (league_filter,) if league_filter else ESPORTS_LEAGUES
        for league in leagues:
            schedule_body = None
            playoffs_body = None
            teams_body = None
            stats_players_body = None
            for template, params, suffix in ESPORTS_BASE:
                body = get(
                    template.format(league=league),
                    params,
                    f"extra_esports_{league}_{suffix}",
                )
                if suffix == "schedule":
                    schedule_body = body
                elif suffix == "playoffs":
                    playoffs_body = body
                elif suffix == "teams":
                    teams_body = body
                elif suffix == "statistics_players":
                    stats_players_body = body
            for template, params, suffix in ESPORTS_OPTIONAL.get(league, []):
                body = get(template, params, f"extra_esports_{league}_{suffix}")
                if league == "kh" and suffix == "statistics_players":
                    stats_players_body = body

            match_ids: set[str] = set()
            _played_match_ids(schedule_body, match_ids)
            _played_match_ids(playoffs_body, match_ids)
            match_bodies = []
            for match_id in sorted(match_ids):
                body = get(
                    f"/esports/{league}/matches/{match_id}",
                    None,
                    f"extra_esports_{league}_match_{_safe(match_id)}",
                )
                if body is not None:
                    match_bodies.append(body)

            team_ids: set[str] = set()
            if isinstance(teams_body, dict):
                for team in teams_body.get("teams") or []:
                    if isinstance(team, dict) and team.get("team_id") not in (None, ""):
                        team_ids.add(str(team["team_id"]))
            team_bodies = []
            for team_id in sorted(team_ids):
                body = get(
                    f"/esports/{league}/teams/{team_id}",
                    None,
                    f"extra_esports_{league}_team_{_safe(team_id)}",
                )
                if body is not None:
                    team_bodies.append(body)

            if league in ESPORTS_PLAYER_DETAIL_LEAGUES:
                player_ids: set[str] = set()
                _walk_ids(stats_players_body, {"player_id", "playerId"}, player_ids)
                for body in team_bodies:
                    _walk_ids(body, {"player_id", "playerId"}, player_ids)
                for body in match_bodies:
                    _walk_ids(body, {"player_id", "playerId"}, player_ids)
                player_ids.discard("None")
                for player_id in sorted(player_ids):
                    get(
                        f"/esports/{league}/players/{player_id}",
                        None,
                        f"extra_esports_{league}_player_{_safe(player_id)}",
                    )

    summary = {
        "counts": counts,
        "errors": errors,
        "deferred": deferred,
        "rawDir": str(raw_dir),
        "scope": scope,
        "league": league_filter,
        "maxFetches": max_fetches,
        "fetchedAt": _now(),
    }
    target = config.DATA_PROCESSED / "rone_extra_fetch_summary.json"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(summary, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    return summary


def _first_records(body):
    if not isinstance(body, dict):
        return []
    data = body.get("data")
    if not isinstance(data, dict):
        return []
    records = data.get("records")
    return records if isinstance(records, list) else []


def _record_data(body):
    record = _first_records(body)
    if not record or not isinstance(record[0], dict):
        return None
    return record[0].get("data")


def summarize_expanded(raw_dir=config.DATA_RAW, output_dir=config.DATA_PROCESSED):
    raw_dir = Path(raw_dir)
    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    heroes = json.loads((config.DATA_PROCESSED / "heroes.json").read_text(encoding="utf-8"))
    hero_summaries = {}
    for hero in heroes:
        hero_id = int(hero["id"])
        code = f"{hero_id:03d}"
        entry = {"heroId": hero_id, "name": hero["name"]}
        for suffix in (
            "stats",
            "academy_stats",
            "trends",
            "academy_trends",
            "relations",
            "skill_combos",
            "counters",
            "compatibility",
            "academy_recommended",
        ):
            cache = f"extra_hero_{code}_{suffix}"
            if not raw_exists(raw_dir, cache):
                continue
            body = load_raw(raw_dir, cache)
            if suffix in ("stats", "academy_stats"):
                entry[suffix] = _record_data(body)
            elif suffix in ("trends", "academy_trends"):
                data = _record_data(body) or {}
                entry[suffix] = data.get("win_rate") if isinstance(data, dict) else None
            elif suffix == "relations":
                data = _record_data(body) or {}
                entry[suffix] = data.get("relation") if isinstance(data, dict) else None
            elif suffix == "skill_combos":
                entry[suffix] = [
                    {
                        "caption": record.get("caption"),
                        "desc": (record.get("data") or {}).get("desc")
                        if isinstance(record.get("data"), dict)
                        else None,
                    }
                    for record in _first_records(body)
                    if isinstance(record, dict)
                ]
            else:
                entry[suffix] = {"recordCount": len(_first_records(body))}
        hero_summaries[str(hero_id)] = entry

    globals_summary = {}
    for path, params, suffix in EXTRA_GLOBAL:
        cache = f"extra_global_{suffix}"
        if raw_exists(raw_dir, cache):
            body = load_raw(raw_dir, cache)
            records = _first_records(body)
            globals_summary[suffix] = {
                "path": path,
                "params": params,
                "recordCount": len(records),
                "total": (body.get("data") or {}).get("total") if isinstance(body.get("data"), dict) else None,
            }
            if suffix == "academy_meta_version":
                globals_summary[suffix]["versions"] = [
                    (record.get("data") or {}).get("game_version")
                    for record in records
                    if isinstance(record, dict)
                ]
            if suffix.startswith("rank_"):
                globals_summary[suffix]["heroes"] = [
                    {
                        "heroId": (record.get("data") or {}).get("main_heroid"),
                        "name": (
                            ((record.get("data") or {}).get("main_hero") or {})
                            .get("data", {})
                            .get("name")
                        ),
                        "winRate": (record.get("data") or {}).get("main_hero_win_rate"),
                        "pickRate": (record.get("data") or {}).get("main_hero_appearance_rate"),
                        "banRate": (record.get("data") or {}).get("main_hero_ban_rate"),
                    }
                    for record in records
                    if isinstance(record, dict)
                ]
        else:
            globals_summary[suffix] = {"path": path, "params": params, "available": False}

    esports_summary = {}
    player_details_total = 0
    team_details_total = 0
    match_details_total = 0
    for league in ESPORTS_LEAGUES:
        matches = len(list(raw_dir.glob(f"extra_esports_{league}_match_*.json")))
        teams = len(list(raw_dir.glob(f"extra_esports_{league}_team_*.json")))
        players = len(list(raw_dir.glob(f"extra_esports_{league}_player_*.json")))
        match_details_total += matches
        team_details_total += teams
        player_details_total += players
        leagues = {}
        for template, params, suffix in ESPORTS_BASE:
            cache = f"extra_esports_{league}_{suffix}"
            leagues[suffix] = raw_exists(raw_dir, cache)
        for template, params, suffix in ESPORTS_OPTIONAL.get(league, []):
            cache = f"extra_esports_{league}_{suffix}"
            leagues[suffix] = raw_exists(raw_dir, cache)
        unresolved_match_ids = 0
        for suffix in ("schedule", "playoffs"):
            cache = f"extra_esports_{league}_{suffix}"
            if raw_exists(raw_dir, cache):
                body = load_raw(raw_dir, cache)
                stack = [body]
                while stack:
                    value = stack.pop()
                    if isinstance(value, dict):
                        if "match_id" in value and value.get("match_id") in (None, ""):
                            unresolved_match_ids += 1
                        stack.extend(v for v in value.values() if isinstance(v, (dict, list)))
                    elif isinstance(value, list):
                        stack.extend(v for v in value if isinstance(v, (dict, list)))
        esports_summary[league] = {
            "cachedEndpoints": leagues,
            "matchDetails": matches,
            "teamDetails": teams,
            "playerDetails": players,
            "playerDetailsSupported": league in ESPORTS_PLAYER_DETAIL_LEAGUES,
            "unresolvedMatchIds": unresolved_match_ids,
        }

    summary = {
        "builtAt": _now(),
        "heroes": hero_summaries,
        "global": globals_summary,
        "esports": esports_summary,
        "counts": {
            "heroes": len(hero_summaries),
            "globalEndpoints": len(globals_summary),
            "esportsLeagues": len(esports_summary),
            "esportsMatchDetails": match_details_total,
            "esportsTeamDetails": team_details_total,
            "esportsPlayerDetails": player_details_total,
        },
    }
    (output_dir / "rone_extras_summary.json").write_text(
        json.dumps(summary, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )
    return summary


def _now():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--scope",
        choices=("all", "global", "heroes", "esports"),
        default="all",
        help="Limit the fetch to one endpoint family (cache-first either way).",
    )
    parser.add_argument(
        "--league",
        choices=ESPORTS_LEAGUES,
        default=None,
        help="With --scope esports, fetch only one league.",
    )
    parser.add_argument(
        "--max-fetches",
        type=int,
        default=None,
        help="Stop after this many new HTTP responses; later missing caches are deferred.",
    )
    args = parser.parse_args(argv)

    def progress(cache_name, counts):
        if counts["fetched"] % 10 == 0:
            print(f"  fetched {counts['fetched']}: {cache_name}", flush=True)

    fetch = fetch_expanded(
        scope=args.scope,
        league_filter=args.league,
        max_fetches=args.max_fetches,
        progress=progress,
    )
    summary = summarize_expanded()
    counts = fetch["counts"]
    print(
        f"Expanded game data ({fetch['scope']}"
        f"{'/' + fetch['league'] if fetch['league'] else ''}): planned {counts['planned']} endpoints, "
        f"fetched {counts['fetched']}, cached {counts['cached']}, "
        f"deferred {counts['deferred']}, failed {counts['failed']}; "
        f"summarized {summary['counts']['heroes']} heroes, "
        f"{summary['counts']['esportsLeagues']} esports leagues."
    )
    if fetch["errors"]:
        for error in fetch["errors"][:20]:
            print(f"  unavailable: {error['path']} ({error['error'][:120]})")


if __name__ == "__main__":
    main()
