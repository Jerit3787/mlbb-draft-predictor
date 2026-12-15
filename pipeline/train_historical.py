"""Reproduce the combined historical+current model experiment.

The shipped Pro lens trains on the MPL S16-S18 CSV plus the tier-1 rows of the own
Liquipedia scrape. This command tests how much signal the 2017-2024 historical
consolidation and the remaining scraped events add on top.
"""

from __future__ import annotations

import json
import shutil
import tempfile
from pathlib import Path

from . import config
from .train_model import train_and_validate


def run_experiment(processed_dir=config.DATA_PROCESSED, output_dir=config.DATA_PROCESSED):
    processed_dir = Path(processed_dir)
    output_dir = Path(output_dir)
    current = json.loads((processed_dir / "pro_games.json").read_text(encoding="utf-8"))
    historical = json.loads((processed_dir / "historical_games.json").read_text(encoding="utf-8"))
    games = list(current) + list(historical)
    scraped_path = processed_dir / "liquipedia_scraped_games.json"
    scraped_count = 0
    if scraped_path.is_file():
        scraped = json.loads(scraped_path.read_text(encoding="utf-8"))
        # Tier-1 scraped games already ship inside pro_games.json; do not count them twice.
        shipped_ids = {str(game.get("game_id")) for game in current}
        scraped = [game for game in scraped if str(game.get("game_id")) not in shipped_ids]
        games.extend(scraped)
        scraped_count = len(scraped)
    with tempfile.TemporaryDirectory() as tmp:
        temp = Path(tmp)
        for name in ("heroes.json", "meta.json"):
            shutil.copyfile(processed_dir / name, temp / name)
        (temp / "pro_games.json").write_text(json.dumps(games), encoding="utf-8")
        metrics = train_and_validate(temp, temp)
    payload = {
        **metrics,
        "experiment": {
            "currentGames": len(current),
            "historicalGames": len(historical),
            "scrapedGames": scraped_count,
            "combinedGames": len(games),
            "shippedModel": False,
        },
    }
    output_dir.mkdir(parents=True, exist_ok=True)
    (output_dir / "model_historical_experiment.json").write_text(
        json.dumps(payload, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )
    return payload


def main():
    metrics = run_experiment()
    print(
        f"Historical experiment: {metrics['experiment']['combinedGames']} games, "
        f"{metrics['nSeries']} series, kind={metrics['modelKind']}, "
        f"CV draft={metrics['cv']['logLoss']:.4f}, "
        f"CV Elo+draft={metrics['cvEloPlusDraft']['logLoss']:.4f}"
    )


if __name__ == "__main__":
    main()
