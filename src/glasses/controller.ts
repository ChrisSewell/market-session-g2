// Glasses controller: screen state, input routing across the three event envelopes,
// live refresh (in-place text upgrades, throttled accent pushes) and the guarded
// trade flow. Screens are pure builders in screens.ts; data comes from a Broker.
//
// Input grammar (House): swipe = prev/next, press = activate, double press = back
// (exit at the root). Long press is OS-reserved and never used.

import { OsEventTypeList as E, type EvenAppBridge, type EvenHubEvent } from '@evenrealities/even_hub_sdk'
import { paint, pushImage, upgradeText } from './containers'
import { renderAccent, accentKey } from './accent'
import {
  ID,
  homeScreen,
  positionsScreen,
  detailScreen,
  actionsScreen,
  whyScreen,
  whyTitle,
  confirmScreen,
  confirmFooter,
  messageScreen,
  amountScreen,
  listenScreen,
  alertScreen,
  toastFits,
  noteFitsConfirm,
  type Screen,
  type Live,
} from './screens'
import type { Broker } from '../broker'
import { sortedPositions, dayChangePct, dayPnl, ordersFor, reservedToSell, type OpenOrder, type OrderPreview, type OrderTerms, type Position, type Session } from '../model'
import { roundPrice, checkOrder, sellOptions, buyOptions, maxBuyQty, pickerWidth, stepDigit, digitsToNumber, SAFETY, cryptoSellOptions, cryptoBuyOptions, dollarsToQty, termsOptions, stopOptions } from '../safety'
import { parseAmount } from '../amount'
import { headlines, age } from '../news'
import { alertOptions, evaluate, loadState, saveState, type Alert, type AlertState, type PriceRule } from '../alerts'
import type { Foundation } from '../foundation/index'
import { devlog } from '../devlog'
import { price, shares, setAssetKind, terms, orderRow } from '../format'

type Side = 'BUY' | 'SELL'

// Small per-device preferences (sort order, mute, removed watch rows). Storage can be unavailable.
const readPref = (k: string): string | null => {
  try {
    return localStorage.getItem(k)
  } catch {
    return null
  }
}
const writePref = (k: string, v: string): void => {
  try {
    localStorage.setItem(k, v)
  } catch {
    /* not saved; fine */
  }
}

/** One row of a native-list menu and what pressing it does. */
type MenuItem =
  | { label: string; act: 'why' }
  | { label: string; act: 'menu'; side: Side }
  | { label: string; act: 'qty'; side: Side; qty: number }
  | { label: string; act: 'custom'; side: Side }
  | { label: string; act: 'voice' }
  | { label: string; act: 'order'; side: Side; qty: number; terms: OrderTerms }
  | { label: string; act: 'protect' }
  | { label: string; act: 'orders' }
  | { label: string; act: 'ask'; order: OpenOrder }
  | { label: string; act: 'cancel'; order: OpenOrder }
  | { label: string; act: 'alerts' }
  | { label: string; act: 'alert'; dir: 'above' | 'below'; price: number }
  | { label: string; act: 'unalert'; id: string }
  | { label: string; act: 'detail' }
  | { label: string; act: 'cancelAll' }
  | { label: string; act: 'moveStop'; order: OpenOrder; price: number }

/** Five digit boxes is the most the 8-text-container page allows (title, status, info + 5). */
const MAX_PICKER = 99_999

type View =
  | { kind: 'message'; text: string }
  | { kind: 'home' }
  | { kind: 'positions' }
  | { kind: 'detail'; toast?: string }
  | { kind: 'actions'; items: MenuItem[]; title?: string; back: 'detail' | 'actions'; onBack?: () => Promise<void> }
  | { kind: 'amount'; side: Side; digits: number[]; pos: number; max: number; warn?: string }
  | { kind: 'listen'; line: string }
  | { kind: 'why'; body: string; source: string }
  | { kind: 'confirm'; preview: OrderPreview; shownAt: number }
  | { kind: 'note'; preview: OrderPreview }
  | { kind: 'result'; text: string; back?: View }
  | { kind: 'alert'; alert: Alert; prev: View }

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1)

const POST_PAINT_COOLDOWN_MS = 250
const SWIPE_COOLDOWN_MS = 300
const ACCENT_MIN_INTERVAL_MS = 60_000

export interface ControllerOptions {
  refreshMs?: number
  maxOrderValue?: number
  /** Shared foundation client (voice). Without it the voice row is hidden. */
  foundation?: Foundation
  /** Mock voice (no backend): the row is labelled as a demo and the mic always "hears" one phrase. */
  voiceDemo?: boolean
}

export class GlassesController {
  private view: View = { kind: 'message', text: 'Loading your portfolio…' }
  private session: Session | null = null
  private list: Position[] = []
  private cursor = 0
  private live: Live[] = []
  private lastPaint = 0
  private lastSwipe = 0
  private accentShownKey = ''
  private accentPushedAt = 0
  private pollTimer: ReturnType<typeof setInterval> | null = null
  private confirmTimer: ReturnType<typeof setInterval> | null = null
  private busy = false
  private awaitingExitChoice = false
  private whyCache = new Map<string, string>()
  private readonly refreshMs: number
  private readonly maxOrderValue: number
  private readonly fdn?: Foundation
  private listenAttempt?: number
  private readonly voiceDemo: boolean
  private mic: { stop(): Promise<void> } | null = null
  private listenTimer: ReturnType<typeof setTimeout> | null = null
  private relogin = false
  private alertState: AlertState = loadState()
  private alertQueue: Alert[] = []
  private alertTimer: ReturnType<typeof setTimeout> | null = null
  // Side menu (tap, then hold): what each item id does on the current page.
  private menuActs = new Map<number, () => Promise<void>>()
  private sortBy: 'pnl' | 'move' = readPref('ms.sort') === 'move' ? 'move' : 'pnl'
  private mutedUntil = Number(readPref('ms.muted') ?? 0)
  private hidden = new Set<number>(JSON.parse(readPref('ms.hidden') ?? '[]') as number[])
  private resumeTimer: ReturnType<typeof setTimeout> | null = null
  private menuPickedAt = 0
  /** IBKR notes the user already read and pressed through for the order being placed. */
  private acceptedNotes: string[] = []
  /** The stop a "move stop" order replaces: cancelled only after the new one is placed. */
  private replacing: OpenOrder | null = null

  constructor(
    private bridge: EvenAppBridge,
    private broker: Broker,
    opts: ControllerOptions = {},
  ) {
    this.refreshMs = opts.refreshMs ?? 5000
    this.maxOrderValue = opts.maxOrderValue ?? SAFETY.maxOrderValue
    this.fdn = opts.foundation
    this.voiceDemo = !!opts.voiceDemo
    this.bridge.onEvenHubEvent((e) => void this.onEvent(e))
  }

  async start(): Promise<void> {
    await this.render()
    await this.refresh(true)
    this.startPolling()
  }

  // ---------------- data ----------------

  private async refresh(initial = false): Promise<void> {
    try {
      const s = await this.broker.load()
      const prevSession = this.session
      this.session = s
      const ev = evaluate(prevSession, s, this.alertState, initial)
      this.alertState = ev.state
      saveState(ev.state)
      if (Date.now() >= this.mutedUntil) this.alertQueue.push(...ev.alerts)
      setAssetKind(s.kind)
      const prevSym = this.list[this.cursor]?.conid
      this.list = this.arrange(s)
      // Keep the cursor on the same stock when the order shuffles.
      const keep = this.list.findIndex((p) => p.conid === prevSym)
      this.cursor = keep >= 0 ? keep : Math.min(this.cursor, Math.max(0, this.list.length - 1))
      if (this.relogin) {
        this.relogin = false
        this.view = { kind: 'home' }
        await this.render()
      } else if (initial || (this.view.kind === 'message' && !this.session)) {
        this.view = s.positions.length || s.account.netLiq ? { kind: 'home' } : { kind: 'message', text: 'No account data yet.\nOpen the phone app to connect.' }
        await this.render()
      } else if (!(await this.showNextAlert())) {
        await this.updateLive()
      }
    } catch (err) {
      console.error(err)
      if ((err as { code?: string }).code === 'not_logged_in' && ['home', 'positions', 'detail', 'message'].includes(this.view.kind)) {
        // IBKR ended the gateway session (idle timeout, or a login elsewhere). Say so and
        // keep checking; the next successful refresh brings the portfolio back.
        this.relogin = true
        this.view = { kind: 'message', text: 'IBKR logged you out\n\nLog in again from the phone page.\nThis screen updates by itself.' }
        await this.render()
        return
      }
      if (!this.session) {
        this.view = { kind: 'message', text: 'Couldn’t load your portfolio.\nCheck the phone app.\n\n[●] retry' }
        await this.render()
      }
    }
  }

  private startPolling(): void {
    this.stopPolling()
    this.pollTimer = setInterval(() => {
      if (['home', 'positions', 'detail'].includes(this.view.kind) || this.relogin) void this.refresh()
    }, this.refreshMs)
  }

  private stopPolling(): void {
    if (this.pollTimer) clearInterval(this.pollTimer)
    this.pollTimer = null
  }

  // ---------------- rendering ----------------

  private build(): Screen {
    const s = this.session
    const v = this.view
    const p = this.list[this.cursor]
    switch (v.kind) {
      case 'home':
        return s ? homeScreen(s) : messageScreen('Loading…')
      case 'positions':
        return s ? positionsScreen(s, this.list, this.cursor) : messageScreen('Loading…')
      case 'detail':
        return p ? detailScreen(p, this.cursor, this.list.length, this.broker.canTrade, v.toast) : messageScreen('Position closed.\n\n[●] back')
      case 'actions':
        return p ? actionsScreen(p, v.items.map((i) => i.label), this.modeLabel(), v.title) : messageScreen('Position closed.')
      case 'amount':
        return p ? amountScreen(p, v.side, v.digits, v.pos, v.max, v.warn) : messageScreen('Position closed.')
      case 'listen':
        return p ? listenScreen(p.symbol, v.line) : messageScreen('Position closed.')
      case 'why':
        return p ? whyScreen(p, v.body, v.source) : messageScreen(v.body)
      case 'confirm': {
        const held = this.list.find((x) => x.conid === v.preview.request.conid)?.qty ?? 0
        return confirmScreen(v.preview, held, this.secondsLeft(v), this.modeLabel())
      }
      case 'note':
        return messageScreen(`IBKR says\n\n${v.preview.warnings.join(' ')}\n\n[●] review the order     [●●] cancel`)
      case 'result':
        return messageScreen(v.text)
      case 'alert':
        return alertScreen(v.alert, this.list.find((x) => x.conid === v.alert.conid)?.symbol ?? '')
      case 'message':
        return messageScreen(v.text)
    }
  }

  private async render(): Promise<void> {
    const screen = this.build()
    await paint(this.bridge, { ...screen.payload, menu: this.sideMenu() })
    this.lastPaint = Date.now()
    this.live = screen.live
    // A rebuild re-creates image containers empty: push the accent every time.
    if (screen.accent) await this.pushAccent(screen, true)
    else this.accentShownKey = ''
  }

  /** Data changed but the screen didn't: upgrade only the text that differs. */
  private async updateLive(): Promise<void> {
    const screen = this.build()
    const prev = new Map(this.live.map((l) => [l.id, l.content]))
    for (const l of screen.live) {
      if (prev.get(l.id) !== l.content) await upgradeText(this.bridge, l.id, l.name, l.content)
    }
    this.live = screen.live
    if (screen.accent && Date.now() - this.accentPushedAt >= ACCENT_MIN_INTERVAL_MS) await this.pushAccent(screen, false)
  }

  private async pushAccent(screen: Screen, force: boolean): Promise<void> {
    if (!screen.accent) return
    const key = accentKey(screen.accent)
    if (!force && key === this.accentShownKey) return
    const bytes = await renderAccent(screen.accent)
    // Only push if we're still on a screen that wants this accent.
    if (accentKey(this.build().accent ?? screen.accent) !== key && !force) return
    const ok = await pushImage(this.bridge, ID.ACCENT, 'accent', bytes)
    if (ok) {
      this.accentShownKey = key
      this.accentPushedAt = Date.now()
    }
  }

  private async go(view: View): Promise<void> {
    // A note too long for the one-line footer (often IBKR's own wording) gets a full card instead of being cut.
    if (view.kind === 'detail' && view.toast && !toastFits(view.toast)) view = { kind: 'result', text: `${view.toast}\n\n[●] ok` }
    this.view = view
    await this.render()
  }

  // ---------------- input ----------------

  private async onEvent(event: EvenHubEvent): Promise<void> {
    // CLICK_EVENT is 0 and protobuf drops zero fields: a press arrives with eventType
    // undefined. Coalesce INSIDE each envelope, never across envelopes.
    const sys = event.sysEvent ? (event.sysEvent.eventType ?? E.CLICK_EVENT) : -1
    const txt = event.textEvent ? (event.textEvent.eventType ?? E.CLICK_EVENT) : -1
    const lst = event.listEvent ? (event.listEvent.eventType ?? E.CLICK_EVENT) : -1

    // Side menu pick: its own envelope, whichever container captures.
    const mid = event.menuItemClickEvent?.itemID
    if (mid !== undefined && mid !== 0) {
      const act = this.menuActs.get(mid)
      this.menuPickedAt = Date.now()
      if (act && !this.busy) await act()
      return
    }

    // Lifecycle (sysEvent only).
    if (sys === E.ABNORMAL_EXIT_EVENT || sys === E.SYSTEM_EXIT_EVENT) {
      this.awaitingExitChoice = false
      this.stopPolling()
      this.stopConfirmTimer()
      void this.stopListening()
      return
    }
    if (sys === E.FOREGROUND_EXIT_EVENT) {
      // Pause only. The side menu fires this when it closes (ENTER when it opens), and our
      // page is still underneath, so resume on our own shortly after; a real lock/sleep
      // gets its ENTER later and repaints the accent then.
      this.stopPolling()
      // The menu closing right after a pick (e.g. "Buy 10") is not the user leaving the order.
      const menuClosing = Date.now() - this.menuPickedAt < 10_000
      this.menuPickedAt = 0
      if (this.view.kind === 'confirm' && !menuClosing) await this.cancelOrder('Order cancelled (screen left).')
      if (this.view.kind === 'listen') await this.stopListening()
      if (this.resumeTimer) clearTimeout(this.resumeTimer)
      this.resumeTimer = setTimeout(() => this.startPolling(), 1500)
      return
    }
    if (sys === E.FOREGROUND_ENTER_EVENT) {
      // Back from lock/sleep, or the side menu opening over us. Idempotent: no rebuild (a
      // rebuild could knock the menu down); just put back the image buffers and resume.
      if (this.resumeTimer) clearTimeout(this.resumeTimer)
      this.startPolling()
      if (this.awaitingExitChoice) {
        this.awaitingExitChoice = false
        await this.render()
        return
      }
      const screen = this.build()
      if (screen.accent) await this.pushAccent(screen, true)
      return
    }
    if (this.awaitingExitChoice) {
      // Answered "No" on the exit popup: it dropped the images, so repaint.
      this.awaitingExitChoice = false
      this.startPolling()
      await this.render()
    }
    if (sys === E.IMU_DATA_REPORT || sys === E.LONG_PRESS_EVENT || sys === E.LONG_PRESS_RELEASE_EVENT) return

    if (Date.now() - this.lastPaint < POST_PAINT_COOLDOWN_MS) return
    if (this.busy) return

    const isDouble = sys === E.DOUBLE_CLICK_EVENT || txt === E.DOUBLE_CLICK_EVENT || lst === E.DOUBLE_CLICK_EVENT
    if (isDouble) return void this.onBack()

    if (txt === E.SCROLL_TOP_EVENT || lst === E.SCROLL_TOP_EVENT) return void this.onSwipe(-1)
    if (txt === E.SCROLL_BOTTOM_EVENT || lst === E.SCROLL_BOTTOM_EVENT) return void this.onSwipe(1)

    if (this.view.kind === 'actions') {
      // The firmware list reports the chosen row; index 0 arrives undefined too.
      if (lst === E.CLICK_EVENT) return void this.onAction(event.listEvent?.currentSelectItemIndex ?? 0)
      return
    }
    if (this.view.kind === 'listen') return // only double press (cancel) does anything
    if (sys === E.CLICK_EVENT || txt === E.CLICK_EVENT) return void this.onPress()
  }

  private async onSwipe(delta: number): Promise<void> {
    const now = Date.now()
    if (now - this.lastSwipe < SWIPE_COOLDOWN_MS) return
    this.lastSwipe = now
    const v = this.view
    if (v.kind === 'amount') {
      // Swipe up = +1, down = −1 on the focused digit; in-place upgrade, no rebuild.
      this.view = { ...v, digits: stepDigit(v.digits, v.pos, -delta, v.max), warn: undefined }
      return void this.updateLive()
    }
    if (v.kind === 'positions' || v.kind === 'detail') {
      const next = Math.max(0, Math.min(this.list.length - 1, this.cursor + delta))
      if (next === this.cursor) return
      this.cursor = next
      if (v.kind === 'detail') return void this.go({ kind: 'detail' })
      // Positions: same page → upgrade the caret in place; new page → rebuild.
      await this.updateLive()
    }
  }

  private async onPress(): Promise<void> {
    const v = this.view
    switch (v.kind) {
      case 'home':
        if (this.list.length) return this.go({ kind: 'positions' })
        return
      case 'positions':
        if (this.list.length) return this.go({ kind: 'detail' })
        return
      case 'detail': {
        const p = this.list[this.cursor]
        if (!p) return
        return this.go({ kind: 'actions', items: this.rootMenu(p), back: 'detail' })
      }
      case 'amount':
        return this.onAmountPress(v)
      case 'why':
        return this.go({ kind: 'detail' })
      case 'confirm':
        return this.placeOrder(v)
      case 'note':
        // Read; now the order itself, with its rows intact and a fresh arming delay.
        await this.go({ kind: 'confirm', preview: { ...v.preview, warnings: [] }, shownAt: Date.now() })
        return this.startConfirmTimer()
      case 'alert': {
        this.clearAlertTimer()
        const i = this.list.findIndex((x) => x.conid === v.alert.conid)
        if (i < 0) return this.dismissAlert()
        this.cursor = i
        return this.go({ kind: 'detail' })
      }
      case 'result':
        if (v.back) return this.go(v.back)
        return this.go(this.list[this.cursor] ? { kind: 'detail' } : { kind: 'positions' })
      case 'message':
        if (!this.session) return this.refresh(true)
        return
    }
  }

  private async onBack(): Promise<void> {
    const v = this.view
    switch (v.kind) {
      case 'positions':
        return this.go({ kind: 'home' })
      case 'detail':
        return this.go({ kind: 'positions' })
      case 'actions':
        if (v.onBack) return v.onBack()
        if (v.back === 'actions' && this.list[this.cursor])
          return this.go({ kind: 'actions', items: this.rootMenu(this.list[this.cursor]), back: 'detail' })
        return this.go({ kind: 'detail' })
      case 'amount':
        if (v.pos > 0) return this.go({ ...v, pos: v.pos - 1, warn: undefined })
        return this.openSizeMenu(v.side)
      case 'listen':
        await this.stopListening()
        if (this.list[this.cursor]) return this.go({ kind: 'actions', items: this.rootMenu(this.list[this.cursor]), back: 'detail' })
        return this.go({ kind: 'positions' })
      case 'result':
        if (v.back) return this.go(v.back)
        return this.go({ kind: 'detail' })
      case 'why':
        return this.go({ kind: 'detail' })
      case 'confirm':
        return this.cancelOrder('Order cancelled.')
      case 'note':
        return this.go({ kind: 'detail', toast: 'Order cancelled.' })
      case 'alert':
        return this.dismissAlert()
      case 'home':
      case 'message':
        // Root: double press exits (Even Hub requirement). The popup drops images;
        // the next event (FOREGROUND_ENTER or input after "No") repaints.
        this.awaitingExitChoice = true
        await this.bridge.shutDownPageContainer(1)
        return
    }
  }

  // ---------------- actions ----------------

  private modeLabel(): string {
    const m = this.session?.account.mode
    if (this.session?.demo) return 'Demo'
    if (m === 'paper' && this.crypto) return 'Practice'
    return m === 'paper' ? 'Paper' : m === 'live' ? 'Live' : 'Read-only'
  }

  private get crypto(): boolean {
    return this.session?.kind === 'crypto'
  }

  private rootMenu(p: Position): MenuItem[] {
    const items: MenuItem[] = [{ label: 'Why is it moving?', act: 'why' }]
    const nAlerts = this.alertState.rules.filter((r) => r.conid === p.conid).length
    const alertRow: MenuItem = { label: nAlerts ? `Alerts · ${nAlerts} set…` : 'Alert me at a price…', act: 'alerts' }
    if (this.broker.canTrade) {
      if (p.qty > 0) items.push({ label: `Sell ${p.symbol}…`, act: 'menu', side: 'SELL' })
      items.push({ label: `Buy ${p.symbol}…`, act: 'menu', side: 'BUY' })
      if (this.broker.orderTypes && !this.crypto) {
        // One row for both, so the menu stays at five rows: open orders (with "add a stop"
        // inside) when there are any, else straight to the stop presets.
        const open = ordersFor(this.session, p.conid).length
        if (open) items.push({ label: `Orders · ${open} open…`, act: 'orders' })
        else if (p.qty > 0) items.push({ label: `Protect with a stop…`, act: 'protect' })
      }
      // One voice entry at the top level ("sell 72", "buy 10") keeps each size menu to
      // five rows, so the firmware list never has to scroll.
      items.push(alertRow)
      if (this.fdn) items.push({ label: this.voiceDemo ? 'Say an order (demo)…' : 'Say an order…', act: 'voice' })
    } else items.push(alertRow)
    return items
  }

  private maxFor(side: Side, p: Position): number {
    const s = this.session
    if (this.crypto) {
      // Crypto custom amounts are whole dollars: up to the holding's value, or cash / the order cap.
      const usd = side === 'SELL' ? Math.floor(p.qty * p.last) : Math.floor(Math.min(s?.account.cash ?? 0, this.maxOrderValue))
      return Math.max(0, Math.min(MAX_PICKER, usd))
    }
    const max = side === 'SELL' ? p.qty - (s ? reservedToSell(s, p.conid) : 0) : maxBuyQty(p.last, s?.account.cash ?? 0, this.maxOrderValue)
    return Math.min(MAX_PICKER, max)
  }

  private async openSizeMenu(side: Side): Promise<void> {
    const p = this.list[this.cursor]
    if (!p) return this.go({ kind: 'positions' })
    // Shares already promised to a working stop or limit sell can't be sold again: offer only the free ones.
    const reserved = side === 'SELL' && this.session ? reservedToSell(this.session, p.conid) : 0
    const free = p.qty - reserved
    if (side === 'SELL' && reserved > 0 && free <= 0)
      return this.go({ kind: 'detail', toast: `All ${shares(p.qty)} shares are in open orders. Cancel one to sell.` })
    const opts = this.crypto
      ? side === 'SELL' ? cryptoSellOptions(free, p.last) : cryptoBuyOptions(p.last, this.maxFor('BUY', p))
      : side === 'SELL' ? sellOptions(free) : buyOptions(p.qty, this.maxFor('BUY', p))
    const items: MenuItem[] = opts.map((o) =>
      o.qty === null ? { label: o.label, act: 'custom', side } : { label: o.label, act: 'qty', side, qty: o.qty },
    )
    if (!items.length) return this.go({ kind: 'detail', toast: side === 'BUY' ? 'Not enough cash to buy more.' : 'Nothing to sell.' })
    return this.go({ kind: 'actions', items, title: `${side === 'SELL' ? 'Sell' : 'Buy'} ${p.symbol} · ${this.crypto ? 'how much?' : 'how many?'}`, back: 'actions' })
  }

  private async onAction(index: number): Promise<void> {
    const v = this.view
    if (v.kind !== 'actions') return
    const p = this.list[this.cursor]
    const item = v.items[index]
    if (!p || !item) return
    switch (item.act) {
      case 'why':
        return this.explain(p)
      case 'menu':
        return this.openSizeMenu(item.side)
      case 'qty':
        return this.afterSize(p, item.side, item.qty)
      case 'order':
        return this.startOrder(p, item.side, item.qty, item.terms)
      case 'protect':
        return this.openProtectMenu()
      case 'orders':
        return this.openOrdersMenu()
      case 'ask':
        return this.go({
          kind: 'actions',
          title: `Cancel this order?`,
          items: [
            // The safe answer comes first, so a stray press keeps the order.
            { label: 'No, keep it', act: 'orders' },
            { label: `Yes, cancel ${lowerFirst(orderRow(item.order))}`, act: 'cancel', order: item.order },
          ],
          back: 'actions',
          onBack: () => this.openOrdersMenu(),
        })
      case 'cancel':
        return this.cancelWorking(item.order)
      case 'alerts':
        return this.openAlertsMenu()
      case 'alert': {
        const rule: PriceRule = { id: `${p.conid}-${item.dir}-${item.price}`, conid: p.conid, symbol: p.symbol, dir: item.dir, price: item.price }
        this.alertState = { ...this.alertState, rules: [...this.alertState.rules.filter((r) => r.id !== rule.id), rule] }
        saveState(this.alertState)
        return this.go({ kind: 'detail', toast: `Alert set: ${p.symbol} ${item.dir} ${price(item.price)}. Keep the app open.` })
      }
      case 'unalert':
        this.alertState = { ...this.alertState, rules: this.alertState.rules.filter((r) => r.id !== item.id) }
        saveState(this.alertState)
        // Back out of the menu: staying put leaves the cursor on an "add" row one press from re-adding it.
        return this.go({ kind: 'detail', toast: 'Alert removed.' })
      case 'custom': {
        const max = this.maxFor(item.side, p)
        return this.go({ kind: 'amount', side: item.side, digits: new Array(pickerWidth(max)).fill(0), pos: 0, max })
      }
      case 'voice':
        return this.startListening()
      case 'detail':
        return this.go({ kind: 'detail' })
      case 'cancelAll':
        return this.cancelAll(p)
      case 'moveStop':
        return this.startOrder(p, 'SELL', item.order.qty, { type: 'STP', price: item.price, tif: 'GTC' }, item.order)
    }
  }

  // ---------------- side menu (tap, then hold) ----------------

  /** Portfolio order: biggest day P&L in dollars (default) or biggest % move; hidden watch rows left out. */
  private arrange(s: Session): Position[] {
    const all = sortedPositions(s).filter((p) => p.qty !== 0 || !this.hidden.has(p.conid))
    if (this.sortBy === 'move') all.sort((a, b) => Math.abs(dayChangePct(b)) - Math.abs(dayChangePct(a)))
    return all
  }

  /**
   * The items for the page being painted. Labels are verbs and are re-declared on every
   * rebuild, so a toggle ("Mute" / "Unmute") always reads right. Ids are fixed per action.
   */
  private sideMenu(): { itemName: string; itemID: number }[] {
    const items: { itemName: string; itemID: number; run: () => Promise<void> }[] = []
    const add = (itemID: number, itemName: string, run: () => Promise<void>) => items.push({ itemID, itemName, run })
    const v = this.view.kind
    const p = this.list[this.cursor]
    const s = this.session
    if ((v === 'detail' || v === 'why') && p && s) {
      const trade = this.broker.canTrade && !this.crypto
      const free = p.qty - reservedToSell(s, p.conid)
      // The OS list wraps around, so the first and last items are harmless ones and the
      // trades sit in the middle: one swipe too far never lands on "Buy".
      if (v === 'detail') add(15, 'Why is it moving?', () => this.explain(p))
      add(13, 'Alert me at +3%', () => this.setAlert(p, 'above', roundPrice(p.last * 1.03)))
      if (trade) {
        add(11, `Buy 10 ${p.symbol}`, () => this.startOrder(p, 'BUY', 10))
        const reserved = p.qty - free
        if (free > 0) add(12, reserved > 0 ? `Sell the ${shares(free)} free` : `Sell all ${shares(free)} ${p.symbol}`, () => this.startOrder(p, 'SELL', free))
      }
      const open = ordersFor(s, p.conid)
      const stop = open.find((o) => o.side === 'SELL' && o.type === 'STP' && o.price !== undefined)
      const even = roundPrice(p.avgCost)
      if (trade && this.broker.orderTypes && stop && p.avgCost > 0 && stop.price! < even && p.last > even * 1.002)
        add(18, 'Stop to break-even', () => this.askMoveStop(p, stop, even))
      if (open.length && this.broker.cancel) add(17, open.length === 1 ? `Cancel ${p.symbol} order` : `Cancel ${p.symbol} orders`, () => this.askCancelAll(p))
      if (this.fdn) add(5, 'Speak a command', () => this.startListening())
      add(14, 'Alert me at −3%', () => this.setAlert(p, 'below', roundPrice(p.last * 0.97)))
      if (p.qty === 0) add(16, 'Stop watching', () => this.hide(p))
    } else if ((v === 'actions' || v === 'result' || v === 'alert') && s) {
      // Deep in a menu or on a card: one way straight out, so the menu is never empty.
      add(7, 'Back to positions', () => this.go({ kind: 'positions' }))
      if (v === 'actions' && p) add(8, `Back to ${p.symbol}`, () => this.go({ kind: 'detail' }))
    } else if ((v === 'home' || v === 'positions') && s) {
      add(1, 'Refresh now', () => this.refreshNow())
      add(2, this.sortBy === 'pnl' ? 'Sort by % move' : 'Sort by day P&L', () => this.toggleSort())
      add(3, Date.now() < this.mutedUntil ? 'Unmute alerts' : 'Mute alerts 1 hour', () => this.toggleMute())
      add(4, 'Read portfolio aloud', () => this.readAloud())
      if (this.hidden.size) add(19, 'Show hidden stocks', () => this.unhideAll())
      add(6, s.demo ? 'Switch to IBKR' : 'Switch to demo mode', () => this.switchSource(!!s.demo))
    }
    this.menuActs = new Map(items.map((i) => [i.itemID, i.run]))
    return items.slice(0, 10).map(({ itemID, itemName }) => ({ itemID, itemName }))
  }

  private async refreshNow(): Promise<void> {
    await this.refresh()
    await this.render()
  }

  private async toggleSort(): Promise<void> {
    this.sortBy = this.sortBy === 'pnl' ? 'move' : 'pnl'
    writePref('ms.sort', this.sortBy)
    const keep = this.list[this.cursor]?.conid
    if (this.session) this.list = this.arrange(this.session)
    this.cursor = Math.max(0, this.list.findIndex((x) => x.conid === keep))
    if (this.view.kind === 'home') return this.go({ kind: 'positions' })
    await this.render()
  }

  private async toggleMute(): Promise<void> {
    this.mutedUntil = Date.now() < this.mutedUntil ? 0 : Date.now() + 3600_000
    writePref('ms.muted', String(this.mutedUntil))
    if (this.mutedUntil) this.alertQueue = []
    const back = this.view.kind === 'home' || this.view.kind === 'positions' ? this.view : undefined
    await this.go({ kind: 'result', back, text: `${this.mutedUntil ? 'Alerts muted for 1 hour' : 'Alerts back on'}\n\n${this.mutedUntil ? 'Your price alerts stay set and come back on by themselves.' : 'You’ll see price alerts again.'}\n\n[●] ok` })
  }

  private async readAloud(): Promise<void> {
    const s = this.session
    if (!s) return
    const day = s.positions.reduce((t, p) => t + dayPnl(p), 0)
    const held = this.list.filter((p) => p.qty > 0).slice(0, 3)
    const say = (n: number) => `${Math.abs(n) >= 1000 ? Math.round(Math.abs(n)).toLocaleString('en-US') : Math.abs(n).toFixed(2)} dollars`
    const text = [
      `Your account is worth ${say(s.account.netLiq)}, ${day >= 0 ? 'up' : 'down'} ${say(day)} today.`,
      ...held.map((p) => `${p.symbol.split('').join(' ')} is ${dayChangePct(p) >= 0 ? 'up' : 'down'} ${Math.abs(dayChangePct(p) * 100).toFixed(1)} percent.`),
    ].join(' ')
    // The phone speaks (G2 has no speaker): its own built-in voice, no account, nobody billed.
    const synth = typeof speechSynthesis !== 'undefined' ? speechSynthesis : null
    if (!synth) return this.go({ kind: 'result', text: 'This phone can’t read aloud.\n\n[●] ok' })
    // Say so on the glasses first (the voice comes from the phone), then step back by itself.
    const back = this.view.kind === 'home' || this.view.kind === 'positions' ? this.view : undefined
    const card: View = { kind: 'result', back, text: 'Reading your portfolio aloud\n\nOn your phone’s speaker.\n\n[●] ok' }
    await this.go(card)
    try {
      synth.cancel()
      synth.speak(new SpeechSynthesisUtterance(text))
    } catch (err) {
      console.warn('[read aloud]', err)
      return this.go({ kind: 'result', back, text: 'This phone can’t read aloud.\n\n[●] ok' })
    }
    setTimeout(() => void (this.view === card && this.go(back ?? { kind: 'home' })), 6000)
  }

  private async switchSource(toIbkr: boolean): Promise<void> {
    await this.go({ kind: 'message', text: toIbkr ? 'Switching to your IBKR account…' : 'Switching to demo mode…' })
    const u = new URL(location.href)
    u.searchParams.delete('demo')
    if (toIbkr) u.searchParams.set('broker', 'ibkr')
    else u.searchParams.delete('broker')
    location.href = u.toString()
  }

  private async setAlert(p: Position, dir: 'above' | 'below', at: number): Promise<void> {
    const rule: PriceRule = { id: `${p.conid}-${dir}-${at}`, conid: p.conid, symbol: p.symbol, dir, price: at }
    this.alertState = { ...this.alertState, rules: [...this.alertState.rules.filter((r) => r.id !== rule.id), rule] }
    saveState(this.alertState)
    return this.go({ kind: 'detail', toast: `Alert set: ${p.symbol} ${dir} ${price(at)}. Keep the app open.` })
  }

  private async hide(p: Position): Promise<void> {
    this.hidden.add(p.conid)
    writePref('ms.hidden', JSON.stringify([...this.hidden]))
    if (this.session) this.list = this.arrange(this.session)
    this.cursor = Math.min(this.cursor, Math.max(0, this.list.length - 1))
    return this.go({ kind: 'positions' })
  }

  private async unhideAll(): Promise<void> {
    this.hidden.clear()
    writePref('ms.hidden', '[]')
    if (this.session) this.list = this.arrange(this.session)
    await this.render()
  }

  private async askCancelAll(p: Position): Promise<void> {
    const n = ordersFor(this.session, p.conid).length
    return this.go({
      kind: 'actions',
      title: n === 1 ? `Cancel your ${p.symbol} order?` : `Cancel all ${n} ${p.symbol} orders?`,
      // The safe answer first, so a stray press keeps them.
      items: [
        { label: n === 1 ? 'No, keep it' : 'No, keep them', act: 'detail' },
        { label: n === 1 ? 'Yes, cancel it' : `Yes, cancel all ${n}`, act: 'cancelAll' },
      ],
      back: 'detail',
    })
  }

  private async cancelAll(p: Position): Promise<void> {
    if (!this.broker.cancel) return
    const open = ordersFor(this.session, p.conid)
    this.busy = true
    await this.go({ kind: 'message', text: `Cancelling ${open.length === 1 ? 'the order' : `${open.length} orders`}…` })
    let done = 0
    const failed: string[] = []
    for (const o of open) {
      try {
        await this.broker.cancel(o.orderId)
        done++
      } catch (err) {
        failed.push((err as Error).message)
      }
    }
    try {
      await this.refresh()
    } finally {
      this.busy = false
    }
    const toast = failed.length ? `Cancelled ${done} of ${open.length}. ${failed[0]}` : done === 1 ? 'Order cancelled.' : `${done} orders cancelled.`
    return this.go({ kind: 'detail', toast })
  }

  private async askMoveStop(_p: Position, stop: OpenOrder, at: number): Promise<void> {
    return this.go({
      kind: 'actions',
      title: `Move the stop to ${price(at)} (your cost)?`,
      items: [
        { label: 'No, keep it', act: 'detail' },
        { label: `Yes, stop at ${price(at)}`, act: 'moveStop', order: stop, price: at },
      ],
      back: 'detail',
    })
  }

  private async onAmountPress(v: Extract<View, { kind: 'amount' }>): Promise<void> {
    if (v.pos < v.digits.length - 1) return this.go({ ...v, pos: v.pos + 1, warn: undefined })
    const n = digitsToNumber(v.digits)
    if (n < 1) {
      this.view = { ...v, warn: this.crypto ? 'Pick at least $1 (swipe up on a digit).' : 'Pick at least 1 share (swipe up on a digit).' }
      return this.updateLive()
    }
    const p = this.list[this.cursor]
    if (p) return this.crypto ? this.startOrder(p, v.side, dollarsToQty(n, p.last, v.side, p.qty)) : this.afterSize(p, v.side, n)
  }

  // ---------------- limit / stop orders ----------------

  /** After the size: "how?" (market or a limit) when the broker takes limit orders. */
  private async afterSize(p: Position, side: Side, qty: number): Promise<void> {
    if (!this.broker.orderTypes || this.crypto) return this.startOrder(p, side, qty)
    const items: MenuItem[] = termsOptions(side, p.last).map((o) => ({ label: o.label, act: 'order', side, qty, terms: o }))
    return this.go({
      kind: 'actions',
      items,
      title: `${side === 'SELL' ? 'Sell' : 'Buy'} ${shares(qty)} ${p.symbol} · at what price?`,
      back: 'actions',
      onBack: () => this.openSizeMenu(side),
    })
  }

  /** Stop presets for the shares not already in a sell order. GTC: it protects until cancelled. */
  private async openProtectMenu(): Promise<void> {
    const p = this.list[this.cursor]
    if (!p) return this.go({ kind: 'positions' })
    const free = p.qty - reservedToSell(this.session, p.conid)
    if (free <= 0) return this.go({ kind: 'detail', toast: 'All your shares are already in open orders.' })
    const items: MenuItem[] = stopOptions(p.last, p.avgCost).map((o) => ({ label: o.label, act: 'order', side: 'SELL', qty: free, terms: o }))
    const hasOrders = ordersFor(this.session, p.conid).length > 0
    return this.go({
      kind: 'actions',
      items,
      title: `Stop · sell ${shares(free)} ${p.symbol} if it falls to`,
      back: 'actions',
      onBack: hasOrders ? () => this.openOrdersMenu() : undefined,
    })
  }

  private async openOrdersMenu(): Promise<void> {
    const p = this.list[this.cursor]
    if (!p) return this.go({ kind: 'positions' })
    const open = ordersFor(this.session, p.conid)
    if (!open.length) return this.go({ kind: 'actions', items: this.rootMenu(p), back: 'detail' })
    const items: MenuItem[] = open.slice(0, 4).map((o) => ({ label: orderRow(o), act: 'ask', order: o }))
    if (p.qty - reservedToSell(this.session, p.conid) > 0) items.push({ label: 'Add a stop…', act: 'protect' })
    return this.go({ kind: 'actions', items, title: `${p.symbol} · open orders`, back: 'actions' })
  }

  // ---------------- alerts ----------------

  private async openAlertsMenu(): Promise<void> {
    const p = this.list[this.cursor]
    if (!p) return this.go({ kind: 'positions' })
    const mine = this.alertState.rules.filter((r) => r.conid === p.conid).slice(0, 2)
    const items: MenuItem[] = mine.map((r) => ({ label: `Remove: ${r.dir} ${price(r.price)}`, act: 'unalert', id: r.id }))
    for (const o of alertOptions(p.last)) {
      if (items.length >= 5) break
      if (mine.some((r) => r.dir === o.dir && r.price === o.price)) continue
      items.push({ label: `${o.dir === 'above' ? 'Rises to' : 'Falls to'} ${price(o.price)}  ·  ${o.dir === 'above' ? '+' : '−'}${o.pct}%`, act: 'alert', dir: o.dir, price: o.price })
    }
    return this.go({ kind: 'actions', items, title: `Alert me when ${p.symbol}…`, back: 'actions' })
  }

  /** Show the next queued alert if the user is just looking (never over a menu or an order). */
  private async showNextAlert(): Promise<boolean> {
    if (!['home', 'positions', 'detail'].includes(this.view.kind) || this.busy) return false
    const a = this.alertQueue.shift()
    if (!a) return false
    await this.go({ kind: 'alert', alert: a, prev: this.view })
    this.clearAlertTimer()
    // A glance, not a takeover: it steps aside on its own after 20 s.
    this.alertTimer = setTimeout(() => void (this.view.kind === 'alert' && this.view.alert === a && this.dismissAlert()), 20_000)
    return true
  }

  private clearAlertTimer(): void {
    if (this.alertTimer) clearTimeout(this.alertTimer)
    this.alertTimer = null
  }

  private async dismissAlert(): Promise<void> {
    this.clearAlertTimer()
    if (this.view.kind !== 'alert') return
    await this.go(this.view.prev)
    await this.showNextAlert()
  }

  private async cancelWorking(o: OpenOrder): Promise<void> {
    if (!this.broker.cancel) return
    this.busy = true
    await this.go({ kind: 'message', text: `Cancelling ${lowerFirst(orderRow(o))}…` })
    let toast: string
    try {
      toast = await this.broker.cancel(o.orderId)
      await this.refresh()
    } catch (err) {
      toast = `Not cancelled: ${(err as Error).message}`
    } finally {
      this.busy = false
    }
    await this.go({ kind: 'detail', toast })
  }

  // ---------------- voice amount ----------------

  private async startListening(): Promise<void> {
    const p = this.list[this.cursor]
    if (!p || !this.fdn) return
    await this.go({ kind: 'listen', line: this.voiceDemo ? 'Listening… (demo: always hears “sell 72”)' : 'Listening…' })
    const setLine = (line: string) => {
      if (this.view.kind !== 'listen') return
      this.view = { ...this.view, line }
      void this.updateLive()
    }
    const attempt = (this.listenAttempt = (this.listenAttempt ?? 0) + 1)
    const current = () => this.listenAttempt === attempt && this.view.kind === 'listen'
    devlog('voice: start', { mode: this.fdn.mode })
    // Arm the give-up timer BEFORE the mic setup: setup itself (backend handshake, socket,
    // bridge audio) can stall, and the timer used to be set only after it finished, so a
    // stalled setup left the glasses on "Listening…" forever.
    if (this.listenTimer) clearTimeout(this.listenTimer)
    this.listenTimer = setTimeout(() => {
      if (!current()) return
      devlog('voice: gave up after 10 s', { micOpen: !!this.mic })
      const opened = !!this.mic
      void this.stopListening()
      void upgradeText(this.bridge, ID.STATUS, 'status', '○ Stopped')
      setLine(opened ? 'Didn’t hear an amount. Double press to go back.' : 'Voice didn’t start. Double press to go back.')
    }, 10_000)
    try {
      const mic = await this.fdn.voice.listen({
        keyterms: ['buy', 'sell', 'shares', 'half', 'all', 'one', 'buy one', 'sell one'],
        // A short order ends sooner than the 1.2 s default pause, and each stage shows on
        // the glasses so the wait never looks frozen.
        silenceMs: 700,
        onState: (st, info) => {
          devlog('voice: state', st, info ?? '')
          if (st === 'speech') {
            void upgradeText(this.bridge, ID.STATUS, 'status', '● Hearing you')
            setLine('Hearing you…')
          } else if (st === 'transcribing') {
            // The free speech model can take a few seconds: show it's working, and swap the
            // 10 s no-speech timer for a longer one so it doesn't cut the answer off.
            if (this.listenTimer) clearTimeout(this.listenTimer)
            this.listenTimer = setTimeout(() => {
              if (!current()) return
              devlog('voice: transcription took over 20 s')
              void this.stopListening()
              setLine('That took too long. Double press and try again.')
            }, 20_000)
            void upgradeText(this.bridge, ID.STATUS, 'status', '○ Working…')
            setLine('Got it, reading your order…')
          }
        },
        onInterim: (t) => setLine(`“${t}”`),
        onFinal: (t) => { devlog('voice: final', t); void this.onHeard(t) },
        onError: (e) => { devlog('voice: error', e); setLine('Didn’t catch that. Double press, then try again.') },
      })
      devlog('voice: mic open', { transport: mic.transport })
      // Setup finished after we gave up or left the screen: close the mic right away.
      if (!current()) return void mic.stop().catch(() => undefined)
      this.mic = mic
    } catch (err) {
      devlog('voice: listen failed', err)
      console.error(err)
      if (current()) {
        if (this.listenTimer) clearTimeout(this.listenTimer)
        this.listenTimer = null
        setLine('Voice isn’t available right now.')
      }
    }
  }

  private async stopListening(): Promise<void> {
    if (this.listenTimer) clearTimeout(this.listenTimer)
    this.listenTimer = null
    const m = this.mic
    this.mic = null
    if (m) await m.stop().catch(() => undefined)
  }

  private async onHeard(text: string): Promise<void> {
    if (this.view.kind !== 'listen') return
    await this.stopListening()
    const p = this.list[this.cursor]
    if (!p) return
    const heard = parseAmount(text, p.qty)
    // Crypto: "buy 100" means $100; "sell half" / "sell all" already come back as coin units.
    if (heard && this.crypto && heard.qty >= 1 && !/\b(all|everything|whole|half|quarter)\b/i.test(text)) {
      heard.qty = dollarsToQty(heard.qty, p.last, heard.side ?? 'BUY', p.qty)
    }
    if (heard && this.crypto && /\bhalf\b/i.test(text)) heard.qty = Math.round((p.qty / 2) * 1e8) / 1e8
    const retry = (why: string) => {
      this.view = { kind: 'listen', line: `${why}\nDouble press and try again.` }
      return this.updateLive()
    }
    if (!heard || !(heard.qty > 0) || (!this.crypto && heard.qty < 1)) return retry(`Heard “${text}”, but no amount.`)
    if (!heard.side) return retry(`Heard ${heard.qty}. Say “sell ${heard.qty}” or “buy ${heard.qty}”.`)
    // Same path as every other order: pre-checks, broker preview, then the confirm card.
    return this.startOrder(p, heard.side, heard.qty)
  }

  /**
   * One short AI line on the likely reason, grounded in today's headlines, then the two
   * freshest headlines. No headlines → null (the broker's plain answer). Paid only by the
   * user's own key or the backend's free tier; Chris's key only on his unlocked devices.
   */
  private async aiWhy(p: Position): Promise<string | null> {
    const news = (await headlines(p.symbol, p.name)).slice(0, 5)
    if (!news.length || !this.fdn) return null
    const pct = dayChangePct(p) * 100
    const r = await this.fdn.ask({
      model: 'fast',
      maxTokens: 80,
      system: 'You explain stock moves on smart glasses. One plain sentence, at most 16 words. No advice, no hedging filler. Only cite a headline if it plausibly explains the move; otherwise say it is likely moving with the market.',
      prompt: `${p.symbol} (${p.name}) is ${pct >= 0 ? 'up' : 'down'} ${Math.abs(pct).toFixed(1)}% today. Headlines, newest first:\n${news.map((h) => `- ${h.title}${h.at ? ` (${age(h.at)} ago)` : ''}`).join('\n')}\nWhy is it moving?`,
    })
    const line = r.text.trim().replace(/\s+/g, ' ')
    if (!line) return null
    return [line, ...news.slice(0, 2).map((h) => `• ${h.title}${h.at ? `  (${age(h.at)})` : ''}`)].join('\n')
  }

  private whySource(): string {
    // Without the shared backend, crypto 'why' is Coinbase's own 24 h stats, not AI.
    if (this.fdn?.mode === 'live') return 'AI · news'
    return this.crypto ? 'Coinbase 24 h' : this.fallbackSource()
  }

  /** What the broker's own answer is built from when there's no AI line. */
  private fallbackSource(): string {
    return this.broker.label === 'Demo' ? 'Sample' : this.broker.label.includes('IBKR') ? 'Headlines' : 'Price only'
  }

  isCrypto(): boolean {
    return this.crypto
  }

  /** Phone page entry: open the confirm flow on the glasses for a typed amount (dollars for crypto). */
  async requestOrder(conid: number, side: Side, qty: number): Promise<string> {
    const i = this.list.findIndex((x) => x.conid === conid)
    if (i < 0) return 'That position isn’t in your portfolio.'
    if (this.crypto) qty = dollarsToQty(qty, this.list[i].last, side, this.list[i].qty)
    if (['confirm', 'listen'].includes(this.view.kind) || this.busy) return 'Finish or cancel the order on your glasses first.'
    this.cursor = i
    await this.startOrder(this.list[i], side, qty)
    const v = this.view as View
    if (v.kind === 'confirm' || v.kind === 'note') return 'Check your glasses and press to confirm.'
    // Say why on the phone too, not only on the glasses.
    if (v.kind === 'detail' && v.toast) return v.toast
    if (v.kind === 'result') return v.text.split('\n\n[●]')[0].replace(/\n+/g, ' ')
    return 'Not sent. See your glasses.'
  }

  positionsForPhone(): { conid: number; symbol: string; qty: number; free: number; last: number }[] {
    const s = this.session
    return this.list.map((p) => ({ conid: p.conid, symbol: p.symbol, qty: p.qty, free: p.qty - (s ? reservedToSell(s, p.conid) : 0), last: p.last }))
  }

  private async explain(p: Position): Promise<void> {
    const cached = this.whyCache.get(`${p.symbol}:${dayChangePct(p).toFixed(3)}`)
    if (cached) return this.go({ kind: 'why', body: cached, source: this.whySource() })
    await this.go({ kind: 'why', body: 'Checking the news…', source: this.whySource() })
    this.busy = true
    let body: string
    let source = this.whySource()
    try {
      const ai = this.fdn?.mode === 'live' && !this.crypto ? await this.aiWhy(p).catch((e) => (console.warn('[why] AI unavailable', e), null)) : null
      if (this.fdn?.mode === 'live' && !this.crypto && !ai) source = this.fallbackSource()
      body = ai ?? (await this.broker.explain(p.symbol, dayChangePct(p)))
      this.whyCache.set(`${p.symbol}:${dayChangePct(p).toFixed(3)}`, body)
    } catch (err) {
      console.error(err)
      body = 'Couldn’t get an answer right now.\nTry again in a minute.'
    } finally {
      this.busy = false
    }
    if (this.view.kind !== 'why') return
    this.view = { kind: 'why', body, source }
    await this.render()
  }

  // ---------------- guarded trading ----------------

  private secondsLeft(v: { shownAt: number }): number {
    return Math.max(0, Math.ceil((v.shownAt + SAFETY.autoCancelMs - Date.now()) / 1000))
  }

  private async startOrder(p: Position, side: Side, qty: number, how: OrderTerms = { type: 'MKT' }, replaces?: OpenOrder): Promise<void> {
    const s = this.session
    if (!s) return
    this.replacing = replaces ?? null
    const req = { conid: p.conid, symbol: p.symbol, side, qty, ...how }
    // A replacement stop may use the shares its old stop holds; that one goes once this is placed.
    const check = checkOrder(req, s.account, p, this.maxOrderValue, s.kind ?? 'stock', reservedToSell(s, p.conid) - (replaces?.qty ?? 0))
    if (!check.ok) return this.go({ kind: 'detail', toast: `Not sent: ${check.reason}` })

    await this.go({ kind: 'message', text: `Checking ${side.toLowerCase()} ${shares(qty)} ${p.symbol}${how.type === 'MKT' ? '' : ` (${terms(how)})`}…` })
    this.busy = true
    let preview: OrderPreview
    try {
      preview = await this.broker.preview(req)
    } catch (err) {
      this.busy = false
      return this.go({ kind: 'detail', toast: `Not sent: ${(err as Error).message}` })
    }
    this.busy = false
    this.acceptedNotes = [...preview.warnings]
    // A note too long to sit under the order rows gets its own card first, so the confirm
    // card always keeps price, value and holding visible.
    if (preview.warnings.length && !noteFitsConfirm(preview.warnings.join(' '))) return this.go({ kind: 'note', preview })
    await this.go({ kind: 'confirm', preview, shownAt: Date.now() })
    this.startConfirmTimer()
  }

  private startConfirmTimer(): void {
    this.stopConfirmTimer()
    let armedShown = false
    // Flip the footer to "PLACE ORDER" the moment presses start counting, not on the next tick.
    const shownAt = this.view.kind === 'confirm' ? this.view.shownAt : 0
    setTimeout(() => {
      const v = this.view
      if (v.kind === 'confirm' && v.shownAt === shownAt) void upgradeText(this.bridge, ID.FOOTER, 'footer', confirmFooter(true, this.secondsLeft(v)))
    }, SAFETY.armDelayMs)
    this.confirmTimer = setInterval(() => {
      const v = this.view
      if (v.kind !== 'confirm') return this.stopConfirmTimer()
      const left = this.secondsLeft(v)
      if (left <= 0) return void this.cancelOrder('Order cancelled (timed out).')
      const armed = Date.now() - v.shownAt >= SAFETY.armDelayMs
      if (armed && !armedShown) armedShown = true
      void upgradeText(this.bridge, ID.FOOTER, 'footer', confirmFooter(armed, left))
    }, 1000)
  }

  private stopConfirmTimer(): void {
    if (this.confirmTimer) clearInterval(this.confirmTimer)
    this.confirmTimer = null
  }

  private async cancelOrder(toast: string): Promise<void> {
    this.stopConfirmTimer()
    if (this.view.kind !== 'confirm') return
    // Answer IBKR's question with "no", so it doesn't keep an inactive order around.
    const tok = this.view.preview.token
    if (tok.startsWith('reply:')) void this.broker.decline?.(tok).catch(() => undefined)
    await this.go({ kind: 'detail', toast })
  }

  private async placeOrder(v: Extract<View, { kind: 'confirm' }>): Promise<void> {
    // A press that lands before the card has been readable is ignored, never treated
    // as consent (it is usually the tail of the press that opened the card).
    if (Date.now() - v.shownAt < SAFETY.armDelayMs) return
    if (this.secondsLeft(v) <= 0) return this.cancelOrder('Order cancelled (timed out).')
    this.stopConfirmTimer()
    this.busy = true
    await this.go({ kind: 'message', text: `Sending ${v.preview.request.side.toLowerCase()} ${shares(v.preview.request.qty)} ${v.preview.request.symbol}…` })
    try {
      const r = await this.broker.place(v.preview)
      if (r.status === 'needs_reply' && r.replyId && r.message && this.acceptedNotes.some((n) => n.includes(r.message))) {
        // IBKR asks again about the very note the user just read and pressed through for
        // this order (e.g. no market data): that press was the answer, don't ask twice.
        this.acceptedNotes = []
        this.busy = false
        return this.placeOrder({ ...v, preview: { ...v.preview, token: `reply:${r.replyId}` }, shownAt: Date.now() - SAFETY.armDelayMs })
      }
      if (r.status === 'needs_reply' && r.replyId) {
        // IBKR's own warning ("this order may move the market", "price far from last"...)
        // gets a second, freshly armed confirm card. Never answered automatically.
        this.busy = false
        await this.go({ kind: 'confirm', preview: { ...v.preview, warnings: [r.message], token: `reply:${r.replyId}` }, shownAt: Date.now() })
        this.startConfirmTimer()
        return
      }
      const tag = this.session?.demo ? 'demo' : this.crypto ? 'practice' : 'paper'
      let moved = ''
      const old = this.replacing
      this.replacing = null
      if (old && (r.status === 'submitted' || r.status === 'filled') && this.broker.cancel) {
        try {
          await this.broker.cancel(old.orderId)
          moved = `\nOld stop at ${price(old.price ?? 0)} cancelled.`
        } catch (err) {
          moved = `\nThe old stop is still open: ${(err as Error).message}`
        }
      }
      const line =
        r.status === 'filled'
          ? `Filled · ${tag}\n\n${r.message} at ${price(r.avgPrice)}\nOrder ${r.orderId}`
          : r.status === 'submitted' && v.preview.request.type !== 'MKT'
            ? `Order working · ${tag}\n\n${v.preview.request.side === 'SELL' ? 'Sell' : 'Buy'} ${shares(v.preview.request.qty)} ${v.preview.request.symbol} · ${terms(v.preview.request)}\n${v.preview.request.tif === 'GTC' ? 'Stays open until you cancel it.' : 'Open until it fills or the day ends.'}\nOrder ${r.orderId}`
          : r.status === 'submitted'
            ? `Submitted · ${tag}\n\n${r.message}\nOrder ${r.orderId}`
            : `Order ${r.status}\n\n${r.message}`
      await this.refresh()
      this.busy = false
      await this.go({ kind: 'result', text: `${line}${moved}\n\n[●] done` })
    } catch (err) {
      this.busy = false
      await this.go({ kind: 'result', text: `Order not placed\n\n${(err as Error).message}\n\n[●] back` })
    }
  }

  // Exposed for the phone page's debug panel.
  describe(): string {
    const p = this.list[this.cursor]
    return `${this.view.kind}${p ? ` · ${p.symbol} ${shares(p.qty)}` : ''}${this.view.kind === 'why' ? ` · ${whyTitle(p!)}` : ''}`
  }
}
