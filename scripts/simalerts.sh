#!/usr/bin/env bash
# Price alert, move alert and stop-fill alert against the fake IBKR gateway. Usage: simalerts.sh <outdir>
set -u
OUT=$1; B=http://127.0.0.1:9898; G=http://127.0.0.1:5001
mkdir -p "$OUT"
cd "$(dirname "$0")/.."
pkill -f evenhub-simulator 2>/dev/null; sleep 1
(xvfb-run -a node node_modules/@evenrealities/evenhub-simulator/bin/index.js "http://127.0.0.1:5173/?broker=ibkr" --automation-port 9898 > "$OUT/sim.log" 2>&1 &)
for i in $(seq 1 30); do curl -s $B/api/ping >/dev/null && break; sleep 1; done; sleep 8
shot(){ curl -s $B/api/screenshot/glasses -o "$OUT/$1.png"; }
inp(){ curl -s -X POST $B/api/input -H 'Content-Type: application/json' -d "{\"action\":\"$1\"}" >/dev/null; sleep ${2:-1.5}; }
inp click; inp click; inp click; shot 01-actions
inp down; inp down; inp down; inp down; inp click; shot 02-alert-menu
inp click; shot 03-alert-set
inp click; inp down; inp down; inp down; inp click; shot 04-protect
inp click 0.5; sleep 2; inp click 4; sleep 1.5; inp click 4; shot 05-stop-working
inp click; shot 06-detail
curl -s -X POST "$G/dev/price?conid=4815747&last=136"; echo
sleep 12; shot 07-alert-price
inp double_click; shot 08-alert-move
inp double_click; shot 09-back-detail
curl -s -X POST "$G/dev/price?conid=4815747&last=120"; echo
sleep 12; shot 10-alert-fill
inp click; shot 11-open-detail
curl -s "$B/api/console" | python3 -c "import json,sys;d=json.load(sys.stdin);[print(e.get('level'),str(e.get('message'))[:200]) for e in d['entries'] if e.get('level') in ('error','warn')]"
