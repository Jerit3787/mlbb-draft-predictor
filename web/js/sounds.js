/**
 * Original synthesized Web Audio cues for draft actions.
 * No external audio assets; every call is safe to make in Node or when audio is blocked.
 */

export const SOUND_NAMES = ["pick", "enemyPick", "ban", "duplicateBan", "undo", "reset"];
export const SOUND_GAIN = 0.12;

// Notes: [frequencyHz, startOffsetSeconds, durationSeconds, oscillatorType, peakGain]
const SOUND_CUES = {
  pick: [
    [660, 0.0, 0.12, "sine", 0.09],
    [990, 0.08, 0.18, "sine", SOUND_GAIN],
  ],
  enemyPick: [
    [220, 0.0, 0.16, "triangle", 0.09],
    [165, 0.09, 0.18, "sine", 0.07],
  ],
  ban: [
    [110, 0.0, 0.16, "triangle", 0.1],
    [320, 0.02, 0.05, "square", 0.05],
  ],
  duplicateBan: [
    [520, 0.0, 0.1, "square", 0.07],
    [390, 0.14, 0.12, "square", 0.07],
  ],
  undo: [
    [520, 0.0, 0.07, "triangle", 0.08],
    [380, 0.07, 0.09, "triangle", 0.07],
  ],
  reset: [
    [220, 0.0, 0.2, "sawtooth", 0.07],
    [110, 0.05, 0.3, "sine", 0.09],
  ],
};

function boardHasData(state) {
  if (!state || typeof state !== "object") return false;
  const picks = [state.ourPicks, state.enemyPicks];
  for (const map of picks) {
    if (!map || typeof map !== "object") continue;
    for (const value of Object.values(map)) {
      if (value !== null && value !== undefined) return true;
    }
  }
  return Boolean(
    (state.ourBans ?? []).length > 0 ||
      (state.enemyBans ?? []).length > 0 ||
      (state.enemyFlex ?? []).length > 0
  );
}

export function soundForAction(beforeState, action, payload = {}) {
  if (action === "addPick") {
    if (payload.side === "our") return "pick";
    if (payload.side === "enemy") return "enemyPick";
    return null;
  }
  if (action === "addEnemyFlex") return "enemyPick";
  if (action === "addBan") {
    const side = payload?.side;
    const heroId = Number(payload?.heroId);
    if ((side === "our" || side === "enemy") && Number.isFinite(heroId)) {
      const opposite = side === "our" ? beforeState?.enemyBans : beforeState?.ourBans;
      if ((opposite ?? []).map(Number).includes(heroId)) return "duplicateBan";
    }
    return "ban";
  }
  if (action === "undo") return "undo";
  if (action === "reset") return boardHasData(beforeState) ? "reset" : null;
  return null;
}

export function createSoundPlayer({
  enabled = true,
  AudioContextCtor = globalThis.AudioContext || globalThis.webkitAudioContext,
} = {}) {
  let isEnabled = Boolean(enabled);
  let context = null;

  function ensureContext() {
    if (context) return context;
    if (typeof AudioContextCtor !== "function") return null;
    try {
      const created = new AudioContextCtor();
      if (!created || typeof created !== "object") return null;
      context = created;
      return context;
    } catch {
      return null;
    }
  }

  function resumeIfNeeded(ctx) {
    if (ctx.state !== "suspended" || typeof ctx.resume !== "function") return;
    try {
      const result = ctx.resume();
      if (result && typeof result.catch === "function") result.catch(() => {});
    } catch {
      // Audio resume failures are non-fatal.
    }
  }

  function play(name) {
    if (!isEnabled) return;
    const notes = SOUND_CUES[name];
    if (!Array.isArray(notes)) return;
    const ctx = ensureContext();
    if (!ctx) return;
    try {
      resumeIfNeeded(ctx);
      const now = Number.isFinite(Number(ctx.currentTime)) ? Number(ctx.currentTime) : 0;
      for (const [frequency, startOffset, duration, type, peak] of notes) {
        const startAt = now + startOffset;
        const stopAt = startAt + duration;
        const oscillator = ctx.createOscillator();
        const gain = ctx.createGain();
        oscillator.type = type;
        oscillator.frequency.value = frequency;
        oscillator.frequency.setValueAtTime(frequency, startAt);
        gain.gain.value = 0;
        gain.gain.setValueAtTime(0.0001, startAt);
        gain.gain.linearRampToValueAtTime(Math.min(peak, SOUND_GAIN), startAt + Math.min(0.01, duration / 2));
        gain.gain.exponentialRampToValueAtTime(0.0001, stopAt);
        oscillator.connect(gain);
        gain.connect(ctx.destination);
        oscillator.start(startAt);
        oscillator.stop(stopAt);
      }
    } catch {
      // Missing/blocked audio must never interrupt drafting.
    }
  }

  return {
    play,
    setEnabled(value) {
      isEnabled = Boolean(value);
    },
    isEnabled() {
      return isEnabled;
    },
  };
}
