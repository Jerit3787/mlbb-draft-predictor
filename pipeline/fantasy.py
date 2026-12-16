"""Parsers for Rone Arena fantasy data: heroes, Mythic stats, pairs and builds."""

from __future__ import annotations

import math
from typing import Any

from . import config

_LANE_ALIASES = {
    "exp": "exp",
    "exp lane": "exp",
    "experience": "exp",
    "gold": "gold",
    "gold lane": "gold",
    "mid": "mid",
    "mid lane": "mid",
    "middle": "mid",
    "jungle": "jungle",
    "jungler": "jungle",
    "jung": "jungle",
    "roam": "roam",
    "roamer": "roam",
    "roaming": "roam",
}


def _records(body: Any) -> list[dict]:
    if not isinstance(body, dict):
        return []
    data = body.get("data")
    if not isinstance(data, dict):
        return []
    records = data.get("records")
    return [r for r in records if isinstance(r, dict)] if isinstance(records, list) else []


def _safe_float(value: Any, default: float | None = None) -> float | None:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return default
    if not math.isfinite(number):
        return default
    return number


def _normalize_lane(raw: Any) -> str | None:
    if not isinstance(raw, str):
        return None
    cleaned = " ".join(raw.strip().lower().replace("_", " ").split())
    lane = _LANE_ALIASES.get(cleaned, cleaned)
    return lane if lane in config.LANES else None


def _normalize_role(raw: Any) -> str | None:
    if not isinstance(raw, str):
        return None
    role = raw.strip().lower()
    return role if role in config.ROLES else None


def _ordered_unique(values: list[str], order: tuple[str, ...]) -> list[str]:
    """Preserve first-seen order while removing duplicates."""
    del order
    return list(dict.fromkeys(values))


def hero_reliability(pick_rate: float) -> float:
    rate = max(0.0, float(pick_rate))
    return rate / (rate + config.META_PICK_SHRINK)


def _heroes_index(heroes_body: Any) -> dict[int, dict]:
    result: dict[int, dict] = {}
    for record in _records(heroes_body):
        data = record.get("data") if isinstance(record.get("data"), dict) else {}
        hero_id = data.get("hero_id")
        if hero_id is None:
            continue
        hero_data = data.get("hero", {})
        if isinstance(hero_data, dict):
            hero_data = hero_data.get("data", {})
        else:
            hero_data = {}
        result[int(hero_id)] = {
            "name": hero_data.get("name") or "",
            "portrait": hero_data.get("head") or "",
        }
    return result


def _positions_index(positions_body: Any) -> dict[int, dict]:
    result: dict[int, dict] = {}
    for record in _records(positions_body):
        data = record.get("data") if isinstance(record.get("data"), dict) else {}
        hero_id = data.get("hero_id")
        if hero_id is None:
            continue
        hero_data = data.get("hero", {})
        if isinstance(hero_data, dict):
            hero_data = hero_data.get("data", {})
        else:
            hero_data = {}

        roles: list[str] = []
        for item in hero_data.get("sortid") or []:
            if isinstance(item, dict):
                role = _normalize_role((item.get("data") or {}).get("sort_title"))
                if role and role not in roles:
                    roles.append(role)

        lanes: list[str] = []
        for item in hero_data.get("roadsort") or []:
            if isinstance(item, dict):
                lane = _normalize_lane((item.get("data") or {}).get("road_sort_title"))
                if lane and lane not in lanes:
                    lanes.append(lane)

        result[int(hero_id)] = {
            "name": hero_data.get("name") or "",
            "roles": roles,
            "lanes": lanes,
        }
    return result


def _lanes_from_lane_body(body: Any) -> list[str]:
    lanes: list[str] = []
    for record in _records(body):
        data = record.get("data") if isinstance(record.get("data"), dict) else {}
        hero_data = data.get("hero", {})
        if isinstance(hero_data, dict):
            hero_data = hero_data.get("data", {})
        else:
            hero_data = {}
        for item in hero_data.get("roadsort") or []:
            if isinstance(item, dict):
                lane = _normalize_lane((item.get("data") or {}).get("road_sort_title"))
                if lane and lane not in lanes:
                    lanes.append(lane)
    return lanes


def _rank_index(rank_body: Any) -> dict[int, dict]:
    result: dict[int, dict] = {}
    for record in _records(rank_body):
        data = record.get("data") if isinstance(record.get("data"), dict) else {}
        hero_id = data.get("main_heroid")
        if hero_id is None:
            continue
        result[int(hero_id)] = {
            "winRate": _safe_float(data.get("main_hero_win_rate"), 0.0),
            "pickRate": _safe_float(data.get("main_hero_appearance_rate"), 0.0),
            "banRate": _safe_float(data.get("main_hero_ban_rate"), 0.0),
        }
    return result


def _timeline_total_win_rate(body: Any) -> float | None:
    for record in _records(body):
        data = record.get("data") if isinstance(record.get("data"), dict) else {}
        rate = _safe_float(data.get("total_win_rate"))
        if rate is not None:
            return rate
    return None


def parse_heroes(
    heroes_body: Any,
    positions_body: Any,
    rank_body: Any,
    lane_timelines: dict[tuple[int, str], Any],
    lane_bodies: dict[int, Any] | None = None,
) -> list[dict]:
    """Merge hero list, positions, ranked stats and lane timelines into hero rows."""
    lane_bodies = lane_bodies or {}
    base = _heroes_index(heroes_body)
    positions = _positions_index(positions_body)
    ranks = _rank_index(rank_body)

    hero_ids = sorted(set(base) | set(positions))
    heroes: list[dict] = []
    for hero_id in hero_ids:
        base_info = base.get(hero_id, {})
        pos = positions.get(hero_id, {})
        name = base_info.get("name") or pos.get("name") or f"Hero {hero_id}"
        portrait = base_info.get("portrait") or ""

        lanes = list(pos.get("lanes") or [])
        if not lanes and hero_id in lane_bodies:
            lanes = _lanes_from_lane_body(lane_bodies[hero_id])
        lanes = _ordered_unique(lanes, config.LANES)
        roles = _ordered_unique(list(pos.get("roles") or []), config.ROLES)

        lane_win_rates: dict[str, float] = {}
        for lane in lanes:
            body = lane_timelines.get((hero_id, lane))
            if body is None:
                continue
            rate = _timeline_total_win_rate(body)
            if rate is not None:
                lane_win_rates[lane] = rate

        stats = ranks.get(hero_id, {})
        heroes.append(
            {
                "id": hero_id,
                "name": str(name),
                "roles": roles,
                "lanes": lanes,
                "laneWinRates": lane_win_rates,
                "portrait": str(portrait),
                "winRate": float(stats.get("winRate", 0.0) or 0.0),
                "pickRate": float(stats.get("pickRate", 0.0) or 0.0),
                "banRate": float(stats.get("banRate", 0.0) or 0.0),
            }
        )
    return heroes


def _deltas_by_target(body: Any) -> dict[int, float]:
    result: dict[int, float] = {}
    for record in _records(body):
        data = record.get("data") if isinstance(record.get("data"), dict) else {}
        sub_heroes = data.get("sub_hero")
        if not isinstance(sub_heroes, list):
            continue
        for entry in sub_heroes:
            if not isinstance(entry, dict):
                continue
            target = entry.get("heroid")
            delta = _safe_float(entry.get("increase_win_rate"))
            if target is None or delta is None:
                continue
            result[int(target)] = delta
        break
    return result


def parse_pair_matrices(
    hero_ids: list[int],
    heroes: list[dict],
    teammates_bodies: dict[int, Any],
    counters_bodies: dict[int, Any],
) -> tuple[list[list[float]], list[list[float]]]:
    """Return (allyMatrix, counterMatrix) aligned to sorted hero_ids.

    allyMatrix is symmetric (reliability-weighted symmetrised teammate delta).
    counterMatrix is antisymmetric: d(i,j) = (c(i,j) - c(j,i)) / 2 * sqrt(rel_i*rel_j).
    """
    ids = sorted(int(h) for h in hero_ids)
    n = len(ids)
    index = {hero_id: i for i, hero_id in enumerate(ids)}
    pick_rates = {int(h["id"]): float(h.get("pickRate", 0.0) or 0.0) for h in heroes}
    reliability = [hero_reliability(pick_rates.get(hero_id, 0.0)) for hero_id in ids]

    teammate_deltas = {hero_id: _deltas_by_target(teammates_bodies.get(hero_id)) for hero_id in ids}
    counter_deltas = {hero_id: _deltas_by_target(counters_bodies.get(hero_id)) for hero_id in ids}

    ally = [[0.0] * n for _ in range(n)]
    counter = [[0.0] * n for _ in range(n)]

    for i in range(n):
        id_i = ids[i]
        for j in range(i + 1, n):
            id_j = ids[j]
            rel = math.sqrt(reliability[i] * reliability[j])

            d_ij = teammate_deltas[id_i].get(id_j)
            d_ji = teammate_deltas[id_j].get(id_i)
            if d_ij is not None and d_ji is not None:
                raw_ally = (d_ij + d_ji) / 2.0
            elif d_ij is not None:
                raw_ally = d_ij
            elif d_ji is not None:
                raw_ally = d_ji
            else:
                raw_ally = 0.0
            value = raw_ally * rel
            ally[i][j] = value
            ally[j][i] = value

            c_ij = counter_deltas[id_i].get(id_j, 0.0)
            c_ji = counter_deltas[id_j].get(id_i, 0.0)
            d = ((c_ij - c_ji) / 2.0) * rel
            counter[i][j] = d
            counter[j][i] = -d

    return ally, counter


def _id_key(value: Any) -> str:
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value).strip()


def _clean_localized(value: Any) -> str | None:
    """Return a usable string, ignoring Rone's unresolved '@__data...' placeholders."""
    if not isinstance(value, str):
        return None
    text = value.strip()
    if not text or text.startswith("@"):
        return None
    return text


def _nested_skill(container: Any) -> dict:
    """Real spell payloads keep usable values in __data (sometimes under data)."""
    if not isinstance(container, dict):
        return {}
    nested = container.get("__data")
    if isinstance(nested, dict):
        return nested
    inner = container.get("data")
    if isinstance(inner, dict):
        if isinstance(inner.get("__data"), dict):
            return inner["__data"]
        return inner
    return {}


def _first_clean(*values: Any) -> str | None:
    for value in values:
        cleaned = _clean_localized(value)
        if cleaned is not None:
            return cleaned
    return None


def _build_lookups(equipment_body: Any, spells_body: Any, emblems_body: Any):
    equipment: dict[str, dict] = {}
    for record in _records(equipment_body):
        data = record.get("data") if isinstance(record.get("data"), dict) else {}
        equip_id = data.get("equipid")
        if equip_id is None:
            continue
        equipment[_id_key(equip_id)] = {
            "name": str(data.get("equipname") or f"Item {equip_id}"),
            "icon": str(data.get("equipicon") or ""),
        }

    spells: dict[str, dict] = {}
    for record in _records(spells_body):
        data = record.get("data") if isinstance(record.get("data"), dict) else {}
        spell_id = data.get("battleskillid")
        if spell_id is None:
            continue
        nested = _nested_skill(data)
        name = _first_clean(
            nested.get("skillname"),
            data.get("skillname"),
            data.get("skillshortdesc"),
            f"Spell {spell_id}",
        )
        icon = _first_clean(nested.get("skillicon"), data.get("skillicon")) or ""
        spells[_id_key(spell_id)] = {"name": str(name), "icon": str(icon)}

    emblems: dict[str, dict] = {}
    for record in _records(emblems_body):
        data = record.get("data") if isinstance(record.get("data"), dict) else {}
        gift_id = data.get("giftid")
        if gift_id is None:
            continue
        skill = data.get("emblemskill") if isinstance(data.get("emblemskill"), dict) else {}
        emblems[_id_key(gift_id)] = {
            "name": str(skill.get("skillname") or f"Talent {gift_id}"),
            "icon": str(skill.get("skillicon") or ""),
        }
    return equipment, spells, emblems


def _collect_build_entries(body: Any) -> list[dict]:
    entries: list[dict] = []
    for record in _records(body):
        data = record.get("data") if isinstance(record.get("data"), dict) else {}
        builds = data.get("build")
        if isinstance(builds, list):
            entries.extend(entry for entry in builds if isinstance(entry, dict))
    return entries


def _resolve_build_entry(
    entry: dict,
    equipment: dict[str, dict],
    spells: dict[str, dict],
    emblems: dict[str, dict],
) -> dict:
    items = []
    raw_equip = entry.get("equipid") if isinstance(entry.get("equipid"), list) else []
    for raw_id in raw_equip:
        if raw_id is None:
            continue
        info = equipment.get(_id_key(raw_id))
        items.append(
            {
                "id": _id_key(raw_id),
                "name": info["name"] if info else f"Item {raw_id}",
                "icon": info["icon"] if info else "",
            }
        )

    emblem_data = entry.get("emblem", {}) if isinstance(entry.get("emblem"), dict) else {}
    emblem_data = emblem_data.get("data", {}) if isinstance(emblem_data.get("data"), dict) else {}
    emblem_attrs = emblem_data.get("emblemattr", {}) if isinstance(emblem_data.get("emblemattr"), dict) else {}
    emblem = {
        "name": str(emblem_data.get("emblemname") or ""),
        "attrs": str(emblem_attrs.get("emblemattr") or ""),
        "icon": str(emblem_data.get("attriicon") or ""),
    }

    spell_data = entry.get("battleskill", {}) if isinstance(entry.get("battleskill"), dict) else {}
    spell_data = spell_data.get("data", {}) if isinstance(spell_data.get("data"), dict) else {}
    spell_id = spell_data.get("battleskillid")
    nested = _nested_skill(spell_data)
    if spell_id is not None and _id_key(spell_id) in spells:
        spell_info = spells[_id_key(spell_id)]
        spell = {
            "id": _id_key(spell_id),
            "name": spell_info["name"],
            "icon": spell_info["icon"],
        }
    else:
        fallback_name = _first_clean(nested.get("skillname"), spell_data.get("skillname"))
        if fallback_name is None:
            fallback_name = f"Spell {spell_id}" if spell_id is not None else ""
        fallback_icon = _first_clean(nested.get("skillicon"), spell_data.get("skillicon")) or ""
        spell = {
            "id": _id_key(spell_id) if spell_id is not None else "",
            "name": str(fallback_name),
            "icon": str(fallback_icon),
        }

    runes = []
    raw_runes = entry.get("new_rune_skill") if isinstance(entry.get("new_rune_skill"), list) else []
    for rune_id in raw_runes:
        if rune_id is None:
            continue
        info = emblems.get(_id_key(rune_id))
        runes.append(
            {
                "id": _id_key(rune_id),
                "name": info["name"] if info else f"Talent {rune_id}",
            }
        )

    pick_rate = _safe_float(entry.get("build_pick_rate"), 0.0) or 0.0
    win_rate = _safe_float(entry.get("build_win_rate"), 0.0) or 0.0
    return {
        "items": items,
        "emblem": emblem,
        "spell": spell,
        "runes": runes,
        "pickRate": pick_rate,
        "winRate": win_rate,
    }


def _build_signature(resolved: dict) -> tuple:
    return (
        tuple(item["id"] for item in resolved["items"]),
        resolved["spell"]["id"],
        resolved["emblem"]["name"],
        tuple(rune["id"] for rune in resolved["runes"]),
    )


def parse_builds(
    heroes: list[dict],
    builds_bodies: dict[tuple[int, str], Any],
    equipment_body: Any,
    spells_body: Any,
    emblems_body: Any,
) -> dict[str, dict]:
    """Resolve the most-picked published build for each (hero, lane) body."""
    builds, _ = parse_builds_with_alts(
        heroes,
        builds_bodies,
        equipment_body,
        spells_body,
        emblems_body,
        max_builds=1,
    )
    return builds


def parse_builds_with_alts(
    heroes: list[dict],
    builds_bodies: dict[tuple[int, str], Any],
    equipment_body: Any,
    spells_body: Any,
    emblems_body: Any,
    *,
    known_item_ids: set[str] | None = None,
    max_builds: int = 3,
) -> tuple[dict[str, dict], dict[str, dict]]:
    """Resolve primary build (legacy schema) plus compact ``alts`` and deduplicated ``buildCatalog``."""
    known_ids = {int(h["id"]) for h in heroes}
    known_items = {str(x) for x in (known_item_ids or ())}
    equipment, spells, emblems = _build_lookups(equipment_body, spells_body, emblems_body)

    result: dict[str, dict] = {}
    cat_items: dict[str, dict] = {}
    cat_spells: dict[str, dict] = {}
    cat_emblems: dict[str, dict] = {}
    cat_runes: dict[str, str] = {}

    for (hero_id, lane), body in sorted(builds_bodies.items(), key=lambda item: (int(item[0][0]), item[0][1])):
        hero_id = int(hero_id)
        lane = _normalize_lane(lane) or lane
        if hero_id not in known_ids or lane not in config.LANES:
            continue
        entries = _collect_build_entries(body)
        if not entries:
            continue

        ranked = sorted(
            entries,
            key=lambda e: (
                _safe_float(e.get("build_pick_rate"), 0.0) or 0.0,
                _safe_float(e.get("build_win_rate"), 0.0) or 0.0,
            ),
            reverse=True,
        )
        deduped: list[dict] = []
        seen_sigs: set[tuple] = set()
        for entry in ranked:
            resolved = _resolve_build_entry(entry, equipment, spells, emblems)
            sig = _build_signature(resolved)
            if sig in seen_sigs:
                continue
            seen_sigs.add(sig)
            deduped.append(resolved)
            if len(deduped) >= max(1, int(max_builds)):
                break

        if not deduped:
            continue
        primary = deduped[0]
        if len(deduped) > 1:
            alts = []
            for alt in deduped[1:]:
                for item in alt["items"]:
                    iid = item["id"]
                    if iid and iid not in known_items and iid not in cat_items:
                        cat_items[iid] = {"name": item["name"], "icon": item["icon"]}
                sid = alt["spell"]["id"]
                if sid and sid not in cat_spells:
                    cat_spells[sid] = {"name": alt["spell"]["name"], "icon": alt["spell"]["icon"]}
                ename = alt["emblem"]["name"]
                if ename and ename not in cat_emblems:
                    cat_emblems[ename] = {
                        "attrs": alt["emblem"]["attrs"],
                        "icon": alt["emblem"]["icon"],
                    }
                for rune in alt["runes"]:
                    rid = rune["id"]
                    if rid and rid not in cat_runes:
                        cat_runes[rid] = rune["name"]
                alts.append(
                    {
                        "itemIds": [item["id"] for item in alt["items"]],
                        "spellId": sid,
                        "emblem": ename,
                        "runeIds": [rune["id"] for rune in alt["runes"]],
                        "pickRate": round(float(alt["pickRate"]), 4),
                        "winRate": round(float(alt["winRate"]), 4),
                    }
                )
            primary["alts"] = alts
        result.setdefault(str(hero_id), {})[lane] = primary

    catalog: dict[str, dict] = {}
    if cat_items or cat_spells or cat_emblems or cat_runes:
        catalog = {
            "items": dict(sorted(cat_items.items())),
            "spells": dict(sorted(cat_spells.items())),
            "emblems": dict(sorted(cat_emblems.items())),
            "runes": dict(sorted(cat_runes.items())),
        }
    return result, catalog
