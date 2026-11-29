# Market Session (G2)

Your stock portfolio on Even Realities G2 glasses during market hours: day P&L, positions,
top mover, "why is it moving?", alerts, and paper trades (market, limit, stop, by list or by
voice) behind a guarded confirm card.
Built for the Heads Up hackathon, **Track 03: Exchanges & Stocks (Interactive Brokers)**.

**Demo video (2:45):** [docs/market-session-demo.mp4](docs/market-session-demo.mp4)

![Market Session on G2: portfolio, positions, stock detail, actions, size, price, confirm card, filled](docs/screenshots/gallery.png)

*Simulator captures of the real firmware rendering, demo portfolio. Top to bottom: portfolio, positions,
stock detail, actions, size, price, the confirm card, filled.*

**Two modes:**
- **Demo (default, no setup):** sample portfolio and a paper ledger (`?demo=mixed|green|red|closed|empty`).
  Limit and stop orders rest and fill as prices move. This is what an installed build shows
  out of the box, so anyone can try every screen without an account.
- **IBKR paper (`?broker=ibkr`):** your own Interactive Brokers paper account through IBKR's
  Client Portal Gateway running on your computer. Real positions, P&L, quotes, IBKR's order
  preview and warnings, and real paper orders. Tested end to end on a real IBKR paper account,
  including live market hours (fills, resting limits, stops, alerts, refresh, the close).

## Try it

**Simulator, no account, no keys (about 2 minutes):**

```
git clone <this repo> && cd market-session-g2
npm install
npm run dev          # serves the app on http://localhost:5173
npm run simulate     # in a second terminal: opens the Even Hub simulator on it
```

It opens on a sample portfolio (a green day) with a paper ledger, so every screen works,
orders included. In the simulator, swipe up/down moves, a click acts and a double click goes
back. Other sample days: add `?demo=red`, `mixed`, `closed` or `empty` to the URL
(`node node_modules/@evenrealities/evenhub-simulator/bin/index.js "http://localhost:5173/?demo=red"`).

- **On glasses, no account:** `npm run dev` and `npm run qr`, then scan the code in the Even app
  (prototype mode), or run `npm run pack` and install the `market-session.ehpk` it builds.
- **With your IBKR paper account:** see [IBKR paper account](#ibkr-paper-account-client-portal-gateway).

## Screens (House design language)

| Screen | Press | Swipe | Double press |
|---|---|---|---|
| Portfolio (day P&L banner, net liq / unrealized / cash, account sparkline) | positions | — | exit |
| Positions (5 rows: symbol · day % · day $) | open stock | move cursor (pages) | back |
| Stock detail (price, today, shares, value, gain, intraday sparkline) | actions | prev/next stock | back |
| Actions (native list: why / Sell… / Buy… / Protect with a stop… or Orders · n open… / Alert me at a price… / Say an order…) | choose | move | back |
| Size menu (Sell: 25% / 50% / 75% / All / Custom; Buy: +10% / +25% / +50% / Custom) | choose | move | back |
| At what price? (at market / limit 1% or 3% better, day order) | choose | move | back to size |
| Protect with a stop (5% below / 10% below / at your cost; good till cancelled; sized to shares not already in orders) | choose | move | back |
| Open orders (each working limit/stop; press one, then "Yes, cancel") | choose | move | back |
| Alert me at a price (rises/falls 3% or 5%; existing alerts removable) | choose | move | back |
| Alert card (your price alert, a holding moving 3%/5% today, a limit/stop that filled; only while you're just looking, gone after 20 s) | open stock | — | dismiss |
| Custom amount: digit picker, one outlined digit at a time (wraps within shares held / max buy) | next digit, then review | digit +1 / −1 | previous digit |
| Say an order (“sell 72”, “buy 10”, “sell half”) | — | — | cancel |
| Why is it moving? | back | — | back |
| Confirm order | place (after 1.2 s) | — | cancel |

Phone page: **Trade an exact amount** (position, side, shares) opens the same confirm card on the glasses.

## IBKR paper account (Client Portal Gateway)

IBKR has no OAuth for individual accounts, so the app talks to IBKR's own Client Portal
Gateway, a small Java program you run and log in to on your computer. Paper accounts only
(ids starting `DU`); a live login is refused.

1. Install Java, download the Client Portal Gateway from IBKR, unzip, and run
   `bin/run.sh root/conf.yaml` (Windows: `bin\run.bat root\conf.yaml`).
2. Open https://localhost:5000 (the gateway's own login page; continue past the certificate
   warning) and log in once with your **paper** username. When the login works, IBKR's page saves
   a small "Client login succeeds" file and stays on the form: you're in, don't log in again.
   On macOS, AirPlay Receiver already holds port 5000: set `listenPort: 5001` in
   `root/conf.yaml` and start the dev server with `IBKR_GATEWAY_URL=https://localhost:5001`. To
   log in from a phone on your home network, add your LAN range (e.g. `"10.*"`) under
   `ips: allow` in the same file; the phone page's "Open IBKR login" button opens the gateway's
   page on your computer's address.
3. `npm run dev`, then `npm run qr` and scan the code in the Even app (prototype mode).
   Open the phone page's "Connect IBKR (paper)", or add `?broker=ibkr` to the URL.

The dev server proxies `/ibkr-gw` to `https://localhost:5000` (`IBKR_GATEWAY_URL` overrides),
accepting the gateway's self-signed certificate and stripping the browser `Origin` header the
gateway rejects. `src/ibkr.ts` is the broker: auth status, account guard, positions, P&L,
quotes (the first snapshot only subscribes, so it retries), 5-minute bars, whatif preview,
orders with IBKR's own warning prompts shown as a second confirm card (never auto-answered),
working orders and cancel. It tickles the session every minute. IBKR asks you to log in again
about once a week.

Without an IBKR account: `npx tsx dev/fake-gateway.mts` (flags `--logged-out`, `--live-account`)
then `IBKR_GATEWAY_URL=http://127.0.0.1:5001 npx vite` and open the app with `?broker=ibkr`. Orders over 50 shares get a warning
prompt; `curl -X POST 'http://127.0.0.1:5001/dev/price?conid=4815747&last=124'` moves a price
(and fills resting orders) to test alerts.

Tested on a real IBKR paper account, logging in on the gateway's own page: market, limit and
stop orders, fills, alerts, refresh and the market close (Nov 27), plus spoken orders ("buy one")
read on the glasses into the order flow (Nov 29). Once you're logged in, the glasses switch to your portfolio by themselves.

Also included: a plain-HTTP login helper (`dev/login-proxy.ts`, port 5180, `?login=helper`) that
skips the certificate warning and the downloaded file. It only works on http://localhost: on a
phone's plain-HTTP LAN address the browser hides the Web Crypto API that IBKR's login script
needs, so IBKR hands the form back. The phone page therefore links the gateway's own HTTPS page.

In progress: a relay so an installed (non-prototype) build can reach the gateway through the
shared backend (`?gw=relay`). Today the IBKR path runs in prototype mode.

## Voice orders and "Why is it moving?"

- **Say an order** ("sell 72", "buy 10", "sell half"): speech-to-text runs through the shared
  backend (`src/foundation/`, a Cloudflare Worker). The spoken order is parsed on the device and
  always lands on the same confirm card; voice never places an order by itself. Hidden when no
  backend URL is configured (`VITE_FOUNDATION_URL`).
- **Why is it moving?**: real headlines for that stock from free public news feeds (Yahoo Finance
  and Google News RSS, no keys), filtered to the symbol, plus an optional one-line AI summary.
- Funding: AI and voice use the user's own key (guided key page with free-tier providers), or the
  backend's capped $0 free tier, and otherwise fall back to headlines only. No user ever runs on
  the developer's paid API keys.

## Other brokers (not part of this submission)

`src/broker.ts` is pluggable, so screens never change per broker. Also in the code but not the
plan for this track: Alpaca paper with the user's own free keys (`?broker=alpaca`, backend module
in `worker/ibkr.ts`) and Coinbase public prices with a practice ledger (`?broker=coinbase`).

## Why glasses

Checking a portfolio means unlocking a phone, opening a broker app and digging through tabs,
usually at a moment you shouldn't (a meeting, the dinner table, a walk). On G2 it is one glance:
the day's P&L, what's moving and why, and an alert card only when something crosses a level you
care about. Acting stays deliberate: every order goes through a broker preview and a confirm card
that ignores early presses and cancels itself.

## Business model

Free: demo mode, your own IBKR paper account, headlines for "why is it moving", price, move
and fill alerts while the app is open, and voice/AI on the user's own free-tier key.
Paid (planned subscription): hosted AI summaries and voice with no key to set up, background
alerts pushed through the shared backend while the glasses are idle, the hosted gateway relay
(no prototype mode), more brokers, and live trading once a broker offers OAuth for individuals.
The backend runs on Cloudflare's free plan, so free users cost close to nothing, and no user
ever runs on the developer's paid API keys.

## Trade safety

- Paper accounts only (live is hard-disabled in `src/safety.ts`).
- Pre-checks: whole shares, no selling more than held (or than the shares not already in open
  sell orders), no buy beyond cash, per-order value cap ($25k default), stops must sit below the price.
- Broker preview first; the confirm card shows side, qty, est. price/value/commission and what you'll hold.
- Presses in the first 1.2 s after the card appears are ignored; the card auto-cancels after 15 s,
  and leaving the screen (lock, menu) cancels it.
- A preview token places at most one order (no double fills on repeated presses).

## Dev

```
npm install
npm run dev                         # vite on :5173
npx tsx scripts/glyphs.mts          # every non-ASCII glyph exists in the firmware font
npx tsx scripts/check.mts           # amount parser, presets, digit picker, order checks, IBKR order parsing, alerts
scripts/simamount.sh /tmp/shots     # size menu, digit picker and voice walk-through
scripts/simflow.sh /tmp/shots       # headless simulator walk-through with screenshots
scripts/simorders.sh /tmp/shots     # limit/stop/cancel against dev/fake-gateway.mts (vite with IBKR_GATEWAY_URL)
scripts/simalerts.sh /tmp/shots     # price, move and fill alerts against the fake gateway
npm run build && npx evenhub pack app.json dist -o market-session.ehpk
```

Headless simulator in a Linux container needs `apt-get install libwebkit2gtk-4.1-0` and `xvfb-run`.

## Prior code disclosure

`src/g2/` (palette, serial, draw, paginate, geometry) and the container/paint pipeline in
`src/glasses/containers.ts` are adapted from the author's earlier G2 projects (g2-design-principles,
g2-pawguard), written before Nov 23 2026, as are the `innerWidth`/`pxTruncate` helpers in
`src/glasses/geometry.ts` (from g2-pawguard). `src/foundation/` is the project's shared foundation client (vendored). Everything else was written during the hackathon.
