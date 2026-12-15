"""Audit and build auxiliary external datasets (pro history, static data, API catalog)."""

from __future__ import annotations

import csv
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from . import config
from .historical import compute_historical_hero_stats, compute_historical_team_stats, load_historical_games
from .liquipedia_scrape import load_scraped_games


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _write_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as handle:
        json.dump(payload, handle, ensure_ascii=False, indent=2, sort_keys=True)
        handle.write("\n")


def verify_sources(manifest_path, external_dir):
    manifest = json.loads(Path(manifest_path).read_text(encoding="utf-8"))
    external_dir = Path(external_dir)
    verified = []
    for source in manifest.get("sources", []):
        path = external_dir / source["path"]
        exists = path.is_file()
        actual_bytes = path.stat().st_size if exists else 0
        actual_sha = _sha(path) if exists else ""
        verified.append(
            {
                **source,
                "exists": exists,
                "actualBytes": actual_bytes,
                "actualSha256": actual_sha,
            }
        )
    return verified


USED_ENDPOINTS = {
    "/api/heroes": "Hero list",
    "/api/heroes/rank": "Mythic aggregate rates",
    "/api/heroes/positions": "Roles and lane eligibility",
    "/api/academy/equipment": "Reference-build item names/icons",
    "/api/academy/spells": "Reference-build spell names/icons",
    "/api/academy/emblems": "Reference-build talents/emblems",
    "/api/heroes/{hero_identifier}": "Hero detail, skills, CC traits",
    "/api/academy/heroes/{hero_identifier}/teammates": "Ally synergy matrix",
    "/api/academy/heroes/{hero_identifier}/counters": "Counter matrix",
    "/api/academy/heroes/{hero_identifier}/lane": "Lane eligibility fallback",
    "/api/academy/heroes/{hero_identifier}/win-rate/timeline": "Lane curves and game-length timing",
    "/api/academy/heroes/{hero_identifier}/builds": "Reference builds",
}


def build_rone_catalog(spec_path):
    spec = json.loads(Path(spec_path).read_text(encoding="utf-8"))
    operations = []
    by_tag: dict[str, int] = {}
    public_get = []
    for path, methods in sorted(spec.get("paths", {}).items()):
        for method, operation in sorted(methods.items()):
            if method not in {"get", "post", "put", "delete", "patch"}:
                continue
            tags = list(operation.get("tags") or [])
            for tag in tags:
                by_tag[tag] = by_tag.get(tag, 0) + 1
            secured = bool(operation.get("security"))
            public = not secured
            used_by = USED_ENDPOINTS.get(path)
            entry = {
                "method": method.upper(),
                "path": path,
                "operationId": operation.get("operationId"),
                "summary": operation.get("summary"),
                "tags": tags,
                "public": public,
                "requiresAuth": secured,
                "usedByApp": used_by is not None,
                "usedFor": used_by,
            }
            operations.append(entry)
            if method == "get" and public:
                public_get.append(entry)
    info = spec.get("info", {})
    summary = {
        "title": info.get("title"),
        "version": info.get("version"),
        "openapi": spec.get("openapi"),
        "provider": info.get("contact", {}).get("name") or "Rone Arena API",
        "baseUrl": "https://arena.rone.dev",
        "paths": len(spec.get("paths", {})),
        "operations": len(operations),
        "getOperations": sum(1 for op in operations if op["method"] == "GET"),
        "postOperations": sum(1 for op in operations if op["method"] == "POST"),
        "publicOperations": sum(1 for op in operations if op["public"]),
        "authenticatedOperations": sum(1 for op in operations if op["requiresAuth"]),
        "publicGetOperations": len(public_get),
        "usedOperations": sum(1 for op in operations if op["usedByApp"]),
        "publicGetUnusedOperations": sum(
            1 for op in public_get if not op["usedByApp"]
        ),
        "byTag": dict(sorted(by_tag.items())),
        "specSha256": _sha(Path(spec_path)),
    }
    return {
        "summary": summary,
        "operations": operations,
        "publicGetOperations": public_get,
        "usedEndpoints": USED_ENDPOINTS,
    }


def build_mpl_summary(directory):
    directory = Path(directory)
    manifest = json.loads((directory / "manifest.json").read_text(encoding="utf-8"))
    quality = json.loads((directory / "data-quality.json").read_text(encoding="utf-8"))
    columns_by_table = {
        table["table"]: table.get("columns", []) for table in quality.get("tables", [])
    }
    tables = []
    rows_by_key = {}
    total_rows = 0
    for name in sorted(manifest.get("tables", {})):
        path = directory / name
        if not path.is_file():
            continue
        with path.open(encoding="utf-8", newline="") as handle:
            reader = csv.reader(handle)
            header = next(reader, [])
            count = sum(1 for _ in reader)
        rows = int(manifest["tables"][name].get("rows", count))
        key = name.removeprefix("mpl-").removesuffix(".csv").replace("-", "_")
        rows_by_key[key] = rows
        total_rows += rows
        tables.append(
            {
                "name": name,
                "rows": rows,
                "actualRows": count,
                "columns": columns_by_table.get(name, header),
                "bytes": path.stat().st_size,
                "sha256": _sha(path),
            }
        )
    return {
        "source": manifest.get("source"),
        "repository": "https://github.com/strng-fer/MPLAnalisis",
        "license": "CC BY 4.0",
        "licenseUrl": "https://creativecommons.org/licenses/by/4.0/",
        "generatedAt": manifest.get("generated_at"),
        "season": manifest.get("season"),
        "fetch": manifest.get("fetch", {}),
        "matches": manifest.get("match_details_parsed"),
        "games": manifest.get("games_parsed"),
        "playerGameRows": manifest.get("player_game_rows"),
        "tables": tables,
        "rows": rows_by_key,
        "totalRows": total_rows,
        "manifestSha256": _sha(directory / "manifest.json"),
    }


def build_historical_catalogs(directory):
    directory = Path(directory)
    tournaments_path = directory / "tournament_data.csv"
    hero_info_path = directory / "hero_info.csv"
    tournaments = []
    if tournaments_path.is_file():
        with tournaments_path.open(encoding="utf-8", newline="") as handle:
            tournaments = list(csv.DictReader(handle))
    hero_info = []
    if hero_info_path.is_file():
        with hero_info_path.open(encoding="utf-8", newline="") as handle:
            hero_info = list(csv.DictReader(handle))
    tiers = {}
    for row in tournaments:
        tier = str(row.get("tier") or "unknown").strip() or "unknown"
        tiers[tier] = tiers.get(tier, 0) + 1
    return {
        "tournaments": {
            "rows": len(tournaments),
            "tiers": dict(sorted(tiers.items())),
            "sha256": _sha(tournaments_path) if tournaments_path.is_file() else None,
            "data": tournaments,
        },
        "heroInfo": {
            "rows": len(hero_info),
            "sha256": _sha(hero_info_path) if hero_info_path.is_file() else None,
            "data": hero_info,
        },
    }


def build_mpl_my_summary(directory):
    directory = Path(directory)
    seasons = []
    total_series = 0
    total_games = 0
    total_player_rows = 0
    total_bans = 0
    all_heroes = set()
    all_teams = set()
    dates = []
    for season in ("16", "17", "18"):
        path = directory / "data" / f"season{season}" / "matches.json"
        if not path.is_file():
            continue
        data = json.loads(path.read_text(encoding="utf-8"))
        games = sum(len(match.get("games", [])) for match in data)
        player_rows = 0
        bans = 0
        for match in data:
            if match.get("date"):
                dates.append(str(match["date"]))
            for team_key in ("teamA", "teamB"):
                if match.get(team_key):
                    all_teams.add(str(match[team_key]))
            for game in match.get("games", []):
                players = game.get("players", [])
                player_rows += len(players)
                bans += len(game.get("bans", []))
                for player in players:
                    if player.get("hero"):
                        all_heroes.add(str(player["hero"]))
        seasons.append(
            {
                "season": int(season),
                "series": len(data),
                "games": games,
                "playerRows": player_rows,
                "bans": bans,
                "sha256": _sha(path),
            }
        )
        total_series += len(data)
        total_games += games
        total_player_rows += player_rows
        total_bans += bans
    return {
        "source": "https://github.com/Izzat2712/mpl-my-stats",
        "upstream": "MPL Malaysia official data / Liquipedia profiles",
        "license": "AGPL-3.0 (repository); data is unofficial MPL Malaysia content",
        "retrievedAt": config.HISTORICAL_RETRIEVED_AT,
        "seasons": seasons,
        "series": total_series,
        "games": total_games,
        "playerRows": total_player_rows,
        "bans": total_bans,
        "heroes": len(all_heroes),
        "teams": len(all_teams),
        "dateRange": {
            "oldest": min(dates) if dates else None,
            "latest": max(dates) if dates else None,
        },
    }


def build_mlbb_api_summary(directory):
    directory = Path(directory)
    files = {}
    payloads = {}
    for path in sorted(directory.glob("*.json")):
        payload = json.loads(path.read_text(encoding="utf-8"))
        payloads[path.name] = payload
        files[path.name] = {
            "bytes": path.stat().st_size,
            "sha256": _sha(path),
            "title": payload.get("title"),
            "revdate": payload.get("revdate"),
        }
    heroes = payloads.get("hero-meta-final.json", {}).get("data", [])
    items = payloads.get("item-meta-final.json", {}).get("data", [])
    emblems = payloads.get("emblem-meta-final.json", {}).get("data", [])
    talent_data = payloads.get("talent-meta-final.json", {}).get("data", {})
    talents = (
        sum(len(value) for value in talent_data.values() if isinstance(value, list))
        if isinstance(talent_data, dict)
        else len(talent_data or [])
    )
    return {
        "source": "https://github.com/p3hndrx/MLBB-API",
        "license": "MIT",
        "retrievedAt": config.HISTORICAL_RETRIEVED_AT,
        "heroes": len(heroes),
        "items": len(items),
        "emblems": len(emblems),
        "talents": talents,
        "files": files,
        "totalBytes": sum(item["bytes"] for item in files.values()),
    }


def build_external_data(
    external_dir=config.EXTERNAL_DIR,
    processed_dir=config.DATA_PROCESSED,
    output_dir=config.DATA_PROCESSED,
):
    external_dir = Path(external_dir)
    processed_dir = Path(processed_dir)
    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)

    heroes = json.loads((processed_dir / "heroes.json").read_text(encoding="utf-8"))
    sources = verify_sources(external_dir / "source_files.json", external_dir)
    missing = [item for item in sources if not item["exists"] or item["actualSha256"] != item["sha256"]]
    if missing:
        raise ValueError(
            "External source manifest mismatch: "
            + ", ".join(item["path"] for item in missing)
        )

    historical = load_historical_games(
        external_dir / "liquipedia_historical" / "consolidated_game_data_20240505.csv",
        external_dir / "liquipedia_historical" / "tournament_data.csv",
        heroes,
    )
    historical_stats = compute_historical_hero_stats(historical["games"], heroes)
    historical_teams = compute_historical_team_stats(historical["games"])
    scraped = None
    scraped_stats = None
    scraped_path = external_dir / "liquipedia_s_tier_2025_2026_games.csv"
    if scraped_path.is_file():
        scraped_result = load_scraped_games(scraped_path, heroes)
        scraped = scraped_result["summary"]
        scraped_stats = compute_historical_hero_stats(scraped_result["games"], heroes)
        _write_json(output_dir / "liquipedia_scraped_games.json", scraped_result["games"])
        _write_json(output_dir / "liquipedia_scraped_hero_stats.json", scraped_stats)
        _write_json(output_dir / "liquipedia_scraped_summary.json", scraped)
    mpl = build_mpl_summary(external_dir / "mpl_id_s18")
    mpl_my = build_mpl_my_summary(external_dir / "mpl_my")
    historical_catalogs = build_historical_catalogs(external_dir / "liquipedia_historical")
    static_api = build_mlbb_api_summary(external_dir / "mlbb_api")
    rone = build_rone_catalog(external_dir / "rone_openapi.json")

    _write_json(output_dir / "historical_games.json", historical["games"])
    _write_json(output_dir / "historical_hero_stats.json", historical_stats)
    _write_json(output_dir / "historical_team_stats.json", historical_teams)
    _write_json(output_dir / "historical_tournaments.json", historical_catalogs["tournaments"]["data"])
    _write_json(output_dir / "historical_hero_info.json", historical_catalogs["heroInfo"]["data"])
    _write_json(output_dir / "historical_summary.json", historical["summary"])
    _write_json(output_dir / "mpl_id_s18_summary.json", mpl)
    _write_json(output_dir / "mpl_my_summary.json", mpl_my)
    _write_json(output_dir / "mlbb_api_summary.json", static_api)
    _write_json(output_dir / "rone_endpoint_catalog.json", rone)

    current_summary = {}
    current_path = processed_dir / "dataset_summary.json"
    if current_path.is_file():
        current_summary = json.loads(current_path.read_text(encoding="utf-8"))
    current_pro = current_summary.get("proData", {})
    tournament_catalog_path = external_dir / "liquipedia_tournament_catalog.json"
    tournament_catalog = (
        json.loads(tournament_catalog_path.read_text(encoding="utf-8"))
        if tournament_catalog_path.is_file()
        else None
    )
    rone_extra_path = processed_dir / "rone_extras_summary.json"
    rone_extra = (
        json.loads(rone_extra_path.read_text(encoding="utf-8"))
        if rone_extra_path.is_file()
        else None
    )

    coverage = {
        "externalDatasets": 4 + (1 if scraped else 0),
        "sourceFiles": len(sources),
        "sourceBytes": sum(item["actualBytes"] for item in sources),
        "historicalGames": historical["summary"]["games"],
        "historicalTournaments": historical["summary"]["tournaments"],
        "historicalTeams": len(historical_teams),
        "historicalTournamentCatalog": historical_catalogs["tournaments"]["rows"],
        "liquipediaTournamentCatalog": (
            tournament_catalog.get("total") if tournament_catalog else 0
        ),
        "liquipediaTournamentCatalogByTier": (
            tournament_catalog.get("categories") if tournament_catalog else {}
        ),
        "historicalHeroInfo": historical_catalogs["heroInfo"]["rows"],
        "historicalDateRange": historical["summary"]["dateRange"],
        "scrapedGames": scraped["games"] if scraped else 0,
        "scrapedTournaments": scraped["tournaments"] if scraped else 0,
        "scrapedSeries": scraped["series"] if scraped else 0,
        "scrapedDateRange": scraped["dateRange"] if scraped else None,
        "combinedProGames": (
            (current_summary.get("proGameCount") or 0)
            + historical["summary"]["games"]
            + (scraped["games"] if scraped else 0)
            # Tier-1 scraped games are already inside proGameCount.
            - ((current_pro.get("supplement") or {}).get("games") or 0)
        ),
        "combinedProSources": [
            "current-mpl-s16-s18",
            "historical-liquipedia-2017-2024",
            *(["liquipedia-s-tier-2024-2026"] if scraped else []),
        ],
        "currentProGames": current_summary.get("proGameCount"),
        "currentProSeries": current_summary.get("proSeriesCount"),
        "currentProLeagues": current_pro.get("leagues"),
        "currentProSeasons": current_pro.get("seasons"),
        "currentProDateRange": current_pro.get("dateRange"),
        "heroes": len(heroes),
        "mplIdS18Tables": len(mpl["tables"]),
        "mplIdS18Rows": mpl["totalRows"],
        "mplMySeries": mpl_my["series"],
        "mplMyGames": mpl_my["games"],
        "mplMyPlayerRows": mpl_my["playerRows"],
        "staticHeroes": static_api["heroes"],
        "staticItems": static_api["items"],
        "staticEmblems": static_api["emblems"],
        "staticTalents": static_api["talents"],
        "roneEndpoints": rone["summary"]["operations"],
        "ronePublicGetEndpoints": rone["summary"]["publicGetOperations"],
        "roneUsedEndpoints": rone["summary"]["usedOperations"],
        "roneUnusedPublicGetEndpoints": rone["summary"]["publicGetUnusedOperations"],
        "roneExtraHeroes": (
            rone_extra.get("counts", {}).get("heroes") if rone_extra else 0
        ),
        "roneExtraEsportsLeagues": (
            rone_extra.get("counts", {}).get("esportsLeagues") if rone_extra else 0
        ),
        "roneExtraGlobalEndpoints": (
            rone_extra.get("counts", {}).get("globalEndpoints") if rone_extra else 0
        ),
        "roneRankSnapshots": (
            sum(1 for key in rone_extra.get("global", {}) if key.startswith("rank_"))
            if rone_extra
            else 0
        ),
        "unavailableNow": [
            "Official Moonton live telemetry or in-game match history",
            "Rone authenticated user endpoints (/api/user/*) without an account token",
            "Paid/authenticated Kaggle or Apify downloads",
            "Real-time professional match feed beyond public wiki pages",
        ],
    }
    summary = {
        "builtAt": _utc_now(),
        "sourceManifest": "data/external/source_files.json",
        "sourceFiles": sources,
        "historical": historical["summary"],
        "historicalCatalogs": historical_catalogs,
        "liquipediaTournamentCatalog": tournament_catalog,
        "liquipediaScraped": scraped,
        "mplIdS18": mpl,
        "mplMy": mpl_my,
        "mlbbApi": static_api,
        "roneApi": rone["summary"],
        "roneExtras": rone_extra,
        "coverage": coverage,
    }
    _write_json(output_dir / "external_data_summary.json", summary)
    return summary


def main() -> None:
    summary = build_external_data()
    coverage = summary["coverage"]
    print(
        "External data: "
        f"{coverage['sourceFiles']} source files, "
        f"{coverage['historicalGames']} historical games / "
        f"{coverage['historicalTournaments']} tournaments, "
        f"{coverage['mplIdS18Tables']} MPL ID S18 tables ({coverage['mplIdS18Rows']} rows), "
        f"{coverage['staticHeroes']} static heroes / {coverage['staticItems']} items, "
        f"{coverage['roneEndpoints']} Rone endpoints catalogued "
        f"({coverage['ronePublicGetEndpoints']} public GET, "
        f"{coverage['roneUsedEndpoints']} used by the app)."
    )


if __name__ == "__main__":
    main()
