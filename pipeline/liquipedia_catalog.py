"""Build a complete Liquipedia Mobile Legends tournament index (S/A/B/C tiers)."""

from __future__ import annotations

import argparse
import json
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

from . import config
from .liquipedia_scrape import LiquipediaClient

CATEGORIES = {
    "S": "S-Tier_Tournaments",
    "A": "A-Tier_Tournaments",
    "B": "B-Tier_Tournaments",
    "C": "C-Tier_Tournaments",
}


def build_catalog(force=False):
    client = LiquipediaClient()
    tournaments = {}
    category_counts = {}
    for tier, category in CATEGORIES.items():
        titles = client.category_members_all(category, force=force)
        category_counts[tier] = len(titles)
        for title in titles:
            existing = tournaments.get(title)
            if existing is None or "SABC".index(tier) < "SABC".index(existing):
                tournaments[title] = tier
    return {
        "generatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": "https://liquipedia.net/mobilelegends",
        "license": "CC BY-SA 3.0",
        "categories": category_counts,
        "total": len(tournaments),
        "tournaments": [
            {"title": title, "tier": tier}
            for title, tier in sorted(tournaments.items())
        ],
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description="Index Liquipedia MLBB tournament pages by tier.")
    parser.add_argument("--output", default=str(config.EXTERNAL_DIR / "liquipedia_tournament_catalog.json"))
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args(argv)
    catalog = build_catalog(force=args.force)
    path = Path(args.output)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(catalog, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    print(f"Catalogued {catalog['total']} tournaments: {catalog['categories']} -> {path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
