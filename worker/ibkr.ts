// Market Session app module for the shared foundation Worker, mounted at /v1/ibkr/*.
// CANONICAL COPY: g2-foundation worker/src/apps/ibkr.ts (mounted at dd1267b; it throws the
// foundation's KeyRequired and reads ALPACA_BASE_URL/ALPACA_DATA_URL for tests). This file is
// the reference used by dev/fake-foundation.mts; keep the two in sync.
//
// Real data comes from the USER'S OWN free Alpaca paper account. Their keys are stored by
// the foundation's guided key setup as provider 'alpaca' (value "KEYID:SECRET"), or sent
// per request in the `x-g2f-key-alpaca` header. Nothing here uses an operator key, so no
// user can ever bill Chris. Paper only: the live endpoint is never called.
//
// Routes (device auth already done by the foundation):
//   GET  /status              → { linked: boolean, account?: { id, status } }
//   GET  /session             → Session (src/model.ts shape) built from account, positions,
//                               clock, today's 5-min bars and the 1D portfolio history
//   POST /order {symbol, side, qty, clientOrderId}  → OrderResult (waits ≤ 6 s for a fill)
//   GET  /why?symbol=NVDA&pct=-3.2 → { text, headlines[] } two sentences from today's news

// Minimal local view of the foundation's AppModule context (see INTERFACES.md §10).
interface Ctx {
  path: string
  userKey(provider: string): Promise<string | undefined> | string | undefined
  claude?(args: { prompt: string; system?: string; maxTokens?: number; model?: string }): Promise<{ text: string }>
  json(data: unknown, status?: number): Response
  error(code: string, message: string, status: number): Response
}

const TRADE = 'https://paper-api.alpaca.markets'
const DATA = 'https://data.alpaca.markets'

class Upstream extends Error {
  constructor(public status: number, message: string) {
    super(message)
  }
}

async function creds(ctx: Ctx): Promise<{ id: string; secret: string } | null> {
  const raw = (await ctx.userKey('alpaca'))?.trim()
  if (!raw) return null
  const i = raw.indexOf(':')
  if (i < 1) return null
  return { id: raw.slice(0, i).trim(), secret: raw.slice(i + 1).trim() }
}

async function alpaca<T>(c: { id: string; secret: string }, url: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'APCA-API-KEY-ID': c.id,
      'APCA-API-SECRET-KEY': c.secret,
      accept: 'application/json',
      ...(init.body ? { 'content-type': 'application/json' } : {}),
    },
  })
  if (!res.ok) {
    let msg = `${res.status}`
    try {
      const j = (await res.json()) as { message?: string }
      if (j.message) msg = j.message
    } catch {
      /* not json */
    }
    throw new Upstream(res.status, msg)
  }
  return (await res.json()) as T
}

/** Stable numeric id per symbol: the app keys positions by a number (IBKR's conid). */
export function symbolId(sym: string): number {
  let h = 2166136261
  for (let i = 0; i < sym.length; i++) h = Math.imul(h ^ sym.charCodeAt(i), 16777619)
  return (h >>> 0) % 2_000_000_000
}

const num = (x: unknown): number => {
  const n = typeof x === 'string' ? parseFloat(x) : typeof x === 'number' ? x : NaN
  return Number.isFinite(n) ? n : 0
}

interface AAccount { account_number: string; status: string; currency: string; cash: string; equity: string; last_equity: string; buying_power: string }
interface APosition { symbol: string; qty: string; avg_entry_price: string; current_price: string; lastday_price: string }
interface AClock { is_open: boolean; next_open: string; next_close: string; timestamp: string }
interface ABar { t: string; c: number }
interface AHistory { equity: (number | null)[] }
interface AOrder { id: string; status: string; filled_qty: string; filled_avg_price: string | null; symbol: string; side: string }
interface AAsset { symbol: string; name: string }

// Company names change rarely: cache per Worker isolate.
const NAMES = new Map<string, string>()
/** "NVIDIA Corporation Common Stock" → "NVIDIA"; "SPDR S&P 500 ETF Trust" → "SPDR S&P 500 ETF". */
export function shortName(name: string): string {
  let n = name.replace(/\b(Class [A-Z] )?(Common Stock|Ordinary Shares|American Depositary Shares|Capital Stock)\b.*$/i, '').trim()
  for (let i = 0; i < 2; i++) n = n.replace(/,?\s*\b(Inc|Incorporated|Corp|Corporation|Co|Company|Ltd|Limited|plc|Holdings|Trust)\.?$/i, '').trim()
  return n.replace(/\s+/g, ' ')
}
async function names(c: { id: string; secret: string }, symbols: string[]): Promise<void> {
  const missing = symbols.filter((s) => !NAMES.has(s)).slice(0, 10)
  await Promise.all(
    missing.map(async (s) => {
      try {
        const a = await alpaca<AAsset>(c, `${TRADE}/v2/assets/${encodeURIComponent(s)}`)
        NAMES.set(s, shortName(a.name || s) || s)
      } catch {
        /* show the bare symbol */
      }
    }),
  )
}

interface ANews { news: { headline: string; summary?: string; created_at: string; source?: string }[] }

/** Phase in the app's terms. Alpaca's clock only says open/closed, so pre/post come from ET time. */
function phaseOf(clock: AClock): { phase: 'pre' | 'open' | 'post' | 'closed'; nextChangeAt: number } {
  if (clock.is_open) return { phase: 'open', nextChangeAt: Date.parse(clock.next_close) }
  const now = Date.parse(clock.timestamp)
  const et = new Date(new Date(now).toLocaleString('en-US', { timeZone: 'America/New_York' }))
  const mins = et.getHours() * 60 + et.getMinutes()
  const day = et.getDay()
  const weekday = day >= 1 && day <= 5
  const nextOpen = Date.parse(clock.next_open)
  const sameDayOpen = nextOpen - now < 12 * 3600_000
  if (weekday && mins >= 240 && mins < 570 && sameDayOpen) return { phase: 'pre', nextChangeAt: nextOpen }
  if (weekday && mins >= 960 && mins < 1200) return { phase: 'post', nextChangeAt: nextOpen }
  return { phase: 'closed', nextChangeAt: nextOpen }
}

async function session(c: { id: string; secret: string }) {
  const [acct, positions, clock, hist] = await Promise.all([
    alpaca<AAccount>(c, `${TRADE}/v2/account`),
    alpaca<APosition[]>(c, `${TRADE}/v2/positions`),
    alpaca<AClock>(c, `${TRADE}/v2/clock`),
    alpaca<AHistory>(c, `${TRADE}/v2/account/portfolio/history?period=1D&timeframe=5Min`).catch(() => ({ equity: [] })),
  ])
  // Today's 5-min bars for the sparklines (free IEX feed). Start at 04:00 ET of the session day.
  const symbols = positions.map((p) => p.symbol)
  await names(c, symbols)
  const bars: Record<string, ABar[]> = {}
  if (symbols.length) {
    const start = new Date(Date.parse(clock.timestamp) - 20 * 3600_000).toISOString()
    try {
      let token: string | undefined
      for (let page = 0; page < 5; page++) {
        const q = new URLSearchParams({ symbols: symbols.join(','), timeframe: '5Min', start, feed: 'iex', limit: '10000' })
        if (token) q.set('page_token', token)
        const r = await alpaca<{ bars: Record<string, ABar[]>; next_page_token?: string | null }>(c, `${DATA}/v2/stocks/bars?${q}`)
        for (const [s, b] of Object.entries(r.bars ?? {})) (bars[s] ??= []).push(...b)
        token = r.next_page_token ?? undefined
        if (!token) break
      }
    } catch {
      /* sparklines are optional */
    }
  }
  const lastDay = (s: string) => {
    const b = bars[s] ?? []
    if (!b.length) return []
    const day = b[b.length - 1].t.slice(0, 10)
    return b.filter((x) => x.t.startsWith(day)).map((x) => x.c)
  }
  const equity = num(acct.equity)
  return {
    account: {
      id: acct.account_number,
      mode: 'paper',
      currency: acct.currency || 'USD',
      netLiq: equity,
      netLiqPrevClose: num(acct.last_equity) || equity,
      cash: num(acct.cash),
      buyingPower: num(acct.buying_power),
      intraday: (hist.equity ?? []).filter((x): x is number => typeof x === 'number' && x > 0),
    },
    market: phaseOf(clock),
    positions: positions
      .filter((p) => num(p.qty) > 0) // the app has no short-selling screens
      .map((p) => ({
        conid: symbolId(p.symbol),
        symbol: p.symbol,
        name: NAMES.get(p.symbol) ?? p.symbol,
        qty: num(p.qty),
        avgCost: num(p.avg_entry_price),
        last: num(p.current_price),
        prevClose: num(p.lastday_price) || num(p.current_price),
        intraday: lastDay(p.symbol),
      })),
    asOf: Date.now(),
    // IEX-only quotes are real-time but cover a slice of volume; not "delayed".
    delayed: false,
  }
}

async function order(c: { id: string; secret: string }, body: { symbol?: string; side?: string; qty?: number; clientOrderId?: string }) {
  const symbol = String(body.symbol ?? '').toUpperCase()
  const side = body.side === 'SELL' ? 'sell' : body.side === 'BUY' ? 'buy' : ''
  const qty = Number(body.qty)
  if (!/^[A-Z.]{1,10}$/.test(symbol) || !side || !Number.isInteger(qty) || qty < 1 || !body.clientOrderId)
    throw new Upstream(400, 'Bad order request.')
  // client_order_id is unique per account at Alpaca, so a retried or repeated press can
  // never create a second order for the same confirm card.
  const placed = await alpaca<AOrder>(c, `${TRADE}/v2/orders`, {
    method: 'POST',
    body: JSON.stringify({ symbol, qty: String(qty), side, type: 'market', time_in_force: 'day', client_order_id: String(body.clientOrderId).slice(0, 48) }),
  })
  let o = placed
  for (let i = 0; i < 12 && !['filled', 'rejected', 'canceled', 'expired'].includes(o.status); i++) {
    await new Promise((r) => setTimeout(r, 500))
    o = await alpaca<AOrder>(c, `${TRADE}/v2/orders/${o.id}`)
  }
  const filled = num(o.filled_qty)
  const verb = side === 'sell' ? 'Sold' : 'Bought'
  const status = o.status === 'filled' ? 'filled' : o.status === 'rejected' ? 'rejected' : o.status === 'canceled' || o.status === 'expired' ? 'cancelled' : 'submitted'
  const message =
    status === 'filled' ? `${verb} ${filled} ${symbol}`
    : status === 'submitted' ? `Order sent. It fills when the market opens.`
    : `Order ${status}.`
  return { status, filledQty: filled, avgPrice: num(o.filled_avg_price), message, orderId: o.id }
}

async function why(ctx: Ctx, c: { id: string; secret: string }, symbol: string, pct: number) {
  const q = new URLSearchParams({ symbols: symbol, limit: '5', sort: 'desc' })
  const r = await alpaca<ANews>(c, `${DATA}/v1beta1/news?${q}`).catch(() => ({ news: [] }) as ANews)
  const recent = r.news.filter((n) => Date.now() - Date.parse(n.created_at) < 3 * 86400_000)
  const headlines = recent.slice(0, 3).map((n) => n.headline)
  if (!headlines.length) return { text: 'No fresh headlines. It may be moving with the market.', headlines }
  // Free-tier LLM (Workers AI) or the user's own key; never Chris's. Falls back to the headline.
  if (ctx.claude) {
    try {
      const dir = pct >= 0 ? `up ${pct.toFixed(1)}%` : `down ${Math.abs(pct).toFixed(1)}%`
      const out = await ctx.claude({
        system: 'You explain stock moves for a glanceable smart-glasses display. Two short plain sentences, max 160 characters total. No advice. Only use the headlines given.',
        prompt: `${symbol} is ${dir} today. Recent headlines:\n${recent.slice(0, 5).map((n) => `- ${n.headline}`).join('\n')}\nWhy is it moving?`,
        maxTokens: 120,
        model: 'fast',
      })
      if (out.text?.trim()) return { text: out.text.trim(), headlines }
    } catch {
      /* 402 or quota: fall through */
    }
  }
  return { text: headlines[0], headlines }
}

const mod = {
  name: 'ibkr',
  async fetch(req: Request, _env: unknown, ctx: Ctx): Promise<Response> {
    const c = await creds(ctx)
    const url = new URL(req.url)
    try {
      if (ctx.path === '/status') {
        if (!c) return ctx.json({ linked: false })
        const a = await alpaca<AAccount>(c, `${TRADE}/v2/account`)
        return ctx.json({ linked: true, account: { id: a.account_number, status: a.status } })
      }
      if (!c) return ctx.error('key_required', 'Connect your free Alpaca paper account first.', 402)
      if (ctx.path === '/session' && req.method === 'GET') return ctx.json(await session(c))
      if (ctx.path === '/order' && req.method === 'POST') return ctx.json(await order(c, await req.json()))
      if (ctx.path === '/why' && req.method === 'GET') {
        const sym = (url.searchParams.get('symbol') ?? '').toUpperCase()
        if (!/^[A-Z.]{1,10}$/.test(sym)) return ctx.error('bad_request', 'symbol required', 400)
        return ctx.json(await why(ctx, c, sym, num(url.searchParams.get('pct'))))
      }
      return ctx.error('not_found', 'No such route.', 404)
    } catch (e) {
      if (e instanceof Upstream) {
        if (e.status === 401 || e.status === 403) return ctx.error('alpaca_auth', 'Alpaca rejected the keys. Re-enter your paper keys.', 409)
        if (e.status === 400 || e.status === 422) return ctx.error('alpaca_rejected', e.message, 422)
        if (e.status === 429) return ctx.error('alpaca_rate', 'Alpaca is rate-limiting. Try again in a minute.', 429)
        return ctx.error('alpaca_error', e.message, 502)
      }
      throw e
    }
  },
}
export default mod

/**
 * Key-setup card for the foundation's guided page (add to its provider table as 'alpaca').
 * The test call is free: GET /v2/account on the paper endpoint.
 */
export const ALPACA_PROVIDER = {
  id: 'alpaca',
  name: 'Alpaca paper trading',
  unlocks: 'your own practice portfolio with live quotes',
  getKeyUrl: 'https://app.alpaca.markets/paper/dashboard/overview',
  steps: [
    'Sign up free at alpaca.markets with your email (no deposit for paper trading).',
    'Open your Paper account and find "API Keys" on the home page.',
    'Press "Generate New Keys" and copy both the Key and the Secret.',
    'Paste them below as KEY:SECRET.',
  ],
  format: 'KEYID:SECRET',
  async test(key: string): Promise<{ ok: boolean; message?: string }> {
    const i = key.indexOf(':')
    if (i < 1) return { ok: false, message: 'Paste the Key, a colon, then the Secret.' }
    const res = await fetch(`${TRADE}/v2/account`, {
      headers: { 'APCA-API-KEY-ID': key.slice(0, i).trim(), 'APCA-API-SECRET-KEY': key.slice(i + 1).trim() },
    })
    if (res.ok) return { ok: true }
    return { ok: false, message: res.status === 401 || res.status === 403 ? 'Those keys didn’t work. Use your Paper keys, not Live.' : `Alpaca said ${res.status}.` }
  },
}
