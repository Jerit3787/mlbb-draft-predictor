/**
 * Profiles: each person's games, hero pool and settings, kept in dataDir/profiles.
 * PINs work only at private addresses. Elsewhere a browser joins with a link made at a private address.
 */
import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

import { HttpError, readBody } from "./http.mjs";

export const MAX_PROFILES = 50;
export const MAX_GAMES = 500;
const MAX_CHANGES_BYTES = 1024 * 1024;
const MAX_DEVICES = 20;
const MIN_PIN = 6;
const MAX_PIN = 64;
const MAX_NAME = 24;
const MAX_WRONG_PINS = 10;
const LOCK_MS = 15 * 60_000;
const MAX_HASHING = 8;
const MAX_LINKS = 10;
const LINK_MS = 7 * 24 * 3_600_000;

const ID = /^[0-9a-f]{12}$/;
const WORD = /^[a-z_]{1,20}$/;
const TIERS = new Set(["main", "comfort", "learning"]);

const hashPin = promisify(scrypt);
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const sameHex = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
const nameKey = (name) => name.normalize("NFKC").toLowerCase();
const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const word = (value) => (typeof value === "string" && WORD.test(value) ? value : null);
const heroId = (value) => (Number.isInteger(value) && value > 0 ? value : null);

function validName(value) {
  const name = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
  if (!name || [...name].length > MAX_NAME || /\p{C}/u.test(name)) {
    throw new HttpError(400, `Choose a name of 1 to ${MAX_NAME} characters.`);
  }
  return name;
}

function validPin(value) {
  if (typeof value !== "string" || value.length < MIN_PIN || value.length > MAX_PIN) {
    throw new HttpError(400, `Choose a PIN of at least ${MIN_PIN} characters.`);
  }
  return value;
}

function cleanPicks(picks) {
  const lanes = Object.entries(isObject(picks) ? picks : {}).filter(([lane]) => word(lane));
  return Object.fromEntries(lanes.slice(0, 5).map(([lane, id]) => [lane, heroId(id)]));
}

const cleanBans = (bans) => (Array.isArray(bans) ? bans.filter(heroId).slice(0, 5) : []);

/** Keeps only the known fields of a game, or returns null when it is not a game. */
function cleanGame(game) {
  if (!isObject(game) || typeof game.id !== "string" || !game.id || game.id.length > 64) return null;
  if (game.result !== "won" && game.result !== "lost") return null;
  const at = new Date(game.at);
  const p = game.probability;
  return {
    id: game.id,
    at: Number.isNaN(at.getTime()) ? new Date(0).toISOString() : at.toISOString(),
    signature: typeof game.signature === "string" ? game.signature.slice(0, 400) : "",
    ourSide: game.ourSide === "red" ? "red" : "blue",
    lens: word(game.lens),
    rankTier: word(game.rankTier),
    ourPicks: cleanPicks(game.ourPicks),
    enemyPicks: cleanPicks(game.enemyPicks),
    ourBans: cleanBans(game.ourBans),
    enemyBans: cleanBans(game.enemyBans),
    myLane: word(game.myLane),
    probability: typeof p === "number" && p >= 0 && p <= 1 ? p : null,
    result: game.result,
    ...(game.edited === true ? { edited: true } : {}),
  };
}

const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** Applies what a browser changed: { put: [game], remove: [id], tiers: { heroId: tier|null }, prefs }. */
function applyChanges(data, changes) {
  const games = new Map(data.entries.map((game) => [game.id, game]));
  for (const id of Array.isArray(changes.remove) ? changes.remove : []) games.delete(id);
  for (const game of (Array.isArray(changes.put) ? changes.put : []).map(cleanGame)) {
    if (game) games.set(game.id, game);
  }
  const tiers = new Map(Object.entries(data.tiers));
  for (const [id, tier] of Object.entries(isObject(changes.tiers) ? changes.tiers : {})) {
    if (!/^[1-9]\d{0,4}$/.test(id)) continue;
    if (TIERS.has(tier)) tiers.set(id, tier);
    else tiers.delete(id);
  }
  const prefs = { ...data.prefs };
  for (const key of ["laneFocus", "rankTier"]) {
    const value = word(changes.prefs?.[key]);
    if (value) prefs[key] = value;
  }
  const entries = [...games.values()].sort((a, b) => compare(a.at, b.at) || compare(a.id, b.id));
  return { entries: entries.slice(-MAX_GAMES), tiers: Object.fromEntries([...tiers].slice(0, 1000)), prefs };
}

export function createProfiles({ dataDir, publicHost = "" }) {
  const root = path.join(dataDir, "profiles");
  const wrongPins = new Map();
  let hashing = 0;

  // Read from disk each time, so resetPin.mjs works while the server runs.
  const file = (id, name) => path.join(root, id, name);
  const read = (id, name) => JSON.parse(readFileSync(file(id, name), "utf8"));
  const write = (id, name, value) => {
    const temp = file(id, `${name}.tmp`);
    writeFileSync(temp, JSON.stringify(value), { mode: 0o600 });
    renameSync(temp, file(id, name));
  };
  const accounts = () =>
    (existsSync(root) ? readdirSync(root) : [])
      .filter((id) => ID.test(id) && existsSync(file(id, "account.json")))
      .map((id) => read(id, "account.json"));
  const byName = (name) => accounts().find((account) => nameKey(account.name) === nameKey(name));

  function checkFree(name, ownId = null) {
    const other = byName(name);
    if (other && other.id !== ownId) throw new HttpError(409, "That name is taken. Choose another.");
  }

  async function hash(pin, salt) {
    if (hashing >= MAX_HASHING) throw new HttpError(429, "The server is busy. Try again in a moment.");
    hashing += 1;
    try {
      return (await hashPin(pin, salt, 32)).toString("hex");
    } finally {
      hashing -= 1;
    }
  }

  async function newPin(pin) {
    const salt = randomBytes(16).toString("hex");
    return { salt, hash: await hash(validPin(pin), salt) };
  }

  async function checkPin(account, pin) {
    const given = typeof pin === "string" ? pin.slice(0, MAX_PIN + 1) : "";
    const now = Date.now();
    const recent = account ? (wrongPins.get(account.id) ?? []).filter((at) => now - at < LOCK_MS) : [];
    if (recent.length >= MAX_WRONG_PINS) throw new HttpError(429, "Too many wrong PINs. Try again in 15 minutes.");
    // Counted before the slow check, so many tries at once cannot pass the limit.
    if (account) wrongPins.set(account.id, [...recent, now]);
    const hashed = await hash(given, account?.pin.salt ?? "none");
    // An unknown name takes as long and gets the same answer.
    if (!account || !sameHex(hashed, account.pin.hash)) throw new HttpError(401, "Wrong name or PIN.");
    wrongPins.delete(account.id);
  }

  function addDevice(id) {
    const secret = randomBytes(32).toString("hex");
    const account = read(id, "account.json");
    account.devices = [...account.devices, sha256(secret)].slice(-MAX_DEVICES);
    write(id, "account.json", account);
    return { id, name: account.name, token: `${id}.${secret}`, data: read(id, "data.json") };
  }

  /** The profile a signed-in device belongs to, and the hash of its key. */
  function signedIn(req) {
    const [id, secret = ""] = String(req.headers["x-profile-key"] ?? "").split(".");
    const device = sha256(secret);
    if (ID.test(id) && existsSync(file(id, "account.json"))) {
      const account = read(id, "account.json");
      if (account.devices.some((known) => sameHex(known, device))) return { account, device };
    }
    throw new HttpError(401, "Sign in again.");
  }

  const openLinks = (account) => (account.links ?? []).filter(({ expires }) => expires > Date.now());

  /** Connects a browser with a shared link. Each link works once. */
  function join({ code }) {
    const [id, secret = ""] = String(code ?? "").split(".");
    if (ID.test(id) && existsSync(file(id, "account.json"))) {
      const account = read(id, "account.json");
      const links = openLinks(account);
      const used = links.find(({ hash: known }) => sameHex(known, sha256(secret)));
      if (used) {
        write(id, "account.json", { ...account, links: links.filter((link) => link !== used) });
        return addDevice(id);
      }
    }
    throw new HttpError(404, "This link was already used or is too old. Ask for a new one.");
  }

  async function create({ name: rawName, pin: rawPin }) {
    const name = validName(rawName);
    checkFree(name);
    const pin = await newPin(rawPin);
    // Checked again, because hashing the PIN gave others time to take the name.
    checkFree(name);
    if (accounts().length >= MAX_PROFILES) throw new HttpError(409, `This server already has ${MAX_PROFILES} profiles.`);
    const id = randomBytes(6).toString("hex");
    mkdirSync(path.join(root, id), { recursive: true, mode: 0o700 });
    write(id, "data.json", { entries: [], tiers: {}, prefs: {} });
    write(id, "account.json", { id, name, pin, devices: [], createdAt: new Date().toISOString() });
    return addDevice(id);
  }

  async function signIn({ name, pin }) {
    const account = typeof name === "string" ? byName(name.trim().replace(/\s+/g, " ")) : undefined;
    await checkPin(account, pin);
    return addDevice(account.id);
  }

  const own = {
    async changes({ account }, req) {
      const changes = await readBody(req, MAX_CHANGES_BYTES);
      const data = applyChanges(read(account.id, "data.json"), changes);
      write(account.id, "data.json", data);
      return { name: account.name, data };
    },
    async rename({ account }, req) {
      const name = validName((await readBody(req)).name);
      checkFree(name, account.id);
      write(account.id, "account.json", { ...read(account.id, "account.json"), name });
      return { name };
    },
    async pin({ account, device }, req) {
      const body = await readBody(req);
      validPin(body.newPin);
      await checkPin(account, body.pin);
      const pin = await newPin(body.newPin);
      write(account.id, "account.json", { ...read(account.id, "account.json"), pin, devices: [device], links: [] });
      return { ok: true };
    },
    link({ account }) {
      const secret = randomBytes(16).toString("hex");
      const expires = Date.now() + LINK_MS;
      const links = [...openLinks(account), { hash: sha256(secret), expires }].slice(-MAX_LINKS);
      write(account.id, "account.json", { ...account, links });
      return { code: `${account.id}.${secret}`, host: publicHost || null };
    },
    async "sign-out"({ account, device }) {
      const latest = read(account.id, "account.json");
      write(account.id, "account.json", { ...latest, devices: latest.devices.filter((known) => known !== device) });
      return { ok: true };
    },
    async delete({ account }, req) {
      await checkPin(account, (await readBody(req)).pin);
      rmSync(path.join(root, account.id), { recursive: true, force: true });
      return { ok: true };
    },
  };

  // These use a PIN or give others access, so they stay off the public internet.
  const privateActions = new Set(["pin", "delete", "link"]);

  return {
    /** Answers a request under /api/profiles or /api/profile. `isPrivate`: it came to a private address. */
    async handle(req, pathname, isPrivate) {
      const post = req.method === "POST";
      // Another website cannot send JSON here without the browser asking first.
      if (post && !/^application\/json\b/i.test(req.headers["content-type"] ?? "")) {
        throw new HttpError(415, "Send JSON.");
      }
      if (pathname === "/api/profiles" && !post) return { create: isPrivate };
      if (pathname === "/api/profile" && !post) {
        const { account } = signedIn(req);
        return { name: account.name, data: read(account.id, "data.json") };
      }
      if (!post) throw new HttpError(405, "Use POST.");
      if (pathname === "/api/profiles") {
        if (!isPrivate) throw new HttpError(403, "New profiles cannot be made at this address.");
        return create(await readBody(req));
      }
      if (pathname === "/api/profiles/sign-in") {
        if (!isPrivate) throw new HttpError(403, "You cannot sign in at this address. Ask for a link.");
        return signIn(await readBody(req));
      }
      if (pathname === "/api/profiles/join") return join(await readBody(req));
      const action = pathname.replace("/api/profile/", "");
      if (!Object.hasOwn(own, action)) throw new HttpError(404, "Not found.");
      if (privateActions.has(action) && !isPrivate) throw new HttpError(403, "This is not available at this address.");
      return own[action](signedIn(req), req);
    },
    /** For the server's owner: sets a new PIN and signs out every device. */
    async resetPin(name, rawPin) {
      const account = byName(name);
      if (!account) throw new Error(`There is no profile named "${name}".`);
      const pin = await newPin(rawPin);
      write(account.id, "account.json", { ...account, pin, devices: [], links: [] });
    },
  };
}
