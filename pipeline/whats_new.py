"""Decide whether tonight's refresh has anything to do.

Moonton updates its rates in batches, not every day. One small request tells when it last
did. Without an update there is no need for a new snapshot, and the app data is rebuilt
only for new patch notes or pro matches, on Sundays, or after a week.

The daily workflow reads the answer from ``GITHUB_OUTPUT``.
"""

from __future__ import annotations

import argparse
import json
import os
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any, Callable, Iterable

from . import config
from .export_app import BUNDLE_FILENAME
from .fetch import wait_budget
from .meta_weekly import _snapshot_files
from .moonton import MoontonClient, rates_updated_at
from .patches import fetch_patches
from .pro_item_archive import update_archive
from .rone_expand import fetch_pro_matches

# Builds and guides can change without the rates, so everything is fetched at least this often.
FULL_EVERY_DAYS = 7
SUNDAY = 6


def decide(
    *, rates: str | None, snapshot: dict | None, meta: dict, today: date, force: bool
) -> tuple[bool, list[str]]:
    """(take a snapshot?, every reason to rebuild the app data).

    ``rates`` is when Moonton last updated them. All times are ISO text in UTC, so they
    compare as text. A snapshot from before the stamp was stored has only its capture time.
    """
    snapshot = snapshot or {}
    in_snapshot = snapshot.get("ratesUpdatedAt") or snapshot.get("capturedAt") or ""
    in_app = meta.get("ratesUpdatedAt") or ""
    built = str(meta.get("generatedAt") or "")[:10]

    reasons = []
    if force:
        reasons.append("started by hand")
    if rates is None:
        reasons.append("Moonton did not say when it updated its rates")
    elif rates > in_app:
        reasons.append(f"new rates from {rates}, the app has {in_app or 'no date'}")
    if today.weekday() == SUNDAY:
        reasons.append("the full Sunday refresh")
    elif not built or (today - date.fromisoformat(built)).days >= FULL_EVERY_DAYS:
        reasons.append(f"no full refresh for {FULL_EVERY_DAYS} days")
    return rates is None or rates > in_snapshot, reasons


def _contents(paths: Iterable[Path]) -> dict[Path, bytes | None]:
    return {path: path.read_bytes() if path.is_file() else None for path in map(Path, paths)}


def _fetch_extras() -> list[dict]:
    """Update the patch notes and the pro match archive. Neither comes from Moonton."""
    matches = fetch_pro_matches(force=True, archive_path=config.PRO_ITEMS_ARCHIVE)
    update_archive(config.DATA_RAW, config.PRO_ITEMS_ARCHIVE)
    return [*matches["errors"], *fetch_patches(force=True)["errors"]]


def look(
    *,
    rates: str | None,
    snapshot: dict | None,
    meta: dict,
    today: date,
    force: bool = False,
    fetch_extras: Callable[[], list[dict]] = _fetch_extras,
    watched: Iterable[Path] = (config.PATCH_NOTES, config.PRO_ITEMS_ARCHIVE),
    output: str | Path | None = None,
) -> None:
    take_snapshot, reasons = decide(rates=rates, snapshot=snapshot, meta=meta, today=today, force=force)
    # A rebuild fetches these itself.
    if not reasons:
        before = _contents(watched)
        for error in fetch_extras():
            print(f"Could not check {error.get('path')} ({str(error.get('error', ''))[:120]})")
        reasons = [f"{path.name} changed" for path, content in _contents(before).items() if content != before[path]]

    print(f"Moonton updated its rates at {rates or 'an unknown time'}.")
    print(f"Rebuilding the app data: {'; '.join(reasons)}." if reasons else "Nothing new, so the app data stays.")
    if output:
        with Path(output).open("a", encoding="utf-8") as handle:
            handle.write(f"snapshot={str(take_snapshot).lower()}\nrebuild={str(bool(reasons)).lower()}\n")


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="Check whether the daily refresh has anything to do.")
    parser.add_argument("--force", action="store_true", help="Rebuild the app data even if nothing is new.")
    args = parser.parse_args(argv)
    snapshots = _snapshot_files(config.WEEKLY_META_DIR)
    bundle = config.WEB_DATA / BUNDLE_FILENAME
    look(
        rates=rates_updated_at(MoontonClient(wait_budget=wait_budget())),
        snapshot=snapshots[-1][1] if snapshots else None,
        meta=json.loads(bundle.read_text(encoding="utf-8"))["meta"] if bundle.is_file() else {},
        today=datetime.now(timezone.utc).date(),
        force=args.force,
        output=os.environ.get("GITHUB_OUTPUT"),
    )


if __name__ == "__main__":
    main()
