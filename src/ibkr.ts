// Interactive Brokers through the Client Portal Gateway (IBKR's own Java program, run and
// logged in by the user on their computer; we never see their password). Track 03 lists
// IBKR. Paper accounts only: every account id must start with "DU".
//
// Transport is pluggable, because the phone can't reach https://localhost:5000 on another
// machine by itself:
//   - sameOrigin('/ibkr-gw'): prototype mode. The app is served by the Mac's Vite dev
//     server, which proxies /ibkr-gw → https://localhost:5000 (vite.config.ts).
//   - relay(fdn): the shared backend forwards to a small helper next to the gateway
//     (tools/ibkr-relay.mjs), for installed builds.
//
// API reference: https://www.interactivebrokers.com/campus/ibkr-api-page/cpapi-v1/

import type { Broker } from './broker'
import type { OpenOrder, OrderPreview, OrderRequest, OrderResult, Position, Session } from './model'
import { dayPnl } from './model'
import type { Foundation } from './foundation/index'
import { marketAt, dayStartAt } from './market'
import { headlines, age } from './news'
import { SAFETY } from './safety'

export interface GwResponse {
  status: number
  body: unknown
}
export type Transport = (method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown) => Promise<GwResponse>

/** Same-origin proxy path (dev server or any reverse proxy in front of the gateway). */
export function sameOrigin(base = '/ibkr-gw/v1/api', fetchImpl: typeof fetch = (...a) => fetch(...a)): Transport {
  return async (method, path, body) => {
    // The gateway answers an empty POST with 411 Length Required, so POSTs always carry a body.
    const payload = body !== undefined ? body : method === 'POST' ? {} : undefined
    const r = await fetchImpl(base + path, {
      method,
      headers: payload !== undefined ? { 'content-type': 'application/json' } : {},
      body: payload !== undefined ? JSON.stringify(payload) : undefined,
    })
    const text = await r.text()
    let parsed: unknown = text
    try {
      parsed = text ? JSON.parse(text) : null
    } catch {
      /* not JSON */
    }
    return { status: r.status, body: parsed }
  }
}

/** Through the shared backend to the user's relay helper (see worker/ibkr.ts /gw). */
export function relay(fdn: Foundation): Transport {
  return async (method, path, body) => fdn.app<GwResponse>('/gw', { method: 'POST', body: { method, path, body }, timeoutMs: 25000 })
}

export class GatewayError extends Error {
  constructor(
    message: string,
    readonly code: 'not_running' | 'not_logged_in' | 'not_paper' | 'http',
  ) {
    super(message)
  }
}

/** Paper accounts at IBKR start with "DU" (live individual accounts start with "U"). */
/** Paper ids start with DU (DU1234567, DUA123456); IBKR's own isPaper flag wins when present. */
export const isPaperAccount = (id: string, flag?: boolean) => (typeof flag === 'boolean' ? flag : /^DU[A-Z0-9]+$/i.test(id))

// Snapshot field ids (Client Portal API).
const F = { LAST: '31', SYMBOL: '55', CHANGE: '82', CHANGE_PCT: '83', PRIOR_CLOSE: '7741', COMPANY: '7051' }

interface GwPosition {
  conid: number
  contractDesc: string
  ticker?: string
  name?: string
  position: number
  mktPrice: number
  avgCost?: number
  avgPrice?: number
  assetClass: string
}

/** Shown with zero shares when not held, so a fresh paper account (cash only) has something to buy. */
export const WATCH: { conid: number; ticker: string }[] = [
  { conid: 265598, ticker: 'AAPL' },
  { conid: 4815747, ticker: 'NVDA' },
  { conid: 272093, ticker: 'MSFT' },
  { conid: 76792991, ticker: 'TSLA' },
  { conid: 756733, ticker: 'SPY' },
]

/** IBKR's watchlist payload: GET /iserver/watchlist?id=… */
interface GwWatchlist {
  instruments?: { conid?: number | string; C?: string; ticker?: string; assetClass?: string; ST?: string }[]
}

/** The stock rows of the user's own IBKR watchlist (the one they built in IBKR's apps), in order. */
export function parseWatchlist(w: GwWatchlist | null | undefined, max = 10): { conid: number; ticker: string }[] {
  const out: { conid: number; ticker: string }[] = []
  for (const i of w?.instruments ?? []) {
    const conid = Number(i.conid ?? i.C)
    const kind = String(i.assetClass ?? i.ST ?? 'STK').toUpperCase()
    if (!Number.isFinite(conid) || conid <= 0 || kind !== 'STK' || out.some((x) => x.conid === conid)) continue
    out.push({ conid, ticker: String(i.ticker ?? '') })
    if (out.length >= max) break
  }
  return out
}

/** IBKR messages contain HTML (<b>, <br>): flatten to one clean line. */
export const plain = (m: string) => m.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').replace(/\s+([.,!?;:])/g, '$1').trim()

const n = (x: unknown) => {
  const v = typeof x === 'string' ? parseFloat(x.replace(/[^0-9.+-]/g, '')) : typeof x === 'number' ? x : NaN
  return Number.isFinite(v) ? v : NaN
}

const KEEP_CAPS = new Set(['ETF', 'S&P', 'SPDR', 'ADR', 'USA', 'US', 'AI', 'QQQ'])
/** "NVIDIA CORP" → "Nvidia"; "META PLATFORMS INC-CLASS A" → "Meta Platforms"; "SPDR S&P 500 ETF TRUST" → "SPDR S&P 500 ETF". */
export function titleCase(s: string): string {
  // IBKR's company field can carry a listing suffix and an issuer prefix: "SS SPDR S&P 500 ETF TRUST-US".
  let t = s.replace(/-(US|USD)$/i, '').replace(/^SS\s+/i, '').replace(/[-\s]+(CLASS|CL)\s+[A-Z]$/i, '').trim()
  for (let i = 0; i < 2; i++) t = t.replace(/[,\s]+(INC|CORP|CORPORATION|CO|LTD|PLC|HOLDINGS|TRUST|GROUP)\.?$/i, '').trim()
  return t
    .split(/\s+/)
    .map((w) => (KEEP_CAPS.has(w.toUpperCase()) || /\d/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()))
    .join(' ')
}

/** Account value through the day: cash + Σ shares × each stock's 5-minute closes (aligned at the end). */
function accountCurve(ps: Position[], cash: number): number[] {
  const series = ps.filter((p) => p.intraday.length).map((p) => p.intraday.map((c) => c * p.qty))
  if (!series.length) return []
  const len = Math.min(...series.map((x) => x.length))
  return Array.from({ length: len }, (_, i) => cash + series.reduce((a, x) => a + x[x.length - len + i], 0))
}

/** One order in /iserver/account/orders. Field names vary a little across gateway versions. */
interface GwOrder {
  orderId?: number | string
  conid?: number | string
  ticker?: string
  side?: string
  orderType?: string
  origOrderType?: string
  price?: number | string
  auxPrice?: number | string
  stop_price?: number | string
  remainingQuantity?: number | string
  totalSize?: number | string
  status?: string
  order_ccp_status?: string
  /** "Sell 120 Stop 124.64, GTC": the one place the price always shows. */
  orderDesc?: string
  timeInForce?: string
}

/** Working limit/stop orders only (market orders fill at once; cancelled/filled ones drop out). */
export function parseOrders(rows: GwOrder[]): OpenOrder[] {
  const out: OpenOrder[] = []
  for (const o of rows) {
    const status = String(o.status ?? o.order_ccp_status ?? '')
    if (!/PreSubmitted|Submitted|PendingSubmit/i.test(status) || /Cancel/i.test(status)) continue
    const kind = `${o.orderType ?? ''} ${o.origOrderType ?? ''}`
    const type = /stop|stp/i.test(kind) ? 'STP' : /limit|lmt/i.test(kind) ? 'LMT' : null
    if (!type) continue
    const fromDesc = n(/(?:Limit|Stop)\s+([\d.,]+)/i.exec(String(o.orderDesc ?? ''))?.[1])
    const px = (type === 'STP' ? n(o.auxPrice) || n(o.stop_price) || n(o.price) : n(o.price)) || fromDesc
    const qty = n(o.remainingQuantity) || n(o.totalSize)
    if (!(px > 0) || !(qty > 0)) continue
    out.push({
      orderId: String(o.orderId),
      conid: Number(o.conid),
      symbol: String(o.ticker ?? ''),
      side: /^s/i.test(String(o.side)) ? 'SELL' : 'BUY',
      qty,
      type,
      price: px,
      tif: /GTC/i.test(String(o.timeInForce)) ? 'GTC' : 'DAY',
    })
  }
  return out
}

/**
 * IBKR's what-if notes are web boilerplate ("14/You are about to submit a stop order…
 * please click on this link"). Drop the numeric code, sentences about links, and swap the
 * common ones for one plain line a glance can take in. Returns '' when nothing useful is left.
 */
const NOTE_REWRITES: [RegExp, string][] = [
  [/submit a stop order/i, 'In a fast market a stop can fill below its price.'],
  [/limit price is more than the allowed amount away from the reference price/i, 'IBKR may reject a limit far from the price.'],
  [/without (having )?(live )?market data|market data (is )?not (subscribed|available)|no market data/i, 'No live price feed on your IBKR account. Fill price may differ.'],
  [/(outside|not during) (of )?(the )?regular trading hours|RTH/i, 'Outside regular hours. Fill price may differ.'],
]
export function cleanNote(text: string): string {
  const t = text.replace(/^\s*\d+\s*\/\s*/, '').trim()
  for (const [re, line] of NOTE_REWRITES) if (re.test(t)) return line
  const sentences = t.split(/(?<=[.!?])\s+/).filter((x) => x && !/click|link|https?:|www\./i.test(x))
  return sentences.join(' ').trim()
}

export interface GwTrade {
  conid?: number | string
  side?: string
  size?: number | string
  price?: number | string
  trade_time_r?: number
}

/**
 * Day P&L for a holding that traded since the last close, by plain accounting (no lot
 * matching): value now − value of the shares held at the close + cash from today's sells −
 * cash paid for today's buys. Undefined when nothing traded (use qty × change).
 */
export function todayPnl(conid: number, qty: number, last: number, prevClose: number, trades: GwTrade[], since: number): number | undefined {
  const mine = trades.filter((t) => Number(t.conid) === conid && Number(t.trade_time_r) >= since)
  if (!mine.length) return undefined
  let bought = 0
  let sold = 0
  let cash = 0
  for (const t of mine) {
    const size = Math.abs(Number(t.size) || 0)
    const px = Number(t.price) || 0
    if (/^B/i.test(String(t.side))) { bought += size; cash -= size * px }
    else { sold += size; cash += size * px }
  }
  // IBKR's trade list can be incomplete (a sell missing while its buys are listed). If the
  // trades can't explain today's holding, don't guess: use the plain day move.
  if (bought - sold > qty + 1e-9 || qty - bought + sold < -1e-9) return undefined
  const atClose = qty - bought + sold
  return qty * last - atClose * prevClose + cash
}

/** The order ticket for whatif and place. A plain STP sends its trigger as `price` (auxPrice is for stop-limit / trailing), as in the ibind client's bracket example. */
function ticket(req: OrderRequest): Record<string, unknown> {
  const o: Record<string, unknown> = { conid: req.conid, orderType: req.type, side: req.side, quantity: req.qty, tif: req.tif ?? 'DAY' }
  if (req.type !== 'MKT') o.price = req.price
  return o
}

export class IbkrBroker implements Broker {
  readonly label = 'IBKR paper'
  readonly canTrade = true
  readonly orderTypes = true
  private orders: OpenOrder[] = []
  private paper = false
  private account: string | null = null
  private last?: Session
  private bars = new Map<number, number[]>()
  private barsAt = 0
  private names = new Map<number, string>()
  private bySymbol = new Map<string, string>()
  private nameOf(symbol: string): string {
    return this.bySymbol.get(symbol) ?? ''
  }
  private tickleTimer: ReturnType<typeof setInterval> | null = null
  private used = new Set<string>()
  private delayed = false
  private watch: { conid: number; ticker: string }[] | null = null
  private watchAt = 0

  constructor(private readonly gw: Transport) {}

  private async call<T>(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown): Promise<T> {
    let r: GwResponse
    try {
      r = await this.gw(method, path, body)
    } catch (e) {
      throw new GatewayError('Can’t reach the IBKR gateway. Is it running?', 'not_running')
    }
    if (r.status === 401) throw new GatewayError('Log in to the IBKR gateway on your computer.', 'not_logged_in')
    // 5xx with no IBKR error body is the dev proxy (or relay) failing to reach the gateway.
    if (r.status === 502 || r.status === 503 || r.status === 504 || (r.status === 500 && !(r.body as { error?: string } | null)?.error)) throw new GatewayError('Can’t reach the IBKR gateway. Is it running?', 'not_running')
    if (r.status >= 400) {
      const msg = (r.body as { error?: string } | null)?.error
      throw new GatewayError(msg ? `IBKR: ${msg}` : `IBKR error ${r.status}`, 'http')
    }
    return r.body as T
  }

  /** Check the login, pick the paper account, and keep the session alive. */
  async connect(): Promise<string> {
    const s = await this.call<{ authenticated?: boolean; connected?: boolean }>('POST', '/iserver/auth/status')
    if (!s?.authenticated) throw new GatewayError('Log in to the IBKR gateway on your computer.', 'not_logged_in')
    // /iserver/accounts must be called once per session before any order endpoint.
    const a = await this.call<{ accounts?: string[]; selectedAccount?: string; isPaper?: boolean }>('GET', '/iserver/accounts')
    const id = a.selectedAccount ?? a.accounts?.[0]
    if (!id) throw new GatewayError('No IBKR account on this login.', 'http')
    this.paper = isPaperAccount(id, a.isPaper)
    if (SAFETY.paperOnly && !this.paper) throw new GatewayError('Log in with your IBKR PAPER account (its id starts with DU).', 'not_paper')
    this.account = id
    if (!this.tickleTimer) {
      // IBKR recommends a call about once a minute so the session doesn't time out.
      this.tickleTimer = setInterval(() => void this.gw('POST', '/tickle').catch(() => undefined), 60_000)
    }
    return id
  }

  private async acct(): Promise<string> {
    return this.account ?? (await this.connect())
  }

  /** Market-data snapshot. The first request for a conid only "subscribes"; retry once for data. */
  private async snapshot(conids: number[]): Promise<Map<number, Record<string, unknown>>> {
    const out = new Map<number, Record<string, unknown>>()
    if (!conids.length) return out
    const q = `/iserver/marketdata/snapshot?conids=${conids.join(',')}&fields=${Object.values(F).join(',')}`
    for (let i = 0; i < 2; i++) {
      const rows = await this.call<Record<string, unknown>[]>('GET', q)
      for (const r of rows ?? []) out.set(Number(r.conid), r)
      const ready = conids.every((c) => out.get(c)?.[F.LAST] !== undefined)
      if (ready) break
      await new Promise((res) => setTimeout(res, 600))
    }
    return out
  }

  /** Today's 5-minute closes for the sparklines; refreshed every 5 minutes (history is rate limited). */
  private async loadBars(conids: number[]): Promise<void> {
    if (Date.now() - this.barsAt < 5 * 60_000) return
    this.barsAt = Date.now()
    for (const c of conids.slice(0, 10)) {
      try {
        const h = await this.call<{ data?: { c: number }[] }>('GET', `/iserver/marketdata/history?conid=${c}&period=1d&bar=5min&outsideRth=false`)
        this.bars.set(c, (h.data ?? []).map((b) => b.c))
      } catch {
        /* sparkline is optional */
      }
    }
  }

  /** The user's first IBKR watchlist (refreshed every 5 min); our defaults when they have none. */
  private async watchlist(): Promise<{ conid: number; ticker: string }[]> {
    if (this.watch && Date.now() - this.watchAt < 300_000) return this.watch
    this.watchAt = Date.now()
    try {
      const all = await this.call<{ data?: { user_lists?: { id?: string | number; name?: string }[] } }>('GET', '/iserver/watchlists?SC=USER_WATCHLIST')
      const first = all?.data?.user_lists?.[0]
      const rows = first?.id != null ? parseWatchlist(await this.call<GwWatchlist>('GET', `/iserver/watchlist?id=${encodeURIComponent(String(first.id))}`)) : []
      this.watch = rows.length ? rows : WATCH
    } catch {
      this.watch = this.watch ?? WATCH
    }
    return this.watch
  }

  async load(): Promise<Session> {
    const id = await this.acct()
    const [summary, rows, pnl, , trades] = await Promise.all([
      this.call<Record<string, { amount?: number }>>('GET', `/portfolio/${id}/summary`),
      // IBKR caches /positions for minutes; invalidate first so a fill shows on the next refresh.
      this.call('POST', `/portfolio/${id}/positions/invalidate`, {})
        .catch(() => undefined)
        .then(() => this.call<GwPosition[]>('GET', `/portfolio/${id}/positions/0`)),
      this.call<{ upnl?: Record<string, { dpl?: number; nl?: number }> }>('GET', '/iserver/account/pnl/partitioned').catch(() => ({ upnl: {} as Record<string, { dpl?: number; nl?: number }> })),
      // Live orders (paced at 1 request / 5 s by IBKR; we refresh every 10 s). On a failure keep
      // the last list, so the "shares already in open orders" check never silently disappears.
      this.call<{ orders?: GwOrder[] }>('GET', '/iserver/account/orders')
        .then((r) => (this.orders = parseOrders(r?.orders ?? [])))
        .catch(() => undefined),
      // Today's executions, so shares bought or sold since the close get the right day P&L.
      this.call<GwTrade[]>('GET', '/iserver/account/trades').catch(() => [] as GwTrade[]),
    ])
    const since = dayStartAt(Date.now())
    const held = (rows ?? []).filter((p) => p.assetClass === 'STK' && p.position > 0)
    const watch: GwPosition[] = (await this.watchlist()).filter((w) => !held.some((h) => h.conid === w.conid)).map((w) => ({
      conid: w.conid, contractDesc: w.ticker, ticker: w.ticker, position: 0, mktPrice: 0, avgPrice: 0, assetClass: 'STK',
    }))
    const stocks = [...held, ...watch]
    const conids = stocks.map((p) => p.conid)
    const [snap] = await Promise.all([this.snapshot(conids), this.loadBars(conids)])
    const positions: Position[] = stocks.map((p) => {
      const s = snap.get(p.conid) ?? {}
      const last = n(s[F.LAST]) || p.mktPrice
      const prior = n(s[F.PRIOR_CLOSE])
      const change = n(s[F.CHANGE])
      const prevClose = Number.isFinite(prior) && prior > 0 ? prior : Number.isFinite(change) ? last - change : last
      const symbol = String(s[F.SYMBOL] ?? p.ticker ?? p.contractDesc).split(' ')[0]
      if (s[F.COMPANY]) this.names.set(p.conid, titleCase(String(s[F.COMPANY])))
      if (this.names.has(p.conid)) this.bySymbol.set(symbol, this.names.get(p.conid)!)
      return {
        conid: p.conid,
        symbol,
        name: this.names.get(p.conid) ?? (p.name ? titleCase(p.name) : symbol),
        qty: p.position,
        avgCost: p.avgPrice ?? p.avgCost ?? 0,
        last,
        prevClose,
        intraday: this.bars.get(p.conid) ?? [],
        todayPnl: todayPnl(p.conid, p.position, last, prevClose, trades ?? [], since),
      }
    }).filter((p) => p.qty > 0 || p.last > 0) // a watch row with no quote yet waits for the next refresh
    const amt = (k: string) => n(summary?.[k]?.amount)
    const netLiq = amt('netliquidation')
    const core = Object.values(pnl.upnl ?? {})[0]
    // The day total is the sum of the rows, so the screen never contradicts itself. IBKR's
    // account dpl (core?.dpl) swung -$57 → +$145 in an hour on paper while the rows barely
    // moved (live run 2026-11-27); it stays the fallback when no row has a price yet.
    const rowsDay = positions.filter((p) => p.qty > 0 && p.last > 0).reduce((t, p) => t + dayPnl(p), 0)
    const dpl = positions.some((p) => p.qty > 0 && p.last > 0) ? rowsDay : n(core?.dpl)
    this.last = {
      kind: 'stock',
      account: {
        id,
        mode: this.paper ? 'paper' : 'live',
        currency: 'USD',
        netLiq: Number.isFinite(netLiq) ? netLiq : 0,
        netLiqPrevClose: Number.isFinite(netLiq) && Number.isFinite(dpl) ? netLiq - dpl : Number.isFinite(netLiq) ? netLiq : 0,
        cash: Number.isFinite(amt('totalcashvalue')) ? amt('totalcashvalue') : 0,
        buyingPower: Number.isFinite(amt('buyingpower')) ? amt('buyingpower') : 0,
        intraday: accountCurve(positions, Number.isFinite(amt('totalcashvalue')) ? amt('totalcashvalue') : 0),
      },
      market: marketAt(Date.now()),
      positions,
      asOf: Date.now(),
      // Without a market-data subscription IBKR sends delayed quotes.
      // Field 6509 isn't on every snapshot; keep the last answer when it's missing.
      delayed: (this.delayed = [...snap.values()].some((s) => s['6509'] != null) ? [...snap.values()].some((s) => String(s['6509'] ?? '').includes('D')) : this.delayed),
      orders: this.orders.map((o) => ({ ...o, symbol: o.symbol || positions.find((p) => p.conid === o.conid)?.symbol || '' })),
    }
    return this.last
  }

  async preview(req: OrderRequest): Promise<OrderPreview> {
    const id = await this.acct()
    const order = ticket(req)
    const w = await this.call<{ amount?: { amount?: string; commission?: string; total?: string }; warn?: string | null; error?: string | null }>(
      'POST',
      `/iserver/account/${id}/orders/whatif`,
      { orders: [order] },
    )
    if (w.error) throw new Error(plain(w.error))
    const p = this.last?.positions.find((x) => x.conid === req.conid)
    const estValue = n(w.amount?.amount)
    // Market orders: IBKR's own estimate (its value ÷ shares), so price and value on the card agree.
    const estPrice =
      req.type === 'LMT' ? req.price ?? 0 : req.type === 'MKT' && Number.isFinite(estValue) && estValue > 0 ? estValue / req.qty : p?.last ?? (Number.isFinite(estValue) ? estValue / req.qty : 0)
    const warnings: string[] = []
    const note = w.warn ? cleanNote(plain(String(w.warn))) : ''
    if (note) warnings.push(note)
    if (this.last && this.last.market.phase !== 'open' && req.type === 'MKT') {
      // Say "Fill price may differ" once, not after each reason.
      const i = warnings.findIndex((w) => w.endsWith(' Fill price may differ.'))
      if (i >= 0) warnings[i] = `Market closed. ${warnings[i]}`
      else warnings.push('Market closed. Fill price may differ.')
    }
    return {
      request: req,
      estPrice,
      estValue: Number.isFinite(estValue) ? estValue : estPrice * req.qty,
      estCommission: Number.isFinite(n(w.amount?.commission)) ? n(w.amount?.commission) : 0,
      warnings,
      token: `ms-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    }
  }

  async decline(token: string): Promise<void> {
    if (!token.startsWith('reply:')) return
    await this.call('POST', `/iserver/reply/${encodeURIComponent(token.slice(6))}`, { confirmed: false })
  }

  async place(preview: OrderPreview): Promise<OrderResult> {
    if (this.used.has(preview.token)) throw new Error('This order was already sent.')
    this.used.add(preview.token)
    const id = await this.acct()
    let reply: { id?: string; message?: string[]; order_id?: string; order_status?: string; error?: string }[]
    if (preview.token.startsWith('reply:')) {
      // The user pressed through IBKR's own warning on a second confirm card.
      reply = await this.call('POST', `/iserver/reply/${encodeURIComponent(preview.token.slice(6))}`, { confirmed: true })
    } else {
      reply = await this.call('POST', `/iserver/account/${id}/orders`, {
        orders: [{ ...ticket(preview.request), cOID: preview.token }],
      })
    }
    // A rejection can come back as a bare object ({ error }) instead of a list.
    const first = (Array.isArray(reply) ? reply[0] : (reply as unknown as typeof reply[number])) ?? {}
    if (first.error) throw new Error(plain(first.error))
    if (first.id && first.message?.length) {
      // IBKR wants an explicit answer to a warning. Never auto-confirm: show it to the user.
      return {
        status: 'needs_reply',
        filledQty: 0,
        avgPrice: 0,
        message: first.message.map((m) => cleanNote(plain(m)) || plain(m)).join(' '),
        orderId: '',
        replyId: first.id,
      }
    }
    if (!first.order_id) throw new Error('IBKR didn’t return an order id.')
    // Poll briefly for the fill (market orders on paper usually fill within a second or two).
    let st = { order_status: first.order_status ?? '', cum_fill: '0', average_price: '' }
    // A limit or stop usually rests: one quick look is enough.
    const polls = preview.request.type === 'MKT' ? 10 : 2
    for (let i = 0; i < polls && !/Filled|Cancelled|Inactive/.test(st.order_status); i++) {
      await new Promise((r) => setTimeout(r, 500))
      try {
        st = await this.call('GET', `/iserver/account/order/status/${encodeURIComponent(first.order_id)}`)
      } catch {
        break
      }
    }
    const { symbol, side } = preview.request
    const filled = n(st.cum_fill) || 0
    const status = /Filled/.test(st.order_status) ? 'filled' : /Cancelled/.test(st.order_status) ? 'cancelled' : /Inactive/.test(st.order_status) ? 'rejected' : 'submitted'
    return {
      status,
      filledQty: filled,
      avgPrice: n(st.average_price) || preview.estPrice,
      message: status === 'filled' ? `${side === 'SELL' ? 'Sold' : 'Bought'} ${filled} ${symbol}` : status === 'submitted' ? 'Order working. It fills when the market opens.' : `Order ${status}.`,
      orderId: String(first.order_id),
    }
  }

  async cancel(orderId: string): Promise<string> {
    const id = await this.acct()
    const r = await this.call<{ msg?: string; error?: string }>('DELETE', `/iserver/account/${id}/order/${encodeURIComponent(orderId)}`)
    if (r?.error) throw new Error(plain(r.error))
    this.orders = this.orders.filter((o) => o.orderId !== orderId)
    return 'Order cancelled.'
  }

  async explain(symbol: string, changePct: number): Promise<string> {
    const move = `${symbol} ${changePct >= 0 ? '▲' : '▼'} ${Math.abs(changePct * 100).toFixed(1)}% today`
    const news = (await headlines(symbol, this.nameOf(symbol))).slice(0, 3)
    if (!news.length) return `${move}.\nNo headlines in the last two days, so it may be moving with the market.`
    // One line of context, then the freshest headlines with their age.
    return [`${move}. Latest headlines:`, ...news.map((h) => `• ${h.title}${h.at ? `  (${age(h.at)})` : ''}`)].join('\n')
  }

  stop(): void {
    if (this.tickleTimer) clearInterval(this.tickleTimer)
    this.tickleTimer = null
  }
}
