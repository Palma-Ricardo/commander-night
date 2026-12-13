#!/usr/bin/env bash
# The scenario harness's local stack (docs/plans/2026-12-12-scenario-harness.md §6):
# XMage in test mode, the bridge, and the table client's dev server.
#
#   npm run scenario:up        start whatever is not already running, wait until healthy
#   npm run scenario:down      stop what `up` started — and nothing else
#   npm run scenario:status    what is listening, and who started it
#
# `up` leaves an already-running bridge or dev server alone and uses it. It will
# not use an already-running XMage that lacks -Dxmage.testMode=true: scenarios
# cannot work against it, so it says so and stops. Test mode turns off password
# checks and deck validation for the whole server — local development only.
#
# State lives in .scenario-stack/ (gitignored): one <name>.pid per process this
# script started (the process-group id, so the JVM behind `mvn` goes too) and
# one <name>.log.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STATE="$ROOT/.scenario-stack"
XMAGE_DIR="$ROOT/vendor/xmage-dist/xmage/mage-server"
XMAGE_JAVA="${XMAGE_JAVA:-$ROOT/vendor/xmage-dist/java/jre1.8.0_201/bin/java}"

listening() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }
table_up()  { curl -sf -o /dev/null http://localhost:5273; }   # vite binds ::1, so by name
bridge_up() { curl -sf -o /dev/null http://127.0.0.1:8484/healthz; }
testmode_xmage() { pgrep -f 'xmage\.testMode=true .*mage-server' > /dev/null; }

# start <name> <dir> <command...>: its own session, so `down` can stop the whole group
start() {
  local name="$1" dir="$2"; shift 2
  mkdir -p "$STATE"
  (cd "$dir" && exec setsid "$@" > "$STATE/$name.log" 2>&1 < /dev/null) &
  echo $! > "$STATE/$name.pid"
  echo "  $name: started (pid $!, log .scenario-stack/$name.log)"
}

wait_for() {   # wait_for <name> <seconds> <check...>
  local name="$1" secs="$2"; shift 2
  for _ in $(seq 1 "$secs"); do
    if "$@"; then return 0; fi
    if [ -f "$STATE/$name.pid" ] && ! kill -0 "$(cat "$STATE/$name.pid")" 2>/dev/null; then
      echo "  $name: exited during startup — last lines of its log:" >&2
      tail -15 "$STATE/$name.log" >&2; return 1
    fi
    sleep 1
  done
  echo "  $name: not up after ${secs}s — see .scenario-stack/$name.log" >&2; return 1
}

up() {
  if listening 17171; then
    if ! testmode_xmage; then
      echo "An XMage server is already on :17171 without -Dxmage.testMode=true." >&2
      echo "Scenarios need test mode: stop that server and run this again." >&2
      exit 1
    fi
    echo "  xmage: already running in test mode"
  else
    [ -x "$XMAGE_JAVA" ] || { echo "no Java 8 at $XMAGE_JAVA (set XMAGE_JAVA)" >&2; exit 1; }
    start xmage "$XMAGE_DIR" "$XMAGE_JAVA" -Xmx2048m -Djava.awt.headless=true \
      -Dxmage.testMode=true -jar "$(cd "$XMAGE_DIR" && ls lib/mage-server-*.jar | head -1)"
    wait_for xmage 180 listening 17171
  fi

  if bridge_up; then
    echo "  bridge: already running (scenarios work only if its config has scenarios.enabled)"
  else
    start bridge "$ROOT/bridge" mvn -B -q -Prun compile exec:exec
    wait_for bridge 180 bridge_up
  fi

  if table_up; then
    echo "  table: already running"
  else
    start table "$ROOT/table" npm run dev
    wait_for table 60 table_up
  fi

  echo "ready: http://localhost:5273/?scenario=<name>   (scenarios/*.yaml)"
}

down() {
  local any=0
  for name in table bridge xmage; do
    local f="$STATE/$name.pid"
    [ -f "$f" ] || continue
    any=1
    local pid; pid="$(cat "$f")"
    if kill -0 "$pid" 2>/dev/null; then
      kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
      for _ in $(seq 1 20); do kill -0 "$pid" 2>/dev/null || break; sleep 0.5; done
      kill -KILL -- "-$pid" 2>/dev/null || true
      echo "  $name: stopped"
    else
      echo "  $name: was not running"
    fi
    rm -f "$f"
  done
  [ "$any" = 1 ] || echo "  nothing here was started by scenario:up"
  # a run cut short between writing init.txt and the cheat would leave it behind
  local init="$XMAGE_DIR/config/init.txt"
  if [ -f "$init" ] && head -1 "$init" | grep -q 'commander-night scenario harness'; then rm -f "$init"; fi
}

status() {
  local name port
  for name in xmage bridge table; do
    case "$name" in xmage) port=17171 ;; bridge) port=8484 ;; table) port=5273 ;; esac
    local up=no owner="not ours"
    case "$name" in table) table_up && up=yes ;; *) listening "$port" && up=yes ;; esac
    [ -f "$STATE/$name.pid" ] && kill -0 "$(cat "$STATE/$name.pid")" 2>/dev/null && owner="started by scenario:up"
    [ "$up" = yes ] && echo "  $name: up on :$port ($owner)" || echo "  $name: down"
  done
  if listening 17171 && ! testmode_xmage; then echo "  xmage is NOT in test mode"; fi
}

case "${1:-}" in
  up) up ;; down) down ;; status) status ;;
  *) echo "usage: scenario-stack.sh up|down|status" >&2; exit 2 ;;
esac
