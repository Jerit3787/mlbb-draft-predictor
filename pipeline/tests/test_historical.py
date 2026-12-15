import csv
import hashlib
import json
import tempfile
import unittest
from pathlib import Path

HEROES = [
    {"id": i + 1, "name": name}
    for i, name in enumerate(
        [
            "Miya",
            "Estes",
            "Tigreal",
            "Ling",
            "Lylia",
            "Claude",
            "Mathilda",
            "Atlas",
            "Nolan",
            "Novaria",
            "Zetian",
            "Akai",
            "Baxia",
            "Fanny",
            "Zilong",
        ]
    )
]
COLS = [
    "tournament_code",
    "date",
    "t1_name",
    "t1_side",
    "t1_picks",
    "t1_bans",
    "t1_result",
    "t2_name",
    "t2_side",
    "t2_picks",
    "t2_bans",
    "t2_result",
    "game_time_str",
    "game_time_sec",
    "match_format_BON",
    "game_no",
    "t1_points",
    "t2_points",
    "tournament_stage",
]
TOURNAMENT_COLS = ["tournament_code", "tournament_name", "tier", "start_date", "end_date", "patch_code", "url", "last_updated", "csv_name"]


def picks(*names):
    return "(" + ", ".join(repr(name) for name in names) + ")"


def row(
    *,
    game_no="1",
    date="20240101",
    t1_name="Alpha",
    t1_side="blue",
    t1_picks=None,
    t1_bans=None,
    t1_result="1.0",
    t2_name="Beta",
    t2_side="red",
    t2_picks=None,
    t2_bans=None,
    t2_result="0.0",
    game_sec="900.0",
    tournament_code="1",
    stage="Regular Season",
):
    return {
        "tournament_code": tournament_code,
        "date": date,
        "t1_name": t1_name,
        "t1_side": t1_side,
        "t1_picks": t1_picks or picks("Miya", "Estes", "Tigreal", "Ling", "Lylia"),
        "t1_bans": t1_bans if t1_bans is not None else picks("Zetian", "Akai", "Baxia", "Fanny", "Zilong"),
        "t1_result": t1_result,
        "t2_name": t2_name,
        "t2_side": t2_side,
        "t2_picks": t2_picks or picks("Claude", "Mathilda", "Atlas", "Nolan", "Novaria"),
        "t2_bans": t2_bans if t2_bans is not None else picks("Zetian", "Akai", "Baxia", "Fanny", "Zilong"),
        "t2_result": t2_result,
        "game_time_str": "15:00",
        "game_time_sec": game_sec,
        "match_format_BON": "3",
        "game_no": game_no,
        "t1_points": "1.0",
        "t2_points": "0.0",
        "tournament_stage": stage,
    }


def tournament_row(code="1", name="MPL Test", tier="A", url="https://liquipedia.net/mobilelegends/MPL/Test"):
    return {
        "tournament_code": code,
        "tournament_name": name,
        "tier": tier,
        "start_date": "20240101",
        "end_date": "20240131",
        "patch_code": "1.0",
        "url": url,
        "last_updated": "20240505",
        "csv_name": "1_MPL Test.csv",
    }


def write_csv(path, columns, rows):
    with Path(path).open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=columns)
        writer.writeheader()
        writer.writerows(rows)


class HistoricalParsingTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        self.addCleanup(self._tmp.cleanup)

    def load(self, rows, tournaments=None):
        from pipeline.historical import load_historical_games

        games_path = self.tmp / "games.csv"
        tournament_path = self.tmp / "tournaments.csv"
        write_csv(games_path, COLS, rows)
        write_csv(tournament_path, TOURNAMENT_COLS, tournaments or [tournament_row()])
        return load_historical_games(games_path, tournament_path, HEROES)

    def test_blue_and_red_sides_resolve_to_blue_result(self):
        blue_row = row(t1_result="1.0", t2_result="0.0")
        red_row = row(
            game_no="2",
            date="20240102",
            t1_name="Beta",
            t1_side="red",
            t1_picks=picks("Claude", "Mathilda", "Atlas", "Nolan", "Novaria"),
            t1_bans=picks("Zetian", "Akai", "Baxia", "Fanny", "Zilong"),
            t1_result="0.0",
            t2_name="Alpha",
            t2_side="blue",
            t2_picks=picks("Miya", "Estes", "Tigreal", "Ling", "Lylia"),
            t2_bans=picks("Zetian", "Akai", "Baxia", "Fanny", "Zilong"),
            t2_result="1.0",
        )
        result = self.load([blue_row, red_row])
        games = result["games"]
        self.assertEqual(len(games), 2)
        self.assertEqual(games[0]["blue_team"], "Alpha")
        self.assertEqual(games[0]["red_team"], "Beta")
        self.assertEqual(games[0]["blue_win"], 1)
        self.assertEqual(games[0]["blue_heroes"], ["Miya", "Estes", "Tigreal", "Ling", "Lylia"])
        self.assertEqual(games[0]["blue_bans"], ["Zetian", "Akai", "Baxia", "Fanny", "Zilong"])
        self.assertEqual(games[1]["blue_team"], "Alpha")
        self.assertEqual(games[1]["red_team"], "Beta")
        self.assertEqual(games[1]["blue_win"], 1)
        self.assertEqual(games[1]["blue_heroes"], ["Miya", "Estes", "Tigreal", "Ling", "Lylia"])

    def test_optional_bans_and_invalid_rows_are_counted(self):
        no_bans = row(game_no="1", t1_bans="()", t2_bans="()")
        unresolved = row(game_no="2", t1_picks=picks("Miya", "Estes", "Tigreal", "Ling", "Ghost"))
        duplicate = row(game_no="3", t1_picks=picks("Miya", "Miya", "Tigreal", "Ling", "Lylia"))
        conflict = row(game_no="4", t1_bans=picks("Miya", "Akai", "Baxia", "Fanny", "Zilong"))
        bad_result = row(game_no="5", t1_result="0.0", t2_result="0.0")
        bad_side = row(game_no="6", t2_side="blue")
        result = self.load([no_bans, unresolved, duplicate, conflict, bad_result, bad_side])
        games = result["games"]
        summary = result["summary"]
        self.assertEqual(len(games), 1)
        self.assertEqual(games[0]["blue_bans"], [])
        self.assertEqual(games[0]["red_bans"], [])
        self.assertEqual(
            summary["skippedReasons"],
            {
                "unresolved_pick": 1,
                "dup_pick": 1,
                "pick_and_ban": 1,
                "bad_result": 1,
                "bad_side": 1,
            },
        )
        self.assertEqual(summary["unresolvedPicks"], ["ghost"])
        self.assertEqual(summary["rawRows"], 6)
        self.assertEqual(summary["games"], 1)

    def test_summary_includes_tournament_metadata_and_hashes(self):
        result = self.load([row()], [tournament_row(name="MPL Test", tier="S")])
        summary = result["summary"]
        self.assertEqual(summary["tournaments"], 1)
        self.assertEqual(summary["tiers"], {"S": 1})
        self.assertEqual(summary["dateRange"], {"oldest": "2024-01-01", "latest": "2024-01-01"})
        self.assertTrue(summary["gamesSha256"])
        self.assertTrue(summary["tournamentsSha256"])
        self.assertEqual(result["games"][0]["tournament"], "MPL Test")
        self.assertEqual(result["games"][0]["tier"], "S")
        self.assertTrue(result["games"][0]["series_id"])


class RealHistoricalDatasetTests(unittest.TestCase):
    def test_real_dataset_is_valid_and_complete(self):
        from pipeline import config
        from pipeline.historical import load_historical_games

        root = Path(__file__).resolve().parents[2]
        games_path = root / "data" / "external" / "liquipedia_historical" / "consolidated_game_data_20240505.csv"
        tournaments_path = root / "data" / "external" / "liquipedia_historical" / "tournament_data.csv"
        heroes = json.loads((root / "data" / "processed" / "heroes.json").read_text(encoding="utf-8"))
        result = load_historical_games(games_path, tournaments_path, heroes)
        summary = result["summary"]
        self.assertEqual(summary["rawRows"], 13971)
        self.assertEqual(summary["games"], 13611)
        self.assertEqual(summary["skippedRows"], 360)
        self.assertEqual(
            summary["skippedReasons"],
            {
                "bad_count": 7,
                "bad_result": 5,
                "bad_side": 9,
                "dup_ban": 46,
                "dup_pick": 79,
                "pick_and_ban": 151,
                "pick_both": 63,
            },
        )
        self.assertEqual(summary["unresolvedPicks"], [])
        self.assertEqual(summary["unresolvedBanNames"], [])
        self.assertEqual(summary["tournaments"], 178)
        self.assertEqual(summary["dateRange"], {"oldest": "2017-09-01", "latest": "2024-04-21"})
        self.assertGreaterEqual(summary["heroesWithPicks"], 110)
        self.assertEqual(summary["gamesSha256"], hashlib.sha256(games_path.read_bytes()).hexdigest())
        self.assertEqual(summary["tournamentsSha256"], hashlib.sha256(tournaments_path.read_bytes()).hexdigest())
        self.assertEqual(summary["source"], "liquipedia-historical-20240505")
        self.assertEqual(summary["retrievedAt"], config.HISTORICAL_RETRIEVED_AT)

    def test_historical_team_stats_match_game_results(self):
        from pipeline.historical import compute_historical_team_stats, load_historical_games

        root = Path(__file__).resolve().parents[2]
        heroes = json.loads((root / "data" / "processed" / "heroes.json").read_text(encoding="utf-8"))
        result = load_historical_games(
            root / "data" / "external" / "liquipedia_historical" / "consolidated_game_data_20240505.csv",
            root / "data" / "external" / "liquipedia_historical" / "tournament_data.csv",
            heroes,
        )
        stats = compute_historical_team_stats(result["games"])
        self.assertGreater(len(stats), 50)
        total_games = sum(entry["games"] for entry in stats.values())
        self.assertEqual(total_games, 2 * len(result["games"]))
        self.assertEqual(sum(entry["wins"] for entry in stats.values()), len(result["games"]))
        self.assertTrue(all(entry["firstDate"] <= entry["lastDate"] for entry in stats.values()))

    def test_historical_hero_stats_match_pick_totals(self):
        from pipeline.historical import compute_historical_hero_stats, load_historical_games

        root = Path(__file__).resolve().parents[2]
        heroes = json.loads((root / "data" / "processed" / "heroes.json").read_text(encoding="utf-8"))
        result = load_historical_games(
            root / "data" / "external" / "liquipedia_historical" / "consolidated_game_data_20240505.csv",
            root / "data" / "external" / "liquipedia_historical" / "tournament_data.csv",
            heroes,
        )
        stats = compute_historical_hero_stats(result["games"], heroes)
        self.assertEqual(set(stats), {str(hero["id"]) for hero in heroes})
        self.assertEqual(sum(v["picks"] for v in stats.values()), 10 * len(result["games"]))
        self.assertEqual(sum(v["bans"] for v in stats.values()), sum(len(g["blue_bans"]) + len(g["red_bans"]) for g in result["games"]))


if __name__ == "__main__":
    unittest.main()
