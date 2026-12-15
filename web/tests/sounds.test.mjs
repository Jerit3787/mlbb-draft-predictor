import test from "node:test";
import assert from "node:assert/strict";
import {
  SOUND_NAMES,
  SOUND_GAIN,
  soundForAction,
  createSoundPlayer,
} from "../js/sounds.js";

class FakeParam {
  constructor() {
    this.value = 0;
    this.events = [];
  }
  setValueAtTime(value, time) {
    this.events.push(["set", value, time]);
  }
  linearRampToValueAtTime(value, time) {
    this.events.push(["lin", value, time]);
  }
  exponentialRampToValueAtTime(value, time) {
    this.events.push(["exp", value, time]);
  }
}

class FakeNode {
  constructor(kind) {
    this.kind = kind;
    this.gain = kind === "gain" ? new FakeParam() : null;
    this.frequency = kind === "osc" ? new FakeParam() : null;
    this.type = null;
    this.connected = [];
    this.started = null;
    this.stopped = null;
  }
  connect(destination) {
    this.connected.push(destination);
    return destination;
  }
  start(time) {
    this.started = time;
  }
  stop(time) {
    this.stopped = time;
  }
}

class FakeContext {
  constructor() {
    FakeContext.instances.push(this);
    this.currentTime = 1;
    this.destination = { name: "destination" };
    this.state = "running";
    this.oscillators = [];
    this.gains = [];
    this.resumeCalls = 0;
  }
  createOscillator() {
    const node = new FakeNode("osc");
    this.oscillators.push(node);
    return node;
  }
  createGain() {
    const node = new FakeNode("gain");
    this.gains.push(node);
    return node;
  }
  resume() {
    this.resumeCalls += 1;
    return Promise.resolve();
  }
}
FakeContext.instances = [];

test("soundForAction maps draft actions to cues", () => {
  const empty = { ourPicks: {}, enemyPicks: {}, ourBans: [], enemyBans: [] };
  assert.equal(soundForAction(empty, "addPick", { side: "our", heroId: 1 }), "pick");
  assert.equal(soundForAction(empty, "addPick", { side: "enemy", heroId: 1 }), "enemyPick");
  assert.equal(soundForAction(empty, "addEnemyFlex", { heroId: 1 }), "enemyPick");
  assert.equal(soundForAction(empty, "addPick", { side: "other" }), null);

  assert.equal(soundForAction(empty, "addBan", { side: "our", heroId: 5 }), "ban");
  assert.equal(
    soundForAction({ ...empty, enemyBans: [5] }, "addBan", { side: "our", heroId: 5 }),
    "duplicateBan"
  );
  assert.equal(
    soundForAction({ ...empty, ourBans: [5] }, "addBan", { side: "enemy", heroId: 5 }),
    "duplicateBan"
  );
  assert.equal(
    soundForAction({ ...empty, ourBans: [5], enemyBans: [] }, "addBan", { side: "our", heroId: 5 }),
    "ban"
  );

  assert.equal(soundForAction(empty, "undo", {}), "undo");
  assert.equal(soundForAction(empty, "reset", {}), null);
  assert.equal(
    soundForAction({ ...empty, ourPicks: { roam: 1 } }, "reset", {}),
    "reset"
  );
  assert.equal(
    soundForAction({ ...empty, enemyPicks: { gold: 2 } }, "reset", {}),
    "reset"
  );
  assert.equal(soundForAction({ ...empty, ourBans: [3] }, "reset", {}), "reset");
  assert.equal(soundForAction({ ...empty, enemyBans: [4] }, "reset", {}), "reset");
  assert.equal(soundForAction({ ...empty, enemyFlex: [5] }, "reset", {}), "reset");
  assert.equal(soundForAction(null, "reset", {}), null);

  assert.equal(soundForAction(empty, "setTab", { tab: "pick" }), null);
  assert.equal(soundForAction(empty, "removeBan", { side: "our", heroId: 5 }), null);
  assert.equal(soundForAction(empty, "addPick"), null);
});

test("sound player is disabled-safe and lazily creates one context", () => {
  FakeContext.instances = [];
  const player = createSoundPlayer({ enabled: false, AudioContextCtor: FakeContext });
  assert.equal(player.isEnabled(), false);
  player.play("pick");
  assert.equal(FakeContext.instances.length, 0);
  assert.equal(player.setEnabled(true), undefined);
  assert.equal(player.isEnabled(), true);
  player.play("pick");
  assert.equal(FakeContext.instances.length, 1);
  const ctx = FakeContext.instances[0];
  assert.ok(ctx.oscillators.length >= 1);
  const oscillatorCount = ctx.oscillators.length;
  player.play("ban");
  assert.equal(FakeContext.instances.length, 1, "context reused");
  assert.ok(ctx.oscillators.length > oscillatorCount);
  player.setEnabled(false);
  assert.equal(player.isEnabled(), false);
  const afterDisable = ctx.oscillators.length;
  player.play("undo");
  assert.equal(ctx.oscillators.length, afterDisable, "disabled play is a no-op");
});

test("every sound cue schedules finite bounded nodes", () => {
  for (const name of SOUND_NAMES) {
    FakeContext.instances = [];
    const player = createSoundPlayer({ enabled: true, AudioContextCtor: FakeContext });
    player.play(name);
    assert.equal(FakeContext.instances.length, 1, name);
    const ctx = FakeContext.instances[0];
    assert.ok(ctx.oscillators.length >= 1, `${name} should schedule at least one oscillator`);
    for (const osc of ctx.oscillators) {
      assert.ok(Number.isFinite(osc.frequency.value), `${name} frequency finite`);
      assert.ok(Number.isFinite(osc.started), `${name} start finite`);
      assert.ok(Number.isFinite(osc.stopped), `${name} stop finite`);
      assert.ok(osc.stopped > osc.started, `${name} stop after start`);
      assert.ok(osc.stopped - osc.started < 0.6, `${name} cue shorter than 0.6s`);
      assert.equal(osc.connected.length, 1);
      const gain = osc.connected[0];
      assert.equal(gain.kind, "gain");
      assert.equal(gain.connected.length, 1);
      assert.equal(gain.connected[0], ctx.destination);
      assert.ok(gain.gain.events.length >= 2);
      const peak = Math.max(...gain.gain.events.map((event) => Number(event[1])));
      assert.ok(peak > 0 && peak <= SOUND_GAIN + 1e-12, `${name} peak ${peak}`);
      assert.ok(Number.isFinite(peak));
    }
  }
});

test("sound player tolerates missing, throwing and suspended audio contexts", async () => {
  const missing = createSoundPlayer({ enabled: true, AudioContextCtor: null });
  assert.doesNotThrow(() => missing.play("pick"));
  assert.doesNotThrow(() => missing.play("unknown"));

  class ThrowingContext {
    constructor() {
      throw new Error("audio blocked");
    }
  }
  const throwing = createSoundPlayer({ enabled: true, AudioContextCtor: ThrowingContext });
  assert.doesNotThrow(() => throwing.play("ban"));
  assert.doesNotThrow(() => throwing.play("ban"));

  FakeContext.instances = [];
  const suspended = new (class extends FakeContext {
    constructor() {
      super();
      this.state = "suspended";
    }
  })();
  class SuspendedCtor {
    constructor() {
      return suspended;
    }
  }
  const player = createSoundPlayer({ enabled: true, AudioContextCtor: SuspendedCtor });
  assert.doesNotThrow(() => player.play("enemyPick"));
  assert.ok(suspended.resumeCalls >= 1);
  assert.ok(suspended.oscillators.length >= 1);

  // Suspended context whose resume rejects must be swallowed.
  const rejecting = {
    currentTime: 0,
    destination: {},
    state: "suspended",
    resume() {
      return Promise.reject(new Error("not allowed"));
    },
    createOscillator() {
      return new FakeNode("osc");
    },
    createGain() {
      return new FakeNode("gain");
    },
  };
  const rejectingPlayer = createSoundPlayer({
    enabled: true,
    AudioContextCtor: class {
      constructor() {
        return rejecting;
      }
    },
  });
  assert.doesNotThrow(() => rejectingPlayer.play("pick"));
  await new Promise((resolve) => setTimeout(resolve, 0));
});

test("unknown sound names and failed node creation are no-ops", () => {
  FakeContext.instances = [];
  const player = createSoundPlayer({ enabled: true, AudioContextCtor: FakeContext });
  player.play("nope");
  assert.equal(FakeContext.instances.length, 0);

  class BrokenNodeContext {
    constructor() {
      this.currentTime = 0;
      this.destination = {};
      this.state = "running";
    }
    createOscillator() {
      throw new Error("node failure");
    }
    createGain() {
      return new FakeNode("gain");
    }
  }
  const broken = createSoundPlayer({ enabled: true, AudioContextCtor: BrokenNodeContext });
  assert.doesNotThrow(() => broken.play("pick"));
  assert.doesNotThrow(() => broken.play("reset"));
});
