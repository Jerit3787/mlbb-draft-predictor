# Run Draft Room on a server

You need a server with Docker and the compose plugin. The image works on Intel/AMD and ARM.

## Set up

1. **Create a GitHub token.** The image is private, so the server needs one. In GitHub, open *Settings → Developer settings → Personal access tokens → Tokens (classic)* and create a token with only `read:packages`. GHCR does not accept fine-grained tokens. When the token expires, updates stop but the app keeps running.
2. **Copy `docker-compose.yml` and `.env.example`** into one folder on the server, and rename `.env.example` to `.env`.
3. **Fill in `.env`:** the token as `GHCR_TOKEN`, and a long password of your own as `UPDATE_PASSWORD`.
4. **Sign in and start.** Use the token as the password:

   ```bash
   docker login ghcr.io -u jerit3787
   ```

   ```bash
   docker compose up -d
   ```

Open `http://<server address>:8080`. Set `DRAFT_ROOM_PORT` in `.env` for another port.

**On the internet:** the draft board has no login, so anyone who can reach the address can use it. Updates need the password, which is only safe to send over HTTPS. Put a reverse proxy with HTTPS in front, or keep the app on your home network or VPN.

## Move your pool and results

They are stored per browser and address, so the server starts empty. In the old app, open **My results → Save backup**. On the server's address, use **My results → Load backup**.

## Updates

Every change to `main` that passes its checks is published within a few minutes, and so is the Monday data refresh. The server looks for a new version every 6 hours (`UPDATE_CHECK_HOURS`). A dot on **Menu** means one is ready: open **Menu**, then **Updates**.

- **Update now** downloads the new version, checks it and switches. If a check fails, nothing changes.
- **Install new versions automatically** does the same on each check.
- **Go back** returns to the previous version. Automatic updates then skip the version you left.
- An open draft is never reloaded without asking.

If a version is so broken that the app does not open, go to `/recover` on the same address.

App updates do not replace the server code, Node or the base system. Every few months, or when the app asks for it, run these in the folder with `docker-compose.yml`:

```bash
docker compose pull
```

```bash
docker compose up -d
```

## Troubleshooting

- **"refused GHCR_TOKEN":** the token has expired or lacks `read:packages`. Put a new one in `.env`, then run `docker compose up -d`.
- **Logs:** `docker compose logs draft-room`
