"""Publish gate for the daily refresh: refuse a bundle that lost data.

Compares a freshly built bundle with the one it would replace. Large win-rate moves are
fine, because they are what a refresh is for. Missing heroes, lost details, shrinking
evidence or a changed Pro lens are not.
"""

from __future__ import annotations

import argparse
import json
import sys
from collections import Counter
from datetime import date
from pathlib import Path
from typing import Any

from . import config
from .export_app import BUNDLE_FILENAME
from .meta_weekly import _snapshot_files

MAX_SNAPSHOT_LAG_DAYS = 1
# A field that this many heroes had must not vanish from more than a fifth of them.
MIN_FIELD_HEROES = 20
MIN_FIELD_SHARE = 0.8


def _filled_fields(value: Any, path: str = "") -> set[str]:
    """Dotted paths of every field holding something other than zero, empty or null."""
    if isinstance(value, dict):
        children = [(f"{path}.{key}" if path else key, item) for key, item in value.items()]
    elif isinstance(value, list):
        children = [(path, item) for item in value]
    else:
        return {path} if value else set()
    return set().union(*(_filled_fields(item, child) for child, item in children))


def _field_coverage(bundle: dict) -> Counter:
    return Counter(field for hero in bundle["heroes"] for field in _filled_fields(hero))


def _pro_weights(bundle: dict) -> dict[int, float]:
    model = bundle["model"]
    return dict(zip(model["heroIds"], model["lenses"]["pro"]["heroWeights"]))


def _details(bundle: dict, hero: dict) -> dict[str, bool]:
    return {
        "builds": bool(bundle["builds"].get(str(hero["id"]))),
        "combos": bool(hero.get("combos")),
        "item data": bool((hero.get("itemAffinity") or {}).get("builds")),
    }


def _pair_counts(bundle: dict, key: str) -> dict[int, int]:
    """How many other heroes each hero has a number for."""
    model = bundle["model"]
    return {hero_id: sum(1 for value in row if value) for hero_id, row in zip(model["heroIds"], model.get(key) or [])}


def check_bundle(new: dict, old: dict, snapshot: dict) -> list[str]:
    """Every reason not to publish ``new`` over ``old``; empty when it is safe."""
    problems: list[str] = []
    new_heroes = {hero["id"]: hero for hero in new["heroes"]}
    old_heroes = {hero["id"]: hero for hero in old["heroes"]}
    expected = {
        int(row["heroId"]): row.get("name")
        for window in snapshot["rankSnapshots"].values()
        for row in window["heroes"]
    }
    expected.update({hero_id: hero["name"] for hero_id, hero in old_heroes.items()})
    in_model = set(new["model"]["heroIds"])
    for hero_id, name in sorted(expected.items()):
        if hero_id not in new_heroes or hero_id not in in_model:
            problems.append(f"{name} (#{hero_id}) is missing")

    for hero_id, hero in new_heroes.items():
        if not hero.get("lanes"):
            problems.append(f"{hero['name']} has no lane")
        if not hero.get("winRate"):
            problems.append(f"{hero['name']} has no win rate")
        if hero_id in old_heroes:
            now = _details(new, hero)
            before = _details(old, old_heroes[hero_id])
            problems.extend(f"{hero['name']} lost its {key}" for key in now if before[key] and not now[key])

    coverage = _field_coverage(new)
    for field, count in sorted(_field_coverage(old).items()):
        if count >= MIN_FIELD_HEROES and coverage[field] < MIN_FIELD_SHARE * count:
            problems.append(f"{field} is filled for {coverage[field]} heroes, down from {count}")

    for key, label in (("allyMatrix", "Teammate"), ("counterMatrix", "Counter")):
        pairs = _pair_counts(new, key)
        thinner = [
            hero_id
            for hero_id, count in _pair_counts(old, key).items()
            if hero_id in in_model and pairs.get(hero_id, 0) < MIN_FIELD_SHARE * count
        ]
        if thinner:
            problems.append(f"{label} data shrank for {len(thinner)} heroes")

    games_before = old["meta"]["itemData"]["proGames"]
    games_now = new["meta"]["itemData"]["proGames"]
    if games_now < games_before:
        problems.append(f"Pro item evidence fell from {games_before} to {games_now} games")

    before, now = _pro_weights(old), _pro_weights(new)
    changed = [hero_id for hero_id in before if hero_id in now and now[hero_id] != before[hero_id]]
    temperatures = {b["model"]["lenses"]["pro"]["temperature"] for b in (old, new)}
    if changed or len(temperatures) > 1:
        problems.append(f"The Pro lens changed without a training run ({len(changed)} hero weights)")

    built_from = date.fromisoformat(new["meta"]["snapshotDate"])
    collected = date.fromisoformat(snapshot["snapshotDate"])
    if (collected - built_from).days > MAX_SNAPSHOT_LAG_DAYS:
        problems.append(f"The bundle uses data from {built_from}, but the latest snapshot is {collected}")
    return problems


def _read(path: str | Path) -> dict:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Check a refreshed bundle before publishing it.")
    parser.add_argument("--baseline", required=True, help="The bundle that would be replaced.")
    parser.add_argument("--bundle", default=str(config.WEB_DATA / BUNDLE_FILENAME))
    parser.add_argument("--weekly", default=str(config.WEEKLY_META_DIR), help="Snapshot directory.")
    args = parser.parse_args(argv)
    _, snapshot = _snapshot_files(Path(args.weekly))[-1]
    problems = check_bundle(_read(args.bundle), _read(args.baseline), snapshot)
    if problems:
        print(f"Not publishing, {len(problems)} problem(s):")
        for problem in problems:
            print(f"  - {problem}")
        return 1
    print("Bundle checks passed.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
