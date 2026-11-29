// Unit checks for the pure logic (amount parsing, size presets, digit picker).
import assert from 'node:assert/strict'
import { parseAmount } from '../src/amount'
import { sellOptions, buyOptions, stepDigit, digitsToNumber, pickerWidth, maxBuyQty } from '../src/safety'

const eq = (a: unknown, b: unknown, m: string) => assert.deepEqual(a, b, m)
eq(parseAmount('272', 300), { qty: 272, side: undefined }, 'digits')
eq(parseAmount('Sell 272 shares.', 300), { qty: 272, side: 'SELL' }, 'sell digits')
eq(parseAmount('two hundred seventy two', 300), { qty: 272, side: undefined }, 'words')
eq(parseAmount('buy one thousand and five', 0), { qty: 1005, side: 'BUY' }, 'thousand')
eq(parseAmount('sell half', 301), { qty: 150, side: 'SELL' }, 'half')
eq(parseAmount('all of it', 300), { qty: 300, side: undefined }, 'all')
eq(parseAmount('um what', 300), null, 'nothing')
eq(parseAmount('sell a hundred', 300), { qty: 100, side: 'SELL' }, 'a hundred')
eq(parseAmount("I won.", 300), { qty: 1, side: 'BUY' }, 'G2: "buy one" heard as "I won"')
eq(parseAmount('by two', 300), { qty: 2, side: 'BUY' }, 'by two')
eq(parseAmount('sell for', 300), { qty: 4, side: 'SELL' }, 'sell for')
eq(parseAmount('bye ten shares', 300), { qty: 10, side: 'BUY' }, 'bye ten')
eq(parseAmount('cell 20', 300), { qty: 20, side: 'SELL' }, 'cell 20')
eq(parseAmount('I think so', 300), null, 'leading I without a number stays nothing')
eq(parseAmount('Five.', 300), { qty: 5, side: undefined }, 'word number with a full stop')
eq(parseAmount('sell 2.5', 300), { qty: 2, side: 'SELL' }, 'decimal unchanged')

eq(sellOptions(300).map((o) => o.qty), [75, 150, 225, 300, null], 'sell presets 300')
eq(sellOptions(2).map((o) => o.qty), [1, 2, null], 'sell presets 2 (dedupe)')
eq(sellOptions(1).map((o) => o.qty), [1], 'sell presets 1')
eq(buyOptions(120, 50).map((o) => o.qty), [12, 30, null], 'buy presets capped')
eq(maxBuyQty(100, 5000, 25000), 50, 'max buy by cash')

eq(pickerWidth(300), 3, 'width')
let d = [0, 0, 0]
d = stepDigit(d, 0, 1, 300); d = stepDigit(d, 0, 1, 300)
eq(d, [2, 0, 0], 'hundreds up twice')
d = stepDigit(d, 1, -1, 300); d = stepDigit(d, 1, -1, 300); d = stepDigit(d, 1, -1, 300)
eq(d, [2, 7, 0], 'tens wrap down 0→9→8→7')
d = stepDigit(d, 2, 1, 300); d = stepDigit(d, 2, 1, 300)
eq(digitsToNumber(d), 272, '272 of 300')
eq(stepDigit([3, 0, 0], 0, 1, 300), [0, 0, 0], 'leading wraps within 0..3')
eq(stepDigit([3, 0, 0], 1, 1, 300), [3, 0, 0], 'tens locked at max prefix')
eq(stepDigit([2, 9, 9], 0, 1, 300), [3, 0, 0], 'clamps to max')
// Limit / stop presets and checks.
{
  const { termsOptions, stopOptions, checkOrder, roundPrice } = await import('../src/safety')
  const { parseOrders } = await import('../src/ibkr')
  eq(termsOptions('SELL', 131.2).map((o) => [o.type, o.price]), [['MKT', undefined], ['LMT', 132.51], ['LMT', 135.14]], 'sell limits above')
  eq(termsOptions('BUY', 100).map((o) => o.price), [undefined, 99, 97], 'buy limits below')
  eq(stopOptions(131.2, 96.4).map((o) => o.price), [124.64, 118.08, 96.4], 'stops incl. at cost')
  eq(stopOptions(100, 99).length, 2, 'no at-cost stop when barely up')
  eq(roundPrice(0.123456), 0.1235, 'sub-dollar ticks')
  const acct = { id: 'DU1', mode: 'paper' as const, currency: 'USD', netLiq: 1e5, netLiqPrevClose: 1e5, cash: 5000, buyingPower: 1e4, intraday: [] }
  const pos = { conid: 1, symbol: 'X', name: 'X', qty: 100, avgCost: 50, last: 100, prevClose: 100, intraday: [] }
  const req = (o: object) => ({ conid: 1, symbol: 'X', side: 'SELL' as const, qty: 100, type: 'MKT' as const, ...o })
  eq(checkOrder(req({ type: 'STP', price: 95 }), acct, pos).ok, true, 'stop below ok')
  eq(checkOrder(req({ type: 'STP', price: 101 }), acct, pos).ok, false, 'stop above rejected')
  eq(checkOrder(req({ qty: 60 }), acct, pos, 25000, 'stock', 50).ok, false, 'reserved shares block oversell')
  eq(checkOrder(req({ qty: 50 }), acct, pos, 25000, 'stock', 50).ok, true, 'free shares sell')
  eq(checkOrder(req({ side: 'BUY', qty: 52, type: 'LMT', price: 95 }), acct, pos).ok, true, 'limit buy sized at limit price')
  eq(
    parseOrders([
      { orderId: 7, conid: 1, ticker: 'X', side: 'SELL', orderType: 'Stop', auxPrice: '95', remainingQuantity: 100, status: 'PreSubmitted', timeInForce: 'GTC' },
      { orderId: 8, conid: 1, ticker: 'X', side: 'BUY', orderType: 'Limit', price: '90.5', totalSize: 5, status: 'Submitted', timeInForce: 'DAY' },
      { orderId: 9, conid: 1, side: 'BUY', orderType: 'Limit', price: '90', totalSize: 5, status: 'Cancelled' },
    ]).map((o) => [o.orderId, o.type, o.side, o.price, o.qty, o.tif]),
    [['7', 'STP', 'SELL', 95, 100, 'GTC'], ['8', 'LMT', 'BUY', 90.5, 5, 'DAY']],
    'parse working orders',
  )
  // Shapes from a real gateway (ibind's recorded responses) and a stop with its price only in orderDesc.
  eq(
    parseOrders([
      { orderId: 1210386759, conid: 756733, ticker: 'SPY', side: 'BUY', orderType: 'Limit', origOrderType: 'LIMIT', price: '457.00', remainingQuantity: 1.0, totalSize: 1.0, status: 'PreSubmitted', order_ccp_status: 'Submitted', timeInForce: 'GTC', orderDesc: 'Buy 1 Limit 457.00, GTC' },
      { orderId: 5, conid: 265598, ticker: 'AAPL', side: 'SELL', orderType: 'Stop', origOrderType: 'STOP', remainingQuantity: 80, status: 'PreSubmitted', timeInForce: 'GTC', orderDesc: 'Sell 80 Stop 214.13, GTC' },
      { orderId: 6, conid: 265598, ticker: 'AAPL', side: 'SELL', orderType: 'Market', origOrderType: 'MARKET', remainingQuantity: 0, totalSize: 5, status: 'Filled', timeInForce: 'GTC' },
    ]).map((o) => [o.orderId, o.type, o.price, o.qty]),
    [['1210386759', 'LMT', 457, 1], ['5', 'STP', 214.13, 80]],
    'parse real gateway shapes',
  )
}
// Alerts.
{
  const { evaluate, alertOptions } = await import('../src/alerts')
  const t = Date.UTC(2026, 10, 25, 17)
  const mk = (last: number, qty = 100, orders: object[] = []) => ({
    account: { id: 'DU1', mode: 'paper' as const, currency: 'USD', netLiq: 0, netLiqPrevClose: 0, cash: 0, buyingPower: 0, intraday: [] },
    market: { phase: 'open' as const, nextChangeAt: 0 },
    positions: qty ? [{ conid: 1, symbol: 'X', name: 'X', qty, avgCost: 50, last, prevClose: 100, intraday: [] }] : [],
    asOf: t, delayed: false, orders: orders as never[],
  })
  eq(alertOptions(100).map((o) => [o.dir, o.price]), [['above', 103], ['below', 97], ['above', 105], ['below', 95]], 'alert presets')
  const rule = { id: 'r', conid: 1, symbol: 'X', dir: 'above' as const, price: 102 }
  let r = evaluate(null, mk(101), { rules: [rule], seen: [] })
  eq([r.alerts.length, r.state.rules.length], [0, 1], 'rule not hit')
  r = evaluate(mk(101), mk(102.5), r.state)
  eq([r.alerts[0]?.title, r.state.rules.length], ['X rose to $102.00', 0], 'rule fires once and is removed')
  r = evaluate(null, mk(104), { rules: [], seen: [] }, true)
  eq(r.alerts.length, 0, 'first load is quiet')
  r = evaluate(mk(104), mk(104.2), r.state)
  eq(r.alerts.length, 0, 'move already seen today')
  r = evaluate(mk(104.2), mk(106), r.state)
  eq(r.alerts.map((a) => a.title), ['X is up 6.0% today'], '5% level fires')
  const stop = { orderId: '9', conid: 1, symbol: 'X', side: 'SELL', qty: 100, type: 'STP', price: 95, tif: 'GTC' }
  r = evaluate(mk(96, 100, [stop]), mk(94.9, 0), { rules: [], seen: ['2026-11-25:1:0.03:down', '2026-11-25:1:0.05:down'] })
  eq(r.alerts.map((a) => a.title), ['X stop sell $95.00 filled'], 'stop fill alert')
  r = evaluate(mk(96, 100, [stop]), mk(96, 100), { rules: [], seen: ['2026-11-25:1:0.03:down'] })
  eq(r.alerts.length, 0, 'cancelled order is not a fill')
}
// Market calendar (ET; Nov 2026 is UTC-5).
{
  const { marketAt } = await import('../src/market')
  const et = (d: string, hm: string) => Date.parse(`${d}T${hm}:00-05:00`)
  eq(marketAt(et('2026-11-25', '12:00')).phase, 'open', 'normal Wednesday')
  eq(marketAt(et('2026-11-26', '12:00')).phase, 'closed', 'Thanksgiving closed')
  eq(new Date(marketAt(et('2026-11-25', '20:30')).nextChangeAt).toISOString(), '2026-11-27T09:00:00.000Z', 'reopens Friday 4 AM ET')
  eq(marketAt(et('2026-11-27', '13:30')).phase, 'post', 'half day: after hours from 1 PM')
  eq(new Date(marketAt(et('2026-11-27', '12:00')).nextChangeAt).toISOString(), '2026-11-27T18:00:00.000Z', 'half day closes 1 PM ET')
  eq(marketAt(et('2026-11-27', '17:30')).phase, 'closed', 'half day: post ends 5 PM')
  eq(new Date(marketAt(et('2026-11-27', '17:30')).nextChangeAt).toISOString(), '2026-11-30T09:00:00.000Z', 'then Monday')
}
{
  const { buyOptions } = await import('../src/safety')
  eq(buyOptions(0, 12).map((o) => o.qty), [1, 5, 10, null], 'watch row buy presets')
}
{
  const { isPaperAccount } = await import('../src/ibkr')
  eq([isPaperAccount('DU1234567'), isPaperAccount('DUA123456'), isPaperAccount('U1234567'), isPaperAccount('DUA123456', false), isPaperAccount('U1', true)], [true, true, false, false, true], 'paper account detection')
}
// Nothing the glasses show may be cut off ("…"): notes wrap, long notes get their own card.
{
  const { getTextWidth } = await import('@evenrealities/pretext')
  const { innerWidth, CONFIRM, DETAIL, AMOUNT } = await import('../src/glasses/geometry')
  const { confirmScreen, toastFits } = await import('../src/glasses/screens')
  const fits = (t: string, w: number, what: string) => assert.ok(getTextWidth(t) <= w, `${what} is cut off: "${t}" (${getTextWidth(t)} > ${w} px)`)
  // Fixed one-line notes, at their box widths.
  for (const t of ['Not enough cash to buy more.', 'Nothing to sell.', 'All your shares are already in open orders.', 'Order cancelled.', 'Order cancelled (timed out).', 'Alert removed.', 'All 10,000 shares are in open orders. Cancel one to sell.', 'Alert set: GOOGL above $1,234.56. Keep the app open.'])
    fits(t, innerWidth(DETAIL.footer), 'detail toast')
  for (const r of ['Trading is paper-only in this app.', 'Quantity must be a whole number.', 'Pick an amount.', 'The smallest order is $1.', 'Can’t sell more than you hold.', 'Market orders only here.', 'Pick a price.', 'A stop must be below the current price.', 'A buy stop must be above the current price.', 'Over your $25,000 order limit.', 'Not enough cash for this buy.'])
    fits(`Not sent: ${r}`, innerWidth(DETAIL.footer), 'order check')
  for (const t of ['Pick at least $1 (swipe up on a digit).', 'Pick at least 1 share (swipe up on a digit).', '▲▼ change digit    [●] review order    [●●] back'])
    fits(t, innerWidth(AMOUNT.info), 'amount line')
  eq(toastFits('Not sent: ' + 'IBKR said something very long about this order and its margin requirements today.'), false, 'long IBKR error goes to a full card')
  // Confirm card with notes of every length: no cut text, and the order rows above stay.
  const pv = (type: 'MKT' | 'LMT' | 'STP', warnings: string[]) => ({
    token: 't', warnings, estPrice: 151.25, estValue: 15125, estCommission: 1,
    request: { conid: 1, symbol: 'NVDA', side: type === 'STP' ? 'SELL' : 'BUY', qty: 100, type, price: type === 'MKT' ? undefined : 140, tif: 'DAY' },
  }) as any
  const notes = ['Market closed. Fill price may differ.', 'This order will be routed outside regular trading hours and may not fill at your price.', 'You are about to submit an order that is larger than your usual size. Your order value is high relative to your account and it may move the market. Check it carefully before you confirm it.']
  for (const type of ['MKT', 'LMT', 'STP'] as const) for (const n of notes) {
    for (const tok of ['t', 'reply:1']) {
    const t = confirmScreen({ ...pv(type, [n]), token: tok }, 0, 15).payload.text!
    const values = String(t.find((c: any) => c.containerName === 'values' || c.name === 'values')?.content ?? (t as any[]).map((c) => c.content).join('\n'))
    const all = (t as any[]).filter((c) => !String(c.content ?? '').includes('[●●]')).map((c) => String(c.content ?? '')).join('\n')
    assert.ok(!all.includes('…'), `confirm ${type} cuts "${n.slice(0, 30)}": ${all}`)
    assert.ok(values.split('\n').length <= 4, 'confirm values stay at 4 rows')
    for (const w of n.split(' ')) assert.ok(all.includes(w), `note word "${w}" shown`)
    }
  }
  const short = confirmScreen(pv('MKT', [notes[0]]), 0, 15).payload.text!.map((c: any) => String(c.content ?? '')).join('\n')
  assert.ok(short.includes('You’ll hold') && short.includes('Price (est.)'), 'short note keeps price and holding')
}
{
  const { marketStatus } = await import('../src/glasses/screens')
  const now = Date.parse('2026-11-25T21:50:00-05:00')
  const mk = (at: string) => ({ market: { phase: 'closed', nextChangeAt: Date.parse(at) } }) as any
  eq(marketStatus(mk('2026-11-27T04:00:00-05:00'), now), '○ Opens Fri', 'closed, far: weekday')
  eq(marketStatus(mk('2026-11-26T04:00:00-05:00'), now), '○ Opens 6h 10m', 'closed, near: countdown')
}
{
  const { todayPnl } = await import('../src/ibkr')
  const { lastCloseAt } = await import('../src/market')
  const since = lastCloseAt(Date.parse('2026-11-25T21:50:00-05:00'))
  eq(new Date(since).toISOString(), '2026-11-25T21:00:00.000Z', 'last close is Wed 4 PM ET')
  eq(new Date(lastCloseAt(Date.parse('2026-11-26T12:00:00-05:00'))).toISOString(), '2026-11-25T21:00:00.000Z', 'holiday: still Wed close')
  const t = (side: string, size: number, price: number, at = since + 3_600_000) => ({ conid: 1, side, size, price, trade_time_r: at })
  // Bought all 100 tonight at 151.26, now 151.25, prev close 155.41: day P&L is -$1, not -$416.
  eq(Math.round(todayPnl(1, 100, 151.25, 155.41, [t('B', 100, 151.26)], since)!), -1, 'bought today')
  eq(todayPnl(1, 100, 151.25, 155.41, [t('B', 100, 151.26, since - 1000)], since), undefined, 'old trade ignored')
  // Held 100 over the close, sold 25 today at 152: 75 × (151.25-155.41) + 25 × (152-155.41).
  eq(Math.round(todayPnl(1, 75, 151.25, 155.41, [t('S', 25, 152)], since)! * 100) / 100, Math.round((75 * (151.25 - 155.41) + 25 * (152 - 155.41)) * 100) / 100, 'sold some today')
  // Round trip today: bought 25 at 151.30, sold them at 151.22, still hold 100 bought today at 151.26.
  eq(Math.round(todayPnl(1, 100, 151.20, 155.38, [t('B', 100, 151.26), t('B', 25, 151.30), t('S', 25, 151.22)], since)! * 100) / 100, Math.round((100 * (151.20 - 151.26) + 25 * (151.22 - 151.30)) * 100) / 100, 'bought and sold today')
  // AAPL round trip of 1 share, now flat: the small loss, not the day move.
  eq(Math.round(todayPnl(2, 0, 277, 280, [{ ...t('B', 1, 277.4), conid: 2 }, { ...t('S', 1, 277.1), conid: 2 }], since)! * 100) / 100, -0.3, 'flat after round trip')
}
{
  const { cleanNote } = await import('../src/ibkr')
  eq(cleanNote('14/You are about to submit a stop order. Please be aware of the various stop order types available and the risks associated with each one. For more information please click on this link.'), 'In a fast market a stop can fill below its price.', 'stop boilerplate')
  eq(cleanNote('If your order is not immediately executable, our systems may, in accordance with best execution, reject your order if its limit price is more than the allowed amount away from the reference price at that time. If this happens, you will need to resubmit.'), 'IBKR may reject a limit far from the price.', 'limit boilerplate')
  eq(cleanNote('Large order for this account. See https://x.y for details.'), 'Large order for this account.', 'link sentence dropped')
  eq(cleanNote('3/Please click on this link.'), '', 'nothing left')
}
{
  const { titleCase } = await import('../src/ibkr')
  eq(titleCase('SS SPDR S&P 500 ETF TRUST-US'), 'SPDR S&P 500 ETF', 'SPY name cleaned')
}
{
  const { parseWatchlist } = await import('../src/ibkr')
  eq(parseWatchlist({ instruments: [{ conid: 265598, ticker: 'AAPL', assetClass: 'STK' }, { C: '4815747', ticker: 'NVDA', ST: 'STK' }, { conid: 1, ticker: 'ES', assetClass: 'FUT' }, { conid: 265598, ticker: 'AAPL' }] }), [{ conid: 265598, ticker: 'AAPL' }, { conid: 4815747, ticker: 'NVDA' }], 'watchlist: stocks only, deduped')
  eq(parseWatchlist(null), [], 'no watchlist')
}
{
  const { todayPnl } = await import('../src/ibkr')
  const { dayStartAt } = await import('../src/market')
  const fri = Date.parse('2026-11-27T12:15:00-05:00')
  eq(new Date(dayStartAt(fri)).toISOString(), '2026-11-27T05:00:00.000Z', 'Friday after the holiday: day starts at midnight')
  eq(new Date(dayStartAt(Date.parse('2026-11-25T21:50:00-05:00'))).toISOString(), '2026-11-25T21:00:00.000Z', 'Wed night: day starts at the 4 PM close')
  // Live 2026-11-27: IBKR listed two buys (125) but not the 25 sold; holding is 100.
  const t = (side: string, size: number, price: number) => ({ conid: 1, side, size, price, trade_time_r: fri - 60_000 })
  eq(todayPnl(1, 100, 151.0, 151.3, [t('B', 100, 151.25), t('B', 25, 151.25)], fri - 3_600_000), undefined, 'trades that cannot explain the holding: fall back')
}
{
  const { parseRss, age } = await import('../src/news')
  const xml = `<rss><channel><item><title>Nvidia slips as chip stocks cool - Reuters</title><source url="x">Reuters</source><pubDate>Fri, 27 Nov 2026 15:00:00 GMT</pubDate></item><item><title><![CDATA[AI &amp; chips: what's next]]></title><pubDate>Fri, 27 Nov 2026 16:30:00 GMT</pubDate></item></channel></rss>`
  const h = parseRss(xml)
  eq(h.map((x) => x.title), ['AI & chips: what\'s next', 'Nvidia slips as chip stocks cool'], 'rss parsed, newest first, publisher split off')
  eq(age(Date.parse('2026-11-27T15:00:00Z'), Date.parse('2026-11-27T17:30:00Z')), '3h', 'headline age')
  const { fitParagraphs } = await import('../src/glasses/screens')
  eq(fitParagraphs('a\nb\nc\nd\ne\nf', 500, 5).split('\n').length, 5, 'why body capped at 5 lines')
}
{
  // Side menu labels: the OS draws one line and cuts long ones ("Cancel the NVDA or…" in sim 0.9.5).
  // "Mute alerts for 1 hour" was the longest that fit; keep every label within it, worst-case symbol.
  const { getTextWidth } = await import('@evenrealities/pretext')
  const max = getTextWidth('Mute alerts for 1 hour')
  for (const l of ['Buy 10 GOOGL', 'Sell all 9,999 GOOGL', 'Sell the 9,999 free', 'Stop to break-even', 'Cancel GOOGL orders', 'Alert me at +3%', 'Alert me at −3%', 'Why is it moving?', 'Stop watching', 'Speak a command', 'Refresh now', 'Sort by % move', 'Sort by day P&L', 'Mute alerts 1 hour', 'Unmute alerts', 'Read portfolio aloud', 'Show hidden stocks', 'Switch to demo mode', 'Switch to IBKR', 'Back to positions', 'Back to GOOGL'])
    assert.ok(getTextWidth(l) <= max && new TextEncoder().encode(l).length <= 32, `side menu label too long: ${l} (${getTextWidth(l)} > ${max})`)
}
{
  const { signedMoney, money } = await import('../src/format')
  eq(signedMoney(-0.004), '$0.00', 'no minus on a zero P&L')
  eq(signedMoney(-0.3, { cents: false }), '$0', 'no "−$0" when rounded to dollars')
  eq(money(-0.001), '$0.00', 'no "−$0.00"')
}
{
  const { aboutStock } = await import('../src/news')
  eq(aboutStock('Qualcomm Is Betting Big on a $5 Billion Opportunity', 'AAPL', 'Apple'), false, 'off-topic headline dropped')
  eq(aboutStock('New $799 smart glasses challenge Apple, but with a major catch', 'AAPL', 'Apple'), true, 'company name kept')
  eq(aboutStock('NVDA slips in late trade', 'NVDA', 'Nvidia'), true, 'ticker kept')
  eq(aboutStock('Did Billionaire Bill Ackman Lose Confidence in Microsoft?', 'NVDA', 'Nvidia'), false, 'another company dropped')
  eq(aboutStock('SPDR fund flows hit a record', 'SPY', 'SPDR S&P 500 ETF'), false, 'generic fund words do not count')
}
console.log('checks OK')
