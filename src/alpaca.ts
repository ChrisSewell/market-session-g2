// Real-data broker: the user's own Alpaca paper account, reached through the shared
// foundation Worker (/v1/ibkr/*, see worker/ibkr.ts). The Worker holds no keys of Chris's:
// it uses the key the user saved in the guided key setup (provider 'alpaca').

import type { Broker } from './broker'
import type { OrderPreview, OrderRequest, OrderResult, Session } from './model'
import type { Foundation } from './foundation/index'

export class AlpacaBroker implements Broker {
  readonly label = 'Alpaca paper'
  readonly canTrade = true
  private last?: Session
  private used = new Set<string>()

  constructor(private readonly fdn: Foundation) {}

  /** True once loaded and the paper account holds no stocks (fresh accounts start with cash only). */
  get isEmpty(): boolean {
    return !!this.last && this.last.positions.length === 0
  }

  /**
   * A fresh paper account has $100k cash and nothing to look at. One tap buys a small,
   * fixed basket (paper money only) so the glasses have a portfolio to show.
   */
  async buyStarter(): Promise<string> {
    const basket: [string, number][] = [['SPY', 10], ['AAPL', 15], ['MSFT', 6], ['NVDA', 20], ['AMZN', 12], ['TSLA', 5], ['META', 3], ['GOOGL', 12]]
    let ok = 0
    let queued = 0
    for (const [symbol, qty] of basket) {
      const token = `ms-starter-${symbol}-${Date.now().toString(36)}`
      try {
        const r = await this.fdn.app<OrderResult>('/order', { method: 'POST', body: { symbol, side: 'BUY', qty, clientOrderId: token }, timeoutMs: 15000 })
        if (r.status === 'filled') ok++
        else if (r.status === 'submitted') queued++
      } catch {
        /* skip that one */
      }
    }
    if (ok) return `Bought ${ok} stocks with paper money.`
    if (queued) return `${queued} paper orders placed. They fill when the market opens.`
    return 'Couldn’t place the starter orders.'
  }

  /** Whether this device has working Alpaca keys saved. */
  static async linked(fdn: Foundation): Promise<boolean> {
    try {
      const r = await fdn.app<{ linked: boolean }>('/status', { timeoutMs: 8000 })
      return !!r.linked
    } catch {
      return false
    }
  }

  async load(): Promise<Session> {
    this.last = await this.fdn.app<Session>('/session', { timeoutMs: 12000 })
    return this.last
  }

  async preview(req: OrderRequest): Promise<OrderPreview> {
    // Alpaca has no what-if endpoint; estimate from the latest price. Paper orders are commission-free.
    const s = this.last ?? (await this.load())
    const p = s.positions.find((x) => x.conid === req.conid)
    if (!p) throw new Error(`No position in ${req.symbol}`)
    const warnings: string[] = []
    if (s.market.phase !== 'open') warnings.push('Market closed. Fill price may differ.')
    return {
      request: req,
      estPrice: p.last,
      estValue: p.last * req.qty,
      estCommission: 0,
      warnings,
      // Sent to Alpaca as client_order_id, which Alpaca enforces as unique: one card, one order.
      token: `ms-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
    }
  }

  async place(preview: OrderPreview): Promise<OrderResult> {
    if (this.used.has(preview.token)) throw new Error('This order was already sent.')
    this.used.add(preview.token)
    const { symbol, side, qty } = preview.request
    const r = await this.fdn.app<OrderResult>('/order', {
      method: 'POST',
      body: { symbol, side, qty, clientOrderId: preview.token },
      timeoutMs: 15000,
    })
    // Alpaca ids are UUIDs; the first block is enough to find it in the Alpaca dashboard.
    return { ...r, orderId: r.orderId.split('-')[0] }
  }

  /** changePct is a fraction (0.025 = 2.5 %), as dayChangePct returns; the Worker takes percent. */
  async explain(symbol: string, changePct: number): Promise<string> {
    const r = await this.fdn.app<{ text: string }>(`/why?symbol=${encodeURIComponent(symbol)}&pct=${(changePct * 100).toFixed(2)}`, { timeoutMs: 15000 })
    return r.text
  }
}

/** Phone-page actions for the account section (connect, disconnect, starter basket). */
export function accountHandlers(fdn: Foundation | undefined, alpaca: AlpacaBroker | null) {
  return {
    connect: async (): Promise<boolean> => {
      if (!fdn) return false
      // 'alpaca' is a provider the foundation adds for this app (worker/ibkr.ts ALPACA_PROVIDER).
      await fdn.keys.openSetup(['alpaca' as never], { open: true })
      const end = Date.now() + 10 * 60_000
      while (Date.now() < end) {
        await new Promise((r) => setTimeout(r, 3000))
        if (await AlpacaBroker.linked(fdn)) return true
      }
      return false
    },
    disconnect: async (): Promise<void> => {
      await fdn?.keys.remove('alpaca' as never)
    },
    starter: alpaca ? () => alpaca.buyStarter() : undefined,
    isEmpty: alpaca ? () => alpaca.isEmpty : undefined,
  }
}
