import csv
import hashlib
import io
import json
import tempfile
import unittest
from pathlib import Path

HERO_NAMES = [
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
    "Aamon",
]
PICKS_BLUE = ["miya", "estes", "tigreal", "ling", "lylia"]
PICKS_RED = ["claude", "mathilda", "atlas", "nolan", "novaria"]
BANS_BLUE = ["zetian", "akai", "baxia", "fanny", "zilong"]
BANS_RED = ["zetian", "akai", "baxia", "fanny", "zilong"]
COLUMNS = (
    ["league", "season", "page", "date", "game", "blue_team", "red_team", "length", "blue_win"]
    + [f"blue_h{i}" for i in range(1, 6)]
    + [f"red_h{i}" for i in range(1, 6)]
    + [f"blue_b{i}" for i in range(1, 6)]
    + [f"red_b{i}" for i in range(1, 6)]
)


def fixture_heroes():
    return [{"id": i + 1, "name": name} for i, name in enumerate(HERO_NAMES)]


def row(**overrides):
    blue_heroes = list(overrides.pop("blue_heroes", PICKS_BLUE))
    red_heroes = list(overrides.pop("red_heroes", PICKS_RED))
    blue_bans = list(overrides.pop("blue_bans", BANS_BLUE))
    red_bans = list(overrides.pop("red_bans", BANS_RED))
    base = {
        "league": "Philippines",
        "season": "16",
        "page": "MPL/Philippines/Season 16/Regular Season",
        "date": "August 22, 2025 - 17:00",
        "game": "1",
        "blue_team": "Alpha",
        "red_team": "Beta",
        "length": "11:10",
        "blue_win": "1",
    }
    base.update(overrides)
    for i in range(5):
        base[f"blue_h{i + 1}"] = blue_heroes[i] if i < len(blue_heroes) else ""
        base[f"red_h{i + 1}"] = red_heroes[i] if i < len(red_heroes) else ""
        base[f"blue_b{i + 1}"] = blue_bans[i] if i < len(blue_bans) else ""
        base[f"red_b{i + 1}"] = red_bans[i] if i < len(red_bans) else ""
    return base


def write_csv(path, rows):
    with Path(path).open("w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=COLUMNS, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(rows)


class DateTests(unittest.TestCase):
    def test_parse_liquipedia_date_variants(self):
        from pipeline.liquipedia import parse_liquipedia_date

        cases = {
            "2025-06-29 - 12:30": "2025-06-29",
            "2026-09-11": "2026-09-11",
            "August 22, 2025 - 17:00": "2025-08-22",
            "Sep 11, 2026 - 17:00": "2026-09-11",
            "August 23 , 2026 - 17:00": "2026-08-23",
            "September 6,2026 - 17:00": "2026-09-06",
            "17th October 2024 - 15:00": "2024-10-17",
            "18th October 2024 - 15:00": "2024-10-18",
            "May 22th, 2026 - 17:00": "2026-05-22",
            "2026-1009, - 17:00": "2026-10-09",
            "Apr 21 2026 18:00": "2026-04-21",
            "Sept 15,2023 - 21:00": "2023-09-15",
            "19 October 2023 - 19:00": "2023-10-19",
            "July 27. 2022 - 18:00": "2022-07-27",
        }
        for raw, expected in cases.items():
            self.assertEqual(parse_liquipedia_date(raw), expected, raw)
        fallback = parse_liquipedia_date("not a date at all")
        self.assertTrue(0 < len(fallback) <= 10)
        self.assertEqual(parse_liquipedia_date(""), "")


class ValidationTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        self.addCleanup(self._tmp.cleanup)

    def load(self, rows, heroes=None):
        from pipeline.liquipedia import load_liquipedia_games

        path = self.tmp / "draft.csv"
        write_csv(path, rows)
        return load_liquipedia_games(path, heroes or fixture_heroes())

    def test_validation_drops_invalid_rows_and_counts_reasons(self):
        conflict = row(game="2")
        conflict["blue_b1"] = conflict["blue_h1"]  # picked and banned by blue
        dup_pick = row(game="3", blue_heroes=["miya", "estes", "tigreal", "ling", "miya"])
        dup_ban = row(game="4", blue_bans=["zetian", "akai", "zetian", "baxia", "fanny"])
        empty = row(game="5")
        empty["blue_h5"] = ""
        unknown_pick = row(game="6", blue_heroes=["miya", "estes", "ghost", "ling", "lylia"])
        unknown_ban = row(game="7", blue_bans=["val", "akai", "baxia", "fanny", "zilong"])

        result = self.load([row(game="1"), conflict, dup_pick, dup_ban, empty, unknown_pick, unknown_ban])
        games = result["games"]
        summary = result["summary"]
        self.assertEqual([g["game_number"] for g in games], [1, 7])
        self.assertEqual(summary["rawRows"], 7)
        self.assertEqual(summary["games"], 2)
        self.assertEqual(
            summary["skippedReasons"],
            {
                "pick_and_ban": 1,
                "dup_pick_team": 1,
                "dup_ban_same_team": 1,
                "empty_slot": 1,
                "unresolved_pick": 1,
            },
        )
        self.assertEqual(summary["skippedRows"], 5)
        self.assertEqual(summary["unresolvedBanNames"], ["val"])
        self.assertEqual(summary["unresolvedPicks"], ["ghost"])
        self.assertNotIn("val", [b.lower() for b in games[1]["blue_bans"]])
        self.assertEqual(len(games[1]["blue_bans"]), 4)

    def test_canonical_resolution_before_validation(self):
        bans = ["akai", "baxia", "fanny", "zilong", "aamon"]

        valid_alias = row(
            game="1",
            blue_heroes=["wu zetian", "estes", "tigreal", "ling", "lylia"],
            blue_bans=list(bans),
            red_bans=list(bans),
        )
        dup_alias_pick = row(
            game="2",
            blue_heroes=["Wu/Zetian", "Zetian", "tigreal", "ling", "lylia"],
            blue_bans=list(bans),
            red_bans=list(bans),
        )
        alias_ban_conflict = row(
            game="3",
            blue_heroes=["wu zetian", "estes", "tigreal", "ling", "lylia"],
            blue_bans=["zetian", "akai", "baxia", "fanny", "aamon"],
            red_bans=list(bans),
        )
        dup_alias_ban = row(
            game="4",
            blue_heroes=["miya", "estes", "tigreal", "ling", "lylia"],
            blue_bans=["Wu/Zetian", "Zetian", "baxia", "fanny", "zilong"],
            red_bans=list(bans),
        )
        skipped_with_unresolved_ban = row(
            game="5",
            blue_heroes=["baxia", "estes", "tigreal", "ling", "lylia"],
            blue_bans=["val", "baxia", "fanny", "zilong", "aamon"],
            red_bans=list(bans),
        )

        result = self.load(
            [valid_alias, dup_alias_pick, alias_ban_conflict, dup_alias_ban, skipped_with_unresolved_ban]
        )
        games = result["games"]
        summary = result["summary"]
        self.assertEqual([g["game_number"] for g in games], [1])
        self.assertEqual(games[0]["blue_heroes"][0], "Zetian")
        self.assertEqual(
            summary["skippedReasons"],
            {"dup_pick_team": 1, "pick_and_ban": 2, "dup_ban_same_team": 1},
        )
        self.assertEqual(
            summary["unresolvedBanNames"],
            [],
            "unresolved bans from skipped rows must not leak into the summary",
        )

    def test_duplicate_bans_across_teams_are_valid(self):
        r = row(blue_bans=list(BANS_BLUE), red_bans=list(BANS_RED))
        result = self.load([r])
        self.assertEqual(result["summary"]["games"], 1)
        game = result["games"][0]
        self.assertEqual(game["blue_bans"], ["Zetian", "Akai", "Baxia", "Fanny", "Zilong"])
        self.assertEqual(game["red_bans"], ["Zetian", "Akai", "Baxia", "Fanny", "Zilong"])

    def test_series_grouping_and_sides(self):
        r1 = row(game="1", blue_team="Alpha", red_team="Beta", date="August 22, 2025 - 17:00")
        r2 = row(
            game="2",
            blue_team="Beta",
            red_team="Alpha",
            date="August 22, 2025 - 18:30",
            blue_heroes=PICKS_RED,
            red_heroes=PICKS_BLUE,
        )
        r3 = row(game="1", blue_team="Alpha", red_team="Beta", date="August 23, 2025 - 17:00")
        r4 = row(game="1", blue_team="Alpha", red_team="Beta", date="August 22, 2025 - 17:00", page="MPL/Philippines/Season 16/Playoffs")
        result = self.load([r1, r2, r3, r4])
        games = result["games"]
        self.assertEqual(len(games), 4)
        self.assertEqual(games[0]["series_id"], games[1]["series_id"])
        self.assertNotEqual(games[0]["series_id"], games[2]["series_id"])
        self.assertNotEqual(games[0]["series_id"], games[3]["series_id"])
        self.assertEqual(result["summary"]["series"], 3)
        self.assertEqual(games[0]["blue_heroes"], ["Miya", "Estes", "Tigreal", "Ling", "Lylia"])
        self.assertEqual(games[1]["blue_heroes"], ["Claude", "Mathilda", "Atlas", "Nolan", "Novaria"])
        self.assertEqual(games[1]["red_heroes"], ["Miya", "Estes", "Tigreal", "Ling", "Lylia"])

    def test_duration_and_blue_win_parsing(self):
        r1 = row(game="1", length="11:10", blue_win="1")
        r2 = row(game="2", length="bad", blue_win="0", blue_team="Gamma", red_team="Delta")
        r3 = row(game="3", length="", blue_win="2", blue_team="Epsilon", red_team="Zeta")
        result = self.load([r1, r2, r3])
        games = result["games"]
        self.assertEqual(len(games), 2)
        self.assertEqual(games[0]["duration_seconds"], 670)
        self.assertEqual(games[0]["blue_win"], 1)
        self.assertIsNone(games[1]["duration_seconds"])
        self.assertEqual(games[1]["blue_win"], 0)
        self.assertEqual(result["summary"]["skippedReasons"].get("invalid_blue_win"), 1)


class ProStatsTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        self.addCleanup(self._tmp.cleanup)

    def test_compute_pro_hero_stats(self):
        from pipeline.liquipedia import compute_pro_hero_stats, load_liquipedia_games

        g1 = row(
            game="1",
            blue_win="1",
            blue_heroes=PICKS_BLUE,
            red_heroes=PICKS_RED,
            blue_bans=list(BANS_BLUE),
            red_bans=list(BANS_RED),
        )
        g2 = row(
            game="2",
            blue_win="0",
            blue_heroes=["claude", "estes", "tigreal", "ling", "lylia"],
            red_heroes=PICKS_BLUE[:1] + ["mathilda", "atlas", "nolan", "novaria"],
        )
        path = self.tmp / "stats.csv"
        write_csv(path, [g1, g2])
        heroes = fixture_heroes()
        loaded = load_liquipedia_games(path, heroes)
        stats = compute_pro_hero_stats(loaded["games"], heroes)
        self.assertEqual(set(stats.keys()), {str(h["id"]) for h in heroes})

        miya = stats["1"]
        self.assertEqual(miya["picks"], 2)
        self.assertEqual(miya["wins"], 2)
        self.assertAlmostEqual(miya["winRate"], 1.0)
        self.assertAlmostEqual(miya["pickRate"], 1.0)
        self.assertEqual(miya["bans"], 0)
        self.assertAlmostEqual(miya["presence"], 1.0)

        claude = stats["6"]  # lost game 1 on red, lost game 2 on blue
        self.assertEqual((claude["picks"], claude["wins"]), (2, 0))
        self.assertEqual(claude["winRate"], 0.0)

        akai = stats["12"]  # banned by both teams in both games, counted once per game
        self.assertEqual(akai["picks"], 0)
        self.assertEqual(akai["wins"], 0)
        self.assertIsNone(akai["winRate"])
        self.assertEqual(akai["bans"], 2)
        self.assertAlmostEqual(akai["banRate"], 1.0)
        self.assertAlmostEqual(akai["presence"], 1.0)

        aamon = stats["16"]
        self.assertEqual(aamon, {"picks": 0, "wins": 0, "winRate": None, "pickRate": 0.0, "bans": 0, "banRate": 0.0, "presence": 0.0})


class RealCsvTests(unittest.TestCase):
    def test_real_csv_summary(self):
        from pipeline import config

        from pipeline.liquipedia import compute_pro_hero_stats, load_liquipedia_games

        root = Path(__file__).resolve().parents[2]
        csv_path = root / "data" / "external" / "liquipedia_mpl_drafts.csv"
        heroes = json.loads((root / "data" / "processed" / "heroes.json").read_text(encoding="utf-8"))
        digest = hashlib.sha256(csv_path.read_bytes()).hexdigest()
        self.assertEqual(digest, "0bd26396f1737c776c8a307309d85c815cae12e9aa1881ec9b098e2ad117d997")
        sources = (root / "data" / "external" / "SOURCES.md").read_text(encoding="utf-8")
        self.assertIn(digest, sources)
        self.assertIn("CC BY-SA 3.0", sources)

        result = load_liquipedia_games(csv_path, heroes)
        s = result["summary"]
        self.assertEqual(s["rawRows"], 1620)
        self.assertEqual(s["games"], 1607)
        self.assertEqual(s["series"], 614)
        self.assertEqual(s["skippedRows"], 13)
        self.assertEqual(s["skippedReasons"], {"pick_and_ban": 8, "dup_ban_same_team": 3, "dup_pick_team": 2})
        self.assertEqual(s["unresolvedBanNames"], ["val"])
        self.assertEqual(s["leagues"], {"Philippines": 515, "Indonesia": 624, "Malaysia": 468})
        self.assertEqual(s["seasons"], {"16": 513, "17": 538, "18": 556})
        self.assertEqual(s["dateRange"], {"oldest": "2025-06-29", "latest": "2026-11-08"})
        self.assertAlmostEqual(s["blueWinRate"], 0.52457996, places=6)
        self.assertEqual(s["csvSha256"], digest)
        self.assertEqual(s["csvRetrievedAt"], config.CSV_RETRIEVED_AT)
        self.assertEqual(config.PRO_DATA_LICENSE, "CC BY-SA 3.0")
        self.assertIn("Liquipedia", config.PRO_DATA_ATTRIBUTION)
        stats = compute_pro_hero_stats(result["games"], heroes)
        self.assertGreaterEqual(sum(1 for v in stats.values() if v["picks"] > 0), 115)
        self.assertGreaterEqual(len(result["games"][0].keys()), 16)


if __name__ == "__main__":
    unittest.main()
