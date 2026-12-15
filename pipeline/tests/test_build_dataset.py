import json
import math
import tempfile
import unittest
from pathlib import Path

from pipeline.tests.fixtures import api_records, write_raw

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
]
SIDE_A = HERO_NAMES[:5]
SIDE_B = HERO_NAMES[5:]
LANE_TITLES = ["Roam", "Jungle", "Mid", "Gold", "Exp"]


def heroes_body():
    return api_records(
        [
            {
                "data": {
                    "hero_id": i,
                    "hero": {"data": {"name": name, "head": f"https://img/{i}.png"}},
                }
            }
            for i, name in enumerate(HERO_NAMES, start=1)
        ]
    )


def positions_body():
    records = []
    for i, name in enumerate(HERO_NAMES, start=1):
        records.append(
            {
                "data": {
                    "hero_id": i,
                    "hero": {
                        "data": {
                            "name": name,
                            "sortid": [{"data": {"sort_title": "Marksman" if i in (1, 6) else "Fighter"}}],
                            "roadsort": [{"data": {"road_sort_title": lane}} for lane in LANE_TITLES],
                        }
                    },
                }
            }
        )
    return api_records(records)


def rank_body():
    records = []
    for i in range(1, 11):
        records.append(
            {
                "data": {
                    "main_heroid": i,
                    "main_hero_win_rate": 0.50 + i * 0.001,
                    "main_hero_appearance_rate": 0.02 if i == 1 else (0.08 if i == 2 else 0.03),
                    "main_hero_ban_rate": 0.01,
                }
            }
        )
    return api_records(records)


def game(number, team1, heroes1, team2, heroes2, flags=(None, None)):
    return {
        "number": number,
        "duration": "15:00",
        "teams": [
            {
                "team": {"name": team1},
                "winner": flags[0],
                "players": [{"hero": {"name": h}} for h in heroes1],
            },
            {
                "team": {"name": team2},
                "winner": flags[1],
                "players": [{"hero": {"name": h}} for h in heroes2],
            },
        ],
    }


def schedule_match(match_id, team1, team2, score1, score2, winner, start_at):
    return {
        "match_id": match_id,
        "start_at": start_at,
        "team1": {"name": team1},
        "team2": {"name": team2},
        "score1": score1,
        "score2": score2,
        "best_of": 3,
        "status": "finished",
        "winner": winner,
    }


def schedule_body(*matches):
    return {"weeks": [{"week": 1, "days": [{"day": 1, "matches": list(matches)}]}]}


def detail_body(*games):
    return {"match_id": "x", "games": list(games)}


def build_entry():
    return {
        "build_pick_rate": 0.2,
        "build_win_rate": 0.56,
        "equipid": [3005],
        "new_rune_skill": [1211],
        "emblem": {
            "data": {
                "emblemname": "Marksman",
                "attriicon": "emblem.png",
                "emblemattr": {"emblemattr": "+15% Attack Speed"},
            }
        },
        "battleskill": {
            "data": {
                "battleskillid": 20030,
                "data": {"__data": {"skillname": "Inspire", "skillicon": "inspire.png"}},
            }
        },
    }


def write_fixture_tree(raw_dir: Path):
    write_raw(raw_dir, "heroes", heroes_body())
    write_raw(raw_dir, "positions", positions_body())
    write_raw(raw_dir, "rank_mythic", rank_body())
    write_raw(
        raw_dir,
        "equipment",
        api_records([{"data": {"equipid": 3005, "equipname": "Swift Boots", "equipicon": "swift.png"}}]),
    )
    write_raw(
        raw_dir,
        "spells",
        api_records([{"data": {"battleskillid": 20030, "skillname": "Inspire", "skillicon": "inspire.png"}}]),
    )
    write_raw(
        raw_dir,
        "emblems",
        api_records([{"data": {"giftid": 1211, "emblemskill": {"skillname": "Fatal", "skillicon": "fatal.png"}}}]),
    )

    write_raw(
        raw_dir,
        "hero_001_gold_timeline",
        api_records([{"data": {"total_win_rate": 0.52}}]),
    )
    write_raw(
        raw_dir,
        "hero_001_gold_builds",
        api_records([{"data": {"build": [build_entry()]}}]),
    )
    write_raw(
        raw_dir,
        "hero_001_teammates",
        api_records([{"data": {"main_heroid": 1, "sub_hero": [{"heroid": 2, "increase_win_rate": 0.02}]}}]),
    )
    write_raw(
        raw_dir,
        "hero_002_teammates",
        api_records([{"data": {"main_heroid": 2, "sub_hero": [{"heroid": 1, "increase_win_rate": 0.04}]}}]),
    )
    write_raw(
        raw_dir,
        "hero_001_counters",
        api_records([{"data": {"main_heroid": 1, "sub_hero": [{"heroid": 2, "increase_win_rate": 0.03}]}}]),
    )
    write_raw(
        raw_dir,
        "hero_002_counters",
        api_records([{"data": {"main_heroid": 2, "sub_hero": [{"heroid": 1, "increase_win_rate": -0.01}]}}]),
    )

    # MPL ID: two valid team-flag games, two invalid-lineup games and one unknown-hero game.
    write_raw(
        raw_dir,
        "esports_id_schedule",
        schedule_body(
            schedule_match("101", "AAA", "BBB", 2, 0, "team1", "2026-08-01T09:00:00+00:00"),
            schedule_match("102", "CCC", "DDD", 2, 1, "team1", "2026-08-02T09:00:00+00:00"),
            schedule_match("103", "EEE", "FFF", 1, 0, "team1", "2026-08-03T09:00:00+00:00"),
        ),
    )
    write_raw(raw_dir, "esports_id_playoffs", {"days": []})
    write_raw(
        raw_dir,
        "esports_id_match_101",
        detail_body(
            game(1, "AAA", SIDE_A, "BBB", SIDE_B, flags=(True, False)),
            game(2, "BBB", SIDE_B, "AAA", SIDE_A, flags=(True, False)),
        ),
    )
    write_raw(
        raw_dir,
        "esports_id_match_102",
        detail_body(
            game(1, "CCC", SIDE_A[:4], "DDD", SIDE_B, flags=(True, False)),
            game(2, "CCC", SIDE_A[:4] + [SIDE_A[0]], "DDD", SIDE_B, flags=(True, False)),
            game(3, "CCC", SIDE_B, "DDD", SIDE_A, flags=(True, False)),
        ),
    )
    write_raw(
        raw_dir,
        "esports_id_match_103",
        detail_body(game(1, "EEE", ["Mystery Hero", *SIDE_A[1:]], "FFF", SIDE_B, flags=(True, False))),
    )

    # MPL PH: one sweep (2 inferable games) and one 1-2 series (only game 3 inferable).
    write_raw(
        raw_dir,
        "esports_ph_schedule",
        schedule_body(
            schedule_match("p1", "RORA", "ONIC", 0, 2, "team2", "2026-08-04T09:00:00+00:00"),
            schedule_match("p2", "TLPH", "FLCN", 1, 2, "team2", "2026-08-05T09:00:00+00:00"),
        ),
    )
    write_raw(raw_dir, "esports_ph_playoffs", {"days": []})
    write_raw(
        raw_dir,
        "esports_ph_match_p1",
        detail_body(
            game(1, "RORA", SIDE_A, "ONIC", SIDE_B),
            game(2, "RORA", SIDE_A, "ONIC", SIDE_B),
        ),
    )
    write_raw(
        raw_dir,
        "esports_ph_match_p2",
        detail_body(
            game(1, "TLPH", SIDE_A, "FLCN", SIDE_B),
            game(2, "FLCN", SIDE_B, "TLPH", SIDE_A),
            game(3, "FLCN", SIDE_B, "TLPH", SIDE_A),
        ),
    )


class DatasetNameAliasTests(unittest.TestCase):
    def test_dataset_normalize_name_matches_wu_zetian_alias(self):
        from pipeline.build_dataset import _normalize_name

        self.assertEqual(_normalize_name("Wu/Zetian"), _normalize_name("Zetian"))


class BuildAllTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.raw_dir = Path(self._tmp.name) / "raw"
        self.out_dir = Path(self._tmp.name) / "processed"
        self.raw_dir.mkdir(parents=True)
        self.addCleanup(self._tmp.cleanup)
        write_fixture_tree(self.raw_dir)

    def test_build_all_writes_files_and_summary(self):
        from pipeline.build_dataset import build_all

        summary = build_all(self.raw_dir, self.out_dir)
        expected_files = {"heroes.json", "meta.json", "builds.json", "pro_games.json", "dataset_summary.json"}
        self.assertEqual({p.name for p in self.out_dir.iterdir()}, expected_files)
        on_disk = json.loads((self.out_dir / "dataset_summary.json").read_text(encoding="utf-8"))
        self.assertEqual(on_disk, summary)

        self.assertEqual(
            set(summary.keys()),
            {
                "builtAt",
                "snapshotDate",
                "dataFetchedOldest",
                "dataFetchedLatest",
                "heroCount",
                "proGameCount",
                "proSeriesCount",
                "leagues",
                "winnerSources",
                "skippedGames",
                "unresolvedHeroes",
            },
        )
        self.assertEqual(summary["snapshotDate"], "2026-12-15")
        self.assertEqual(summary["dataFetchedOldest"], "2026-12-15T00:00:00Z")
        self.assertEqual(summary["dataFetchedLatest"], "2026-12-15T00:00:00Z")
        self.assertEqual(summary["heroCount"], 10)
        self.assertEqual(summary["proGameCount"], 6)
        self.assertEqual(summary["proSeriesCount"], 4)
        self.assertEqual(summary["leagues"], {"id": 3, "my": 0, "ph": 3})
        self.assertEqual(summary["winnerSources"], {"team_flag": 3, "series_inference": 3})
        self.assertEqual(summary["skippedGames"], 5)
        self.assertEqual(summary["unresolvedHeroes"], ["Mystery Hero"])

        heroes = json.loads((self.out_dir / "heroes.json").read_text(encoding="utf-8"))
        self.assertEqual(len(heroes), 10)
        self.assertEqual(
            set(heroes[0].keys()),
            {"id", "name", "roles", "lanes", "laneWinRates", "portrait", "winRate", "pickRate", "banRate"},
        )
        self.assertEqual(heroes[0]["name"], "Miya")
        self.assertEqual(heroes[0]["laneWinRates"], {"gold": 0.52})
        self.assertEqual(heroes[0]["lanes"], ["roam", "jungle", "mid", "gold", "exp"])
        self.assertAlmostEqual(heroes[0]["winRate"], 0.501)
        self.assertEqual(set(heroes[0]["roles"]), {"marksman"})

        builds = json.loads((self.out_dir / "builds.json").read_text(encoding="utf-8"))
        self.assertIn("1", builds)
        self.assertIn("gold", builds["1"])
        self.assertEqual(builds["1"]["gold"]["items"][0]["name"], "Swift Boots")
        self.assertEqual(builds["1"]["gold"]["runes"], [{"id": "1211", "name": "Fatal"}])

        meta = json.loads((self.out_dir / "meta.json").read_text(encoding="utf-8"))
        self.assertEqual(set(meta.keys()), {"heroIds", "allyMatrix", "counterMatrix"})
        self.assertEqual(meta["heroIds"], list(range(1, 11)))
        self.assertEqual(len(meta["allyMatrix"]), 10)
        self.assertEqual(len(meta["allyMatrix"][0]), 10)
        r1 = 0.02 / 0.04
        r2 = 0.08 / 0.10
        expected_ally = ((0.02 + 0.04) / 2) * math.sqrt(r1 * r2)
        expected_counter = ((0.03 - (-0.01)) / 2) * math.sqrt(r1 * r2)
        self.assertAlmostEqual(meta["allyMatrix"][0][1], expected_ally)
        self.assertAlmostEqual(meta["counterMatrix"][0][1], expected_counter)
        self.assertAlmostEqual(meta["counterMatrix"][1][0], -expected_counter)

        games = json.loads((self.out_dir / "pro_games.json").read_text(encoding="utf-8"))
        self.assertEqual(
            [g["game_id"] for g in games],
            ["id:101:1", "id:101:2", "id:102:3", "ph:p1:1", "ph:p1:2", "ph:p2:3"],
        )
        self.assertEqual(
            set(games[0].keys()),
            {
                "game_id",
                "league",
                "series_id",
                "game_number",
                "date",
                "team1",
                "team2",
                "team1_heroes",
                "team2_heroes",
                "winner_side",
                "winner_source",
                "duration_seconds",
                "source_match_id",
            },
        )
        self.assertEqual(games[0]["team1_heroes"], SIDE_A)
        self.assertEqual(games[0]["winner_side"], 1)
        self.assertEqual(games[0]["winner_source"], "team_flag")
        self.assertEqual(games[0]["duration_seconds"], 900)
        ph_decider = games[-1]
        self.assertEqual((ph_decider["team1"], ph_decider["team2"]), ("FLCN", "TLPH"))
        self.assertEqual(ph_decider["winner_side"], 1)
        self.assertEqual(ph_decider["winner_source"], "series_inference")

    def test_build_all_snapshot_date_comes_from_raw_fetch_times(self):
        from pipeline.build_dataset import build_all
        from pipeline.fetch import load_raw, write_raw as raw_write

        # A used raw response fetched on an older day must set the snapshot date,
        # even though the dataset is rebuilt today.
        old_fetched = "2026-12-10T08:30:00Z"
        raw_write(
            self.raw_dir,
            "hero_001_gold_builds",
            path="/academy/heroes/1/builds",
            body=load_raw(self.raw_dir, "hero_001_gold_builds"),
            fetched_at=old_fetched,
        )
        summary = build_all(self.raw_dir, self.out_dir)
        self.assertEqual(summary["snapshotDate"], "2026-12-10")
        self.assertEqual(summary["dataFetchedOldest"], old_fetched)
        self.assertEqual(summary["dataFetchedLatest"], "2026-12-15T00:00:00Z")
        self.assertNotEqual(summary["snapshotDate"], summary["builtAt"][:10])

    def test_build_all_missing_optional_hero_files_is_fine(self):
        from pipeline.build_dataset import build_all

        # Most heroes have no per-hero raw files at all.
        summary = build_all(self.raw_dir, self.out_dir)
        self.assertEqual(summary["heroCount"], 10)
        heroes = json.loads((self.out_dir / "heroes.json").read_text(encoding="utf-8"))
        self.assertEqual(heroes[3]["laneWinRates"], {})
        self.assertEqual(heroes[3]["roles"], ["fighter"])


if __name__ == "__main__":
    unittest.main()
