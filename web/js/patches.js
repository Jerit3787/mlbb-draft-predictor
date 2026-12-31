/** Recent balance changes, and whether the rates on screen already include them. */

import { ratesDay } from "./dataAge.js";

const RATE_DAYS = 7;
const DAY_MS = 86_400_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export const CHANGE_LABELS = { new: "New", buff: "Buffed", nerf: "Nerfed", adjust: "Adjusted" };

/** "2026-12-24" as "24 Dec". */
export function shortDay(iso) {
  const [, month, day] = /^\d{4}-(\d{2})-(\d{2})/.exec(iso ?? "") ?? [];
  return MONTHS[month - 1] ? `${Number(day)} ${MONTHS[month - 1]}` : "unknown date";
}

export function recentPatches(bundle) {
  return bundle?.meta?.patches?.list ?? [];
}

/** The days the rates of a lens cover, for the header. */
export function coverageLabel(bundle, lens) {
  const meta = bundle?.meta ?? {};
  return lens === "pro"
    ? `games to ${shortDay(meta.proData?.dateRange?.latest)}`
    : `${RATE_DAYS} days to ${shortDay(ratesDay(meta))}`;
}

/** How much of a lens's rates were played after ``date``: "all", "some" or "none". */
export function coverageSince(bundle, lens, date) {
  const meta = bundle?.meta ?? {};
  if (lens === "pro") return date > (meta.proData?.dateRange?.latest ?? "") ? "none" : "some";
  const end = ratesDay(meta) ?? "";
  if (date > end) return "none";
  const start = new Date(Date.parse(end) - RATE_DAYS * DAY_MS).toISOString().slice(0, 10);
  return date < start ? "all" : "some";
}

/** A hero's changes in the recent patches, newest first. */
export function heroChanges(bundle, heroId) {
  return recentPatches(bundle)
    .map(({ version, date, changes }) => ({ version, date, type: changes[String(heroId)] }))
    .filter(({ type }) => type in CHANGE_LABELS);
}

/** The newest change, but only while the rates do not fully include it. */
export function openChange(bundle, heroId, lens) {
  const [latest] = heroChanges(bundle, heroId);
  if (!latest || coverageSince(bundle, lens, latest.date) === "all") return null;
  return { type: latest.type, text: `${CHANGE_LABELS[latest.type]} ${shortDay(latest.date)}` };
}

/** One or two sentences for the hero detail, or null without a recent change. */
export function changeNote(bundle, heroId, lens) {
  const changes = heroChanges(bundle, heroId);
  if (changes.length === 0) return null;
  const [first, ...rest] = changes.map(
    ({ version, date, type }) => `${CHANGE_LABELS[type].toLowerCase()} in ${version} (${shortDay(date)})`
  );
  const what = `${first[0].toUpperCase()}${first.slice(1)}${rest.length > 0 ? `, ${rest.join(", ")}` : ""}.`;
  const covered = coverageSince(bundle, lens, changes[0].date);
  const rates = lens === "pro" ? "pro numbers" : "ranked rates";
  const share = {
    all: `The ${rates} already include ${rest.length > 0 ? "these changes" : "this"}.`,
    some: lens === "pro" ? `The ${rates} are mostly from before this.` : `The ${rates} mix games from before and after the latest change.`,
    none: `The ${rates} are from before the latest change.`,
  }[covered];
  return `${what} ${share}`;
}

/** One patch as [label, hero names] lines. */
export function patchLines(patch, nameOf) {
  return Object.entries(CHANGE_LABELS)
    .map(([type, label]) => [
      label,
      Object.keys(patch.changes)
        .filter((id) => patch.changes[id] === type)
        .map((id) => nameOf(Number(id)))
        .sort((a, b) => a.localeCompare(b))
        .join(", "),
    ])
    .filter(([, names]) => names);
}
