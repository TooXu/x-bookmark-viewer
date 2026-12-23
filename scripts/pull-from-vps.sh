#!/usr/bin/env bash
# Pull latest bookmarks, SQLite index, sync status, and article/preview cache from VPS to Mac.
# Usage:
#   x-pull               Pull bookmarks + DB + cache (fast, skips 3GB+ media/)
#   x-pull --with-media  Also pull media/ and media-manifest.json from VPS

set -euo pipefail

VPS_HOST="${X_VPS_HOST:-vps}"
VPS_DIR="${X_VPS_DIR:-/home/ubuntu/.fieldtheory/bookmarks}"
LOCAL_DIR="$HOME/.fieldtheory/bookmarks"
WITH_MEDIA=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --with-media) WITH_MEDIA=1; shift ;;
    -h|--help)
      echo "Usage: x-pull [--with-media]"
      exit 0
      ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

mkdir -p "$LOCAL_DIR"

echo "Pulling bookmark data from ${VPS_HOST}:${VPS_DIR}/ ..."
rsync -avz \
  "${VPS_HOST}:${VPS_DIR}/bookmarks.jsonl" \
  "${VPS_HOST}:${VPS_DIR}/bookmarks-meta.json" \
  "${VPS_HOST}:${VPS_DIR}/bookmarks-backfill-state.json" \
  "${VPS_HOST}:${VPS_DIR}/bookmarks.db" \
  "${VPS_HOST}:${VPS_DIR}/sync-status.json" \
  "${LOCAL_DIR}/"

# Pull article & preview disk cache if present on VPS
rsync -avz "${VPS_HOST}:${VPS_DIR}/cache/" "${LOCAL_DIR}/cache/" 2>/dev/null || true

if [[ "$WITH_MEDIA" -eq 1 ]]; then
  echo "Pulling media/ and media-manifest.json from ${VPS_HOST} ..."
  rsync -avz "${VPS_HOST}:${VPS_DIR}/media/" "${LOCAL_DIR}/media/"
  rsync -avz "${VPS_HOST}:${VPS_DIR}/media-manifest.json" "${LOCAL_DIR}/"
fi

LOCAL_COUNT="$(wc -l < "${LOCAL_DIR}/bookmarks.jsonl" | tr -d ' ')"
echo "Local bookmarks.jsonl: ${LOCAL_COUNT} lines."

if nc -z 127.0.0.1 8744 >/dev/null 2>&1; then
  VIEWER_TOTAL="$(curl -s --max-time 3 http://127.0.0.1:8744/api/stats | python3 -c 'import sys,json; print(json.load(sys.stdin).get("total", "?"))' 2>/dev/null || echo "?")"
  echo "Local viewer (:8744) hot-reloaded: ${VIEWER_TOTAL} bookmarks."
fi
