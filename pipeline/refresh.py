"""One-command refresh: fetch Moonton game data, build datasets, train, export."""

from __future__ import annotations

import argparse
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from . import config
from .build_dataset import build_all
from .export_app import build_bundle, export_bundle
from .fantasy import _normalize_lane
from .fetch import load_raw, raw_exists, wait_budget, write_raw
from .meta_weekly import _upsert_manifest_entry
from .moonton import (
    ACADEMY_BUILDS,
    ACADEMY_MATCHUPS,
    ACADEMY_SOURCE,
    ACADEMY_WIN_RATE_TIMELINE,
    HERO_LIST,
    HERO_SOURCE,
    LANE_IDS,
    MoontonClient,
    builds_bulk_query,
    full_hero_catalog_query,
    matchups_bulk_query,
    timelines_bulk_query,
)
from .patches import API_PAGE, fetch_patches
from .pro_item_archive import update_archive
from .rone_expand import fetch_item_sources
from .train_model import refresh_ranked, train_and_validate


def _lanes_from_positions(positions_body: Any) -> dict[int, list[str]]:
    lanes_by_hero: dict[int, list[str]] = {}
    if not isinstance(positions_body, dict):
        return lanes_by_hero
    data = positions_body.get("data") if isinstance(positions_body.get("data"), dict) else {}
    records = data.get("records") if isinstance(data.get("records"), list) else []
    for record in records:
        if not isinstance(record, dict):
            continue
        rec_data = record.get("data") if isinstance(record.get("data"), dict) else {}
        hero_id = rec_data.get("hero_id")
        if hero_id is None:
            continue
        hero_data = (rec_data.get("hero") or {}).get("data") or {}
        lanes: list[str] = []
        for item in hero_data.get("roadsort") or []:
            if isinstance(item, dict):
                lane = _normalize_lane((item.get("data") or {}).get("road_sort_title"))
                if lane and lane not in lanes:
                    lanes.append(lane)
        lanes_by_hero[int(hero_id)] = [lane for lane in config.LANES if lane in lanes]
    return lanes_by_hero


def _lanes_from_lane_body(lane_body: Any) -> list[str]:
    lanes: list[str] = []
    if not isinstance(lane_body, dict):
        return lanes
    data = lane_body.get("data") if isinstance(lane_body.get("data"), dict) else {}
    for record in data.get("records") or []:
        if not isinstance(record, dict):
            continue
        rec_data = record.get("data") if isinstance(record.get("data"), dict) else {}
        hero_data = (rec_data.get("hero") or {}).get("data") or {}
        for item in hero_data.get("roadsort") or []:
            if isinstance(item, dict):
                lane = _normalize_lane((item.get("data") or {}).get("road_sort_title"))
                if lane and lane not in lanes:
                    lanes.append(lane)
    return [lane for lane in config.LANES if lane in lanes]


def _records(body: Any) -> list[dict]:
    if not isinstance(body, dict):
        return []
    data = body.get("data") if isinstance(body.get("data"), dict) else {}
    records = data.get("records")
    return [record for record in records if isinstance(record, dict)] if isinstance(records, list) else []


def _hero_records_by_id(body: Any) -> dict[int, dict]:
    found: dict[int, dict] = {}
    for record in _records(body):
        data = record.get("data") if isinstance(record.get("data"), dict) else {}
        raw_id = data.get("hero_id")
        try:
            hero_id = int(raw_id)
        except (TypeError, ValueError):
            continue
        found.setdefault(hero_id, record)
    return found


def _has_full_hero_details(body: Any) -> bool:
    for record in _records(body):
        data = record.get("data") if isinstance(record.get("data"), dict) else {}
        hero = data.get("hero") if isinstance(data.get("hero"), dict) else {}
        hero_data = hero.get("data") if isinstance(hero.get("data"), dict) else {}
        if isinstance(hero_data.get("heroskilllist"), list):
            return True
    return False


def _has_position_fields(body: Any) -> bool:
    for record in _records(body):
        data = record.get("data") if isinstance(record.get("data"), dict) else {}
        hero = data.get("hero") if isinstance(data.get("hero"), dict) else {}
        hero_data = hero.get("data") if isinstance(hero.get("data"), dict) else {}
        if "roadsort" in hero_data or "sortid" in hero_data:
            return True
    return False


def _int_or_str(value: Any) -> Any:
    try:
        return int(value)
    except (TypeError, ValueError):
        return str(value)


def _records_body(records: list[dict]) -> dict:
    return {
        "code": 0,
        "message": "OK",
        "data": {"records": records, "total": len(records)},
    }


def fetch_all(raw_dir: str | Path = config.DATA_RAW, client: Any | None = None, force: bool = False) -> dict:
    raw_path = Path(raw_dir)
    client = client or MoontonClient(raw_dir=raw_path, wait_budget=wait_budget())
    counts = {"requests": 0, "cached": 0, "fetched": 0}
    fetched_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    def mark(cache_name: str, existed: bool) -> None:
        counts["requests"] += 1
        if existed and not force:
            counts["cached"] += 1
        else:
            counts["fetched"] += 1

    def get(path: str, params: dict | None, cache_name: str) -> Any:
        existed = raw_exists(raw_path, cache_name)
        if existed and not force:
            body = load_raw(raw_path, cache_name)
        else:
            body = client.get_json(path, params=params, cache_name=cache_name, force=force)
        mark(cache_name, existed)
        return body

    def get_source(source: str, endpoint: str, payload: dict, cache_name: str) -> Any:
        existed = raw_exists(raw_path, cache_name)
        body = client.post_source(source, endpoint, payload, cache_name=cache_name, force=force)
        mark(cache_name, existed)
        return body

    def write_slice(cache_name: str, body: Any, path: str) -> None:
        existed = raw_exists(raw_path, cache_name)
        if existed and not force:
            mark(cache_name, True)
            return
        write_raw(raw_path, cache_name, path=path, body=body, fetched_at=fetched_at)
        mark(cache_name, False)

    # The full hero list carries every hero's detail fields, so one paginated
    # query also supplies each per-hero detail cache and the positions cache.
    if not force and raw_exists(raw_path, "heroes"):
        heroes_body = load_raw(raw_path, "heroes")
        mark("heroes", True)
    else:
        heroes_body = get_source(
            HERO_SOURCE,
            HERO_LIST,
            full_hero_catalog_query(size=300),
            "heroes",
        )
    hero_records = _hero_records_by_id(heroes_body)
    full_catalog = _has_full_hero_details(heroes_body)

    if not force and raw_exists(raw_path, "positions"):
        positions_body = load_raw(raw_path, "positions")
        mark("positions", True)
    elif _has_position_fields(heroes_body):
        positions_body = _records_body(_records(heroes_body))
        write_slice("positions", positions_body, "/heroes/positions")
    else:
        positions_body = get("/heroes/positions", {"size": 300, "order": "asc"}, "positions")

    get(
        "/heroes/rank",
        {
            "days": config.DAYS,
            "rank": config.RANK,
            "sort_field": "win_rate",
            "sort_order": "desc",
            "size": 300,
        },
        "rank_mythic",
    )
    get("/academy/equipment", {"size": 300}, "equipment")
    get("/academy/spells", {"size": 100}, "spells")
    get("/academy/emblems", {"size": 100}, "emblems")

    lanes_by_hero = _lanes_from_positions(positions_body)
    hero_ids = sorted(lanes_by_hero)
    lanes_for_hero: dict[int, list[str]] = {}
    for hero_id in hero_ids:
        code = f"{hero_id:03d}"
        if not full_catalog or hero_id not in hero_records:
            get(f"/heroes/{hero_id}", None, f"hero_{code}_detail")
        else:
            write_slice(
                f"hero_{code}_detail",
                _records_body([hero_records[hero_id]]),
                f"/heroes/{hero_id}",
            )
        lanes = list(lanes_by_hero[hero_id])
        if not lanes:
            lane_body = get(
                f"/academy/heroes/{hero_id}/lane",
                {"size": 1},
                f"hero_{code}_lane",
            )
            lanes = _lanes_from_lane_body(lane_body)
        lanes_for_hero[hero_id] = lanes

    # Matchups: one query for every hero at the target rank, split into the
    # per-hero teammate/counter cache files the dataset builder reads.
    matchup_targets: list[tuple[int, str, str]] = []
    for hero_id in hero_ids:
        code = f"{hero_id:03d}"
        matchup_targets.append((hero_id, "1", f"hero_{code}_teammates"))
        matchup_targets.append((hero_id, "0", f"hero_{code}_counters"))
    need_matchups = force or any(not raw_exists(raw_path, cache) for _, _, cache in matchup_targets)
    if matchup_targets and need_matchups:
        matchup_records = client.collect(
            ACADEMY_SOURCE,
            ACADEMY_MATCHUPS,
            matchups_bulk_query(config.RANK),
        )
        by_hero_camp: dict[tuple[int, str], list[dict]] = {}
        for record in matchup_records:
            data = record.get("data") if isinstance(record.get("data"), dict) else {}
            try:
                hero_id = int(data.get("main_heroid"))
            except (TypeError, ValueError):
                continue
            camp = str(data.get("camp_type"))
            by_hero_camp.setdefault((hero_id, camp), []).append(record)
        for hero_id, camp, cache_name in matchup_targets:
            suffix = "teammates" if camp == "1" else "counters"
            write_slice(
                cache_name,
                _records_body(by_hero_camp.get((hero_id, camp), [])),
                f"/academy/heroes/{hero_id}/{suffix}",
            )
    else:
        for _, _, cache_name in matchup_targets:
            mark(cache_name, True)

    # Timelines and builds: likewise one query per source for the target rank.
    timeline_targets: list[tuple[int, int, str, str]] = []
    build_targets: list[tuple[int, int, str, str]] = []
    for hero_id in hero_ids:
        code = f"{hero_id:03d}"
        for lane in lanes_for_hero[hero_id]:
            lane_id = LANE_IDS[lane]
            timeline_targets.append((hero_id, lane_id, f"hero_{code}_{lane}_timeline", f"/academy/heroes/{hero_id}/win-rate/timeline"))
            build_targets.append((hero_id, lane_id, f"hero_{code}_{lane}_builds", f"/academy/heroes/{hero_id}/builds"))

    need_timelines = force or any(not raw_exists(raw_path, cache) for _, _, cache, _ in timeline_targets)
    if timeline_targets and need_timelines:
        timeline_records = client.collect(
            ACADEMY_SOURCE,
            ACADEMY_WIN_RATE_TIMELINE,
            timelines_bulk_query(config.RANK),
        )
        timeline_by_hero_lane: dict[tuple[int, int], list[dict]] = {}
        for record in timeline_records:
            data = record.get("data") if isinstance(record.get("data"), dict) else {}
            try:
                hero_id = int(data.get("heroid"))
            except (TypeError, ValueError):
                continue
            timeline_by_hero_lane.setdefault((hero_id, _int_or_str(data.get("real_road"))), []).append(record)
        for hero_id, lane_id, cache_name, path in timeline_targets:
            write_slice(
                cache_name,
                _records_body(timeline_by_hero_lane.get((hero_id, lane_id), [])[:1]),
                path,
            )
    else:
        for _, _, cache_name, _ in timeline_targets:
            mark(cache_name, True)

    need_builds = force or any(not raw_exists(raw_path, cache) for _, _, cache, _ in build_targets)
    if build_targets and need_builds:
        build_records = client.collect(
            ACADEMY_SOURCE,
            ACADEMY_BUILDS,
            builds_bulk_query(config.RANK),
        )
        builds_by_hero_lane: dict[tuple[int, int], list[dict]] = {}
        for record in build_records:
            data = record.get("data") if isinstance(record.get("data"), dict) else {}
            try:
                hero_id = int(data.get("heroid"))
            except (TypeError, ValueError):
                continue
            builds_by_hero_lane.setdefault((hero_id, _int_or_str(data.get("real_road"))), []).append(record)
        for hero_id, lane_id, cache_name, path in build_targets:
            write_slice(
                cache_name,
                _records_body(builds_by_hero_lane.get((hero_id, lane_id), [])[:3]),
                path,
            )
    else:
        for _, _, cache_name, _ in build_targets:
            mark(cache_name, True)

    return counts


def _fetch_everything(force: bool) -> dict:
    """Core draft data, then the Phase 3 item sources (both cache-first) and the match archive."""
    core = fetch_all(force=force) or {}
    archive = config.PRO_ITEMS_ARCHIVE
    items = fetch_item_sources(force=force, archive_path=archive) or {}
    update_archive(config.DATA_RAW, archive)
    _upsert_manifest_entry(config.EXTERNAL_DIR, archive.name, url="https://arena.rone.dev/api/esports/{id,ph,my}/matches")
    patches = fetch_patches(force=force)
    _upsert_manifest_entry(config.EXTERNAL_DIR, config.PATCH_NOTES.name, url=API_PAGE)
    totals = {key: int(core.get(key, 0)) + int(items.get(key, 0)) for key in ("fetched", "cached", "requests")}
    return {**totals, "errors": [*items.get("errors", []), *patches["errors"]]}


def _print_fetch_summary(summary: dict) -> None:
    print(
        "Fetched {fetched} / cached {cached} Moonton data responses "
        "({requests} total).".format(
            fetched=summary.get("fetched", 0),
            cached=summary.get("cached", 0),
            requests=summary.get("requests", 0),
        )
    )
    errors = summary.get("errors") or []
    if errors:
        print(f"{len(errors)} extra download{'s' if len(errors) != 1 else ''} failed:")
        for error in errors:
            print(f"  {error.get('path')} ({str(error.get('error', ''))[:120]})")


def run_refresh(
    *,
    skip_fetch: bool = False,
    skip_train: bool = False,
    allow_stale: bool = False,
    force: bool = False,
    fetch_fn: Any = None,
    build_fn: Any = None,
    train_fn: Any = None,
    ranked_fn: Any = None,
    export_fn: Any = None,
) -> int:
    fetch = fetch_fn or (lambda: _fetch_everything(force))
    build = build_fn or (lambda: build_all(config.DATA_RAW, config.DATA_PROCESSED))
    train = train_fn or (lambda: train_and_validate(config.DATA_PROCESSED, config.DATA_PROCESSED))
    refresh_model = ranked_fn or (lambda: refresh_ranked(config.DATA_PROCESSED, config.DATA_PROCESSED))
    export = export_fn or export_bundle

    try:
        if not skip_fetch:
            _print_fetch_summary(fetch() or {})

        dataset = build() or {}
        print(
            "Dataset: {heroes} heroes, {games} pro games from {series} series.".format(
                heroes=dataset.get("heroCount", 0),
                games=dataset.get("proGameCount", 0),
                series=dataset.get("proSeriesCount", 0),
            )
        )

        train_result = (refresh_model() if skip_train else train()) or {}

        bundle = build_bundle(config.DATA_PROCESSED, patch_notes=config.PATCH_NOTES)
        export(bundle)

        metrics = (bundle.get("model") or {}).get("metrics") or train_result or {}
        cv = metrics.get("cv") or {}
        if "logLoss" in cv:
            prefix = "Trained" if not skip_train else "Kept Pro lens"
            print(
                f"{prefix}: {metrics.get('nGames', bundle['model'].get('training', {}).get('nGames', '?'))} games | "
                f"CV log loss {cv['logLoss']:.4f} | Brier {cv['brier']:.4f} | accuracy {cv['accuracy']:.4f}"
            )
        print(
            "Exported: {heroes} heroes | {games} pro games | snapshot {snapshot}".format(
                heroes=bundle["meta"]["heroCount"],
                games=bundle["meta"]["proGameCount"],
                snapshot=bundle["meta"]["snapshotDate"],
            )
        )
        return 0
    except Exception as exc:  # noqa: BLE001 - CLI must report any stage failure clearly
        print(f"Refresh failed: {type(exc).__name__}: {exc}", file=sys.stderr)
        if allow_stale:
            print("Keeping the previous bundle (--allow-stale).", file=sys.stderr)
            return 0
        return 1


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Refresh Moonton game data, retrain and export the web bundle.")
    parser.add_argument("--no-fetch", action="store_true", help="Use cached raw data only.")
    parser.add_argument("--no-train", action="store_true", help="Keep the existing Pro lens and refresh only ranked model data.")
    parser.add_argument("--allow-stale", action="store_true", help="Keep the previous bundle on failure.")
    parser.add_argument("--force", action="store_true", help="Ignore the raw response cache when fetching.")
    args = parser.parse_args(argv)
    return run_refresh(
        skip_fetch=args.no_fetch,
        skip_train=args.no_train,
        allow_stale=args.allow_stale,
        force=args.force,
    )


if __name__ == "__main__":
    sys.exit(main())
