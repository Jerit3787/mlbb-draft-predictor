/** How old the ranked rates are, in calendar days, for the header chip. */

// Moonton can skip a day or two, so older rates than that are worth pointing out.
export const STALE_AFTER_DAYS = 4;
const DAY_MS = 86_400_000;

/** The viewer's day on which Moonton updated the rates, or the day of the snapshot in older app data. */
export function ratesDay(meta) {
  const updated = new Date(meta?.ratesUpdatedAt ?? NaN);
  if (Number.isNaN(updated.getTime())) return meta?.snapshotDate;
  const pad = (value) => String(value).padStart(2, "0");
  return `${updated.getFullYear()}-${pad(updated.getMonth() + 1)}-${pad(updated.getDate())}`;
}

export function dataAge(snapshotDate, now = new Date()) {
  const snapshot = /^\d{4}-\d{2}-\d{2}$/.test(snapshotDate ?? "") ? Date.parse(snapshotDate) : NaN;
  if (Number.isNaN(snapshot)) return { days: null, label: "data date unknown", stale: false };
  // Compare the viewer's calendar date with the snapshot date, both as UTC midnights.
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.max(0, Math.round((today - snapshot) / DAY_MS));
  const label = days === 0 ? "data from today" : `data ${days} day${days === 1 ? "" : "s"} old`;
  return { days, label, stale: days >= STALE_AFTER_DAYS };
}
