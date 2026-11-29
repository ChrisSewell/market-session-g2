// Local stand-in for the foundation Worker + Alpaca paper API, for simulator tests of the
// real-data path. Mounts worker/ibkr.ts exactly as the foundation would, with Alpaca's
// endpoints answered from canned data (the container can't reach alpaca.markets).
//   npx tsx dev/fake-foundation.mts          → http://127.0.0.1:8787
//   VITE_FOUNDATION_URL=http://127.0.0.1:8787 npx vite
import http from 'node:http'
import mod from '../worker/ibkr.ts'

const now = Date.now()
const POS = [
  { symbol: 'NVDA', qty: '20', avg_entry_price: '118.20', current_price: '131.40', lastday_price: '128.10' },
  { symbol: 'AAPL', qty: '15', avg_entry_price: '221.00', current_price: '226.30', lastday_price: '229.05' },
  { symbol: 'SPY', qty: '10', avg_entry_price: '580.00', current_price: '596.12', lastday_price: '593.40' },
]
let empty = process.argv.includes('--empty')
let orders: Record<string, unknown> = {}
const seenClientIds = new Set<string>()
const realFetch = globalThis.fetch
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input))
  const j = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json' } })
  const key = (init?.headers as Record<string, string>)?.['APCA-API-KEY-ID']
  if (!url.host.endsWith('alpaca.markets')) return realFetch(input, init)
  if (key !== 'PKTEST') return j({ message: 'forbidden' }, 403)
  const p = url.pathname
  if (p === '/v2/account') return j({ account_number: 'PA3TEST', status: 'ACTIVE', currency: 'USD', cash: '91234.50', equity: '102345.67', last_equity: '101900.00', buying_power: '182469.00' })
  if (p === '/v2/positions') return j(empty ? [] : POS)
  if (p === '/v2/clock') return j({ is_open: true, timestamp: new Date(now).toISOString(), next_open: new Date(now + 86400e3).toISOString(), next_close: new Date(now + 3 * 3600e3).toISOString() })
  if (p === '/v2/account/portfolio/history') return j({ equity: Array.from({ length: 40 }, (_, i) => 101900 + Math.sin(i / 5) * 300 + i * 12) })
  if (p === '/v2/stocks/bars') {
    const day = new Date(now).toISOString().slice(0, 10)
    const bars: Record<string, { t: string; c: number }[]> = {}
    for (const s of url.searchParams.get('symbols')!.split(',')) {
      const base = Number(POS.find((x) => x.symbol === s)?.lastday_price ?? 100)
      bars[s] = Array.from({ length: 50 }, (_, i) => ({ t: `${day}T${String(13 + Math.floor(i / 12)).padStart(2, '0')}:${String((i % 12) * 5).padStart(2, '0')}:00Z`, c: base * (1 + Math.sin(i / 7 + s.length) * 0.02) }))
    }
    return j({ bars, next_page_token: null })
  }
  if (p.startsWith('/v2/assets/')) return j({ symbol: p.split('/').pop(), name: ({ NVDA: 'NVIDIA Corporation Common Stock', AAPL: 'Apple Inc. Common Stock', SPY: 'SPDR S&P 500 ETF Trust' } as Record<string, string>)[p.split('/').pop()!] ?? 'Thing Inc.' })
  if (p === '/v1beta1/news') return j({ news: [{ headline: `${url.searchParams.get('symbols')} rises after analysts lift price targets on data-center demand`, created_at: new Date(now - 3600e3).toISOString() }] })
  if (p === '/v2/orders' && init?.method === 'POST') {
    const b = JSON.parse(String(init.body))
    if (seenClientIds.has(b.client_order_id)) return j({ message: 'client_order_id must be unique' }, 422)
    seenClientIds.add(b.client_order_id)
    const id = `ord-${Object.keys(orders).length + 1}`
    const px = Number(POS.find((x) => x.symbol === b.symbol)?.current_price ?? 100)
    orders[id] = { id, status: 'filled', filled_qty: b.qty, filled_avg_price: String(px), symbol: b.symbol, side: b.side }
    if (empty) { empty = false }
    return j({ ...(orders[id] as object), status: 'new', filled_qty: '0' })
  }
  if (p.startsWith('/v2/orders/')) return j(orders[p.split('/').pop()!])
  return j({ message: 'not found ' + p }, 404)
}) as typeof fetch

let savedKey: string | null = process.argv.includes('--unlinked') ? null : 'PKTEST:secret'
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url!, 'http://x')
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
  const send = (s: number, b: unknown) => { res.writeHead(s, { 'content-type': 'application/json', ...cors }); res.end(JSON.stringify(b)) }
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end() }
  let body = ''
  for await (const c of req) body += c
  console.log(req.method, url.pathname + url.search)
  if (url.pathname === '/v1/device/register') return send(200, { token: 'dev-token', deviceId: 'dev1', tier: 'free' })
  if (url.pathname === '/v1/device/me') return send(200, { id: 'dev1', app: 'ibkr', tier: 'free', keys: savedKey ? ['alpaca'] : [] })
  if (url.pathname === '/v1/link/start') return send(200, { code: 'ABCD', expiresAt: new Date(Date.now() + 1800e3).toISOString(), linkUrl: 'http://127.0.0.1:8787/l/ABCD' })
  if (url.pathname === '/l/ABCD') { savedKey = 'PKTEST:secret'; return send(200, { ok: 'keys saved (fake)' }) }
  if (url.pathname.startsWith('/v1/device/keys/') && req.method === 'DELETE') { savedKey = null; return send(200, { providers: [] }) }
  if (url.pathname.startsWith('/v1/ibkr/')) {
    const ctx = {
      path: url.pathname.slice('/v1/ibkr'.length),
      userKey: async (p: string) => (p === 'alpaca' ? savedKey ?? undefined : undefined),
      json: (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json' } }),
      error: (code: string, message: string, s: number) => new Response(JSON.stringify({ error: code, message }), { status: s, headers: { 'content-type': 'application/json' } }),
    }
    const r = await mod.fetch(new Request('http://x' + req.url, { method: req.method, body: body || undefined, headers: { 'content-type': 'application/json' } }), {}, ctx)
    res.writeHead(r.status, { 'content-type': 'application/json', ...cors })
    return res.end(await r.text())
  }
  send(404, { error: 'not_found' })
})
server.listen(8787, '127.0.0.1', () => console.log('fake foundation on :8787'))
