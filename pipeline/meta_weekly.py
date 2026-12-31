"""Collect a dated snapshot of live MLBB meta data, once a day.

The ranked meta keeps shifting, while ``pipeline.rone_expand`` is a
cache-first backfill that deliberately keeps its original raw responses.  This
module writes fresh, date-stamped snapshots instead:

* raw API responses are cached per UTC date under ``data/raw/meta_weekly/<date>/``
* a compact snapshot is committed to ``data/external/rone_weekly_meta/<date>.json``
* ``data/processed/rone_weekly_meta_summary.json`` records counts + week-over-week movers

The collector reads Moonton's public game-services (GMS) endpoints directly
and does not touch the shipped app bundle or model.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from . import config
from .fetch import wait_budget
from .moonton import MoontonClient

META_RANKS = ("epic", "legend", "mythic", "honor", "glory")
META_WINDOWS = (1, 3, 7, 15, 30)
META_SOURCE_URL = config.MOONTON_BASE_URL
META_LICENSE = "Moonton public game services (api.gms.moontontech.com); fetched directly"

SNAPSHOT_DIR_NAME = "rone_weekly_meta"
# The rates cover 7 days, so a closer snapshot would share days with the latest one.
COMPARE_DAYS = 7
TREND_POINTS = 6


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _utc_date() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


def _first_records(body: Any) -> list:
    if not isinstance(body, dict):
        return []
    data = body.get("data")
    if not isinstance(data, dict):
        return []
    records = data.get("records")
    return records if isinstance(records, list) else []


def _compact_rank_rows(body: Any) -> list[dict]:
    rows = []
    for record in _first_records(body):
        if not isinstance(record, dict):
            continue
        data = record.get("data")
        if not isinstance(data, dict):
            continue
        hero_id = data.get("main_heroid")
        if hero_id is None:
            continue
        name = ((data.get("main_hero") or {}).get("data") or {}).get("name")
        rows.append(
            {
                "heroId": hero_id,
                "name": name,
                "winRate": data.get("main_hero_win_rate"),
                "pickRate": data.get("main_hero_appearance_rate"),
                "banRate": data.get("main_hero_ban_rate"),
            }
        )
    return rows


def collect_meta_snapshot(
    *,
    snapshot_date: str | None = None,
    raw_root: str | Path | None = None,
    external_dir: str | Path | None = None,
    processed_dir: str | Path | None = None,
    client: Any | None = None,
    force: bool = False,
) -> dict:
    """Fetch (cache-first per day) and write one dated meta snapshot."""

    snapshot_date = snapshot_date or _utc_date()
    raw_root = Path(raw_root or (config.DATA_RAW / "meta_weekly"))
    external_dir = Path(external_dir or config.EXTERNAL_DIR)
    processed_dir = Path(processed_dir or config.DATA_PROCESSED)
    day_raw = raw_root / snapshot_date
    client = client or MoontonClient(
        raw_dir=day_raw,
        min_interval=config.MOONTON_MIN_REQUEST_INTERVAL,
        max_retries=2,
        timeout=30.0,
        upstream_backoff=2.0,
        wait_budget=wait_budget(),
    )

    errors: list[dict] = []
    versions_body = None
    try:
        versions_body = client.get_json(
            "/academy/meta/version",
            params={"size": 50, "order": "desc"},
            cache_name="meta_version",
            force=force,
        )
    except Exception as exc:  # noqa: BLE001 - keep partial meta snapshots
        errors.append({"path": "/academy/meta/version", "error": f"{type(exc).__name__}: {exc}"})

    versions = [
        (record.get("data") or {}).get("game_version")
        for record in _first_records(versions_body)
        if isinstance(record, dict)
    ]
    versions = [v for v in versions if v]

    rank_snapshots: dict[str, dict] = {}
    rates_updated = None
    for rank in META_RANKS:
        for days in META_WINDOWS:
            key = f"{rank}_{days}"
            params = {
                "days": days,
                "rank": rank,
                "sort_field": "win_rate",
                "sort_order": "desc",
                "size": 300,
            }
            try:
                body = client.get_json(
                    "/heroes/rank",
                    params=params,
                    cache_name=f"rank_{key}",
                    force=force,
                )
            except Exception as exc:  # noqa: BLE001 - one ladder/window may be down
                errors.append(
                    {
                        "path": "/heroes/rank",
                        "params": params,
                        "error": f"{type(exc).__name__}: {exc}",
                    }
                )
                continue
            if (rank, days) == (config.RANK, config.DAYS):
                rates_updated = body.get("sourceUpdatedAt")
            rows = _compact_rank_rows(body)
            if rows:
                rank_snapshots[key] = {
                    "rank": rank,
                    "days": days,
                    "heroes": rows,
                }

    if not rank_snapshots:
        reason = errors[-1]["error"] if errors else "the source sent no rows"
        raise RuntimeError(f"No rank snapshots could be collected for {snapshot_date}: {reason}")

    snapshot = {
        "snapshotDate": snapshot_date,
        "capturedAt": _utc_now(),
        "ratesUpdatedAt": rates_updated,
        "source": META_SOURCE_URL,
        "license": META_LICENSE,
        "metaVersions": versions,
        "latestVersion": versions[0] if versions else None,
        "rankSnapshots": rank_snapshots,
        "counts": {
            "rankWindows": len(rank_snapshots),
            "heroRows": sum(len(v["heroes"]) for v in rank_snapshots.values()),
            "heroes": len(
                {
                    row["heroId"]
                    for v in rank_snapshots.values()
                    for row in v["heroes"]
                }
            ),
            "metaVersions": len(versions),
            "errors": len(errors),
        },
        "errors": errors,
    }

    snapshot_dir = external_dir / SNAPSHOT_DIR_NAME
    snapshot_dir.mkdir(parents=True, exist_ok=True)
    snapshot_path = snapshot_dir / f"{snapshot_date}.json"
    snapshot_path.write_bytes(
        (json.dumps(snapshot, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n").encode("utf-8")
    )
    _upsert_manifest_entry(
        external_dir,
        f"{SNAPSHOT_DIR_NAME}/{snapshot_path.name}",
        url=f"{META_SOURCE_URL}/gms/source/2713644/2718124 + /gms/source/2669606/2756567..2756570",
    )

    summary = build_meta_summary(snapshot_dir, processed_dir)
    return {"snapshotPath": str(snapshot_path), "snapshot": snapshot, "summary": summary}


def _snapshot_files(snapshot_dir: Path) -> list[tuple[str, dict]]:
    items = []
    for path in sorted(snapshot_dir.glob("*.json")):
        try:
            snapshot = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        date = snapshot.get("snapshotDate") or path.stem
        items.append((str(date), snapshot))
    items.sort(key=lambda item: item[0])
    return items


def _week_earlier(items: list[tuple[str, dict]]) -> tuple[str | None, dict | None]:
    """The snapshot to compare the latest one with: the newest at least a week older, if any."""
    cutoff = (date.fromisoformat(items[-1][0]) - timedelta(days=COMPARE_DAYS)).isoformat()
    return next((item for item in reversed(items) if item[0] <= cutoff), (None, None))


def _trend_items(items: list[tuple[str, dict]]) -> list[tuple[str, dict]]:
    """Up to ``TREND_POINTS`` snapshots, oldest first, spaced so their 7-day windows do not overlap.

    One shared day is accepted when nothing older fits, so an uneven early snapshot still counts.
    """
    picked = [items[-1]]
    while len(picked) < TREND_POINTS:
        newest = date.fromisoformat(picked[-1][0])
        for gap in (COMPARE_DAYS, COMPARE_DAYS - 1):
            cutoff = (newest - timedelta(days=gap)).isoformat()
            earlier = next((item for item in reversed(items) if item[0] <= cutoff), None)
            if earlier is not None:
                break
        if earlier is None:
            break
        picked.append(earlier)
    return picked[::-1]


def _window_index(snapshot: dict) -> dict[tuple, dict]:
    index: dict[tuple, dict] = {}
    for key, window in (snapshot.get("rankSnapshots") or {}).items():
        rank = window.get("rank")
        days = window.get("days")
        for hero in window.get("heroes") or []:
            index[(str(rank), int(days), str(hero.get("heroId")))] = hero
    return index


def _diff_snapshots(previous: dict, current: dict, rank="mythic", days=7) -> dict:
    prev_index = _window_index(previous)
    curr_index = _window_index(current)
    keys = sorted(set(prev_index) & set(curr_index))
    movers = []
    for rank_key, day_key, hero_id in keys:
        if rank_key != rank or day_key != int(days):
            continue
        before = prev_index[(rank_key, day_key, hero_id)]
        after = curr_index[(rank_key, day_key, hero_id)]
        entry = {
            "heroId": after.get("heroId"),
            "name": after.get("name") or before.get("name"),
            "winRateBefore": before.get("winRate"),
            "winRateAfter": after.get("winRate"),
            "pickRateBefore": before.get("pickRate"),
            "pickRateAfter": after.get("pickRate"),
            "banRateBefore": before.get("banRate"),
            "banRateAfter": after.get("banRate"),
        }
        for field in ("winRate", "pickRate", "banRate"):
            b = before.get(field)
            a = after.get(field)
            entry[f"delta_{field}"] = round(a - b, 6) if isinstance(a, (int, float)) and isinstance(b, (int, float)) else None
        movers.append(entry)

    def top(field: str, reverse: bool) -> list[dict]:
        valid = [m for m in movers if isinstance(m.get(field), (int, float))]
        valid.sort(key=lambda m: m[field], reverse=reverse)
        return [
            {
                "heroId": m["heroId"],
                "name": m["name"],
                "deltaWinRate": m["delta_winRate"],
                "deltaPickRate": m["delta_pickRate"],
                "deltaBanRate": m["delta_banRate"],
            }
            for m in valid[:5]
        ]

    return {
        "previousDate": previous.get("snapshotDate"),
        "currentDate": current.get("snapshotDate"),
        "rank": rank,
        "days": int(days),
        "comparedHeroes": len(movers),
        "winRateRisers": top("delta_winRate", True),
        "winRateFallers": top("delta_winRate", False),
        "pickRateRisers": top("delta_pickRate", True),
        "pickRateFallers": top("delta_pickRate", False),
    }


def _top_mythic_7(snapshot: dict) -> list[dict]:
    window = (snapshot.get("rankSnapshots") or {}).get("mythic_7") or {}
    rows = list(window.get("heroes") or [])

    def presence(row: dict) -> float:
        pick = row.get("pickRate") or 0
        ban = row.get("banRate") or 0
        return pick + ban

    rows.sort(key=presence, reverse=True)
    return [
        {
            "heroId": row.get("heroId"),
            "name": row.get("name"),
            "winRate": row.get("winRate"),
            "pickRate": row.get("pickRate"),
            "banRate": row.get("banRate"),
        }
        for row in rows[:10]
    ]


def build_meta_summary(snapshot_dir: str | Path, processed_dir: str | Path) -> dict:
    snapshot_dir = Path(snapshot_dir)
    processed_dir = Path(processed_dir)
    processed_dir.mkdir(parents=True, exist_ok=True)
    items = _snapshot_files(snapshot_dir)
    if not items:
        raise ValueError(f"No weekly meta snapshots found in {snapshot_dir}")

    latest_date, latest = items[-1]
    _, previous = _week_earlier(items)
    changes = _diff_snapshots(previous, latest) if previous else None
    summary = {
        "builtAt": _utc_now(),
        "source": META_SOURCE_URL,
        "license": META_LICENSE,
        "snapshotDates": [date for date, _ in items],
        "latest": {
            "snapshotDate": latest_date,
            "capturedAt": latest.get("capturedAt"),
            "latestVersion": latest.get("latestVersion"),
            "metaVersions": latest.get("metaVersions", []),
            "counts": latest.get("counts", {}),
            "topMythic7": _top_mythic_7(latest),
            "errors": latest.get("errors", []),
        },
        "changesVsPrevious": changes,
    }
    target = processed_dir / "rone_weekly_meta_summary.json"
    target.write_bytes((json.dumps(summary, ensure_ascii=False, indent=2, sort_keys=True) + "\n").encode("utf-8"))
    return summary


def _safe_rate(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    f = float(value)
    return round(f, 6) if math.isfinite(f) else None


def _delta_pp(after: Any, before: Any) -> float | None:
    a = _safe_rate(after)
    b = _safe_rate(before)
    if a is None or b is None:
        return None
    return round((a - b) * 100.0, 2)


def load_rank_meta(snapshot_dir: str | Path, heroes: list[dict]) -> dict | None:
    """Build per-tier rankStats, momentum deltas, weekly win-rate trends and rankMeta from the committed snapshots.

    Mythic 7d rankStats are pinned to each hero's existing ``winRate``/``pickRate``/``banRate``
    so Mythic mode stays bit-for-bit identical to ``rank_mythic``. Momentum deltas always compare
    two windows inside the snapshot series: ``latest_7`` vs ``prev_7`` when a snapshot at least a
    week older exists (strictly ``None`` for heroes/tiers missing in ``prev_7``), or ``latest_7`` vs
    ``latest_30`` when none does.
    """
    snap_path = Path(snapshot_dir)
    if not snap_path.is_dir():
        return None
    items = _snapshot_files(snap_path)
    if not items:
        return None

    latest_date, latest = items[-1]
    prev_date, previous = _week_earlier(items)
    latest_idx = _window_index(latest)
    prev_idx = _window_index(previous) if previous is not None else None

    if previous is not None:
        momentum_basis = {
            "mode": "weekly",
            "currentDate": latest_date,
            "previousDate": prev_date,
            "label": f"7d vs 7d to {prev_date}",
        }
    else:
        momentum_basis = {
            "mode": "window",
            "currentDate": latest_date,
            "previousDate": None,
            "label": "7d vs 30d",
        }

    trend_items = _trend_items(items)
    trend_idx = [_window_index(snapshot) for _, snapshot in trend_items[:-1]]
    trend_by_hero: dict[int, dict[str, list[float | None]]] = {}

    rank_stats_by_hero: dict[int, dict[str, dict[str, float]]] = {}
    momentum_by_hero: dict[int, dict[str, dict[str, float | None]]] = {}

    for hero in heroes:
        hero_id = int(hero["id"])
        hero_key = str(hero_id)
        mythic_fallback = {
            "winRate": round(float(hero.get("winRate", 0.0) or 0.0), 6),
            "pickRate": round(float(hero.get("pickRate", 0.0) or 0.0), 6),
            "banRate": round(float(hero.get("banRate", 0.0) or 0.0), 6),
        }
        tier_stats: dict[str, dict[str, float]] = {}
        tier_momentum: dict[str, dict[str, float | None]] = {}

        for tier in config.RANK_TIERS:
            curr_7 = latest_idx.get((tier, 7, hero_key))
            if tier == config.DEFAULT_RANK_TIER:
                tier_stats[tier] = dict(mythic_fallback)
            elif curr_7 is not None:
                wr = _safe_rate(curr_7.get("winRate"))
                pr = _safe_rate(curr_7.get("pickRate"))
                br = _safe_rate(curr_7.get("banRate"))
                tier_stats[tier] = {
                    "winRate": wr if wr is not None else mythic_fallback["winRate"],
                    "pickRate": pr if pr is not None else mythic_fallback["pickRate"],
                    "banRate": br if br is not None else mythic_fallback["banRate"],
                }
            else:
                tier_stats[tier] = dict(mythic_fallback)

            if prev_idx is not None:
                baseline = prev_idx.get((tier, 7, hero_key))
            else:
                baseline = latest_idx.get((tier, 30, hero_key))

            if curr_7 is not None and baseline is not None:
                tier_momentum[tier] = {
                    "wrDeltaPp": _delta_pp(curr_7.get("winRate"), baseline.get("winRate")),
                    "banDeltaPp": _delta_pp(curr_7.get("banRate"), baseline.get("banRate")),
                    "pickDeltaPp": _delta_pp(curr_7.get("pickRate"), baseline.get("pickRate")),
                }
            else:
                tier_momentum[tier] = {
                    "wrDeltaPp": None,
                    "banDeltaPp": None,
                    "pickDeltaPp": None,
                }

        def win_percent(row: dict | None) -> float | None:
            rate = _safe_rate((row or {}).get("winRate"))
            return None if rate is None else round(rate * 100, 1)

        trend_by_hero[hero_id] = {
            tier: [win_percent(idx.get((tier, 7, hero_key))) for idx in trend_idx] + [win_percent(tier_stats[tier])]
            for tier in config.RANK_TIERS
        }
        rank_stats_by_hero[hero_id] = tier_stats
        momentum_by_hero[hero_id] = tier_momentum

    rank_meta = {
        "tiers": list(config.RANK_TIERS),
        "tierLabels": dict(config.RANK_TIER_LABELS),
        "defaultTier": config.DEFAULT_RANK_TIER,
        "snapshotDate": latest_date,
        "momentumBasis": momentum_basis,
        "trendDates": [day for day, _ in trend_items],
    }
    return {
        "rankMeta": rank_meta,
        "rankStatsByHero": rank_stats_by_hero,
        "momentumByHero": momentum_by_hero,
        "trendByHero": trend_by_hero,
    }


def _upsert_manifest_entry(external_dir: Path, rel_path: str, *, url: str) -> None:
    manifest_path = external_dir / "source_files.json"
    if not manifest_path.is_file():
        return
    path = external_dir / rel_path
    if not path.is_file():
        return
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    data = path.read_bytes()
    entry = {
        "path": rel_path,
        "url": url,
        "bytes": len(data),
        "sha256": hashlib.sha256(data).hexdigest(),
    }
    sources = [s for s in manifest.get("sources", []) if s.get("path") != rel_path]
    sources.append(entry)
    sources.sort(key=lambda s: str(s.get("path")))
    manifest["sources"] = sources
    manifest_path.write_bytes((json.dumps(manifest, indent=2) + "\n").encode("utf-8"))


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--date", default=None, help="UTC snapshot date (YYYY-MM-DD); defaults to today.")
    parser.add_argument("--force", action="store_true", help="Ignore the same-day raw cache and refetch.")
    args = parser.parse_args(argv)
    result = collect_meta_snapshot(snapshot_date=args.date, force=args.force)
    snapshot = result["snapshot"]
    counts = snapshot["counts"]
    print(
        f"Meta snapshot {snapshot['snapshotDate']}: "
        f"{counts['rankWindows']} rank windows, {counts['heroRows']} hero rows, "
        f"{counts['heroes']} heroes, version {snapshot['latestVersion']}, "
        f"errors {counts['errors']} -> {result['snapshotPath']}"
    )
    for error in snapshot["errors"][:10]:
        print(f"  unavailable: {error.get('path')} ({error.get('error', '')[:120]})")


if __name__ == "__main__":
    main()
