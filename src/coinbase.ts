// Coinbase broker: live prices from Coinbase's public market data (no account, no key)
// and a practice portfolio the app keeps for the user. Orders fill against the live
// price in the practice ledger, behind the same confirm card as everything else.
//
// Track 03 lists Coinbase; its one-tap OAuth is closed to new developers and its
// Advanced Trade sandbox returns canned data, so a practice ledger on real prices is the
// honest way to show trading. A real account can be linked read-only later.

import type { Broker } from './broker'
import type { OrderPreview, OrderRequest, OrderResult, Position, Session } from './model'
import type { Foundation } from './foundation/index'
import { units } from './format'

const API = 'https://api.exchange.coinbase.com'
const KEY = 'ms-practice-v1'

export interface Coin {
  symbol: string
  name: string
  /** Units held in the starter practice portfolio. */
  starter: number
}

export const COINS: Coin[] = [
  { symbol: 'BTC', name: 'Bitcoin', starter: 0.04 },
  { symbol: 'ETH', name: 'Ethereum', starter: 0.9 },
  { symbol: 'SOL', name: 'Solana', starter: 14 },
  { symbol: 'XRP', name: 'XRP', starter: 600 },
  { symbol: 'DOGE', name: 'Dogecoin', starter: 5000 },
  { symbol: 'LINK', name: 'Chainlink', starter: 60 },
  { symbol: 'AVAX', name: 'Avalanche', starter: 25 },
  { symbol: 'ADA', name: 'Cardano', starter: 900 },
]
const STARTER_CASH = 5_000

interface Holding {
  qty: number
  avgCost: number
}
interface Ledger {
  cash: number
  holdings: Record<string, Holding>
  createdAt: number
  orders: number
}

interface Stats {
  open: number
  last: number
  high: number
  low: number
  volume: number
  volume30: number
}

/** Coinbase product → numeric id the app keys positions by (IBKR's conid in the stock build). */
export function coinId(sym: string): number {
  let h = 2166136261
  for (let i = 0; i < sym.length; i++) h = Math.imul(h ^ sym.charCodeAt(i), 16777619)
  return (h >>> 0) % 2_000_000_000
}

const num = (x: unknown) => {
  const n = typeof x === 'string' ? parseFloat(x) : typeof x === 'number' ? x : NaN
  return Number.isFinite(n) ? n : 0
}

/** Round a crypto quantity to 8 decimals (Coinbase's finest increment for most assets). */
export const roundQty = (q: number) => Math.round(q * 1e8) / 1e8

export class CoinbaseBroker implements Broker {
  readonly label = 'Coinbase · practice'
  readonly canTrade = true
  private ledger: Ledger | null = null
  private stats = new Map<string, Stats>()
  private candles = new Map<string, number[]>()
  private candlesAt = 0
  private last?: Session
  private used = new Set<string>()

  constructor(
    private readonly fdn?: Foundation,
    private readonly fetchImpl: typeof fetch = (...a) => fetch(...a),
  ) {}

  // ---- market data ----

  /** GET a public Coinbase endpoint: direct first, then through the shared backend's fetch proxy. */
  private async get<T>(path: string): Promise<T> {
    try {
      const r = await this.fetchImpl(API + path, { headers: { accept: 'application/json' } })
      if (r.ok) return (await r.json()) as T
      if (r.status === 429) throw new Error('Coinbase is rate-limiting. Try again shortly.')
      throw new Error(`Coinbase ${r.status}`)
    } catch (err) {
      if (!this.fdn || this.fdn.mode !== 'live') throw err
      const r = await this.fdn.request('/v1/fetch', { method: 'POST', body: { url: API + path, accept: 'json' } })
      const body = (r as { body: unknown }).body
      return (typeof body === 'string' ? JSON.parse(body) : body) as T
    }
  }

  private async loadStats(): Promise<void> {
    await Promise.all(
      COINS.map(async (c) => {
        try {
          const s = await this.get<Record<string, string>>(`/products/${c.symbol}-USD/stats`)
          this.stats.set(c.symbol, {
            open: num(s.open),
            last: num(s.last),
            high: num(s.high),
            low: num(s.low),
            volume: num(s.volume),
            volume30: num(s.volume_30day),
          })
        } catch (err) {
          if (!this.stats.has(c.symbol)) console.warn(`[coinbase] ${c.symbol}`, err)
        }
      }),
    )
  }

  /** Last 24 h in 15-minute closes, oldest first (96 points). Refreshed every 5 minutes. */
  private async loadCandles(): Promise<void> {
    if (Date.now() - this.candlesAt < 5 * 60_000) return
    this.candlesAt = Date.now()
    await Promise.all(
      COINS.map(async (c) => {
        try {
          const rows = await this.get<number[][]>(`/products/${c.symbol}-USD/candles?granularity=900`)
          // [time, low, high, open, close, volume], newest first.
          this.candles.set(c.symbol, rows.slice(0, 96).reverse().map((r) => r[4]))
        } catch {
          /* sparkline is optional */
        }
      }),
    )
  }

  // ---- practice ledger ----

  private save(): void {
    try {
      localStorage.setItem(KEY, JSON.stringify(this.ledger))
    } catch {
      /* private mode */
    }
    if (this.fdn?.mode === 'live') void this.fdn.kv.put(KEY, this.ledger).catch(() => undefined)
  }

  private async ensureLedger(): Promise<Ledger> {
    if (this.ledger) return this.ledger
    let l: Ledger | null = null
    try {
      l = JSON.parse(localStorage.getItem(KEY) ?? 'null')
    } catch {
      /* ignore */
    }
    // The Even app's WebView can be wiped; the shared backend keeps a copy per device.
    if (!l && this.fdn?.mode === 'live') l = await this.fdn.kv.get<Ledger>(KEY).catch(() => null)
    if (!l) {
      // Starter portfolio, costed at the 24 h open so "gain" starts as today's move.
      const holdings: Record<string, Holding> = {}
      for (const c of COINS) {
        const s = this.stats.get(c.symbol)
        if (s && s.last > 0) holdings[c.symbol] = { qty: c.starter, avgCost: s.open || s.last }
      }
      if (!Object.keys(holdings).length) throw new Error('Couldn’t reach Coinbase for prices.')
      l = { cash: STARTER_CASH, holdings, createdAt: Date.now(), orders: 0 }
    }
    this.ledger = l
    this.save()
    return l
  }

  /** Start over with the starter practice portfolio. */
  async reset(): Promise<void> {
    this.ledger = null
    try {
      localStorage.removeItem(KEY)
    } catch {
      /* ignore */
    }
    if (this.fdn?.mode === 'live') await this.fdn.kv.delete(KEY).catch(() => undefined)
    await this.load()
  }

  // ---- Broker ----

  async load(): Promise<Session> {
    await Promise.all([this.loadStats(), this.loadCandles()])
    const l = await this.ensureLedger()
    const positions: Position[] = []
    let value = 0
    let valuePrev = 0
    const series: number[][] = []
    for (const c of COINS) {
      const h = l.holdings[c.symbol]
      const s = this.stats.get(c.symbol)
      if (!s) continue
      // Every listed coin shows, so you can buy one you don't hold yet; held ones sort first.
      const qty = h?.qty ?? 0
      value += qty * s.last
      valuePrev += qty * (s.open || s.last)
      const intraday = this.candles.get(c.symbol) ?? []
      if (qty > 0 && intraday.length) series.push(intraday.map((x) => x * qty))
      positions.push({
        conid: coinId(c.symbol),
        symbol: c.symbol,
        name: c.name,
        qty,
        avgCost: h?.avgCost ?? 0,
        last: s.last,
        prevClose: s.open || s.last,
        intraday,
      })
    }
    // Account curve: cash + Σ holdings along the shared candle timeline.
    const n = Math.min(...series.map((x) => x.length), 96)
    const intraday = series.length && Number.isFinite(n) ? Array.from({ length: n }, (_, i) => l.cash + series.reduce((a, x) => a + x[x.length - n + i], 0)) : []
    this.last = {
      kind: 'crypto',
      account: {
        id: 'practice',
        mode: 'paper',
        currency: 'USD',
        netLiq: l.cash + value,
        netLiqPrevClose: l.cash + valuePrev,
        cash: l.cash,
        buyingPower: l.cash,
        intraday,
      },
      market: { phase: 'always', nextChangeAt: 0 },
      positions,
      asOf: Date.now(),
      delayed: false,
    }
    return this.last
  }

  async preview(req: OrderRequest): Promise<OrderPreview> {
    const s = this.last ?? (await this.load())
    const p = s.positions.find((x) => x.conid === req.conid)
    if (!p) throw new Error(`No ${req.symbol} price`)
    const estValue = p.last * req.qty
    return {
      request: req,
      estPrice: p.last,
      estValue,
      estCommission: 0,
      warnings: [],
      token: `cb-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    }
  }

  async place(preview: OrderPreview): Promise<OrderResult> {
    if (this.used.has(preview.token)) throw new Error('This order was already sent.')
    this.used.add(preview.token)
    const l = await this.ensureLedger()
    const { symbol, side } = preview.request
    // Fill at the freshest price, not the one on the card (it may be a few seconds old).
    try {
      const t = await this.get<Record<string, string>>(`/products/${symbol}-USD/ticker`)
      const px = num(t.price)
      if (px > 0) {
        const s = this.stats.get(symbol)
        if (s) s.last = px
      }
    } catch {
      /* use the last known price */
    }
    const px = this.stats.get(symbol)?.last ?? preview.estPrice
    const h = l.holdings[symbol] ?? { qty: 0, avgCost: 0 }
    let qty = roundQty(preview.request.qty)
    if (side === 'SELL') {
      if (qty > h.qty + 1e-9) throw new Error('Can’t sell more than you hold.')
      if (h.qty - qty < 1e-8) qty = h.qty
      h.qty = roundQty(h.qty - qty)
      l.cash = Math.round((l.cash + qty * px) * 100) / 100
    } else {
      const cost = qty * px
      if (cost > l.cash + 0.005) throw new Error('Not enough practice cash.')
      h.avgCost = (h.avgCost * h.qty + cost) / (h.qty + qty)
      h.qty = roundQty(h.qty + qty)
      l.cash = Math.round((l.cash - cost) * 100) / 100
    }
    if (h.qty > 0) l.holdings[symbol] = h
    else delete l.holdings[symbol]
    l.orders++
    this.save()
    return {
      status: 'filled',
      filledQty: qty,
      avgPrice: px,
      message: `${side === 'SELL' ? 'Sold' : 'Bought'} ${units(qty)} ${symbol}`,
      orderId: `P${l.orders}`,
    }
  }

  async explain(symbol: string, changePct: number): Promise<string> {
    // Facts first: Coinbase's own 24 h stats. With the shared backend, a short AI summary
    // of today's headlines (free tier or the user's key; never the developer's).
    const s = this.stats.get(symbol)
    const dir = changePct >= 0 ? 'up' : 'down'
    const pct = `${Math.abs(changePct * 100).toFixed(1)}%`
    const volRatio = s && s.volume30 > 0 ? s.volume / (s.volume30 / 30) : 0
    const vol = volRatio >= 1.5 ? `Volume is ${volRatio.toFixed(1)}× its usual day.` : volRatio > 0 && volRatio < 0.7 ? 'Trading is quieter than usual.' : 'Volume is about normal.'
    const facts = `${symbol} is ${dir} ${pct} in 24 h. ${vol}`
    if (this.fdn?.mode === 'live') {
      try {
        const r = await this.fdn.app<{ text: string }>(`/why?symbol=${encodeURIComponent(symbol)}&pct=${(changePct * 100).toFixed(2)}&kind=crypto`, { timeoutMs: 15000 })
        if (r.text) return `${r.text}\n\n${vol}`
      } catch {
        /* facts only */
      }
    }
    return facts
  }
}
