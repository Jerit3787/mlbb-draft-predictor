"""Item catalogue, hero item affinity and pro counter-item evidence (Phase 3).

Everything here reads cached Rone Arena payloads only:
- ``extra_global_academy_equipment_expanded`` (item stats and passives),
- ``extra_hero_NNN_academy_recommended`` (player guides),
- ``extra_esports_{id,ph,my}_match_*`` (pro games with final items).
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from .names import normalize_name

FINISHED_TYPES = {"Attack", "Magic", "Defense", "Movement"}
REMOVED_MARKERS = ("(removed)", "(discarded)", "已废弃", "已删除")
MAGIC_DEFENSE_STAT_MIN = 30
PHYSICAL_DEFENSE_STAT_MIN = 30

_TAG_RE = re.compile(r"<[^>]+>")
_STAT_RE = re.compile(r"^\+?\s*(\d+(?:\.\d+)?)%?\s*(.+)$")


def _records(body: Any) -> list[dict]:
    if not isinstance(body, dict):
        return []
    data = body.get("data")
    if not isinstance(data, dict):
        return []
    records = data.get("records")
    if not isinstance(records, list):
        return []
    out = []
    for record in records:
        if isinstance(record, dict) and isinstance(record.get("data"), dict):
            out.append(record["data"])
    return out


def _clean(text: Any) -> str:
    return _TAG_RE.sub("", str(text or "")).strip()


def _stats(item: dict) -> list[str]:
    raw = str(item.get("equiptips") or "")
    return [_clean(part) for part in re.split(r"<br\s*/?>", raw) if _clean(part)]


def _stat_value(stats: list[str], label: str) -> float:
    total = 0.0
    for stat in stats:
        match = _STAT_RE.match(stat)
        if match and match.group(2).strip().lower() == label.lower():
            total += float(match.group(1))
    return total


def _passive_text(item: dict) -> str:
    parts = [item.get("equipskilldesc")]
    parts.extend(item.get(f"equipskill{i}") for i in range(1, 8))
    return " ".join(_clean(part) for part in parts if part).lower()


def _is_variant_id(item_id: str) -> bool:
    return len(item_id) == 4 and item_id[:2] in {"34", "35"}


def _is_finished(item: dict) -> bool:
    item_id = str(item.get("equipid") or "")
    name = str(item.get("equipname") or "").lower()
    if not item_id or _is_variant_id(item_id):
        return False
    if str(item.get("targetequipid") or "").strip():
        return False
    if str(item.get("equiptypename") or "") not in FINISHED_TYPES:
        return False
    return not any(marker in name for marker in REMOVED_MARKERS)


def _tags(item: dict, stats: list[str], passive: str) -> list[str]:
    stat_text = " ".join(stats).lower()
    is_boots = str(item.get("equiptypename") or "") == "Movement"
    tags: set[str] = set()
    if "lifebane" in passive:
        tags.add("antiHeal")
    if _stat_value(stats, "Extra Magic Defense") >= MAGIC_DEFENSE_STAT_MIN or re.search(
        r"reduc\w*[^.]*magic damage taken", passive
    ):
        tags.add("magicDefense")
    if re.search(r"reduc\w*[^.]*attack speed[^.]*attacker", passive):
        tags.add("antiAttackSpeed")
    if "crit damage reduction" in stat_text:
        tags.add("antiCrit")
    if _stat_value(stats, "Extra Physical Defense") >= PHYSICAL_DEFENSE_STAT_MIN:
        tags.add("physicalDefense")
    if not is_boots:
        if re.search(r"resurrect|upon death|hp below|lethal damage", passive):
            tags.add("lastStand")
        if "physical penetration" in stat_text or "physical penetration" in passive or re.search(
            r"reduc\w*[^.]*physical defense", passive
        ):
            tags.add("physicalPenetration")
        if "magic penetration" in stat_text or "magic penetration" in passive or re.search(
            r"reduc\w* their magic defense", passive
        ):
            tags.add("magicPenetration")
    return sorted(tags)


def parse_items(expanded_body: Any) -> dict[str, dict]:
    """Finished items keyed by id string, tagged from stats and passive text."""
    items: dict[str, dict] = {}
    for item in _records(expanded_body):
        if not _is_finished(item):
            continue
        stats = _stats(item)
        item_id = str(item["equipid"])
        items[item_id] = {
            "id": int(item["equipid"]),
            "name": str(item.get("equipname") or "").strip(),
            "icon": str(item.get("equipicon") or ""),
            "type": str(item.get("equiptypename") or ""),
            "stats": stats,
            "tags": _tags(item, stats, _passive_text(item)),
        }
    return items


def base_item_map(expanded_body: Any) -> dict[str, str]:
    """Map finished item ids to themselves and boot-variant ids to their base boots."""
    records = _records(expanded_body)
    mapping: dict[str, str] = {}
    boots: list[tuple[str, str]] = []
    for item in records:
        if _is_finished(item):
            item_id = str(item["equipid"])
            mapping[item_id] = item_id
            if str(item.get("equiptypename")) == "Movement":
                boots.append((str(item.get("equipname") or "").lower(), item_id))
    boots.sort(key=lambda pair: len(pair[0]), reverse=True)
    for item in records:
        item_id = str(item.get("equipid") or "")
        if not _is_variant_id(item_id):
            continue
        name = str(item.get("equipname") or "").lower()
        for boot_name, boot_id in boots:
            if boot_name and boot_name in name:
                mapping[item_id] = boot_id
                break
    return mapping


PRO_MATCH_RE = re.compile(r"^extra_esports_(id|ph|my)_match_.+\.json$")


def _load_json(path: Path) -> Any:
    with path.open("r", encoding="utf-8") as handle:
        return json.load(handle)


SCHEDULE_FILE_RE = re.compile(r"^extra_esports_([a-z]+)_(schedule|playoffs)\.json$")


def _match_dates(raw_dir: Path) -> dict[str, str]:
    """Match cache stem -> match day (YYYY-MM-DD), from the cached schedule and playoffs files."""
    from .rone_expand import _safe  # cache-name rule shared with the fetcher

    dates: dict[str, str] = {}

    def walk(value: Any, league: str) -> None:
        if isinstance(value, dict):
            match_id = value.get("match_id")
            start = value.get("start_at")
            if match_id not in (None, "") and isinstance(start, str) and len(start) >= 10:
                dates[f"extra_esports_{league}_match_{_safe(match_id)}"] = start[:10]
            for item in value.values():
                if isinstance(item, (dict, list)):
                    walk(item, league)
        elif isinstance(value, list):
            for item in value:
                walk(item, league)

    if not raw_dir.is_dir():
        return dates
    for path in sorted(raw_dir.glob("extra_esports_*.json")):
        found = SCHEDULE_FILE_RE.match(path.name)
        if found:
            walk((_load_json(path) or {}).get("body"), found.group(1))
    return dates


def load_pro_item_rows(
    raw_dir: str | Path, heroes: list[dict], items: dict, base_map: dict
) -> dict:
    """One row per pro player-game: hero, finished items (base-mapped) and result.

    ``win`` is None when the feed has no winner for that game. Players whose hero
    name does not match the bundle are counted in the summary and skipped.
    """
    raw_dir = Path(raw_dir)
    by_name = {normalize_name(h["name"]): h for h in heroes}
    rows: list[dict] = []
    summary = {
        "games": 0,
        "gamesWithWinner": 0,
        "playerRows": 0,
        "unmatchedHeroRows": 0,
        "unmatchedNames": [],
        "files": 0,
    }
    unmatched: set[str] = set()
    match_dates = _match_dates(raw_dir)
    paths = sorted(p for p in raw_dir.glob("extra_esports_*_match_*.json") if PRO_MATCH_RE.match(p.name)) if raw_dir.is_dir() else []
    for path in paths:
        body = (_load_json(path) or {}).get("body") or {}
        games = body.get("games") if isinstance(body, dict) else None
        if not isinstance(games, list):
            continue
        summary["files"] += 1
        for game in games:
            teams = game.get("teams") if isinstance(game, dict) else None
            if not isinstance(teams, list) or len(teams) != 2:
                continue
            summary["games"] += 1
            if any(isinstance(t.get("winner"), bool) for t in teams):
                summary["gamesWithWinner"] += 1
            sides: list[list[tuple[dict, list[str]]]] = []
            for team in teams:
                side = []
                for player in team.get("players") or []:
                    name = str(((player or {}).get("hero") or {}).get("name") or "")
                    hero = by_name.get(normalize_name(name))
                    if hero is None:
                        summary["unmatchedHeroRows"] += 1
                        if name:
                            unmatched.add(name)
                        continue
                    ids: list[str] = []
                    for entry in player.get("items") or []:
                        mapped = base_map.get(str((entry or {}).get("id") or ""))
                        if mapped in items and mapped not in ids:
                            ids.append(mapped)
                    side.append((hero, ids))
                sides.append(side)
            game_key = f"{path.stem}#{game.get('number')}"
            for index, team in enumerate(teams):
                winner = team.get("winner")
                win = winner if isinstance(winner, bool) else None
                enemy_ids = [int(hero["id"]) for hero, _ in sides[1 - index]]
                for hero, ids in sides[index]:
                    roles = hero.get("roles") or []
                    rows.append(
                        {
                            "game": game_key,
                            "team": index,
                            "heroId": int(hero["id"]),
                            "role": roles[0] if roles else "",
                            "items": ids,
                            "win": win,
                            "enemyHeroIds": enemy_ids,
                            "date": match_dates.get(path.stem),
                        }
                    )
    summary["playerRows"] = len(rows)
    summary["unmatchedNames"] = sorted(unmatched)
    return {"rows": rows, "summary": summary}


AFFINITY_KEEP_MIN = 0.03
VERSION_MIN_BUILDS = 10
GUIDE_LANE_CODES = {"1": "exp", "2": "mid", "3": "roam", "4": "jungle", "5": "gold"}
COUNTER_TAG = {"marksman": "antiAttackSpeed", "twoMarksmen": "antiCrit", "magic": "magicDefense"}
MAGIC_SHARE_MIN = 0.6
MAGIC_MIN_HEROES = 3


def _version_key(version: Any) -> tuple[int, ...] | None:
    parts = str(version or "").split(".")[:2]
    try:
        return tuple(int(part) for part in parts) if len(parts) == 2 else None
    except ValueError:
        return None


def _shares(builds: list[list[str]]) -> dict[str, float]:
    if not builds:
        return {}
    counts: dict[str, int] = {}
    for build in builds:
        for item_id in set(build):
            counts[item_id] = counts.get(item_id, 0) + 1
    shares = {item_id: round(n / len(builds), 4) for item_id, n in counts.items()}
    return {k: v for k, v in sorted(shares.items()) if v >= AFFINITY_KEEP_MIN}


def parse_hero_item_affinity(
    guide_body: Any, pro_rows: list[dict], items: dict, base_map: dict
) -> dict:
    """How often each finished item appears in a hero's builds (guides + pro games)."""
    guides: list[tuple[tuple[int, ...] | None, str | None, list[str]]] = []
    for record in _records(guide_body):
        data = record.get("data") if isinstance(record.get("data"), dict) else {}
        version = _version_key(data.get("game_version"))
        lane = GUIDE_LANE_CODES.get(str(((data.get("hero") or {}).get("hero_lane")) or ""))
        for equip in data.get("equips") or []:
            build: list[str] = []
            for raw_id in (equip or {}).get("equip_ids") or []:
                mapped = base_map.get(str(raw_id))
                if mapped in items and mapped not in build:
                    build.append(mapped)
            guides.append((version, lane, build))

    versions = [v for v, _, _ in guides if v is not None]
    if versions:
        newest = max(versions)
        chosen = [g for g in guides if g[0] == newest]
        if len(chosen) < VERSION_MIN_BUILDS:
            chosen = guides
    else:
        chosen = guides

    pro_builds = [list(row.get("items") or []) for row in pro_rows]
    all_builds = [build for _, _, build in chosen] + pro_builds
    by_lane: dict[str, dict] = {}
    for lane in sorted({lane for _, lane, _ in chosen if lane}):
        lane_builds = [build for _, l, build in chosen if l == lane]
        by_lane[lane] = {"builds": len(lane_builds), "items": _shares(lane_builds)}
    return {"builds": len(all_builds), "items": _shares(all_builds), "byLane": by_lane}


def threats_present(enemy_ids: list[int], hero_by_id: dict) -> set[str]:
    """Candidate threats an enemy line-up poses (same rules as web/js/counterbuild.js)."""
    enemies = [hero_by_id[i] for i in dict.fromkeys(enemy_ids) if i in hero_by_id]
    present: set[str] = set()
    # Primary role only: Edith/Roger/Yi Sun-shin-style hybrids are not marksman carries.
    marksmen = sum(1 for hero in enemies if ((hero.get("roles") or [""])[0]) == "marksman")
    if marksmen >= 1:
        present.add("marksman")
    if marksmen >= 2:
        present.add("twoMarksmen")
    if len(enemies) >= MAGIC_MIN_HEROES:
        weight = {"magic": 1.0, "mixed": 0.5}
        share = sum(weight.get((h.get("traits") or {}).get("damageType"), 0.0) for h in enemies) / len(enemies)
        if share >= MAGIC_SHARE_MIN - 1e-9:
            present.add("magic")
    return present


def parse_counter_evidence(rows: list[dict], heroes: list[dict], items: dict) -> dict:
    """Per threat and primary role: counter-item adoption with vs without the threat."""
    hero_by_id = {int(h["id"]): h for h in heroes}
    tally: dict[str, dict[str, list[int]]] = {key: {} for key in COUNTER_TAG}
    teams: dict[tuple[str, int], int] = {}
    games: dict[str, bool] = {}
    for row in rows:
        game = str(row.get("game"))
        games[game] = games.get(game, False) or isinstance(row.get("win"), bool)
        tags = {tag for item_id in row.get("items") or [] for tag in items.get(item_id, {}).get("tags", [])}
        team_key = (game, int(row.get("team") or 0))
        teams[team_key] = teams.get(team_key, 0) + (1 if "antiHeal" in tags else 0)
        present = threats_present(list(row.get("enemyHeroIds") or []), hero_by_id)
        role = str(row.get("role") or "")
        for key, tag in COUNTER_TAG.items():
            # [with_has, with_n, without_has, without_n]
            cell = tally[key].setdefault(role, [0, 0, 0, 0])
            offset = 0 if key in present else 2
            cell[offset] += 1 if tag in tags else 0
            cell[offset + 1] += 1

    threats: dict[str, dict] = {}
    for key, roles in tally.items():
        threats[key] = {}
        for role, (w_has, w_n, wo_has, wo_n) in sorted(roles.items()):
            if w_n and wo_n:
                threats[key][role] = {
                    "with": round(w_has / w_n, 4),
                    "without": round(wo_has / wo_n, 4),
                    "nWith": w_n,
                    "nWithout": wo_n,
                }
    holder_counts: dict[str, int] = {}
    for holders in teams.values():
        holder_counts[str(holders)] = holder_counts.get(str(holders), 0) + 1
    with_holder = sum(1 for holders in teams.values() if holders > 0)
    days = sorted({str(row["date"]) for row in rows if row.get("date")})
    return {
        "games": len(games),
        "gamesWithWinner": sum(1 for known in games.values() if known),
        "dateRange": {"from": days[0], "to": days[-1]} if days else None,
        "counterTag": dict(COUNTER_TAG),
        "threats": threats,
        "antiHeal": {
            "teamShare": round(with_holder / len(teams), 4) if teams else 0.0,
            "holderCounts": dict(sorted(holder_counts.items())),
        },
    }
