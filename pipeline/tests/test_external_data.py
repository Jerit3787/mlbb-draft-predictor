import hashlib
import json
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


class SourceManifestTests(unittest.TestCase):
    def test_all_declared_sources_exist_and_match_hashes(self):
        from pipeline.external_data import verify_sources

        verified = verify_sources(ROOT / "data" / "external" / "source_files.json", ROOT / "data" / "external")
        self.assertGreaterEqual(len(verified), 30)
        for item in verified:
            self.assertTrue(item["exists"], item["path"])
            self.assertEqual(item["actualSha256"], item["sha256"], item["path"])
            self.assertEqual(item["bytes"], item["actualBytes"], item["path"])


class ExternalCatalogTests(unittest.TestCase):
    def test_rone_catalog_reports_every_operation(self):
        from pipeline.external_data import build_rone_catalog

        catalog = build_rone_catalog(ROOT / "data" / "external" / "rone_openapi.json")
        self.assertEqual(catalog["summary"]["paths"], 93)
        self.assertEqual(catalog["summary"]["operations"], 94)
        self.assertEqual(catalog["summary"]["getOperations"], 88)
        self.assertEqual(catalog["summary"]["postOperations"], 6)
        self.assertEqual(catalog["summary"]["publicGetOperations"], 79)
        self.assertGreaterEqual(catalog["summary"]["usedOperations"], 10)
        self.assertGreaterEqual(len(catalog["publicGetOperations"]), 79)
        used = [op for op in catalog["operations"] if op["usedByApp"]]
        self.assertTrue(any(op["path"] == "/api/heroes/{hero_identifier}/stats" for op in catalog["operations"]))
        self.assertTrue(used)
        self.assertTrue(all(op["usedByApp"] for op in used))
        # Not all public hero endpoints are currently consumed; the catalog must expose the gap.
        unused_public = [
            op["path"] for op in catalog["operations"] if op["public"] and not op["usedByApp"]
        ]
        self.assertIn("/api/heroes/{hero_identifier}/stats", unused_public)

    def test_rone_endpoint_coverage_classifies_every_public_get(self):
        from pipeline.external_data import build_rone_catalog, build_rone_endpoint_coverage

        catalog = build_rone_catalog(ROOT / "data" / "external" / "rone_openapi.json")
        coverage = build_rone_endpoint_coverage(catalog)
        summary = coverage["summary"]
        self.assertEqual(summary["operations"], 94)
        self.assertEqual(summary["publicGet"], 79)
        self.assertEqual(summary["publicGetGaps"], 0)
        self.assertEqual(
            summary["publicGetApp"]
            + summary["publicGetExpandedOnly"]
            + summary["publicGetUpstreamUnavailable"]
            + summary["publicGetMirrorNotFetched"]
            + summary["publicGetUtilityNotFetched"],
            79,
        )
        by_path = {op["path"]: op for op in coverage["operations"]}
        self.assertEqual(
            by_path["/api/academy/heroes/ratings/{subject}"]["coverageStatus"],
            "upstream-unavailable",
        )
        self.assertTrue(by_path["/api/esports/kh/players/{player_id}"]["expandedCollector"])

    def test_overlap_report_deduplicates_scraped_sources(self):
        from pipeline.external_data import build_liquipedia_overlap_report

        def game(heroes, win=1):
            return {
                "date": "2025-01-01",
                "blue_heroes": list(heroes),
                "red_heroes": list(reversed(heroes)),
                "blue_win": win,
            }

        a, b, c = game("abcde"), game("abcdf"), game("abcdg")
        historical = [a]
        current = [game("fghij")]
        report = build_liquipedia_overlap_report(
            [("s1", [a, b]), ("s2", [b, c])],
            historical,
            current,
        )
        summary = report["summary"]
        self.assertEqual(summary["scrapedGames"], 4)
        self.assertEqual(summary["scrapedUniqueKeys"], 3)
        self.assertEqual(summary["scrapedOverlapHistorical"], 1)
        self.assertEqual(summary["scrapedOverlapCurrent"], 0)
        self.assertEqual(summary["scrapedNewUniqueGames"], 2)
        self.assertEqual(summary["deduplicatedCombinedGames"], 4)
        self.assertEqual(report["sourceReports"][1]["overlapPriorScraped"], 1)

    def test_mpl_id_s18_tables_are_complete(self):
        from pipeline.external_data import build_mpl_summary

        summary = build_mpl_summary(ROOT / "data" / "external" / "mpl_id_s18")
        self.assertEqual(summary["season"], 18)
        self.assertEqual(summary["source"], "https://id-mpl.com")
        self.assertEqual(summary["license"], "CC BY 4.0")
        self.assertEqual(len(summary["tables"]), 21)
        self.assertEqual(summary["rows"]["games"], 215)
        self.assertEqual(summary["rows"]["drafts"], 2150)
        self.assertEqual(summary["rows"]["players"], 91)
        self.assertGreaterEqual(summary["totalRows"], 12000)

    def test_mpl_my_tables_are_complete(self):
        from pipeline.external_data import build_mpl_my_summary

        summary = build_mpl_my_summary(ROOT / "data" / "external" / "mpl_my")
        self.assertEqual(summary["series"], 181)
        self.assertEqual(summary["games"], 438)
        self.assertEqual(summary["playerRows"], 4380)
        self.assertEqual(summary["teams"], 15)
        self.assertEqual(summary["dateRange"]["oldest"], "2025-09-13")
        self.assertEqual(summary["dateRange"]["latest"], "2026-11-1")

    def test_mlbb_static_schema_counts(self):
        from pipeline.external_data import build_mlbb_api_summary

        summary = build_mlbb_api_summary(ROOT / "data" / "external" / "mlbb_api")
        self.assertEqual(summary["heroes"], 134)
        self.assertEqual(summary["items"], 89)
        self.assertEqual(summary["emblems"], 7)
        self.assertEqual(summary["talents"], 26)
        self.assertIn("MIT", summary["license"])

    def test_build_external_writes_historical_and_catalog_files(self):
        from pipeline.external_data import build_external_data

        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            summary = build_external_data(
                external_dir=ROOT / "data" / "external",
                processed_dir=ROOT / "data" / "processed",
                output_dir=out,
            )
            self.assertEqual(summary["historical"]["games"], 13611)
            self.assertEqual(summary["historical"]["tournaments"], 178)
            self.assertEqual(summary["coverage"]["liquipediaTournamentCatalog"], 1504)
            self.assertEqual(summary["coverage"]["liquipediaTournamentCatalogByTier"], {"A": 306, "B": 617, "C": 528, "S": 53})
            self.assertIn("coverage", summary)
            self.assertGreaterEqual(summary["coverage"]["externalDatasets"], 4)
            self.assertEqual(summary["coverage"]["liquipediaTournamentCoverage"]["byTier"]["S"]["unscrapedTitles"], 0)
            self.assertEqual(summary["coverage"]["liquipediaTournamentCoverage"]["byTier"]["A"]["unscrapedTitles"], 0)
            self.assertGreaterEqual(summary["coverage"]["additionalScrapedGames"], 1137)
            overlap = summary["coverage"]["combinedProOverlap"]
            self.assertEqual(summary["coverage"]["combinedProGames"], overlap["deduplicatedCombinedGames"])
            self.assertGreaterEqual(overlap["scrapedOverlapCurrent"], 4326)
            self.assertGreaterEqual(overlap["scrapedOverlapHistorical"], 8743)
            self.assertGreaterEqual(summary["coverage"]["combinedProGames"], 29160)
            for name in (
                "historical_games.json",
                "historical_hero_stats.json",
                "historical_team_stats.json",
                "historical_tournaments.json",
                "historical_hero_info.json",
                "historical_summary.json",
                "external_data_summary.json",
                "rone_endpoint_catalog.json",
                "rone_endpoint_coverage.json",
                "liquipedia_overlap_report.json",
                "mpl_id_s18_summary.json",
                "mlbb_api_summary.json",
                "mpl_my_summary.json",
            ):
                self.assertTrue((out / name).is_file(), name)
            games = json.loads((out / "historical_games.json").read_text(encoding="utf-8"))
            self.assertEqual(len(games), 13611)
            stats = json.loads((out / "historical_hero_stats.json").read_text(encoding="utf-8"))
            heroes = json.loads((ROOT / "data" / "processed" / "heroes.json").read_text(encoding="utf-8"))
            self.assertEqual(len(stats), len(heroes))
            self.assertEqual(sum(v["picks"] for v in stats.values()), 136110)


if __name__ == "__main__":
    unittest.main()
