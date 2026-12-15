import json
import tempfile
import unittest
from pathlib import Path

from pipeline import config
from pipeline.fetch import write_raw


class RoneExpandParsingTests(unittest.TestCase):
    def test_walk_ids_finds_nested_match_and_team_ids(self):
        from pipeline.rone_expand import _walk_ids

        found = set()
        _walk_ids(
            {
                "weeks": [
                    {
                        "days": [
                            {
                                "matches": [
                                    {"match_id": "1036", "team1": {"team_id": "ae"}},
                                    {"match_id": "1037", "team2": {"team_id": "btr"}},
                                ]
                            }
                        ]
                    }
                ]
            },
            {"match_id", "matchId", "match_slug"},
            found,
        )
        self.assertEqual(found, {"1036", "1037"})
        teams = set()
        _walk_ids({"teams": [{"team_id": "ae"}, {"team_id": "btr"}]}, {"team_id"}, teams)
        self.assertEqual(teams, {"ae", "btr"})

    def test_summarize_expanded_compacts_hero_and_global_cache(self):
        from pipeline.rone_expand import summarize_expanded

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            raw = root / "raw"
            processed = root / "processed"
            processed.mkdir()
            (processed / "heroes.json").write_text(
                json.dumps([{"id": 1, "name": "Miya"}]),
                encoding="utf-8",
            )
            original_processed = config.DATA_PROCESSED
            config.DATA_PROCESSED = processed
            try:
                write_raw(
                    raw,
                    "extra_hero_001_stats",
                    path="/heroes/1/stats",
                    body={"data": {"records": [{"data": {"win_rate": 0.51}}]}},
                    fetched_at="2026-12-15T00:00:00Z",
                )
                write_raw(
                    raw,
                    "extra_hero_001_trends",
                    path="/heroes/1/trends",
                    body={"data": {"records": [{"data": {"win_rate": [{"date": "2026-12-15"}]}}]}},
                    fetched_at="2026-12-15T00:00:00Z",
                )
                write_raw(
                    raw,
                    "extra_global_academy_meta_version",
                    path="/academy/meta/version",
                    body={"data": {"records": [{"data": {"game_version": "2.1.18"}}]}},
                    fetched_at="2026-12-15T00:00:00Z",
                )
                summary = summarize_expanded(raw, root / "out")
            finally:
                config.DATA_PROCESSED = original_processed
            self.assertEqual(summary["counts"]["heroes"], 1)
            hero = summary["heroes"]["1"]
            self.assertEqual(hero["name"], "Miya")
            self.assertEqual(hero["stats"], {"win_rate": 0.51})
            self.assertEqual(hero["trends"], [{"date": "2026-12-15"}])
            self.assertIn("academy_meta_version", summary["global"])
            self.assertEqual(
                summary["global"]["academy_meta_version"]["versions"],
                ["2.1.18"],
            )
            self.assertTrue((root / "out" / "rone_extras_summary.json").is_file())

    def test_scoped_league_fetch_and_budget_defer(self):
        from pipeline.rone_expand import fetch_expanded

        class FakeClient:
            def __init__(self):
                self.paths = []

            def get_json(self, path, params=None, *, cache_name, force=False):
                self.paths.append(path)
                if path.endswith("/schedule"):
                    return {"weeks": [{"days": [{"matches": [
                        {"match_id": None, "status": "finished"},
                        {"match_id": "m1", "status": "finished"},
                        {"match_id": "m2", "status": "scheduled"},
                    ]}]}]}
                if path.endswith("/teams"):
                    return {"teams": [{"team_id": "t1"}]}
                if path.endswith("/teams/t1"):
                    return {"players": [{"player_id": "p1"}]}
                if path.endswith("/matches/m1"):
                    return {"match_id": "m1", "games": []}
                return {}

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            processed = root / "processed"
            processed.mkdir()
            original_processed = config.DATA_PROCESSED
            config.DATA_PROCESSED = processed
            try:
                client = FakeClient()
                summary = fetch_expanded(
                    raw_dir=root / "raw",
                    client=client,
                    scope="esports",
                    league_filter="kh",
                    max_fetches=4,
                )
            finally:
                config.DATA_PROCESSED = original_processed
            self.assertTrue(all(path.startswith("/esports/kh/") for path in client.paths))
            self.assertNotIn("/esports/kh/matches/m2", client.paths)
            self.assertEqual(summary["counts"]["fetched"], 4)
            self.assertEqual(summary["counts"]["deferred"], summary["counts"]["planned"] - 4)
            self.assertTrue((processed / "rone_extra_fetch_summary.json").is_file())


if __name__ == "__main__":
    unittest.main()
