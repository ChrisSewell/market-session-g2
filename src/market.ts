// US equity market phase from the wall clock (regular session 9:30–16:00 ET, pre 4:00,
// post until 20:00), with the NYSE holiday and early-close (13:00, post until 17:00)
// calendar for 2026–2027. Used by the demo and by the IBKR broker.

import type { Market, MarketPhase } from './model'

const ET = 'America/New_York'

interface EtParts {
  y: number
  mo: number
  d: number
  h: number
  mi: number
  s: number
  wd: number
}

function etParts(ms: number): EtParts {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: ET,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
    weekday: 'short',
    hourCycle: 'h23',
  })
  const p: Record<string, string> = {}
  for (const x of f.formatToParts(new Date(ms))) p[x.type] = x.value
  const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday)
  return { y: +p.year, mo: +p.month, d: +p.day, h: +p.hour % 24, mi: +p.minute, s: +p.second, wd }
}

/** NYSE full-day closures (ET dates). */
export const HOLIDAYS = new Set([
  '2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25', '2026-06-19', '2026-07-03',
  '2026-09-07', '2026-11-26', '2026-12-25',
  '2027-01-01', '2027-01-18', '2027-02-15', '2027-03-26', '2027-05-31', '2027-06-18', '2027-07-05',
  '2027-09-06', '2027-11-25', '2027-12-24',
])
/** NYSE 1:00 PM early closes. */
export const EARLY_CLOSES = new Set(['2026-11-27', '2026-12-24', '2027-11-26'])

const key = (p: EtParts) => `${p.y}-${String(p.mo).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`
const tradingDay = (p: EtParts) => p.wd >= 1 && p.wd <= 5 && !HOLIDAYS.has(key(p))

const PRE = 4 * 60
const OPEN = 9 * 60 + 30
const CLOSE_FULL = 16 * 60
const POST_END_FULL = 20 * 60

export function marketAt(ms: number): Market {
  const p = etParts(ms)
  const minute = p.h * 60 + p.mi + p.s / 60
  const weekday = tradingDay(p)
  const early = EARLY_CLOSES.has(key(p))
  const CLOSE = early ? 13 * 60 : CLOSE_FULL
  const POST_END = early ? 17 * 60 : POST_END_FULL
  const at = (dayOffset: number, min: number) => ms + ((dayOffset * 1440 + min - minute) * 60_000)

  let phase: MarketPhase
  let next: number
  if (weekday && minute >= PRE && minute < OPEN) {
    phase = 'pre'
    next = at(0, OPEN)
  } else if (weekday && minute >= OPEN && minute < CLOSE) {
    phase = 'open'
    next = at(0, CLOSE)
  } else if (weekday && minute >= CLOSE && minute < POST_END) {
    phase = 'post'
    next = at(0, POST_END)
  } else {
    phase = 'closed'
    // Next trading day's 4:00 ET pre-market (noon of each candidate day avoids DST edges).
    let offset = weekday && minute < PRE ? 0 : 1
    while (offset < 10 && !tradingDay(etParts(at(offset, 12 * 60)))) offset++
    next = at(offset, PRE)
  }
  return { phase, nextChangeAt: Math.round(next) }
}

/** The most recent regular-session close at or before `ms` (what "prev close" quotes refer to). */
export function lastCloseAt(ms: number): number {
  const now = etParts(ms)
  const midnight = ms - ((now.h * 60 + now.mi) * 60 + now.s) * 1000
  for (let back = 0; back < 12; back++) {
    const dayStart = midnight - back * 86_400_000
    const p = etParts(dayStart + 12 * 3_600_000)
    if (!tradingDay(p)) continue
    const close = dayStart + (EARLY_CLOSES.has(key(p)) ? 13 * 60 : CLOSE_FULL) * 60_000
    if (close <= ms) return close
  }
  return ms - 86_400_000
}

/**
 * Where "today" starts for day P&L: the last regular close, but never before midnight ET of
 * today. That matches IBKR's own day P&L: Wednesday-night trades count on Wednesday night,
 * and no longer on Friday after the Thursday holiday.
 */
export function dayStartAt(ms: number): number {
  const p = etParts(ms)
  const midnight = ms - ((p.h * 60 + p.mi) * 60 + p.s) * 1000
  return Math.max(lastCloseAt(ms), midnight)
}

export const PHASE_LABEL: Record<MarketPhase, string> = {
  pre: 'Pre-market',
  open: 'Open',
  post: 'After hours',
  closed: 'Closed',
  always: '24/7',
}
