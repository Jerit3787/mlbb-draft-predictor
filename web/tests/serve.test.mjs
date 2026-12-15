import test from "node:test";
import assert from "node:assert/strict";
import { startServer } from "../../scripts/serve.mjs";

test("static server serves index and rejects path traversal", async () => {
  const { server, url } = await startServer({ port: 0 });
  try {
    const root = await fetch(`${url}/`);
    assert.equal(root.status, 200);
    assert.match(root.headers.get("content-type") ?? "", /text\/html/);

    const escape = await fetch(`${url}/..%2f..%2fpackage.json`);
    assert.ok([403, 404].includes(escape.status), `unexpected status ${escape.status}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
