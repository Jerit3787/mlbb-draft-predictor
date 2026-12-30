import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../../scripts/setup_tunnel.sh", import.meta.url));
const COMPOSE = fileURLToPath(new URL("../../docker-compose.yml", import.meta.url));
const ID = "11111111-2222-3333-4444-555555555555";
const HOST = "draft.example.com";

/** Stands in for cloudflared: keeps its state in $HOME and logs each call. */
const FAKE = `#!/usr/bin/env bash
echo "$*" >> "$HOME/calls"
case "$*" in
  "tunnel login") touch "$HOME/.cloudflared/cert.pem" ;;
  "tunnel list"*) if [ -f "$HOME/made" ]; then echo '[{"id":"${ID}","name":"x"}]'; else echo null; fi ;;
  "tunnel create"*) touch "$HOME/made"; echo '{"TunnelID":"${ID}"}' > "$HOME/.cloudflared/${ID}.json" ;;
  "tunnel route dns"*) cat "$HOME/dns" >&2; [ ! -f "$HOME/dns-fails" ] ;;
esac
`;

function setup(t, env = "GHCR_TOKEN=x\n# a comment\nUPDATE_PASSWORD='a b'\n") {
  const dir = mkdtempSync(path.join(os.tmpdir(), "tunnel-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const at = (...parts) => path.join(dir, ...parts);
  for (const name of ["bin", "home", "app"]) mkdirSync(at(name));
  writeFileSync(at("bin/cloudflared"), FAKE);
  chmodSync(at("bin/cloudflared"), 0o755);
  writeFileSync(at("app/docker-compose.yml"), readFileSync(COMPOSE));
  writeFileSync(at("app/.env"), env);
  writeFileSync(at("home/dns"), `INF Added CNAME ${HOST} which will route to this tunnel tunnelID=${ID}\n`);
  const run = (...args) => {
    const { SUDO_USER, ...clean } = process.env;
    const result = spawnSync("bash", [SCRIPT, ...args], {
      cwd: at("app"),
      env: { ...clean, HOME: at("home"), PATH: `${at("bin")}:${process.env.PATH}` },
      encoding: "utf8",
    });
    return { code: result.status, text: result.stdout + result.stderr };
  };
  const read = (name) => readFileSync(at(name), "utf8");
  return { at, run, read };
}

test("the first run logs in, creates the tunnel and turns it on", (t) => {
  const { at, run, read } = setup(t);
  const { code, text } = run(HOST);
  assert.equal(code, 0, text);
  assert.match(read("home/calls"), /tunnel login[^]*tunnel create draft-room[^]*tunnel route dns draft-room draft\.example\.com/);
  assert.equal(
    read("app/cloudflared/config.yml"),
    `tunnel: ${ID}\ncredentials-file: /etc/cloudflared/credentials.json\n\ningress:\n` +
      `  - hostname: ${HOST}\n    service: http://draft-room:8080\n  - service: http_status:404\n`
  );
  assert.equal(statSync(at("app/cloudflared/credentials.json")).mode & 0o777, 0o600);
  const { uid, gid } = os.userInfo();
  assert.equal(
    read("app/.env"),
    `GHCR_TOKEN=x\n# a comment\nUPDATE_PASSWORD='a b'\nCOMPOSE_PROFILES=tunnel\nPUBLIC_ADDRESS=${HOST}\nTUNNEL_UID=${uid}\nTUNNEL_GID=${gid}\n`
  );
  assert.match(text, /Set UPDATE_HOSTS/);
});

test("a second run changes the domain without a new login or tunnel", (t) => {
  const { run, read, at } = setup(t, "UPDATE_HOSTS=a.ts.net\nCOMPOSE_PROFILES=other\n");
  assert.equal(run(HOST).code, 0);
  const env = read("app/.env");
  assert.match(env, /^COMPOSE_PROFILES=other,tunnel$/m);
  writeFileSync(at("home/dns"), `INF new.example.com is already configured to route to your tunnel tunnelID=${ID}\n`);
  const { code, text } = run("new.example.com");
  assert.equal(code, 0, text);
  assert.doesNotMatch(text, /Set UPDATE_HOSTS/);
  const now = env.replace(HOST, "new.example.com");
  assert.equal(read("app/.env").split("\n").sort().join(), now.split("\n").sort().join());
  assert.match(read("app/cloudflared/config.yml"), /hostname: new\.example\.com/);
  assert.equal(read("home/calls").match(/tunnel (login|create)/g).length, 2);
});

test("a tunnel made in the dashboard is not taken over", (t) => {
  const { at, run } = setup(t);
  writeFileSync(at("home/made"), "");
  const { code, text } = run(HOST);
  assert.equal(code, 1);
  assert.match(text, /Choose another name: .* draft-room-2/);
});

test("DNS problems stop before the tunnel is turned on", (t) => {
  const { at, run, read } = setup(t);
  writeFileSync(at("home/dns"), `INF Added CNAME ${HOST}.other.org which will route to this tunnel\n`);
  assert.match(run(HOST).text, /login is for a different domain/);
  writeFileSync(at("home/dns"), "An A, AAAA, or CNAME record with that host already exists.\n");
  writeFileSync(at("home/dns-fails"), "");
  const { code, text } = run(HOST);
  assert.equal(code, 1);
  assert.match(text, /already exists[^]*delete that record/);
  assert.doesNotMatch(read("app/.env"), /tunnel/);
  assert.ok(!existsSync(at("app/cloudflared/config.yml")));
});

test("wrong input is refused before anything happens", (t) => {
  const { at, run } = setup(t);
  for (const args of [[], ["https://draft.example.com"], ["localhost"], ["-f"], [HOST, "two words"]]) {
    assert.equal(run(...args).code, 1, args.join(" "));
  }
  writeFileSync(at("app/docker-compose.yml"), "services: {}\n");
  assert.match(run(HOST).text, /no tunnel in it/);
  assert.ok(!existsSync(at("home/calls")));
});
