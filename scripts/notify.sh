#!/usr/bin/env bash
# notify.sh — cc-notify-vscode hook script for bash/zsh
# Writes a notification file for the VS Code extension to pick up.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NOTIFY_DIR="$(dirname "$SCRIPT_DIR")/notifications"

# Parse --event argument
event=""
while [ $# -gt 0 ]; do
  case "$1" in
    --event)
      event="${2:-}"
      shift 2 || true
      ;;
    --help|-h)
      echo "Usage: notify.sh [--event stop|permission|notification]" >&2
      exit 0
      ;;
    *)
      shift
      ;;
  esac
done

# Read stdin (Claude Code hook payload)
stdin_data=""
if [ ! -t 0 ]; then
  stdin_data=$(cat 2>/dev/null || true)
fi

# Determine actual event from stdin payload
actual_event=""
if [ -n "$stdin_data" ]; then
  actual_event=$(echo "$stdin_data" | python3 -c "
import sys, json
try:
    d = json.load(sys.stdin)
    print(d.get('hook_event_name', ''))
except Exception:
    print('')
" 2>/dev/null || echo "")
fi

if [ -z "$actual_event" ]; then
  actual_event="$event"
fi

# Build message based on event
message=""
case "$actual_event" in
  Stop)
    message="Task completed, waiting for your input"
    ;;
  PermissionRequest)
    tool_name=""
    if [ -n "$stdin_data" ]; then
      tool_name=$(echo "$stdin_data" | python3 -c "
import sys, json
try:
    d = json.load(sys.stdin)
    print(d.get('tool_name', ''))
except Exception:
    print('')
" 2>/dev/null || echo "")
    fi
    message="Approval needed: ${tool_name:-action}"
    ;;
  Notification)
    if [ -n "$stdin_data" ]; then
      message=$(echo "$stdin_data" | python3 -c "
import sys, json
try:
    d = json.load(sys.stdin)
    print(d.get('message', d.get('content', '')))
except Exception:
    print('')
" 2>/dev/null || echo "")
    fi
    message="${message:-Claude Code notification}"
    ;;
  stop)
    message="Task completed, waiting for your input"
    ;;
  permission)
    message="Approval needed"
    ;;
  notification)
    message="Claude Code needs your attention"
    ;;
  *)
    message="Claude Code needs your attention"
    ;;
esac

# Ensure notify directory exists
mkdir -p "$NOTIFY_DIR"

# Generate a unique filename
if command -v uuidgen &>/dev/null; then
  unique_id="$(uuidgen | tr -d '-')"
else
  unique_id="$$-$(date +%s)-$RANDOM"
fi

filename="${NOTIFY_DIR}/$(date +%s)-${unique_id}.json"

# Write notification file
cat > "$filename" <<JSONEOF
{
  "event": "$actual_event",
  "message": "$message",
  "timestamp": $(date +%s)
}
JSONEOF
