#!/usr/bin/env bash
# Puts Draft Room on your own domain through a named Cloudflare Tunnel, set up with `cloudflared login`.
# Run it in the folder with docker-compose.yml and .env:
#
#   bash setup_tunnel.sh draft.example.com [tunnel name]
#
# It writes cloudflared/config.yml and cloudflared/credentials.json, and turns the tunnel on in .env.
# Running it again is safe, for example to change the domain.
set -euo pipefail

HOST=${1:-}
NAME=${2:-draft-room}
DIR=cloudflared
HOME_DIR=$HOME/.cloudflared
UUID='[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}'

fail() { echo "ERROR: $*" >&2; exit 1; }

[[ $HOST =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$ ]] || fail "Give the domain in small letters, for example: bash $0 draft.example.com"
[[ $NAME =~ ^[A-Za-z0-9_-]+$ ]] || fail "'$NAME' is not a tunnel name. Use letters, digits, - and _."
[ -z "${SUDO_USER:-}" ] || fail "Run this without sudo, so it finds your Cloudflare login."
[ -f .env ] || fail "There is no .env here. Run this in the folder with docker-compose.yml."
grep -q "/etc/cloudflared" docker-compose.yml 2>/dev/null || fail "docker-compose.yml has no tunnel in it. Download the newest one first."

# Uses the installed program, or the same one from its Docker image.
cloudflare() {
  if command -v cloudflared >/dev/null; then
    cloudflared "$@"
  else
    docker run --rm -i --user "$(id -u):$(id -g)" -e HOME="$HOME" -v "$HOME_DIR:$HOME_DIR" \
      cloudflare/cloudflared:latest "$@"
  fi
}

tunnel_id() { cloudflare tunnel list --name "$NAME" --output json | grep -oE "$UUID" | head -n 1 || true; }

set_env() {
  local rest
  rest=$(grep -v "^$1=" .env || true)
  printf '%s\n%s=%s\n' "$rest" "$1" "$2" > .env.new
  # Keeps the owner and permissions of .env.
  cat .env.new > .env
  rm -f .env.new
}

umask 077
mkdir -p "$HOME_DIR" "$DIR"
if [ ! -f "$HOME_DIR/cert.pem" ]; then
  echo "Open the link below in a browser, sign in to Cloudflare and choose the domain."
  cloudflare tunnel login
  [ -f "$HOME_DIR/cert.pem" ] || fail "The Cloudflare login did not finish."
fi

ID=$(tunnel_id)
if [ -z "$ID" ]; then
  cloudflare tunnel create "$NAME"
  ID=$(tunnel_id)
  [ -n "$ID" ] || fail "Cloudflare did not create the tunnel '$NAME'."
fi
if [ -f "$HOME_DIR/$ID.json" ]; then
  cp -f "$HOME_DIR/$ID.json" "$DIR/credentials.json"
  chmod 600 "$DIR/credentials.json"
elif ! grep -qs "$ID" "$DIR/credentials.json"; then
  fail "The tunnel '$NAME' exists, but its credentials are not on this server. Choose another name: bash $0 $HOST $NAME-2"
fi

# Without --overwrite-dns, so a record you already use is never replaced.
if ! ANSWER=$(cloudflare tunnel route dns "$NAME" "$HOST" 2>&1); then
  echo "$ANSWER" >&2
  fail "Could not point $HOST at the tunnel. If it already has a DNS record, delete that record in Cloudflare or use another name."
fi
case "$ANSWER " in
  *"CNAME $HOST "* | *" $HOST is already"* | "$HOST is already"*) ;;
  *)
    echo "$ANSWER" >&2
    fail "Cloudflare used another name, because your login is for a different domain. Delete that DNS record, move $HOME_DIR/cert.pem away and run this again."
    ;;
esac

cat > "$DIR/config.yml" <<EOF
tunnel: $ID
credentials-file: /etc/cloudflared/credentials.json

ingress:
  - hostname: $HOST
    service: http://draft-room:8080
  - service: http_status:404
EOF

PROFILES=$(sed -n 's/^COMPOSE_PROFILES=//p' .env | tail -n 1)
case ",$PROFILES," in
  *,tunnel,*) ;;
  *) set_env COMPOSE_PROFILES "${PROFILES:+$PROFILES,}tunnel" ;;
esac
set_env PUBLIC_ADDRESS "$HOST"
set_env TUNNEL_UID "$(id -u)"
set_env TUNNEL_GID "$(id -g)"

echo
echo "Done. $HOST now points at the tunnel '$NAME'. Start it with: docker compose up -d"
if ! grep -qE '^UPDATE_HOSTS=.+' .env; then
  echo "Set UPDATE_HOSTS in .env to your Tailscale address to choose where the Updates menu shows."
fi
