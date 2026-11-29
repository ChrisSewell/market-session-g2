// Screen builders. Each returns the full Payload for a rebuild plus a `live` list of
// text containers whose content can change on a data refresh, so the controller can
// update them in place with textContainerUpgrade instead of rebuilding.
//
// House rules held here: one PRIMARY outline per screen (the banner), columns are
// separate containers at fixed x, every line is truncated by measured pixel width,
// and the gesture map is always on screen.

import type { TextContainerProperty } from '@evenrealities/even_hub_sdk'
import { makeText, makeImage, makeList, type Payload } from './containers'
import { TIER } from '../g2/palette'
import {
  TITLE,
  STATUS,
  HOME,
  POS,
  ROWS,
  DETAIL,
  ACTIONS,
  WHY,
  CONFIRM,
  AMOUNT,
  MESSAGE,
  BORDER_W,
  WIDTH,
  pxTruncate,
  innerWidth,
  fitLines,
  wrapLines,
} from './geometry'
import { getTextWidth } from '@evenrealities/pretext'
import { SAFETY } from '../safety'
import {
  accountDayPnl,
  accountDayPnlPct,
  dayChangePct,
  dayPnl,
  marketValue,
  totalUnrealized,
  topMover,
  unrealized,
  type OrderPreview,
  type Position,
  type Session,
} from '../model'
import { arrowPct, clock, compactMoney, duration, isCrypto, money, price, shares, signedMoney, terms } from '../format'
import { dollarsToQty } from '../safety'
import type { AccentSpec } from './accent'

export const ID = {
  TITLE: 1,
  STATUS: 2,
  BANNER: 3,
  FRAME: 4, // event capturer on text screens
  LABEL: 5,
  VALUE: 6,
  FOOTER: 7,
  COL3: 8, // positions: day P&L column
  ACCENT: 10,
  LIST: 11,
} as const

export interface Live {
  id: number
  name: string
  content: string
}

export interface Screen {
  payload: Payload
  live: Live[]
  accent?: AccentSpec
}

// ---------- chrome ----------

function header(title: string, status: string): TextContainerProperty[] {
  const out = [
    makeText({
      id: ID.TITLE,
      name: 'title',
      box: status ? TITLE : { ...TITLE, w: WIDTH - 2 * TITLE.x },
      content: pxTruncate(title, innerWidth(status ? TITLE : { ...TITLE, w: WIDTH - 24 }, BORDER_W)),
      borderColor: TIER.STRONG,
    }),
  ]
  if (status) out.push(makeText({ id: ID.STATUS, name: 'status', box: STATUS, content: statusFit(status), borderColor: TIER.SECONDARY }))
  return out
}

const statusFit = (s: string) => pxTruncate(s, innerWidth(STATUS, BORDER_W))

/** "● Open · 2h 14m" — what the market is doing and when that changes. */
export function marketStatus(s: Session, now = Date.now()): string {
  // Kept short: the status box fits ~160 px (checked with pretext in scripts/check).
  const left = duration(s.market.nextChangeAt - now)
  switch (s.market.phase) {
    case 'open':
      return `● Open · ${left}`
    case 'pre':
      return `○ Opens ${left}`
    case 'post':
      return '○ After hours'
    case 'closed': {
      // "1d" read as a riddle on the glasses: name the day instead when it's far off.
      const ms = s.market.nextChangeAt - now
      if (ms < 12 * 3600_000) return `○ Opens ${left}`
      return `○ Opens ${new Date(s.market.nextChangeAt).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'America/New_York' })}`
    }
    case 'always':
      return '● Live · 24/7'
  }
}

function modeTag(s: Session): string {
  if (s.demo) return 'Demo'
  if (s.kind === 'crypto' && s.account.mode === 'paper') return 'Practice'
  return s.account.mode === 'paper' ? 'Paper' : s.account.mode === 'live' ? 'Live' : 'Read-only'
}

// ---------- message ----------

export function messageScreen(msg: string): Screen {
  return {
    payload: {
      text: [makeText({ id: ID.FRAME, name: 'message', box: MESSAGE, content: msg, borderColor: TIER.SECONDARY, capture: true })],
    },
    live: [],
  }
}

// ---------- home ----------

function homeBanner(s: Session): string {
  const pnl = accountDayPnl(s.account)
  return pxTruncate(`${isCrypto() ? '24 h' : 'Today'}  ${signedMoney(pnl)}  ${arrowPct(accountDayPnlPct(s.account))}`, innerWidth(HOME.banner, BORDER_W))
}

function homeValues(s: Session): string {
  return fitLines(
    [money(s.account.netLiq, { cents: false }), signedMoney(totalUnrealized(s), { cents: false }), money(s.account.cash, { cents: false })],
    HOME.value,
  )
}

function homeFooter(s: Session): string {
  const m = topMover(s)
  // With nothing held, the biggest mover is from the watchlist: label it as such.
  const held = s.positions.some((p) => p.qty > 0)
  const mover = m ? `${held ? 'Top mover' : 'Watchlist'}  ${m.symbol} ${arrowPct(dayChangePct(m))}` : 'No stocks yet. Add some from the phone app.'
  const hint = s.positions.length ? '[●] positions' : ''
  return pxTruncate(`${mover}${hint ? '     ' + hint : ''}`, innerWidth(HOME.footer))
}

export function homeScreen(s: Session): Screen {
  const title = `Portfolio · ${modeTag(s)}${s.delayed ? ' · delayed' : ''}`
  const status = marketStatus(s)
  return {
    payload: {
      text: [
        ...header(title, status),
        makeText({ id: ID.BANNER, name: 'banner', box: HOME.banner, content: homeBanner(s), borderColor: TIER.PRIMARY }),
        makeText({ id: ID.FRAME, name: 'frame', box: HOME.frame, content: ' ', capture: true }),
        makeText({ id: ID.LABEL, name: 'labels', box: HOME.label, content: 'Net liq\nUnrealized\nCash', textColor: 3 }),
        makeText({ id: ID.VALUE, name: 'values', box: HOME.value, content: homeValues(s) }),
        makeText({ id: ID.FOOTER, name: 'footer', box: HOME.footer, content: homeFooter(s) }),
      ],
      image: [makeImage({ id: ID.ACCENT, name: 'accent', ...HOME.accent })],
    },
    live: [
      { id: ID.STATUS, name: 'status', content: statusFit(status) },
      { id: ID.BANNER, name: 'banner', content: homeBanner(s) },
      { id: ID.VALUE, name: 'values', content: homeValues(s) },
      { id: ID.FOOTER, name: 'footer', content: homeFooter(s) },
    ],
    accent: {
      big: isCrypto() ? '··· 24 h ago' : '··· prev close',
      caption: isCrypto() ? '24 H' : 'TODAY',
      series: s.account.intraday,
      baseline: s.account.netLiqPrevClose,
      w: HOME.accent.w,
      h: HOME.accent.h,
    },
  }
}

// ---------- positions ----------

export const pageOf = (cursor: number) => Math.floor(cursor / ROWS)
export const pageCount = (n: number) => Math.max(1, Math.ceil(n / ROWS))

function posColumns(list: Position[], cursor: number) {
  const page = pageOf(cursor)
  const rows = list.slice(page * ROWS, page * ROWS + ROWS)
  const sel = cursor - page * ROWS
  return {
    caret: rows.map((_, i) => (i === sel ? '▶' : ' ')).join('\n'),
    sym: fitLines(rows.map((p) => p.symbol), POS.sym),
    chg: fitLines(rows.map((p) => arrowPct(dayChangePct(p))), POS.chg),
    // A watch row (none held) has no P&L to show; say so instead of a misleading $0.
    pnl: fitLines(rows.map((p) => (p.qty > 0 || p.todayPnl ? signedMoney(dayPnl(p), { cents: false }) : 'watching')), POS.pnl),
  }
}

function posStatus(list: Position[], cursor: number): string {
  const pages = pageCount(list.length)
  if (pages <= 1) {
    const held = list.filter((p) => p.qty > 0).length
    return held === list.length ? `${held} positions` : `${held} held`
  }
  const p = pageOf(cursor)
  return `${p + 1}/${pages} ${scrollArrows(p, pages)}`
}

function posFooter(s: Session): string {
  return pxTruncate(`${isCrypto() ? '24 h' : 'Day'}  ${signedMoney(accountDayPnl(s.account), { cents: false })}      [●] open    [●●] back`, innerWidth(POS.footer))
}

export function positionsScreen(s: Session, list: Position[], cursor: number): Screen {
  const c = posColumns(list, cursor)
  const status = posStatus(list, cursor)
  return {
    payload: {
      text: [
        ...header('Positions', status),
        makeText({ id: ID.FRAME, name: 'frame', box: POS.frame, content: ' ', borderColor: TIER.SECONDARY, capture: true }),
        makeText({ id: ID.LABEL, name: 'caret', box: POS.caret, content: c.caret }),
        makeText({ id: ID.BANNER, name: 'sym', box: POS.sym, content: c.sym }),
        makeText({ id: ID.VALUE, name: 'chg', box: POS.chg, content: c.chg }),
        makeText({ id: ID.COL3, name: 'pnl', box: POS.pnl, content: c.pnl }),
        makeText({ id: ID.FOOTER, name: 'footer', box: POS.footer, content: posFooter(s), textColor: 3 }),
      ],
    },
    live: [
      { id: ID.STATUS, name: 'status', content: statusFit(status) },
      { id: ID.LABEL, name: 'caret', content: c.caret },
      { id: ID.BANNER, name: 'sym', content: c.sym },
      { id: ID.VALUE, name: 'chg', content: c.chg },
      { id: ID.COL3, name: 'pnl', content: c.pnl },
      { id: ID.FOOTER, name: 'footer', content: posFooter(s) },
    ],
  }
}

// ---------- detail ----------

function detailBanner(p: Position): string {
  return pxTruncate(`${price(p.last)}   ${arrowPct(dayChangePct(p))}`, innerWidth(DETAIL.banner, BORDER_W))
}

function detailValues(p: Position): string {
  return fitLines(
    [signedMoney(dayPnl(p), { cents: false }), shares(p.qty), compactMoney(marketValue(p)), signedMoney(unrealized(p), { cents: false })],
    DETAIL.value,
  )
}

/**
 * Swipe hint that only shows the directions that do something: no ▲ on the first item,
 * no ▼ on the last, nothing for a single item. (Chris, on glasses, 2026-11-25.)
 */
export function scrollArrows(index: number, total: number): string {
  if (total <= 1) return ''
  return `${index > 0 ? '▲' : ''}${index < total - 1 ? '▼' : ''}`
}

/** Whether a short note fits the detail screen's one-line footer uncut. */
/** Whether a note fits in two rows under the order on the confirm card. */
export const noteFitsConfirm = (t: string) => {
  const lines = wrapLines(t, innerWidth(CONFIRM.value), 3)
  return lines.length <= 2 && !wasCut(lines, t)
}

export const toastFits = (t: string) => getTextWidth(t) <= innerWidth(DETAIL.footer)

export function detailScreen(p: Position, index: number, total: number, canTrade: boolean, toast = ''): Screen {
  const arrows = scrollArrows(index, total)
  const parts = [`[●] ${canTrade ? 'why / trade' : 'why is it moving?'}`]
  if (arrows) parts.push(`${arrows} scroll`)
  parts.push('[●●] back')
  const footer = pxTruncate(toast || parts.join('    '), innerWidth(DETAIL.footer))
  const status = total > 1 ? `${index + 1}/${total} ${arrows}` : ''
  return {
    payload: {
      text: [
        ...header(p.name && p.name !== p.symbol ? `${p.symbol} · ${p.name}` : p.symbol, status),
        makeText({ id: ID.BANNER, name: 'banner', box: DETAIL.banner, content: detailBanner(p), borderColor: TIER.PRIMARY }),
        makeText({ id: ID.FRAME, name: 'frame', box: DETAIL.frame, content: ' ', capture: true }),
        makeText({ id: ID.LABEL, name: 'labels', box: DETAIL.label, content: `${isCrypto() ? '24 h' : 'Today'}\n${isCrypto() ? 'Holding' : 'Shares'}\nValue\nGain`, textColor: 3 }),
        makeText({ id: ID.VALUE, name: 'values', box: DETAIL.value, content: detailValues(p) }),
        makeText({ id: ID.FOOTER, name: 'footer', box: DETAIL.footer, content: footer, textColor: toast ? undefined : 3 }),
      ],
      image: [makeImage({ id: ID.ACCENT, name: 'accent', ...DETAIL.accent })],
    },
    live: [
      { id: ID.BANNER, name: 'banner', content: detailBanner(p) },
      { id: ID.VALUE, name: 'values', content: detailValues(p) },
    ],
    accent: {
      big: isCrypto() ? '··· 24 h ago' : '··· prev close',
      caption: `${p.symbol} ${isCrypto() ? '24 H' : 'TODAY'}`,
      series: p.intraday,
      baseline: p.prevClose,
      w: DETAIL.accent.w,
      h: DETAIL.accent.h,
    },
  }
}

// ---------- actions (native list) ----------

export function actionsScreen(p: Position, items: string[], modeLabel: string, title?: string): Screen {
  return {
    payload: {
      text: [...header(title ?? `${p.symbol} · ${pxTruncate(arrowPct(dayChangePct(p)), 120)}`, modeLabel)],
      list: [makeList({ id: ID.LIST, name: 'actions', box: { ...ACTIONS.list, h: Math.min(ACTIONS.list.h, items.length * 40 + 2 * ACTIONS.list.pad + 8) }, items, borderColor: TIER.MUTED })],
    },
    live: [],
  }
}

// ---------- why ----------

export function whyTitle(p: Position): string {
  const pct = dayChangePct(p)
  const dir = Math.abs(pct) < 0.0005 ? 'flat' : pct > 0 ? `up ${(pct * 100).toFixed(1)}%` : `down ${Math.abs(pct * 100).toFixed(1)}%`
  return `Why is ${p.symbol} ${dir}?`
}

/** Word-wrap each paragraph and keep the first `max` lines, so the box never scrolls. A long last item is cut with "…". */
export function fitParagraphs(text: string, maxPx: number, max: number): string {
  const lines: string[] = []
  for (const para of text.split('\n')) {
    if (lines.length >= max) break
    lines.push(...(para.trim() ? wrapLines(para, maxPx, max - lines.length) : ['']))
  }
  return lines.slice(0, max).join('\n')
}

export function whyScreen(p: Position, body: string, source: string): Screen {
  return {
    payload: {
      text: [
        ...header(whyTitle(p), source),
        makeText({ id: ID.FRAME, name: 'body', box: WHY.body, content: fitParagraphs(body, innerWidth(WHY.body, BORDER_W), 5), borderColor: TIER.SECONDARY, capture: true }),
        makeText({ id: ID.FOOTER, name: 'footer', box: { x: 12, y: 246, w: 552, h: 36, pad: 4 }, content: '[●] back', textColor: 3 }),
      ],
    },
    live: [{ id: ID.FRAME, name: 'body', content: fitParagraphs(body, innerWidth(WHY.body, BORDER_W), 5) }],
  }
}

// ---------- confirm ----------

export function confirmFooter(armed: boolean, secondsLeft: number): string {
  const s = armed ? `[●] PLACE ORDER     [●●] cancel     ${secondsLeft}s` : `Check the order…     [●●] cancel     ${secondsLeft}s`
  return pxTruncate(s, innerWidth(CONFIRM.footer))
}

/** The confirm card's value column stretched over the label column, for long notes. */
const WIDE_VALUE = { ...CONFIRM.value, x: CONFIRM.label.x, w: CONFIRM.value.x + CONFIRM.value.w - CONFIRM.label.x }
const wasCut = (lines: string[], text: string) => lines.length > 0 && lines[lines.length - 1].endsWith('…') && !text.endsWith('…')

/**
 * Make room for a note on the 4-row confirm card. One line: drop the least useful row
 * (commission folds into the value row; for a stop, "price now"). Longer: the note takes
 * the bottom rows, up to the whole card, word-wrapped so nothing is cut.
 */
export function withNote(labels: string[], values: string[], note: string, type: OrderPreview['request']['type'], fee: string): [string[], string[]] {
  const w = innerWidth(CONFIRM.value)
  const lines = wrapLines(note, w, 4)
  const drop = type === 'STP' ? 1 : 2
  const L = labels.slice()
  const V = values.slice()
  if (type !== 'STP' && fee) {
    const merged = `${V[1]}  ·  fee ${fee}`
    if (getTextWidth(merged) <= w) V[1] = merged
  }
  L.splice(drop, 1)
  V.splice(drop, 1)
  const keep = 4 - lines.length
  return [
    [...L.slice(0, Math.min(keep, 3)), 'Note', ...Array(lines.length - 1).fill('')].slice(0, 4),
    [...V.slice(0, Math.min(keep, 3)), ...lines].slice(0, 4),
  ]
}

export function confirmScreen(pv: OrderPreview, held: number, secondsLeft: number, modeLabel = 'Paper'): Screen {
  const r = pv.request
  const after = r.side === 'SELL' ? held - r.qty : held + r.qty
  const fee = pv.estCommission > 0 ? `≈ ${money(pv.estCommission)}` : 'None'
  let labels = ['Price (est.)', 'Value (est.)', 'Commission', 'You’ll hold']
  let values = [price(pv.estPrice), money(pv.estValue), fee, `${shares(after)} ${r.symbol}`]
  if (r.type === 'LMT') {
    labels = ['Limit price', 'Value at limit', 'Commission', 'Lasts']
    values = [price(r.price ?? 0), money((r.price ?? 0) * r.qty), fee, r.tif === 'GTC' ? 'Until you cancel' : 'Today only']
  } else if (r.type === 'STP') {
    const now = held > 0 ? pv.estPrice : 0
    labels = ['Sells if price', 'Price now', 'Value at stop', 'Lasts']
    values = [`falls to ${price(r.price ?? 0)}`, now ? price(now) : '', money((r.price ?? 0) * r.qty), r.tif === 'GTC' ? 'Until you cancel' : 'Today only']
  }
  // Too long for the value column even over all four rows: use the frame's full width, no labels.
  let wide = false
  const goWide = (lead: string, text: string) => {
    wide = true
    const lines = wrapLines(`${lead} ${text}`, innerWidth(WIDE_VALUE), 4)
    labels = ['', '', '', '']
    values = [...lines, ...Array(4 - lines.length).fill('')]
  }
  if (pv.token.startsWith('reply:')) {
    // IBKR's own question about this order, shown in full (wrapped) before it can be sent.
    const text = pv.warnings[0] ?? ''
    const lines = wrapLines(text, innerWidth(CONFIRM.value), 4)
    if (wasCut(lines, text)) goWide('IBKR asks:', text)
    else {
      labels.splice(0, 4, 'IBKR asks', '', '', '')
      values.splice(0, 4, ...lines, ...Array(4 - lines.length).fill(''))
    }
  } else if (pv.warnings.length) {
    // A note is never cut: it wraps over as many rows as it needs, keeping the rows above it.
    const note = pv.warnings.join(' ')
    if (wasCut(wrapLines(note, innerWidth(CONFIRM.value), 4), note)) goWide('Note:', note)
    else [labels, values] = withNote(labels, values, note, r.type, pv.estCommission > 0 ? fee : '')
  }
  return {
    payload: {
      text: [
        ...header('Confirm order', modeLabel),
        makeText({
          id: ID.BANNER,
          name: 'banner',
          box: CONFIRM.banner,
          content: pxTruncate(`${r.side} ${shares(r.qty)} ${r.symbol}  ·  ${terms(r)}`, innerWidth(CONFIRM.banner, BORDER_W)),
          borderColor: TIER.PRIMARY,
        }),
        makeText({ id: ID.FRAME, name: 'frame', box: CONFIRM.frame, content: ' ', capture: true }),
        makeText({ id: ID.LABEL, name: 'labels', box: CONFIRM.label, content: labels.join('\n'), textColor: 3 }),
        makeText({ id: ID.VALUE, name: 'values', box: wide ? WIDE_VALUE : CONFIRM.value, content: fitLines(values, wide ? WIDE_VALUE : CONFIRM.value) }),
        makeText({ id: ID.FOOTER, name: 'footer', box: CONFIRM.footer, content: confirmFooter(false, secondsLeft) }),
      ],
    },
    live: [],
  }
}

// ---------- alert ----------

export function alertScreen(a: { title: string; detail: string }, symbol: string): Screen {
  return {
    payload: {
      text: [
        ...header('Alert', clock(Date.now())),
        makeText({ id: ID.BANNER, name: 'banner', box: CONFIRM.banner, content: pxTruncate(a.title, innerWidth(CONFIRM.banner, BORDER_W)), borderColor: TIER.PRIMARY }),
        makeText({ id: ID.FRAME, name: 'frame', box: CONFIRM.frame, content: ' ', capture: true }),
        makeText({ id: ID.VALUE, name: 'values', box: { ...CONFIRM.value, x: CONFIRM.label.x, w: CONFIRM.value.x + CONFIRM.value.w - CONFIRM.label.x }, content: pxTruncate(a.detail, innerWidth(CONFIRM.value) + 150) }),
        makeText({ id: ID.FOOTER, name: 'footer', box: CONFIRM.footer, content: pxTruncate(symbol ? `[●] open ${symbol}     [●●] dismiss` : `[●] ok     [●●] dismiss`, innerWidth(CONFIRM.footer)), textColor: 3 }),
      ],
    },
    live: [],
  }
}

// ---------- custom amount (digit picker) ----------

export function amountInfo(side: 'BUY' | 'SELL', qty: number, held: number, last: number, last_digit: boolean, warn = ''): string {
  // Crypto: the picker holds dollars, so convert to a coin quantity for the estimate.
  const units = isCrypto() && qty > 0 ? dollarsToQty(qty, last, side, held) : qty
  const after = side === 'SELL' ? held - units : held + units
  const line1 = isCrypto()
    ? qty > 0 ? `≈ ${shares(units)} at ${price(last)}  ·  you’ll hold ${shares(after)}` : 'Pick a dollar amount.'
    : qty > 0 ? `≈ ${money(qty * last)} at ${price(last)}  ·  you’ll hold ${shares(after)}` : 'Pick how many shares.'
  const hint = `▲▼ change digit    [●] ${last_digit ? 'review order' : 'next digit'}    [●●] back`
  return fitLines([warn || line1, '', hint], AMOUNT.info)
}

export function amountScreen(
  p: Position,
  side: 'BUY' | 'SELL',
  digits: number[],
  pos: number,
  max: number,
  warn = '',
): Screen {
  const n = digits.length
  const total = n * AMOUNT.digitW + (n - 1) * AMOUNT.digitGap
  const x0 = Math.round((WIDTH - total) / 2)
  const qty = digits.reduce((a, d) => a * 10 + d, 0)
  const boxes = digits.map((d, i) =>
    makeText({
      id: 20 + i,
      name: `d${i}`,
      box: { x: x0 + i * (AMOUNT.digitW + AMOUNT.digitGap), y: AMOUNT.digitY, w: AMOUNT.digitW, h: AMOUNT.digitH, pad: AMOUNT.digitPad },
      content: String(d),
      borderColor: i === pos ? TIER.PRIMARY : TIER.DIM,
      borderWidth: i === pos ? 3 : 1,
      // Narrow box: inner width ≈ one digit, so the digit sits centred without padding text.
    }),
  )
  // Eight containers max: title, a borderless capture frame (content ' ' so swipes never
  // scroll anything), the non-capturing info/hint box, and up to five digit boxes. The
  // held/max figure lives in the title so no status box is needed.
  // Say why the max is what it is when the per-order cap (not cash) sets it.
  const capped = side === 'BUY' && max > 0 && (max + 1) * p.last > SAFETY.maxOrderValue && max * p.last <= SAFETY.maxOrderValue
  const title = isCrypto()
    ? `${side === 'SELL' ? 'Sell' : 'Buy'} ${p.symbol} · how many dollars? Max $${max.toLocaleString('en-US')}`
    : side === 'SELL' ? `Sell ${p.symbol} · how many of ${shares(max)}?` : `Buy ${p.symbol} · how many? Max ${shares(max)}${capped ? ' (order limit)' : ''}`
  const info = amountInfo(side, qty, p.qty, p.last, pos === n - 1, warn)
  return {
    payload: {
      text: [
        ...header(title, ''),
        makeText({ id: ID.FRAME, name: 'frame', box: AMOUNT.info, content: ' ', capture: true }),
        makeText({ id: ID.FOOTER, name: 'info', box: AMOUNT.info, content: info }),
        ...boxes,
      ],
    },
    live: [{ id: ID.FOOTER, name: 'info', content: info }, ...digits.map((d, i) => ({ id: 20 + i, name: `d${i}`, content: String(d) }))],
  }
}

// ---------- voice amount ----------

export function listenScreen(symbol: string, line: string): Screen {
  const inner = innerWidth(WHY.body, BORDER_W)
  const body = fitLines([...line.split('\n').slice(0, 2), `Say “sell 72” or “buy 10” for ${symbol}.`, '“Sell half” and “sell all” work too.', '[●●] cancel'], { ...WHY.body, w: inner + 2 * WHY.body.pad })
  return {
    payload: {
      text: [
        ...header(`${symbol} · say an order`, '● Listening'),
        makeText({ id: ID.FRAME, name: 'body', box: { ...WHY.body }, content: body, borderColor: TIER.SECONDARY, capture: true }),
      ],
    },
    live: [{ id: ID.FRAME, name: 'body', content: body }],
  }
}
