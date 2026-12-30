# Own domain, and where updates show: design

**Status:** requested on 2026-12-30.

## Intent

Open Draft Room at a public domain through Cloudflare Tunnel, and show the update controls only at chosen addresses, such as the Tailscale one.

## Design

- **Tunnel.** An optional `tunnel` service in `docker-compose.yml`, off until `.env` has `COMPOSE_PROFILES=tunnel`. `scripts/setup_tunnel.sh` logs in with `cloudflared login`, creates or reuses a named tunnel, adds the DNS record, and writes `cloudflared/config.yml` and `credentials.json`. It replaced a first version with a dashboard token, which nobody had used. It opens no port.
- **`UPDATE_HOSTS`.** The names that may show updates, compared exactly with the `Host` header. Tailscale Serve and `cloudflared` both pass that header on unchanged (checked in their source).
- **Enforced by the server.** Elsewhere `/api/update/*` answers 403 and `/recover` 404, before the password is looked at, so strangers cannot guess it or lock the owner out.
- **Safe when forgotten.** With `UPDATE_HOSTS` empty, requests through Cloudflare (`Cf-Ray`) get no controls. A setting without one usable name closes them everywhere.
- **Pages still stay current.** The 403 carries the running commit, so an open public page reloads as before. Older app versions already hide the menu when the status call fails.

## Approaches

1. **Check the address in the server (chosen).** One setting, works with any proxy, and the controls are really closed.
2. **Hide the menu in the page only.** Simpler, but the update calls would stay open to the internet.
3. **Two ports or a Cloudflare rule that blocks `/api/update`.** Also closes them, but the rule lives outside this repository and is easy to forget.

## Limits

The `Host` header can be faked by someone who reaches the port directly. The guide binds the port to `127.0.0.1`, and the password is still needed.
