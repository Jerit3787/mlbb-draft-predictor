"""Build and atomically export the browser data bundle."""

from __future__ import annotations

import json
import os
import shutil
import time
from pathlib import Path
from typing import Any

from . import config
from .patches import patches_for_app, read_notes

BUNDLE_FILENAME = "draft-data.json"


def _read_json(path: Path) -> Any:
    with path.open("r", encoding="utf-8") as handle:
        return json.load(handle)


def _read_optional(path: Path) -> Any:
    return _read_json(path) if path.is_file() else {}


def build_bundle(
    processed_dir: str | Path = config.DATA_PROCESSED, patch_notes: str | Path | None = None
) -> dict:
    processed = Path(processed_dir)
    summary = _read_json(processed / "dataset_summary.json")
    heroes = _read_json(processed / "heroes.json")
    builds = _read_json(processed / "builds.json")
    model = _read_json(processed / "model.json")
    metrics = _read_json(processed / "model_metrics.json")

    built_at = str(summary.get("builtAt") or "")
    snapshot_date = str(
        summary.get("snapshotDate") or (built_at[:10] if len(built_at) >= 10 else built_at)
    )
    fetched_oldest = str(summary.get("dataFetchedOldest") or built_at)
    fetched_latest = str(summary.get("dataFetchedLatest") or built_at)
    pro_data = dict(summary.get("proData", {}))
    if isinstance(pro_data.get("supplement"), dict) and "files" in pro_data["supplement"]:
        pro_data["supplement"] = {
            k: v for k, v in pro_data["supplement"].items() if k != "files"
        }
    meta = {
        "generatedAt": built_at,
        "snapshotDate": snapshot_date,
        "dataFetchedAt": {"oldest": fetched_oldest, "latest": fetched_latest},
        "source": config.SOURCE_NAME,
        "attribution": config.ATTRIBUTION,
        "rank": config.RANK,
        "heroCount": int(summary.get("heroCount", len(heroes))),
        "proGameCount": int(summary.get("proGameCount", 0)),
        "proSeriesCount": int(summary.get("proSeriesCount", 0)),
        "proData": pro_data,
        "itemData": summary.get("itemData", {}),
    }
    if summary.get("ratesUpdatedAt"):
        meta["ratesUpdatedAt"] = summary["ratesUpdatedAt"]
    if summary.get("rankMeta"):
        meta["rankMeta"] = summary["rankMeta"]
    if summary.get("proIntel"):
        meta["proIntel"] = summary["proIntel"]
    if patch_notes:
        patches, unknown = patches_for_app(read_notes(patch_notes), heroes, snapshot_date)
        if patches:
            meta["patches"] = patches
        if unknown:
            print(f"Patch notes name heroes the app does not know: {', '.join(unknown)}")
    bundle_model = dict(model)
    bundle_model["metrics"] = metrics
    bundle = {
        "meta": meta,
        "lanes": list(config.LANES),
        "laneLabels": dict(config.LANE_LABELS),
        "roles": list(config.ROLES),
        "heroes": heroes,
        "model": bundle_model,
        "builds": builds,
        "items": _read_optional(processed / "items.json"),
        "counterEvidence": _read_optional(processed / "counter_evidence.json"),
    }
    build_catalog = _read_optional(processed / "build_catalog.json")
    if build_catalog:
        bundle["buildCatalog"] = build_catalog
    return bundle


def _remove_path(path: Path) -> None:
    if path.is_dir():
        shutil.rmtree(path)
    elif path.exists():
        path.unlink()


def export_bundle(bundle: dict, target_dir: str | Path = config.WEB_DATA) -> Path:
    """Write the bundle into a fresh directory and swap it into place atomically-ish.

    Serialisation happens before any filesystem change, and a failed swap restores the
    previous directory. On Windows this uses directory renames, with a backup directory.
    """
    target = Path(target_dir)
    target.parent.mkdir(parents=True, exist_ok=True)

    # Raises TypeError/ValueError for non-serialisable or non-finite content, before touching disk.
    payload = json.dumps(bundle, ensure_ascii=False, separators=(",", ":"), allow_nan=False)

    token = f"{os.getpid()}-{time.time_ns()}"
    staging = target.with_name(f"{target.name}.tmp-{token}")
    backup = target.with_name(f"{target.name}.bak")
    moved_old = False
    try:
        staging.mkdir(parents=False, exist_ok=False)
        (staging / BUNDLE_FILENAME).write_text(payload, encoding="utf-8")

        if backup.exists():
            _remove_path(backup)
        if target.exists():
            os.replace(target, backup)
            moved_old = True
        os.replace(staging, target)
        if moved_old and backup.exists():
            _remove_path(backup)
        return target
    except Exception:
        if staging.exists():
            shutil.rmtree(staging, ignore_errors=True)
        if moved_old and backup.exists() and not target.exists():
            try:
                os.replace(backup, target)
            except OSError:
                pass
        raise
