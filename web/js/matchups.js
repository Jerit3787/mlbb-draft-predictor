/**
 * Who a hero does well or badly against, from the ranked matchup table.
 * Points are win-rate points from your side: positive is good for you.
 * Reads the table the model uses; never changes it.
 */

/** Smaller edges than this are noise. */
export const MIN_MATCHUP_POINTS = 1;

function pickIds(picks) {
  return Object.values(picks ?? {}).filter((id) => id !== null && id !== undefined).map(Number);
}

/**
 * `perspective` is whose hero this is: "ours" (or a suggestion for us), "enemy" (or a ban
 * target), or "neutral" (banned), which is read as ours.
 * `facing` is the other team's picks so far. `good` and `bad` are heroes that can still be
 * picked against it, strongest edge first.
 */
export function heroMatchups(bundle, draft, heroId, { perspective = "ours", limit = 3 } = {}) {
  const none = { facing: [], good: [], bad: [] };
  const ids = (bundle?.model?.heroIds ?? []).map(Number);
  const row = bundle?.model?.counterMatrix?.[ids.indexOf(Number(heroId))];
  if (!Array.isArray(row)) return none;

  const theirs = perspective === "enemy";
  const sign = theirs ? -1 : 1;
  const flex = (draft?.enemyFlex ?? []).map(Number);
  const opponentPicks = theirs ? draft?.ourPicks : draft?.enemyPicks;
  const opponents = [...pickIds(opponentPicks), ...(theirs ? [] : flex)].filter(
    (id) => id !== Number(heroId)
  );
  const taken = new Set([
    ...pickIds(draft?.ourPicks),
    ...pickIds(draft?.enemyPicks),
    ...flex,
    ...(draft?.ourBans ?? []).map(Number),
    ...(draft?.enemyBans ?? []).map(Number),
    Number(heroId),
  ]);
  const openLanes =
    opponents.length >= 5 ? [] : (bundle.lanes ?? []).filter((lane) => (opponentPicks?.[lane] ?? null) === null);
  const heroes = new Map((bundle.heroes ?? []).map((hero) => [Number(hero.id), hero]));
  const entry = (id) => ({ heroId: id, points: sign * Number(row[ids.indexOf(id)] ?? 0) * 100 });

  const open = ids
    .filter((id) => !taken.has(id) && heroes.get(id)?.lanes?.some((lane) => openLanes.includes(lane)))
    .map(entry)
    .filter(({ points }) => Math.abs(points) >= MIN_MATCHUP_POINTS)
    .sort((a, b) => Math.abs(b.points) - Math.abs(a.points) || a.heroId - b.heroId);
  return {
    facing: opponents.map(entry),
    good: open.filter(({ points }) => points > 0).slice(0, limit),
    bad: open.filter(({ points }) => points < 0).slice(0, limit),
  };
}

/** A hero prior of 0.08 is about a 52% win rate, after allowing for few games. */
export const STRONG_PRIOR = 0.08;

/**
 * What stands out about one hero for us, given the real picks so far (open places are not
 * filled in). `strength` is 1 (strong in this rank), -1 (weak) or 0. The hero ids are the
 * clearest matchup or pairing of at least one point, or null.
 */
export function pickEdges(bundle, draft, heroId, { rankTier = null } = {}) {
  const model = bundle?.model ?? {};
  const ids = (model.heroIds ?? []).map(Number);
  const me = ids.indexOf(Number(heroId));
  const extreme = (matrix, others, sign) => {
    let best = null;
    for (const id of others) {
      const points = sign * Number(matrix?.[me]?.[ids.indexOf(id)] ?? 0) * 100;
      if (points >= MIN_MATCHUP_POINTS && (!best || points > best.points)) best = { id, points };
    }
    return best?.id ?? null;
  };
  const others = (list) => list.filter((id) => id !== Number(heroId));
  const ours = others(pickIds(draft?.ourPicks));
  const theirs = others([...pickIds(draft?.enemyPicks), ...(draft?.enemyFlex ?? []).map(Number)]);
  const prior = Number((model.rankPriors?.[rankTier] ?? model.heroPrior)?.[me] ?? 0);
  const isFront = (index) => Number(model.heroFrontline?.[index] ?? 0) > 0;
  return {
    strength: prior >= STRONG_PRIOR ? 1 : prior <= -STRONG_PRIOR ? -1 : 0,
    goodInto: extreme(model.counterMatrix, theirs, 1),
    weakTo: extreme(model.counterMatrix, theirs, -1),
    pairsWith: extreme(model.allyMatrix, ours, 1),
    clashesWith: extreme(model.allyMatrix, ours, -1),
    // Any draft starts without a frontline, so only say it once the team takes shape.
    addsFrontline: ours.length >= 2 && isFront(me) && !ours.some((id) => isFront(ids.indexOf(id))),
  };
}
