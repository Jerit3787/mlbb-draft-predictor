"""Assemble processed datasets from cached Moonton responses and Liquipedia CSV."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from . import config
from .fantasy import (
    _lanes_from_lane_body,
    parse_builds_with_alts,
    parse_heroes,
    parse_pair_matrices,
)
from .fetch import load_raw_envelope, raw_exists
from .hero_insights import (
    parse_hero_profile,
    parse_hero_traits,
    parse_lane_curves,
    parse_skill_combos,
)
from .item_insights import (
    base_item_map,
    load_pro_item_rows,
    parse_counter_evidence,
    parse_hero_item_affinity,
    parse_items,
)
from .liquipedia import compute_pro_hero_stats, load_liquipedia_games
from .liquipedia_scrape import (
    load_scraped_games,
    select_pro_sa_supplement,
    select_pro_supplement,
)
from .meta_weekly import load_rank_meta
from .pro_intel import compute_pro_matchups, load_pro_lane_splits
from .names import normalize_name

_normalize_name = normalize_name


def _write_json(path: Path, payload: Any) -> None:
    with path.open("w", encoding="utf-8") as handle:
        json.dump(payload, handle, ensure_ascii=False, indent=2, sort_keys=True)
        handle.write("\n")


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _item_body(raw_dir: Path, cache_name: str) -> Any:
    """Item-source payloads are read without touching the snapshot timestamps."""
    if not raw_exists(raw_dir, cache_name):
        return {}
    return load_raw_envelope(raw_dir, cache_name).get("body", {})


def _build_item_data(raw_dir: Path, heroes: list[dict], archive_path: Path | None = None) -> dict:
    """Item catalogue, per-hero item affinity (set on ``heroes``) and pro evidence.

    Needs each hero's ``traits`` already set: the evidence reads ``damageType``.
    """
    expanded = _item_body(raw_dir, "extra_global_academy_equipment_expanded")
    items = parse_items(expanded)
    base_map = base_item_map(expanded)
    pro = load_pro_item_rows(raw_dir, heroes, items, base_map, archive_path)
    rows_by_hero: dict[int, list[dict]] = {}
    for row in pro["rows"]:
        rows_by_hero.setdefault(row["heroId"], []).append(row)
    guide_builds = 0
    for hero in heroes:
        hero_id = int(hero["id"])
        hero_rows = rows_by_hero.get(hero_id, [])
        guides = _item_body(raw_dir, f"extra_hero_{hero_id:03d}_academy_recommended")
        affinity = parse_hero_item_affinity(guides, hero_rows, items, base_map)
        hero["itemAffinity"] = affinity
        guide_builds += affinity["builds"] - len(hero_rows)
    summary = {
        "items": len(items),
        "guideBuilds": guide_builds,
        "proGames": pro["summary"]["games"],
        "proGamesWithWinner": pro["summary"]["gamesWithWinner"],
        "unmatchedHeroRows": pro["summary"]["unmatchedHeroRows"],
    }
    return {
        "items": items,
        "evidence": parse_counter_evidence(pro["rows"], heroes, items),
        "summary": summary,
    }


def build_all(
    raw_dir: str | Path,
    processed_dir: str | Path,
    external_csv: str | Path | None = None,
    supplement_csv: str | Path | None = None,
    weekly_meta_dir: str | Path | None = None,
    sa_supplement_csvs: list[tuple[str, str | Path]] | None = None,
    mpl_id_drafts_csv: str | Path | None = None,
) -> dict:
    """Build processed datasets.

    ``sa_supplement_csvs`` is a list of ``(tier, csv_path)`` pairs whose 2024+
    S-tier and A-tier games supplement the Pro lens training set. It defaults to
    existing ``config.PRO_SA_SUPPLEMENT_CSVS`` only when both ``external_csv``
    and ``supplement_csv`` are defaulted, so isolated custom-CSV tests stay
    self-contained and legacy ``supplement_csv`` callers keep working.
    """
    raw_dir = Path(raw_dir)
    processed_dir = Path(processed_dir)
    processed_dir.mkdir(parents=True, exist_ok=True)
    csv_path = Path(external_csv) if external_csv is not None else config.LIQUIPEDIA_CSV
    if sa_supplement_csvs is None and supplement_csv is None and external_csv is None:
        existing_sa = [
            (tier, path)
            for tier, path in config.PRO_SA_SUPPLEMENT_CSVS
            if Path(path).is_file()
        ]
        if existing_sa:
            sa_supplement_csvs = existing_sa
        elif config.PRO_SUPPLEMENT_CSV.is_file():
            supplement_csv = config.PRO_SUPPLEMENT_CSV
    if weekly_meta_dir is None and external_csv is None and config.WEEKLY_META_DIR.is_dir():
        weekly_meta_dir = config.WEEKLY_META_DIR
    if (
        mpl_id_drafts_csv is None
        and external_csv is None
        and config.MPL_ID_S18_DRAFTS_CSV.is_file()
    ):
        mpl_id_drafts_csv = config.MPL_ID_S18_DRAFTS_CSV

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
    detail_bodies: dict[int, Any] = {}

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
        detail_cache = f"hero_{code}_detail"
        if raw_exists(raw_dir, detail_cache):
            detail_bodies[hero_id] = read_body(detail_cache)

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

    pro_result = load_liquipedia_games(csv_path, heroes)
    csv_games = [
        {**game, "tier": "S", "isTier1": True} for game in pro_result["games"]
    ]
    liq_summary = pro_result["summary"]
    # Hero pro presence stays on the current-season CSV; older/A-tier seasons only train the lens.
    pro_stats = compute_pro_hero_stats(csv_games, heroes)

    supplement_summary = None
    supplement_games: list[dict] = []
    if sa_supplement_csvs is not None:
        batches = []
        csv_files_meta = []
        skipped_rows = 0
        skipped_reasons: dict[str, int] = {}
        unresolved_picks: set[str] = set()
        for tier_label, path in sa_supplement_csvs:
            csv_file = Path(path)
            if not csv_file.is_file():
                continue
            scraped = load_scraped_games(csv_file, heroes)
            batches.append((tier_label, csv_file.name, scraped["games"]))
            csv_files_meta.append(
                {
                    "tier": tier_label,
                    "file": csv_file.name,
                    "games": scraped["summary"]["games"],
                    "csvSha256": scraped["summary"]["csvSha256"],
                }
            )
            skipped_rows += int(scraped["summary"]["skippedRows"])
            for reason, count in scraped["summary"]["skippedReasons"].items():
                skipped_reasons[reason] = skipped_reasons.get(reason, 0) + int(count)
            unresolved_picks.update(scraped["summary"]["unresolvedPicks"])
        selected = select_pro_sa_supplement(batches, csv_games, min_date=config.PRO_MIN_DATE)
        supplement_games = selected["games"]
        supplement_summary = {
            **selected["summary"],
            "files": csv_files_meta,
            "skippedRows": skipped_rows,
            "skippedReasons": dict(sorted(skipped_reasons.items())),
            "unresolvedPicks": sorted(unresolved_picks),
        }
    elif supplement_csv is not None:
        scraped = load_scraped_games(supplement_csv, heroes)
        selected = select_pro_supplement(scraped["games"], csv_games)
        supplement_games = [
            {**game, "tier": "S", "isTier1": True} for game in selected["games"]
        ]
        supplement_summary = {
            **selected["summary"],
            "csvSha256": scraped["summary"]["csvSha256"],
            "skippedRows": scraped["summary"]["skippedRows"],
            "skippedReasons": scraped["summary"]["skippedReasons"],
            "unresolvedPicks": scraped["summary"]["unresolvedPicks"],
        }
    pro_games = csv_games + supplement_games

    heroes_path = processed_dir / "heroes.json"
    known_traits = {}
    if heroes_path.is_file():
        known = json.loads(heroes_path.read_text(encoding="utf-8"))
        known_traits = {int(hero["id"]): hero.get("traits") for hero in known}

    for hero in heroes:
        hero_id = int(hero["id"])
        detail_body = detail_bodies.get(hero_id, {})
        hero["traits"] = parse_hero_traits(detail_body, hero.get("roles"), known_traits.get(hero_id))
        profile = parse_hero_profile(detail_body)
        if profile is not None:
            hero["profile"] = profile
        combos_body = _item_body(raw_dir, f"extra_hero_{hero_id:03d}_skill_combos")
        combos = parse_skill_combos(combos_body, detail_body)
        if combos:
            hero["combos"] = combos
        curves: dict[str, list[dict]] = {}
        for lane in hero.get("lanes") or []:
            timeline_body = lane_timelines.get((hero_id, lane))
            if timeline_body is None:
                continue
            parsed_curve = parse_lane_curves(timeline_body)
            if parsed_curve:
                curves[lane] = parsed_curve
        hero["laneCurves"] = curves
        hero["pro"] = pro_stats[str(hero_id)]

    # Custom-CSV callers (tests) stay isolated from the committed archive.
    archive_path = config.PRO_ITEMS_ARCHIVE if external_csv is None else None
    item_data = _build_item_data(raw_dir, heroes, archive_path)
    builds, build_catalog = parse_builds_with_alts(
        heroes,
        builds_bodies,
        equipment_body,
        spells_body,
        emblems_body,
        known_item_ids=set(item_data["items"].keys()),
    )

    rank_meta_bundle = load_rank_meta(weekly_meta_dir, heroes) if weekly_meta_dir is not None else None
    rank_meta = None
    if rank_meta_bundle is not None:
        rank_meta = rank_meta_bundle["rankMeta"]
        stats_by_hero = rank_meta_bundle["rankStatsByHero"]
        momentum_by_hero = rank_meta_bundle["momentumByHero"]
        trend_by_hero = rank_meta_bundle["trendByHero"]
        for hero in heroes:
            hero_id = int(hero["id"])
            if hero_id in stats_by_hero:
                hero["rankStats"] = stats_by_hero[hero_id]
            if hero_id in momentum_by_hero:
                hero["momentum"] = momentum_by_hero[hero_id]
            if hero_id in trend_by_hero:
                hero["trend"] = trend_by_hero[hero_id]

    pro_matchups_bundle = compute_pro_matchups(pro_games, heroes, min_date=config.PRO_INTEL_MIN_DATE)
    pro_lanes_bundle = (
        load_pro_lane_splits(mpl_id_drafts_csv, heroes) if mpl_id_drafts_csv is not None else None
    )
    pro_intel_summary: dict[str, Any] = {}
    if pro_matchups_bundle["byHeroId"]:
        for hero in heroes:
            hero_id = int(hero["id"])
            if hero_id in pro_matchups_bundle["byHeroId"]:
                hero["proMatchups"] = pro_matchups_bundle["byHeroId"][hero_id]
        pro_intel_summary["matchups"] = pro_matchups_bundle["summary"]
    if pro_lanes_bundle is not None and pro_lanes_bundle["byHeroId"]:
        for hero in heroes:
            hero_id = int(hero["id"])
            if hero_id in pro_lanes_bundle["byHeroId"]:
                hero["proLanes"] = pro_lanes_bundle["byHeroId"][hero_id]
        pro_intel_summary["laneSplits"] = pro_lanes_bundle["summary"]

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

    leagues = dict(liq_summary["leagues"])
    seasons = dict(liq_summary["seasons"])
    for game in supplement_games:
        leagues[game["league"]] = leagues.get(game["league"], 0) + 1
        if game.get("isTier1") and isinstance(game["season"], int):
            key = str(game["season"])
            seasons[key] = seasons.get(key, 0) + 1
    pro_dates = sorted(g["date"] for g in pro_games if g["date"])
    pro_series = len({g["series_id"] for g in pro_games})
    s_tier_games = sum(1 for g in pro_games if g.get("tier", "S") == "S")
    a_tier_games = sum(1 for g in pro_games if g.get("tier") == "A")
    tier1_games = sum(1 for g in pro_games if g.get("isTier1"))
    pro_data = {
        "source": "Liquipedia Mobile Legends",
        "mirrorUrl": config.LIQUIPEDIA_CSV_URL,
        "license": config.PRO_DATA_LICENSE,
        "attribution": config.PRO_DATA_ATTRIBUTION,
        "seasons": seasons,
        "leagues": leagues,
        "games": len(pro_games),
        "series": pro_series,
        "sTierGames": s_tier_games,
        "aTierGames": a_tier_games,
        "tier1Games": tier1_games,
        "skippedRows": liq_summary["skippedRows"],
        "skippedReasons": liq_summary["skippedReasons"],
        "unresolvedBanNames": liq_summary["unresolvedBanNames"],
        "unresolvedPicks": liq_summary["unresolvedPicks"],
        "dateRange": {
            "oldest": pro_dates[0] if pro_dates else None,
            "latest": pro_dates[-1] if pro_dates else None,
        },
        "blueWinRate": (
            sum(int(g["blue_win"]) for g in pro_games) / len(pro_games) if pro_games else None
        ),
        "csvSha256": liq_summary["csvSha256"],
        "csvRetrievedAt": liq_summary["csvRetrievedAt"],
        "csvGames": liq_summary["games"],
        "supplement": supplement_summary,
    }
    summary = {
        "builtAt": built_at,
        "snapshotDate": snapshot_date,
        "dataFetchedOldest": fetched_oldest,
        "dataFetchedLatest": fetched_latest,
        "heroCount": len(heroes),
        "proGameCount": len(pro_games),
        "proSeriesCount": pro_series,
        "proData": pro_data,
        "skippedGames": liq_summary["skippedRows"],
        "unresolvedHeroes": liq_summary["unresolvedPicks"],
        "itemData": item_data["summary"],
    }
    if rank_body.get("sourceUpdatedAt"):
        summary["ratesUpdatedAt"] = rank_body["sourceUpdatedAt"]
    if rank_meta is not None:
        summary["rankMeta"] = rank_meta
    if pro_intel_summary:
        summary["proIntel"] = pro_intel_summary

    _write_json(heroes_path, heroes)
    _write_json(
        processed_dir / "meta.json",
        {
            "heroIds": hero_ids,
            "allyMatrix": ally_matrix,
            "counterMatrix": counter_matrix,
        },
    )
    _write_json(processed_dir / "builds.json", builds)
    _write_json(processed_dir / "build_catalog.json", build_catalog)
    _write_json(processed_dir / "pro_games.json", pro_games)
    _write_json(processed_dir / "pro_hero_stats.json", pro_stats)
    _write_json(processed_dir / "items.json", item_data["items"])
    _write_json(processed_dir / "counter_evidence.json", item_data["evidence"])
    _write_json(processed_dir / "dataset_summary.json", summary)
    return summary
