/** How old the exported data is, in calendar days, for the header chip. */

// The data is refreshed daily, so this allows for one missed run and a late one.
export const STALE_AFTER_DAYS = 3;
const DAY_MS = 86_400_000;

export function dataAge(snapshotDate, now = new Date()) {
  const snapshot = /^\d{4}-\d{2}-\d{2}$/.test(snapshotDate ?? "") ? Date.parse(snapshotDate) : NaN;
  if (Number.isNaN(snapshot)) return { days: null, label: "data date unknown", stale: false };
  // Compare the viewer's calendar date with the snapshot date, both as UTC midnights.
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.max(0, Math.round((today - snapshot) / DAY_MS));
  const label = days === 0 ? "data from today" : `data ${days} day${days === 1 ? "" : "s"} old`;
  return { days, label, stale: days >= STALE_AFTER_DAYS };
}
