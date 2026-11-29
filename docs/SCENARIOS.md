# End-to-end scenarios

Every path a user can take, for the pre-submission pass. **R** = run against the real IBKR
paper account (simulator on the Mac, `?broker=ibkr`). **F** = run against the stand-in
gateway (`dev/fake-gateway.mts`) because the real account can't be put in that state on
demand. **D** = demo mode (no broker). Each run records a screenshot per step and notes
anything cut off, misaligned, wrong, slow, or confusing.

Input names: `click` = press, `double_click` = double press, `up`/`down` = swipe.

## Glasses: reading

| ID | Mode | Scenario | Expect |
|---|---|---|---|
| G1 | R | Cold start | Loading, then home: account value, today's P&L, market status (closed, next open), top mover, `[●] positions` |
| G2 | R | Home → positions | NVDA 100 plus the watch rows (AAPL, MSFT, TSLA, SPY at 0); columns aligned, nothing cut |
| G3 | R | Swipe through every position, top to bottom and back | Cursor wraps or stops sensibly; scroll arrows match |
| G4 | R | Open NVDA detail, then a watch row (0 held) | Banner price and change, 4 value rows, chart accent; watch row has no Gain nonsense |
| G5 | R | Wait 60 s on home, then on detail | Values refresh in place, no flicker, no jump back |
| G6 | R | "Why is it moving?" with no AI backend | Clear message, double press returns |
| G7 | R | Double press from every screen | Goes back one level; at home it exits (OS prompt) |

## Glasses: trading

| ID | Mode | Scenario | Expect |
|---|---|---|---|
| T1 | R | Sell NVDA → 25% → at market → confirm → double press | "Order cancelled", nothing sent to IBKR |
| T2 | R | Confirm card: wait 15 s | Cancels itself; presses in the first second are ignored |
| T3 | R | Buy AAPL 1 share at market → place | Result shows filled (or working) with IBKR's real order id; AAPL appears with 1 held after refresh |
| T4 | R | Sell AAPL 1 → All → at market → place | Back to 0; row stays as a watch row |
| T5 | R | Buy MSFT 1 → limit −3% → place | Result says working; detail shows "Orders · 1 open…" |
| T6 | R | Orders → the MSFT limit → cancel → yes | Toast with IBKR's reply; order gone from IBKR within one refresh |
| T7 | R | NVDA → Protect with a stop → 10% below → place | Working stop; orders row reads "Stop sell 100 · $x · GTC" with the right trigger price |
| T8 | R | With the stop working, Sell NVDA | Sizes only offer shares not already in the stop; "All your shares…" if none free |
| T9 | R | Cancel the stop | Gone from IBKR; "Protect with a stop…" row returns |
| T10 | R | Custom amount: buy, step digits up/down, next, review | Picker is legible; estimate line updates; 0 shares warns |
| T11 | R | Buy more than the $25,000 order limit (custom 200 NVDA) | "Not sent: Over your $25,000 order limit." in full |
| T12 | R | Sell with nothing held (watch row) | No Sell row offered |
| T13 | R | IBKR asks a question on preview/place (e.g. outside-hours or size warning) | "IBKR asks" card in full; press sends the reply, double press cancels |
| T14 | R | Phone page: trade form → Send to glasses | Confirm card opens on glasses; phone shows the result text |
| T15 | F | IBKR rejects the order | "Order not placed" with IBKR's reason, wrapped, nothing cut |
| T16 | F | Long IBKR error on preview | Full card instead of a cut footer note |
| T17 | F | Limit fills / stop triggers while app open | Fill alert card; holding updates |

## Glasses: alerts

| ID | Mode | Scenario | Expect |
|---|---|---|---|
| A1 | R | Alert me at a price → +3% → back to detail | Toast "Alert set…" in full; row now "Alerts · 1 set…" |
| A2 | R | Alerts → Remove | Row returns to "Alert me at a price…" |
| A3 | F | Price crosses an alert | Alert card over home/positions/detail, never over a confirm card; auto-dismiss after 20 s |
| A4 | F | Big move 3 % / 5 % on a holding | One card per stock per day per level |

## Connection and account states

| ID | Mode | Scenario | Expect |
|---|---|---|---|
| C1 | F | Gateway not running | Phone login card "Waiting for the IBKR gateway…"; glasses say start it; recovers by itself |
| C2 | F | Gateway up, not logged in | Phone login steps; glasses "Log in to IBKR"; recovers by itself after login |
| C3 | F | Logged out mid-session | Glasses "IBKR logged you out…"; back to home after login, no restart |
| C4 | F | Live (non-paper) account logged in | Refused with a clear reason on both screens; no demo fallback |
| C5 | F | Account with no positions and no cash | Home still makes sense; watch rows tradable once funded |
| C6 | F | Gateway slow / one refresh fails | Last good data stays; no error flash |
| C7 | R | Phone page connected card | Account id, "log in again" link works |

## Demo mode

| ID | Mode | Scenario | Expect |
|---|---|---|---|
| D1 | D | Each scenario: mixed, green, red, closed, empty | Labelled Demo everywhere; nothing claims Paper |
| D2 | D | Full trade, limit, stop, cancel, alert loop | Same as R, with demo order ids |
| D3 | D | Phone: "Connect IBKR (paper)" button | Goes to the IBKR login flow |
