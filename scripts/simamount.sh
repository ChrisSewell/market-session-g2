#!/usr/bin/env bash
# Simulator walk-through of the sell-size menu, digit picker and voice amount.
set -u
OUT=${1:-/tmp/shots}; B=http://127.0.0.1:9898
mkdir -p "$OUT"; rm -f "$OUT"/*.png
pkill -f evenhub-simulator 2>/dev/null; sleep 1
(xvfb-run -a node node_modules/@evenrealities/evenhub-simulator/bin/index.js "http://127.0.0.1:5173/?demo=mixed${QS:-}" --automation-port 9898 > /tmp/claude-0/sim.log 2>&1 &)
for i in $(seq 1 30); do curl -s $B/api/ping >/dev/null && break; sleep 1; done; sleep 5
shot(){ curl -s $B/api/screenshot/glasses -o "$OUT/$1.png"; }
inp(){ curl -s -X POST $B/api/input -H 'Content-Type: application/json' -d "{\"action\":\"$1\"}" >/dev/null; sleep ${2:-1.2}; }
inp click; inp click 2.5            # positions → NVDA detail
inp click; shot 01-actions          # Why / Sell / Buy
inp down; inp click; shot 02-sell-menu
inp down; inp down; inp down; inp down; shot 03-custom-row
inp click; shot 04-picker
inp up; shot 05-hundreds-1
inp click; inp down; inp down; inp down; inp down; inp down; shot 06-tens
inp click; inp up; inp up; shot 07-ones
inp double_click; shot 08-back-a-digit
inp click; inp click 1.5; shot 09-confirm
inp double_click 2; shot 10-cancelled
inp click; inp down; inp down; inp down; shot 11-voice-row
inp click 0.8; shot 12-listening
sleep 4; shot 13-voice-confirm
inp double_click 2
inp click; inp down; inp down; inp click; shot 14-buy-menu
curl -s "$B/api/console" | python3 -c "import json,sys;d=json.load(sys.stdin);[print(e.get('level'),str(e.get('message'))[:160]) for e in d['entries'] if e.get('level') in ('error','warn') or 'g2f' in str(e.get('message'))]"
