import csv
import tempfile
import unittest
from pathlib import Path


HEROES = [
    {"id": 1, "name": "Miya"},
    {"id": 2, "name": "Estes"},
    {"id": 3, "name": "Tigreal"},
    {"id": 4, "name": "Ling"},
    {"id": 5, "name": "Lylia"},
    {"id": 6, "name": "Claude"},
    {"id": 7, "name": "Mathilda"},
    {"id": 8, "name": "Atlas"},
    {"id": 9, "name": "Nolan"},
    {"id": 10, "name": "Novaria"},
    {"id": 11, "name": "Paquito"},
    {"id": 12, "name": "Chang'e"},
]


def _game(blue, red, blue_win, date="2025-06-01"):
    return {
        "date": date,
        "blue_heroes": list(blue),
        "red_heroes": list(red),
        "blue_win": int(blue_win),
    }


class ProMatchupsTests(unittest.TestCase):
    def test_compute_pro_matchups_ranks_by_shrunk_lift_enforces_floor_and_caps_top_n(self):
        from pipeline.pro_intel import compute_pro_matchups

        games = []
        # Pre-min_date games must be ignored.
        for _ in range(10):
            games.append(
                _game(
                    ["Miya", "Estes", "Tigreal", "Ling", "Lylia"],
                    ["Claude", "Mathilda", "Atlas", "Nolan", "Novaria"],
                    1,
                    date="2024-12-31",
                )
            )
        # Recent games (2025+):
        # 6 games where Miya + Estes + Tigreal + Ling + Lylia WIN vs Claude + Mathilda + Atlas + Nolan + Novaria
        for _ in range(6):
            games.append(
                _game(
                    ["Miya", "Estes", "Tigreal", "Ling", "Lylia"],
                    ["Claude", "Mathilda", "Atlas", "Nolan", "Novaria"],
                    1,
                    date="2025-05-01",
                )
            )
        # 6 games where Miya + Paquito + Chang'e + Ling + Lylia LOSE vs Claude + Mathilda + Atlas + Nolan + Novaria
        # -> Miya overall WR = 6/12 = 0.50.
        #    With Estes (n=6, wr=1.0 -> lift=+50pp), Tigreal (n=6, wr=1.0 -> lift=+50pp)
        #    With Ling/Lylia (n=12, wr=0.5 -> lift=0 -> excluded from duos)
        #    With Paquito/Chang'e (n=6, wr=0.0 -> lift=-50pp -> excluded from duos)
        # Add 2 more games where Miya + Estes win vs Paquito + Chang'e + Atlas + Nolan + Novaria
        # -> Estes has n=8 (wr=1.0) vs Tigreal n=6 (wr=1.0), so shrunkLift(Estes) > shrunkLift(Tigreal)!
        for _ in range(6):
            games.append(
                _game(
                    ["Miya", "Paquito", "Chang'e", "Ling", "Lylia"],
                    ["Claude", "Mathilda", "Atlas", "Nolan", "Novaria"],
                    0,
                    date="2025-05-02",
                )
            )
        for _ in range(2):
            games.append(
                _game(
                    ["Miya", "Estes", "Claude", "Mathilda", "Ling"],
                    ["Paquito", "Chang'e", "Atlas", "Nolan", "Novaria"],
                    1,
                    date="2025-05-03",
                )
            )
        # 6 games where Miya loses specifically to Paquito (n=8 vs Paquito: 2W-6L -> 25% WR vs Miya base 8/20=40%)
        for _ in range(6):
            games.append(
                _game(
                    ["Miya", "Tigreal", "Ling", "Lylia", "Novaria"],
                    ["Paquito", "Estes", "Claude", "Mathilda", "Atlas"],
                    0,
                    date="2025-05-04",
                )
            )

        res = compute_pro_matchups(
            games, HEROES, min_date="2025-01-01", min_games=6, shrink_k=10.0, top_n=2
        )
        summary = res["summary"]
        self.assertEqual(summary["games"], 20)
        self.assertEqual(summary["minDate"], "2025-01-01")
        self.assertEqual(summary["minGames"], 6)
        self.assertEqual(summary["shrinkK"], 10.0)

        miya = res["byHeroId"][1]
        self.assertEqual(miya["games"], 20)
        self.assertAlmostEqual(miya["winRate"], 0.4, places=4)
        # Estes (n=8, 100%) beats Tigreal (n=12, 50% -> +10pp) and others, capped at top_n=2
        self.assertLessEqual(len(miya["duos"]), 2)
        self.assertEqual(miya["duos"][0]["heroId"], 2)  # Estes
        self.assertEqual(miya["duos"][0]["games"], 8)
        self.assertAlmostEqual(miya["duos"][0]["winRate"], 1.0, places=4)
        self.assertAlmostEqual(miya["duos"][0]["liftPp"], 60.0, places=1)
        # Every duo has positive lift, every counter has negative lift
        for entry in miya["duos"]:
            self.assertGreater(entry["liftPp"], 0.0)
            self.assertGreaterEqual(entry["games"], 6)
        self.assertLessEqual(len(miya["counters"]), 2)
        self.assertTrue(any(c["heroId"] == 11 for c in miya["counters"]))  # Paquito
        for entry in miya["counters"]:
            self.assertLess(entry["liftPp"], 0.0)
            self.assertGreaterEqual(entry["games"], 6)

    def test_compute_pro_matchups_omits_heroes_below_min_games(self):
        from pipeline.pro_intel import compute_pro_matchups

        games = [
            _game(
                ["Miya", "Estes", "Tigreal", "Ling", "Lylia"],
                ["Claude", "Mathilda", "Atlas", "Nolan", "Novaria"],
                1,
            )
        ]
        res = compute_pro_matchups(games, HEROES, min_games=5)
        self.assertEqual(res["byHeroId"], {})
        self.assertEqual(res["summary"]["heroesWithDuos"], 0)
        self.assertEqual(res["summary"]["heroesWithCounters"], 0)


class ProLaneSplitsTests(unittest.TestCase):
    def test_load_pro_lane_splits_maps_slots_normalizes_aliases_and_enforces_min_games(self):
        from pipeline.pro_intel import load_pro_lane_splits

        with tempfile.TemporaryDirectory() as tmp:
            csv_path = Path(tmp) / "mpl-drafts.csv"
            rows = []
            # Paquito (alias "paq" on 2 rows): 3 jungle (slot 2), 2 gold (slot 5) -> total 5 >= min_games
            for g in range(1, 4):
                rows.append(
                    {
                        "match_id": "100",
                        "game_no": str(g),
                        "hero_name": "Paquito" if g < 3 else "paq",
                        "pick_slot": "2",
                    }
                )
            for g in range(4, 6):
                rows.append(
                    {
                        "match_id": "100",
                        "game_no": str(g),
                        "hero_name": "paq" if g == 4 else "Paquito",
                        "pick_slot": "5",
                    }
                )
            # Miya: 2 gold (slot 5) -> below min_games=5, omitted
            for g in range(1, 3):
                rows.append(
                    {
                        "match_id": "100",
                        "game_no": str(g),
                        "hero_name": "Miya",
                        "pick_slot": "5",
                    }
                )
            # Chang'e: 1 each in exp(1), jungle(2), mid(3), roam(4), gold(5) -> tie-break canonical LANES order
            for slot in range(1, 6):
                rows.append(
                    {
                        "match_id": "101",
                        "game_no": str(slot),
                        "hero_name": "chang e",
                        "pick_slot": str(slot),
                    }
                )
            with csv_path.open("w", newline="", encoding="utf-8-sig") as handle:
                writer = csv.DictWriter(
                    handle, fieldnames=["match_id", "game_no", "hero_name", "pick_slot"]
                )
                writer.writeheader()
                writer.writerows(rows)

            res = load_pro_lane_splits(csv_path, HEROES, min_games=5)
            self.assertIsNotNone(res)
            self.assertEqual(res["summary"]["games"], 10)  # 5 in match 100 + 5 in match 101
            self.assertEqual(res["summary"]["heroesCovered"], 2)
            self.assertEqual(res["summary"]["license"], "CC BY 4.0")

            by_id = res["byHeroId"]
            self.assertNotIn(1, by_id)  # Miya below floor
            self.assertEqual(
                by_id[11],
                {
                    "games": 5,
                    "lanes": [
                        {"lane": "jungle", "games": 3, "share": 0.6},
                        {"lane": "gold", "games": 2, "share": 0.4},
                    ],
                },
            )
            # Chang'e canonical tie-break order matches config.LANES
            from pipeline import config

            self.assertEqual(
                [entry["lane"] for entry in by_id[12]["lanes"]],
                list(config.LANES),
            )

    def test_load_pro_lane_splits_returns_none_when_file_missing(self):
        from pipeline.pro_intel import load_pro_lane_splits

        res = load_pro_lane_splits(Path("/nonexistent/mpl-drafts.csv"), HEROES)
        self.assertIsNone(res)


if __name__ == "__main__":
    unittest.main()
