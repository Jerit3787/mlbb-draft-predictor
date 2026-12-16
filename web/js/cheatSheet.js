/**
 * Pure loading-screen cheat sheet helpers: hero combat profile, official skill combos,
 * and multi-build resolution through bundle.items + bundle.buildCatalog.
 * Reference only — never alters model probabilities.
 */

const RATING_AXES = [
  { key: "durability", label: "Durability" },
  { key: "offense", label: "Offense" },
  { key: "control", label: "Control" },
  { key: "difficulty", label: "Difficulty" },
];

function clampRating(value) {
  if (value === null || value === undefined || typeof value === "boolean") return null;
  if (typeof value === "string" && value.trim() === "") return null;
  const num = Number(value);
  if (!Number.isFinite(num)) return null;
  return Math.max(0, Math.min(100, Math.round(num)));
}

/**
 * Return { ratings: [{ key, label, value }], skillOrder: string[] } or null.
 */
export function heroProfileSummary(hero) {
  const raw = hero?.profile;
  if (!raw || typeof raw !== "object") return null;

  let ratings = [];
  if (Array.isArray(raw.ratings) && raw.ratings.length === 4) {
    const mapped = RATING_AXES.map((axis, idx) => ({
      ...axis,
      value: clampRating(raw.ratings[idx]),
    }));
    if (mapped.every((m) => m.value !== null)) {
      ratings = mapped;
    }
  } else if (raw.ratings && typeof raw.ratings === "object") {
    const mapped = RATING_AXES.map((axis) => ({
      ...axis,
      value: clampRating(raw.ratings[axis.key]),
    }));
    if (mapped.every((m) => m.value !== null)) {
      ratings = mapped;
    }
  }

  const skillOrder = Array.isArray(raw.skillOrder)
    ? raw.skillOrder.map((s) => String(s || "").trim()).filter(Boolean)
    : [];

  if (ratings.length === 0 && skillOrder.length === 0) return null;
  return { ratings, skillOrder };
}

function normalizeStep(rawStep) {
  if (Array.isArray(rawStep) && rawStep.length > 0) {
    const key = String(rawStep[0] || "").trim();
    if (!key) return null;
    const rawName = rawStep.length > 1 ? String(rawStep[1] || "").trim() : "";
    const name = rawName || (key === "BA" ? "Basic Attack" : key);
    return { key, name };
  }
  if (rawStep && typeof rawStep === "object") {
    const key = String(rawStep.key || "").trim();
    if (!key) return null;
    const rawName = String(rawStep.name || "").trim();
    const name = rawName || (key === "BA" ? "Basic Attack" : key);
    return { key, name };
  }
  return null;
}

/**
 * Return normalized [{ title, steps: [{ key, name }], desc }] for hero.combos.
 */
export function heroCombos(hero) {
  const raw = hero?.combos;
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const out = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const title = String(entry.title || "Combo").trim() || "Combo";
    const desc = String(entry.desc || "").trim();
    const steps = Array.isArray(entry.steps)
      ? entry.steps.map(normalizeStep).filter(Boolean)
      : [];
    if (steps.length === 0 && !desc) continue;
    out.push({ title, steps, desc });
  }
  return out;
}

/**
 * Format compact skill legend strings grouping distinct names per key (preserves morph-hero forms).
 */
export function comboLegendEntries(steps) {
  if (!Array.isArray(steps) || steps.length === 0) return [];
  const byKey = new Map();
  for (const step of steps) {
    if (!step || step.key === "BA") continue;
    const key = String(step.key || "").trim();
    const name = String(step.name || "").trim();
    if (!key || !name || name === key) continue;
    let names = byKey.get(key);
    if (!names) {
      names = [];
      byKey.set(key, names);
    }
    if (!names.includes(name)) names.push(name);
  }
  return [...byKey.entries()].map(([key, names]) => `${key} ${names.join(" / ")}`);
}

/**
 * Expand a hero-lane build (primary + optional compact alts) into uniform build variant cards.
 */
export function resolveBuildVariants(bundle, build) {
  if (!build || typeof build !== "object") return [];
  const primary = {
    label: "Build 1",
    items: Array.isArray(build.items) ? build.items : [],
    emblem: build.emblem ?? {},
    spell: build.spell ?? {},
    runes: Array.isArray(build.runes) ? build.runes : [],
    pickRate: build.pickRate,
    winRate: build.winRate,
  };
  const alts = Array.isArray(build.alts) ? build.alts : [];
  if (alts.length === 0) return [primary];

  const bundleItems = bundle?.items && typeof bundle.items === "object" ? bundle.items : {};
  const catalog = bundle?.buildCatalog && typeof bundle.buildCatalog === "object" ? bundle.buildCatalog : {};
  const catItems = catalog.items && typeof catalog.items === "object" ? catalog.items : {};
  const catSpells = catalog.spells && typeof catalog.spells === "object" ? catalog.spells : {};
  const catEmblems = catalog.emblems && typeof catalog.emblems === "object" ? catalog.emblems : {};
  const catRunes = catalog.runes && typeof catalog.runes === "object" ? catalog.runes : {};

  const variants = [primary];
  for (const alt of alts) {
    if (!alt || typeof alt !== "object") continue;
    const itemIds = Array.isArray(alt.itemIds)
      ? alt.itemIds
          .filter((rawId) => rawId !== null && rawId !== undefined && String(rawId).trim() !== "")
          .map((rawId) => String(rawId).trim())
      : [];
    const items = itemIds.map((id) => {
      const info = bundleItems[id] ?? catItems[id] ?? null;
      return {
        id,
        name: info?.name ?? `Item ${id}`,
        icon: info?.icon ?? "",
      };
    });

    const spellId =
      alt.spellId !== undefined && alt.spellId !== null ? String(alt.spellId).trim() : "";
    const spellInfo = spellId ? catSpells[spellId] : null;
    const spell = {
      id: spellId,
      name: spellInfo?.name ?? (spellId ? `Spell ${spellId}` : ""),
      icon: spellInfo?.icon ?? "",
    };

    const emblemName = String(alt.emblem || "");
    const emblemInfo = emblemName ? catEmblems[emblemName] : null;
    const emblem = {
      name: emblemName,
      attrs: emblemInfo?.attrs ?? "",
      icon: emblemInfo?.icon ?? "",
    };

    const runeIds = Array.isArray(alt.runeIds)
      ? alt.runeIds
          .filter((rawId) => rawId !== null && rawId !== undefined && String(rawId).trim() !== "")
          .map((rawId) => String(rawId).trim())
      : [];
    const runes = runeIds.map((id) => {
      const info = catRunes[id];
      const name = typeof info === "string" ? info : info?.name ?? `Talent ${id}`;
      return { id, name };
    });

    variants.push({
      label: `Build ${variants.length + 1}`,
      items,
      emblem,
      spell,
      runes,
      pickRate: alt.pickRate,
      winRate: alt.winRate,
    });
  }
  return variants;
}
