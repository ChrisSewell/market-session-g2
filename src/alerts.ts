// Alerts: things worth interrupting a glance for, worked out on each refresh.
//   - price alerts the user set ("tell me if NVDA gets to $135")
//   - big moves today on a holding (3 % and 5 %, once each per day), with no setup
//   - a working limit or stop that filled
// Pure logic; the controller decides when to show them (never over an order in progress).

import { dayChangePct, type OpenOrder, type Session } from './model'
import { roundPrice } from './safety'

export interface PriceRule {
  id: string
  conid: number
  symbol: string
  dir: 'above' | 'below'
  price: number
}

export interface Alert {
  conid: number
  /** One line: "NVDA crossed $135.14". */
  title: string
  /** Second line: "Now $135.30 · ▲ 6.0% today". */
  detail: string
}

export const MOVE_LEVELS = [0.03, 0.05]

/** Preset price alerts around the last price: ±3 % and ±5 %. */
export function alertOptions(last: number): { dir: 'above' | 'below'; price: number; pct: number }[] {
  return [3, 5].flatMap((pct) => [
    { dir: 'above' as const, price: roundPrice(last * (1 + pct / 100)), pct },
    { dir: 'below' as const, price: roundPrice(last * (1 - pct / 100)), pct },
  ])
}

const fmt = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: n < 1 ? 4 : 2, maximumFractionDigits: n < 1 ? 4 : 2 })}`
const pct = (f: number) => `${f >= 0 ? '▲' : '▼'} ${Math.abs(f * 100).toFixed(1)}%`
const day = (t: number) => new Date(t).toLocaleDateString('en-CA', { timeZone: 'America/New_York' })

export interface AlertState {
  rules: PriceRule[]
  /** Keys of move alerts already shown: "2026-11-25:4815747:0.03:up". */
  seen: string[]
}

/**
 * Compare a fresh session with the previous one. Returns the alerts to show and the new
 * state (fired price rules are removed; move alerts are remembered for the day).
 * `quiet` marks today's existing moves as seen without alerting (first load).
 */
export function evaluate(prev: Session | null, next: Session, state: AlertState, quiet = false): { alerts: Alert[]; state: AlertState } {
  const alerts: Alert[] = []
  const today = day(next.asOf)
  const seen = new Set(state.seen.filter((k) => k.startsWith(today)))
  const rules: PriceRule[] = []
  for (const r of state.rules) {
    const p = next.positions.find((x) => x.conid === r.conid)
    const hit = p && (r.dir === 'above' ? p.last >= r.price : p.last <= r.price)
    if (!hit) {
      rules.push(r)
      continue
    }
    alerts.push({ conid: r.conid, title: `${r.symbol} ${r.dir === 'above' ? 'rose to' : 'fell to'} ${fmt(r.price)}`, detail: `Now ${fmt(p.last)}  ·  ${pct(dayChangePct(p))} today` })
  }
  for (const p of next.positions.filter((x) => x.qty > 0)) {
    const ch = dayChangePct(p)
    const key = (lvl: number) => `${today}:${p.conid}:${lvl}:${ch >= 0 ? 'up' : 'down'}`
    const fresh = MOVE_LEVELS.filter((lvl) => Math.abs(ch) >= lvl && !seen.has(key(lvl)))
    for (const lvl of fresh) seen.add(key(lvl))
    // One card per stock per refresh, however many levels it just crossed.
    if (fresh.length && !quiet && !alerts.some((a) => a.conid === p.conid))
      alerts.push({ conid: p.conid, title: `${p.symbol} is ${ch >= 0 ? 'up' : 'down'} ${Math.abs(ch * 100).toFixed(1)}% today`, detail: `Now ${fmt(p.last)}` })
  }
  if (prev && !quiet) alerts.push(...filled(prev, next))
  return { alerts, state: { rules, seen: [...seen] } }
}

/** A working order that left the list while the holding changed: it filled. */
function filled(prev: Session, next: Session): Alert[] {
  const out: Alert[] = []
  const gone = (prev.orders ?? []).filter((o) => !(next.orders ?? []).some((x) => x.orderId === o.orderId))
  for (const o of gone) {
    const before = prev.positions.find((x) => x.conid === o.conid)?.qty ?? 0
    const after = next.positions.find((x) => x.conid === o.conid)?.qty ?? 0
    if (before === after) continue // cancelled, not filled
    out.push({ conid: o.conid, title: `${label(o)} filled`, detail: `${o.side === 'SELL' ? 'Sold' : 'Bought'} ${Math.abs(after - before)} ${o.symbol}  ·  you hold ${after}` })
  }
  return out
}

const label = (o: OpenOrder) => `${o.symbol} ${o.type === 'STP' ? 'stop' : 'limit'} ${o.side.toLowerCase()} ${fmt(o.price ?? 0)}`

// ---- persistence (per device; the rules are tiny) ----

const KEY = 'ms.alerts.v1'

export function loadState(): AlertState {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? '') as AlertState
    if (Array.isArray(s.rules) && Array.isArray(s.seen)) return s
  } catch {
    /* empty or blocked storage */
  }
  return { rules: [], seen: [] }
}

export function saveState(s: AlertState): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s))
  } catch {
    /* storage blocked: alerts last for this session only */
  }
}
