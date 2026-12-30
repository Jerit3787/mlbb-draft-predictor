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

**On the internet:** the draft board has no login, so anyone who can reach the address can use it. Updates need the password, which is only safe to send over HTTPS. Put it on your own domain as below, or keep the app on your home network or VPN.

## Choose where updates show

Set `UPDATE_HOSTS` in `.env` to the addresses where you want **Menu → Updates**, separated by commas:

```
UPDATE_HOSTS=myserver.my-tailnet.ts.net
```

Every other address gets the app without the update controls. The server refuses them there too, along with `/recover`, even with the right password. Open pages still reload when a new version is installed.

- Use only the name, as in the address bar. A port or `https://` is ignored. `*` does not work.
- A short name such as `myserver`, or an IP address, counts as another address. List each one you use.
- Left empty, updates show everywhere except through Cloudflare.

This goes by the address the visitor asked for, so it is a second lock beside the password. Someone who can reach the port directly can pretend to use another address. With Tailscale Serve and the tunnel, set `DRAFT_ROOM_PORT=127.0.0.1:8080` to close the port to everyone else.

## Put it on your own domain

[Cloudflare Tunnel](https://developers.cloudflare.com/tunnel/) gives the app a public HTTPS address without opening a port on your router. Your domain must already be on Cloudflare. Tailscale keeps working beside it.

This uses a named tunnel made with `cloudflared login`. The script uses `cloudflared` if it is installed, or its Docker image if not.

1. **Set `UPDATE_HOSTS`** as above, to your Tailscale address and not your public domain.
2. **Download the script** into the folder with `docker-compose.yml`:

   ```bash
   curl -fsSLO https://raw.githubusercontent.com/Jerit3787/mlbb-draft-predictor/main/scripts/setup_tunnel.sh
   ```

3. **Run it with your domain,** without `sudo`:

   ```bash
   bash setup_tunnel.sh draft.example.com
   ```

   The first time, it prints a link: open it, sign in and choose the domain. It then creates a tunnel named `draft-room`, adds the DNS record, writes `cloudflared/config.yml` and `cloudflared/credentials.json`, and turns the tunnel on in `.env`. It never replaces a DNS record that points elsewhere. Anyone with `credentials.json` can run your tunnel, so keep it secret.
4. **Start it:**

   ```bash
   docker compose up -d
   ```

5. **Turn off browser caching.** Cloudflare may tell browsers to keep files for 4 hours, so visitors can get a mix of old and new files after an update. Under the domain's *Caching → Configuration*, set *Browser Cache TTL* to *Respect Existing Headers*. This applies to the whole domain. For this app only, use a Cache Rule for its hostname with *Browser TTL* set to *Respect origin*.

Check it: the public address must open the app without **Menu → Updates**, and your Tailscale address must still show it.

**Who can open it:** anyone with the address. To allow only certain people, add a [Cloudflare Access application](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/) for the hostname.

## Profiles

Each person can have a profile with their own games, hero pool, lane focus and rank tier. It is stored on the server, so it is the same on all their devices. Without one, games stay in the browser.

Profiles are made, opened with a PIN and shared only at the addresses in `UPDATE_HOSTS`, such as your Tailscale one. Your public domain has no sign-in: a browser there needs a link from you.

- **Make one:** at your private address, open **Menu → My results → New profile**.
- **Give someone access:** open their profile there, press **Share link**, then **Make link**, and send it to them. The link connects one browser, once, within 7 days. It opens your `PUBLIC_ADDRESS`, or the address you are on if that is empty. Until it is used, anyone with the link can use it.
- **Another browser or phone:** make another link, or sign in with the PIN at the private address.
- **Remove access:** **Manage → Change PIN** at the private address signs out every other browser and cancels unused links.
- **Shared devices:** anyone using a device can open the profiles connected to it. Use **Manage → Sign out on this device** when you are done.
- **Forgotten PIN:** run this on the server. It prints a new PIN and signs out every browser.

  ```bash
  docker compose exec draft-room node server/resetPin.mjs "Name"
  ```

The server holds up to 50 profiles. PINs are stored scrambled, but whoever runs the server can read the games.

Profiles are in the `draft-room-data` volume, which updates keep. `docker compose down -v` deletes it. To copy them to a folder first:

```bash
docker compose cp draft-room:/data/profiles ./profiles-backup
```

## Move your pool and results

Without a profile they are stored per browser and address, so the server starts empty. In the old app, open **My results → Save backup**. On the server's address, use **My results → Load backup**.

## Updates

Every change to `main` that passes its checks is published within a few minutes, and so is the daily data refresh. The server looks for a new version every 6 hours (`UPDATE_CHECK_HOURS`). A dot on **Menu** means one is ready: open **Menu**, then **Updates**.

- **Update now** downloads the new version, checks it and switches. If a check fails, nothing changes.
- **Install new versions automatically** does the same on each check.
- **Go back** returns to the previous version. Automatic updates then skip the version you left.
- An open draft is never reloaded without asking.

If a version is so broken that the app does not open, go to `/recover` on an address that shows updates.

App updates do not replace the server code, Node or the base system. Every few months, or when the app asks for it, run these in the folder with `docker-compose.yml`:

```bash
docker compose pull
```

```bash
docker compose up -d
```

## Troubleshooting

- **No Updates in the menu:** the name in the address bar is not in `UPDATE_HOSTS`. Change `.env`, then run `docker compose up -d`.
- **The domain does not open:** look at `docker compose logs tunnel`. *Permission denied* or *no such file* means `cloudflared/` belongs to another user or is missing: run `setup_tunnel.sh` again. Error 502 means the app is not running.
- **To stop using the domain:** remove `tunnel` from `COMPOSE_PROFILES` in `.env`, run `docker compose up -d --remove-orphans`, then delete the DNS record in Cloudflare.
- **"refused GHCR_TOKEN":** the token has expired or lacks `read:packages`. Put a new one in `.env`, then run `docker compose up -d`.
- **Logs:** `docker compose logs draft-room`
