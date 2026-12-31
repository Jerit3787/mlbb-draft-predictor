import json
import math
import tempfile
import unittest
from itertools import combinations
from pathlib import Path

import numpy as np


def tiny_world():
    hero_count = 12
    rng = np.random.default_rng(3)
    prior = np.linspace(-0.08, 0.08, hero_count)
    raw = rng.normal(0, 0.01, (hero_count, hero_count))
    ally = (raw + raw.T) / 2
    np.fill_diagonal(ally, 0.0)
    rawc = rng.normal(0, 0.01, (hero_count, hero_count))
    counter = (rawc - rawc.T) / 2
    np.fill_diagonal(counter, 0.0)
    # 0,1,5,6 are frontline (tank/fighter); others are not.
    frontline = np.array([1.0, 1.0, 0.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0])
    hard_cc = np.array([2.0, 1.0, 0.0, 1.0, 0.0, 3.0, 2.0, 0.0, 1.0, 0.0, 1.0, 2.0])
    early_wr = np.linspace(0.47, 0.53, hero_count)
    late_wr = np.linspace(0.53, 0.47, hero_count)
    return hero_count, prior, ally, counter, frontline, hard_cc, early_wr, late_wr


def sigmoid_array(z):
    z = np.asarray(z, dtype=float)
    return 1.0 / (1.0 + np.exp(-z))


def mean_logloss(z, y):
    return float(np.mean(np.logaddexp(0.0, z) - y * z))


class NameAliasTests(unittest.TestCase):
    def test_normalize_name_aliases_pro_name_to_canonical_hero(self):
        from pipeline.train_model import normalize_name

        self.assertEqual(normalize_name("Zetian"), "zetian")
        self.assertEqual(normalize_name("Wu/Zetian"), "zetian")
        self.assertEqual(normalize_name("wu zetian"), "zetian")
        self.assertEqual(normalize_name("gatot"), "gatotkaca")
        self.assertEqual(normalize_name("mathil"), "mathilda")
        self.assertEqual(normalize_name("yss"), "yisunshin")
        self.assertEqual(normalize_name("Yu"), "yuzhong")


class FeatureTests(unittest.TestCase):
    def test_hero_feature_vectors_derives_frontline_cc_and_timing(self):
        from pipeline.train_model import hero_feature_vectors

        heroes = [
            {
                "id": 1,
                "roles": ["tank", "support"],
                "traits": {"hardCcSkills": 3},
                "laneCurves": {
                    "roam": [
                        {"min": 10, "max": 12, "winRate": 0.48},
                        {"min": 12, "max": 14, "winRate": 0.50},
                        {"min": 18, "max": 20, "winRate": 0.54},
                        {"min": 20, "max": None, "winRate": 0.56},
                    ],
                    "exp": [
                        {"min": 10, "max": 12, "winRate": 0.52},
                        {"min": 18, "max": 20, "winRate": 0.46},
                    ],
                },
            },
            {
                "id": 2,
                "roles": ["mage"],
                "traits": {},
                "laneCurves": {},
            },
        ]
        vecs = hero_feature_vectors(heroes, [1, 2])
        self.assertEqual(list(vecs["frontline"]), [1.0, 0.0])
        self.assertEqual(list(vecs["hardCc"]), [3.0, 0.0])
        # Hero 1 roam early mean = 0.49, exp early mean = 0.52 -> avg = 0.505
        # Hero 1 roam late mean = 0.55, exp late mean = 0.46 -> avg = 0.505
        self.assertAlmostEqual(float(vecs["earlyWr"][0]), 0.505, places=12)
        self.assertAlmostEqual(float(vecs["lateWr"][0]), 0.505, places=12)
        self.assertAlmostEqual(float(vecs["earlyWr"][1]), 0.5, places=12)
        self.assertAlmostEqual(float(vecs["lateWr"][1]), 0.5, places=12)

    def test_matchup_features_v3_antisymmetric_and_nonlinear(self):
        from pipeline.train_model import matchup_features

        hero_count, prior, ally, counter, frontline, hard_cc, early_wr, late_wr = tiny_world()
        # Team A has 3 frontline heroes (0, 1, 11) -> capped at 2.0; Team B has 1 frontline (5) -> 1.0
        team_a = [0, 1, 2, 3, 11]
        team_b = [5, 7, 8, 9, 10]
        kwargs = dict(
            hero_count=hero_count,
            hero_prior=prior,
            ally_matrix=ally,
            counter_matrix=counter,
            hero_frontline=frontline,
            hero_hard_cc=hard_cc,
            hero_early_wr=early_wr,
            hero_late_wr=late_wr,
        )
        f_ab = matchup_features(team_a, team_b, **kwargs)
        f_ba = matchup_features(team_b, team_a, **kwargs)
        self.assertEqual(f_ab.shape, (hero_count + 7,))
        self.assertTrue(np.array_equal(f_ab, -f_ba))

        expected_meta = sum(prior[i] for i in team_a) - sum(prior[i] for i in team_b)
        expected_ally = sum(ally[i, j] for i, j in combinations(team_a, 2)) - sum(
            ally[i, j] for i, j in combinations(team_b, 2)
        )
        expected_counter = sum(counter[a, b] for a in team_a for b in team_b)
        expected_frontline = min(sum(frontline[i] for i in team_a), 2.0) - min(
            sum(frontline[i] for i in team_b), 2.0
        )
        expected_hard_cc = math.log1p(sum(hard_cc[i] for i in team_a)) - math.log1p(
            sum(hard_cc[i] for i in team_b)
        )
        expected_early = sum(early_wr[i] for i in team_a) - sum(early_wr[i] for i in team_b)
        expected_late = sum(late_wr[i] for i in team_a) - sum(late_wr[i] for i in team_b)

        self.assertAlmostEqual(f_ab[12], expected_meta, places=12)
        self.assertAlmostEqual(f_ab[13], expected_ally, places=12)
        self.assertAlmostEqual(f_ab[14], expected_counter, places=12)
        self.assertAlmostEqual(f_ab[15], 1.0, places=12)
        self.assertAlmostEqual(f_ab[15], expected_frontline, places=12)
        self.assertAlmostEqual(f_ab[16], expected_hard_cc, places=12)
        self.assertAlmostEqual(f_ab[17], expected_early, places=12)
        self.assertAlmostEqual(f_ab[18], expected_late, places=12)

        rng = np.random.default_rng(11)
        for _ in range(20):
            perm = rng.permutation(hero_count)
            a = list(perm[:5])
            b = list(perm[5:10])
            self.assertTrue(
                np.array_equal(
                    matchup_features(a, b, **kwargs),
                    -matchup_features(b, a, **kwargs),
                )
            )

    def test_matchup_features_rejects_bad_lineups(self):
        from pipeline.train_model import matchup_features

        hero_count, prior, ally, counter, frontline, hard_cc, early_wr, late_wr = tiny_world()
        kwargs = dict(
            hero_count=hero_count,
            hero_prior=prior,
            ally_matrix=ally,
            counter_matrix=counter,
            hero_frontline=frontline,
            hero_hard_cc=hard_cc,
            hero_early_wr=early_wr,
            hero_late_wr=late_wr,
        )
        with self.assertRaises(ValueError):
            matchup_features([0, 1, 2, 3], [4, 5, 6, 7, 8], **kwargs)
        with self.assertRaises(ValueError):
            matchup_features([0, 1, 2, 3, 4], [3, 5, 6, 7, 8], **kwargs)

    def test_compute_pre_series_elo_zero_within_series_leakage(self):
        from pipeline.train_model import compute_pre_series_elo

        # Out-of-order input rows: series s2 appears before s1 in list, must sort chronologically.
        games = [
            {
                "series_id": "s2",
                "date": "2026-09-01",
                "blue_team": "Alpha",
                "red_team": "Beta",
                "blue_win": 0,
            },
            {
                "series_id": "s1",
                "date": "2026-08-01",
                "blue_team": "Alpha",
                "red_team": "Beta",
                "blue_win": 1,
            },
            {
                "series_id": "s1",
                "date": "2026-08-01",
                "blue_team": "Beta",
                "red_team": "Alpha",
                "blue_win": 0,
            },
        ]
        elo_diff = compute_pre_series_elo(games, k_factor=32.0, initial=1500.0)
        self.assertEqual(elo_diff.shape, (3,))
        # Both games in s1 share frozen pre-series ratings (1500 vs 1500 -> 0.0).
        self.assertAlmostEqual(float(elo_diff[1]), 0.0, places=12)
        self.assertAlmostEqual(float(elo_diff[2]), 0.0, places=12)
        # In s2, Alpha beat Beta twice in s1 -> strictly positive Elo advantage.
        self.assertGreater(float(elo_diff[0]), 0.1)

    def test_compute_recency_weights_decay_and_missing_dates(self):
        from pipeline.train_model import compute_recency_weights

        dates = ["2026-11-01", "2026-05-05", "", "not-a-date"]
        # 2026-11-01 minus 2026-05-05 = 180 days.
        w_180 = compute_recency_weights(dates, 180.0)
        self.assertAlmostEqual(float(w_180[0]), 1.0, places=12)
        self.assertAlmostEqual(float(w_180[1]), 0.5, places=12)
        self.assertAlmostEqual(float(w_180[2]), 1.0, places=12)
        self.assertAlmostEqual(float(w_180[3]), 1.0, places=12)

        w_none = compute_recency_weights(dates, None)
        self.assertEqual(list(w_none), [1.0, 1.0, 1.0, 1.0])


class BuildTrainingDataTests(unittest.TestCase):
    def make_heroes(self):
        names = [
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
            "Chang'e",
            "Sora",
        ]
        roles = ["marksman", "support", "tank", "assassin", "mage", "marksman", "support", "tank", "assassin", "mage", "mage", "fighter"]
        heroes = []
        for idx, (name, role) in enumerate(zip(names, roles), start=1):
            heroes.append(
                {
                    "id": idx,
                    "name": name,
                    "roles": [role],
                    "lanes": ["gold"],
                    "laneWinRates": {},
                    "portrait": "",
                    "winRate": 0.45 + idx * 0.01,
                    "pickRate": 0.01 * idx,
                    "banRate": 0.01,
                }
            )
        return heroes

    def make_meta(self):
        h = 12
        return {
            "heroIds": list(range(1, h + 1)),
            "allyMatrix": [[0.0] * h for _ in range(h)],
            "counterMatrix": [[0.0] * h for _ in range(h)],
        }

    def test_build_training_data_skips_bad_games(self):
        from pipeline.train_model import build_training_data

        heroes = self.make_heroes()
        meta = self.make_meta()
        valid_a = ["Miya", "Estes", "Tigreal", "Ling", "Lylia"]
        valid_b = ["Claude", "Mathilda", "Atlas", "NoLaN", "chang e"]
        games = [
            {
                "game_id": "g1",
                "series_id": "s1",
                "date": "2026-08-01",
                "blue_heroes": valid_a,
                "red_heroes": valid_b,
                "blue_win": 1,
            },
            {
                "game_id": "bad_len",
                "series_id": "s1",
                "blue_heroes": valid_a[:4],
                "red_heroes": valid_b,
                "blue_win": 1,
            },
            {
                "game_id": "bad_dup",
                "series_id": "s1",
                "blue_heroes": [*valid_a[:4], "Miya"],
                "red_heroes": valid_b,
                "blue_win": 1,
            },
            {
                "game_id": "bad_overlap",
                "series_id": "s1",
                "blue_heroes": valid_a,
                "red_heroes": ["Miya", *valid_b[1:]],
                "blue_win": 1,
            },
            {
                "game_id": "bad_unknown",
                "series_id": "s1",
                "blue_heroes": [*valid_a[:4], "Mystery Man"],
                "red_heroes": valid_b,
                "blue_win": 0,
            },
            {
                "game_id": "bad_winner",
                "series_id": "s1",
                "blue_heroes": valid_a,
                "red_heroes": valid_b,
                "blue_win": None,
            },
        ]
        data = build_training_data(heroes, meta, games)
        self.assertEqual(data["heroIds"], list(range(1, 13)))
        self.assertEqual(data["gameIds"], ["g1"])
        self.assertEqual(data["seriesIds"], ["s1"])
        self.assertEqual(data["dates"], ["2026-08-01"])
        self.assertEqual(list(data["y"]), [1.0])
        self.assertEqual(data["skipped"], 5)
        self.assertEqual(data["unresolved"], ["Mystery Man"])
        self.assertEqual(data["X"].shape, (1, 12 + 7))
        # Hero diff: heroes 1-5 on team1; team2 is Claude(6), Mathilda(7), Atlas(8),
        # Nolan(9) and Chang'e(11), matched case/punctuation-insensitively; 10 and 12 absent.
        self.assertEqual(
            list(data["X"][0, :12]),
            [1, 1, 1, 1, 1, -1, -1, -1, -1, 0, -1, 0],
        )

    def test_build_training_data_empty_games(self):
        from pipeline.train_model import build_training_data

        data = build_training_data(self.make_heroes(), self.make_meta(), [])
        self.assertEqual(data["X"].shape, (0, 19))
        self.assertEqual(data["skipped"], 0)
        self.assertEqual(len(data["gameIds"]), 0)
        self.assertIsNone(data["blueWinRate"])

    def test_build_training_data_v2_fields(self):
        from pipeline.train_model import build_training_data

        heroes = self.make_heroes()
        meta = self.make_meta()
        blue = ["Miya", "Estes", "Tigreal", "Ling", "Lylia"]
        red = ["Claude", "Mathilda", "Atlas", "Nolan", "Novaria"]
        games = [
            {
                "game_id": "g1",
                "series_id": "s1",
                "date": "2026-08-01",
                "blue_heroes": blue,
                "red_heroes": red,
                "blue_win": 0,
            },
            {
                "game_id": "g2",
                "series_id": "s1",
                "date": "2026-08-01",
                "blue_heroes": blue,
                "red_heroes": red,
                "blue_win": 1,
            },
            {
                "game_id": "bad_bool",
                "series_id": "s1",
                "date": "2026-08-01",
                "blue_heroes": blue,
                "red_heroes": red,
                "blue_win": True,
            },
            {
                "game_id": "bad_str",
                "series_id": "s1",
                "date": "2026-08-01",
                "blue_heroes": blue,
                "red_heroes": red,
                "blue_win": "1",
            },
            {
                "game_id": "bad_two",
                "series_id": "s1",
                "date": "2026-08-01",
                "blue_heroes": blue,
                "red_heroes": red,
                "blue_win": 2,
            },
        ]
        data = build_training_data(heroes, meta, games)
        self.assertEqual(data["gameIds"], ["g1", "g2"])
        self.assertEqual(list(data["y"]), [0.0, 1.0])
        self.assertEqual(data["skipped"], 3)
        self.assertAlmostEqual(data["blueWinRate"], 0.5)
        # Blue -> A (+1), Red -> B (-1).
        self.assertEqual(list(data["X"][0, :12]), [1, 1, 1, 1, 1, -1, -1, -1, -1, -1, 0, 0])


class FoldTests(unittest.TestCase):
    def test_group_folds_keep_series_together_and_balanced(self):
        from pipeline.train_model import make_group_folds

        series_ids = []
        for s in range(20):
            series_ids.extend([f"s{s}"] * (1 + (s % 3)))
        folds = make_group_folds(series_ids, n_folds=5, seed=17)
        self.assertEqual(folds.shape, (len(series_ids),))
        # Each series lives in exactly one fold.
        for s in range(20):
            self.assertEqual(len(set(folds[[i for i, x in enumerate(series_ids) if x == f"s{s}"]].tolist())), 1)
        self.assertEqual(set(folds.tolist()), {0, 1, 2, 3, 4})
        counts = [int((folds == f).sum()) for f in range(5)]
        self.assertLessEqual(max(counts) - min(counts), 3)
        folds_again = make_group_folds(series_ids, n_folds=5, seed=17)
        self.assertTrue(np.array_equal(folds, folds_again))


class FitTests(unittest.TestCase):
    def test_fit_model_learns_separable_synthetic(self):
        from pipeline.train_model import fit_model, predict_logit

        rng = np.random.default_rng(5)
        hero_count = 4
        other_count = 9
        n = 400
        X = rng.normal(0, 1, (n, hero_count + other_count))
        true_theta = rng.normal(0, 1, hero_count + other_count)
        z_true = X @ true_theta
        y = (z_true > 0).astype(float)
        prior = np.zeros(hero_count)
        fitted = fit_model(
            X, y, prior, hero_count=hero_count, gamma=0.0, l2_hero=0.01, l2_other=0.01
        )
        self.assertEqual(set(fitted.keys()), {"wHero", "wOther", "scales"})
        self.assertNotIn("intercept", fitted)
        self.assertEqual(len(fitted["wHero"]), hero_count)
        self.assertEqual(len(fitted["wOther"]), other_count)
        self.assertTrue(np.all(np.isfinite(fitted["wHero"])))
        self.assertTrue(np.all(np.isfinite(fitted["wOther"])))
        z = predict_logit(fitted, X, hero_count)
        logloss = mean_logloss(z, y)
        self.assertLess(logloss, math.log(2.0))
        accuracy = float(np.mean((z > 0) == y))
        self.assertGreater(accuracy, 0.8)

    def test_predict_logit_antisymmetric(self):
        from pipeline.train_model import fit_model, matchup_features, predict_logit

        hero_count, prior, ally, counter, frontline, hard_cc, early_wr, late_wr = tiny_world()
        kwargs = dict(
            hero_count=hero_count,
            hero_prior=prior,
            ally_matrix=ally,
            counter_matrix=counter,
            hero_frontline=frontline,
            hero_hard_cc=hard_cc,
            hero_early_wr=early_wr,
            hero_late_wr=late_wr,
        )
        rng = np.random.default_rng(8)
        rows = []
        labels = []
        for _ in range(120):
            perm = rng.permutation(hero_count)
            a, b = list(perm[:5]), list(perm[5:10])
            row = matchup_features(a, b, **kwargs)
            rows.append(row)
            labels.append(1.0 if row[12] + rng.normal(0, 0.05) > 0 else 0.0)
        X = np.asarray(rows)
        y = np.asarray(labels)
        fitted = fit_model(X, y, prior, hero_count=hero_count, gamma=1.0, l2_hero=1.0, l2_other=5.0)
        f_ab = rows[0]
        f_ba = -f_ab
        z_ab = float(predict_logit(fitted, f_ab, hero_count)[0])
        z_ba = float(predict_logit(fitted, f_ba, hero_count)[0])
        self.assertAlmostEqual(z_ab, -z_ba, places=12)
        temperature = 1.7
        p_ab = float(sigmoid_array(z_ab / temperature))
        p_ba = float(sigmoid_array(z_ba / temperature))
        self.assertAlmostEqual(p_ab + p_ba, 1.0, places=12)

    def test_fit_model_with_offset_and_sample_weight(self):
        from pipeline.train_model import fit_model, predict_logit

        rng = np.random.default_rng(19)
        hero_count = 4
        other_count = 7
        n = 200
        X = rng.normal(0, 1, (n, hero_count + other_count))
        offset = rng.normal(0, 0.8, n)
        true_w = rng.normal(0, 0.7, hero_count + other_count)
        y = (offset + X @ true_w > 0).astype(float)
        sw = rng.uniform(0.3, 1.0, n)
        prior = np.zeros(hero_count)
        fitted = fit_model(
            X,
            y,
            prior,
            hero_count=hero_count,
            gamma=0.0,
            l2_hero=0.05,
            l2_other=0.05,
            offset=offset,
            sample_weight=sw,
        )
        z = offset + predict_logit(fitted, X, hero_count)
        self.assertGreater(float(np.mean((z > 0) == y)), 0.85)
        self.assertTrue(np.all(np.isfinite(fitted["wHero"])))
        self.assertTrue(np.all(np.isfinite(fitted["wOther"])))

    def test_fit_residual_temperature_recovers_scale(self):
        from scipy.special import expit

        from pipeline.train_model import fit_residual_temperature

        rng = np.random.default_rng(29)
        base_logit = rng.normal(0, 0.7, 4000)
        draft_logit = rng.normal(0, 0.4, 4000)
        y = rng.binomial(1, expit(base_logit + 2.5 * draft_logit)).astype(float)
        temp = fit_residual_temperature(base_logit, draft_logit, y)
        self.assertAlmostEqual(temp, 0.4, delta=0.1)

    def test_apply_unseen_hero_fallback_handles_unseen_and_zero_variance(self):
        from pipeline.train_model import apply_unseen_hero_fallback

        w_hero = np.array([0.04, -0.02, 0.02, 0.0, 0.0])
        prior = np.array([0.10, -0.05, 0.05, 0.08, -0.04])
        pick_counts = np.array([10, 8, 5, 0, 0])
        adjusted, scale, unseen = apply_unseen_hero_fallback(
            w_hero, prior, pick_counts, gamma=0.0
        )
        self.assertEqual(unseen, 2)
        self.assertGreater(scale, 0.0)
        self.assertLessEqual(scale, 1.0)
        self.assertAlmostEqual(float(adjusted[0]), 0.04, places=12)
        self.assertAlmostEqual(float(adjusted[3]), scale * 0.08, places=12)
        self.assertAlmostEqual(float(adjusted[4]), scale * -0.04, places=12)

        # Zero variance in seen weights or prior independently yields finite scale=0.0,
        # and very small prior variance clamps scale safely to 1.0.
        _, zero_w_scale, _ = apply_unseen_hero_fallback(
            np.zeros(5), prior, pick_counts, gamma=0.0
        )
        self.assertEqual(zero_w_scale, 0.0)
        _, zero_p_scale, _ = apply_unseen_hero_fallback(
            w_hero, np.zeros(5), pick_counts, gamma=0.0
        )
        self.assertEqual(zero_p_scale, 0.0)
        tiny_prior = np.array([1e-5, -1e-5, 0.0, 0.05, -0.05])
        clamped_adj, clamped_scale, _ = apply_unseen_hero_fallback(
            w_hero, tiny_prior, pick_counts, gamma=0.0
        )
        self.assertEqual(clamped_scale, 1.0)
        self.assertAlmostEqual(float(clamped_adj[3]), 0.05, places=12)

    def test_chronological_first_date_ignores_leading_empty_date(self):
        from pipeline.train_model import _series_first_dates

        first = _series_first_dates(["s1", "s1", "s2"], ["", "2026-09-10", "2026-08-01"])
        self.assertEqual(first["s1"], "2026-09-10")
        self.assertEqual(first["s2"], "2026-08-01")


class TemperatureAndMetricTests(unittest.TestCase):
    def test_temperature_positive_and_improves_or_preserves_calibration(self):
        from scipy.special import expit

        from pipeline.train_model import fit_temperature

        rng = np.random.default_rng(21)
        z_true = rng.normal(0, 1.5, 3000)
        y = rng.binomial(1, expit(z_true)).astype(float)
        overconfident = 4.0 * np.sign(z_true)
        temperature = fit_temperature(overconfident, y)
        self.assertGreater(temperature, 1.0)
        self.assertGreaterEqual(temperature, 0.05)
        self.assertLessEqual(temperature, 20.0)
        loss_calibrated = mean_logloss(overconfident / temperature, y)
        loss_raw = mean_logloss(overconfident, y)
        self.assertLessEqual(loss_calibrated, loss_raw + 1e-9)

    def test_metrics_and_bins(self):
        from pipeline.train_model import calibration_bins, metrics_from_probs

        y = np.array([1.0, 0.0, 1.0, 0.0])
        p = np.array([0.95, 0.85, 0.15, 0.05])
        metrics = metrics_from_probs(y, p)
        expected_ll = -(math.log(0.95) + math.log(0.15)) / 2
        self.assertAlmostEqual(metrics["logLoss"], expected_ll, places=12)
        self.assertAlmostEqual(metrics["brier"], 0.3625, places=12)
        self.assertAlmostEqual(metrics["accuracy"], 0.5, places=12)
        self.assertEqual(metrics["n"], 4)

        bins = calibration_bins(y, p, bins=2)
        self.assertEqual(len(bins), 2)
        low, high = bins
        self.assertEqual((low["lo"], low["hi"], low["n"]), (0.0, 0.5, 2))
        self.assertAlmostEqual(low["predicted"], 0.10)
        self.assertAlmostEqual(low["observed"], 0.5)
        self.assertEqual((high["lo"], high["hi"], high["n"]), (0.5, 1.0, 2))
        self.assertAlmostEqual(high["predicted"], 0.90)
        self.assertAlmostEqual(high["observed"], 0.5)

    def test_empty_probs(self):
        from pipeline.train_model import calibration_bins, metrics_from_probs

        metrics = metrics_from_probs(np.array([]), np.array([]))
        self.assertEqual(metrics["n"], 0)
        self.assertEqual(calibration_bins(np.array([]), np.array([])), [])


class VariantSelectionTests(unittest.TestCase):
    def test_select_variant_parsimony(self):
        from pipeline.train_model import select_variant

        self.assertEqual(select_variant(0.6900, 0.6898), "hero_only")
        self.assertEqual(select_variant(0.6898, 0.6900), "hero_only")
        self.assertEqual(select_variant(0.6890, 0.6898), "full")
        self.assertEqual(select_variant(0.6895, 0.6900), "hero_only")
        self.assertEqual(select_variant(0.6894, 0.6900), "full")

    def test_tune_variant_selects_by_calibrated_oof_loss(self):
        import pipeline.train_model as tm

        y = np.array([1.0, 0.0])
        folds = np.array([0, 1])
        prior = np.zeros(2)
        elo_diff = np.array([0.2, -0.2])
        dates = ["2026-08-01", "2026-08-02"]
        z_by_gamma = {0.25: np.array([1.0, -1.0]), 1.0: np.array([0.5, -0.5])}
        temperatures = {1.0: 4.0, 0.5: 1.0}
        original_oof = tm._oof_logits
        original_res_temp = tm.fit_residual_temperature
        original_temp = tm.fit_temperature

        def fake_oof(
            X, labels, split, priors, hero_count, gamma, l2_hero, l2_other,
            *, elo_diff=None, sample_weight=None, hero_only=False,
        ):
            return np.zeros_like(labels), z_by_gamma[gamma].copy()

        def fake_res_temp(base_z, draft_z, labels):
            return temperatures[float(draft_z[0])]

        def fake_temp(z, labels):
            return temperatures[float(z[0])]

        tm._oof_logits = fake_oof
        tm.fit_residual_temperature = fake_res_temp
        tm.fit_temperature = fake_temp
        try:
            result = tm._tune_variant(
                np.zeros((2, 9)),
                y,
                folds,
                prior,
                2,
                elo_diff=elo_diff,
                dates=dates,
                hero_only=False,
                grid=[(0.25, 0.3, 1.0, None), (1.0, 1.0, 1.0, None)],
            )
        finally:
            tm._oof_logits = original_oof
            tm.fit_residual_temperature = original_res_temp
            tm.fit_temperature = original_temp

        self.assertEqual(result["gamma"], 1.0)
        self.assertEqual(result["eloDraftTemperature"], 1.0)
        self.assertAlmostEqual(
            result["eloPlusDraftMetrics"]["logLoss"],
            math.log(1.0 + math.exp(-0.5)),
            places=9,
        )


class EndToEndTrainingTests(unittest.TestCase):
    def _write_fixture(self, processed: Path, n_games: int = 60, n_series: int = 12):
        heroes = BuildTrainingDataTests().make_heroes()
        meta = {
            "heroIds": [h["id"] for h in heroes],
            "allyMatrix": [[0.0] * 12 for _ in range(12)],
            "counterMatrix": [[0.0] * 12 for _ in range(12)],
        }
        # Small antisymmetric counter matrix so the feature block is non-degenerate.
        for i in range(12):
            for j in range(i + 1, 12):
                value = 0.002 * ((i + j) % 3 - 1)
                meta["counterMatrix"][i][j] = value
                meta["counterMatrix"][j][i] = -value
        rng = np.random.default_rng(31)
        strengths = rng.normal(0, 0.9, 12)
        games = []
        per_series = n_games // n_series
        teams = ["team_a", "team_b", "team_c", "team_d", "team_e", "team_f"]
        team_skill = {t: (i - 2.5) * 0.4 for i, t in enumerate(teams)}
        for s in range(n_series):
            bt = teams[s % len(teams)]
            rt = teams[(s + 1 + s // len(teams)) % len(teams)]
            for g in range(per_series):
                perm = rng.permutation(12)
                a_idx, b_idx = list(perm[:5]), list(perm[5:10])
                latent = (
                    team_skill[bt]
                    - team_skill[rt]
                    + strengths[a_idx].sum()
                    - strengths[b_idx].sum()
                    + rng.normal(0, 0.6)
                )
                winner = 1 if latent > 0 else 0
                games.append(
                    {
                        "game_id": f"ph:s{s:02d}:{g + 1}",
                        "series_id": f"ph:s{s:02d}",
                        "date": f"2026-{1 + s // 4:02d}-{1 + (s % 4) * 7:02d}",
                        "blue_team": bt,
                        "red_team": rt,
                        "blue_heroes": [heroes[i]["name"] for i in a_idx],
                        "red_heroes": [heroes[i]["name"] for i in b_idx],
                        "blue_win": winner,
                    }
                )
        processed.mkdir(parents=True, exist_ok=True)
        (processed / "heroes.json").write_text(json.dumps(heroes), encoding="utf-8")
        (processed / "meta.json").write_text(json.dumps(meta), encoding="utf-8")
        (processed / "pro_games.json").write_text(json.dumps(games), encoding="utf-8")
        return heroes, meta, games

    def test_train_and_validate_end_to_end_fixture(self):
        from pipeline.train_model import train_and_validate

        with tempfile.TemporaryDirectory() as tmp:
            processed = Path(tmp) / "processed"
            out = Path(tmp) / "out"
            heroes, meta, games = self._write_fixture(processed)
            metrics = train_and_validate(processed, out)
            self.assertTrue((out / "model.json").exists())
            self.assertTrue((out / "model_metrics.json").exists())
            on_disk_metrics = json.loads((out / "model_metrics.json").read_text(encoding="utf-8"))
            model = json.loads((out / "model.json").read_text(encoding="utf-8"))
            self.assertEqual(on_disk_metrics["nGames"], 60)
            self.assertEqual(on_disk_metrics["nSeries"], 12)
            self.assertEqual(
                set(on_disk_metrics),
                {
                    "nGames",
                    "nSeries",
                    "modelKind",
                    "cvEvalScope",
                    "cv",
                    "cvEloPlusDraft",
                    "variants",
                    "baselines",
                    "chronological",
                    "calibration",
                    "selected",
                    "temperature",
                    "eloDraftTemperature",
                    "unseenHeroFallback",
                    "rankedLens",
                    "heroCoverage",
                    "blueWinRate",
                },
            )
            self.assertEqual(set(on_disk_metrics["variants"]), {"full", "tunedHeroOnly"})
            for name, block in on_disk_metrics["variants"].items():
                self.assertEqual(set(block), {"eloPlusDraft", "draftOnly"})
                for sub in block.values():
                    self.assertEqual(set(sub), {"logLoss", "brier", "accuracy", "n"})
                    self.assertEqual(sub["n"], 60)
            self.assertEqual(
                set(on_disk_metrics["baselines"]),
                {"constant50", "metaOnly", "heroOnly", "eloOnly"},
            )
            for name, block in on_disk_metrics["baselines"].items():
                self.assertEqual(set(block), {"logLoss", "brier", "accuracy", "n"})
                self.assertEqual(block["n"], 60)
            chrono = on_disk_metrics["chronological"]
            self.assertEqual(set(chrono), {"nTrain", "nTest", "evalScope", "eloPlusDraft", "draftOnly"})
            self.assertGreater(chrono["nTrain"], 0)
            self.assertGreater(chrono["nTest"], 0)
            self.assertEqual(chrono["nTrain"] + chrono["nTest"], 60)
            self.assertEqual(on_disk_metrics["cv"]["n"], 60)
            self.assertEqual(on_disk_metrics["cvEloPlusDraft"]["n"], 60)
            self.assertGreater(on_disk_metrics["temperature"], 0)
            self.assertGreater(on_disk_metrics["eloDraftTemperature"], 0)
            self.assertEqual(
                set(on_disk_metrics["selected"]),
                {"kind", "gamma", "l2Hero", "l2Other", "halfLifeDays", "aTierWeight"},
            )
            self.assertEqual(on_disk_metrics["modelKind"], on_disk_metrics["selected"]["kind"])
            self.assertIn(on_disk_metrics["modelKind"], {"full", "hero_only"})
            self.assertEqual(set(on_disk_metrics["unseenHeroFallback"]), {"scale", "count"})
            ranked_meta = on_disk_metrics["rankedLens"]
            self.assertEqual(ranked_meta["kind"], "empirical-bayes-mythic")
            self.assertEqual(ranked_meta["metaPickShrink"], 0.002)
            self.assertEqual(set(ranked_meta["proCheck"]), {"chronologicalHoldout", "allGames"})
            self.assertIn("p50", ranked_meta["boardSpread"])
            self.assertAlmostEqual(
                on_disk_metrics["blueWinRate"],
                float(np.mean([g["blue_win"] for g in games])),
                places=6,
            )
            self.assertIsInstance(on_disk_metrics["calibration"], list)

            expected_model_keys = {
                "heroIds",
                "heroPrior",
                "heroFrontline",
                "heroHardCc",
                "heroEarlyWr",
                "heroLateWr",
                "heroWeights",
                "allyMatrix",
                "counterMatrix",
                "otherNames",
                "otherScales",
                "otherWeights",
                "temperature",
                "defaultLens",
                "lenses",
                "training",
            }
            self.assertEqual(set(model), expected_model_keys)
            self.assertEqual(model["defaultLens"], "ranked")
            self.assertEqual(set(model["lenses"]), {"ranked", "pro"})
            self.assertAlmostEqual(model["lenses"]["ranked"]["temperature"], 1 / 1.5, places=8)
            self.assertEqual(model["lenses"]["ranked"]["heroWeights"], [0.0] * 12)
            self.assertEqual(model["lenses"]["pro"]["heroWeights"], model["heroWeights"])
            self.assertEqual(model["lenses"]["pro"]["otherWeights"], model["otherWeights"])
            self.assertEqual(model["heroIds"], list(range(1, 13)))
            self.assertEqual(len(model["heroWeights"]), 12)
            self.assertEqual(len(model["heroPrior"]), 12)
            self.assertEqual(len(model["otherWeights"]), 7)
            self.assertEqual(len(model["otherScales"]), 7)
            self.assertEqual(model["otherNames"][:3], ["meta", "ally_synergy", "counter_edge"])
            self.assertTrue(np.all(np.isfinite(model["heroWeights"])))
            self.assertTrue(np.all(np.isfinite(model["otherWeights"])))
            self.assertTrue(np.all(np.isfinite(model["otherScales"])))
            self.assertEqual(len(model["allyMatrix"]), 12)
            self.assertEqual(len(model["counterMatrix"][0]), 12)
            self.assertEqual(model["training"]["nGames"], 60)
            self.assertEqual(model["training"]["nSeries"], 12)
            self.assertEqual(model["training"]["gamma"], on_disk_metrics["selected"]["gamma"])
            from pipeline import config

            self.assertEqual(model["training"]["dataSource"], config.DATA_SOURCE)
            self.assertEqual(model["training"]["modelKind"], on_disk_metrics["modelKind"])
            self.assertAlmostEqual(model["temperature"], on_disk_metrics["temperature"], places=8)
            if on_disk_metrics["modelKind"] == "hero_only":
                self.assertEqual(model["otherWeights"], [0.0] * 7)
                self.assertEqual(model["otherScales"], [1.0] * 7)
            else:
                self.assertTrue(np.all(np.isfinite(model["otherWeights"])))
                self.assertTrue(np.all(np.isfinite(model["otherScales"])))

            # Swap symmetry using the exported artifact values.
            from pipeline.train_model import hero_feature_vectors, matchup_features, predict_logit

            a = [0, 1, 2, 3, 4]
            b = [5, 6, 7, 8, 9]
            vecs = hero_feature_vectors(heroes, model["heroIds"])
            prior = np.asarray(model["heroPrior"], dtype=float)
            ally = np.asarray(model["allyMatrix"], dtype=float)
            counter = np.asarray(model["counterMatrix"], dtype=float)
            kwargs = dict(
                hero_count=12,
                hero_prior=prior,
                ally_matrix=ally,
                counter_matrix=counter,
                hero_frontline=vecs["frontline"],
                hero_hard_cc=vecs["hardCc"],
                hero_early_wr=vecs["earlyWr"],
                hero_late_wr=vecs["lateWr"],
            )
            f_ab = matchup_features(a, b, **kwargs)
            f_ba = matchup_features(b, a, **kwargs)
            fitted = {
                "wHero": np.asarray(model["heroWeights"], dtype=float),
                "wOther": np.asarray(model["otherWeights"], dtype=float),
                "scales": np.asarray(model["otherScales"], dtype=float),
            }
            z_ab = float(predict_logit(fitted, f_ab, 12)[0])
            z_ba = float(predict_logit(fitted, f_ba, 12)[0])
            self.assertAlmostEqual(z_ab, -z_ba, places=5)

    def test_hero_only_winner_artifact_is_evaluable(self):
        import pipeline.train_model as tm

        with tempfile.TemporaryDirectory() as tmp:
            processed = Path(tmp) / "processed"
            out = Path(tmp) / "out"
            heroes, meta, games = self._write_fixture(processed)
            original = tm.select_variant
            original_gammas = tm.config.HERO_ONLY_GAMMA_GRID
            original_l2s = tm.config.HERO_ONLY_L2_HERO_GRID
            tm.select_variant = lambda full, hero, tol=0.0005: "hero_only"
            tm.config.HERO_ONLY_GAMMA_GRID = (1.0,)
            tm.config.HERO_ONLY_L2_HERO_GRID = (1.0,)
            try:
                metrics = tm.train_and_validate(processed, out)
            finally:
                tm.select_variant = original
                tm.config.HERO_ONLY_GAMMA_GRID = original_gammas
                tm.config.HERO_ONLY_L2_HERO_GRID = original_l2s
            model = json.loads((out / "model.json").read_text(encoding="utf-8"))
            self.assertEqual(metrics["modelKind"], "hero_only")
            self.assertEqual(metrics["selected"]["kind"], "hero_only")
            self.assertEqual(model["otherWeights"], [0.0] * 7)
            self.assertEqual(model["otherScales"], [1.0] * 7)
            self.assertEqual(set(metrics["variants"]), {"full", "tunedHeroOnly"})
            self.assertEqual(
                set(metrics["baselines"]), {"constant50", "metaOnly", "heroOnly", "eloOnly"}
            )
            self.assertNotEqual(
                metrics["variants"]["tunedHeroOnly"]["draftOnly"], metrics["baselines"]["heroOnly"]
            )

            # Independently recompute the fixed v1 hero-only baseline (gamma=0, L2 hero=3, no Elo)
            data = tm.build_training_data(heroes, meta, games)
            hero_count = len(data["heroIds"])
            prior = tm.compute_hero_prior(heroes, data["heroIds"])
            folds = tm.make_group_folds(
                data["seriesIds"], n_folds=tm.config.CV_FOLDS, seed=tm.config.TRAIN_SEED
            )
            _, fixed_z = tm._oof_logits(
                data["X"],
                data["y"],
                folds,
                prior,
                hero_count,
                tm.config.FIXED_HERO_ONLY_GAMMA,
                tm.config.FIXED_HERO_ONLY_L2_HERO,
                0.0,
                elo_diff=None,
                sample_weight=None,
                hero_only=True,
            )
            fixed_temperature = tm.fit_temperature(fixed_z, data["y"])
            expected_baseline = tm._round_metrics(
                tm.metrics_from_probs(data["y"], tm.expit(fixed_z / fixed_temperature))
            )
            self.assertEqual(metrics["baselines"]["heroOnly"], expected_baseline)
            self.assertEqual(metrics["baselines"]["heroOnly"]["n"], 60)

    def test_train_and_validate_rejects_single_series(self):
        from pipeline.train_model import train_and_validate

        with tempfile.TemporaryDirectory() as tmp:
            processed = Path(tmp) / "processed"
            out = Path(tmp) / "out"
            self._write_fixture(processed)
            games = json.loads((processed / "pro_games.json").read_text(encoding="utf-8"))
            for game in games:
                game["series_id"] = "one-series"
            (processed / "pro_games.json").write_text(json.dumps(games), encoding="utf-8")
            with self.assertRaises(ValueError):
                train_and_validate(processed, out)

    def test_train_and_validate_rejects_empty_games(self):
        from pipeline.train_model import train_and_validate

        with tempfile.TemporaryDirectory() as tmp:
            processed = Path(tmp) / "processed"
            out = Path(tmp) / "out"
            self._write_fixture(processed)
            (processed / "pro_games.json").write_text("[]", encoding="utf-8")
            with self.assertRaises(ValueError):
                train_and_validate(processed, out)

    def test_compute_rank_priors_matches_mythic_prior_and_formula(self):
        from pipeline.fantasy import hero_reliability
        from pipeline.train_model import compute_hero_prior, compute_rank_priors

        heroes = [
            {
                "id": 1,
                "name": "Miya",
                "winRate": 0.50,
                "pickRate": 0.03,
                "rankStats": {
                    "epic": {"winRate": 0.54, "pickRate": 0.04, "banRate": 0.01},
                    "legend": {"winRate": 0.52, "pickRate": 0.03, "banRate": 0.02},
                    "mythic": {"winRate": 0.50, "pickRate": 0.03, "banRate": 0.05},
                    "honor": {"winRate": 0.48, "pickRate": 0.02, "banRate": 0.03},
                    "glory": {"winRate": 0.60, "pickRate": 0.01, "banRate": 0.50},
                },
            },
            {
                "id": 2,
                "name": "Estes",
                "winRate": 0.52,
                "pickRate": 0.02,
                "rankStats": {
                    "epic": {"winRate": 0.55, "pickRate": 0.03, "banRate": 0.60},
                    "legend": {"winRate": 0.54, "pickRate": 0.02, "banRate": 0.65},
                    "mythic": {"winRate": 0.52, "pickRate": 0.02, "banRate": 0.70},
                    "honor": {"winRate": 0.51, "pickRate": 0.015, "banRate": 0.50},
                    "glory": {"winRate": 0.50, "pickRate": 0.01, "banRate": 0.36},
                },
            },
        ]
        hero_ids = [1, 2]
        mythic_prior = [float(round(x, 8)) for x in compute_hero_prior(heroes, hero_ids)]
        priors = compute_rank_priors(heroes, hero_ids, mythic_prior)
        self.assertIsNotNone(priors)
        self.assertEqual(set(priors.keys()), {"epic", "legend", "mythic", "honor", "glory"})
        self.assertEqual(priors["mythic"], mythic_prior)
        expected_glory_0 = round(math.log(0.60 / 0.40) * hero_reliability(0.01), 8)
        self.assertAlmostEqual(priors["glory"][0], expected_glory_0, places=8)
        # Heroes without rankStats return None
        plain_heroes = [{"id": 1, "winRate": 0.5, "pickRate": 0.03}]
        self.assertIsNone(compute_rank_priors(plain_heroes, [1], [0.0]))

    def test_build_training_data_aligns_tiers_and_is_tier1_across_skipped_rows(self):
        from pipeline.train_model import build_training_data

        helper = BuildTrainingDataTests()
        heroes = helper.make_heroes()
        meta = helper.make_meta()
        blue = ["Miya", "Estes", "Tigreal", "Ling", "Lylia"]
        red = ["Claude", "Mathilda", "Atlas", "Nolan", "Novaria"]
        games = [
            {
                "game_id": "g1",
                "series_id": "s1",
                "date": "2026-01-01",
                "tier": "S",
                "isTier1": True,
                "blue_heroes": blue,
                "red_heroes": red,
                "blue_win": 1,
            },
            {
                "game_id": "bad",
                "series_id": "s_bad",
                "date": "2026-01-02",
                "tier": "S",
                "isTier1": True,
                "blue_heroes": blue[:3],
                "red_heroes": red,
                "blue_win": 1,
            },
            {
                "game_id": "g2",
                "series_id": "s2",
                "date": "2026-01-03",
                "tier": "A",
                "isTier1": False,
                "blue_heroes": red,
                "red_heroes": blue,
                "blue_win": 0,
            },
        ]
        data = build_training_data(heroes, meta, games)
        self.assertEqual(data["gameIds"], ["g1", "g2"])
        self.assertEqual(data["tiers"], ["S", "A"])
        self.assertEqual(data["isTier1"].tolist(), [True, False])

    def test_compute_sample_weights_scales_a_tier_only(self):
        from pipeline.train_model import compute_sample_weights

        w = compute_sample_weights(
            ["2026-01-01", "2026-01-01", "2026-01-01"],
            ["S", "A", "S"],
            half_life_days=None,
            a_tier_weight=0.5,
        )
        self.assertEqual([round(float(x), 6) for x in w], [1.0, 0.5, 1.0])

    def test_train_and_validate_mixed_sa_tiers_uses_tier1_cv_and_leak_free_holdout(self):
        from unittest import mock

        from pipeline import train_model as tm

        with tempfile.TemporaryDirectory() as tmp:
            processed = Path(tmp) / "processed"
            out = Path(tmp) / "out"
            self._write_fixture(processed)
            base_games = json.loads((processed / "pro_games.json").read_text(encoding="utf-8"))
            # 20 Tier-1 S-tier series (40 games) across 2026-01-01..2026-01-20,
            # plus 15 A-tier series (30 games): 10 earlier + 5 dated AFTER the Tier-1 holdout cutoff.
            mixed_games = []
            for idx, game in enumerate(base_games[:40]):
                series_idx = idx // 2
                day = f"2026-01-{series_idx + 1:02d}"
                mixed_games.append(
                    {
                        **game,
                        "game_id": f"t1-{idx}",
                        "series_id": f"t1-s{series_idx:02d}",
                        "date": day,
                        "tier": "S",
                        "isTier1": True,
                    }
                )
            a_source = base_games[40:60] + base_games[:10]
            for idx, game in enumerate(a_source):
                series_idx = idx // 2
                # First 10 A-tier series on 2026-01-05 (before cutoff 2026-01-17);
                # Last 5 A-tier series (10 games) on 2026-01-25 (must be excluded from chrono nTrain!).
                day = "2026-01-05" if series_idx < 10 else "2026-01-25"
                mixed_games.append(
                    {
                        **game,
                        "game_id": f"a-{idx}",
                        "series_id": f"a-s{series_idx:02d}",
                        "date": day,
                        "tier": "A",
                        "isTier1": False,
                    }
                )
            (processed / "pro_games.json").write_text(json.dumps(mixed_games), encoding="utf-8")

            with (
                mock.patch.object(tm.config, "TIER1_OOF_MIN_GAMES", 20),
                mock.patch.object(tm.config, "TIER1_CHRONO_MIN_SERIES", 10),
                mock.patch.object(tm.config, "FULL_GAMMA_GRID", (0.0,)),
                mock.patch.object(tm.config, "FULL_L2_HERO_GRID", (1.0,)),
                mock.patch.object(tm.config, "FULL_L2_OTHER_GRID", (3.0,)),
                mock.patch.object(tm.config, "HERO_ONLY_GAMMA_GRID", (0.0,)),
                mock.patch.object(tm.config, "HERO_ONLY_L2_HERO_GRID", (1.0,)),
                mock.patch.object(tm.config, "RECENCY_HALF_LIFE_GRID", (None,)),
            ):
                metrics = tm.train_and_validate(processed, out)

            model = json.loads((out / "model.json").read_text(encoding="utf-8"))
            self.assertIn(metrics["selected"]["aTierWeight"], (0.5, 1.0))
            self.assertEqual(model["training"]["aTierWeight"], metrics["selected"]["aTierWeight"])
            self.assertEqual(model["training"]["tierCounts"], {"A": 30, "S": 40})
            self.assertEqual(metrics["cvEvalScope"], "tier1")
            # Primary CV and baselines evaluate strictly on the 40 Tier-1 games.
            self.assertEqual(metrics["cv"]["n"], 40)
            self.assertEqual(metrics["cvEloPlusDraft"]["n"], 40)
            self.assertEqual(metrics["baselines"]["eloOnly"]["n"], 40)
            # Secondary diagnostic metrics cover all 70 games.
            self.assertEqual(metrics["cvAll"]["n"], 70)
            self.assertEqual(metrics["cvAllEloPlusDraft"]["n"], 70)
            # Chrono holdout: latest 20% of 20 Tier-1 series = 4 series (8 games, cutoff 2026-01-17).
            # Train must include 16 earlier Tier-1 series (32 games) + 10 earlier A-tier series (20 games) = 52,
            # strictly excluding the 10 A-tier games dated 2026-01-25!
            chrono = metrics["chronological"]
            self.assertEqual(chrono["evalScope"], "tier1")
            self.assertEqual(chrono["nTest"], 8)
            self.assertEqual(chrono["nTrain"], 52)



class RefreshRankedTests(unittest.TestCase):
    RANKED_FIELDS = (
        "heroIds",
        "heroPrior",
        "rankPriors",
        "allyMatrix",
        "counterMatrix",
        "heroFrontline",
        "heroHardCc",
        "heroEarlyWr",
        "heroLateWr",
    )

    def setUp(self):
        from pipeline import train_model as tm

        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.processed = Path(self._tmp.name) / "processed"
        self.out = Path(self._tmp.name) / "out"
        self.heroes, self.meta, _ = EndToEndTrainingTests()._write_fixture(self.processed)
        self._pin_variant(tm, "hero_only")
        tm.train_and_validate(self.processed, self.out)
        self.before = self._model(self.out)
        self.metrics_before = self._metrics(self.out)

    def _pin_variant(self, tm, kind):
        original = tm.select_variant
        tm.select_variant = lambda *_, **__: kind
        self.addCleanup(setattr, tm, "select_variant", original)

    def _model(self, out):
        return json.loads((out / "model.json").read_text(encoding="utf-8"))

    def _metrics(self, out):
        return json.loads((out / "model_metrics.json").read_text(encoding="utf-8"))

    def _shift_meta(self):
        """New rates and pair data, plus a new hero whose ID sorts into the middle."""
        heroes = json.loads(json.dumps(self.heroes))
        for i, hero in enumerate(heroes):
            hero["winRate"] = 0.45 + 0.01 * (i % 9)
            hero["rankStats"] = {
                tier: {"winRate": 0.44 + 0.01 * (i % 7), "pickRate": 0.02, "banRate": 0.0}
                for tier in ("epic", "legend", "mythic", "honor", "glory")
            }
        ids = [h["id"] for h in heroes]
        for hero in heroes[6:]:  # open a gap in the middle of the ID order
            hero["id"] += 1
        self.new_id = heroes[5]["id"] + 1
        self.id_map = dict(zip(ids, [h["id"] for h in heroes]))
        heroes.append({**json.loads(json.dumps(heroes[0])), "id": self.new_id, "name": "Newcomer"})
        heroes.sort(key=lambda h: h["id"])
        n = len(heroes)
        counter = [[0.003 * ((j - i) % 4 - 1) if i < j else 0.0 for j in range(n)] for i in range(n)]
        for i in range(n):
            for j in range(i):
                counter[i][j] = -counter[j][i]
        meta = {
            "heroIds": [h["id"] for h in heroes],
            "allyMatrix": [[0.0 if i == j else 0.001 * ((i + j) % 3) for j in range(n)] for i in range(n)],
            "counterMatrix": counter,
        }
        (self.processed / "heroes.json").write_text(json.dumps(heroes), encoding="utf-8")
        (self.processed / "meta.json").write_text(json.dumps(meta), encoding="utf-8")

    def _renumber(self, model):
        """Keep the trained model on the same hero IDs the shifted dataset uses."""
        model["heroIds"] = [self.id_map[i] for i in model["heroIds"]]
        (self.out / "model.json").write_text(json.dumps(model), encoding="utf-8")

    def test_refresh_ranked_matches_training_for_ranked_and_keeps_pro(self):
        from pipeline.train_model import refresh_ranked, train_and_validate

        self._shift_meta()
        self._renumber(self.before)
        returned = refresh_ranked(self.processed, self.out)
        after = self._model(self.out)
        metrics = self._metrics(self.out)
        self.assertEqual(returned, metrics)

        trained_out = Path(self._tmp.name) / "trained"
        train_and_validate(self.processed, trained_out)
        trained = self._model(trained_out)
        for field in self.RANKED_FIELDS:
            self.assertEqual(after[field], trained[field], field)
        self.assertNotEqual(after["heroPrior"][0], self.before["heroPrior"][0])
        self.assertEqual(after["lenses"]["ranked"], trained["lenses"]["ranked"])
        trained_metrics = self._metrics(trained_out)
        self.assertEqual(metrics["rankedLens"], trained_metrics["rankedLens"])
        self.assertEqual(metrics["heroCoverage"], trained_metrics["heroCoverage"])

        old_weight = dict(zip(self.before["heroIds"], self.before["lenses"]["pro"]["heroWeights"]))
        new_weight = dict(zip(after["heroIds"], after["lenses"]["pro"]["heroWeights"]))
        self.assertEqual(new_weight.pop(self.new_id), 0.0)
        self.assertEqual(new_weight, old_weight)
        self.assertEqual(after["heroWeights"], after["lenses"]["pro"]["heroWeights"])
        self.assertEqual(after["temperature"], self.before["temperature"])
        self.assertEqual(after["training"], self.before["training"])
        for key in ("cv", "cvEloPlusDraft", "variants", "chronological", "calibration", "selected"):
            self.assertEqual(metrics[key], self.metrics_before[key], key)

    def test_refresh_ranked_without_changes_is_a_no_op(self):
        from pipeline.train_model import refresh_ranked

        refresh_ranked(self.processed, self.out)
        self.assertEqual(self._model(self.out), self.before)
        self.assertEqual(self._metrics(self.out), self.metrics_before)

    def test_refresh_ranked_needs_a_hero_only_model(self):
        from pipeline.train_model import refresh_ranked

        self.before["training"]["modelKind"] = "full"
        (self.out / "model.json").write_text(json.dumps(self.before), encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "without --no-train"):
            refresh_ranked(self.processed, self.out)
        (self.out / "model.json").unlink()
        with self.assertRaisesRegex(ValueError, "without --no-train"):
            refresh_ranked(self.processed, self.out)


if __name__ == "__main__":
    unittest.main()
