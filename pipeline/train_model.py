"""Symmetric logistic draft model, grouped cross-validation and calibration."""

from __future__ import annotations

import json
import math
import re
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


def roles_by_index(heroes: list[dict], hero_ids: list[int]) -> list[list[int]]:
    by_id = {int(h["id"]): h for h in heroes}
    result: list[list[int]] = []
    for hero_id in hero_ids:
        hero = by_id.get(int(hero_id), {})
        indexes = sorted(
            {ROLE_INDEX[role] for role in (hero.get("roles") or []) if role in ROLE_INDEX}
        )
        result.append(indexes)
    return result


def matchup_features(
    team_a_idx: list[int] | tuple[int, ...],
    team_b_idx: list[int] | tuple[int, ...],
    *,
    hero_count: int,
    hero_prior: np.ndarray,
    ally_matrix: np.ndarray,
    counter_matrix: np.ndarray,
    roles_by_idx: list[list[int]],
) -> np.ndarray:
    """Build one antisymmetric feature row: [hero_diff(H), other_raw(9)]."""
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

    role_counts_a = [0] * len(config.ROLES)
    role_counts_b = [0] * len(config.ROLES)
    for idx in a_sorted:
        for role_idx in roles_by_idx[idx]:
            role_counts_a[role_idx] += 1
    for idx in b_sorted:
        for role_idx in roles_by_idx[idx]:
            role_counts_b[role_idx] += 1

    features[hero_count] = meta_raw
    features[hero_count + 1] = ally_raw
    features[hero_count + 2] = counter_raw
    for r in range(len(config.ROLES)):
        features[hero_count + 3 + r] = float(role_counts_a[r] - role_counts_b[r])
    return features


def build_training_data(heroes: list[dict], meta: dict, games: list[dict]) -> dict:
    hero_ids = [int(x) for x in meta.get("heroIds") or sorted(int(h["id"]) for h in heroes)]
    hero_count = len(hero_ids)
    index_by_id = {hero_id: i for i, hero_id in enumerate(hero_ids)}
    prior = compute_hero_prior(heroes, hero_ids)
    roles = roles_by_index(heroes, hero_ids)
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
                roles_by_idx=roles,
            )
        )
        labels.append(float(int(winner)))
        game_id = str(game.get("game_id") or f"game-{position}")
        game_ids.append(game_id)
        series_ids.append(str(game.get("series_id") or game_id))
        dates.append(str(game.get("date") or ""))

    X = np.asarray(rows, dtype=float) if rows else np.zeros((0, hero_count + OTHER_COUNT))
    y = np.asarray(labels, dtype=float)
    return {
        "heroIds": hero_ids,
        "X": X,
        "y": y,
        "seriesIds": series_ids,
        "dates": dates,
        "gameIds": game_ids,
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
        z = X_hero @ w_hero + X_other_scaled @ w_other
        data_loss = float(np.mean(np.logaddexp(0.0, z) - y * z))
        diff = w_hero - center
        reg = 0.5 * l2_hero * float(diff @ diff) + 0.5 * l2_other * float(w_other @ w_other)
        grad_z = (expit(z) - y) / n
        grad_hero = X_hero.T @ grad_z + l2_hero * diff
        grad_other = X_other_scaled.T @ grad_z + l2_other * w_other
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


def _mean_logloss_logits(z: np.ndarray, y: np.ndarray) -> float:
    if len(y) == 0:
        return float("inf")
    return float(np.mean(np.logaddexp(0.0, z) - y * z))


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
    hero_only: bool = False,
) -> np.ndarray:
    z = np.zeros(len(y), dtype=float)
    for fold in range(int(folds.max()) + 1):
        test_mask = folds == fold
        train_mask = ~test_mask
        if not test_mask.any():
            continue
        if not train_mask.any():
            raise ValueError("A cross-validation fold has no training rows")
        X_train = X[train_mask, :hero_count] if hero_only else X[train_mask]
        X_test = X[test_mask, :hero_count] if hero_only else X[test_mask]
        fitted = fit_model(
            X_train,
            y[train_mask],
            prior,
            hero_count=hero_count,
            gamma=gamma,
            l2_hero=l2_hero,
            l2_other=0.0 if hero_only else l2_other,
        )
        z[test_mask] = predict_logit(fitted, X_test, hero_count)
    return z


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
    hero_only: bool,
    grid: list[tuple[float, float, float]],
) -> dict:
    best = None
    for gamma, l2_hero, l2_other in grid:
        oof_z = _oof_logits(
            X,
            y,
            folds,
            prior,
            hero_count,
            gamma,
            l2_hero,
            0.0 if hero_only else l2_other,
            hero_only=hero_only,
        )
        loss = _mean_logloss_logits(oof_z, y)
        if best is None or loss < best["loss"] - 1e-12:
            best = {
                "loss": loss,
                "oofZ": oof_z,
                "gamma": float(gamma),
                "l2Hero": float(l2_hero),
                "l2Other": 0.0 if hero_only else float(l2_other),
            }
    assert best is not None
    temperature = fit_temperature(best["oofZ"], y)
    p = expit(best["oofZ"] / temperature)
    return {
        **best,
        "temperature": temperature,
        "p": p,
        "metrics": metrics_from_probs(y, p),
    }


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


def train_and_validate(processed_dir: str | Path, output_dir: str | Path) -> dict:
    processed_dir = Path(processed_dir)
    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)

    heroes = json.loads((processed_dir / "heroes.json").read_text(encoding="utf-8"))
    meta = json.loads((processed_dir / "meta.json").read_text(encoding="utf-8"))
    games = json.loads((processed_dir / "pro_games.json").read_text(encoding="utf-8"))

    data = build_training_data(heroes, meta, games)
    X = data["X"]
    y = data["y"]
    hero_ids = data["heroIds"]
    hero_count = len(hero_ids)
    if X.shape[0] == 0:
        raise ValueError("No valid pro games available for training")
    series_ids = data["seriesIds"]
    unique_series = sorted(set(series_ids))
    if len(unique_series) < 2:
        raise ValueError("At least two pro series are required for grouped validation")

    prior = compute_hero_prior(heroes, hero_ids)
    folds = make_group_folds(series_ids, n_folds=config.CV_FOLDS, seed=config.TRAIN_SEED)
    actual_folds = int(folds.max()) + 1

    full_grid = [
        (gamma, l2_hero, l2_other)
        for gamma in config.FULL_GAMMA_GRID
        for l2_hero in config.FULL_L2_HERO_GRID
        for l2_other in config.FULL_L2_OTHER_GRID
    ]
    hero_grid = [
        (gamma, l2_hero, 0.0)
        for gamma in config.HERO_ONLY_GAMMA_GRID
        for l2_hero in config.HERO_ONLY_L2_HERO_GRID
    ]
    full = _tune_variant(
        X, y, folds, prior, hero_count, hero_only=False, grid=full_grid
    )
    hero_only = _tune_variant(
        X, y, folds, prior, hero_count, hero_only=True, grid=hero_grid
    )
    kind = select_variant(full["metrics"]["logLoss"], hero_only["metrics"]["logLoss"])
    selected = hero_only if kind == "hero_only" else full
    gamma = selected["gamma"]
    l2_hero = selected["l2Hero"]
    l2_other = selected["l2Other"]
    temperature = selected["temperature"]
    p_oof = selected["p"]
    cv_metrics = selected["metrics"]
    calibration = calibration_bins(y, p_oof, bins=10)

    # Baselines on identical folds.
    p_constant = np.full(len(y), 0.5, dtype=float)
    constant_metrics = metrics_from_probs(y, p_constant)

    prior_signal = X[:, hero_count] + X[:, hero_count + 1] + X[:, hero_count + 2]
    meta_oof_z = np.zeros(len(y), dtype=float)
    for fold in range(actual_folds):
        test_mask = folds == fold
        train_mask = ~test_mask
        if not test_mask.any():
            continue
        weight = _fit_single_scalar(prior_signal[train_mask], y[train_mask])
        meta_oof_z[test_mask] = weight * prior_signal[test_mask]
    meta_temperature = fit_temperature(meta_oof_z, y)
    meta_metrics = metrics_from_probs(y, expit(meta_oof_z / meta_temperature))

    fixed_hero_oof_z = _oof_logits(
        X,
        y,
        folds,
        prior,
        hero_count,
        config.FIXED_HERO_ONLY_GAMMA,
        config.FIXED_HERO_ONLY_L2_HERO,
        0.0,
        hero_only=True,
    )
    fixed_hero_temperature = fit_temperature(fixed_hero_oof_z, y)
    fixed_hero_metrics = metrics_from_probs(
        y, expit(fixed_hero_oof_z / fixed_hero_temperature)
    )

    # Chronological holdout: last 20% of series by date.
    first_date: dict[str, str] = {}
    for sid, date in zip(series_ids, data["dates"]):
        if sid not in first_date or (date and date < first_date[sid]):
            first_date[sid] = date
    ordered_series = sorted(unique_series, key=lambda s: (first_date.get(s, ""), s))
    holdout_count = max(1, int(round(0.2 * len(ordered_series))))
    chronological: dict[str, Any] = {
        "nTrain": int(len(y)),
        "nTest": 0,
        "logLoss": None,
        "brier": None,
        "accuracy": None,
    }
    if len(ordered_series) - holdout_count >= 1:
        test_series = set(ordered_series[-holdout_count:])
        test_mask = np.asarray([sid in test_series for sid in series_ids], dtype=bool)
        train_mask = ~test_mask
        if kind == "hero_only":
            fitted_chrono = fit_model(
                X[train_mask, :hero_count],
                y[train_mask],
                prior,
                hero_count=hero_count,
                gamma=gamma,
                l2_hero=l2_hero,
                l2_other=0.0,
            )
            z_test = predict_logit(fitted_chrono, X[test_mask, :hero_count], hero_count)
        else:
            fitted_chrono = fit_model(
                X[train_mask],
                y[train_mask],
                prior,
                hero_count=hero_count,
                gamma=gamma,
                l2_hero=l2_hero,
                l2_other=l2_other,
            )
            z_test = predict_logit(fitted_chrono, X[test_mask], hero_count)
        chrono_metrics = metrics_from_probs(y[test_mask], expit(z_test / temperature))
        chronological = {
            "nTrain": int(train_mask.sum()),
            "nTest": int(test_mask.sum()),
            "logLoss": chrono_metrics["logLoss"],
            "brier": chrono_metrics["brier"],
            "accuracy": chrono_metrics["accuracy"],
        }

    if kind == "hero_only":
        fitted_final = fit_model(
            X[:, :hero_count],
            y,
            prior,
            hero_count=hero_count,
            gamma=gamma,
            l2_hero=l2_hero,
            l2_other=0.0,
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
        )
    n_games = int(len(y))
    used_heroes = int(np.count_nonzero(np.any(X[:, :hero_count] != 0, axis=0)))

    model = {
        "heroIds": hero_ids,
        "heroPrior": [float(round(v, 10)) for v in prior],
        "heroWeights": [float(round(v, 10)) for v in final["wHero"]],
        "allyMatrix": [
            [float(round(v, 10)) for v in row]
            for row in np.asarray(meta["allyMatrix"], dtype=float)
        ],
        "counterMatrix": [
            [float(round(v, 10)) for v in row]
            for row in np.asarray(meta["counterMatrix"], dtype=float)
        ],
        "otherNames": list(config.OTHER_FEATURES),
        "otherScales": [float(round(v, 12)) for v in final["scales"]],
        "otherWeights": [float(round(v, 10)) for v in final["wOther"]],
        "temperature": float(round(temperature, 8)),
        "training": {
            "nGames": n_games,
            "nSeries": len(unique_series),
            "seed": int(config.TRAIN_SEED),
            "folds": actual_folds,
            "gamma": gamma,
            "l2Hero": l2_hero,
            "l2Other": l2_other,
            "dataSource": config.DATA_SOURCE,
            "modelKind": kind,
        },
    }
    metrics = {
        "nGames": n_games,
        "nSeries": len(unique_series),
        "modelKind": kind,
        "cv": _round_metrics(cv_metrics),
        "variants": {
            "full": _round_metrics(full["metrics"]),
            "tunedHeroOnly": _round_metrics(hero_only["metrics"]),
        },
        "baselines": {
            "constant50": _round_metrics(constant_metrics),
            "metaOnly": _round_metrics(meta_metrics),
            "heroOnly": _round_metrics(fixed_hero_metrics),
        },
        "chronological": {
            k: (_round(v) if v is not None else None) for k, v in chronological.items()
        },
        "calibration": _round_calibration(calibration),
        "selected": {
            "kind": kind,
            "gamma": gamma,
            "l2Hero": l2_hero,
            "l2Other": l2_other,
        },
        "temperature": float(round(temperature, 8)),
        "heroCoverage": {"heroesWithAnyPick": used_heroes, "totalHeroes": hero_count},
        "blueWinRate": float(round(data["blueWinRate"], 8)),
    }

    _write_json(output_dir / "model.json", model)
    _write_json(output_dir / "model_metrics.json", metrics)
    return metrics


def main() -> None:
    metrics = train_and_validate(config.DATA_PROCESSED, config.DATA_PROCESSED)
    cv = metrics["cv"]
    selected = metrics["selected"]
    print(
        f"Trained on {metrics['nGames']} games / {metrics['nSeries']} series "
        f"(modelKind={metrics['modelKind']}, selected gamma={selected['gamma']}, "
        f"l2Hero={selected['l2Hero']}, l2Other={selected['l2Other']})"
    )
    print(
        f"CV log loss {cv['logLoss']:.4f} | Brier {cv['brier']:.4f} | accuracy {cv['accuracy']:.4f}"
    )
    for name, block in metrics["variants"].items():
        print(
            f"  variant {name}: log loss {block['logLoss']:.4f} | Brier {block['brier']:.4f} | "
            f"accuracy {block['accuracy']:.4f}"
        )
    for name, block in metrics["baselines"].items():
        print(
            f"  {name}: log loss {block['logLoss']:.4f} | Brier {block['brier']:.4f} | "
            f"accuracy {block['accuracy']:.4f}"
        )


if __name__ == "__main__":
    main()
