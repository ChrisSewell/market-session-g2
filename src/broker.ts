// Broker abstraction. The glasses only talk to a Broker; DemoBroker runs on fixtures.
// A Flex (read-only) or Gateway (paper trading via a Mac relay) broker plugs in here
// later without touching any screen.

import type { OrderPreview, OrderRequest, OrderResult, Session } from './model'
import { DemoMarket, DEMO_WHY, type DemoScenario } from './fixtures'

export interface Broker {
  readonly label: string
  /** Whether this broker can place orders at all (Flex can't). */
  readonly canTrade: boolean
  load(): Promise<Session>
  preview(req: OrderRequest): Promise<OrderPreview>
  place(preview: OrderPreview): Promise<OrderResult>
  /** Two short sentences on why a symbol is moving today. */
  explain(symbol: string, changePct: number): Promise<string>
  /** Limit and stop orders, plus cancel. Brokers without it place market orders only. */
  readonly orderTypes?: boolean
  cancel?(orderId: string): Promise<string>
  /** Answer "no" to the broker's question about an order (a reply: token) the user didn't confirm. */
  decline?(token: string): Promise<void>
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

export class DemoBroker implements Broker {
  readonly label = 'Demo'
  readonly canTrade = true
  readonly orderTypes = true
  private market: DemoMarket
  private used = new Set<string>()

  constructor(scenario: DemoScenario = 'mixed') {
    this.market = new DemoMarket(scenario)
  }

  async load(): Promise<Session> {
    this.market.tick()
    this.market.workOrders()
    return this.market.snapshot()
  }

  async preview(req: OrderRequest): Promise<OrderPreview> {
    await wait(350)
    const s = this.market.snapshot()
    const p = s.positions.find((x) => x.conid === req.conid)
    if (!p) throw new Error(`No position in ${req.symbol}`)
    const estPrice = req.type === 'MKT' ? p.last : req.price ?? p.last
    const estValue = estPrice * req.qty
    const warnings: string[] = []
    if (s.market.phase !== 'open' && req.type === 'MKT') warnings.push('Market closed. Fill price may differ.')
    return {
      request: req,
      estPrice,
      estValue,
      estCommission: Math.max(1, Math.min(0.005 * req.qty, estValue * 0.01)),
      warnings,
      token: `demo-${req.conid}-${req.side}-${req.qty}-${Date.now()}`,
    }
  }

  async place(preview: OrderPreview): Promise<OrderResult> {
    // A preview token places at most one order, so a repeated press can't double-fill.
    if (this.used.has(preview.token)) throw new Error('This order was already sent.')
    this.used.add(preview.token)
    await wait(700)
    const { conid, side, qty } = preview.request
    if (preview.request.type !== 'MKT') {
      const r = this.market.addOrder(preview.request)
      return {
        status: r.filled ? 'filled' : 'submitted',
        filledQty: r.filled ? qty : 0,
        avgPrice: r.px,
        message: r.filled ? `${side === 'SELL' ? 'Sold' : 'Bought'} ${qty} ${preview.request.symbol}` : 'Working. It stays open until it fills or you cancel it.',
        orderId: r.orderId,
      }
    }
    const px = this.market.fill(conid, side, qty)
    return {
      status: 'filled',
      filledQty: qty,
      avgPrice: px,
      message: `${side === 'SELL' ? 'Sold' : 'Bought'} ${qty} ${preview.request.symbol}`,
      orderId: `D${Date.now() % 1e8}`,
    }
  }

  async cancel(orderId: string): Promise<string> {
    await wait(400)
    if (!this.market.cancelOrder(orderId)) throw new Error('That order already filled or was cancelled.')
    return 'Order cancelled.'
  }

  async explain(symbol: string): Promise<string> {
    await wait(900)
    return DEMO_WHY[symbol] ?? 'No clear news today; it is moving with the market.'
  }
}
