/** Keeps the served app files: the built-in copy, or a newer one downloaded into dataDir. */
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

/** Raise this when web/ starts to need something new from server/. */
export const SERVER_VERSION = 1;

const run = promisify(execFile);
const COMMIT = /^[0-9a-f]{40}$/;
const MIN_HEROES = 100;

const readJson = async (file) => JSON.parse(await readFile(file, "utf8"));
const releaseOf = (root) => readJson(path.join(root, "version.json")).catch(() => null);
const time = (release) => Date.parse(release?.committedAt ?? "") || 0;

async function isComplete(root, commit) {
  try {
    const info = await readJson(path.join(root, "version.json"));
    const bundle = await readJson(path.join(root, "data/draft-data.json"));
    await readFile(path.join(root, "index.html"));
    await readFile(path.join(root, "js/app.js"));
    const files = await readdir(root, { withFileTypes: true, recursive: true });
    return (
      info.commit === commit &&
      bundle.heroes.length >= MIN_HEROES &&
      Boolean(bundle.model) &&
      files.every((file) => file.isFile() || file.isDirectory())
    );
  } catch {
    return false;
  }
}

export async function createUpdater({ builtinRoot, dataDir, registry = null }) {
  const releasesDir = path.join(dataDir, "releases");
  const stateFile = path.join(dataDir, "state.json");
  const dirOf = (commit) => (commit ? path.join(releasesDir, commit) : builtinRoot);

  // current/previous: a downloaded commit, or null for the built-in files.
  let state = { current: null, previous: undefined, auto: false, skipped: null };
  let latest = null;
  let checkedAt = null;
  let error = null;
  let busy = false;
  let currentRelease;
  let previousRelease;

  async function save() {
    await writeFile(`${stateFile}.tmp`, JSON.stringify(state));
    await rename(`${stateFile}.tmp`, stateFile);
  }

  async function describe() {
    currentRelease = await releaseOf(dirOf(state.current));
    previousRelease = state.previous === undefined ? null : await releaseOf(dirOf(state.previous));
  }

  async function switchTo(commit, changes) {
    state = { ...state, previous: state.current, current: commit, ...changes };
    await save();
    await describe();
    const keep = new Set([state.current, state.previous]);
    for (const name of await readdir(releasesDir)) {
      if (!keep.has(name)) await rm(path.join(releasesDir, name), { recursive: true, force: true });
    }
  }

  async function exclusive(work) {
    if (busy) throw new Error("An update is already running.");
    if (!registry) throw new Error("Set GHCR_TOKEN on the server to get updates.");
    busy = true;
    try {
      const result = await work();
      error = null;
      return result;
    } catch (failure) {
      error = failure.message;
      throw failure;
    } finally {
      busy = false;
    }
  }

  async function lookUp() {
    latest = await registry.latest();
    checkedAt = new Date().toISOString();
    if (!COMMIT.test(latest.release?.commit ?? "")) throw new Error("The release info is not valid.");
  }

  const available = () =>
    Boolean(latest) &&
    latest.release.commit !== currentRelease?.commit &&
    time(latest.release) >= time(currentRelease);
  const needsPull = () => (latest?.release.server ?? 1) > SERVER_VERSION;

  async function fetchLatest() {
    const { release, layer } = latest;
    if (needsPull()) {
      throw new Error("This version needs a newer server. Run docker compose pull, then docker compose up -d.");
    }
    if (release.commit === state.previous && (await isComplete(dirOf(release.commit), release.commit))) {
      return;
    }
    const temp = await mkdtemp(path.join(dataDir, "download-"));
    try {
      const archive = path.join(temp, "layer.tgz");
      await writeFile(archive, await registry.download(layer));
      await run("tar", ["-xzf", archive, "-C", temp]);
      const root = path.join(temp, "app/web");
      if (!(await isComplete(root, release.commit))) {
        throw new Error("The new version is incomplete, so nothing was changed.");
      }
      await rm(dirOf(release.commit), { recursive: true, force: true });
      await rename(root, dirOf(release.commit));
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }

  async function installLatest() {
    if (!available()) return;
    await fetchLatest();
    await switchTo(latest.release.commit, { skipped: null });
  }

  await mkdir(releasesDir, { recursive: true });
  for (const name of await readdir(dataDir)) {
    if (name.startsWith("download-")) await rm(path.join(dataDir, name), { recursive: true, force: true });
  }
  state = { ...state, ...(await readJson(stateFile).catch(() => ({}))) };
  if (state.current !== null) {
    const usable = COMMIT.test(state.current) && (await isComplete(dirOf(state.current), state.current));
    const newer = usable && time(await releaseOf(dirOf(state.current))) > time(await releaseOf(builtinRoot));
    // A pulled image, or a damaged download: use the built-in files.
    if (!newer) {
      state = { ...state, current: null, previous: undefined };
      await save();
    }
  }
  await describe();

  return {
    root: () => dirOf(state.current),
    status: () => ({
      current: currentRelease,
      previous: previousRelease,
      latest: latest?.release ?? null,
      available: available(),
      needsPull: needsPull(),
      auto: state.auto,
      checkedAt,
      error,
      busy,
    }),
    check: () => exclusive(lookUp),
    install: () =>
      exclusive(async () => {
        await lookUp();
        await installLatest();
      }),
    /** The timed check: looks for a release, and installs it when automatic updates are on. */
    tick: () =>
      exclusive(async () => {
        await lookUp();
        if (state.auto && !needsPull() && latest.release.commit !== state.skipped) await installLatest();
      }),
    async rollback() {
      if (busy) throw new Error("An update is already running.");
      if (state.previous === undefined) throw new Error("There is no previous version to go back to.");
      busy = true;
      try {
        if (state.previous !== null && !(await isComplete(dirOf(state.previous), state.previous))) {
          throw new Error("The previous version is no longer complete.");
        }
        const left = currentRelease?.commit ?? null;
        const goingBack = time(previousRelease) < time(currentRelease);
        await switchTo(state.previous, { skipped: goingBack ? left : null });
      } finally {
        busy = false;
      }
    },
    async setAuto(enabled) {
      state = { ...state, auto: enabled };
      await save();
    },
  };
}
