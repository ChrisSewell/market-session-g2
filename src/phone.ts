// Phone companion page (Even app WebView). For the demo build it explains the app and
// lets you switch demo scenarios; account connection lands here later.

import type { DemoScenario } from './fixtures'
import type { GlassesController } from './glasses/controller'
import { ibkrLoginUrl } from './ibkr-login-url'

const SCENARIOS: { id: DemoScenario; label: string }[] = [
  { id: 'mixed', label: 'Mixed day' },
  { id: 'green', label: 'Green day' },
  { id: 'red', label: 'Red day' },
  { id: 'closed', label: 'Market closed' },
  { id: 'empty', label: 'No positions' },
]

export type DataSource = 'demo' | 'alpaca' | 'coinbase' | 'ibkr'

export function renderPhone(root: HTMLElement, opts: { scenario: DemoScenario; source?: DataSource; canConnect?: boolean; ibkrError?: string; ibkrAccount?: string; ibkrLogin?: { url: string; status: string; state?: 'not_running' | 'not_logged_in' | 'not_paper' } }): void {
  const source = opts.source ?? 'demo'
  const buttons = SCENARIOS.map(
    (s) =>
      `<button data-s="${s.id}" class="${s.id === opts.scenario ? 'on' : ''}">${s.label}</button>`,
  ).join('')
  root.innerHTML = `
    <main>
      <h1>Market Session</h1>
      <p class="lede">${source === 'coinbase' ? 'Your crypto portfolio, 24 h P&amp;L and movers on your G2, with practice trades behind a confirm card.' : 'Your portfolio, day P&amp;L and movers on your G2, with paper trades behind a confirm card.'}</p>
      ${source === 'ibkr' && opts.ibkrLogin?.state === 'not_running' ? `
      <section id="account">
        <h2>Start the IBKR gateway</h2>
        <p>Market Session talks to IBKR through IBKR’s Client Portal Gateway on your computer, and it isn’t answering yet. Start it (the README has the one command), and this page and your glasses carry on by themselves.</p>
        <p class="fine" id="ibkrStatus">${opts.ibkrLogin.status}</p>
        <div class="row"><button id="useDemo">Use sample data instead</button></div>
      </section>` : source === 'ibkr' && opts.ibkrLogin ? `
      <section id="account">
        <h2>${opts.ibkrLogin.state === 'not_paper' ? 'Switch to your paper account' : 'Log in to IBKR'}</h2>
        ${opts.ibkrLogin.state === 'not_paper' ? '<p>You’re logged in to a <b>live</b> IBKR account. Market Session only trades paper, so it won’t use this login. Log in again with your paper username:</p>' : ''}
        <ol>
          <li>Tap <b>Open IBKR login</b>. It’s IBKR’s own login page, served by the gateway on your computer. Accept the certificate warning once (the gateway uses its own certificate).</li>
          <li>Switch to <b>Paper</b>, log in with your paper username and tap Log in <b>once</b>. Approve the prompt in IBKR Mobile if it asks.</li>
          <li>When it works, the page may stay on the login form or save a small “Dispatcher” file. That means you’re in: come back here. Your glasses switch to your portfolio within a few seconds.</li>
        </ol>
        <p><a class="button primary" href="${opts.ibkrLogin.url}" target="_blank" rel="noopener">Open IBKR login</a></p>
        <p class="fine" id="ibkrStatus">${opts.ibkrLogin.status}</p>
        <div class="row"><button id="useDemo">Use sample data instead</button></div>
      </section>` : source === 'ibkr' ? `
      <section id="account">
        <h2>IBKR paper account</h2>
        <p>Connected to <b>${opts.ibkrAccount ?? ''}</b> through the IBKR gateway on your computer. Orders go to your paper account after you confirm them on the glasses.</p>
        <p class="fine">If IBKR logs you out (it does after a while idle), <a href="${ibkrLoginUrl()}" target="_blank" rel="noopener">log in again</a>. The glasses pick it up by themselves.</p>
        <div class="row"><button id="useDemo">Use sample data</button></div>
      </section>` : source === 'coinbase' ? `
      <section id="account">
        <h2>Coinbase practice portfolio</h2>
        <p>Live prices from Coinbase. Your practice portfolio started with $5,000 cash and a few coins, and every trade fills at the live price. No real money moves.</p>
        <div class="row"><button id="reset">Reset practice portfolio</button><button id="stocks">Try the stocks demo</button></div>
      </section>` : source === 'alpaca' ? `
      <section id="account">
        <h2>Your Alpaca paper account</h2>
        <p>Connected. Prices are live and trades are practice trades in your own free paper account.</p>
        <p class="starter" hidden>Your paper account has no stocks yet. <button id="starter">Add a starter portfolio</button></p>
        <div class="row"><button id="useDemo">Use sample data</button><button id="disconnect">Disconnect</button></div>
      </section>` : `
      <section id="account">
        <h2>Demo data</h2>
        <p>${opts.canConnect ? 'You’re looking at sample data. Pick a scenario, or connect your own free practice account for live prices.' : 'This build runs on sample data. Pick a scenario:'}</p>
        <div class="row">${buttons}</div>
        <p><button id="ibkr">Connect IBKR (paper)</button></p>
        ${opts.ibkrError ? `<p class="fine">IBKR: ${opts.ibkrError}</p>` : ''}
        <p class="fine">IBKR needs its Client Portal Gateway running and logged in (paper account) on your computer. See the README.</p>
        ${opts.canConnect ? `<p><button id="connect" class="primary">Connect a free Alpaca paper account</button></p>
        <p class="fine">Alpaca paper trading is free and needs only an email, with no money deposited. You’ll paste your paper keys once.</p>` : ''}
      </section>`}
      <section id="trade">
        <h2>Trade an exact amount</h2>
        <p>Type the number of shares here. The order still opens on your glasses for you to confirm.</p>
        <p class="wait">Waiting for your portfolio…</p>
      </section>
      <section>
        <h2>On the glasses</h2>
        <ul>
          <li><b>Press</b> opens positions, then a stock, then its actions.</li>
          <li><b>Swipe</b> moves between positions. In the amount picker, swipe up or down changes the outlined digit and press moves to the next one.</li>
          <li><b>Sell or Buy</b> offers 25% / 50% / 75% / All or a custom amount. <b>Say an order</b> (once voice is switched on) takes “sell 72”, “buy 10” or “sell half”.</li>
          <li><b>Double press</b> goes back, and exits from the portfolio screen.</li>
          <li>Trades are <b>paper only</b>. Each one shows a confirm card that ignores presses for the first second and cancels itself after 15 seconds.</li>
        </ul>
      </section>
      <p class="fine">Not investment advice. ${source === 'coinbase' ? 'Prices come from Coinbase’s public market data.' : source === 'alpaca' ? 'Quotes come from Alpaca’s free IEX feed.' : 'Prices in the demo are simulated.'}</p>
    </main>`
  root.querySelectorAll<HTMLButtonElement>('button[data-s]').forEach((b) =>
    b.addEventListener('click', () => {
      const u = new URL(location.href)
      u.searchParams.set('demo', b.dataset.s!)
      u.searchParams.delete('live')
      location.href = u.toString()
    }),
  )
}

/** Fill the trade form once the glasses controller has data. */
export function attachController(ctrl: GlassesController): void {
  const box = document.getElementById('trade')
  if (!box) return
  const render = () => {
    const ps = ctrl.positionsForPhone()
    if (!ps.length) {
      box.querySelector('.wait')!.textContent = 'No positions yet.'
      return
    }
    box.querySelector('.wait')?.remove()
    if (box.querySelector('form')) return
    const form = document.createElement('form')
    form.innerHTML = `
      <div class="row">
        <select name="conid">${ps.map((p) => `<option value="${p.conid}">${p.symbol} · ${ctrl.isCrypto() ? `$${Math.round(p.qty * p.last).toLocaleString('en-US')}` : p.qty} held${p.free < p.qty ? ` · ${Math.max(0, p.free)} free` : ''}</option>`).join('')}</select>
        <select name="side"><option value="SELL">Sell</option><option value="BUY">Buy</option></select>
        <input name="qty" type="number" inputmode="numeric" min="1" step="1" placeholder="${ctrl.isCrypto() ? 'Dollars' : 'Shares'}" required />
        <button type="submit">Send to glasses</button>
      </div>
      <p class="msg" aria-live="polite"></p>`
    box.appendChild(form)
    const msg = form.querySelector<HTMLParagraphElement>('.msg')!
    form.addEventListener('submit', async (e) => {
      e.preventDefault()
      const fd = new FormData(form)
      const qty = Number(fd.get('qty'))
      if (!Number.isInteger(qty) || qty < 1) {
        msg.textContent = ctrl.isCrypto() ? 'Enter a whole number of dollars.' : 'Enter a whole number of shares.'
        return
      }
      ;(document.activeElement as HTMLElement | null)?.blur()
      msg.textContent = await ctrl.requestOrder(Number(fd.get('conid')), fd.get('side') as 'BUY' | 'SELL', qty)
    })
    setupKeyboardInsets()
  }
  render()
  setTimeout(render, 1500)
}

// iOS WebView keyboard overlays the page without shrinking the viewport: reserve a
// screenful of scroll room while a field is focused and lift the field to the top.
function setupKeyboardInsets(): void {
  document.addEventListener('focusin', (e) => {
    const el = e.target as HTMLElement
    if (!el.matches('input, select, textarea')) return
    document.body.classList.add('kbd-open')
    setTimeout(() => window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - 16, behavior: 'smooth' }), 50)
  })
  document.addEventListener('focusout', () => {
    setTimeout(() => {
      if (!document.activeElement?.matches('input, select, textarea')) document.body.classList.remove('kbd-open')
    }, 100)
  })
}

/** Phone-side account actions: connect / disconnect Alpaca, starter portfolio. */
export function attachAccount(h: {
  connect?: () => Promise<boolean>
  disconnect?: () => Promise<void>
  starter?: () => Promise<string>
  isEmpty?: () => boolean
  reset?: () => Promise<void>
}): void {
  const reset = document.getElementById('reset') as HTMLButtonElement | null
  if (reset && h.reset) reset.addEventListener('click', async () => {
    reset.disabled = true
    await h.reset!().catch(() => undefined)
    reset.textContent = 'Reset. Check your glasses.'
  })
  document.getElementById('ibkr')?.addEventListener('click', () => {
    const u = new URL(location.href)
    u.searchParams.delete('demo')
    u.searchParams.set('broker', 'ibkr')
    location.href = u.toString()
  })
  document.getElementById('stocks')?.addEventListener('click', () => {
    const u = new URL(location.href)
    u.searchParams.set('broker', 'stocks')
    location.href = u.toString()
  })
  const reload = (live: boolean) => {
    const u = new URL(location.href)
    u.searchParams.delete('demo')
    if (live) {
      u.searchParams.delete('live')
      u.searchParams.set('broker', 'alpaca')
    } else {
      u.searchParams.set('live', '0')
      u.searchParams.delete('broker')
    }
    location.href = u.toString()
  }
  const connect = document.getElementById('connect') as HTMLButtonElement | null
  if (connect && h.connect) {
    connect.addEventListener('click', async () => {
      connect.disabled = true
      connect.textContent = 'Finish setup in the page that opened…'
      const ok = await h.connect!().catch(() => false)
      if (ok) reload(true)
      else {
        connect.disabled = false
        connect.textContent = 'Connect a free Alpaca paper account'
      }
    })
  }
  document.getElementById('useDemo')?.addEventListener('click', () => reload(false))
  const disc = document.getElementById('disconnect') as HTMLButtonElement | null
  if (disc && h.disconnect) disc.addEventListener('click', async () => {
    disc.disabled = true
    await h.disconnect!().catch(() => undefined)
    reload(false)
  })
  const starterRow = document.querySelector<HTMLElement>('.starter')
  const starter = document.getElementById('starter') as HTMLButtonElement | null
  if (starterRow && starter && h.starter && h.isEmpty) {
    const check = () => { starterRow.hidden = !h.isEmpty!() }
    check()
    setInterval(check, 3000)
    starter.addEventListener('click', async () => {
      starter.disabled = true
      starter.textContent = 'Buying…'
      starter.textContent = await h.starter!().catch((e: Error) => e.message)
    })
  }
}
