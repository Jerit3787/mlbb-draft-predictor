# Docker Image and In-App Updates — Design

Status: Approved 2026-12-28 (approach A)

## Why

Run Draft Room on a server and receive improvements from the app itself, without logging in to the server each time.

## Approaches

- **A, the app updates itself (chosen):** the container downloads the newest app files from GHCR and switches to them. It never controls Docker. Changes to the server code, Node or the base system still need `docker compose pull`.
- **B, a helper container replaces the app's container:** updates everything, but needs the Docker socket, which is close to root on the host.
- **Scheduled `docker compose pull` on the host:** simple, but nothing in the app.

## Design

- **Image.** `node:22-alpine`, `server/`, and `web/` as the last layer. No dependencies. Runs as `node`, read-only, with `/data` as the only writable volume. Built for amd64 and arm64.
- **Publishing.** `image.yml` builds and pushes `:latest` and `:<commit>`. It runs after CI passes on `main`, and after the weekly refresh, whose pushes do not start CI.
- **Release info.** `web/version.json` and the image label `draftroom.release` hold the commit, its date, recent commit subjects and the lowest server version that can run it.
- **Update.** Read the `latest` manifest and label; download the last layer; check its SHA-256; unpack it beside the running version; check it is the right commit with a complete app and data; then switch. Any failure before the switch changes nothing.
- **Going back.** The previous version is kept. After going back, automatic updates skip the version that was left. `/recover` does the same from a page that does not depend on the app files.
- **Newer image wins.** After `docker compose pull`, the built-in files are used if they are at least as new as the downloaded ones.
- **Security.** Every change needs `UPDATE_PASSWORD`; without one, the controls are off. Ten wrong passwords in a minute pause the check. The GitHub token needs `read:packages` only and never reaches the browser.
- **In the app.** An Updates button appears only when the server offers updates. The page reloads by itself only when the board is empty and no dialog is open; otherwise it offers a Reload button.
- **Moving saved data.** Pool and results are kept per browser and address, so My results gets Save backup and Load backup. Loading merges; it never deletes games.

## Out of scope

Logins for the draft board, HTTPS (use a reverse proxy) and storing drafts on the server.
