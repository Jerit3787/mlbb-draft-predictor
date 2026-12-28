import copy
import json
import tempfile
import unittest
from datetime import date
from pathlib import Path

FIXTURES = Path(__file__).parent / "fixtures_phase3"
ID_MATCH = "extra_esports_id_match_1041"
PH_MATCH = "extra_esports_ph_match_apbr-omg-20261009"


def fixture(name):
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


def record(day="2026-10-01", games=1, items=2):
    side = {"win": True, "players": [["Miya", [str(3000 + i) for i in range(items)]]]}
    return {"date": day, "games": [{"n": n + 1, "teams": [side, {**side, "win": False}]} for n in range(games)]}


class CompactTests(unittest.TestCase):
    def test_matches_from_raw_keeps_names_items_winner_and_date(self):
        from pipeline.pro_item_archive import matches_from_raw

        matches = matches_from_raw(FIXTURES / "raw")
        self.assertEqual(set(matches), {ID_MATCH, PH_MATCH})
        self.assertEqual(matches[ID_MATCH]["date"], "2026-08-16")
        self.assertEqual(matches[PH_MATCH]["date"], "2026-10-09")
        body = fixture(f"raw/{ID_MATCH}.json")["body"]
        raw_team = body["games"][0]["teams"][0]
        team = matches[ID_MATCH]["games"][0]["teams"][0]
        self.assertIs(team["win"], raw_team["winner"])
        self.assertEqual(
            team["players"],
            [[p["hero"]["name"], [str(i["id"]) for i in p["items"]]] for p in raw_team["players"]],
        )
        self.assertNotIn("http", json.dumps(matches))  # signed image URLs never reach the archive

    def test_matches_without_games_are_not_archived(self):
        from pipeline.pro_item_archive import matches_from_raw

        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp) / f"{ID_MATCH}.json").write_text(json.dumps({"body": {"games": []}}), encoding="utf-8")
            self.assertEqual(matches_from_raw(tmp), {})
        self.assertEqual(matches_from_raw(FIXTURES / "does-not-exist"), {})


class MergeTests(unittest.TestCase):
    def test_merge_never_removes_and_only_accepts_fuller_copies(self):
        from pipeline.pro_item_archive import merge_matches

        old = {"gone": record(), "same": record(games=2)}
        before = copy.deepcopy(old)
        merged = merge_matches(old, {"same": record(games=3), "new": record()})
        self.assertEqual(set(merged), {"gone", "same", "new"})
        self.assertEqual(len(merged["same"]["games"]), 3)
        self.assertEqual(old, before)
        self.assertEqual(len(merge_matches(old, {"same": record(games=1, items=6)})["same"]["games"]), 2)
        self.assertEqual(merge_matches(old, {"same": record(games=2, items=0)})["same"], old["same"])
        self.assertEqual(
            merge_matches(old, {"same": record(games=2, items=6)})["same"], record(games=2, items=6)
        )

    def test_merge_keeps_a_known_date(self):
        from pipeline.pro_item_archive import merge_matches

        merged = merge_matches({"m": record(day="2026-10-01")}, {"m": record(day=None, items=6)})
        self.assertEqual(merged["m"]["date"], "2026-10-01")
        self.assertEqual(len(merged["m"]["games"][0]["teams"][0]["players"][0][1]), 6)

    def test_match_settles_after_14_days(self):
        from pipeline.pro_item_archive import is_settled

        self.assertFalse(is_settled(record(day="2026-10-02"), date(2026, 10, 15)))  # 13 days
        self.assertTrue(is_settled(record(day="2026-10-01"), date(2026, 10, 15)))  # 14 days
        self.assertFalse(is_settled(record(day=None), date(2026, 10, 15)))
        self.assertFalse(is_settled(record(day="soon"), date(2026, 10, 15)))


class ArchiveFileTests(unittest.TestCase):
    def test_update_archive_accumulates_and_is_stable(self):
        from pipeline.pro_item_archive import load_archive, save_archive, update_archive

        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "archive.json"
            self.assertEqual(load_archive(path), {})
            save_archive(path, {"extra_esports_id_match_0001": record()})
            self.assertEqual(update_archive(FIXTURES / "raw", path), {"matches": 3, "games": 3, "added": 2})
            first = path.read_bytes()
            self.assertEqual(update_archive(FIXTURES / "raw", path)["added"], 0)
            self.assertEqual(path.read_bytes(), first)

    def test_rows_from_archive_equal_rows_from_raw(self):
        from pipeline.item_insights import base_item_map, load_pro_item_rows, parse_items
        from pipeline.pro_item_archive import update_archive

        body = fixture("equipment_expanded.json")
        args = (fixture("heroes.json"), parse_items(body), base_item_map(body))
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "archive.json"
            update_archive(FIXTURES / "raw", path)
            from_raw = load_pro_item_rows(FIXTURES / "raw", *args)
            from_archive = load_pro_item_rows(Path(tmp) / "empty", *args, archive_path=path)
            both = load_pro_item_rows(FIXTURES / "raw", *args, archive_path=path)
        self.assertEqual(len(from_raw["rows"]), 20)
        self.assertEqual(from_archive, from_raw)
        self.assertEqual(both, from_raw)


if __name__ == "__main__":
    unittest.main()
