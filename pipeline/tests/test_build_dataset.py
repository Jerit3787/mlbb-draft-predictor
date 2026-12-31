import csv
import hashlib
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
    "Zetian",
    "Akai",
    "Baxia",
    "Fanny",
    "Zilong",
]
SIDE_A = HERO_NAMES[:5]
SIDE_B = HERO_NAMES[5:10]
BAN_HEROES = HERO_NAMES[10:]
LANE_TITLES = ["Roam", "Jungle", "Mid", "Gold", "Exp"]
CSV_COLUMNS = (
    ["league", "season", "page", "date", "game", "blue_team", "red_team", "length", "blue_win"]
    + [f"blue_h{i}" for i in range(1, 6)]
    + [f"red_h{i}" for i in range(1, 6)]
    + [f"blue_b{i}" for i in range(1, 6)]
    + [f"red_b{i}" for i in range(1, 6)]
)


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


def detail_body(skills, speciality):
    return {
        "code": 0,
        "data": {
            "records": [
                {
                    "data": {
                        "hero": {
                            "data": {
                                "name": "Fixture",
                                "speciality": speciality,
                                "heroskilllist": [{"skilllistid": 1, "skilllist": skills}],
                            }
                        }
                    }
                }
            ]
        },
    }


def skill(name, tags, desc):
    return {
        "skillname": name,
        "skilldesc": desc,
        "skilltag": [{"tagid": idx + 1, "tagname": tag} for idx, tag in enumerate(tags)],
    }


def timeline_body():
    return api_records(
        [
            {
                "data": {
                    "total_win_rate": 0.52,
                    "time_win_rate": [
                        {"time_min": 10, "time_max": 12, "win_rate": 0.45},
                        {"time_min": 12, "time_max": 14, "win_rate": 0.47},
                        {"time_min": 14, "time_max": 16, "win_rate": 0.50},
                        {"time_min": 16, "time_max": 18, "win_rate": 0.51},
                        {"time_min": 18, "time_max": 20, "win_rate": 0.53},
                        {"time_min": 20, "win_rate": 0.54},
                    ],
                }
            }
        ]
    )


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


def csv_row(
    *,
    league="Philippines",
    season="16",
    page="MPL/PH/S16/Regular",
    date="August 22, 2025 - 17:00",
    game="1",
    blue_team="AAA",
    red_team="BBB",
    length="15:00",
    blue_win="1",
    blue_heroes=None,
    red_heroes=None,
    blue_bans=None,
    red_bans=None,
):
    blue_heroes = blue_heroes or [h.lower() for h in SIDE_A]
    red_heroes = red_heroes or [h.lower() for h in SIDE_B]
    blue_bans = blue_bans or [h.lower() for h in BAN_HEROES]
    red_bans = red_bans or [h.lower() for h in BAN_HEROES]
    row = {
        "league": league,
        "season": season,
        "page": page,
        "date": date,
        "game": game,
        "blue_team": blue_team,
        "red_team": red_team,
        "length": length,
        "blue_win": blue_win,
    }
    for i in range(5):
        row[f"blue_h{i + 1}"] = blue_heroes[i]
        row[f"red_h{i + 1}"] = red_heroes[i]
        row[f"blue_b{i + 1}"] = blue_bans[i]
        row[f"red_b{i + 1}"] = red_bans[i]
    return row


def write_fixture_csv(path: Path):
    side_a = [h.lower() for h in SIDE_A]
    side_b = [h.lower() for h in SIDE_B]
    rows = [
        csv_row(),
        csv_row(
            date="August 23, 2025 - 17:00",
            game="2",
            blue_team="BBB",
            red_team="AAA",
            length="12:30",
            blue_win="0",
            blue_heroes=side_b,
            red_heroes=side_a,
        ),
        csv_row(
            league="Indonesia",
            season="17",
            page="MPL/ID/S17/Regular",
            date="September 6,2026 - 17:00",
            blue_team="CCC",
            red_team="DDD",
            length="bad",
            blue_win="1",
        ),
    ]
    conflict = csv_row(game="3")
    conflict["blue_b1"] = conflict["blue_h1"]
    rows.append(conflict)
    with path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=CSV_COLUMNS)
        writer.writeheader()
        writer.writerows(rows)
    return path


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

    write_raw(raw_dir, "hero_001_gold_timeline", timeline_body())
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
    write_raw(
        raw_dir,
        "hero_001_detail",
        detail_body(
            [
                skill("Moon Blessing", ["Buff"], "Gains attack speed."),
                skill(
                    "Arrow of Eclipse",
                    ["CC", "AOE"],
                    "Deals damage and <font color=\"fb1f1f\">immobilizing</font> them for 1.2s.",
                ),
                skill("Frost Shot", ["CC"], "Fires an arrow that slows enemies by 20%."),
            ],
            ["Finisher", "Damage"],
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
        self.csv_path = Path(self._tmp.name) / "fixture_drafts.csv"
        self.raw_dir.mkdir(parents=True)
        self.addCleanup(self._tmp.cleanup)
        write_fixture_tree(self.raw_dir)
        write_fixture_csv(self.csv_path)

    def test_summary_keeps_the_time_moonton_updated_the_rates(self):
        from pipeline.build_dataset import build_all

        write_raw(self.raw_dir, "rank_mythic", {**rank_body(), "sourceUpdatedAt": "2026-12-14T21:41:07Z"})
        summary = build_all(self.raw_dir, self.out_dir, external_csv=self.csv_path)
        self.assertEqual(summary["ratesUpdatedAt"], "2026-12-14T21:41:07Z")

    def test_build_all_writes_files_and_summary(self):
        from pipeline import config
        from pipeline.build_dataset import build_all

        summary = build_all(self.raw_dir, self.out_dir, external_csv=self.csv_path)
        expected_files = {
            "heroes.json",
            "meta.json",
            "builds.json",
            "build_catalog.json",
            "pro_games.json",
            "pro_hero_stats.json",
            "dataset_summary.json",
            "items.json",
            "counter_evidence.json",
        }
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
                "proData",
                "skippedGames",
                "unresolvedHeroes",
                "itemData",
            },
        )
        self.assertEqual(summary["snapshotDate"], "2026-12-15")
        self.assertEqual(summary["dataFetchedOldest"], "2026-12-15T00:00:00Z")
        self.assertEqual(summary["dataFetchedLatest"], "2026-12-15T00:00:00Z")
        self.assertEqual(summary["heroCount"], 15)
        self.assertEqual(summary["proGameCount"], 3)
        self.assertEqual(summary["proSeriesCount"], 3)
        self.assertEqual(summary["skippedGames"], 1)
        self.assertEqual(summary["unresolvedHeroes"], [])

        pro_data = summary["proData"]
        self.assertEqual(
            set(pro_data.keys()),
            {
                "source",
                "mirrorUrl",
                "license",
                "attribution",
                "seasons",
                "leagues",
                "games",
                "series",
                "sTierGames",
                "aTierGames",
                "tier1Games",
                "skippedRows",
                "skippedReasons",
                "unresolvedBanNames",
                "unresolvedPicks",
                "dateRange",
                "blueWinRate",
                "csvSha256",
                "csvRetrievedAt",
                "csvGames",
                "supplement",
            },
        )
        self.assertEqual(pro_data["source"], "Liquipedia Mobile Legends")
        self.assertEqual(pro_data["mirrorUrl"], config.LIQUIPEDIA_CSV_URL)
        self.assertEqual(pro_data["license"], "CC BY-SA 3.0")
        self.assertEqual(pro_data["attribution"], config.PRO_DATA_ATTRIBUTION)
        self.assertEqual(pro_data["seasons"], {"16": 2, "17": 1})
        self.assertEqual(pro_data["leagues"], {"Philippines": 2, "Indonesia": 1})
        self.assertEqual(pro_data["games"], 3)
        self.assertEqual(pro_data["series"], 3)
        self.assertEqual(pro_data["skippedRows"], 1)
        self.assertEqual(pro_data["skippedReasons"], {"pick_and_ban": 1})
        self.assertEqual(pro_data["unresolvedBanNames"], [])
        self.assertEqual(pro_data["unresolvedPicks"], [])
        self.assertEqual(pro_data["dateRange"], {"oldest": "2025-08-22", "latest": "2026-09-06"})
        self.assertAlmostEqual(pro_data["blueWinRate"], 2 / 3)
        self.assertEqual(pro_data["csvSha256"], hashlib.sha256(self.csv_path.read_bytes()).hexdigest())
        self.assertEqual(pro_data["csvRetrievedAt"], config.CSV_RETRIEVED_AT)
        self.assertEqual(pro_data["csvGames"], 3)
        self.assertIsNone(pro_data["supplement"])

        heroes = json.loads((self.out_dir / "heroes.json").read_text(encoding="utf-8"))
        self.assertEqual(len(heroes), 15)
        self.assertEqual(
            set(heroes[0].keys()),
            {
                "id",
                "name",
                "roles",
                "lanes",
                "laneWinRates",
                "portrait",
                "winRate",
                "pickRate",
                "banRate",
                "traits",
                "laneCurves",
                "pro",
                "itemAffinity",
            },
        )
        miya = heroes[0]
        self.assertEqual(miya["name"], "Miya")
        self.assertEqual(miya["laneWinRates"], {"gold": 0.52})
        self.assertEqual(miya["lanes"], ["roam", "jungle", "mid", "gold", "exp"])
        self.assertAlmostEqual(miya["winRate"], 0.501)
        self.assertEqual(set(miya["roles"]), {"marksman"})
        self.assertEqual(miya["traits"]["ccSkills"], 2)
        self.assertEqual(miya["traits"]["hardCcSkills"], 1)
        self.assertEqual(miya["traits"]["softCcSkills"], 1)
        self.assertEqual(miya["traits"]["hardCcTypes"], ["immobilize"])
        self.assertEqual(miya["traits"]["speciality"], ["Finisher", "Damage"])
        self.assertEqual(list(miya["laneCurves"].keys()), ["gold"])
        gold_curve = miya["laneCurves"]["gold"]
        self.assertEqual(len(gold_curve), 6)
        self.assertEqual(gold_curve[0], {"min": 10, "max": 12, "winRate": 0.45})
        self.assertEqual(gold_curve[-1], {"min": 20, "max": None, "winRate": 0.54})
        self.assertEqual(
            miya["pro"],
            {"picks": 3, "wins": 3, "winRate": 1.0, "pickRate": 1.0, "bans": 0, "banRate": 0.0, "presence": 1.0},
        )

        estes = heroes[1]
        self.assertEqual(estes["traits"]["ccSkills"], 0)
        self.assertEqual(estes["traits"]["hardCcTypes"], [])
        self.assertEqual(estes["traits"]["speciality"], [])
        self.assertEqual(estes["laneCurves"], {})

        akai = heroes[11]
        self.assertEqual(akai["name"], "Akai")
        self.assertEqual(akai["traits"]["hardCcSkills"], 0)
        self.assertEqual(akai["pro"]["picks"], 0)
        self.assertIsNone(akai["pro"]["winRate"])
        self.assertEqual(akai["pro"]["bans"], 3)
        self.assertAlmostEqual(akai["pro"]["banRate"], 1.0)
        self.assertAlmostEqual(akai["pro"]["presence"], 1.0)

        pro_stats = json.loads((self.out_dir / "pro_hero_stats.json").read_text(encoding="utf-8"))
        self.assertEqual(pro_stats["1"]["picks"], 3)
        self.assertEqual(pro_stats["6"]["wins"], 0)
        self.assertAlmostEqual(pro_stats["6"]["winRate"], 0.0)

        builds = json.loads((self.out_dir / "builds.json").read_text(encoding="utf-8"))
        self.assertIn("1", builds)
        self.assertIn("gold", builds["1"])
        self.assertEqual(builds["1"]["gold"]["items"][0]["name"], "Swift Boots")
        self.assertEqual(builds["1"]["gold"]["runes"], [{"id": "1211", "name": "Fatal"}])

        meta = json.loads((self.out_dir / "meta.json").read_text(encoding="utf-8"))
        self.assertEqual(set(meta.keys()), {"heroIds", "allyMatrix", "counterMatrix"})
        self.assertEqual(meta["heroIds"], list(range(1, 16)))
        self.assertEqual(len(meta["allyMatrix"]), 15)
        self.assertEqual(len(meta["allyMatrix"][0]), 15)
        r1 = 0.02 / (0.02 + 0.002)
        r2 = 0.08 / (0.08 + 0.002)
        expected_ally = ((0.02 + 0.04) / 2) * math.sqrt(r1 * r2)
        expected_counter = ((0.03 - (-0.01)) / 2) * math.sqrt(r1 * r2)
        self.assertAlmostEqual(meta["allyMatrix"][0][1], expected_ally)
        self.assertAlmostEqual(meta["counterMatrix"][0][1], expected_counter)
        self.assertAlmostEqual(meta["counterMatrix"][1][0], -expected_counter)

        games = json.loads((self.out_dir / "pro_games.json").read_text(encoding="utf-8"))
        self.assertEqual(len(games), 3)
        self.assertEqual(
            set(games[0].keys()),
            {
                "game_id",
                "source",
                "tier",
                "isTier1",
                "league",
                "season",
                "page",
                "date",
                "game_number",
                "blue_team",
                "red_team",
                "blue_heroes",
                "red_heroes",
                "blue_bans",
                "red_bans",
                "blue_win",
                "duration_seconds",
                "series_id",
            },
        )
        self.assertEqual(games[0]["blue_heroes"], SIDE_A)
        self.assertEqual(games[0]["red_heroes"], SIDE_B)
        self.assertEqual(games[0]["blue_bans"], BAN_HEROES)
        self.assertEqual(games[0]["red_bans"], BAN_HEROES)
        self.assertEqual(games[0]["blue_win"], 1)
        self.assertEqual(games[0]["duration_seconds"], 900)
        self.assertEqual(games[0]["date"], "2025-08-22")
        self.assertEqual(games[1]["blue_heroes"], SIDE_B)
        self.assertEqual(games[1]["red_heroes"], SIDE_A)
        self.assertEqual(games[1]["blue_win"], 0)
        self.assertEqual(games[2]["date"], "2026-09-06")
        self.assertIsNone(games[2]["duration_seconds"])

    def test_build_all_appends_tier1_supplement_for_training_only(self):
        from pipeline.build_dataset import build_all
        from pipeline.liquipedia_scrape import write_games_csv

        side_a = [h.lower() for h in SIDE_A]
        side_b = [h.lower() for h in SIDE_B]

        def scraped(tournament, page, date, series, game_number, blue, red, blue_win):
            return {
                "source": "liquipedia-scrape",
                "tournament": tournament,
                "tier": "S-Tier",
                "page": page,
                "date": date,
                "series_id": series,
                "game_number": game_number,
                "blue_team": "EEE",
                "red_team": "FFF",
                "blue_heroes": blue,
                "red_heroes": red,
                "blue_bans": [],
                "red_bans": [],
                "blue_win": blue_win,
                "duration_seconds": 700,
                "best_of": 3,
                "map_name": "",
                "source_url": "",
                "game_id": f"{series}:{game_number}",
            }

        rows = [
            scraped("MPL/Indonesia/Season 14", "MPL/Indonesia/Season 14/Playoffs", "2024-10-01", "s1", 1, side_a, side_b, 1),
            scraped("M6 World Championship", "M6 World Championship/Swiss Stage", "2024-12-05", "s2", 1, side_b, side_a, 0),
            # Women's event is outside the Pro (MPL) scope.
            scraped("MLBB Women's Invitational/2025", "MLBB Women's Invitational/2025/Group Stage", "2025-05-01", "s3", 1, side_a, side_b, 1),
            # Same date and lineups as the first vendored CSV row.
            scraped("MPL/Philippines/Season 16", "MPL/Philippines/Season 16/Regular Season", "2025-08-22", "s4", 1, side_a, side_b, 1),
        ]
        supplement_path = Path(self._tmp.name) / "scraped.csv"
        write_games_csv(rows, supplement_path)

        summary = build_all(
            self.raw_dir, self.out_dir, external_csv=self.csv_path, supplement_csv=supplement_path
        )
        self.assertEqual(summary["proGameCount"], 5)
        self.assertEqual(summary["proSeriesCount"], 5)
        pro_data = summary["proData"]
        self.assertEqual(pro_data["games"], 5)
        self.assertEqual(pro_data["csvGames"], 3)
        self.assertEqual(pro_data["leagues"], {"Philippines": 2, "Indonesia": 2, "M-Series": 1})
        self.assertEqual(pro_data["seasons"], {"16": 2, "17": 1, "14": 1})
        self.assertEqual(pro_data["dateRange"], {"oldest": "2024-10-01", "latest": "2026-09-06"})
        self.assertEqual(pro_data["supplement"]["games"], 2)
        self.assertEqual(
            pro_data["supplement"]["droppedReasons"], {"already_in_csv": 1, "out_of_scope": 1}
        )

        games = json.loads((self.out_dir / "pro_games.json").read_text(encoding="utf-8"))
        self.assertEqual(len(games), 5)
        added = games[3:]
        self.assertEqual([g["league"] for g in added], ["Indonesia", "M-Series"])
        self.assertEqual([g["season"] for g in added], [14, "M6"])
        self.assertEqual(added[0]["blue_heroes"], SIDE_A)
        self.assertEqual(added[1]["blue_win"], 0)

        # Hero pro presence still describes the vendored current-season CSV only.
        pro_stats = json.loads((self.out_dir / "pro_hero_stats.json").read_text(encoding="utf-8"))
        self.assertEqual(pro_stats["1"]["picks"], 3)

    def test_build_all_snapshot_date_comes_from_raw_fetch_times(self):
        from pipeline.build_dataset import build_all
        from pipeline.fetch import load_raw, write_raw as raw_write

        old_fetched = "2026-12-10T08:30:00Z"
        raw_write(
            self.raw_dir,
            "hero_001_gold_builds",
            path="/academy/heroes/1/builds",
            body=load_raw(self.raw_dir, "hero_001_gold_builds"),
            fetched_at=old_fetched,
        )
        summary = build_all(self.raw_dir, self.out_dir, external_csv=self.csv_path)
        self.assertEqual(summary["snapshotDate"], "2026-12-10")
        self.assertEqual(summary["dataFetchedOldest"], old_fetched)
        self.assertEqual(summary["dataFetchedLatest"], "2026-12-15T00:00:00Z")
        self.assertNotEqual(summary["snapshotDate"], summary["builtAt"][:10])

    def test_build_all_keeps_known_skill_tags_when_the_source_drops_them(self):
        from pipeline.build_dataset import build_all

        def miya():
            heroes = json.loads((self.out_dir / "heroes.json").read_text(encoding="utf-8"))
            return heroes[0]["traits"]

        build_all(self.raw_dir, self.out_dir, external_csv=self.csv_path)
        before = miya()
        self.assertEqual(before["ccSkills"], 2)
        path = self.raw_dir / "hero_001_detail.json"
        envelope = json.loads(path.read_text(encoding="utf-8"))
        for group in envelope["body"]["data"]["records"][0]["data"]["hero"]["data"]["heroskilllist"]:
            for entry in group["skilllist"]:
                entry["skilltag"] = []
        path.write_text(json.dumps(envelope), encoding="utf-8")
        for _ in range(2):  # and again the week after
            build_all(self.raw_dir, self.out_dir, external_csv=self.csv_path)
            self.assertEqual(miya(), before)

    def test_build_all_missing_optional_hero_files_is_fine(self):
        from pipeline.build_dataset import build_all

        summary = build_all(self.raw_dir, self.out_dir, external_csv=self.csv_path)
        self.assertEqual(summary["heroCount"], 15)
        heroes = json.loads((self.out_dir / "heroes.json").read_text(encoding="utf-8"))
        self.assertEqual(heroes[3]["laneWinRates"], {})
        self.assertEqual(heroes[3]["roles"], ["fighter"])
        self.assertEqual(heroes[3]["traits"]["ccSkills"], 0)
        self.assertEqual(heroes[3]["laneCurves"], {})


PHASE3 = Path(__file__).parent / "fixtures_phase3"


class BuildAllItemDataTests(unittest.TestCase):
    def setUp(self):
        import shutil

        self._tmp = tempfile.TemporaryDirectory()
        self.raw_dir = Path(self._tmp.name) / "raw"
        self.out_dir = Path(self._tmp.name) / "processed"
        self.csv_path = Path(self._tmp.name) / "fixture_drafts.csv"
        self.raw_dir.mkdir(parents=True)
        self.addCleanup(self._tmp.cleanup)
        write_fixture_tree(self.raw_dir)
        write_fixture_csv(self.csv_path)
        self.shutil = shutil

    def add_item_sources(self):
        for name, cache in (
            ("equipment_expanded.json", "extra_global_academy_equipment_expanded"),
            ("guides_hero_001.json", "extra_hero_001_academy_recommended"),
        ):
            body = json.loads((PHASE3 / name).read_text(encoding="utf-8"))
            write_raw(self.raw_dir, cache, body)
        for match_file in (PHASE3 / "raw").glob("*.json"):
            self.shutil.copy(match_file, self.raw_dir / match_file.name)

    def test_build_all_adds_item_data(self):
        from pipeline.build_dataset import build_all

        self.add_item_sources()
        summary = build_all(self.raw_dir, self.out_dir, external_csv=self.csv_path)
        items = json.loads((self.out_dir / "items.json").read_text(encoding="utf-8"))
        tags = {tag for item in items.values() for tag in item["tags"]}
        self.assertTrue({"antiHeal", "magicDefense", "antiAttackSpeed", "antiCrit"} <= tags)
        heroes = json.loads((self.out_dir / "heroes.json").read_text(encoding="utf-8"))
        miya = heroes[0]
        self.assertGreater(miya["itemAffinity"]["builds"], 0)
        self.assertIn("gold", miya["itemAffinity"]["byLane"])
        self.assertIn(miya["traits"]["damageType"], {"physical", "magic", "mixed"})
        self.assertEqual(set(miya["traits"]["skillTags"]), {"heal", "shield", "burst", "mobility"})
        evidence = json.loads((self.out_dir / "counter_evidence.json").read_text(encoding="utf-8"))
        self.assertEqual(evidence["games"], 2)
        self.assertEqual(
            summary["itemData"],
            {
                "items": len(items),
                "guideBuilds": 11,
                "proGames": 2,
                "proGamesWithWinner": 1,
                "unmatchedHeroRows": summary["itemData"]["unmatchedHeroRows"],
            },
        )
        # Item sources never move the snapshot (their fetchedAt is ignored).
        self.assertEqual(summary["dataFetchedOldest"], "2026-12-15T00:00:00Z")
        self.assertEqual(summary["snapshotDate"], "2026-12-15")

    def test_build_all_without_item_sources(self):
        from pipeline.build_dataset import build_all

        summary = build_all(self.raw_dir, self.out_dir, external_csv=self.csv_path)
        self.assertEqual(json.loads((self.out_dir / "items.json").read_text(encoding="utf-8")), {})
        evidence = json.loads((self.out_dir / "counter_evidence.json").read_text(encoding="utf-8"))
        self.assertEqual(evidence["games"], 0)
        self.assertEqual(evidence["threats"], {"marksman": {}, "twoMarksmen": {}, "magic": {}})
        heroes = json.loads((self.out_dir / "heroes.json").read_text(encoding="utf-8"))
        self.assertEqual(heroes[0]["itemAffinity"], {"builds": 0, "items": {}, "byLane": {}})
        self.assertEqual(summary["itemData"]["items"], 0)
        self.assertEqual(summary["itemData"]["proGames"], 0)


class BuildAllSaSupplementTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.raw_dir = Path(self._tmp.name) / "raw"
        self.out_dir = Path(self._tmp.name) / "processed"
        self.csv_path = Path(self._tmp.name) / "fixture_drafts.csv"
        self.raw_dir.mkdir(parents=True)
        self.addCleanup(self._tmp.cleanup)
        write_fixture_tree(self.raw_dir)
        write_fixture_csv(self.csv_path)

    def test_build_all_with_sa_supplement_csvs_records_tiers_and_preserves_hero_pro_scope(self):
        from pipeline.build_dataset import build_all
        from pipeline.liquipedia_scrape import write_games_csv

        s_csv = Path(self._tmp.name) / "s_tier.csv"
        a_csv = Path(self._tmp.name) / "a_tier.csv"
        alt_blue = HERO_NAMES[10:15]
        write_games_csv(
            [
                {
                    "source": "liquipedia-scrape",
                    "tournament": "MSC/2025",
                    "tier": "S-Tier",
                    "page": "MSC/2025/Group Stage",
                    "date": "2025-07-10",
                    "series_id": "msc-1",
                    "game_number": 1,
                    "blue_team": "T1",
                    "red_team": "T2",
                    "blue_heroes": alt_blue,
                    "red_heroes": SIDE_B,
                    "blue_bans": [],
                    "red_bans": [],
                    "blue_win": 1,
                    "duration_seconds": 900,
                    "best_of": 3,
                    "map_name": "",
                    "source_url": "",
                    "game_id": "msc-1:1",
                }
            ],
            s_csv,
        )
        write_games_csv(
            [
                {
                    "source": "liquipedia-scrape",
                    "tournament": "ESL Snapdragon/Season 6",
                    "tier": "A-Tier",
                    "page": "ESL/S6",
                    "date": "2025-08-12",
                    "series_id": "esl-1",
                    "game_number": 1,
                    "blue_team": "T3",
                    "red_team": "T4",
                    "blue_heroes": SIDE_A,
                    "red_heroes": alt_blue,
                    "blue_bans": [],
                    "red_bans": [],
                    "blue_win": 0,
                    "duration_seconds": 800,
                    "best_of": 3,
                    "map_name": "",
                    "source_url": "",
                    "game_id": "esl-1:1",
                }
            ],
            a_csv,
        )

        mpl_drafts_csv = Path(self._tmp.name) / "mpl-drafts.csv"
        with mpl_drafts_csv.open("w", newline="", encoding="utf-8-sig") as handle:
            writer = csv.DictWriter(
                handle, fieldnames=["match_id", "game_no", "hero_name", "pick_slot"]
            )
            writer.writeheader()
            for g in range(1, 4):
                writer.writerow({"match_id": "900", "game_no": str(g), "hero_name": "Miya", "pick_slot": "5"})
            for g in range(4, 6):
                writer.writerow({"match_id": "900", "game_no": str(g), "hero_name": "Miya", "pick_slot": "2"})

        summary = build_all(
            self.raw_dir,
            self.out_dir,
            external_csv=self.csv_path,
            sa_supplement_csvs=[("S", s_csv), ("A", a_csv)],
            mpl_id_drafts_csv=mpl_drafts_csv,
        )
        pro_data = summary["proData"]
        self.assertEqual(pro_data["csvGames"], 3)
        self.assertEqual(pro_data["sTierGames"], 4)
        self.assertEqual(pro_data["aTierGames"], 1)
        self.assertEqual(pro_data["tier1Games"], 4)
        self.assertEqual(pro_data["games"], 5)
        self.assertIn("A-Tier", pro_data["leagues"])
        # Non-MPL string year seasons must NOT pollute MPL integer season keys
        self.assertNotIn("2025", pro_data["seasons"])
        self.assertEqual(summary["proIntel"]["laneSplits"]["games"], 5)
        self.assertEqual(summary["proIntel"]["laneSplits"]["heroesCovered"], 1)

        pro_games = json.loads((self.out_dir / "pro_games.json").read_text(encoding="utf-8"))
        self.assertEqual(len(pro_games), 5)
        self.assertEqual(sum(1 for g in pro_games if g.get("tier") == "S"), 4)
        self.assertEqual(sum(1 for g in pro_games if g.get("tier") == "A"), 1)
        self.assertEqual(sum(1 for g in pro_games if g.get("isTier1")), 4)

        # Hero pro stats stay scoped to the base MPL CSV (Zetian/Akai/Baxia/Fanny/Zilong have 0 picks in base CSV)
        heroes = json.loads((self.out_dir / "heroes.json").read_text(encoding="utf-8"))
        zetian = next(h for h in heroes if h["name"] == "Zetian")
        self.assertEqual(zetian["pro"]["picks"], 0)
        miya = next(h for h in heroes if h["name"] == "Miya")
        self.assertEqual(miya["proLanes"]["games"], 5)
        self.assertEqual(miya["proLanes"]["lanes"][0]["lane"], "gold")

    def test_build_all_attaches_profile_combos_and_preserves_snapshot_date(self):
        from pipeline.build_dataset import build_all

        detail = detail_body([skill("Moon Arrow", ["Buff"], "Physical Damage.")], ["Finisher"])
        hero_inner = detail["data"]["records"][0]["data"]["hero"]["data"]
        hero_inner["abilityshow"] = ["10", "70", "40", "10"]
        hero_inner["recommendlevel"] = ["3", "1", "2"]
        hero_inner["heroskilllist"] = [
            {
                "skilllist": [
                    {"skillid": 140, "skillname": "Moon Blessing", "skilldesc": "", "skilltag": []},
                    {"skillid": 110, "skillname": "Moon Arrow", "skilldesc": "", "skilltag": []},
                    {"skillid": 120, "skillname": "Arrow of Eclipse", "skilldesc": "", "skilltag": []},
                    {"skillid": 130, "skillname": "Hidden Moonlight", "skilldesc": "", "skilltag": []},
                ]
            }
        ]
        write_raw(self.raw_dir, "hero_001_detail", detail)
        combos_payload = {
            "code": 0,
            "data": {
                "records": [
                    {
                        "data": {
                            "title": "LANING COMBOS",
                            "skill_id": [{"data": {"skillid": 120}}, {"data": {"skillid": 110}}, {"data": {"skillid": 100}}],
                            "desc": "Poke and clear.",
                        }
                    }
                ]
            },
        }
        # Older fetchedAt on extra_hero_001_skill_combos must NOT shift snapshotDate
        from pipeline.fetch import write_raw as write_raw_envelope

        write_raw_envelope(
            self.raw_dir,
            "extra_hero_001_skill_combos",
            path="/heroes/1/skill-combos",
            body=combos_payload,
            fetched_at="2025-01-01T00:00:00Z",
        )
        summary = build_all(self.raw_dir, self.out_dir, external_csv=self.csv_path)
        self.assertEqual(summary["snapshotDate"], "2026-12-15")
        heroes = json.loads((self.out_dir / "heroes.json").read_text(encoding="utf-8"))
        miya = next(h for h in heroes if h["name"] == "Miya")
        self.assertEqual(miya["profile"], {"ratings": [10, 70, 40, 10], "skillOrder": ["Ult", "S1", "S2"]})
        self.assertEqual(
            miya["combos"],
            [
                {
                    "title": "Laning",
                    "steps": [["S2", "Arrow of Eclipse"], ["S1", "Moon Arrow"], ["BA"]],
                    "desc": "Poke and clear.",
                }
            ],
        )

    def test_build_all_exports_multi_build_alts_and_deduplicates_build_catalog(self):
        from pipeline.build_dataset import build_all

        # Give Miya gold 2 distinct builds; include item 3005 in expanded items so catalog deduplicates it
        alt_entry = build_entry()
        alt_entry["build_pick_rate"] = 0.12
        alt_entry["build_win_rate"] = 0.58
        alt_entry["equipid"] = [3005, 3006]
        write_raw(
            self.raw_dir,
            "equipment",
            api_records(
                [
                    {"data": {"equipid": 3005, "equipname": "Swift Boots", "equipicon": "swift.png"}},
                    {"data": {"equipid": 3006, "equipname": "Warrior Boots", "equipicon": "warrior.png"}},
                ]
            ),
        )
        write_raw(
            self.raw_dir,
            "hero_001_gold_builds",
            api_records([{"data": {"build": [build_entry(), alt_entry]}}]),
        )
        expanded = json.loads((PHASE3 / "equipment_expanded.json").read_text(encoding="utf-8"))
        # Inject 3005 into expanded equipment so items.json contains 3005, leaving only 3006 in buildCatalog.items
        expanded["data"]["records"].append(
            {"data": {"equipid": 3005, "equipname": "Swift Boots", "equipicon": "swift.png", "equips": ""}}
        )
        write_raw(self.raw_dir, "extra_global_academy_equipment_expanded", expanded)

        build_all(self.raw_dir, self.out_dir, external_csv=self.csv_path)
        builds = json.loads((self.out_dir / "builds.json").read_text(encoding="utf-8"))
        catalog = json.loads((self.out_dir / "build_catalog.json").read_text(encoding="utf-8"))
        self.assertEqual(len(builds["1"]["gold"]["alts"]), 1)
        self.assertNotIn("3005", catalog["items"])
        self.assertIn("3006", catalog["items"])
        self.assertEqual(catalog["runes"]["1211"], "Fatal")


if __name__ == "__main__":
    unittest.main()
