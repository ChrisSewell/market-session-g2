#!/usr/bin/env bash
# Drive the headless simulator through the whole flow and save screenshots.
# Usage: scripts/simflow.sh <outdir> [demo]
set -u
OUT=${1:-/tmp/shots}; DEMO=${2:-mixed}; B=http://127.0.0.1:9898
mkdir -p "$OUT"; rm -f "$OUT"/*.png
pkill -f evenhub-simulator 2>/dev/null; sleep 1
(xvfb-run -a node node_modules/@evenrealities/evenhub-simulator/bin/index.js "http://127.0.0.1:5173/?demo=$DEMO" --automation-port 9898 > /tmp/claude-0/sim.log 2>&1 &)
for i in $(seq 1 30); do curl -s $B/api/ping >/dev/null && break; sleep 1; done; sleep 5
shot(){ curl -s $B/api/screenshot/glasses -o "$OUT/$1.png"; }
inp(){ curl -s -X POST $B/api/input -H 'Content-Type: application/json' -d "{\"action\":\"$1\"}" >/dev/null; sleep ${2:-1.5}; }
shot 01-home
inp click; shot 02-positions
inp down; inp down; shot 03-cursor
inp down; inp down; inp down; shot 04-page2
inp up; inp up; inp up; inp up; inp up; shot 05-top
inp click 3; shot 06-detail
inp down 3; shot 07-detail-next
inp click; shot 08-actions
inp click 3; shot 09-why
inp click 3; inp click; inp down; shot 10-actions-sell
inp click 0.6; shot 11-confirm-unarmed
inp click 0.4; shot 12-early-press-ignored
sleep 1.6; shot 13-confirm-armed
inp click 2.5; shot 14-result
inp click 2; shot 15-detail-after
inp click; inp down; inp click 1; inp double_click 2; shot 16-cancelled-toast
inp click; inp down; inp click 1; sleep 16; shot 17-timed-out
inp double_click; shot 18-positions-back
inp double_click; shot 19-home-back
inp double_click 2; shot 20-exit
curl -s "$B/api/console" | python3 -c "import json,sys;d=json.load(sys.stdin);[print(e.get('level'),str(e.get('message'))[:160]) for e in d['entries'] if e.get('level') in ('error','warn') or 'shutDown' in str(e.get('message'))]"
