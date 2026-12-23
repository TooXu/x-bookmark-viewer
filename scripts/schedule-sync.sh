#!/usr/bin/env bash
# Manage macOS launchd scheduled auto-sync for X Bookmarks.
#
# Usage:
#   schedule-sync.sh install [HH:MM]   Install/update daily auto-sync (default 09:30)
#   schedule-sync.sh status            Show LaunchAgent status & recent sync logs
#   schedule-sync.sh run-now           Trigger scheduled job immediately via launchctl
#   schedule-sync.sh uninstall         Disable and remove the LaunchAgent

set -euo pipefail

LABEL="${X_SYNC_LABEL:-com.x-bookmarks.sync}"
PLIST="$HOME/Library/LaunchAgents/${LABEL}.plist"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT_PATH="${SCRIPT_DIR}/sync-bookmarks.sh"
DATA_DIR="$HOME/.fieldtheory/bookmarks"
STDOUT_LOG="$DATA_DIR/sync-launchd.log"
STDERR_LOG="$DATA_DIR/sync-launchd.err.log"
SYNC_LOG="$DATA_DIR/sync.log"
GUI_DOMAIN="gui/$(id -u)"

cmd="${1:-status}"

install_agent() {
  local hhmm="${1:-09:30}"
  if [[ ! "$hhmm" =~ ^([0-1]?[0-9]|2[0-3]):([0-5][0-9])$ ]]; then
    echo "Invalid time format '$hhmm'. Expected HH:MM (24-hour, e.g. 09:30 or 21:00)." >&2
    exit 2
  fi
  local hour="${BASH_REMATCH[1]#0}"
  local minute="${BASH_REMATCH[2]#0}"
  [[ -z "$hour" ]] && hour=0
  [[ -z "$minute" ]] && minute=0

  mkdir -p "$HOME/Library/LaunchAgents" "$DATA_DIR"
  chmod +x "$SCRIPT_PATH"

  # Unload existing job if present
  launchctl bootout "$GUI_DOMAIN/$LABEL" >/dev/null 2>&1 || true

  cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>${LABEL}</string>
	<key>ProgramArguments</key>
	<array>
		<string>/bin/bash</string>
		<string>${SCRIPT_PATH}</string>
		<string>--article-limit</string>
		<string>10</string>
	</array>
	<key>StartCalendarInterval</key>
	<dict>
		<key>Hour</key>
		<integer>${hour}</integer>
		<key>Minute</key>
		<integer>${minute}</integer>
	</dict>
	<key>RunAtLoad</key>
	<false/>
	<key>StandardOutPath</key>
	<string>${STDOUT_LOG}</string>
	<key>StandardErrorPath</key>
	<string>${STDERR_LOG}</string>
</dict>
</plist>
EOF

  plutil -lint "$PLIST" >/dev/null
  launchctl bootstrap "$GUI_DOMAIN" "$PLIST"
  echo "Installed & loaded $LABEL (daily at $(printf '%02d:%02d' "$hour" "$minute"))."
  echo "Plist: $PLIST"
}

show_status() {
  if [[ ! -f "$PLIST" ]]; then
    echo "Status: NOT installed ($PLIST does not exist)."
    return 0
  fi
  echo "Plist: $PLIST"
  plutil -p "$PLIST" | grep -E "Label|Hour|Minute" || true
  echo "--- launchctl ---"
  if launchctl print "$GUI_DOMAIN/$LABEL" 2>/dev/null | grep -E "state =|last exit code =|runs =|active count =" ; then
    true
  else
    echo "Not currently loaded in $GUI_DOMAIN."
  fi
  if [[ -f "$SYNC_LOG" ]]; then
    echo "--- recent sync.log ---"
    tail -n 12 "$SYNC_LOG"
  fi
}

run_now() {
  if [[ ! -f "$PLIST" ]]; then
    echo "LaunchAgent not installed. Run: $0 install" >&2
    exit 1
  fi
  launchctl kickstart -k "$GUI_DOMAIN/$LABEL"
  echo "Triggered $LABEL via launchctl kickstart. Follow logs with: tail -f $SYNC_LOG"
}

uninstall_agent() {
  launchctl bootout "$GUI_DOMAIN/$LABEL" >/dev/null 2>&1 || true
  rm -f "$PLIST"
  echo "Unloaded and removed $LABEL."
}

case "$cmd" in
  install) install_agent "${2:-09:30}" ;;
  status) show_status ;;
  run-now) run_now ;;
  uninstall) uninstall_agent ;;
  *)
    echo "Usage: $0 {install [HH:MM]|status|run-now|uninstall}" >&2
    exit 2
    ;;
esac
