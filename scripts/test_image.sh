#!/usr/bin/env bash
# Builds two versions, runs the first as docker-compose.yml does, and updates it to the second.
set -euo pipefail
cd "$(dirname "$0")/.."

NAME=draft-room-test
REGISTRY=localhost:5055
IMAGE=$REGISTRY/owner/app:latest
URL=http://localhost:8099
A=$(printf 'a%.0s' {1..40})
FOLDER=$(mktemp -d)
B=$(printf 'b%.0s' {1..40})

cleanup() {
  docker rm -f "$NAME" "$NAME-registry" "$NAME-tunnel" >/dev/null 2>&1 || true
  docker volume rm "$NAME" >/dev/null 2>&1 || true
  docker network rm "${NAME}_default" >/dev/null 2>&1 || true
  rm -rf web/version.json "$FOLDER"
}
trap cleanup EXIT
cleanup
mkdir -p "$FOLDER"

build() {
  local info="{\"commit\":\"$1\",\"committedAt\":\"$2\",\"server\":1,\"changes\":[]}"
  echo "$info" > web/version.json
  docker build -q --label "draftroom.release=$info" -t "$IMAGE" . >/dev/null
}
start() {
  docker run -d --name "$NAME" --network host --init --read-only --cap-drop ALL \
    --security-opt no-new-privileges:true -v "$NAME:/data" \
    -e PORT=8099 -e UPDATE_IMAGE="$IMAGE" -e GHCR_TOKEN=x -e UPDATE_PASSWORD=pw -e UPDATE_HOSTS=localhost "$IMAGE" >/dev/null
  for _ in $(seq 1 50); do curl -fs "$URL/api/health" >/dev/null && return; sleep 0.2; done
  docker logs "$NAME"; exit 1
}
expect() {
  local actual
  actual=$(curl -fs "$URL/version.json" | cut -c12-51)
  [ "$actual" = "$2" ] || { echo "FAILED: $1 (running $actual)"; docker logs "$NAME"; exit 1; }
  echo "ok: $1"
}
post() { curl -fsS -X POST -H "X-Update-Password: pw" "$URL/api/update/$1" >/dev/null; }

docker compose config --quiet
[ "$(docker compose config --services)" = draft-room ]
[ "$(docker compose --profile tunnel config --services | sort | xargs)" = "draft-room tunnel" ]
echo "ok: the tunnel starts only when asked for"

# The files setup_tunnel.sh writes, with made-up credentials: the container must be able to read them.
id=00000000-0000-0000-0000-000000000001
secret=$(head -c 32 /dev/zero | base64)
mkdir -m 700 "$FOLDER/cloudflared"
printf 'tunnel: %s\ncredentials-file: /etc/cloudflared/credentials.json\ningress:\n  - service: http://draft-room:8080\n' \
  "$id" > "$FOLDER/cloudflared/config.yml"
printf '{"AccountTag":"%032d","TunnelSecret":"%s","TunnelID":"%s"}' 0 "$secret" "$id" > "$FOLDER/cloudflared/credentials.json"
chmod 600 "$FOLDER"/cloudflared/*
TUNNEL_UID=$(id -u) TUNNEL_GID=$(id -g) docker compose -f docker-compose.yml --project-directory "$FOLDER" \
  -p "$NAME" --profile tunnel run -d --no-deps --name "$NAME-tunnel" tunnel >/dev/null
# Not `docker logs | grep -q`: grep stops at the first match, and pipefail then reports the cut-off log as a failure.
for _ in $(seq 1 25); do
  logs=$(docker logs "$NAME-tunnel" 2>&1)
  [[ $logs == *"Starting tunnel"* ]] && break
  sleep 0.2
done
[[ $logs == *"Starting tunnel"* ]] || { echo "FAILED: tunnel"; echo "$logs"; exit 1; }
docker rm -f "$NAME-tunnel" >/dev/null
echo "ok: the tunnel reads its files"

docker run -d --name "$NAME-registry" -p 5055:5000 registry:2 >/dev/null
build "$A" 2026-01-01T00:00:00Z
start
expect "starts with the built-in version" "$A"
curl -fs "$URL/js/app.js" >/dev/null && echo "ok: serves the app"
code=$(curl -s -o /dev/null -w '%{http_code}' -H "Host: draft.example.com" "$URL/api/update/status")
[ "$code" = 403 ] || { echo "FAILED: update controls on another address ($code)"; exit 1; }
echo "ok: other addresses get no update controls"
curl -fsS -H "Content-Type: application/json" -d '{"name":"Test","pin":"123456"}' "$URL/api/profiles" >/dev/null
code=$(curl -s -o /dev/null -w '%{http_code}' -H "Host: draft.example.com" -H "Content-Type: application/json" \
  -d '{"name":"Test","pin":"123456"}' "$URL/api/profiles/sign-in")
[ "$code" = 403 ] || { echo "FAILED: PIN sign-in on another address ($code)"; exit 1; }
echo "ok: other addresses take no PIN"

build "$B" 2026-01-08T00:00:00Z
docker push -q "$IMAGE" >/dev/null
post install
expect "updates itself from the registry" "$B"
docker restart "$NAME" >/dev/null
for _ in $(seq 1 50); do curl -fs "$URL/api/health" >/dev/null && break; sleep 0.2; done
expect "keeps the update after a restart" "$B"
post rollback
expect "goes back to the previous version" "$A"
docker rm -f "$NAME" >/dev/null
start
expect "a newer pulled image wins over an older download" "$B"

# The profile made at the start is still there, and its PIN can be reset in the running container.
pin=$(docker exec "$NAME" node server/resetPin.mjs test | sed -n 's/^New PIN.*: //p')
curl -fsS -H "Content-Type: application/json" -d "{\"name\":\"Test\",\"pin\":\"$pin\"}" "$URL/api/profiles/sign-in" >/dev/null
echo "ok: profiles survive updates and a new container"
