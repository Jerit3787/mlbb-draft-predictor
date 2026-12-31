"""One-command refresh: fetch Rone Arena data, build datasets, train, export."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path
from typing import Any

from . import config
from .build_dataset import build_all
from .export_app import build_bundle, export_bundle
from .fantasy import _normalize_lane
from .fetch import RoneClient, raw_exists, wait_budget
from .meta_weekly import META_SOURCE_URL, _upsert_manifest_entry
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


def fetch_all(raw_dir: str | Path = config.DATA_RAW, client: RoneClient | None = None, force: bool = False) -> dict:
    raw_path = Path(raw_dir)
    client = client or RoneClient(raw_dir=raw_path, wait_budget=wait_budget())
    counts = {"requests": 0, "cached": 0, "fetched": 0}

    def get(path: str, params: dict | None, cache_name: str) -> Any:
        existed = raw_exists(raw_path, cache_name)
        body = client.get_json(path, params=params, cache_name=cache_name, force=force)
        counts["requests"] += 1
        if existed and not force:
            counts["cached"] += 1
        else:
            counts["fetched"] += 1
        return body

    heroes_body = get("/heroes", {"size": 300, "order": "asc"}, "heroes")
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
    _ = heroes_body  # kept for clarity: hero IDs and lanes come from positions

    lanes_by_hero = _lanes_from_positions(positions_body)
    for hero_id in sorted(lanes_by_hero):
        code = f"{hero_id:03d}"
        get(
            f"/academy/heroes/{hero_id}/teammates",
            {"rank": config.RANK, "size": 300},
            f"hero_{code}_teammates",
        )
        get(
            f"/academy/heroes/{hero_id}/counters",
            {"rank": config.RANK, "size": 300},
            f"hero_{code}_counters",
        )
        get(f"/heroes/{hero_id}", None, f"hero_{code}_detail")
        lanes = lanes_by_hero[hero_id]
        if not lanes:
            lane_body = get(
                f"/academy/heroes/{hero_id}/lane",
                {"size": 1},
                f"hero_{code}_lane",
            )
            lanes = _lanes_from_lane_body(lane_body)
        for lane in lanes:
            get(
                f"/academy/heroes/{hero_id}/win-rate/timeline",
                {"lane": lane, "rank": config.RANK, "size": 1},
                f"hero_{code}_{lane}_timeline",
            )
            get(
                f"/academy/heroes/{hero_id}/builds",
                {"lane": lane, "rank": config.RANK, "size": 3},
                f"hero_{code}_{lane}_builds",
            )

    return counts


def _fetch_everything(force: bool) -> dict:
    """Core draft data, then the Phase 3 item sources (both cache-first) and the match archive."""
    core = fetch_all(force=force) or {}
    archive = config.PRO_ITEMS_ARCHIVE
    items = fetch_item_sources(force=force, archive_path=archive) or {}
    update_archive(config.DATA_RAW, archive)
    _upsert_manifest_entry(config.EXTERNAL_DIR, archive.name, url=f"{META_SOURCE_URL}/esports/{{id,ph,my}}/matches")
    patches = fetch_patches(force=force)
    _upsert_manifest_entry(config.EXTERNAL_DIR, config.PATCH_NOTES.name, url=API_PAGE)
    totals = {key: int(core.get(key, 0)) + int(items.get(key, 0)) for key in ("fetched", "cached", "requests")}
    return {**totals, "errors": [*items.get("errors", []), *patches["errors"]]}


def _print_fetch_summary(summary: dict) -> None:
    print(
        "Fetched {fetched} / cached {cached} Rone Arena responses "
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
    parser = argparse.ArgumentParser(description="Refresh Rone Arena data, retrain and export the web bundle.")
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
