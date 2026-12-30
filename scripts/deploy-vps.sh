#!/usr/bin/env bash
# Parameterized one-click deployment script for x-bookmark-viewer to a remote VPS.
#
# Never hardcode private IPs, domains, usernames, or API keys in this file.
# Configure target via environment variables:
#   VPS_HOST    SSH alias or user@host (default: vps)
#   VPS_APP_DIR Remote app directory    (default: /home/ubuntu/x-bookmark-viewer)
#   VPS_SERVICE Remote systemd service  (default: x-bookmark-viewer.service)
#   VPS_PORT    Remote local HTTP port  (default: 8744)
#
# Example:
#   VPS_HOST=vps npm run deploy:vps
#   VPS_HOST=ubuntu@your-server VPS_APP_DIR=/opt/x-bookmark-viewer bash scripts/deploy-vps.sh

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

VPS_HOST="${VPS_HOST:-vps}"
VPS_APP_DIR="${VPS_APP_DIR:-/home/ubuntu/x-bookmark-viewer}"
VPS_SERVICE="${VPS_SERVICE:-x-bookmark-viewer.service}"
VPS_PORT="${VPS_PORT:-8744}"

DRY_RUN=0
SKIP_INSTALL=0
SKIP_RESTART=0

usage() {
  cat <<'EOF'
Usage: VPS_HOST=<ssh-alias> bash scripts/deploy-vps.sh [options]

Options:
  --dry-run        Preview rsync file list without modifying remote server
  --skip-install   Skip remote `npm ci` (only run `npm run build` + restart)
  --skip-restart   Sync and build without restarting systemd service
  -h, --help       Show this help

Environment variables:
  VPS_HOST         SSH target alias or user@host (default: vps)
  VPS_APP_DIR      Remote repository path (default: /home/ubuntu/x-bookmark-viewer)
  VPS_SERVICE      Systemd unit name (default: x-bookmark-viewer.service)
  VPS_PORT         Local healthcheck port on VPS (default: 8744)
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run) DRY_RUN=1; shift ;;
    --skip-install) SKIP_INSTALL=1; shift ;;
    --skip-restart) SKIP_RESTART=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage; exit 2 ;;
  esac
done

echo "[deploy:vps] Target: ${VPS_HOST}:${VPS_APP_DIR} (service=${VPS_SERVICE}, port=${VPS_PORT})"

RSYNC_ARGS=(
  -az
  --delete
  --exclude=".git/"
  --exclude="node_modules/"
  --exclude="dist/"
  --exclude="dist-server/"
  --exclude="dist-mcp/"
  --include=".env.example"
  --exclude=".env"
  --exclude=".env.*"
  --exclude="*.local"
  --exclude=".DS_Store"
  --exclude="coverage/"
)

if [[ "$DRY_RUN" -eq 1 ]]; then
  echo "[deploy:vps] Running rsync dry-run..."
  rsync "${RSYNC_ARGS[@]}" --dry-run --itemize-changes "$ROOT_DIR/" "${VPS_HOST}:${VPS_APP_DIR}/"
  exit 0
fi

echo "[deploy:vps] 1/4 Verifying SSH reachability..."
ssh -o ConnectTimeout=8 -o BatchMode=yes "$VPS_HOST" "mkdir -p $(printf '%q' "$VPS_APP_DIR")"

echo "[deploy:vps] 2/4 Syncing source files (excluding secrets & build caches)..."
rsync "${RSYNC_ARGS[@]}" "$ROOT_DIR/" "${VPS_HOST}:${VPS_APP_DIR}/"

echo "[deploy:vps] 3/4 Building on remote VPS..."
REMOTE_BUILD_CMD="export PATH=\"\$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin:\$PATH\" && cd $(printf '%q' "$VPS_APP_DIR")"
if [[ "$SKIP_INSTALL" -eq 0 ]]; then
  REMOTE_BUILD_CMD+=" && npm ci --no-audit --no-fund"
fi
REMOTE_BUILD_CMD+=" && npm run build"
ssh -o ConnectTimeout=10 "$VPS_HOST" "$REMOTE_BUILD_CMD"

if [[ "$SKIP_RESTART" -eq 0 ]]; then
  echo "[deploy:vps] 4/4 Restarting ${VPS_SERVICE} and checking health..."
  ssh -o ConnectTimeout=10 "$VPS_HOST" "
    sudo -n systemctl restart $(printf '%q' "$VPS_SERVICE") &&
    for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
      if curl -fsS --max-time 2 http://127.0.0.1:${VPS_PORT}/api/stats >/dev/null 2>&1; then break; fi
      sleep 1
    done &&
    systemctl is-active $(printf '%q' "$VPS_SERVICE") &&
    curl -fsS --max-time 5 http://127.0.0.1:${VPS_PORT}/api/stats | head -c 200 && echo &&
    curl -fsS --max-time 5 http://127.0.0.1:${VPS_PORT}/api/ai-summary/status && echo
  "
else
  echo "[deploy:vps] 4/4 Restart skipped (--skip-restart)."
fi

echo "[deploy:vps] Done."
