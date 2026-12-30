/**
 * Profiles stored on the server: each has its own games, hero pool, lane focus and rank tier.
 * This browser keeps a copy of each signed-in profile plus what the server last confirmed, and
 * sends the difference. So the app works offline, and two devices never erase each other's games.
 */

export const PROFILES_STORAGE_KEY = "mlbb-draft-assistant:profiles:v1";
const COPY_PREFIX = "mlbb-draft-assistant:profile:v1:";

const EMPTY = { entries: [], tiers: {}, prefs: {} };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** What changed from `base` to `data`, or null when nothing did. */
export function diffProfile(base, data) {
  const before = new Map(base.entries.map((entry) => [entry.id, entry]));
  const after = new Set(data.entries.map((entry) => entry.id));
  const put = data.entries.filter((entry) => !same(before.get(entry.id), entry));
  const remove = base.entries.map((entry) => entry.id).filter((id) => !after.has(id));
  const tiers = {};
  for (const id of new Set([...Object.keys(base.tiers), ...Object.keys(data.tiers)])) {
    if (base.tiers[id] !== data.tiers[id]) tiers[id] = data.tiers[id] ?? null;
  }
  const prefs = Object.fromEntries(Object.entries(data.prefs).filter(([key, value]) => base.prefs[key] !== value));
  const nothing = put.length + remove.length + Object.keys(tiers).length + Object.keys(prefs).length === 0;
  return nothing ? null : { put, remove, tiers, prefs };
}

export function applyChanges(data, changes) {
  if (!changes) return data;
  const gone = new Set([...changes.remove, ...changes.put.map((entry) => entry.id)]);
  const entries = [...data.entries.filter((entry) => !gone.has(entry.id)), ...changes.put].sort((a, b) =>
    String(a.at ?? "").localeCompare(String(b.at ?? ""))
  );
  const tiers = { ...data.tiers, ...changes.tiers };
  for (const [id, tier] of Object.entries(tiers)) if (tier === null) delete tiers[id];
  return { entries, tiers, prefs: { ...data.prefs, ...changes.prefs } };
}

/** Sends one request to the server. A failed one throws, with `status` set if the server answered. */
export async function profileRequest(path, { key, body } = {}) {
  const response = await fetch(`./api/${path}`, {
    method: body ? "POST" : "GET",
    cache: "no-store",
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(key ? { "X-Profile-Key": key } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let reply = null;
  try {
    reply = await response.json();
  } catch {
    // A page from something in between, such as a proxy's error.
  }
  if (!response.ok || !reply) {
    throw Object.assign(new Error(reply?.error ?? "The server did not answer. Try again."), { status: response.status });
  }
  return reply;
}

/** `storage` may be null or fail, for example in private windows. Then profiles last until the page closes. */
export function createProfiles({ storage, request = profileRequest, onChange = () => {} }) {
  const memory = new Map();
  const get = (key) => {
    let text = null;
    try {
      text = storage.getItem(key);
    } catch {
      // Falls back to memory below.
    }
    try {
      return JSON.parse(text ?? memory.get(key) ?? "null");
    } catch {
      return null;
    }
  };
  const set = (key, value) => {
    const text = JSON.stringify(value);
    try {
      storage.setItem(key, text);
      memory.delete(key);
    } catch {
      memory.set(key, text);
      try {
        // Without this, an older copy would be read instead of the one in memory.
        storage.removeItem(key);
      } catch {
        // No storage at all.
      }
    }
  };
  const drop = (key) => {
    memory.delete(key);
    try {
      storage.removeItem(key);
    } catch {
      // Nothing was stored.
    }
  };

  const state = () => {
    const saved = get(PROFILES_STORAGE_KEY);
    return { active: saved?.active ?? null, list: Array.isArray(saved?.list) ? saved.list : [] };
  };
  const find = (id) => state().list.find((profile) => profile.id === id) ?? null;
  const active = () => find(state().active);
  const copyOf = (id) => get(COPY_PREFIX + id) ?? { base: EMPTY, data: EMPTY };
  const unsent = (id) => diffProfile(copyOf(id).base, copyOf(id).data);
  const problems = new Map();
  const running = new Map();
  let server = null;

  const updateList = (id, change) => {
    const { active: current, list } = state();
    set(PROFILES_STORAGE_KEY, { active: current, list: list.map((item) => (item.id === id ? { ...item, ...change } : item)) });
  };

  async function syncNow(id) {
    const profile = find(id);
    if (!profile) return;
    const sent = copyOf(id).data;
    const changes = unsent(id);
    try {
      const reply = await request(changes ? "profile/changes" : "profile", { key: profile.token, body: changes ?? undefined });
      if (find(id)?.token !== profile.token) return;
      // Keeps what the user changed while the request was on its way.
      const later = diffProfile(sent, copyOf(id).data);
      set(COPY_PREFIX + id, { base: reply.data, data: applyChanges(reply.data, later) });
      updateList(id, { name: reply.name });
      problems.delete(id);
      if (later) await syncNow(id);
    } catch (error) {
      if (find(id)?.token === profile.token) problems.set(id, error.status === 401 ? "signed-out" : "offline");
    }
  }

  /** Brings the open profile up to date. Calls while one is running share it. */
  function sync() {
    const id = state().active;
    if (!find(id)) return Promise.resolve();
    if (!running.has(id)) {
      const run = syncNow(id).finally(() => {
        running.delete(id);
        onChange();
      });
      running.set(id, run);
    }
    return running.get(id);
  }

  const post = (path, body) => request(path, { key: active()?.token, body });

  function open({ id, name, token, data }) {
    const { list } = state();
    // Signing in again keeps changes that were not sent yet.
    if (!list.some((item) => item.id === id)) set(COPY_PREFIX + id, { base: data, data });
    set(PROFILES_STORAGE_KEY, { active: id, list: [...list.filter((item) => item.id !== id), { id, name, token }] });
    problems.delete(id);
  }

  function forget(id) {
    const { list } = state();
    set(PROFILES_STORAGE_KEY, { active: null, list: list.filter((item) => item.id !== id) });
    drop(COPY_PREFIX + id);
    problems.delete(id);
  }

  return {
    active,
    list: () => state().list.map(({ id, name }) => ({ id, name })),
    data: () => copyOf(state().active).data,
    /** { create } when the server offers profiles, otherwise null. */
    server: () => server,
    status() {
      const { active: id } = state();
      if (problems.has(id)) return problems.get(id);
      return unsent(id) ? "sending" : "saved";
    },
    hasUnsent: () => Boolean(unsent(state().active)),
    async findServer() {
      try {
        const reply = await request("profiles");
        server = typeof reply.create === "boolean" ? { create: reply.create } : null;
      } catch {
        // Not the Docker server, an older one, or offline: signed-in profiles still work.
      }
    },
    update(change) {
      const { active: id } = state();
      const { base, data } = copyOf(id);
      set(COPY_PREFIX + id, { base, data: change(data) });
      sync();
    },
    sync,
    open: (id) => set(PROFILES_STORAGE_KEY, { ...state(), active: find(id) ? id : null }),
    signIn: async (name, pin) => open(await request("profiles/sign-in", { body: { name, pin } })),
    join: async (code) => open(await request("profiles/join", { body: { code } })),
    /** A link that opens this profile once in another browser. */
    async link(here) {
      const { code, host } = await post("profile/link", {});
      return `${host ? `https://${host}/` : here}#join=${code}`;
    },
    create: async (name, pin) => open(await request("profiles", { body: { name, pin } })),
    async rename(name) {
      const { id } = active();
      updateList(id, { name: (await post("profile/rename", { name })).name });
    },
    changePin: (pin, newPin) => post("profile/pin", { pin, newPin }),
    async remove(pin) {
      const { id } = active();
      await post("profile/delete", { pin });
      forget(id);
    },
    async signOut() {
      const { id } = active();
      const goodbye = post("profile/sign-out", {});
      forget(id);
      // This device forgets the profile even when the server cannot be reached.
      await goodbye.catch(() => {});
    },
    /** Whether a storage event is about profiles. */
    owns: (key) => key === null || key === PROFILES_STORAGE_KEY || key.startsWith(COPY_PREFIX),
  };
}
