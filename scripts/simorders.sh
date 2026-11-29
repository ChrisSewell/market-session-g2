#!/usr/bin/env bash
# Limit / stop / open-orders flow against the fake IBKR gateway. Usage: simorders.sh <outdir>
set -u
OUT=$1; B=http://127.0.0.1:9898
mkdir -p "$OUT"
cd "$(dirname "$0")/.."
pkill -f evenhub-simulator 2>/dev/null; sleep 1
(xvfb-run -a node node_modules/@evenrealities/evenhub-simulator/bin/index.js "http://127.0.0.1:5173/?broker=ibkr" --automation-port 9898 > "$OUT/sim.log" 2>&1 &)
for i in $(seq 1 30); do curl -s $B/api/ping >/dev/null && break; sleep 1; done; sleep 8
shot(){ curl -s $B/api/screenshot/glasses -o "$OUT/$1.png"; }
inp(){ curl -s -X POST $B/api/input -H 'Content-Type: application/json' -d "{\"action\":\"$1\"}" >/dev/null; sleep ${2:-1.5}; }
shot 01-home
inp click; inp click; shot 02-detail
inp click; shot 03-actions
inp down; inp down; inp down; inp click; shot 04-protect
inp click 0.5; sleep 2; shot 05-confirm-stop
sleep 1; inp click 4; shot 06-reply; sleep 1.5; inp click 4; shot 06b-result-stop
inp click; inp click; shot 07-actions-orders
inp down; inp down; inp down; inp click; shot 08-orders
inp click; shot 09-ask
inp click 3; shot 10-cancelled
inp click; inp down; inp click; shot 11-sell-size
inp click; shot 12-terms
inp down; inp click 0.5; sleep 2; shot 13-confirm-limit
sleep 1; inp click 4; shot 14-result-limit
inp click; inp click; inp down; inp down; inp down; inp click; shot 15-orders-limit
curl -s "$B/api/console" | python3 -c "import json,sys;d=json.load(sys.stdin);[print(e.get('level'),str(e.get('message'))[:200]) for e in d['entries'] if e.get('level') in ('error','warn')]"
