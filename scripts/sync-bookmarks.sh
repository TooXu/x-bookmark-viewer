#!/usr/bin/env bash
# Unified one-command X Bookmarks sync pipeline:
#   1. Load (or refresh) X cookies & check proxy
#   2. Incremental sync via fieldtheory-cli + rebuild SQLite index
#   3. Independent coverage verification (+ auto --rebuild if gaps found)
#   4. Download newly added media assets (for local /api/media serving)
#   5. Pre-fetch uncached X Articles into disk cache (for full-text search)
#   6. Push updated bookmarks & cache to remote VPS (hot-reload aware)
#   7. Ping local viewer to verify live reload

set -euo pipefail

export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:${PATH:-}"

CLI_DIR="${X_CLI_DIR:-$HOME/fieldtheory-cli}"
VIEWER_DIR="${X_VIEWER_DIR:-$HOME/MyWork/x-bookmark-viewer}"
SKILL_SCRIPTS="$HOME/.agents/skills/x-bookmarks-fetcher/scripts"
DATA_DIR="$HOME/.fieldtheory/bookmarks"
JSONL_FILE="$DATA_DIR/bookmarks.jsonl"
STATUS_FILE="$DATA_DIR/sync-status.json"
COOKIE_FILE="$HOME/.bookmark-viewer-cookies"
TMP_COOKIES="/tmp/x_cookies.txt"
TMP_BEARER="/tmp/_bearer.txt"
LOCK_DIR="/tmp/x-bookmarks-sync.lock"
LOG_FILE="$DATA_DIR/sync.log"
VPS_HOST="${X_VPS_HOST:-vps}"
VPS_DIR="${X_VPS_DIR:-/home/ubuntu/.fieldtheory/bookmarks}"
DEFAULT_PROXY="http://127.0.0.1:7898"

# Flags
LOCAL_ONLY=0
QUICK=0
NO_MEDIA=0
NO_ARTICLES=0
NO_VERIFY=0
NO_SUMMARY=0
REFRESH_COOKIES=0
DRY_RUN=0
ARTICLE_LIMIT=10
SUMMARY_LIMIT="${SUMMARY_LIMIT:-10}"
AUTO_SUMMARY="${X_AUTO_SUMMARY:-0}"

usage() {
  cat <<'EOF'
Usage: x-sync [options]

Options:
  --quick              Fast incremental sync (skip coverage walk, media, articles)
  --local-only         Do not rsync to remote VPS
  --no-media           Skip downloading new media assets
  --no-articles        Skip pre-fetching uncached X Articles
  --article-limit N    Max uncached X Articles to fetch per run (default: 10)
  --summary-limit N    Max uncached bookmarks to AI-summarize when X_AUTO_SUMMARY=1 (default: 10)
  --no-summary         Skip optional AI summary step even if X_AUTO_SUMMARY=1
  --no-verify          Skip independent coverage verification
  --refresh-cookies    Force re-extract X cookies from Chrome before syncing
  --dry-run            Verify proxy, cookies, CLI, viewer, and VPS without syncing
  -h, --help           Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --quick) QUICK=1; NO_MEDIA=1; NO_ARTICLES=1; NO_VERIFY=1; shift ;;
    --local-only) LOCAL_ONLY=1; shift ;;
    --no-media) NO_MEDIA=1; shift ;;
    --no-articles) NO_ARTICLES=1; shift ;;
    --article-limit) ARTICLE_LIMIT="${2:-10}"; shift 2 ;;
    --summary-limit) SUMMARY_LIMIT="${2:-10}"; shift 2 ;;
    --no-summary) NO_SUMMARY=1; shift ;;
    --no-verify) NO_VERIFY=1; shift ;;
    --refresh-cookies) REFRESH_COOKIES=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage; exit 2 ;;
  esac
done

mkdir -p "$DATA_DIR"

# Keep log file under ~2 MB
if [[ -f "$LOG_FILE" ]] && [[ $(wc -c < "$LOG_FILE") -gt 2097152 ]]; then
  tail -n 1000 "$LOG_FILE" > "${LOG_FILE}.tmp" && mv "${LOG_FILE}.tmp" "$LOG_FILE"
fi

log() {
  local ts
  ts="$(date '+%Y-%m-%d %H:%M:%S')"
  printf '[%s] %s\n' "$ts" "$*" | tee -a "$LOG_FILE"
}

notify_error() {
  local msg="$1"
  if command -v osascript >/dev/null 2>&1; then
    osascript -e "display notification \"$msg\" with title \"X Bookmarks Sync\"" >/dev/null 2>&1 || true
  fi
}

# Atomic single-instance lock (with stale PID recovery)
acquire_lock() {
  if mkdir "$LOCK_DIR" 2>/dev/null; then
    echo "$$" > "$LOCK_DIR/pid"
    return 0
  fi
  if [[ -f "$LOCK_DIR/pid" ]]; then
    local old_pid
    old_pid="$(cat "$LOCK_DIR/pid" 2>/dev/null || true)"
    if [[ -n "$old_pid" ]] && ! kill -0 "$old_pid" 2>/dev/null; then
      rm -rf "$LOCK_DIR"
      mkdir "$LOCK_DIR"
      echo "$$" > "$LOCK_DIR/pid"
      return 0
    fi
    log "Another sync process (PID $old_pid) is already running; exiting."
    exit 0
  fi
  log "Sync lock exists at $LOCK_DIR; exiting."
  exit 1
}

FINAL_STATUS_WRITTEN=0
STARTED_AT=""
BEFORE_COUNT=0
REMOTE_ONLY="null"

write_status() {
  if [[ "$DRY_RUN" -eq 1 ]]; then
    return 0
  fi
  local status="$1"
  local message="${2:-}"
  local before="${3:-0}"
  local after="${4:-0}"
  local remote_only="${5:-null}"
  local finished_at="${6:-}"
  if [[ "$status" != "running" ]]; then
    FINAL_STATUS_WRITTEN=1
  fi
  python3 - "$STATUS_FILE" "$status" "$message" "${STARTED_AT:-$(date -u '+%Y-%m-%dT%H:%M:%SZ')}" "$finished_at" "$before" "$after" "$remote_only" <<'PY'
import json, os, sys
path, status, msg, started, finished, before, after, ro = sys.argv[1:9]
data = {
    "status": status,
    "startedAt": started,
    "finishedAt": finished or None,
    "beforeCount": int(before),
    "afterCount": int(after),
    "delta": int(after) - int(before),
    "remoteOnly": None if ro in ("", "null", "None", "?") else int(ro),
    "host": "Mac",
    "message": msg,
}
tmp = f"{path}.tmp-{os.getpid()}"
with open(tmp, "w", encoding="utf-8") as f:
    json.dump(data, f, ensure_ascii=False, indent=2)
os.replace(tmp, path)
PY
}

cleanup() {
  local rc=$?
  rm -f "$TMP_COOKIES" "/tmp/x_sync_cli_out.txt" "/tmp/x_vps_dryrun.json"
  if [[ "$DRY_RUN" -eq 0 && "$FINAL_STATUS_WRITTEN" -eq 0 && -n "$STARTED_AT" ]]; then
    local now_count="$BEFORE_COUNT"
    [[ -f "$JSONL_FILE" ]] && now_count="$(wc -l < "$JSONL_FILE" | tr -d ' ')"
    write_status "error" "同步过程中意外中断 (exit $rc)，请查看日志" "$BEFORE_COUNT" "$now_count" "$REMOTE_ONLY" "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" || true
  fi
  rm -rf "$LOCK_DIR"
}
acquire_lock
trap cleanup EXIT

# Detect proxy (use nc -z to avoid lsof/pipefail issues in launchd)
PROXY_URL="${https_proxy:-${HTTPS_PROXY:-}}"
if [[ -z "$PROXY_URL" ]]; then
  if nc -z 127.0.0.1 7898 >/dev/null 2>&1; then
    PROXY_URL="$DEFAULT_PROXY"
  fi
fi
if [[ -n "$PROXY_URL" ]]; then
  export https_proxy="$PROXY_URL"
  export HTTPS_PROXY="$PROXY_URL"
  export http_proxy="$PROXY_URL"
fi

extract_bearer() {
  python3 - "$CLI_DIR/src/graphql-bookmarks.ts" "$TMP_BEARER" <<'PY'
import re, sys
src = open(sys.argv[1], encoding="utf-8").read()
m = re.search(r"const X_PUBLIC_BEARER\s*=\s*'([^']+)'", src)
if not m:
    sys.exit(1)
with open(sys.argv[2], "w", encoding="utf-8") as f:
    f.write(m.group(1))
PY
}

refresh_chrome_cookies() {
  log "Refreshing X cookies from Chrome..."
  if env -u PYTHONPATH /usr/bin/python3 "$SKILL_SCRIPTS/extract_chrome_cookies.py" --save /tmp >>"$LOG_FILE" 2>&1; then
    if [[ -f "$TMP_COOKIES" ]]; then
      local c a
      c="$(head -n 1 "$TMP_COOKIES" | tr -d '\r\n')"
      a="$(tail -n 1 "$TMP_COOKIES" | tr -d '\r\n')"
      if [[ -n "$c" && -n "$a" ]]; then
        umask 077
        printf 'ct0=%s; auth_token=%s\n' "$c" "$a" > "$COOKIE_FILE"
        chmod 600 "$COOKIE_FILE" "$TMP_COOKIES"
        log "Updated $COOKIE_FILE from Chrome."
        return 0
      fi
    fi
  fi
  return 1
}

CT0=""
AUTH_TOKEN=""

load_cookies() {
  if [[ "$REFRESH_COOKIES" -eq 1 || ! -f "$COOKIE_FILE" ]]; then
    refresh_chrome_cookies || true
  fi

  if [[ -f "$COOKIE_FILE" ]]; then
    local parsed
    parsed="$(python3 - "$COOKIE_FILE" <<'PY'
import re, sys
raw = open(sys.argv[1], encoding="utf-8").read()
c = re.search(r"ct0=([a-f0-9]+)", raw, re.I)
a = re.search(r"auth_token=([a-f0-9]+)", raw, re.I)
if c and a:
    print(c.group(1))
    print(a.group(1))
PY
)"
    CT0="$(printf '%s\n' "$parsed" | sed -n '1p')"
    AUTH_TOKEN="$(printf '%s\n' "$parsed" | sed -n '2p')"
  fi

  if [[ -z "$CT0" || -z "$AUTH_TOKEN" ]]; then
    log "ERROR: Missing valid X cookies (ct0 / auth_token)."
    write_status "cookie_expired" "缺少有效的 X Cookie，请手动运行 x-sync --refresh-cookies" "$BEFORE_COUNT" "$BEFORE_COUNT" "null" "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
    notify_error "缺少有效的 X Cookie，请手动运行 x-sync --refresh-cookies"
    return 1
  fi

  # Sync into /tmp/x_cookies.txt for verify_sync_coverage.py (permissions 600)
  umask 077
  printf '%s\n%s\n' "$CT0" "$AUTH_TOKEN" > "$TMP_COOKIES"
  chmod 600 "$TMP_COOKIES"
  return 0
}

log "========== X Bookmarks Sync Start =========="
log "Mode: dry_run=$DRY_RUN quick=$QUICK local_only=$LOCAL_ONLY media=$((1-NO_MEDIA)) articles=$((1-NO_ARTICLES)) verify=$((1-NO_VERIFY))"
log "Proxy: ${PROXY_URL:-none}"

BEFORE_COUNT=0
if [[ -f "$JSONL_FILE" ]]; then
  BEFORE_COUNT="$(wc -l < "$JSONL_FILE" | tr -d ' ')"
fi
STARTED_AT="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
write_status "running" "正在准备同步 X 书签…" "$BEFORE_COUNT" "$BEFORE_COUNT" "null" ""

# Check prerequisites
if [[ ! -f "$CLI_DIR/dist/cli.js" ]]; then
  log "ERROR: fieldtheory-cli build not found at $CLI_DIR/dist/cli.js"
  write_status "error" "未找到 fieldtheory-cli 构建产物" "$BEFORE_COUNT" "$BEFORE_COUNT" "null" "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
  exit 1
fi

load_cookies
extract_bearer

if [[ "$DRY_RUN" -eq 1 ]]; then
  log "[dry-run] Local JSONL count: $BEFORE_COUNT"
  log "[dry-run] Cookies loaded: ct0(${#CT0} chars), auth_token(${#AUTH_TOKEN} chars)"
  log "[dry-run] Bearer extracted: $(wc -c < "$TMP_BEARER" | tr -d ' ') bytes"

  # Check X reachability
  X_CODE="$(curl -s ${PROXY_URL:+--proxy "$PROXY_URL"} --max-time 8 -o /dev/null -w '%{http_code}' 'https://x.com' || true)"
  log "[dry-run] https://x.com HTTP status: ${X_CODE:-000}"

  # Check local viewer
  if nc -z 127.0.0.1 8744 >/dev/null 2>&1; then
    LOCAL_API_TOTAL="$(curl -s --max-time 3 http://127.0.0.1:8744/api/stats | python3 -c 'import sys,json; print(json.load(sys.stdin).get("total","?"))' 2>/dev/null || echo "?")"
    log "[dry-run] Local viewer active on :8744 (total=$LOCAL_API_TOTAL)"
  else
    log "[dry-run] Local viewer not running on :8744"
  fi

  # Check VPS reachability
  if [[ "$LOCAL_ONLY" -eq 0 ]]; then
    if ssh -o ConnectTimeout=5 -o BatchMode=yes "$VPS_HOST" 'curl -s --max-time 3 http://127.0.0.1:8744/api/stats' >/tmp/x_vps_dryrun.json 2>/dev/null; then
      VPS_TOTAL="$(python3 -c 'import json; print(json.load(open("/tmp/x_vps_dryrun.json")).get("total","?"))' 2>/dev/null || echo "?")"
      rm -f /tmp/x_vps_dryrun.json
      log "[dry-run] VPS ($VPS_HOST) reachable, remote viewer total=$VPS_TOTAL"
    else
      log "[dry-run] WARNING: VPS ($VPS_HOST) unreachable or viewer offline"
    fi
  fi

  log "========== Dry Run Complete =========="
  exit 0
fi

# Step 1: Incremental sync (with one-time cookie refresh retry on 401/403)
run_cli_sync() {
  local out_file="/tmp/x_sync_cli_out.txt"
  set +e
  (cd "$CLI_DIR" && node dist/cli.js sync --no-media --cookies "$CT0" "$AUTH_TOKEN") >"$out_file" 2>&1
  local rc=$?
  set -e
  cat "$out_file" | tee -a "$LOG_FILE"
  if [[ $rc -ne 0 ]] || grep -qiE '401|403|expired|csrf' "$out_file"; then
    rm -f "$out_file"
    return 1
  fi
  rm -f "$out_file"
  return 0
}

log "Step 1: Running incremental bookmark sync..."
write_status "running" "正在增量拉取 X 书签…" "$BEFORE_COUNT" "$BEFORE_COUNT" "null" ""
if ! run_cli_sync; then
  log "Sync failed (possible expired cookies). Attempting Chrome cookie refresh & retry..."
  write_status "running" "尝试刷新 Chrome Cookie 后重试…" "$BEFORE_COUNT" "$BEFORE_COUNT" "null" ""
  if refresh_chrome_cookies && load_cookies && run_cli_sync; then
    log "Retry succeeded after refreshing cookies."
  else
    log "ERROR: Bookmark sync failed even after retry."
    write_status "cookie_expired" "X 书签同步失败，请检查代理或刷新 Chrome Cookie" "$BEFORE_COUNT" "$BEFORE_COUNT" "null" "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
    notify_error "X 书签同步失败，请检查代理或刷新 Chrome Cookie"
    exit 1
  fi
fi

# Step 2: Rebuild SQLite index so coverage script reads latest data
log "Step 2: Updating SQLite search index..."
MID_COUNT="$BEFORE_COUNT"
[[ -f "$JSONL_FILE" ]] && MID_COUNT="$(wc -l < "$JSONL_FILE" | tr -d ' ')"
write_status "running" "正在更新搜索索引…" "$BEFORE_COUNT" "$MID_COUNT" "null" ""
(cd "$CLI_DIR" && node dist/cli.js index) >>"$LOG_FILE" 2>&1

# Step 3: Independent coverage verification + automatic rebuild on gap
if [[ "$NO_VERIFY" -eq 0 && -f "$SKILL_SCRIPTS/verify_sync_coverage.py" ]]; then
  log "Step 3: Verifying sync coverage against remote X timeline..."
  write_status "running" "正在校验同步完整性…" "$BEFORE_COUNT" "$MID_COUNT" "null" ""
  if python3 "$SKILL_SCRIPTS/verify_sync_coverage.py" ${PROXY_URL:+--proxy "$PROXY_URL"} >>"$LOG_FILE" 2>&1; then
    REMOTE_ONLY="$(python3 -c 'import json; d=json.load(open("/tmp/x_bookmarks_coverage.json")); print(len(d.get("remote_only", [])))' 2>/dev/null || echo 0)"
    log "Coverage check: remote_only=$REMOTE_ONLY"
    if [[ "$REMOTE_ONLY" -gt 0 ]]; then
      log "Detected $REMOTE_ONLY missing bookmark(s) — running full --rebuild..."
      write_status "running" "检测到缺失 ${REMOTE_ONLY} 条，正在补抓…" "$BEFORE_COUNT" "$MID_COUNT" "$REMOTE_ONLY" ""
      (cd "$CLI_DIR" && node dist/cli.js sync --rebuild --yes --no-media --cookies "$CT0" "$AUTH_TOKEN") >>"$LOG_FILE" 2>&1
      (cd "$CLI_DIR" && node dist/cli.js index) >>"$LOG_FILE" 2>&1
      python3 "$SKILL_SCRIPTS/verify_sync_coverage.py" ${PROXY_URL:+--proxy "$PROXY_URL"} >>"$LOG_FILE" 2>&1 || true
      REMOTE_ONLY_AFTER="$(python3 -c 'import json; d=json.load(open("/tmp/x_bookmarks_coverage.json")); print(len(d.get("remote_only", [])))' 2>/dev/null || echo "?")"
      [[ "$REMOTE_ONLY_AFTER" =~ ^[0-9]+$ ]] && REMOTE_ONLY="$REMOTE_ONLY_AFTER"
      log "Post-rebuild coverage check: remote_only=$REMOTE_ONLY_AFTER"
    fi
  else
    log "WARNING: Coverage verification failed (non-fatal); continuing."
  fi
else
  log "Step 3: Coverage verification skipped."
fi

# Step 4: Download new media assets locally (for /api/media fast local serving)
if [[ "$NO_MEDIA" -eq 0 ]]; then
  log "Step 4: Fetching new media assets locally..."
  write_status "running" "正在下载新媒体资源…" "$BEFORE_COUNT" "$MID_COUNT" "$REMOTE_ONLY" ""
  (cd "$CLI_DIR" && node dist/cli.js fetch-media) >>"$LOG_FILE" 2>&1 || log "WARNING: fetch-media returned non-zero (non-fatal)."
else
  log "Step 4: Media fetch skipped."
fi

# Step 5: Pre-fetch uncached X Articles into persistent cache (for full-text search)
if [[ "$NO_ARTICLES" -eq 0 && "$ARTICLE_LIMIT" -gt 0 && -f "$VIEWER_DIR/scripts/prefetch-articles.ts" ]]; then
  log "Step 5: Pre-fetching up to $ARTICLE_LIMIT uncached X Articles..."
  write_status "running" "正在缓存 X 长文…" "$BEFORE_COUNT" "$MID_COUNT" "$REMOTE_ONLY" ""
  (cd "$VIEWER_DIR" && npm run --silent prefetch:articles -- --limit "$ARTICLE_LIMIT") >>"$LOG_FILE" 2>&1 || log "WARNING: article prefetch had errors (non-fatal)."
else
  log "Step 5: X Article pre-fetch skipped."
fi

# Step 5b: Optional AI multimodal summary for newly synced bookmarks (opt-in via X_AUTO_SUMMARY=1)
if [[ "$AUTO_SUMMARY" == "1" && "$NO_SUMMARY" -eq 0 && "$SUMMARY_LIMIT" -gt 0 && -f "$VIEWER_DIR/scripts/summarize-bookmarks.ts" ]]; then
  log "Step 5b: Generating AI summaries for up to $SUMMARY_LIMIT uncached bookmarks..."
  write_status "running" "正在生成新增书签 AI 总结…" "$BEFORE_COUNT" "$MID_COUNT" "$REMOTE_ONLY" ""
  (cd "$VIEWER_DIR" && npm run --silent summarize:bookmarks -- --limit "$SUMMARY_LIMIT") >>"$LOG_FILE" 2>&1 || log "WARNING: summarize:bookmarks had errors (non-fatal)."
fi

AFTER_COUNT="$(wc -l < "$JSONL_FILE" | tr -d ' ')"
DELTA=$((AFTER_COUNT - BEFORE_COUNT))
log "Local bookmarks: $BEFORE_COUNT → $AFTER_COUNT (delta: ${DELTA})"

# Step 6: Push updated data & cache to remote VPS (hot-reload aware)
if [[ "$LOCAL_ONLY" -eq 0 ]]; then
  log "Step 6: Pushing bookmarks & cache to $VPS_HOST:$VPS_DIR/ ..."
  SYNC_FILES=(
    "$DATA_DIR/bookmarks.jsonl"
    "$DATA_DIR/bookmarks-meta.json"
    "$DATA_DIR/bookmarks-backfill-state.json"
  )
  [[ -f "$DATA_DIR/media-manifest.json" ]] && SYNC_FILES+=("$DATA_DIR/media-manifest.json")

  if rsync -az "${SYNC_FILES[@]}" "$VPS_HOST:$VPS_DIR/" >>"$LOG_FILE" 2>&1; then
    if [[ -d "$DATA_DIR/cache" ]]; then
      rsync -az "$DATA_DIR/cache/" "$VPS_HOST:$VPS_DIR/cache/" >>"$LOG_FILE" 2>&1 || true
    fi

    REMOTE_TOTAL="$(ssh -o ConnectTimeout=8 "$VPS_HOST" "curl -s --max-time 5 http://127.0.0.1:8744/api/stats | python3 -c 'import sys,json; print(json.load(sys.stdin).get(\"total\", -1))'" 2>/dev/null || echo -1)"
    if [[ "$REMOTE_TOTAL" == "$AFTER_COUNT" ]]; then
      log "Remote viewer hot-reloaded cleanly (total=$REMOTE_TOTAL, no restart needed)."
    else
      log "Remote viewer total=$REMOTE_TOTAL (expected $AFTER_COUNT); restarting remote service..."
      ssh -o ConnectTimeout=8 "$VPS_HOST" "sudo -n systemctl restart x-bookmark-viewer.service && sleep 2 && systemctl is-active x-bookmark-viewer.service" >>"$LOG_FILE" 2>&1 || true
      REMOTE_TOTAL="$(ssh -o ConnectTimeout=8 "$VPS_HOST" "curl -s --max-time 5 http://127.0.0.1:8744/api/stats | python3 -c 'import sys,json; print(json.load(sys.stdin).get(\"total\", -1))'" 2>/dev/null || echo -1)"
      log "Remote viewer after restart: total=$REMOTE_TOTAL"
    fi
  else
    log "WARNING: rsync to $VPS_HOST failed."
  fi
else
  log "Step 6: Remote VPS push skipped (--local-only)."
fi

# Step 7: Ping local viewer if running (triggers hot-reload check & logs confirmation)
if nc -z 127.0.0.1 8744 >/dev/null 2>&1; then
  LOCAL_TOTAL="$(curl -s --max-time 3 http://127.0.0.1:8744/api/stats | python3 -c 'import sys,json; print(json.load(sys.stdin).get("total", "?"))' 2>/dev/null || echo "?")"
  log "Step 7: Local viewer active on :8744 (hot-reloaded total=$LOCAL_TOTAL)."
fi

FINISHED_AT="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
write_status "ok" "同步成功 (+${DELTA})" "$BEFORE_COUNT" "$AFTER_COUNT" "$REMOTE_ONLY" "$FINISHED_AT"
log "========== X Bookmarks Sync Complete =========="
