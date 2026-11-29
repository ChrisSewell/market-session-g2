// Demo portfolio + a deterministic price simulator, so the whole app runs with no
// broker account. `?demo=` picks a scenario; prices random-walk every tick so the live
// update path (textContainerUpgrade) is exercised exactly as it would be live.

import type { OpenOrder, OrderRequest, Position, Session } from './model'
import { marketAt } from './market'

export type DemoScenario = 'green' | 'red' | 'mixed' | 'closed' | 'empty'

interface Seed {
  conid: number
  symbol: string
  name: string
  qty: number
  avgCost: number
  prevClose: number
  /** Today's drift as a fraction (the scenario's story for this name). */
  drift: number
}

const BASE: Seed[] = [
  { conid: 4815747, symbol: 'NVDA', name: 'NVIDIA', qty: 120, avgCost: 96.4, prevClose: 127.6, drift: -0.041 },
  { conid: 265598, symbol: 'AAPL', name: 'Apple', qty: 80, avgCost: 171.2, prevClose: 228.1, drift: 0.012 },
  { conid: 272093, symbol: 'MSFT', name: 'Microsoft', qty: 40, avgCost: 338.5, prevClose: 431.9, drift: 0.006 },
  { conid: 3691937, symbol: 'AMZN', name: 'Amazon', qty: 60, avgCost: 142.8, prevClose: 201.3, drift: 0.018 },
  { conid: 76792991, symbol: 'TSLA', name: 'Tesla', qty: 25, avgCost: 244.0, prevClose: 252.7, drift: 0.034 },
  { conid: 756733, symbol: 'SPY', name: 'SPDR S&P 500 ETF', qty: 30, avgCost: 489.1, prevClose: 588.4, drift: 0.004 },
  { conid: 107113386, symbol: 'META', name: 'Meta Platforms', qty: 18, avgCost: 402.6, prevClose: 571.2, drift: -0.009 },
  { conid: 208813719, symbol: 'GOOGL', name: 'Alphabet', qty: 50, avgCost: 139.9, prevClose: 168.4, drift: 0.002 },
]

const SCENARIO_DRIFT: Record<DemoScenario, (d: number) => number> = {
  mixed: (d) => d,
  green: (d) => Math.abs(d) + 0.006,
  red: (d) => -Math.abs(d) - 0.004,
  closed: (d) => d,
  empty: (d) => d,
}

const CASH = 18_420.55
const POINTS = 78 // ~5-minute bars across a 6.5 h session

// Small deterministic PRNG (mulberry32) so demos look the same every run.
function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function path(seed: Seed, drift: number, points: number): number[] {
  const r = rng(seed.conid)
  const out: number[] = []
  let noise = 0
  for (let i = 0; i < points; i++) {
    const t = (i + 1) / points
    noise = noise * 0.85 + (r() - 0.5) * 0.006
    out.push(+(seed.prevClose * (1 + drift * t + noise)).toFixed(2))
  }
  return out
}

export class DemoMarket {
  private positions: Position[]
  private cash = CASH
  private tickRng = rng(42)
  readonly scenario: DemoScenario
  private accountSeries: number[] = []
  private prevNetLiq: number
  private orders: OpenOrder[] = []
  private orderSeq = 1

  constructor(scenario: DemoScenario = 'mixed', private now: () => number = Date.now) {
    this.scenario = scenario
    const seeds = scenario === 'empty' ? [] : BASE
    const points = scenario === 'closed' ? POINTS : Math.round(POINTS * 0.7)
    this.positions = seeds.map((s) => {
      const intraday = path(s, SCENARIO_DRIFT[scenario](s.drift), points)
      return {
        conid: s.conid,
        symbol: s.symbol,
        name: s.name,
        qty: s.qty,
        avgCost: s.avgCost,
        prevClose: s.prevClose,
        last: intraday[intraday.length - 1],
        intraday,
      }
    })
    this.prevNetLiq = this.cash + seeds.reduce((t, s) => t + s.prevClose * s.qty, 0)
    // Account value series = cash + Σ qty × price at each bar.
    for (let i = 0; i < points; i++) {
      this.accountSeries.push(this.cash + this.positions.reduce((t, p) => t + p.qty * p.intraday[i], 0))
    }
  }

  /** Advance prices one small step (called by the poll loop while the market is open). */
  tick(): void {
    if (this.scenario === 'closed') return
    for (const p of this.positions) {
      const step = (this.tickRng() - 0.5) * 0.0016
      p.last = +(p.last * (1 + step)).toFixed(2)
      p.intraday = [...p.intraday.slice(-POINTS + 1), p.last]
    }
    this.accountSeries = [...this.accountSeries.slice(-POINTS + 1), this.netLiq()]
  }

  private netLiq(): number {
    return this.cash + this.positions.reduce((t, p) => t + p.qty * p.last, 0)
  }

  snapshot(): Session {
    const now = this.now()
    let market = marketAt(now)
    // Demo scenarios force the phase so the demo reads the same at any hour.
    if (this.scenario === 'closed') market = { phase: 'closed', nextChangeAt: now + 10.5 * 3600_000 } // a countdown reads right any day; a weekday name could land on a weekend
    else if (market.phase !== 'open') market = { phase: 'open', nextChangeAt: now + (2 * 60 + 14) * 60_000 }
    const netLiq = this.netLiq()
    return {
      account: {
        id: 'DU1234567',
        mode: 'paper',
        currency: 'USD',
        netLiq,
        netLiqPrevClose: this.prevNetLiq,
        cash: this.cash,
        buyingPower: this.cash * 4 + netLiq * 0.5,
        intraday: [...this.accountSeries],
      },
      market,
      positions: this.positions.map((p) => ({ ...p, intraday: [...p.intraday] })),
      asOf: now,
      delayed: false,
      orders: this.orders.map((o) => ({ ...o })),
      demo: true,
    }
  }

  /** Rest a limit or stop order; a limit already at or through the market fills now. */
  addOrder(req: OrderRequest): { filled: boolean; px: number; orderId: string } {
    const p = this.positions.find((x) => x.conid === req.conid)
    if (!p || !req.price) throw new Error('Unknown position')
    const orderId = `D${7000 + this.orderSeq++}`
    const marketable = req.type === 'LMT' && (req.side === 'SELL' ? p.last >= req.price : p.last <= req.price)
    if (marketable) return { filled: true, px: this.fill(req.conid, req.side, req.qty), orderId }
    this.orders.push({ orderId, conid: req.conid, symbol: req.symbol, side: req.side, qty: req.qty, type: req.type, price: req.price, tif: req.tif ?? 'DAY' })
    return { filled: false, px: req.price, orderId }
  }

  cancelOrder(orderId: string): boolean {
    const n = this.orders.length
    this.orders = this.orders.filter((o) => o.orderId !== orderId)
    return this.orders.length < n
  }

  /** Fill working orders whose price the market has reached (called on each tick). */
  workOrders(): void {
    for (const o of [...this.orders]) {
      const p = this.positions.find((x) => x.conid === o.conid)
      if (!p || !o.price) continue
      const hit =
        o.type === 'STP' ? (o.side === 'SELL' ? p.last <= o.price : p.last >= o.price)
        : o.side === 'SELL' ? p.last >= o.price : p.last <= o.price
      if (!hit) continue
      this.orders = this.orders.filter((x) => x !== o)
      if (o.side === 'SELL' && o.qty > p.qty) continue
      this.fill(o.conid, o.side, o.qty)
    }
  }

  /** Apply a simulated fill (paper). Returns the fill price. */
  fill(conid: number, side: 'BUY' | 'SELL', qty: number): number {
    const p = this.positions.find((x) => x.conid === conid)
    if (!p) throw new Error('Unknown position')
    const px = +(p.last * (side === 'BUY' ? 1.0002 : 0.9998)).toFixed(2)
    if (side === 'SELL') {
      p.qty -= qty
      this.cash += px * qty
    } else {
      p.avgCost = (p.avgCost * p.qty + px * qty) / (p.qty + qty)
      p.qty += qty
      this.cash -= px * qty
    }
    // Cash and shares swap at the fill price, so net liq (and day P&L) is unchanged.
    if (p.qty === 0) this.positions = this.positions.filter((x) => x !== p)
    return px
  }
}

/** Canned catalysts so "why is it moving?" works offline (demo / no foundation). */
/** Sample "why is it moving?" lines, one per direction, so a green day never explains a rise with bad news. */
export const DEMO_WHY: Record<string, { up: string; down: string }> = {
  NVDA: {
    up: 'Up on strong AI data-center orders from cloud customers. Most chip names are higher too.',
    down: 'Down on reports of new US export limits on AI chips to China. Most chip names are lower too.',
  },
  AAPL: {
    up: 'Up after upbeat iPhone demand checks from two analysts ahead of the holiday quarter.',
    down: 'Down with other hardware names as analysts trim holiday-quarter iPhone estimates.',
  },
  MSFT: { up: 'Drifting up with the market; no company news today.', down: 'Drifting down with the market; no company news today.' },
  AMZN: {
    up: 'Up on early Black Friday sales data and an analyst price-target raise.',
    down: 'Down as early Black Friday data points to slower online sales growth.',
  },
  TSLA: {
    up: 'Up after a delivery estimate beat and a robotaxi permit headline.',
    down: 'Down with other EV makers after a soft industry sales report.',
  },
  SPY: { up: 'Broad market slightly up ahead of the holiday-shortened week.', down: 'Broad market slightly lower ahead of the holiday-shortened week.' },
  META: {
    up: 'Slightly higher as an EU fine came in below what traders feared.',
    down: 'Slightly lower after an EU regulatory fine was confirmed.',
  },
  GOOGL: {
    up: 'Edging up as traders await a court ruling on search remedies.',
    down: 'Edging down as traders await a court ruling on search remedies.',
  },
}

export function demoWhy(symbol: string, changePct: number): string {
  const line = DEMO_WHY[symbol]
  const up = changePct >= 0
  return line ? (up ? line.up : line.down) : `${up ? 'Up' : 'Down'} with the market today; no company-specific news.`
}
