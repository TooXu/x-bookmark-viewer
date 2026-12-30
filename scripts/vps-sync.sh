#!/usr/bin/env bash
# Autonomous VPS X Bookmarks sync pipeline (no Mac / no proxy required).
# Runs via systemd timer every 6 hours on VPS:
#   1. Load cookies from ~/.bookmark-viewer-cookies
#   2. Incremental sync via fieldtheory-cli + rebuild SQLite index
#   3. Independent coverage verification (+ auto --rebuild on gaps)
#   4. Download media locally (images, avatars, videos) for /api/media
#   5. Pre-fetch uncached X Articles into persistent cache (for full-text search)
#   6. Ping local viewer (:8744) to confirm hot reload
#   7. Write atomic sync-status.json for the web UI header indicator

set -euo pipefail

export PATH="$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin:${PATH:-}"

CLI_DIR="${X_CLI_DIR:-$HOME/fieldtheory-cli}"
VIEWER_DIR="${X_VIEWER_DIR:-$HOME/x-bookmark-viewer}"
DATA_DIR="$HOME/.fieldtheory/bookmarks"
JSONL_FILE="$DATA_DIR/bookmarks.jsonl"
STATUS_FILE="$DATA_DIR/sync-status.json"
LOG_FILE="$DATA_DIR/sync.log"
COOKIE_FILE="$HOME/.bookmark-viewer-cookies"
TMP_COOKIES="/tmp/x_cookies.txt"
TMP_BEARER="/tmp/_bearer.txt"
LOCK_DIR="/tmp/x-bookmarks-vps-sync.lock"
VERIFY_SCRIPT="$VIEWER_DIR/scripts/verify_sync_coverage.py"

MEDIA_LIMIT=120
ARTICLE_LIMIT=15
SUMMARY_LIMIT="${SUMMARY_LIMIT:-10}"
AUTO_SUMMARY="${X_AUTO_SUMMARY:-0}"
NO_MEDIA=0
NO_ARTICLES=0
NO_VERIFY=0
NO_SUMMARY=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --media-limit) MEDIA_LIMIT="${2:-120}"; shift 2 ;;
    --article-limit) ARTICLE_LIMIT="${2:-15}"; shift 2 ;;
    --summary-limit) SUMMARY_LIMIT="${2:-10}"; shift 2 ;;
    --no-media) NO_MEDIA=1; shift ;;
    --no-articles) NO_ARTICLES=1; shift ;;
    --no-verify) NO_VERIFY=1; shift ;;
    --no-summary) NO_SUMMARY=1; shift ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

mkdir -p "$DATA_DIR"

if [[ -f "$LOG_FILE" ]] && [[ $(wc -c < "$LOG_FILE") -gt 2097152 ]]; then
  tail -n 1000 "$LOG_FILE" > "${LOG_FILE}.tmp" && mv "${LOG_FILE}.tmp" "$LOG_FILE"
fi

log() {
  printf '[%s] %s\n' "$(date -u '+%Y-%m-%d %H:%M:%S UTC')" "$*" | tee -a "$LOG_FILE"
}

FINAL_STATUS_WRITTEN=0

write_status() {
  local status="$1"
  local message="${2:-}"
  local before="${3:-0}"
  local after="${4:-0}"
  local remote_only="${5:-null}"
  local finished_at="${6:-}"
  if [[ "$status" != "running" ]]; then
    FINAL_STATUS_WRITTEN=1
  fi
  python3 - "$STATUS_FILE" "$status" "$message" "$STARTED_AT" "$finished_at" "$before" "$after" "$remote_only" <<'PY'
import json, os, sys
path, status, msg, started, finished, before, after, ro = sys.argv[1:9]
data = {
    "status": status,
    "startedAt": started,
    "finishedAt": finished or None,
    "beforeCount": int(before),
    "afterCount": int(after),
    "delta": int(after) - int(before),
    "remoteOnly": None if ro in ("", "null", "None") else int(ro),
    "host": "VPS",
    "message": msg,
}
tmp = f"{path}.tmp-{os.getpid()}"
with open(tmp, "w", encoding="utf-8") as f:
    json.dump(data, f, ensure_ascii=False, indent=2)
os.replace(tmp, path)
PY
}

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
    log "Another VPS sync process (PID $old_pid) is already running; exiting."
    exit 0
  fi
  exit 1
}

cleanup() {
  local rc=$?
  rm -f "$TMP_COOKIES" "/tmp/x_vps_sync_cli.txt"
  if [[ "$FINAL_STATUS_WRITTEN" -eq 0 && -n "${STARTED_AT:-}" ]]; then
    local now_count="${BEFORE_COUNT:-0}"
    [[ -f "$JSONL_FILE" ]] && now_count="$(wc -l < "$JSONL_FILE" | tr -d ' ')"
    write_status "error" "同步过程中意外中断 (exit $rc)，请查看日志" "${BEFORE_COUNT:-0}" "$now_count" "null" "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" || true
  fi
  rm -rf "$LOCK_DIR"
}
acquire_lock
trap cleanup EXIT

STARTED_AT="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
BEFORE_COUNT=0
[[ -f "$JSONL_FILE" ]] && BEFORE_COUNT="$(wc -l < "$JSONL_FILE" | tr -d ' ')"

log "========== VPS Autonomous Sync Start (before=$BEFORE_COUNT) =========="
write_status "running" "正在同步 X 书签…" "$BEFORE_COUNT" "$BEFORE_COUNT" "null" ""

# Load cookies from ~/.bookmark-viewer-cookies
if [[ ! -f "$COOKIE_FILE" ]]; then
  log "ERROR: Missing $COOKIE_FILE"
  write_status "cookie_expired" "未找到 Cookie 文件，请在 Mac 运行 x-cookies" "$BEFORE_COUNT" "$BEFORE_COUNT" "null" "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
  exit 1
fi

PARSED_COOKIES="$(python3 - "$COOKIE_FILE" <<'PY'
import re, sys
raw = open(sys.argv[1], encoding="utf-8").read()
c = re.search(r"ct0=([a-f0-9]+)", raw, re.I)
a = re.search(r"auth_token=([a-f0-9]+)", raw, re.I)
if c and a:
    print(c.group(1))
    print(a.group(1))
PY
)"
CT0="$(printf '%s\n' "$PARSED_COOKIES" | sed -n '1p')"
AUTH_TOKEN="$(printf '%s\n' "$PARSED_COOKIES" | sed -n '2p')"

if [[ -z "$CT0" || -z "$AUTH_TOKEN" ]]; then
  log "ERROR: Invalid cookies in $COOKIE_FILE"
  write_status "cookie_expired" "Cookie 格式无效，请在 Mac 运行 x-cookies 重新提取" "$BEFORE_COUNT" "$BEFORE_COUNT" "null" "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
  exit 1
fi

umask 077
printf '%s\n%s\n' "$CT0" "$AUTH_TOKEN" > "$TMP_COOKIES"
chmod 600 "$TMP_COOKIES"

python3 - "$CLI_DIR/src/graphql-bookmarks.ts" "$TMP_BEARER" <<'PY'
import re, sys
src = open(sys.argv[1], encoding="utf-8").read()
m = re.search(r"const X_PUBLIC_BEARER\s*=\s*'([^']+)'", src)
if m:
    with open(sys.argv[2], "w", encoding="utf-8") as f:
        f.write(m.group(1))
PY

# Step 1: Incremental sync
log "Step 1: Incremental bookmark sync..."
write_status "running" "正在增量拉取 X 书签…" "$BEFORE_COUNT" "$BEFORE_COUNT" "null" ""
CLI_OUT="/tmp/x_vps_sync_cli.txt"
set +e
(cd "$CLI_DIR" && node dist/cli.js sync --no-media --cookies "$CT0" "$AUTH_TOKEN") >"$CLI_OUT" 2>&1
CLI_RC=$?
set -e
cat "$CLI_OUT" | tee -a "$LOG_FILE"

if [[ $CLI_RC -ne 0 ]] || grep -qiE 'HTTP 401|HTTP 403|code 353|expired|unauthorized' "$CLI_OUT"; then
  if grep -qiE '401|403|353|expired|unauthorized|csrf' "$CLI_OUT"; then
    log "ERROR: X cookies expired or rejected."
    write_status "cookie_expired" "X Cookie 已过期或被拒绝，请在 Mac 运行 x-cookies" "$BEFORE_COUNT" "$BEFORE_COUNT" "null" "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
  else
    ERR_LINE="$(tail -n 3 "$CLI_OUT" | tr '\n' ' ' | cut -c1-180)"
    log "ERROR: Sync failed: $ERR_LINE"
    write_status "error" "同步失败: $ERR_LINE" "$BEFORE_COUNT" "$BEFORE_COUNT" "null" "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
  fi
  rm -f "$CLI_OUT"
  exit 1
fi
rm -f "$CLI_OUT"

# Step 2: Rebuild SQLite index
log "Step 2: Updating SQLite index..."
MID_COUNT="$BEFORE_COUNT"
[[ -f "$JSONL_FILE" ]] && MID_COUNT="$(wc -l < "$JSONL_FILE" | tr -d ' ')"
write_status "running" "正在更新搜索索引…" "$BEFORE_COUNT" "$MID_COUNT" "null" ""
(cd "$CLI_DIR" && node dist/cli.js index) >>"$LOG_FILE" 2>&1

# Step 3: Coverage check + automatic rebuild if gaps detected
REMOTE_ONLY="null"
if [[ "$NO_VERIFY" -eq 0 && -f "$VERIFY_SCRIPT" ]]; then
  log "Step 3: Verifying sync coverage (direct, no proxy)..."
  write_status "running" "正在校验同步完整性…" "$BEFORE_COUNT" "$MID_COUNT" "null" ""
  if python3 "$VERIFY_SCRIPT" --proxy "" >>"$LOG_FILE" 2>&1; then
    REMOTE_ONLY="$(python3 -c 'import json; d=json.load(open("/tmp/x_bookmarks_coverage.json")); print(len(d.get("remote_only", [])))' 2>/dev/null || echo 0)"
    log "Coverage check: remote_only=$REMOTE_ONLY"
    if [[ "$REMOTE_ONLY" -gt 0 ]]; then
      log "Detected $REMOTE_ONLY missing bookmark(s) — running full --rebuild..."
      write_status "running" "检测到缺失 ${REMOTE_ONLY} 条，正在补抓…" "$BEFORE_COUNT" "$MID_COUNT" "$REMOTE_ONLY" ""
      (cd "$CLI_DIR" && node dist/cli.js sync --rebuild --yes --no-media --cookies "$CT0" "$AUTH_TOKEN") >>"$LOG_FILE" 2>&1
      (cd "$CLI_DIR" && node dist/cli.js index) >>"$LOG_FILE" 2>&1
      if python3 "$VERIFY_SCRIPT" --proxy "" >>"$LOG_FILE" 2>&1; then
        REMOTE_ONLY="$(python3 -c 'import json; d=json.load(open("/tmp/x_bookmarks_coverage.json")); print(len(d.get("remote_only", [])))' 2>/dev/null || echo 0)"
        log "Post-rebuild coverage check: remote_only=$REMOTE_ONLY"
      fi
    fi
  else
    log "WARNING: Coverage check failed (non-fatal); continuing."
  fi
fi

# Step 4: Download local media (images, avatars, videos)
if [[ "$NO_MEDIA" -eq 0 ]]; then
  log "Step 4: Downloading local media assets (limit=$MEDIA_LIMIT)..."
  write_status "running" "正在下载新媒体资源…" "$BEFORE_COUNT" "$MID_COUNT" "$REMOTE_ONLY" ""
  (cd "$CLI_DIR" && node dist/cli.js fetch-media --limit "$MEDIA_LIMIT") >>"$LOG_FILE" 2>&1 || log "WARNING: fetch-media returned non-zero (non-fatal)."
fi

# Step 5: Pre-fetch uncached X Articles into persistent cache
if [[ "$NO_ARTICLES" -eq 0 && "$ARTICLE_LIMIT" -gt 0 ]]; then
  log "Step 5: Pre-fetching up to $ARTICLE_LIMIT uncached X Articles..."
  write_status "running" "正在缓存 X 长文…" "$BEFORE_COUNT" "$MID_COUNT" "$REMOTE_ONLY" ""
  (cd "$VIEWER_DIR" && npm run --silent prefetch:articles -- --limit "$ARTICLE_LIMIT") >>"$LOG_FILE" 2>&1 || log "WARNING: prefetch:articles had errors (non-fatal)."
fi

# Step 5b: Archive up to 15 external webpages into persistent Markdown cache
WEBPAGE_LIMIT="${WEBPAGE_LIMIT:-15}"
if [[ "$WEBPAGE_LIMIT" -gt 0 ]]; then
  log "Step 5b: Archiving up to $WEBPAGE_LIMIT external webpages..."
  write_status "running" "正在归档外部网页正文…" "$BEFORE_COUNT" "$MID_COUNT" "$REMOTE_ONLY" ""
  (cd "$VIEWER_DIR" && npm run --silent prefetch:webpages -- --limit "$WEBPAGE_LIMIT") >>"$LOG_FILE" 2>&1 || log "WARNING: prefetch:webpages had errors (non-fatal)."
fi

# Step 5c: Optional AI multimodal summary for newly synced bookmarks (opt-in via X_AUTO_SUMMARY=1)
if [[ "$AUTO_SUMMARY" == "1" && "$NO_SUMMARY" -eq 0 && "$SUMMARY_LIMIT" -gt 0 ]]; then
  log "Step 5c: Generating AI summaries for up to $SUMMARY_LIMIT uncached bookmarks..."
  write_status "running" "正在生成新增书签 AI 总结…" "$BEFORE_COUNT" "$MID_COUNT" "$REMOTE_ONLY" ""
  (cd "$VIEWER_DIR" && npm run --silent summarize:bookmarks -- --limit "$SUMMARY_LIMIT") >>"$LOG_FILE" 2>&1 || log "WARNING: summarize:bookmarks had errors (non-fatal)."
fi

AFTER_COUNT="$(wc -l < "$JSONL_FILE" | tr -d ' ')"
DELTA=$((AFTER_COUNT - BEFORE_COUNT))
FINISHED_AT="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"

# Step 6: Ping local viewer on VPS to trigger hot-reload & verify count
VIEWER_TOTAL="$(curl -s --max-time 5 http://127.0.0.1:8744/api/stats | python3 -c 'import sys,json; print(json.load(sys.stdin).get("total", -1))' 2>/dev/null || echo -1)"
log "Step 6: VPS viewer hot-reloaded total=$VIEWER_TOTAL (jsonl=$AFTER_COUNT, delta=$DELTA)"

write_status "ok" "同步成功 (+${DELTA})" "$BEFORE_COUNT" "$AFTER_COUNT" "$REMOTE_ONLY" "$FINISHED_AT"
log "========== VPS Autonomous Sync Complete =========="
