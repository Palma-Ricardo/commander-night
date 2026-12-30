#!/usr/bin/env bash
# The whole local stack: the XMage server, the bridge, and the table client's
# dev server.
#
#   scripts/stack.sh start [--test]   start whatever is not running, wait until healthy
#   scripts/stack.sh stop             stop what `start` started — and nothing else
#   scripts/stack.sh restart [--test] stop, then start
#   scripts/stack.sh status           what is listening, and who started it
#
# npm aliases: `npm run stack:start|stop|restart|status` for playing locally, and
# `npm run scenario:up|down|status` for the scenario harness (start --test).
#
# --test starts XMage with -Dxmage.testMode=true, which the scenario harness
# (docs/plans/2026-12-12-scenario-harness.md §6) and its specs need. Test mode
# turns off password checks and deck validation for the whole server — local
# development only. Without --test XMage runs as it does in production.
#
# `start` leaves an already-running piece alone and uses it, with one exception:
# an XMage in the wrong mode. If this script started it, it is restarted in the
# mode asked for (the bridge with it, since its sessions die with the server);
# if someone else did, `start` says so and stops.
#
# State lives in .stack/ (gitignored): one <name>.pid per process this script
# started (the process-group id, so the JVM behind `mvn` goes too) and one
# <name>.log.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STATE="$ROOT/.stack"
XMAGE_DIR="$ROOT/vendor/xmage-dist/xmage/mage-server"
XMAGE_JAVA="${XMAGE_JAVA:-$ROOT/vendor/xmage-dist/java/jre1.8.0_201/bin/java}"

listening() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }
table_up()  { curl -sf -o /dev/null http://localhost:5273; }   # vite binds ::1, so by name
bridge_up() { curl -sf -o /dev/null http://127.0.0.1:8484/healthz; }
testmode_xmage() { pgrep -f 'xmage\.testMode=true .*mage-server' > /dev/null; }
ours() { [ -f "$STATE/$1.pid" ] && kill -0 "$(cat "$STATE/$1.pid")" 2>/dev/null; }

# launch <name> <dir> <command...>: its own session, so `stop` can stop the whole group
launch() {
  local name="$1" dir="$2"; shift 2
  mkdir -p "$STATE"
  (cd "$dir" && exec setsid "$@" > "$STATE/$name.log" 2>&1 < /dev/null) &
  echo $! > "$STATE/$name.pid"
  echo "  $name: started (pid $!, log .stack/$name.log)"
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
  echo "  $name: not up after ${secs}s — see .stack/$name.log" >&2; return 1
}

stop_one() {   # stop_one <name>: only a process this script started
  local name="$1" f="$STATE/$1.pid"
  [ -f "$f" ] || return 1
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
}

start() {
  local test="$1" want="normal" have
  [ "$test" = 1 ] && want="test"

  if listening 17171; then
    have="normal"; testmode_xmage && have="test"
    if [ "$have" = "$want" ]; then
      echo "  xmage: already running ($have mode)"
    elif ours xmage; then
      echo "  xmage: running in $have mode — restarting it in $want mode"
      stop_one bridge || true
      stop_one xmage
    else
      echo "An XMage server is already on :17171 in $have mode, and this script did not start it." >&2
      echo "Stop that server and run this again." >&2
      exit 1
    fi
  fi
  if ! listening 17171; then
    [ -x "$XMAGE_JAVA" ] || { echo "no Java 8 at $XMAGE_JAVA (set XMAGE_JAVA)" >&2; exit 1; }
    local flags=(-Xmx2048m -Djava.awt.headless=true)
    [ "$test" = 1 ] && flags+=(-Dxmage.testMode=true)
    launch xmage "$XMAGE_DIR" "$XMAGE_JAVA" "${flags[@]}" \
      -jar "$(cd "$XMAGE_DIR" && ls lib/mage-server-*.jar | head -1)"
    wait_for xmage 180 listening 17171
  fi

  if bridge_up; then
    echo "  bridge: already running"
  else
    launch bridge "$ROOT/bridge" mvn -B -q -Prun compile exec:exec
    wait_for bridge 180 bridge_up
  fi

  if table_up; then
    echo "  table: already running"
  else
    launch table "$ROOT/table" npm run dev
    wait_for table 60 table_up
  fi

  if [ "$test" = 1 ]; then
    echo "ready: http://localhost:5273/?scenario=<name>   (scenarios/*.yaml)"
  else
    echo "ready: http://localhost:5273"
  fi
}

stop() {
  local any=0 name
  for name in table bridge xmage; do
    if stop_one "$name"; then any=1; fi
  done
  [ "$any" = 1 ] || echo "  nothing here was started by this script"
  # a run cut short between writing init.txt and the cheat would leave it behind
  local init="$XMAGE_DIR/config/init.txt"
  if [ -f "$init" ] && head -1 "$init" | grep -q 'commander-night scenario harness'; then rm -f "$init"; fi
}

status() {
  local name port
  for name in xmage bridge table; do
    case "$name" in xmage) port=17171 ;; bridge) port=8484 ;; table) port=5273 ;; esac
    local up=no owner="not started by this script"
    case "$name" in table) table_up && up=yes ;; *) listening "$port" && up=yes ;; esac
    ours "$name" && owner="started by this script"
    if [ "$up" = yes ] && [ "$name" = xmage ]; then
      local mode="normal mode"; testmode_xmage && mode="test mode"
      echo "  $name: up on :$port ($mode, $owner)"
    elif [ "$up" = yes ]; then
      echo "  $name: up on :$port ($owner)"
    else
      echo "  $name: down"
    fi
  done
}

cmd="${1:-}"; shift || true
test=0
for arg in "$@"; do
  case "$arg" in
    --test) test=1 ;;
    *) echo "unknown option: $arg" >&2; exit 2 ;;
  esac
done

case "$cmd" in
  start) start "$test" ;;
  stop) stop ;;
  restart) stop; start "$test" ;;
  status) status ;;
  *) echo "usage: stack.sh start [--test] | stop | restart [--test] | status" >&2; exit 2 ;;
esac
