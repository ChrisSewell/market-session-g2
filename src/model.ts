// The data contract between brokers (fixtures, Flex, Client Portal Gateway) and the
// glasses screens. Screens only ever read a Session; brokers only ever produce one.

export type AccountMode = 'paper' | 'live' | 'readonly'

/** US equity session phase, in exchange time (America/New_York). */
export type MarketPhase = 'pre' | 'open' | 'post' | 'closed' | 'always'

/** Stocks trade whole shares in market hours; crypto trades fractions 24/7, sized in dollars. */
export type AssetKind = 'stock' | 'crypto'

export interface Market {
  phase: MarketPhase
  /** Epoch ms of the next phase change (open → close, closed → next open). */
  nextChangeAt: number
}

export interface Position {
  /** IBKR contract id; the stable key for orders. */
  conid: number
  symbol: string
  name: string
  qty: number
  avgCost: number
  last: number
  prevClose: number
  /** Intraday price points, oldest first (for the sparkline). May be empty. */
  intraday: number[]
  /** Today's P&L when it differs from qty × day change (shares bought or sold since the last close). */
  todayPnl?: number
}

export interface Account {
  id: string
  mode: AccountMode
  currency: string
  netLiq: number
  /** Net liquidation at the previous close; day P&L = netLiq − this (cash moves aside). */
  netLiqPrevClose: number
  cash: number
  buyingPower: number
  /** Intraday account value points, oldest first. */
  intraday: number[]
}

export interface Session {
  /** Defaults to 'stock'. */
  kind?: AssetKind
  /** Sample data (no broker): labelled Demo everywhere so it never passes for a real account. */
  demo?: boolean
  account: Account
  market: Market
  positions: Position[]
  /** Epoch ms the data was fetched. */
  asOf: number
  /** True when prices are delayed or end-of-day (Flex), so the UI can say so. */
  delayed: boolean
  /** Working limit and stop orders (brokers that support them). */
  orders?: OpenOrder[]
}

// ---- derived values (pure; screens call these, never recompute inline) ----

export const dayChange = (p: Position): number => p.last - p.prevClose
export const dayChangePct = (p: Position): number => (p.prevClose ? (p.last - p.prevClose) / p.prevClose : 0)
export const dayPnl = (p: Position): number => p.todayPnl ?? (p.last - p.prevClose) * p.qty
export const marketValue = (p: Position): number => p.last * p.qty
export const unrealized = (p: Position): number => (p.last - p.avgCost) * p.qty

export const accountDayPnl = (a: Account): number => a.netLiq - a.netLiqPrevClose
export const accountDayPnlPct = (a: Account): number =>
  a.netLiqPrevClose ? (a.netLiq - a.netLiqPrevClose) / a.netLiqPrevClose : 0
export const totalUnrealized = (s: Session): number => s.positions.reduce((t, p) => t + unrealized(p), 0)

/** The position moving most today by |%|, the one worth a glance. */
export function topMover(s: Session): Position | null {
  let best: Position | null = null
  // Holdings first: a watch row is the top mover only when nothing is held.
  const pool = s.positions.some((p) => p.qty > 0) ? s.positions.filter((p) => p.qty > 0) : s.positions
  for (const p of pool) if (!best || Math.abs(dayChangePct(p)) > Math.abs(dayChangePct(best))) best = p
  return best
}

/** Positions ordered for the list: biggest absolute day P&L first. */
export function sortedPositions(s: Session): Position[] {
  return [...s.positions].sort((a, b) => Math.abs(dayPnl(b)) - Math.abs(dayPnl(a)))
}

// ---- orders ----

export type Side = 'BUY' | 'SELL'

export type OrderType = 'MKT' | 'LMT' | 'STP'
export type TimeInForce = 'DAY' | 'GTC'

/** How an order executes: at market, at a limit price, or a stop that triggers a market sell. */
export interface OrderTerms {
  type: OrderType
  /** LMT: the limit price. STP: the trigger price. */
  price?: number
  /** DAY unless set; stops default to GTC (they protect a position until cancelled). */
  tif?: TimeInForce
}

export interface OrderRequest extends OrderTerms {
  conid: number
  symbol: string
  side: Side
  qty: number
}

export interface OpenOrder extends OrderTerms {
  orderId: string
  conid: number
  symbol: string
  side: Side
  /** Shares still to fill. */
  qty: number
}

/** Shares of a position already committed to working sell orders (so a new sell can't oversell). */
export function reservedToSell(s: Session | null | undefined, conid: number): number {
  return (s?.orders ?? []).filter((o) => o.conid === conid && o.side === 'SELL').reduce((t, o) => t + o.qty, 0)
}

export const ordersFor = (s: Session | null | undefined, conid: number): OpenOrder[] => (s?.orders ?? []).filter((o) => o.conid === conid)

export interface OrderPreview {
  request: OrderRequest
  estPrice: number
  estValue: number
  estCommission: number
  /** Broker warnings that must be shown before confirming (IBKR "reply" messages). */
  warnings: string[]
  /** Opaque token the broker needs to place exactly this previewed order. */
  token: string
}

export type OrderStatus = 'submitted' | 'filled' | 'rejected' | 'cancelled' | 'needs_reply'

export interface OrderResult {
  status: OrderStatus
  filledQty: number
  avgPrice: number
  message: string
  orderId: string
  /** IBKR: the broker asked a question (message) that must be answered before the order goes. */
  replyId?: string
}
