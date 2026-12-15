import tempfile
import unittest
from pathlib import Path

from pipeline.tests.fixtures import api_records, write_raw


def schedule_match(
    match_id,
    team1,
    team2,
    score1,
    score2,
    winner="team1",
    *,
    status="finished",
    best_of=3,
    start_at="2026-08-21T09:00:00+00:00",
):
    return {
        "match_id": match_id,
        "start_at": start_at,
        "team1": {"name": team1},
        "team2": {"name": team2},
        "score1": score1,
        "score2": score2,
        "best_of": best_of,
        "status": status,
        "winner": winner,
    }


def schedule_body(*matches):
    return {"weeks": [{"week": 1, "days": [{"day": 1, "matches": list(matches)}]}]}


def playoffs_body(*matches):
    return {"days": [{"day": 1, "matches": list(matches)}]}


def game(number, team1, heroes1, team2, heroes2, flags=(None, None), **extra):
    return {
        "number": number,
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
        **extra,
    }


def detail_body(*games):
    return {"match_id": "x", "games": list(games)}


HEROES_A = ["Miya", "Estes", "Tigreal", "Ling", "Lylia"]
HEROES_B = ["Claude", "Mathilda", "Atlas", "Nolan", "Novaria"]


def series(**overrides):
    base = {
        "league": "ph",
        "match_id": "m1",
        "date": "2026-08-21T09:00:00+00:00",
        "team1": "TLPH",
        "team2": "FLCN",
        "score1": 1,
        "score2": 2,
        "series_winner": "team2",
        "best_of": 3,
    }
    base.update(overrides)
    return base


class CollectSeriesTests(unittest.TestCase):
    def test_collect_series_dedupes_and_filters(self):
        from pipeline.pro import collect_series

        schedule = schedule_body(
            schedule_match("m1", "AAA", "BBB", 2, 0, "team1", start_at="2026-08-21T09:00:00+00:00"),
            schedule_match("m2", "CCC", "DDD", 0, 0, None, status="upcoming"),
            schedule_match(None, "PRO", "GXL", 2, 1, "team1"),
        )
        playoffs = playoffs_body(
            schedule_match("m1", "AAA", "BBB", 2, 0, "team1", start_at="2026-08-21T09:00:00+00:00"),
            schedule_match("m3", "EEE", "FFF", 3, 2, "team2", best_of=5, start_at="2026-08-22T09:00:00+00:00"),
        )
        rows = collect_series("id", schedule, playoffs)
        self.assertEqual([r["match_id"] for r in rows], ["m1", "m3"])
        first = rows[0]
        self.assertEqual(first["league"], "id")
        self.assertEqual(first["team1"], "AAA")
        self.assertEqual(first["team2"], "BBB")
        self.assertEqual((first["score1"], first["score2"]), (2, 0))
        self.assertEqual(first["series_winner"], "team1")
        self.assertEqual(first["date"], "2026-08-21T09:00:00+00:00")
        self.assertEqual(rows[1]["series_winner"], "team2")
        self.assertEqual(rows[1]["best_of"], 5)


class ParseMatchGamesTests(unittest.TestCase):
    def test_team_flags_used_when_present(self):
        from pipeline.pro import parse_match_games

        s = series(league="id", match_id="7", team1="AAA", team2="BBB", score1=1, score2=0, series_winner="team1")
        detail = detail_body(game(1, "BBB", HEROES_B, "AAA", HEROES_A, flags=(True, False)))
        rows = parse_match_games(s, detail)
        self.assertEqual(len(rows), 1)
        row = rows[0]
        self.assertEqual((row["team1"], row["team2"]), ("BBB", "AAA"))
        self.assertEqual(row["winner_side"], 1)
        self.assertEqual(row["winner_source"], "team_flag")
        self.assertEqual(row["game_id"], "id:7:1")
        self.assertEqual(row["series_id"], "id:7")

    def test_ph_sweep_infers_all_games(self):
        from pipeline.pro import parse_match_games

        s = series(
            league="ph",
            match_id="rora-onic-20260821",
            team1="RORA",
            team2="ONIC",
            score1=0,
            score2=2,
            series_winner="team2",
        )
        detail = detail_body(
            game(1, "RORA", HEROES_A, "ONIC", HEROES_B),
            game(2, "RORA", HEROES_A, "ONIC", HEROES_B),
        )
        rows = parse_match_games(s, detail)
        self.assertEqual([r["winner_side"] for r in rows], [0, 0])
        self.assertEqual({r["winner_source"] for r in rows}, {"series_inference"})

    def test_ph_decider_infers_only_last_game(self):
        from pipeline.pro import parse_match_games

        detail = detail_body(
            game(1, "TLPH", HEROES_A, "FLCN", HEROES_B),
            game(2, "FLCN", HEROES_B, "TLPH", HEROES_A),
            # Deciding game lists teams reversed vs the schedule.
            game(3, "FLCN", HEROES_B, "TLPH", HEROES_A),
        )
        rows = parse_match_games(series(), detail)
        self.assertEqual([r["winner_side"] for r in rows], [None, None, 1])
        self.assertEqual(rows[2]["winner_source"], "series_inference")
        self.assertEqual((rows[2]["team1"], rows[2]["team2"]), ("FLCN", "TLPH"))

    def test_ph_mismatched_game_count_skips_inference(self):
        from pipeline.pro import parse_match_games

        s = series(score1=0, score2=2, series_winner="team2")
        detail = detail_body(
            game(1, "TLPH", HEROES_A, "FLCN", HEROES_B),
            game(2, "TLPH", HEROES_A, "FLCN", HEROES_B),
            game(3, "TLPH", HEROES_A, "FLCN", HEROES_B),
        )
        rows = parse_match_games(s, detail)
        self.assertEqual([r["winner_side"] for r in rows], [None, None, None])
        self.assertEqual([r["winner_source"] for r in rows], [None, None, None])

    def test_parse_match_games_keeps_team_order_and_heroes(self):
        from pipeline.pro import parse_match_games

        s = series(league="my", match_id="9", team1="AAA", team2="BBB", score1=1, score2=1, series_winner="team1")
        detail = detail_body(
            game(1, "AAA", HEROES_A, "BBB", HEROES_B, flags=(True, False), duration="14:07"),
            game(2, "BBB", HEROES_B, "AAA", HEROES_A, flags=(True, False), duration_estimate_seconds=847),
        )
        rows = parse_match_games(s, detail)
        self.assertEqual(rows[0]["team1_heroes"], HEROES_A)
        self.assertEqual(rows[0]["team2_heroes"], HEROES_B)
        self.assertEqual(rows[1]["team1"], "BBB")
        self.assertEqual(rows[1]["team1_heroes"], HEROES_B)
        self.assertEqual(rows[1]["winner_side"], 1)
        self.assertEqual(rows[0]["duration_seconds"], 847)
        self.assertEqual(rows[1]["duration_seconds"], 847)

    def test_ambiguous_winner_flags_skipped(self):
        from pipeline.pro import parse_match_games

        s = series(series_winner=None)
        detail = detail_body(game(1, "TLPH", HEROES_A, "FLCN", HEROES_B))
        rows = parse_match_games(s, detail)
        self.assertIsNone(rows[0]["winner_side"])
        self.assertIsNone(rows[0]["winner_source"])


class ParseProGamesTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.raw_dir = Path(self._tmp.name)
        self.addCleanup(self._tmp.cleanup)

    def _write_league(self, league, schedule, playoffs, details):
        write_raw(self.raw_dir, f"esports_{league}_schedule", schedule)
        write_raw(self.raw_dir, f"esports_{league}_playoffs", playoffs)
        for cache_slug, body in details.items():
            write_raw(self.raw_dir, f"esports_{league}_match_{cache_slug}", body)

    def test_parse_pro_games_drops_ambiguous_and_invalid(self):
        from pipeline.pro import parse_pro_games

        self._write_league(
            "ph",
            schedule_body(
                schedule_match("a-1", "TLPH", "FLCN", 1, 2, "team2"),
                schedule_match("a-2", "AAA", "BBB", 1, 1, "team1"),
            ),
            playoffs_body(),
            {
                "a_1": detail_body(
                    game(1, "TLPH", HEROES_A, "FLCN", HEROES_B),
                    game(2, "TLPH", HEROES_A, "FLCN", HEROES_B),
                    game(3, "FLCN", HEROES_B, "TLPH", HEROES_A),
                ),
                # Deciding game valid; games 1-2 have no winner and are dropped.
                "a_2": detail_body(game(1, "AAA", HEROES_A, "BBB", HEROES_B)),
            },
        )
        stats = {}
        games = parse_pro_games(self.raw_dir, stats=stats)
        # a-1: only game 3 is inferable; a-2: score total=2, listed 1 game -> no inference.
        self.assertEqual([g["game_id"] for g in games], ["ph:a-1:3"])
        self.assertEqual(games[0]["winner_side"], 1)
        self.assertEqual(stats["no_winner"], 2 + 1)

    def test_parse_pro_games_filters_bad_lineups_and_missing_detail(self):
        from pipeline.pro import parse_pro_games

        short = HEROES_A[:4]
        dup = HEROES_A[:4] + [HEROES_A[0]]
        self._write_league(
            "id",
            schedule_body(
                schedule_match("1", "AAA", "BBB", 1, 0, "team1"),
                schedule_match("2", "CCC", "DDD", 1, 0, "team1"),
                schedule_match("3", "EEE", "FFF", 1, 0, "team1"),
                schedule_match("4", "GGG", "HHH", 1, 0, "team1"),
            ),
            playoffs_body(),
            {
                "1": detail_body(game(1, "AAA", HEROES_A, "BBB", HEROES_B, flags=(True, False))),
                "2": detail_body(game(1, "CCC", short, "DDD", HEROES_B, flags=(True, False))),
                "3": detail_body(game(1, "EEE", dup, "FFF", HEROES_B, flags=(True, False))),
                # match 4 detail intentionally missing
            },
        )
        stats = {}
        games = parse_pro_games(self.raw_dir, stats=stats)
        self.assertEqual([g["game_id"] for g in games], ["id:1:1"])
        self.assertEqual(stats["invalid_lineup"], 2)
        self.assertEqual(stats["missing_detail"], 1)


if __name__ == "__main__":
    unittest.main()
