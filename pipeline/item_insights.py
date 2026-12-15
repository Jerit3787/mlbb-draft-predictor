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
                        }
                    )
    summary["playerRows"] = len(rows)
    summary["unmatchedNames"] = sorted(unmatched)
    return {"rows": rows, "summary": summary}
