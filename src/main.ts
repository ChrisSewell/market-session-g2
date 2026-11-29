// Entry: wait for the Even bridge, pick a broker, start the glasses controller, and
// render the phone companion page.
//
// Broker choice (see below): Coinbase live prices + practice portfolio by default.
// Brokers are pluggable (src/broker.ts), so screens never change per broker.

import { waitForEvenAppBridge } from '@evenrealities/even_hub_sdk'
import { DemoBroker, type Broker } from './broker'
import { AlpacaBroker, accountHandlers } from './alpaca'
import { CoinbaseBroker } from './coinbase'
import { IbkrBroker, GatewayError, sameOrigin, relay } from './ibkr'
import { GlassesController } from './glasses/controller'
import { paint } from './glasses/containers'
import { messageScreen } from './glasses/screens'
import type { DemoScenario } from './fixtures'
import { renderPhone, attachController, attachAccount } from './phone'
import { createFoundation } from './foundation/index'
import { ibkrLoginUrl } from './ibkr-login-url'

const params = new URLSearchParams(location.search)
const SCENARIOS: DemoScenario[] = ['mixed', 'green', 'red', 'closed', 'empty']
const demoParam = (SCENARIOS as string[]).includes(params.get('demo') ?? '') ? (params.get('demo') as DemoScenario) : null
const demo = demoParam ?? 'green' // the screenshots and video use the green day; judges should open on the same
const forceDemo = !!demoParam || params.get('live') === '0'
const root = document.getElementById('app')!

renderPhone(root, { scenario: demo, source: params.get('broker') === 'coinbase' ? 'coinbase' : 'demo' })

const bridge = await waitForEvenAppBridge()
// Voice ordering needs real speech-to-text from the shared backend. Without its URL the
// voice row is hidden, because the mock client ignores what you say and replays canned
// transcripts (it once answered "buy 10" with "sell 72", then "add milk and eggs").
// ?voicedemo turns the mock back on, clearly labelled, for simulator demos.
const FOUNDATION_URL = (import.meta.env.VITE_FOUNDATION_URL as string | undefined) || ''
const voiceDemo = !FOUNDATION_URL && params.has('voicedemo')
const foundation = FOUNDATION_URL
  ? createFoundation({ app: 'ibkr', bridge, url: FOUNDATION_URL })
  : voiceDemo
    ? createFoundation({ app: 'ibkr', bridge, mock: { transcripts: Array(100).fill('sell 72 shares') } })
    : undefined

// Default: stocks on sample data (no setup). ?broker=ibkr uses the user's IBKR paper
// account through their Client Portal Gateway: via the dev server's /ibkr-gw proxy in
// prototype mode, or via the shared backend's relay (?gw=relay) for installed builds.
// ?broker=coinbase (crypto practice) and ?broker=alpaca are kept but not the plan.
const want = demoParam ? 'stocks' : (params.get('broker') ?? 'stocks')
let broker: Broker = new DemoBroker(demo)
let alpaca: AlpacaBroker | null = null
let coinbase: CoinbaseBroker | null = null
let ibkr: IbkrBroker | null = null
let ibkrError = ''
if (want === 'ibkr') {
  const gw = params.get('gw') === 'relay' && foundation?.mode === 'live' ? relay(foundation) : sameOrigin()
  const candidate = new IbkrBroker(gw)
  // Not logged in (or the gateway not up yet): walk the user through IBKR's own login on
  // the phone page, tell the glasses what's happening, and carry on by itself once it works.
  const loginUrl = ibkrLoginUrl()
  const glassesSay = (t: string) => paint(bridge, messageScreen(t).payload).catch(() => undefined)
  for (let shown = ''; ; await new Promise((r) => setTimeout(r, 3000))) {
    try {
      await candidate.connect()
      ibkr = candidate
      broker = ibkr
      break
    } catch (e) {
      const code = e instanceof GatewayError ? e.code : 'http'
      if (code !== 'not_logged_in' && code !== 'not_running' && code !== 'not_paper') {
        // Any other failure (an IBKR error): say so on both screens and stop.
        // Never swap in sample data quietly; the phone page offers it as a choice.
        candidate.stop()
        ibkrError = (e as Error).message
        renderPhone(root, { scenario: demo, source: 'demo', ibkrError })
        attachAccount({ ...accountHandlers(foundation, null) })
        await glassesSay(`IBKR not connected\n\n${ibkrError}\n\nThe phone page has the details.`)
        await new Promise(() => undefined) // stay here until the user picks something on the phone
      }
      const status = code === 'not_running' ? 'Waiting for the IBKR gateway on your computer to start…' : code === 'not_paper' ? 'Waiting for your paper login…' : 'Waiting for you to log in…'
      if (shown !== code) {
        shown = code
        renderPhone(root, { scenario: demo, source: 'ibkr', ibkrLogin: { url: loginUrl, status, state: code as 'not_running' | 'not_logged_in' | 'not_paper' } })
        attachAccount({ ...accountHandlers(foundation, null) })
        await glassesSay(code === 'not_running'
          ? 'IBKR gateway not reachable\n\nStart it on your computer.\nThis screen updates by itself.'
          : code === 'not_paper'
            ? 'That’s a live IBKR account\n\nMarket Session trades paper only.\nLog in with your paper username\nfrom the phone page.'
            : 'Log in to IBKR\n\nOpen the phone page and tap\n“Open IBKR login”.\nThis screen updates by itself.')
      }
    }
  }
} else if (want === 'coinbase') {
  const fetchImpl = import.meta.env.DEV && params.has('cbfake') ? (await import('../dev/fake-coinbase')).fakeCoinbaseFetch() : undefined
  coinbase = new CoinbaseBroker(foundation, fetchImpl)
  broker = coinbase
} else if (want === 'alpaca' && foundation && foundation.mode === 'live' && !forceDemo && (await AlpacaBroker.linked(foundation))) {
  alpaca = new AlpacaBroker(foundation)
  broker = alpaca
}
// Live data: poll gently. Coinbase public data allows ~10 req/s per IP and each refresh is
// 8 stats calls; Alpaca allows 200 req/min per key and each refresh is ~5 calls.
const refreshMs = Number(params.get('refresh')) || (coinbase || alpaca || ibkr ? 10_000 : 5000)
renderPhone(root, { scenario: demo, source: ibkr ? 'ibkr' : coinbase ? 'coinbase' : alpaca ? 'alpaca' : 'demo', canConnect: want === 'alpaca' && !!foundation && foundation.mode === 'live', ibkrError, ibkrAccount: ibkr ? (await ibkr.connect().catch(() => '')) : '' })
attachAccount({ ...accountHandlers(foundation, alpaca), reset: coinbase ? () => coinbase!.reset() : undefined })

const controller = new GlassesController(bridge, broker, { refreshMs, foundation, voiceDemo })
;(window as unknown as { g2: GlassesController }).g2 = controller
await controller.start()
attachController(controller)
