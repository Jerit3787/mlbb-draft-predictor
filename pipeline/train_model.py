"""Symmetric logistic draft model, grouped cross-validation and calibration."""

from __future__ import annotations

import json
import math
import re
from datetime import datetime
from itertools import combinations
from pathlib import Path
from typing import Any

import numpy as np
from scipy.optimize import minimize, minimize_scalar
from scipy.special import expit

from . import config
from .fantasy import hero_reliability
from .names import normalize_name

OTHER_COUNT = len(config.OTHER_FEATURES)
ROLE_INDEX = {role: i for i, role in enumerate(config.ROLES)}


def compute_hero_prior(heroes: list[dict], hero_ids: list[int]) -> np.ndarray:
    by_id = {int(h["id"]): h for h in heroes}
    prior = []
    for hero_id in hero_ids:
        hero = by_id.get(int(hero_id))
        if hero is None:
            prior.append(0.0)
            continue
        win_rate = float(hero.get("winRate", 0.0) or 0.0)
        pick_rate = max(0.0, float(hero.get("pickRate", 0.0) or 0.0))
        p = min(max(win_rate, 0.01), 0.99)
        strength = math.log(p / (1.0 - p))
        prior.append(strength * hero_reliability(pick_rate))
    return np.asarray(prior, dtype=float)


def compute_rank_priors(
    heroes: list[dict],
    hero_ids: list[int],
    mythic_prior: list[float],
) -> dict[str, list[float]] | None:
    """Compute per-tier shrunk Mythic-formula hero priors aligned to ``hero_ids``.

    Pins ``mythic`` to ``mythic_prior`` for exact identity. Returns ``None`` when
    no hero carries ``rankStats`` (e.g. legacy fixtures).
    """
    by_id = {int(h["id"]): h for h in heroes}
    if not any(isinstance(h.get("rankStats"), dict) for h in heroes):
        return None
    priors: dict[str, list[float]] = {}
    for tier in config.RANK_TIERS:
        if tier == config.DEFAULT_RANK_TIER:
            priors[tier] = [float(v) for v in mythic_prior]
            continue
        vec: list[float] = []
        for idx, hero_id in enumerate(hero_ids):
            hero = by_id.get(int(hero_id))
            stats = (hero.get("rankStats") or {}).get(tier) if isinstance(hero, dict) else None
            if not isinstance(stats, dict):
                vec.append(float(mythic_prior[idx]) if idx < len(mythic_prior) else 0.0)
                continue
            win_rate = float(stats.get("winRate", 0.0) or 0.0)
            pick_rate = max(0.0, float(stats.get("pickRate", 0.0) or 0.0))
            p = min(max(win_rate, 0.01), 0.99)
            strength = math.log(p / (1.0 - p))
            vec.append(float(round(strength * hero_reliability(pick_rate), 10)))
        priors[tier] = vec
    return priors


def hero_feature_vectors(heroes: list[dict], hero_ids: list[int]) -> dict[str, np.ndarray]:
    """Derive per-hero frontline, hard-CC, and early/late win-rate vectors aligned to hero_ids."""
    by_id = {int(h["id"]): h for h in heroes}
    frontline = []
    hard_cc = []
    early_wr = []
    late_wr = []
    for hero_id in hero_ids:
        hero = by_id.get(int(hero_id), {})
        roles = {str(r).lower() for r in (hero.get("roles") or [])}
        frontline.append(1.0 if ("tank" in roles or "fighter" in roles) else 0.0)
        traits = hero.get("traits") if isinstance(hero.get("traits"), dict) else {}
        try:
            cc_val = float(traits.get("hardCcSkills") or 0.0)
        except (TypeError, ValueError):
            cc_val = 0.0
        hard_cc.append(max(0.0, cc_val) if math.isfinite(cc_val) else 0.0)

        curves = hero.get("laneCurves") if isinstance(hero.get("laneCurves"), dict) else {}
        lane_early = []
        lane_late = []
        for buckets in curves.values():
            if not isinstance(buckets, list):
                continue
            eb = []
            lb = []
            for bucket in buckets:
                if not isinstance(bucket, dict):
                    continue
                rate = bucket.get("winRate")
                if not isinstance(rate, (int, float)) or isinstance(rate, bool) or not math.isfinite(rate):
                    continue
                b_min = bucket.get("min")
                b_max = bucket.get("max")
                if b_max is not None and isinstance(b_max, (int, float)) and b_max <= 14:
                    eb.append(float(rate))
                if b_min is not None and isinstance(b_min, (int, float)) and b_min >= 18:
                    lb.append(float(rate))
            if eb:
                lane_early.append(sum(eb) / len(eb))
            if lb:
                lane_late.append(sum(lb) / len(lb))
        early_wr.append(sum(lane_early) / len(lane_early) if lane_early else 0.5)
        late_wr.append(sum(lane_late) / len(lane_late) if lane_late else 0.5)

    return {
        "frontline": np.asarray(frontline, dtype=float),
        "hardCc": np.asarray(hard_cc, dtype=float),
        "earlyWr": np.asarray(early_wr, dtype=float),
        "lateWr": np.asarray(late_wr, dtype=float),
    }


def compute_pre_series_elo(
    games: list[dict],
    *,
    k_factor: float = config.ELO_K,
    initial: float = config.ELO_INITIAL,
) -> np.ndarray:
    """Chronological pre-series Team Elo difference (blue - red) / 400.

    Ratings are frozen across all games in the same series_id so games within a
    series never leak into each other.
    """
    n = len(games)
    if n == 0:
        return np.zeros(0, dtype=float)

    series_meta: dict[str, tuple[str, int, str]] = {}
    games_by_series: dict[str, list[tuple[int, dict]]] = {}
    for idx, game in enumerate(games):
        sid = str(game.get("series_id") or game.get("game_id") or f"game-{idx}")
        date_str = str(game.get("date") or "")
        games_by_series.setdefault(sid, []).append((idx, game))
        if sid not in series_meta:
            series_meta[sid] = (date_str, idx, sid)
        else:
            prev_date, prev_idx, _ = series_meta[sid]
            best_date = min(prev_date, date_str) if (prev_date and date_str) else (prev_date or date_str)
            series_meta[sid] = (best_date, min(prev_idx, idx), sid)

    ordered_sids = sorted(series_meta.keys(), key=lambda s: series_meta[s])
    ratings: dict[str, float] = {}
    elo_diff = np.zeros(n, dtype=float)

    for sid in ordered_sids:
        series_games = games_by_series[sid]
        for idx, game in series_games:
            bt = str(game.get("blue_team") or "").strip().lower()
            rt = str(game.get("red_team") or "").strip().lower()
            if bt and rt and bt != rt:
                elo_diff[idx] = (ratings.get(bt, initial) - ratings.get(rt, initial)) / 400.0
            else:
                elo_diff[idx] = 0.0
        for _, game in series_games:
            bt = str(game.get("blue_team") or "").strip().lower()
            rt = str(game.get("red_team") or "").strip().lower()
            winner = game.get("blue_win")
            if not bt or not rt or bt == rt or isinstance(winner, bool) or winner not in (0, 1):
                continue
            rb = ratings.get(bt, initial)
            rr = ratings.get(rt, initial)
            expected_blue = 1.0 / (1.0 + 10.0 ** ((rr - rb) / 400.0))
            y_val = float(winner)
            ratings[bt] = rb + k_factor * (y_val - expected_blue)
            ratings[rt] = rr + k_factor * ((1.0 - y_val) - (1.0 - expected_blue))

    return elo_diff


def compute_recency_weights(dates: list[str], half_life_days: float | None) -> np.ndarray:
    """Exponential recency weights relative to the latest valid date; missing dates get 1.0."""
    n = len(dates)
    if n == 0:
        return np.zeros(0, dtype=float)
    if half_life_days is None:
        return np.ones(n, dtype=float)
    half_life = float(half_life_days)
    if half_life <= 0:
        raise ValueError("half_life_days must be positive or None")

    parsed: list[datetime | None] = []
    for raw in dates:
        text = str(raw or "").strip()[:10]
        dt = None
        if len(text) == 10:
            try:
                dt = datetime.strptime(text, "%Y-%m-%d")
            except ValueError:
                dt = None
        parsed.append(dt)

    valid_dates = [dt for dt in parsed if dt is not None]
    if not valid_dates:
        return np.ones(n, dtype=float)
    ref_date = max(valid_dates)
    weights = np.ones(n, dtype=float)
    for i, dt in enumerate(parsed):
        if dt is None:
            weights[i] = 1.0
        else:
            days_ago = max(0.0, float((ref_date - dt).days))
            weights[i] = 2.0 ** (-days_ago / half_life)
    return weights


def compute_sample_weights(
    dates: list[str],
    tiers: list[str] | None,
    half_life_days: float | None,
    a_tier_weight: float = 1.0,
) -> np.ndarray:
    """Combine exponential recency decay with optional A-tier sample weighting."""
    weight_a = float(a_tier_weight)
    if weight_a <= 0:
        raise ValueError("a_tier_weight must be positive")
    weights = compute_recency_weights(dates, half_life_days)
    if tiers is None or abs(weight_a - 1.0) <= 1e-12:
        return weights
    tier_mult = np.asarray(
        [weight_a if str(t).strip().upper().startswith("A") else 1.0 for t in tiers],
        dtype=float,
    )
    return weights * tier_mult


def matchup_features(
    team_a_idx: list[int] | tuple[int, ...],
    team_b_idx: list[int] | tuple[int, ...],
    *,
    hero_count: int,
    hero_prior: np.ndarray,
    ally_matrix: np.ndarray,
    counter_matrix: np.ndarray,
    hero_frontline: np.ndarray,
    hero_hard_cc: np.ndarray,
    hero_early_wr: np.ndarray,
    hero_late_wr: np.ndarray,
) -> np.ndarray:
    """Build one antisymmetric feature row: [hero_diff(H), other_raw(7)]."""
    team_a = [int(i) for i in team_a_idx]
    team_b = [int(i) for i in team_b_idx]
    if len(team_a) != 5 or len(team_b) != 5:
        raise ValueError("Each team must contain exactly 5 heroes")
    if len(set(team_a)) != 5 or len(set(team_b)) != 5:
        raise ValueError("A team cannot contain duplicate heroes")
    if set(team_a) & set(team_b):
        raise ValueError("Teams cannot share heroes")
    if any(i < 0 or i >= hero_count for i in team_a + team_b):
        raise ValueError("Hero index out of range")

    features = np.zeros(hero_count + OTHER_COUNT, dtype=np.float64)
    a_sorted = sorted(team_a)
    b_sorted = sorted(team_b)
    for idx in team_a:
        features[idx] = 1.0
    for idx in team_b:
        features[idx] = -1.0

    prior = np.asarray(hero_prior, dtype=float)
    ally = np.asarray(ally_matrix, dtype=float)
    counter = np.asarray(counter_matrix, dtype=float)
    frontline = np.asarray(hero_frontline, dtype=float)
    hard_cc = np.asarray(hero_hard_cc, dtype=float)
    early_wr = np.asarray(hero_early_wr, dtype=float)
    late_wr = np.asarray(hero_late_wr, dtype=float)

    meta_raw = float(np.sum(prior[a_sorted]) - np.sum(prior[b_sorted]))

    def pair_sum(team: list[int]) -> float:
        total = 0.0
        for i, j in combinations(team, 2):
            total += float(ally[i, j])
        return total

    ally_raw = pair_sum(a_sorted) - pair_sum(b_sorted)

    # Canonical mixed-pair loop keeps the result exactly antisymmetric under A<->B swaps.
    a_set, b_set = set(a_sorted), set(b_sorted)
    mixed = sorted(a_set | b_set)
    counter_raw = 0.0
    for pos, i in enumerate(mixed):
        for j in mixed[pos + 1 :]:
            if i in a_set and j in b_set:
                counter_raw += float(counter[i, j])
            elif i in b_set and j in a_set:
                counter_raw -= float(counter[i, j])

    frontline_raw = min(float(np.sum(frontline[a_sorted])), 2.0) - min(
        float(np.sum(frontline[b_sorted])), 2.0
    )
    hard_cc_raw = math.log1p(max(0.0, float(np.sum(hard_cc[a_sorted])))) - math.log1p(
        max(0.0, float(np.sum(hard_cc[b_sorted])))
    )
    early_raw = float(np.sum(early_wr[a_sorted]) - np.sum(early_wr[b_sorted]))
    late_raw = float(np.sum(late_wr[a_sorted]) - np.sum(late_wr[b_sorted]))

    features[hero_count] = meta_raw
    features[hero_count + 1] = ally_raw
    features[hero_count + 2] = counter_raw
    features[hero_count + 3] = frontline_raw
    features[hero_count + 4] = hard_cc_raw
    features[hero_count + 5] = early_raw
    features[hero_count + 6] = late_raw
    return features


def build_training_data(heroes: list[dict], meta: dict, games: list[dict]) -> dict:
    hero_ids = [int(x) for x in meta.get("heroIds") or sorted(int(h["id"]) for h in heroes)]
    hero_count = len(hero_ids)
    index_by_id = {hero_id: i for i, hero_id in enumerate(hero_ids)}
    prior = compute_hero_prior(heroes, hero_ids)
    vectors = hero_feature_vectors(heroes, hero_ids)
    ally = np.asarray(meta.get("allyMatrix") or np.zeros((hero_count, hero_count)), dtype=float)
    counter = np.asarray(meta.get("counterMatrix") or np.zeros((hero_count, hero_count)), dtype=float)
    if ally.shape != (hero_count, hero_count) or counter.shape != (hero_count, hero_count):
        raise ValueError("Pair matrices do not match heroIds")

    name_to_idx: dict[str, int] = {}
    for hero in heroes:
        idx = index_by_id.get(int(hero["id"]))
        if idx is not None:
            name_to_idx[normalize_name(hero["name"])] = idx

    rows: list[np.ndarray] = []
    labels: list[float] = []
    series_ids: list[str] = []
    dates: list[str] = []
    game_ids: list[str] = []
    tiers: list[str] = []
    is_tier1: list[bool] = []
    valid_games: list[dict] = []
    pick_counts = np.zeros(hero_count, dtype=int)
    unresolved: set[str] = set()
    skipped = 0

    for position, game in enumerate(games):
        h1 = game.get("blue_heroes")
        h2 = game.get("red_heroes")
        winner = game.get("blue_win")
        if not isinstance(h1, list) or not isinstance(h2, list) or len(h1) != 5 or len(h2) != 5:
            skipped += 1
            continue
        if isinstance(winner, bool) or winner not in (0, 1):
            skipped += 1
            continue
        raw_names = [str(name) for name in list(h1) + list(h2)]
        unknown = [name for name in raw_names if normalize_name(name) not in name_to_idx]
        if unknown:
            unresolved.update(unknown)
            skipped += 1
            continue
        team_a = [name_to_idx[normalize_name(name)] for name in h1]
        team_b = [name_to_idx[normalize_name(name)] for name in h2]
        if len(set(team_a)) != 5 or len(set(team_b)) != 5 or len(set(team_a) | set(team_b)) != 10:
            skipped += 1
            continue

        rows.append(
            matchup_features(
                team_a,
                team_b,
                hero_count=hero_count,
                hero_prior=prior,
                ally_matrix=ally,
                counter_matrix=counter,
                hero_frontline=vectors["frontline"],
                hero_hard_cc=vectors["hardCc"],
                hero_early_wr=vectors["earlyWr"],
                hero_late_wr=vectors["lateWr"],
            )
        )
        for idx in team_a + team_b:
            pick_counts[idx] += 1
        labels.append(float(int(winner)))
        game_id = str(game.get("game_id") or f"game-{position}")
        game_ids.append(game_id)
        series_ids.append(str(game.get("series_id") or game_id))
        dates.append(str(game.get("date") or ""))
        raw_tier = str(game.get("tier") or "S").strip().upper()
        tiers.append("A" if raw_tier.startswith("A") else "S")
        is_tier1.append(bool(game.get("isTier1", False)))
        valid_games.append(game)

    X = np.asarray(rows, dtype=float) if rows else np.zeros((0, hero_count + OTHER_COUNT))
    y = np.asarray(labels, dtype=float)
    elo_diff = compute_pre_series_elo(valid_games)
    return {
        "heroIds": hero_ids,
        "X": X,
        "y": y,
        "eloDiff": elo_diff,
        "heroVectors": vectors,
        "heroPickCounts": pick_counts,
        "seriesIds": series_ids,
        "dates": dates,
        "gameIds": game_ids,
        "tiers": tiers,
        "isTier1": np.asarray(is_tier1, dtype=bool),
        "skipped": skipped,
        "unresolved": sorted(unresolved),
        "blueWinRate": float(np.mean(y)) if len(y) else None,
    }


def make_group_folds(series_ids: list[str], n_folds: int = 5, seed: int = 17) -> np.ndarray:
    ids = [str(s) for s in series_ids]
    unique, counts = np.unique(ids, return_counts=True)
    if len(unique) == 0:
        return np.zeros(0, dtype=int)
    k = max(1, min(int(n_folds), len(unique)))
    count_map = {str(s): int(c) for s, c in zip(unique, counts)}
    rng = np.random.default_rng(seed)
    shuffled = [str(unique[i]) for i in rng.permutation(len(unique))]
    shuffled.sort(key=lambda s: -count_map[s])
    fold_counts = [0] * k
    series_fold: dict[str, int] = {}
    for sid in shuffled:
        fold = min(range(k), key=lambda f: (fold_counts[f], f))
        series_fold[sid] = fold
        fold_counts[fold] += count_map[sid]
    return np.asarray([series_fold[sid] for sid in ids], dtype=int)


def fit_model(
    X: np.ndarray,
    y: np.ndarray,
    hero_prior: np.ndarray,
    *,
    hero_count: int,
    gamma: float,
    l2_hero: float,
    l2_other: float,
    offset: np.ndarray | None = None,
    sample_weight: np.ndarray | None = None,
) -> dict:
    X = np.asarray(X, dtype=float)
    y = np.asarray(y, dtype=float).ravel()
    prior = np.asarray(hero_prior, dtype=float)
    n, dims = X.shape
    if n == 0:
        raise ValueError("Cannot fit a model without training rows")
    other_count = dims - hero_count
    if other_count < 0 or len(prior) != hero_count:
        raise ValueError("Feature dimensions do not match hero_count")

    if offset is None:
        base_offset = np.zeros(n, dtype=float)
    else:
        base_offset = np.asarray(offset, dtype=float).ravel()
        if base_offset.size != n:
            raise ValueError("offset length must match training rows")

    if sample_weight is None:
        w_norm = np.full(n, 1.0 / n, dtype=float)
    else:
        sw = np.asarray(sample_weight, dtype=float).ravel()
        if sw.size != n:
            raise ValueError("sample_weight length must match training rows")
        sw = np.maximum(sw, 0.0)
        total_w = float(np.sum(sw))
        w_norm = sw / total_w if total_w > 0 else np.full(n, 1.0 / n, dtype=float)

    X_hero = X[:, :hero_count]
    X_other = X[:, hero_count:]
    if other_count:
        scales = np.maximum(np.std(X_other, axis=0), 1e-6)
        X_other_scaled = X_other / scales
    else:
        scales = np.zeros(0, dtype=float)
        X_other_scaled = X_other

    center = gamma * prior
    theta0 = np.concatenate([center, np.zeros(other_count)])

    def objective(theta: np.ndarray) -> tuple[float, np.ndarray]:
        w_hero = theta[:hero_count]
        w_other = theta[hero_count:]
        z = base_offset + X_hero @ w_hero + (X_other_scaled @ w_other if other_count else 0.0)
        data_loss = float(np.sum(w_norm * (np.logaddexp(0.0, z) - y * z)))
        diff = w_hero - center
        reg = 0.5 * l2_hero * float(diff @ diff) + 0.5 * l2_other * float(w_other @ w_other)
        grad_z = w_norm * (expit(z) - y)
        grad_hero = X_hero.T @ grad_z + l2_hero * diff
        grad_other = (
            X_other_scaled.T @ grad_z + l2_other * w_other
            if other_count
            else np.zeros(0, dtype=float)
        )
        return data_loss + reg, np.concatenate([grad_hero, grad_other])

    result = minimize(
        objective,
        theta0,
        jac=True,
        method="L-BFGS-B",
        options={"maxiter": 1000, "ftol": 1e-12, "gtol": 1e-8},
    )
    theta = np.asarray(result.x, dtype=float)
    return {
        "wHero": theta[:hero_count].copy(),
        "wOther": theta[hero_count:].copy(),
        "scales": scales.copy(),
    }


def predict_logit(fitted: dict, X: np.ndarray, hero_count: int) -> np.ndarray:
    X = np.asarray(X, dtype=float)
    if X.ndim == 1:
        X = X.reshape(1, -1)
    w_hero = np.asarray(fitted["wHero"], dtype=float)
    w_other = np.asarray(fitted["wOther"], dtype=float)
    scales = np.asarray(fitted["scales"], dtype=float)
    z = X[:, :hero_count] @ w_hero
    if w_other.size:
        z = z + (X[:, hero_count:] / scales) @ w_other
    return np.asarray(z, dtype=float)


def fit_temperature(z: np.ndarray, y: np.ndarray) -> float:
    z = np.asarray(z, dtype=float).ravel()
    y = np.asarray(y, dtype=float).ravel()
    if z.size == 0:
        return 1.0

    def nll(temperature: float) -> float:
        scaled = z / temperature
        return float(np.mean(np.logaddexp(0.0, scaled) - y * scaled))

    result = minimize_scalar(
        nll, bounds=(0.05, 20.0), method="bounded", options={"xatol": 1e-6}
    )
    value = float(result.x)
    return value if math.isfinite(value) else 1.0


def fit_residual_temperature(
    base_logit: np.ndarray, draft_logit: np.ndarray, y: np.ndarray
) -> float:
    """Fit temperature applied only to L2-shrunk draft_logit on top of unregularized base_logit."""
    base = np.asarray(base_logit, dtype=float).ravel()
    draft = np.asarray(draft_logit, dtype=float).ravel()
    y = np.asarray(y, dtype=float).ravel()
    if draft.size == 0 or not np.any(np.abs(draft) > 1e-15):
        return 1.0

    def nll(temperature: float) -> float:
        z = base + draft / temperature
        return float(np.mean(np.logaddexp(0.0, z) - y * z))

    result = minimize_scalar(
        nll, bounds=(0.05, 20.0), method="bounded", options={"xatol": 1e-6}
    )
    value = float(result.x)
    return value if math.isfinite(value) else 1.0


def apply_unseen_hero_fallback(
    w_hero: np.ndarray,
    hero_prior: np.ndarray,
    hero_pick_counts: np.ndarray,
    *,
    gamma: float,
) -> tuple[np.ndarray, float, int]:
    """Give zero-pro-pick heroes a scaled Mythic-prior fallback when gamma == 0."""
    adjusted = np.asarray(w_hero, dtype=float).copy()
    prior = np.asarray(hero_prior, dtype=float).ravel()
    counts = np.asarray(hero_pick_counts, dtype=int).ravel()
    unseen_mask = counts == 0
    seen_mask = counts > 0
    unseen_count = int(unseen_mask.sum())
    if unseen_count == 0 or abs(float(gamma)) > 1e-12:
        return adjusted, 0.0, unseen_count
    if not seen_mask.any():
        return adjusted, 0.0, unseen_count
    std_w = float(np.std(adjusted[seen_mask]))
    std_p = float(np.std(prior[seen_mask]))
    if not math.isfinite(std_w) or not math.isfinite(std_p) or std_p <= 1e-12 or std_w <= 1e-12:
        return adjusted, 0.0, unseen_count
    scale = min(max(0.5 * (std_w / std_p), 0.0), 1.0)
    adjusted[unseen_mask] = scale * prior[unseen_mask]
    return adjusted, float(scale), unseen_count


def build_ranked_lens(hero_count: int) -> dict:
    """Empirical-Bayes current-patch Mythic ranked lens (unit scales)."""
    weights = [float(config.RANKED_LENS_WEIGHTS.get(name, 0.0)) for name in config.OTHER_FEATURES]
    return {
        "label": "Ranked (Mythic)",
        "description": (
            "Current-patch Mythic hero prior, ally synergy, enemy counters and frontline/CC "
            "guardrails."
        ),
        "calibratedOn": "empirical-mythic",
        "heroWeights": [0.0] * hero_count,
        "otherWeights": weights,
        "otherScales": [1.0] * len(config.OTHER_FEATURES),
        "temperature": round(1.0 / config.RANKED_CHANCE_STRETCH, 8),
    }


def metrics_from_probs(y: np.ndarray, p: np.ndarray) -> dict:
    y = np.asarray(y, dtype=float).ravel()
    p = np.asarray(p, dtype=float).ravel()
    n = int(y.size)
    if n == 0:
        return {"logLoss": 0.0, "brier": 0.0, "accuracy": 0.0, "n": 0}
    clipped = np.clip(p, 1e-15, 1.0 - 1e-15)
    log_loss = float(np.mean(-(y * np.log(clipped) + (1.0 - y) * np.log(1.0 - clipped))))
    brier = float(np.mean((p - y) ** 2))
    accuracy = float(np.mean((p >= 0.5).astype(float) == y))
    return {"logLoss": log_loss, "brier": brier, "accuracy": accuracy, "n": n}


def calibration_bins(y: np.ndarray, p: np.ndarray, bins: int = 10) -> list[dict]:
    y = np.asarray(y, dtype=float).ravel()
    p = np.asarray(p, dtype=float).ravel()
    if y.size == 0 or bins < 1:
        return []
    edges = np.linspace(0.0, 1.0, bins + 1)
    result: list[dict] = []
    for b in range(bins):
        lo, hi = float(edges[b]), float(edges[b + 1])
        if b == bins - 1:
            mask = (p >= lo) & (p <= hi)
        else:
            mask = (p >= lo) & (p < hi)
        count = int(mask.sum())
        if count == 0:
            continue
        result.append(
            {
                "lo": lo,
                "hi": hi,
                "n": count,
                "predicted": float(p[mask].mean()),
                "observed": float(y[mask].mean()),
            }
        )
    return result


def _oof_logits(
    X: np.ndarray,
    y: np.ndarray,
    folds: np.ndarray,
    prior: np.ndarray,
    hero_count: int,
    gamma: float,
    l2_hero: float,
    l2_other: float,
    *,
    elo_diff: np.ndarray | None = None,
    sample_weight: np.ndarray | None = None,
    hero_only: bool = False,
) -> tuple[np.ndarray, np.ndarray]:
    """Return (oof_elo_logit, oof_draft_logit) across grouped folds."""
    oof_elo = np.zeros(len(y), dtype=float)
    oof_draft = np.zeros(len(y), dtype=float)
    for fold in range(int(folds.max()) + 1):
        test_mask = folds == fold
        train_mask = ~test_mask
        if not test_mask.any():
            continue
        if not train_mask.any():
            raise ValueError("A cross-validation fold has no training rows")
        X_train = X[train_mask, :hero_count] if hero_only else X[train_mask]
        X_test = X[test_mask, :hero_count] if hero_only else X[test_mask]
        if elo_diff is not None:
            w_elo = _fit_single_scalar(elo_diff[train_mask], y[train_mask])
            offset_train = w_elo * elo_diff[train_mask]
            oof_elo[test_mask] = w_elo * elo_diff[test_mask]
        else:
            offset_train = None
        sw_train = sample_weight[train_mask] if sample_weight is not None else None
        fitted = fit_model(
            X_train,
            y[train_mask],
            prior,
            hero_count=hero_count,
            gamma=gamma,
            l2_hero=l2_hero,
            l2_other=0.0 if hero_only else l2_other,
            offset=offset_train,
            sample_weight=sw_train,
        )
        oof_draft[test_mask] = predict_logit(fitted, X_test, hero_count)
    return oof_elo, oof_draft


def select_variant(full_loss: float, hero_loss: float, tol: float = config.PARSIMONY_TOL) -> str:
    """Pick the hero-only variant when it is better or full is better by at most tol."""
    if hero_loss <= full_loss + tol:
        return "hero_only"
    return "full"


def _tune_variant(
    X: np.ndarray,
    y: np.ndarray,
    folds: np.ndarray,
    prior: np.ndarray,
    hero_count: int,
    *,
    elo_diff: np.ndarray,
    dates: list[str],
    hero_only: bool,
    grid: list[tuple[Any, ...]],
    tiers: list[str] | None = None,
    eval_mask: np.ndarray | None = None,
) -> dict:
    weight_cache: dict[tuple[float | None, float], np.ndarray] = {}
    best = None
    for entry in grid:
        if len(entry) == 5:
            gamma, l2_hero, l2_other, half_life, a_tier_weight = entry
        else:
            gamma, l2_hero, l2_other, half_life = entry
            a_tier_weight = 1.0
        cache_key = (half_life, float(a_tier_weight))
        if cache_key not in weight_cache:
            weight_cache[cache_key] = compute_sample_weights(
                dates, tiers, half_life, a_tier_weight
            )
        sw = weight_cache[cache_key]
        oof_elo, oof_draft = _oof_logits(
            X,
            y,
            folds,
            prior,
            hero_count,
            gamma,
            l2_hero,
            0.0 if hero_only else l2_other,
            elo_diff=elo_diff,
            sample_weight=sw,
            hero_only=hero_only,
        )
        if eval_mask is not None:
            y_eval = y[eval_mask]
            elo_eval = oof_elo[eval_mask]
            draft_eval = oof_draft[eval_mask]
        else:
            y_eval = y
            elo_eval = oof_elo
            draft_eval = oof_draft

        elo_draft_temp = fit_residual_temperature(elo_eval, draft_eval, y_eval)
        p_elo_draft_all = expit(oof_elo + oof_draft / elo_draft_temp)
        p_elo_draft_eval = p_elo_draft_all[eval_mask] if eval_mask is not None else p_elo_draft_all
        elo_draft_metrics = metrics_from_probs(y_eval, p_elo_draft_eval)
        all_elo_draft_metrics = (
            metrics_from_probs(y, p_elo_draft_all) if eval_mask is not None else elo_draft_metrics
        )

        draft_temp = fit_temperature(draft_eval, y_eval)
        p_draft_all = expit(oof_draft / draft_temp)
        p_draft_eval = p_draft_all[eval_mask] if eval_mask is not None else p_draft_all
        draft_metrics = metrics_from_probs(y_eval, p_draft_eval)
        all_draft_metrics = (
            metrics_from_probs(y, p_draft_all) if eval_mask is not None else draft_metrics
        )

        primary_loss = elo_draft_metrics["logLoss"]
        secondary_loss = draft_metrics["logLoss"]
        better = False
        if best is None:
            better = True
        elif primary_loss < best["loss"] - 1e-12:
            better = True
        elif (
            abs(primary_loss - best["loss"]) <= 1e-12
            and secondary_loss < best["draftLoss"] - 1e-12
        ):
            better = True
        if better:
            best = {
                "loss": primary_loss,
                "draftLoss": secondary_loss,
                "oofElo": oof_elo,
                "oofDraft": oof_draft,
                "gamma": float(gamma),
                "l2Hero": float(l2_hero),
                "l2Other": 0.0 if hero_only else float(l2_other),
                "halfLifeDays": float(half_life) if half_life is not None else None,
                "aTierWeight": float(a_tier_weight),
                "temperature": draft_temp,
                "eloDraftTemperature": elo_draft_temp,
                "pDraft": p_draft_eval,
                "pEloPlusDraft": p_elo_draft_eval,
                "eloPlusDraftMetrics": elo_draft_metrics,
                "draftOnlyMetrics": draft_metrics,
                "allEloPlusDraftMetrics": all_elo_draft_metrics,
                "allDraftOnlyMetrics": all_draft_metrics,
            }
    assert best is not None
    return best


def _fit_single_scalar(signal: np.ndarray, y: np.ndarray) -> float:
    if len(y) == 0:
        return 0.0
    if not np.any(np.abs(signal) > 1e-15):
        return 0.0

    def nll(weight: float) -> float:
        z = weight * signal
        return float(np.mean(np.logaddexp(0.0, z) - y * z))

    result = minimize_scalar(nll, bounds=(-100.0, 100.0), method="bounded", options={"xatol": 1e-8})
    value = float(result.x)
    return value if math.isfinite(value) else 0.0


def _series_first_dates(series_ids: list[str], dates: list[str]) -> dict[str, str]:
    first_date: dict[str, str] = {}
    for sid, date in zip(series_ids, dates):
        if sid not in first_date:
            first_date[sid] = date
        elif date and (not first_date[sid] or date < first_date[sid]):
            first_date[sid] = date
    return first_date


def _round(value: Any, digits: int = 8) -> Any:
    if isinstance(value, (float, np.floating)):
        number = float(value)
        return round(number, digits) if math.isfinite(number) else 0.0
    return value


def _round_metrics(metrics: dict) -> dict:
    return {key: _round(value) if key != "n" else int(value) for key, value in metrics.items()}


def _round_calibration(bins: list[dict]) -> list[dict]:
    return [
        {
            "lo": _round(b["lo"]),
            "hi": _round(b["hi"]),
            "n": int(b["n"]),
            "predicted": _round(b["predicted"]),
            "observed": _round(b["observed"]),
        }
        for b in bins
    ]


def _write_json(path: Path, payload: Any) -> None:
    with path.open("w", encoding="utf-8") as handle:
        json.dump(payload, handle, ensure_ascii=False, indent=2, sort_keys=True)
        handle.write("\n")


def _chronological_split(series_ids: list[str], dates: list[str], is_tier1: np.ndarray) -> dict:
    """Hold out the latest 20% of series (Tier-1 series only when tiers are mixed).

    With a Tier-1 holdout, training rows are strictly dated before the first held-out
    series. Both masks are empty when there are too few series to split.
    """
    n = len(series_ids)
    first_date = _series_first_dates(series_ids, dates)
    tier1_series = sorted({sid for sid, flag in zip(series_ids, is_tier1) if flag})
    use_tier1 = (
        len(tier1_series) >= int(config.TIER1_CHRONO_MIN_SERIES) and int((~is_tier1).sum()) > 0
    )
    split = {
        "scope": "tier1" if use_tier1 else "all",
        "cutoffDate": "",
        "train": np.zeros(n, dtype=bool),
        "test": np.zeros(n, dtype=bool),
    }
    scope_series = tier1_series if use_tier1 else sorted(set(series_ids))
    ordered = sorted(scope_series, key=lambda s: (first_date.get(s, ""), s))
    holdout_count = max(1, int(round(0.2 * len(ordered))))
    if len(ordered) - holdout_count < 1:
        return split
    held_out = set(ordered[-holdout_count:])
    in_holdout = np.asarray([sid in held_out for sid in series_ids], dtype=bool)
    if not use_tier1:
        return {**split, "train": ~in_holdout, "test": in_holdout}
    cutoff = min((first_date[s] for s in held_out if first_date.get(s)), default="")
    before_cutoff = np.asarray([not cutoff or (bool(d) and d < cutoff) for d in dates], dtype=bool)
    return {
        **split,
        "cutoffDate": cutoff,
        "train": ~in_holdout & before_cutoff,
        "test": in_holdout & is_tier1,
    }


def _ranked_model_fields(
    heroes: list[dict], meta: dict, hero_ids: list[int], prior: np.ndarray, vectors: dict
) -> dict:
    """Every model.json field that comes from the current ranked data, not from pro games."""

    def rounded(values: Any, digits: int = 10) -> list[float]:
        return [float(round(v, digits)) for v in values]

    hero_prior = rounded(prior)
    fields = {
        "heroIds": hero_ids,
        "heroPrior": hero_prior,
        "heroFrontline": rounded(vectors["frontline"], 6),
        "heroHardCc": rounded(vectors["hardCc"], 6),
        "heroEarlyWr": rounded(vectors["earlyWr"]),
        "heroLateWr": rounded(vectors["lateWr"]),
        "allyMatrix": [rounded(row) for row in np.asarray(meta["allyMatrix"], dtype=float)],
        "counterMatrix": [rounded(row) for row in np.asarray(meta["counterMatrix"], dtype=float)],
        "otherNames": list(config.OTHER_FEATURES),
    }
    rank_priors = compute_rank_priors(heroes, hero_ids, hero_prior)
    if rank_priors is not None:
        fields["rankPriors"] = rank_priors
    return fields


def _ranked_lens_metrics(X: np.ndarray, y: np.ndarray, hero_count: int, holdout: np.ndarray) -> dict:
    """Cross-check the ranked lens on pro outcomes and describe its spread on real boards."""
    lens = build_ranked_lens(hero_count)
    fitted = {
        "wHero": np.asarray(lens["heroWeights"], dtype=float),
        "wOther": np.asarray(lens["otherWeights"], dtype=float),
        "scales": np.asarray(lens["otherScales"], dtype=float),
    }
    z = predict_logit(fitted, X, hero_count)
    p = expit(z / float(lens["temperature"]))
    spread = {
        f"p{q:02d}": _round(float(np.percentile(p, q)), 6) for q in (1, 5, 25, 50, 75, 95, 99)
    }
    return {
        "kind": "empirical-bayes-mythic",
        "metaPickShrink": float(config.META_PICK_SHRINK),
        "weights": dict(config.RANKED_LENS_WEIGHTS),
        "chanceStretch": config.RANKED_CHANCE_STRETCH,
        "boardSpread": {**spread, "stdLogit": _round(float(np.std(z)), 6)},
        "proCheck": {
            "chronologicalHoldout": (
                _round_metrics(metrics_from_probs(y[holdout], p[holdout])) if holdout.any() else None
            ),
            "allGames": _round_metrics(metrics_from_probs(y, p)),
        },
    }


def _hero_coverage(pick_counts: np.ndarray) -> dict:
    return {"heroesWithAnyPick": int(np.count_nonzero(pick_counts > 0)), "totalHeroes": len(pick_counts)}


def _load_training_inputs(processed_dir: str | Path) -> tuple[list[dict], dict, list[dict]]:
    heroes, meta, games = (
        json.loads((Path(processed_dir) / name).read_text(encoding="utf-8"))
        for name in ("heroes.json", "meta.json", "pro_games.json")
    )
    return heroes, meta, games


def refresh_ranked(processed_dir: str | Path, output_dir: str | Path) -> dict:
    """Rebuild everything ranked in the existing model and carry the Pro lens over by hero ID.

    Used by ``refresh --no-train``. Heroes the Pro lens has never seen get a neutral weight
    until the next training run.
    """
    output_dir = Path(output_dir)
    model_path = output_dir / "model.json"
    metrics_path = output_dir / "model_metrics.json"
    if not model_path.is_file() or not metrics_path.is_file():
        raise ValueError("No trained model to reuse; run refresh without --no-train first")
    model = json.loads(model_path.read_text(encoding="utf-8"))
    metrics = json.loads(metrics_path.read_text(encoding="utf-8"))
    kind = (model.get("training") or {}).get("modelKind")
    if kind != "hero_only":
        raise ValueError(
            f"The Pro lens is '{kind}', whose weights depend on ranked data; "
            "run refresh without --no-train"
        )

    heroes, meta, games = _load_training_inputs(processed_dir)
    data = build_training_data(heroes, meta, games)
    hero_ids = data["heroIds"]
    prior = compute_hero_prior(heroes, hero_ids)
    known = dict(zip(model["heroIds"], model["lenses"]["pro"]["heroWeights"]))
    pro_weights = [known.get(hero_id, 0.0) for hero_id in hero_ids]

    model.pop("rankPriors", None)
    model.update(_ranked_model_fields(heroes, meta, hero_ids, prior, data["heroVectors"]))
    model["heroWeights"] = pro_weights
    model["lenses"]["pro"]["heroWeights"] = pro_weights
    model["lenses"]["ranked"] = build_ranked_lens(len(hero_ids))
    split = _chronological_split(data["seriesIds"], data["dates"], data["isTier1"])
    metrics["rankedLens"] = _ranked_lens_metrics(data["X"], data["y"], len(hero_ids), split["test"])
    metrics["heroCoverage"] = _hero_coverage(data["heroPickCounts"])

    _write_json(model_path, model)
    _write_json(metrics_path, metrics)
    return metrics


def train_and_validate(processed_dir: str | Path, output_dir: str | Path) -> dict:
    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)

    heroes, meta, games = _load_training_inputs(processed_dir)
    data = build_training_data(heroes, meta, games)
    X = data["X"]
    y = data["y"]
    elo_diff = data["eloDiff"]
    hero_ids = data["heroIds"]
    vectors = data["heroVectors"]
    pick_counts = data["heroPickCounts"]
    hero_count = len(hero_ids)
    if X.shape[0] == 0:
        raise ValueError("No valid pro games available for training")
    series_ids = data["seriesIds"]
    dates = data["dates"]
    tiers = data["tiers"]
    is_tier1 = data["isTier1"]
    unique_series = sorted(set(series_ids))
    if len(unique_series) < 2:
        raise ValueError("At least two pro series are required for grouped validation")

    tier_counts: dict[str, int] = {}
    for tier in tiers:
        tier_counts[tier] = tier_counts.get(tier, 0) + 1
    tier_counts = dict(sorted(tier_counts.items()))
    has_a_tier = "A" in tier_counts
    a_weight_grid = tuple(config.A_TIER_WEIGHT_GRID) if has_a_tier else (1.0,)
    use_tier1_cv = (
        int(is_tier1.sum()) >= int(config.TIER1_OOF_MIN_GAMES)
        and int((~is_tier1).sum()) > 0
    )
    eval_mask = is_tier1 if use_tier1_cv else None
    cv_eval_scope = "tier1" if use_tier1_cv else "all"

    prior = compute_hero_prior(heroes, hero_ids)
    folds = make_group_folds(series_ids, n_folds=config.CV_FOLDS, seed=config.TRAIN_SEED)
    actual_folds = int(folds.max()) + 1

    full_grid = [
        (gamma, l2_hero, l2_other, half_life, a_weight)
        for a_weight in a_weight_grid
        for half_life in config.RECENCY_HALF_LIFE_GRID
        for gamma in config.FULL_GAMMA_GRID
        for l2_hero in config.FULL_L2_HERO_GRID
        for l2_other in config.FULL_L2_OTHER_GRID
    ]
    hero_grid = [
        (gamma, l2_hero, 0.0, half_life, a_weight)
        for a_weight in a_weight_grid
        for half_life in config.RECENCY_HALF_LIFE_GRID
        for gamma in config.HERO_ONLY_GAMMA_GRID
        for l2_hero in config.HERO_ONLY_L2_HERO_GRID
    ]
    full = _tune_variant(
        X,
        y,
        folds,
        prior,
        hero_count,
        elo_diff=elo_diff,
        dates=dates,
        hero_only=False,
        grid=full_grid,
        tiers=tiers,
        eval_mask=eval_mask,
    )
    hero_only = _tune_variant(
        X,
        y,
        folds,
        prior,
        hero_count,
        elo_diff=elo_diff,
        dates=dates,
        hero_only=True,
        grid=hero_grid,
        tiers=tiers,
        eval_mask=eval_mask,
    )
    kind = select_variant(
        full["eloPlusDraftMetrics"]["logLoss"],
        hero_only["eloPlusDraftMetrics"]["logLoss"],
    )
    selected = hero_only if kind == "hero_only" else full
    gamma = selected["gamma"]
    l2_hero = selected["l2Hero"]
    l2_other = selected["l2Other"]
    half_life = selected["halfLifeDays"]
    a_tier_weight = selected["aTierWeight"]
    temperature = selected["temperature"]
    elo_draft_temp = selected["eloDraftTemperature"]
    cv_draft_metrics = selected["draftOnlyMetrics"]
    cv_elo_draft_metrics = selected["eloPlusDraftMetrics"]
    y_cv_eval = y[eval_mask] if eval_mask is not None else y
    calibration = calibration_bins(y_cv_eval, selected["pDraft"], bins=10)

    # Baselines on identical folds (and identical eval_mask when Tier-1 scoped).
    p_constant = np.full(len(y_cv_eval), 0.5, dtype=float)
    constant_metrics = metrics_from_probs(y_cv_eval, p_constant)

    prior_signal = X[:, hero_count] + X[:, hero_count + 1] + X[:, hero_count + 2]
    meta_oof_z = np.zeros(len(y), dtype=float)
    elo_only_oof_z = np.zeros(len(y), dtype=float)
    for fold in range(actual_folds):
        test_mask = folds == fold
        train_mask = ~test_mask
        if not test_mask.any():
            continue
        weight = _fit_single_scalar(prior_signal[train_mask], y[train_mask])
        meta_oof_z[test_mask] = weight * prior_signal[test_mask]
        w_elo = _fit_single_scalar(elo_diff[train_mask], y[train_mask])
        elo_only_oof_z[test_mask] = w_elo * elo_diff[test_mask]
    meta_eval_z = meta_oof_z[eval_mask] if eval_mask is not None else meta_oof_z
    elo_eval_z = elo_only_oof_z[eval_mask] if eval_mask is not None else elo_only_oof_z
    meta_temperature = fit_temperature(meta_eval_z, y_cv_eval)
    meta_metrics = metrics_from_probs(y_cv_eval, expit(meta_eval_z / meta_temperature))
    elo_only_metrics = metrics_from_probs(y_cv_eval, expit(elo_eval_z))

    _, fixed_hero_oof_z = _oof_logits(
        X,
        y,
        folds,
        prior,
        hero_count,
        config.FIXED_HERO_ONLY_GAMMA,
        config.FIXED_HERO_ONLY_L2_HERO,
        0.0,
        elo_diff=None,
        sample_weight=None,
        hero_only=True,
    )
    fixed_eval_z = fixed_hero_oof_z[eval_mask] if eval_mask is not None else fixed_hero_oof_z
    fixed_hero_temperature = fit_temperature(fixed_eval_z, y_cv_eval)
    fixed_hero_metrics = metrics_from_probs(
        y_cv_eval, expit(fixed_eval_z / fixed_hero_temperature)
    )

    # Chronological holdout: latest 20% of Tier-1 series when mixed tiers exist
    # (training strictly on games dated < cutoff_date to prevent leakage), else all series.
    split = _chronological_split(series_ids, dates, is_tier1)
    chrono_scope = split["scope"]
    cutoff_date = split["cutoffDate"]
    train_mask = split["train"]
    test_mask_chrono = split["test"]
    chronological: dict[str, Any] = {
        "nTrain": int(len(y)),
        "nTest": 0,
        "evalScope": chrono_scope,
        "eloPlusDraft": None,
        "draftOnly": None,
    }
    if train_mask.any() and test_mask_chrono.any():
        w_elo_c = _fit_single_scalar(elo_diff[train_mask], y[train_mask])
        sw_train_c = compute_sample_weights(
            [d for d, keep in zip(dates, train_mask) if keep],
            [t for t, keep in zip(tiers, train_mask) if keep],
            half_life,
            a_tier_weight,
        )
        if kind == "hero_only":
            fitted_chrono = fit_model(
                X[train_mask, :hero_count],
                y[train_mask],
                prior,
                hero_count=hero_count,
                gamma=gamma,
                l2_hero=l2_hero,
                l2_other=0.0,
                offset=w_elo_c * elo_diff[train_mask],
                sample_weight=sw_train_c,
            )
            z_test = predict_logit(fitted_chrono, X[test_mask_chrono, :hero_count], hero_count)
        else:
            fitted_chrono = fit_model(
                X[train_mask],
                y[train_mask],
                prior,
                hero_count=hero_count,
                gamma=gamma,
                l2_hero=l2_hero,
                l2_other=l2_other,
                offset=w_elo_c * elo_diff[train_mask],
                sample_weight=sw_train_c,
            )
            z_test = predict_logit(fitted_chrono, X[test_mask_chrono], hero_count)
        chrono_elo_draft = metrics_from_probs(
            y[test_mask_chrono],
            expit(w_elo_c * elo_diff[test_mask_chrono] + z_test / elo_draft_temp),
        )
        chrono_draft = metrics_from_probs(y[test_mask_chrono], expit(z_test / temperature))
        chronological = {
            "nTrain": int(train_mask.sum()),
            "nTest": int(test_mask_chrono.sum()),
            "evalScope": chrono_scope,
            "eloPlusDraft": _round_metrics(chrono_elo_draft),
            "draftOnly": _round_metrics(chrono_draft),
        }
        if cutoff_date:
            chronological["cutoffDate"] = cutoff_date

    # Final Pro MPL refit on all games with Elo offset + selected recency & tier weights.
    w_elo_all = _fit_single_scalar(elo_diff, y)
    sw_all = compute_sample_weights(dates, tiers, half_life, a_tier_weight)
    if kind == "hero_only":
        fitted_final = fit_model(
            X[:, :hero_count],
            y,
            prior,
            hero_count=hero_count,
            gamma=gamma,
            l2_hero=l2_hero,
            l2_other=0.0,
            offset=w_elo_all * elo_diff,
            sample_weight=sw_all,
        )
        final = {
            "wHero": fitted_final["wHero"],
            "wOther": np.zeros(OTHER_COUNT, dtype=float),
            "scales": np.ones(OTHER_COUNT, dtype=float),
        }
    else:
        final = fit_model(
            X,
            y,
            prior,
            hero_count=hero_count,
            gamma=gamma,
            l2_hero=l2_hero,
            l2_other=l2_other,
            offset=w_elo_all * elo_diff,
            sample_weight=sw_all,
        )

    pro_w_hero, fallback_scale, unseen_count = apply_unseen_hero_fallback(
        final["wHero"], prior, pick_counts, gamma=gamma
    )
    pro_w_hero_rounded = [float(round(v, 10)) for v in pro_w_hero]
    pro_w_other_rounded = [float(round(v, 10)) for v in final["wOther"]]
    pro_scales_rounded = [float(round(v, 12)) for v in final["scales"]]
    pro_temp_rounded = float(round(temperature, 8))

    pro_description = (
        "Elo-deconfounded, recency-weighted pro hero-strength model (2024-2026 Liquipedia S+A "
        "tier pro games) with Mythic fallback for unseen heroes."
        if kind == "hero_only"
        else (
            "Elo-deconfounded, recency-weighted pro draft model (2024-2026 Liquipedia S+A tier "
            "pro games; heroes, synergies, counters and composition) with Mythic fallback for "
            "unseen heroes."
        )
    )
    pro_lens = {
        "label": "Pro (MPL)",
        "description": pro_description,
        "calibratedOn": config.DATA_SOURCE,
        "heroWeights": pro_w_hero_rounded,
        "otherWeights": pro_w_other_rounded,
        "otherScales": pro_scales_rounded,
        "temperature": pro_temp_rounded,
    }

    n_games = int(len(y))

    model = {
        **_ranked_model_fields(heroes, meta, hero_ids, prior, vectors),
        "heroWeights": pro_w_hero_rounded,
        "otherScales": pro_scales_rounded,
        "otherWeights": pro_w_other_rounded,
        "temperature": pro_temp_rounded,
        "defaultLens": "ranked",
        "lenses": {
            "ranked": build_ranked_lens(hero_count),
            "pro": pro_lens,
        },
        "training": {
            "nGames": n_games,
            "nSeries": len(unique_series),
            "seed": int(config.TRAIN_SEED),
            "folds": actual_folds,
            "gamma": gamma,
            "l2Hero": l2_hero,
            "l2Other": l2_other,
            "halfLifeDays": half_life,
            "aTierWeight": a_tier_weight,
            "tierCounts": tier_counts,
            "tier1Games": int(is_tier1.sum()),
            "eloK": float(config.ELO_K),
            "unseenHeroFallbackScale": float(round(fallback_scale, 8)),
            "unseenHeroCount": unseen_count,
            "dataSource": config.DATA_SOURCE,
            "modelKind": kind,
        },
    }
    metrics = {
        "nGames": n_games,
        "nSeries": len(unique_series),
        "modelKind": kind,
        "cvEvalScope": cv_eval_scope,
        "cv": _round_metrics(cv_draft_metrics),
        "cvEloPlusDraft": _round_metrics(cv_elo_draft_metrics),
        "variants": {
            "full": {
                "eloPlusDraft": _round_metrics(full["eloPlusDraftMetrics"]),
                "draftOnly": _round_metrics(full["draftOnlyMetrics"]),
            },
            "tunedHeroOnly": {
                "eloPlusDraft": _round_metrics(hero_only["eloPlusDraftMetrics"]),
                "draftOnly": _round_metrics(hero_only["draftOnlyMetrics"]),
            },
        },
        "baselines": {
            "constant50": _round_metrics(constant_metrics),
            "metaOnly": _round_metrics(meta_metrics),
            "heroOnly": _round_metrics(fixed_hero_metrics),
            "eloOnly": _round_metrics(elo_only_metrics),
        },
        "chronological": chronological,
        "calibration": _round_calibration(calibration),
        "selected": {
            "kind": kind,
            "gamma": gamma,
            "l2Hero": l2_hero,
            "l2Other": l2_other,
            "halfLifeDays": half_life,
            "aTierWeight": a_tier_weight,
        },
        "temperature": pro_temp_rounded,
        "eloDraftTemperature": float(round(elo_draft_temp, 8)),
        "unseenHeroFallback": {
            "scale": float(round(fallback_scale, 8)),
            "count": unseen_count,
        },
        "rankedLens": _ranked_lens_metrics(X, y, hero_count, test_mask_chrono),
        "heroCoverage": _hero_coverage(pick_counts),
        "blueWinRate": float(round(data["blueWinRate"], 8)),
    }
    if use_tier1_cv:
        metrics["cvAll"] = _round_metrics(selected["allDraftOnlyMetrics"])
        metrics["cvAllEloPlusDraft"] = _round_metrics(selected["allEloPlusDraftMetrics"])

    _write_json(output_dir / "model.json", model)
    _write_json(output_dir / "model_metrics.json", metrics)
    return metrics


def main() -> None:
    metrics = train_and_validate(config.DATA_PROCESSED, config.DATA_PROCESSED)
    cv = metrics["cv"]
    cv_elo = metrics["cvEloPlusDraft"]
    selected = metrics["selected"]
    print(
        f"Trained on {metrics['nGames']} games / {metrics['nSeries']} series "
        f"(modelKind={metrics['modelKind']}, gamma={selected['gamma']}, "
        f"l2Hero={selected['l2Hero']}, l2Other={selected['l2Other']}, "
        f"halfLifeDays={selected['halfLifeDays']})"
    )
    print(
        f"Pro CV Elo+Draft: log loss {cv_elo['logLoss']:.4f} | Brier {cv_elo['brier']:.4f} | "
        f"accuracy {cv_elo['accuracy']:.4f}"
    )
    print(
        f"Pro CV Draft-only: log loss {cv['logLoss']:.4f} | Brier {cv['brier']:.4f} | "
        f"accuracy {cv['accuracy']:.4f}"
    )
    ranked_chrono = metrics["rankedLens"]["proCheck"]["chronologicalHoldout"]
    if ranked_chrono:
        print(
            f"Ranked lens (Mythic) on MPL chrono holdout: log loss {ranked_chrono['logLoss']:.4f} | "
            f"accuracy {ranked_chrono['accuracy']:.4f}"
        )
    for name, block in metrics["baselines"].items():
        print(
            f"  baseline {name}: log loss {block['logLoss']:.4f} | Brier {block['brier']:.4f} | "
            f"accuracy {block['accuracy']:.4f}"
        )


if __name__ == "__main__":
    main()
