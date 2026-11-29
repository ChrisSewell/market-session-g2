// Canned Coinbase Exchange public API for offline tests (the cloud container can't reach
// api.exchange.coinbase.com). Dev builds only: main.ts loads it for `?cbfake`.
const BASE: Record<string, [number, number]> = {
  // symbol: [24h open, last]
  BTC: [96_400, 98_215.5],
  ETH: [3_610, 3_542.1],
  SOL: [238.2, 251.94],
  XRP: [1.42, 1.391],
  DOGE: [0.401, 0.4183],
  LINK: [24.1, 25.77],
  AVAX: [44.5, 43.18],
  ADA: [1.05, 1.0874],
}

export function fakeCoinbaseFetch(): typeof fetch {
  let tick = 0
  return (async (input: RequestInfo | URL) => {
    const url = new URL(String(input))
    const m = url.pathname.match(/^\/products\/([A-Z]+)-USD\/(stats|candles|ticker)$/)
    const j = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json' } })
    if (!m || !BASE[m[1]]) return j({ message: 'NotFound' }, 404)
    const [open, last0] = BASE[m[1]]
    tick++
    const last = last0 * (1 + Math.sin(tick / 9 + m[1].length) * 0.0015)
    if (m[2] === 'stats') return j({ open: String(open), last: String(last), high: String(Math.max(open, last) * 1.01), low: String(Math.min(open, last) * 0.99), volume: '12345.6', volume_30day: m[1] === 'SOL' ? '150000' : '370000' })
    if (m[2] === 'ticker') return j({ price: String(last) })
    const now = Math.floor(Date.now() / 1000)
    const rows = Array.from({ length: 96 }, (_, i) => {
      const t = now - i * 900
      const f = (95 - i) / 95
      const c = open + (last0 - open) * f + Math.sin(i / 6 + m[1].length) * open * 0.006
      return [t, c * 0.998, c * 1.002, c, c, 10]
    })
    return j(rows)
  }) as typeof fetch
}
