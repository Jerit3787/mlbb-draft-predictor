"""Derive CC skill traits and game-length win-rate curves from Moonton GMS payloads."""

from __future__ import annotations

import html
import math
import re
from typing import Any

from . import config

_TAG_RE = re.compile(r"<[^>]+>")
# Official skill tags kept as hero-level booleans (lower-case tag names).
SKILL_TAG_KEYS = ("heal", "shield", "burst", "mobility")
_HARD_CC = [
    (name, re.compile(pattern, re.IGNORECASE))
    for name, pattern in config.HARD_CC_PATTERNS.items()
]


def _records_data(body: Any) -> dict:
    if not isinstance(body, dict):
        return {}
    data = body.get("data")
    if not isinstance(data, dict):
        return {}
    records = data.get("records")
    if not isinstance(records, list) or not records:
        return {}
    first = records[0]
    if not isinstance(first, dict):
        return {}
    inner = first.get("data")
    return inner if isinstance(inner, dict) else {}


def _hero_data(body: Any) -> dict:
    data = _records_data(body)
    hero = data.get("hero")
    if not isinstance(hero, dict):
        return {}
    inner = hero.get("data")
    return inner if isinstance(inner, dict) else {}


def _clean_description(desc: Any) -> str:
    text = _TAG_RE.sub(" ", str(desc or ""))
    text = html.unescape(text).lower()
    return re.sub(r"\s+", " ", text).strip()


def _skill_tags(skill: dict) -> list[str]:
    raw = skill.get("skilltag")
    if not isinstance(raw, list):
        return []
    tags = []
    for tag in raw:
        if isinstance(tag, dict) and tag.get("tagname") is not None:
            name = str(tag["tagname"]).strip()
            if name:
                tags.append(name)
    return tags


def _damage_type(physical: int, magic: int, roles: list[str] | None) -> str:
    if physical == 0 and magic == 0:
        return "magic" if "mage" in (roles or []) else "physical"
    if magic == 0 or physical >= 3 * magic:
        return "physical"
    if physical == 0 or magic >= 3 * physical:
        return "magic"
    return "mixed"


# Trait fields that come from the official skill tags.
TAG_TRAITS = ("ccSkills", "hardCcSkills", "softCcSkills", "hardCcTypes", "ccSkillDetails", "skillTags")


def _has_skill_tags(hero: dict) -> bool:
    groups = hero.get("heroskilllist")
    return any(
        _skill_tags(skill)
        for group in (groups if isinstance(groups, list) else [])
        if isinstance(group, dict) and isinstance(group.get("skilllist"), list)
        for skill in group["skilllist"]
        if isinstance(skill, dict)
    )


def parse_hero_traits(
    detail_body: Any, roles: list[str] | None = None, previous: dict | None = None
) -> dict:
    """Summarize CC skills, damage type and official skill tags from a hero detail body.

    ``roles`` only feeds the damage-type fallback for heroes whose skill text has
    no ``Physical Damage`` / ``Magic Damage`` labels.

    The source can answer without any skill tags. A hero with ``previous`` traits then keeps the
    tag-based ones. A hero never seen with tags counts skills whose text matches a hard-CC
    pattern; that overcounts for some heroes, so it is only the last resort.
    """
    hero = _hero_data(detail_body)
    has_tags = _has_skill_tags(hero)
    physical_labels = 0
    magic_labels = 0
    skill_tags = {key: False for key in SKILL_TAG_KEYS}
    raw_speciality = hero.get("speciality")
    speciality = []
    if isinstance(raw_speciality, list):
        speciality = [str(item).strip() for item in raw_speciality if str(item or "").strip()]

    cc_skills = 0
    hard_cc_skills = 0
    hard_types: set[str] = set()
    details = []

    groups = hero.get("heroskilllist")
    if isinstance(groups, list):
        for group in groups:
            if not isinstance(group, dict):
                continue
            skills = group.get("skilllist")
            if not isinstance(skills, list):
                continue
            for skill in skills:
                if not isinstance(skill, dict):
                    continue
                tags = _skill_tags(skill)
                lower_tags = {tag.lower() for tag in tags}
                raw_desc = str(skill.get("skilldesc") or "")
                physical_labels += raw_desc.count("Physical Damage")
                magic_labels += raw_desc.count("Magic Damage")
                for key in SKILL_TAG_KEYS:
                    if key in lower_tags:
                        skill_tags[key] = True
                description = _clean_description(skill.get("skilldesc"))
                matched = [
                    name for name, pattern in _HARD_CC if pattern.search(description)
                ]
                if "cc" not in lower_tags and (has_tags or not matched):
                    continue
                cc_skills += 1
                if matched:
                    hard_cc_skills += 1
                    hard_types.update(matched)
                details.append(
                    {
                        "name": str(skill.get("skillname") or "").strip(),
                        "tags": tags,
                        "hardCcTypes": matched,
                    }
                )

    traits = {
        "ccSkills": cc_skills,
        "hardCcSkills": hard_cc_skills,
        "softCcSkills": cc_skills - hard_cc_skills,
        "hardCcTypes": sorted(hard_types),
        "ccSkillDetails": details,
        "speciality": speciality,
        "damageType": _damage_type(physical_labels, magic_labels, roles),
        "skillTags": skill_tags,
    }
    if previous and not has_tags:
        traits.update({key: previous[key] for key in TAG_TRAITS if key in previous})
    return traits


def _valid_rate(value: Any) -> float | None:
    if isinstance(value, bool):
        return None
    try:
        rate = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(rate) or rate < 0.0 or rate > 1.0:
        return None
    return rate


def parse_lane_curves(timeline_body: Any) -> list[dict]:
    """Map a timeline response's ``time_win_rate`` buckets to a sorted list."""
    data = _records_data(timeline_body)
    buckets = data.get("time_win_rate")
    if not isinstance(buckets, list):
        return []
    curves = []
    for bucket in buckets:
        if not isinstance(bucket, dict):
            continue
        if bucket.get("time_min") is None:
            continue
        try:
            start = int(bucket["time_min"])
        except (TypeError, ValueError):
            continue
        end = bucket.get("time_max")
        if end is not None:
            try:
                end = int(end)
            except (TypeError, ValueError):
                end = None
        rate = _valid_rate(bucket.get("win_rate"))
        if rate is None:
            continue
        curves.append({"min": start, "max": end, "winRate": rate})
    curves.sort(key=lambda item: item["min"])
    return curves


def _clean_text(raw: Any) -> str:
    text = _TAG_RE.sub(" ", str(raw or ""))
    text = html.unescape(text)
    return re.sub(r"\s+", " ", text).strip()


def _recommend_skill_nums(hero: dict) -> list[int]:
    """Parse ``recommendlevel`` tokens up to the first '0' or non-digit suffix."""
    raw = hero.get("recommendlevel")
    if not isinstance(raw, list):
        return []
    nums: list[int] = []
    for token in raw:
        text = str(token or "").strip()
        if not text.isdigit():
            break
        val = int(text)
        if val <= 0:
            break
        if 1 <= val <= 4 and val not in nums:
            nums.append(val)
    return nums


def _skill_slot_map(nums: list[int]) -> dict[int, str]:
    """Map active skill slot index (1..4) to display label driven strictly by recommendlevel."""
    if 4 in nums:
        return {1: "S1", 2: "S2", 3: "S3", 4: "Ult"}
    if nums and nums[0] == 3:
        return {1: "S1", 2: "S2", 3: "Ult", 4: "S4"}
    return {1: "S1", 2: "S2", 3: "S3", 4: "S4"}


def parse_hero_profile(detail_body: Any) -> dict | None:
    """Extract 4-axis combat ratings [durability, offense, control, difficulty] and skill max order."""
    hero = _hero_data(detail_body)
    if not hero:
        return None

    ratings: list[int] | None = None
    raw_ability = hero.get("abilityshow")
    if isinstance(raw_ability, list) and len(raw_ability) == 4:
        parsed_ratings: list[int] = []
        valid = True
        for val in raw_ability:
            if isinstance(val, bool):
                valid = False
                break
            try:
                fval = float(val)
            except (TypeError, ValueError):
                valid = False
                break
            if not math.isfinite(fval):
                valid = False
                break
            parsed_ratings.append(max(0, min(100, int(round(fval)))))
        if valid:
            ratings = parsed_ratings

    nums = _recommend_skill_nums(hero)
    slot_map = _skill_slot_map(nums)
    skill_order = [slot_map[n] for n in nums if n in slot_map]

    if ratings is None and not skill_order:
        return None
    out: dict[str, Any] = {}
    if ratings is not None:
        out["ratings"] = ratings
    if skill_order:
        out["skillOrder"] = skill_order
    return out


_COMBO_TITLE_ORDER = {
    "Laning": 0,
    "Jungler": 1,
    "Teamfight": 2,
}


def _normalize_combo_title(raw: Any) -> str:
    text = re.sub(r"\s+", " ", str(raw or "")).strip()
    if not text:
        return "Combo"
    lowered = text.lower()
    if lowered.startswith("laning"):
        return "Laning"
    if lowered.startswith("jungl"):
        return "Jungler"
    if lowered.startswith("teamfight"):
        return "Teamfight"
    cleaned = re.sub(r"\s+combos?$", "", text, flags=re.IGNORECASE).strip()
    return cleaned.title() if cleaned else "Combo"


def parse_skill_combos(combos_body: Any, detail_body: Any) -> list[dict]:
    """Parse official skill combos into ordered compact [key, name] step sequences."""
    if not isinstance(combos_body, dict):
        return []
    data = combos_body.get("data")
    records = data.get("records") if isinstance(data, dict) else None
    if not isinstance(records, list) or not records:
        return []

    hero = _hero_data(detail_body)
    nums = _recommend_skill_nums(hero)
    slot_map = _skill_slot_map(nums)

    skill_lookup: dict[int, tuple[str, str]] = {}
    groups = hero.get("heroskilllist") if isinstance(hero, dict) else None
    if isinstance(groups, list):
        for group in groups:
            if not isinstance(group, dict):
                continue
            skills = group.get("skilllist")
            if not isinstance(skills, list):
                continue
            for pos, skill in enumerate(skills):
                if not isinstance(skill, dict) or skill.get("skillid") is None:
                    continue
                try:
                    sid = int(skill["skillid"])
                except (TypeError, ValueError):
                    continue
                if sid in skill_lookup:
                    continue
                key = "Pass" if pos == 0 else slot_map.get(pos, f"S{pos}")
                name = str(skill.get("skillname") or "").strip()
                skill_lookup[sid] = (key, name)

    combos: list[tuple[int, int, dict[str, Any]]] = []
    for idx, record in enumerate(records):
        if not isinstance(record, dict):
            continue
        inner = record.get("data")
        if not isinstance(inner, dict):
            continue
        title = _normalize_combo_title(inner.get("title"))
        desc = _clean_text(inner.get("desc"))
        raw_steps = inner.get("skill_id")
        steps: list[list[str]] = []
        if isinstance(raw_steps, list):
            for raw_step in raw_steps:
                if isinstance(raw_step, dict):
                    step_data = raw_step.get("data")
                    raw_sid = step_data.get("skillid") if isinstance(step_data, dict) else raw_step.get("skillid")
                else:
                    raw_sid = raw_step
                if raw_sid is None or isinstance(raw_sid, bool):
                    continue
                try:
                    sid = int(raw_sid)
                except (TypeError, ValueError):
                    continue
                # Strict precedence:
                # 1. Exact heroskilllist match first (Hanzo demon skills 69100/69200).
                if sid in skill_lookup:
                    key, name = skill_lookup[sid]
                    steps.append([key, name] if name else [key])
                # 2. Basic Attack (sid % 100 == 0 when not a real skill ID).
                elif sid % 100 == 0:
                    steps.append(["BA"])
                # 3. Rounded base skill ID (Guinevere second-phase 8025 -> 8020).
                elif ((sid // 10) * 10) in skill_lookup:
                    key, name = skill_lookup[(sid // 10) * 10]
                    steps.append([key, name] if name else [key])
                # 4. Tens-digit fallback.
                else:
                    slot = (sid // 10) % 10
                    key = slot_map.get(slot, f"S{slot}" if slot > 0 else "Skill")
                    steps.append([key])
        if not steps and not desc:
            continue
        combos.append(
            (
                _COMBO_TITLE_ORDER.get(title, 10),
                idx,
                {"title": title, "steps": steps, "desc": desc},
            )
        )

    combos.sort(key=lambda item: (item[0], item[1]))
    return [item[2] for item in combos]
