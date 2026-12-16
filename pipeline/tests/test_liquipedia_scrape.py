import csv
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
            "Phoveus",
            "Yu Zhong",
            "Hayabusa",
            "Pharsa",
            "Brody",
            "Baxia",
            "Grock",
            "Uranus",
            "Esmeralda",
            "Claude",
            "Moskov",
            "Gatotkaca",
            "Lunox",
            "Sora",
            "Karrie",
            "Lapu-Lapu",
            "Akai",
            "Fanny",
            "Zilong",
            "Aamon",
            "Yi Sun-shin",
            "Yve",
            "Harith",
            "Kalea",
        ]
    )
]

FIXTURE = """{{Matchlist|title=Test Matches
|M1={{Match
 |bestof=3
 |opponent1={{TeamOpponent|Alpha}}
 |opponent2={{TeamOpponent|Beta}}
 |date=Jan 3,2026 - 14:00 {{Abbr/ICT}}
 |map1={{Map|team1side=red |team2side=blue |length=10:34 |winner=1 |mapmode=Flying Cloud
   |t1h1=phoveus |t1h2=yi sun-shin |t1h3=yve |t1h4=harith |t1h5=kalea
   |t2h1=yu zhong |t2h2=hayabusa |t2h3=pharsa |t2h4=brody |t2h5=baxia <!-- Hero bans -->
   |t1b1=grock |t1b2=uranus |t1b3=esmeralda |t1b4=claude |t1b5=moskov
   |t2b1=gatotkaca |t2b2=lunox |t2b3=sora |t2b4=karrie |t2b5=lapu-lapu
 }}
 |map2={{Map|finished=skip}}
}}
|M2={{Match
 |opponent1={{TeamOpponent|Alpha}}
 |opponent2={{TeamOpponent|Beta}}
 |date=January 4, 2026 - 18:00 {{Abbr/ICT}}
 |map1={{Map|team1side=blue |team2side=red |length=12:00 |winner=2 |mapmode=Broken Walls
   |t1h1=miya |t1h2=estes |t1h3=tigreal |t1h4=ling |t1h5=lylia
   |t2h1=claude |t2h2=mathilda |t2h3=atlas |t2h4=nolan |t2h5=novaria
   |t1b1=akai |t1b2=baxia |t1b3=fanny |t1b4=zilong |t1b5=aamon
   |t2b1=akai |t2b2=baxia |t2b3=fanny |t2b4=zilong |t2b5=aamon
 }}
}}
"""


class WikitextParserTests(unittest.TestCase):
    def test_parses_blue_side_and_winner_for_each_map(self):
        from pipeline.liquipedia_scrape import parse_wikitext_page

        games = parse_wikitext_page(FIXTURE, "Test Page", tournament="Test Tournament", tier="S")
        self.assertEqual(len(games), 2)
        first, second = games
        self.assertEqual(first["date"], "2026-01-03")
        self.assertEqual(first["blue_team"], "Beta")
        self.assertEqual(first["red_team"], "Alpha")
        self.assertEqual(first["blue_win"], 0)
        self.assertEqual(first["blue_heroes"], ["yu zhong", "hayabusa", "pharsa", "brody", "baxia"])
        self.assertEqual(first["red_heroes"][0], "phoveus")
        self.assertEqual(first["blue_bans"][0], "gatotkaca")
        self.assertEqual(first["red_bans"][0], "grock")
        self.assertEqual(first["duration_seconds"], 634)
        self.assertEqual(first["map_name"], "Flying Cloud")

        self.assertEqual(second["date"], "2026-01-04")
        self.assertEqual(second["blue_team"], "Alpha")
        self.assertEqual(second["red_team"], "Beta")
        self.assertEqual(second["blue_win"], 0)
        self.assertEqual(second["blue_heroes"], ["miya", "estes", "tigreal", "ling", "lylia"])
        self.assertEqual(second["game_number"], 1)

    def test_skips_unfinished_or_incomplete_maps(self):
        from pipeline.liquipedia_scrape import parse_wikitext_page

        incomplete = FIXTURE.replace(
            "|t2h1=yu zhong |t2h2=hayabusa |t2h3=pharsa |t2h4=brody |t2h5=baxia",
            "|t2h1=yu zhong |t2h2=hayabusa |t2h3=pharsa |t2h4=brody",
        )
        games = parse_wikitext_page(incomplete, "Test Page", tournament="Test Tournament")
        self.assertEqual(len(games), 1)
        self.assertEqual(games[0]["date"], "2026-01-04")

    def test_scraped_csv_loader_canonicalizes_and_validates(self):
        from pipeline.liquipedia_scrape import (
            load_scraped_games,
            parse_wikitext_page,
            write_games_csv,
        )

        games = parse_wikitext_page(FIXTURE, "Test Page", tournament="Test Tournament", tier="S")
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "games.csv"
            write_games_csv(games, path)
            result = load_scraped_games(path, HEROES)
        self.assertEqual(result["summary"]["games"], 2)
        self.assertEqual(result["games"][0]["blue_heroes"], ["Yu Zhong", "Hayabusa", "Pharsa", "Brody", "Baxia"])
        self.assertEqual(result["games"][0]["blue_win"], 0)
        self.assertEqual(result["games"][0]["source"], "liquipedia-scrape")
        self.assertEqual(result["summary"]["unresolvedPicks"], [])

    def test_stage_candidate_filter(self):
        from pipeline.liquipedia_scrape import stage_candidates

        titles = [
            "M7 World Championship/Statistics",
            "M7 World Championship/Swiss Stage",
            "M7 World Championship/Knockout Stage",
            "M7 World Championship/Wildcard",
            "M7 World Championship/Qualification",
            "M7 World Championship/Additional Content",
        ]
        self.assertEqual(
            stage_candidates(titles),
            [
                "M7 World Championship/Swiss Stage",
                "M7 World Championship/Knockout Stage",
                "M7 World Championship/Wildcard",
            ],
        )


def _scraped_game(tournament, page, series_id, game_number, blue, red, date="2025-01-10"):
    return {
        "game_id": f"{series_id}:{game_number}",
        "tournament": tournament,
        "page": page,
        "date": date,
        "series_id": series_id,
        "game_number": game_number,
        "blue_team": "Alpha",
        "red_team": "Beta",
        "blue_heroes": blue,
        "red_heroes": red,
        "blue_bans": ["Akai"],
        "red_bans": [],
        "blue_win": 1,
        "duration_seconds": 600,
    }


class ProSupplementTests(unittest.TestCase):
    BLUE = ["Miya", "Estes", "Tigreal", "Ling", "Lylia"]
    RED = ["Claude", "Mathilda", "Atlas", "Nolan", "Novaria"]

    def test_league_season_mapping(self):
        from pipeline.liquipedia_scrape import pro_league_season

        self.assertEqual(pro_league_season("MPL/Indonesia/Season 15"), ("Indonesia", 15))
        self.assertEqual(pro_league_season("MPL/Cambodia/Season 9"), ("Cambodia", 9))
        self.assertEqual(pro_league_season("MSC/2025"), ("MSC", "2025"))
        self.assertEqual(pro_league_season("M7 World Championship"), ("M-Series", "M7"))
        self.assertIsNone(pro_league_season("MLBB Women's International/2026"))
        self.assertIsNone(pro_league_season("NACT/2025/Spring"))
        self.assertIsNone(pro_league_season("Copa da Freya"))

    def test_selects_tier1_and_drops_repeats_side_events_and_overlap(self):
        from pipeline.liquipedia_scrape import select_pro_supplement

        blue, red = self.BLUE, self.RED
        other_blue = ["Phoveus", "Yu Zhong", "Hayabusa", "Pharsa", "Brody"]
        scraped = [
            _scraped_game("MSC/2025", "MSC/2025/Group Stage", "a", 1, blue, red),
            # Wiki copy-paste: map 2 repeats map 1's draft in the same series.
            _scraped_game("MSC/2025", "MSC/2025/Group Stage", "a", 2, red, blue),
            _scraped_game("MSC/2025", "MSC/2025/China/Group Stage", "b", 1, other_blue, red),
            _scraped_game("MLBB Women's Invitational/2025", "MLBB Women's Invitational/2025/Playoffs", "c", 1, blue, red),
            _scraped_game("MPL/Philippines/Season 15", "MPL/Philippines/Season 15/Playoffs", "d", 1, other_blue, red, date="2025-05-01"),
        ]
        # Sides are swapped relative to the scrape: overlap is matched side-agnostically.
        existing = [{"date": "2025-05-01", "blue_heroes": red, "red_heroes": other_blue}]
        result = select_pro_supplement(scraped, existing)

        self.assertEqual([g["game_id"] for g in result["games"]], ["a:1"])
        game = result["games"][0]
        self.assertEqual((game["league"], game["season"]), ("MSC", "2025"))
        self.assertEqual(game["source"], "liquipedia-scrape")
        self.assertEqual(game["blue_bans"], ["Akai"])
        self.assertEqual(
            result["summary"]["droppedReasons"],
            {"already_in_csv": 1, "out_of_scope": 2, "repeated_draft_in_series": 1},
        )
        self.assertEqual(result["summary"]["candidateGames"], 5)
        self.assertEqual(result["summary"]["series"], 1)

    def test_select_pro_sa_supplement_tags_tiers_dedups_and_buckets_leagues(self):
        from pipeline.liquipedia_scrape import select_pro_sa_supplement

        blue, red = self.BLUE, self.RED
        alt_blue = ["Phoveus", "Yu Zhong", "Hayabusa", "Pharsa", "Brody"]
        alt_red = ["Kaja", "Chou", "Valentina", "Beatrix", "Fredrinn"]

        s_batch = [
            # Tier-1 S-tier MPL game
            _scraped_game("MPL/Indonesia/Season 15", "MPL/Indonesia/Season 15/Playoffs", "s1", 1, blue, red, date="2025-04-10"),
            # Copy-paste repeat inside same series -> dropped
            _scraped_game("MPL/Indonesia/Season 15", "MPL/Indonesia/Season 15/Playoffs", "s1", 2, red, blue, date="2025-04-10"),
            # Non-Tier-1 S-tier event (MWI) -> kept as tier="S", isTier1=False, league="Other S-Tier"
            _scraped_game("MLBB Women's Invitational/2025", "MLBB Women's Invitational/2025/Playoffs", "s2", 1, alt_blue, red, date="2025-07-20"),
            # China side event on S-tier page -> kept as tier="S", isTier1=False, league="Other S-Tier"
            _scraped_game("MSC/2025", "MSC/2025/China/Group Stage", "s3", 1, alt_blue, alt_red, date="2025-06-05"),
            # Pre-2024 S-tier game -> dropped by min_date
            _scraped_game("M5 World Championship", "M5 World Championship/Knockout", "s4", 1, blue, alt_red, date="2023-12-15"),
            # Already in existing_games (side-swapped) -> dropped
            _scraped_game("MSC/2025", "MSC/2025/Group Stage", "s5", 1, red, alt_red, date="2025-05-01"),
        ]
        a_batch = [
            # Duplicate of s1:1 from S batch -> S-before-A precedence drops this A-tier duplicate
            _scraped_game("MPL/Indonesia/Season 15", "MPL/Indonesia/Season 15/Playoffs", "a_dup", 1, red, blue, date="2025-04-10"),
            # Distinct A-tier MPL game -> tier="A", isTier1=False, parsed league preserved
            _scraped_game("MPL/MENA/Season 7", "MPL/MENA/Season 7/Regular Season", "a1", 1, blue, alt_red, date="2025-08-01"),
            # Distinct non-MPL A-tier event -> tier="A", isTier1=False, coarse league="A-Tier", string year season
            _scraped_game("ESL Snapdragon Pro Series/Season 6", "ESL/Season 6/Challenge", "a2", 1, alt_blue, blue, date="2025-09-02"),
            # Missing date -> dropped
            _scraped_game("ESL Snapdragon Pro Series/Season 6", "ESL/Season 6/Challenge", "a3", 1, alt_blue, alt_red, date=""),
        ]
        existing = [{"date": "2025-05-01", "blue_heroes": alt_red, "red_heroes": red}]

        result = select_pro_sa_supplement(
            [("A-Tier", "a.csv", a_batch), ("S-Tier", "s.csv", s_batch)],
            existing,
            min_date="2024-01-01",
        )
        by_id = {g["game_id"]: g for g in result["games"]}
        self.assertEqual(set(by_id.keys()), {"s1:1", "s2:1", "s3:1", "a1:1", "a2:1"})

        self.assertEqual(by_id["s1:1"]["tier"], "S")
        self.assertTrue(by_id["s1:1"]["isTier1"])
        self.assertEqual((by_id["s1:1"]["league"], by_id["s1:1"]["season"]), ("Indonesia", 15))

        self.assertEqual(by_id["s2:1"]["tier"], "S")
        self.assertFalse(by_id["s2:1"]["isTier1"])
        self.assertEqual((by_id["s2:1"]["league"], by_id["s2:1"]["season"]), ("Other S-Tier", "2025"))

        self.assertEqual(by_id["s3:1"]["tier"], "S")
        self.assertFalse(by_id["s3:1"]["isTier1"])
        self.assertEqual((by_id["s3:1"]["league"], by_id["s3:1"]["season"]), ("Other S-Tier", "2025"))

        self.assertEqual(by_id["a1:1"]["tier"], "A")
        self.assertFalse(by_id["a1:1"]["isTier1"])
        self.assertEqual((by_id["a1:1"]["league"], by_id["a1:1"]["season"]), ("MENA", 7))

        self.assertEqual(by_id["a2:1"]["tier"], "A")
        self.assertFalse(by_id["a2:1"]["isTier1"])
        self.assertEqual((by_id["a2:1"]["league"], by_id["a2:1"]["season"]), ("A-Tier", "2025"))

        summary = result["summary"]
        self.assertEqual(summary["games"], 5)
        self.assertEqual(summary["tierCounts"], {"A": 2, "S": 3})
        self.assertEqual(summary["tier1Games"], 1)
        self.assertEqual(summary["droppedReasons"]["before_min_date"], 1)
        self.assertEqual(summary["droppedReasons"]["missing_date"], 1)
        self.assertEqual(summary["droppedReasons"]["already_in_csv"], 1)
        self.assertEqual(summary["droppedReasons"]["duplicate_draft"], 1)
        self.assertEqual(summary["droppedReasons"]["repeated_draft_in_series"], 1)


if __name__ == "__main__":
    unittest.main()
