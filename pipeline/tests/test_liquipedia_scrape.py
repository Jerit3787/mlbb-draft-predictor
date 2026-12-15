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


if __name__ == "__main__":
    unittest.main()
