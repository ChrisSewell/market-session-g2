// Stand-in for IBKR's Client Portal Gateway (paper login), for offline tests of src/ibkr.ts.
// Response shapes follow https://www.interactivebrokers.com/campus/ibkr-api-page/cpapi-v1/
//   npx tsx dev/fake-gateway.mts [--logged-out] [--live-account]   → http://127.0.0.1:5001/v1/api
//   IBKR_GATEWAY_URL=http://127.0.0.1:5001 npx vite                 → app at /?broker=ibkr
// Orders over 50 shares get a reply prompt first, to exercise the warning card.
// Live-order rows follow a real gateway's shape (a stop's price only in orderDesc, the worst case).
// LMT/STP orders rest (listed by /iserver/account/orders, cancelled by DELETE) unless a limit is marketable.
import http from 'node:http'

let loggedIn = !process.argv.includes('--logged-out')
const ACCT = process.argv.includes('--live-account') ? 'U1234567' : 'DU1234567'
const POS = [
  { conid: 4815747, ticker: 'NVDA', name: 'NVIDIA CORP', position: 120, avgPrice: 96.4, last: 131.2, prior: 127.6 },
  { conid: 265598, ticker: 'AAPL', name: 'APPLE INC', position: 80, avgPrice: 171.2, last: 225.4, prior: 228.1 },
  { conid: 756733, ticker: 'SPY', name: 'SPDR S&P 500 ETF TRUST', position: 30, avgPrice: 489.1, last: 591.0, prior: 588.4 },
  // Not held: the app shows them as watchlist rows.
  { conid: 272093, ticker: 'MSFT', name: 'MICROSOFT CORP', position: 0, avgPrice: 0, last: 431.5, prior: 428.9 },
  { conid: 76792991, ticker: 'TSLA', name: 'TESLA INC', position: 0, avgPrice: 0, last: 338.2, prior: 345.0 },
]
let cash = 18_420.55
const snapped = new Set<number>()
const orders = new Map<string, { status: string; qty: number; px: number }>()
const replies = new Map<string, { conid: number; side: string; qty: number; type: string; price?: number; tif: string }>()
const working = new Map<string, { conid: number; ticker: string; side: string; qty: number; type: string; price: number; tif: string; status: string }>()
let seq = 1
const trades: { conid: number; side: string; size: number; price: number; trade_time_r: number }[] = []
const NODATA = 'You are trying to submit an order without having market data for this instrument. IBKR strongly recommends against this kind of blind trading.'
// Test hook state: POST /dev/fault?kind=reject|whatif|longerror|nodata|fail|slow|empty|none
let fault = 'none'
const LONG = 'Your order is not accepted because the price is outside the percentage constraints set for this account and the order would exceed the maximum position size allowed by your account configuration. Review the order and try again.'

function place(conid: number, side: string, qty: number, type = 'MKT', price?: number, tif = 'DAY') {
  const p = POS.find((x) => x.conid === conid)!
  const id = String(1000 + seq++)
  const marketable = type === 'LMT' && price !== undefined && (side === 'SELL' ? p.last >= price : p.last <= price)
  if (type !== 'MKT' && !marketable) {
    working.set(id, { conid, ticker: p.ticker, side, qty, type, price: price!, tif, status: 'PreSubmitted' })
    orders.set(id, { status: 'PreSubmitted', qty: 0, px: 0 })
    return [{ order_id: id, order_status: 'PreSubmitted', encrypt_message: '1' }]
  }
  orders.set(id, { status: 'Filled', qty, px: p.last })
  trades.push({ conid, side: side === 'BUY' ? 'B' : 'S', size: qty, price: p.last, trade_time_r: Date.now() })
  if (side === 'BUY') p.avgPrice = (p.avgPrice * p.position + p.last * qty) / (p.position + qty)
  p.position += side === 'BUY' ? qty : -qty
  cash += (side === 'BUY' ? -1 : 1) * qty * p.last
  return [{ order_id: id, order_status: 'Submitted', encrypt_message: '1' }]
}

const server = http.createServer(async (req, res) => {
  let body = ''
  for await (const c of req) body += c
  const url = new URL(req.url!, 'http://x')
  const path = url.pathname.replace(/^\/v1\/api/, '')
  const send = (s: number, b: unknown) => {
    res.writeHead(s, { 'content-type': 'application/json' })
    res.end(JSON.stringify(b))
  }
  console.log(req.method, path + url.search, req.headers.origin ? `(origin: ${req.headers.origin})` : '')
  // The real gateway refuses browser-origin requests; the dev proxy must strip them.
  if (req.headers.origin && req.headers.origin !== 'http://127.0.0.1:5001' && req.headers.origin !== 'https://localhost:5001') return send(403, { error: 'Origin not allowed' })
  // Test hook (not a gateway endpoint): move a price, then work resting orders against it.
  //   curl -X POST 'http://127.0.0.1:5001/dev/price?conid=4815747&last=124'
  if (path === '/dev/price' || url.pathname === '/dev/price') {
    const p = POS.find((x) => x.conid === Number(url.searchParams.get('conid')))
    if (!p) return send(404, { error: 'no such conid' })
    p.last = Number(url.searchParams.get('last'))
    for (const [id, w] of working) {
      if (w.conid !== p.conid) continue
      const hit = w.type === 'STP' ? (w.side === 'SELL' ? p.last <= w.price : p.last >= w.price) : w.side === 'SELL' ? p.last >= w.price : p.last <= w.price
      if (!hit) continue
      working.delete(id)
      orders.set(id, { status: 'Filled', qty: w.qty, px: p.last })
      trades.push({ conid: w.conid, side: w.side === 'BUY' ? 'B' : 'S', size: w.qty, price: p.last, trade_time_r: Date.now() })
      p.position += w.side === 'BUY' ? w.qty : -w.qty
      cash += (w.side === 'BUY' ? -1 : 1) * w.qty * p.last
    }
    return send(200, { ok: true, last: p.last })
  }
  if (url.pathname === '/dev/fault') {
    fault = url.searchParams.get('kind') ?? 'none'
    if (fault === 'empty') { for (const p of POS) p.position = 0; cash = 0 }
    return send(200, { ok: true, fault })
  }
  if (fault === 'slow') await new Promise((r) => setTimeout(r, 6000))
  if (fault === 'fail' && path.startsWith('/portfolio/')) { fault = 'none'; return send(503, { error: 'Service Unavailable' }) }
  // Stand-in for IBKR's login pages: a form that posts, sets a Secure cookie, redirects to the
  // gateway's absolute Dispatcher URL, which answers bare text (what Safari downloads).
  if (url.pathname === '/sso/Login') {
    res.writeHead(200, { 'content-type': 'text/html' })
    return res.end('<form method="post" action="/sso/Authenticator"><input name="user"><button>Log in</button></form>')
  }
  if (url.pathname === '/sso/Authenticator' && req.method === 'POST') {
    res.writeHead(302, { location: 'https://localhost:5001/sso/Dispatcher', 'set-cookie': ['x-sess-uuid=abc; Path=/; Secure; HttpOnly; Domain=localhost'] })
    return res.end()
  }
  if (url.pathname === '/sso/Dispatcher') {
    loggedIn = true
    res.writeHead(200, { 'content-type': 'application/octet-stream' })
    return res.end('Client login succeeds')
  }
  // Test hook: simulate the user logging in on the gateway's own page.
  if (url.pathname === '/dev/login' || url.pathname === '/dev/logout') {
    loggedIn = url.pathname === '/dev/login'
    return send(200, { ok: true, loggedIn })
  }
  if (path === '/tickle') return send(200, { session: 'x', iserver: { authStatus: { authenticated: loggedIn } } })
  if (path === '/iserver/auth/status') return send(200, { authenticated: loggedIn, connected: true, competing: false })
  if (!loggedIn) return send(401, { error: 'not authenticated' })
  if (path === '/iserver/accounts') return send(200, { accounts: [ACCT], selectedAccount: ACCT, isPaper: ACCT.startsWith('DU') })
  if (path === `/portfolio/${ACCT}/summary`) {
    const mv = POS.reduce((a, p) => a + p.position * p.last, 0)
    return send(200, { netliquidation: { amount: cash + mv, currency: 'USD' }, totalcashvalue: { amount: cash }, buyingpower: { amount: cash * 2 } })
  }
  if (path === `/portfolio/${ACCT}/positions/0`)
    return send(200, POS.filter((p) => p.position > 0).map((p) => ({ conid: p.conid, contractDesc: p.ticker, ticker: p.ticker, position: p.position, mktPrice: p.last, avgPrice: p.avgPrice, avgCost: p.avgPrice, mktValue: p.position * p.last, unrealizedPnl: (p.last - p.avgPrice) * p.position, assetClass: 'STK', currency: 'USD' })))
  if (path === '/iserver/account/pnl/partitioned') {
    const dpl = POS.reduce((a, p) => a + p.position * (p.last - p.prior), 0)
    return send(200, { upnl: { [`${ACCT}.Core`]: { rowType: 1, dpl, nl: 0, upl: 0 } } })
  }
  if (path === '/iserver/marketdata/snapshot') {
    const ids = (url.searchParams.get('conids') ?? '').split(',').map(Number)
    // First request per conid returns no fields, like the real gateway.
    return send(200, ids.map((id) => {
      const p = POS.find((x) => x.conid === id)!
      if (!snapped.has(id)) { snapped.add(id); return { conid: id } }
      return { conid: id, '31': String(p.last), '55': p.ticker, '7741': String(p.prior), '82': String(p.last - p.prior), '7051': p.name, '6509': 'RpB' }
    }))
  }
  if (path === '/iserver/marketdata/history') {
    const p = POS.find((x) => x.conid === Number(url.searchParams.get('conid')))!
    return send(200, { data: Array.from({ length: 78 }, (_, i) => ({ c: p.prior + ((p.last - p.prior) * i) / 77 + Math.sin(i / 5) * p.prior * 0.004 })) })
  }
  if (path === `/iserver/account/${ACCT}/orders/whatif`) {
    const o = JSON.parse(body).orders[0]
    const p = POS.find((x) => x.conid === o.conid)!
    if (fault === 'whatif') return send(200, { amount: null, warn: null, error: 'Order rejected: insufficient buying power.' })
    if (fault === 'longwarn') return send(200, { amount: { amount: (p.last * o.quantity).toFixed(2) + ' USD', commission: '1.00 USD', total: '' }, warn: '7/This order will use a large share of your available funds and may be subject to additional margin checks before it is accepted. Orders of this size can take longer to fill.', error: null })
    if (fault === 'boiler') return send(200, { amount: { amount: (p.last * o.quantity).toFixed(2) + ' USD', commission: '1.00 USD', total: '' }, warn: '14/You are about to submit a stop order. Please be aware of the various stop order types available and the risks associated with each one. For more information please click on this link.', error: null })
    if (fault === 'longerror') return send(200, { amount: null, warn: null, error: LONG })
    if (fault === 'nodata') return send(200, { amount: { amount: (p.last * o.quantity - 0.4).toFixed(2) + ' USD', commission: '1.00 USD', total: '' }, warn: NODATA, error: null })
    return send(200, { amount: { amount: (p.last * o.quantity).toFixed(2) + ' USD', commission: '1.00 USD', total: '' }, warn: o.quantity > 50 ? '<b>Large order</b> for this account.' : null, error: null })
  }
  if (path === `/iserver/account/${ACCT}/orders`) {
    const o = JSON.parse(body).orders[0]
    if (fault === 'reject') return send(200, { error: 'Order rejected - reason: The contract is not available for trading at this time.' })
    if (fault === 'nodata' && !String(body).includes('"replied"')) {
      const id = `r${seq++}`
      replies.set(id, { conid: o.conid, side: o.side, qty: o.quantity, type: o.orderType, price: o.price, tif: o.tif })
      return send(200, [{ id, message: [NODATA] }])
    }
    if (o.quantity > 50) {
      const id = `r${seq++}`
      replies.set(id, { conid: o.conid, side: o.side, qty: o.quantity, type: o.orderType, price: o.price, tif: o.tif })
      return send(200, [{ id, message: ['You are about to submit an order that is <b>larger than usual</b>. Are you sure?'] }])
    }
    return send(200, place(o.conid, o.side, o.quantity, o.orderType, o.price, o.tif))
  }
  if (path === '/iserver/account/trades') return send(200, trades)
  if (path === `/portfolio/${ACCT}/positions/invalidate`) return send(200, { message: 'success' })
  if (path === '/iserver/account/orders')
    return send(200, {
      orders: [...working].map(([id, w]) => ({ acct: ACCT, orderId: Number(id), conid: w.conid, ticker: w.ticker, side: w.side, orderType: w.type === 'STP' ? 'Stop' : 'Limit', origOrderType: w.type === 'STP' ? 'STOP' : 'LIMIT', ...(w.type === 'LMT' ? { price: w.price.toFixed(2) } : {}), orderDesc: `${w.side === 'SELL' ? 'Sell' : 'Buy'} ${w.qty} ${w.type === 'STP' ? 'Stop' : 'Limit'} ${w.price.toFixed(2)}, ${w.tif}`, order_ccp_status: 'Submitted', remainingQuantity: w.qty, totalSize: w.qty, status: w.status, timeInForce: w.tif })),
      snapshot: true,
    })
  if (req.method === 'DELETE' && path.startsWith(`/iserver/account/${ACCT}/order/`)) {
    const id = path.split('/').pop()!
    if (!working.delete(id)) return send(200, { error: 'OrderID ' + id + ' doesn\'t exist' })
    return send(200, { msg: 'Request was submitted', order_id: Number(id), conid: -1, account: ACCT })
  }
  if (path.startsWith('/iserver/reply/')) {
    const r = replies.get(path.split('/').pop()!)
    if (!r) return send(400, { error: 'reply expired' })
    replies.delete(path.split('/').pop()!)
    if (JSON.parse(body || '{}').confirmed === false) return send(200, [{ order_id: '', order_status: 'Cancelled' }])
    return send(200, place(r.conid, r.side, r.qty, r.type, r.price, r.tif))
  }
  if (path.startsWith('/iserver/account/order/status/')) {
    const o = orders.get(path.split('/').pop()!)
    return send(200, o ? { order_id: Number(path.split('/').pop()), order_status: o.status, cum_fill: String(o.qty), average_price: String(o.px), side: 'BUY', size: String(o.qty), order_type: 'MARKET' } : {})
  }
  send(404, { error: 'not found ' + path })
})
server.listen(5001, '127.0.0.1', () => console.log(`fake IBKR gateway on :5001 (${ACCT}, ${loggedIn ? 'logged in' : 'logged out'})`))
