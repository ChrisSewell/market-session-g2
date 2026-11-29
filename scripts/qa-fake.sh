#!/usr/bin/env bash
# Connection, account-state and failure scenarios (docs/SCENARIOS.md, rows marked F) against
# the stand-in gateway. Needs: IBKR_GATEWAY_URL=http://127.0.0.1:5001 npx vite (on :5173).
# Usage: qa-fake.sh <outdir>
set -u
OUT=$1; B=http://127.0.0.1:9898; G=http://127.0.0.1:5001
mkdir -p "$OUT"
cd "$(dirname "$0")/.."
shot(){ curl -s $B/api/screenshot/glasses -o "$OUT/$1.png"; curl -s $B/api/screenshot/webview -o "$OUT/$1-phone.png"; }
inp(){ curl -s -X POST $B/api/input -H 'Content-Type: application/json' -d "{\"action\":\"$1\"}" >/dev/null; sleep ${2:-1.5}; }
gw(){ pkill -f fake-gateway 2>/dev/null; sleep 0.5; [ "${1:-}" = off ] && return; (npx tsx dev/fake-gateway.mts "$@" > "$OUT/gw.log" 2>&1 &); sleep 2; }
sim(){ pkill -f evenhub-simulator 2>/dev/null; sleep 1
  (xvfb-run -a node node_modules/@evenrealities/evenhub-simulator/bin/index.js "http://127.0.0.1:5173/?broker=ibkr" --automation-port 9898 > "$OUT/sim.log" 2>&1 &)
  for i in $(seq 1 30); do curl -s $B/api/ping >/dev/null && break; sleep 1; done; sleep ${1:-8}; }
fault(){ curl -s -X POST "$G/dev/fault?kind=$1" >/dev/null; }
errs(){ curl -s "$B/api/console" | python3 -c "import json,sys;d=json.load(sys.stdin);[print('  $1',e.get('level'),str(e.get('message'))[:160]) for e in d['entries'] if e.get('level') in ('error','warn')]"; }
sell25(){ inp click; inp click; inp click; inp down; inp click; inp click; inp click 0.5; sleep 3; }

echo C1 gateway not running; gw off; sim; shot C1-no-gateway
echo C2 not logged in; gw --logged-out; sleep 5; shot C2-logged-out
curl -s -X POST $G/dev/login >/dev/null; sleep 8; shot C2b-after-login; errs C1-2
echo C3 logged out mid-session; curl -s -X POST $G/dev/logout >/dev/null; sleep 14; shot C3-logged-out
curl -s -X POST $G/dev/login >/dev/null; sleep 14; shot C3b-back; errs C3
echo C4 live account; gw --live-account; sim; shot C4-live; errs C4
echo C5 empty account; gw; fault empty; sim; shot C5-home; inp click; shot C5-positions; inp click; inp click; shot C5-actions; errs C5
echo C6 one failed refresh; gw; sim; fault fail; sleep 12; shot C6-after-fail; fault slow; sleep 14; shot C6-slow; fault none; errs C6
echo T15 reject on place; gw; sim; fault reject; sell25; shot T15-confirm; inp click 5; shot T15-result; errs T15
echo T16 long whatif error; gw; sim; fault longerror; sell25; shot T16-long; errs T16
echo T16b short whatif error; fault whatif; inp click; inp click; inp down; inp click; inp click; inp click 0.5; sleep 3; shot T16b-short; errs T16b
echo T13 IBKR question; gw; sim; fault none; inp click; inp click; inp click; inp down; inp click; inp down; inp down; inp click; inp click 0.5; sleep 3; shot T13-confirm; inp click 5; shot T13-asks; inp click 5; shot T13-result; errs T13
gw off; pkill -f evenhub-simulator
