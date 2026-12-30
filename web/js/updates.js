/** Wording and decisions for the Updates dialog, which only a self-updating server offers. */

const HIDDEN = /^(docs|ci|test|chore|build|refactor|style)(\([^)]*\))?!?:/;
const PREFIX = /^(\w+)(?:\([^)]*\))?!?:\s*/;

const capitalize = (text) => text.charAt(0).toUpperCase() + text.slice(1);

function changeText(subject) {
  if (/^data: (daily|weekly)/.test(subject)) return "New hero data";
  const type = PREFIX.exec(subject)?.[1];
  const rest = subject.replace(PREFIX, "");
  return type === "fix" ? `Fixed: ${rest}` : capitalize(rest);
}

export function changesSince(changes, commit) {
  const list = changes ?? [];
  const index = list.findIndex((change) => change.commit === commit);
  const newer = index < 0 ? list : list.slice(0, index);
  return [
    ...new Set(newer.filter((change) => !HIDDEN.test(change.subject)).map((change) => changeText(change.subject))),
  ];
}

export function releaseName(release) {
  if (!release?.commit) return "unknown version";
  const date = new Date(release.committedAt).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
  return `${date} (${release.commit.slice(0, 7)})`;
}

export function describeUpdate(status) {
  if (!status.tokenSet) return "Updates are off. Set GHCR_TOKEN on the server to turn them on.";
  if (status.needsPull && status.available) {
    return "A new version is ready, but it needs a newer server. Run docker compose pull, then docker compose up -d.";
  }
  if (status.error) return status.error;
  if (status.available) return "A new version is ready.";
  return status.checkedAt ? "You are up to date." : "Not checked yet.";
}

/** What an open page does once the server runs another version: reload, offer to, or nothing. */
export function reloadAction({ loaded, current, boardEmpty, dialogOpen }) {
  if (!current || loaded === current) return null;
  return boardEmpty && !dialogOpen ? "reload" : "offer";
}
