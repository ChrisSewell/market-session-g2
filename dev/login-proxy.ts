// IBKR login without the jank (prototype mode).
//
// The Client Portal Gateway's own login page lives on https://<mac>:5001 with a self-signed
// certificate, and a successful login ends on /sso/Dispatcher, which answers a bare
// "Client login succeeds" that iOS Safari downloads as a file while the tab still shows the
// login form. This plain-HTTP reverse proxy (started by the Vite dev server) serves the same
// login on http://<mac>:<port>: no certificate warning, and the Dispatcher step is replaced
// by a real page that says you're logged in and sends you back to Market Session.
//
// It forwards everything else unchanged, rewriting only what a browser needs to stay on
// this origin: Location redirects, Set-Cookie (no Secure/Domain on plain HTTP), and the
// Origin/Referer the gateway checks.

import http from 'node:http'
import https from 'node:https'

export interface LoginProxyOptions {
  /** The gateway, e.g. https://localhost:5001 */
  gateway: string
  /** Port to serve the login on. */
  port: number
  /** Where "Back to Market Session" goes; `{host}` becomes the host the phone used. */
  appUrl: string
}

const DONE_PAGE = (app: string) => `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Logged in to IBKR</title>
<style>
  body { margin: 0; font: 17px/1.45 -apple-system, system-ui, sans-serif; background: #1d1d1d; color: #e5e5e5; display: grid; place-items: center; min-height: 100vh; }
  main { max-width: 420px; padding: 24px; }
  h1 { font-size: 24px; margin: 0 0 8px; color: #f5e663; }
  a { display: inline-block; margin-top: 16px; padding: 12px 18px; border-radius: 10px; background: #e5e5e5; color: #111; font-weight: 600; text-decoration: none; }
  p.fine { color: #9a9a9a; font-size: 14px; }
</style></head><body><main>
<h1>✓ You're logged in to IBKR</h1>
<p>Market Session picks it up by itself. Your glasses switch to your portfolio within a few seconds.</p>
<a href="${app}">Back to Market Session</a>
<p class="fine">You can close this tab.</p>
<script>setTimeout(function () { location.href = ${JSON.stringify(app)} }, 2500)</script>
</main></body></html>`

export function startLoginProxy(opts: LoginProxyOptions): http.Server {
  const gw = new URL(opts.gateway)
  const client = gw.protocol === 'https:' ? https : http
  const server = http.createServer((req, res) => {
    const host = (req.headers.host ?? '').split(':')[0] || 'localhost'
    const app = opts.appUrl.replace('{host}', host)
    const path = req.url ?? '/'

    // The end of a successful login: show a page instead of the bare text Safari downloads.
    if (/^\/sso\/Dispatcher/i.test(path) && !req.headers['x-ms-checked']) {
      // Already logged in? Then this is a second tap on Log in (IBKR's page gives no sign that
      // the first one worked). Forwarding it makes IBKR answer with the login form again and
      // can replace the good session, so show the logged-in page instead.
      authenticated(gw, client).then((yes) => {
        if (yes) {
          req.resume()
          sendDone(res, app)
          return
        }
        req.headers['x-ms-checked'] = '1'
        server.emit('request', req, res)
      })
      return
    }
    if (/^\/sso\/Dispatcher/i.test(path)) {
      delete req.headers['x-ms-checked']
      // The login form POSTs its credentials here. Forward it exactly as sent (method AND body):
      // turning it into a body-less GET while keeping the POST's content-length leaves the
      // gateway waiting for a body that never comes, and the phone sits on the login form.
      // The gateway answers a successful login with a redirect (or the bare "Client login
      // succeeds" text); a 200 page is the form again (wrong password, second factor), which
      // passes through untouched.
      const fwd = client.request({ hostname: gw.hostname, port: gw.port, path, method: req.method, headers: forwardHeaders(req, gw), rejectUnauthorized: false }, (r) => {
        const chunks: Buffer[] = []
        r.on('data', (c: Buffer) => chunks.push(c))
        r.on('error', () => res.destroy())
        r.on('end', () => {
          const body = Buffer.concat(chunks)
          const status = r.statusCode ?? 502
          if (process.env.IBKR_LOGIN_DEBUG) {
            // Names only, never values: no credentials in the log.
            const text = body.toString('utf8')
            const hints = [...text.matchAll(/[^<>"']{0,60}(error|invalid|incorrect|fail|locked|denied|expired|paper|two.factor|2fa|challenge)[^<>"']{0,80}/gi)].slice(0, 12).map((m) => m[0].trim())
            console.log(`[ibkr-login] Dispatcher ${req.method} req ct=${req.headers['content-type']} fields=${reqFields.join(',')} cookies=${(req.headers.cookie ?? '').split(';').map((c) => c.split('=')[0].trim()).join(',')} -> ${status} loc=${r.headers.location ?? ''} len=${body.length} setcookie=${(r.headers['set-cookie'] ?? []).map((c) => c.split('=')[0]).join(',')}`)
            for (const h of hints) console.log(`[ibkr-login]   hint: ${h}`)
            const dump = process.env.IBKR_LOGIN_DEBUG_DIR
            if (dump) void import('node:fs').then((fs) => fs.writeFileSync(`${dump}/dispatcher-${Date.now()}.html`, body, { mode: 0o600 }))
          }
          if ((status >= 300 && status < 400) || /login succeeds/i.test(body.toString('utf8'))) {
            sendDone(res, app, r.headers['set-cookie'])
            return
          }
          const headers = { ...r.headers }
          if (headers.location) headers.location = rewriteLocation(String(headers.location), gw, host, opts.port)
          if (headers['set-cookie']) headers['set-cookie'] = headers['set-cookie'].map(plainCookie)
          delete headers['strict-transport-security']
          delete headers['transfer-encoding']
          headers['content-length'] = String(body.length)
          res.writeHead(status, headers)
          res.end(body)
        })
      })
      fwd.setTimeout(30_000, () => fwd.destroy(new Error('gateway timeout')))
      fwd.on('error', () => {
        if (res.headersSent) return void res.destroy()
        res.writeHead(502, { 'content-type': 'text/html; charset=utf-8' })
        res.end('<p style="font:17px system-ui;padding:24px">The IBKR gateway didn’t answer the login. Go back and try again.</p>')
      })
      const reqFields: string[] = []
      if (process.env.IBKR_LOGIN_DEBUG) {
        let raw = ''
        req.on('data', (c: Buffer) => { raw += c.toString('utf8') })
        req.on('end', () => { for (const kv of raw.split('&')) reqFields.push(decodeURIComponent(kv.split('=')[0] ?? '')) })
      }
      req.on('error', () => fwd.destroy())
      req.pipe(fwd)
      return
    }
    // A bare visit goes straight to the login form IBKR's mobile page hides behind a button.
    // Redirect (not an internal rewrite) so the page's relative scripts resolve under /sso/.
    if (path === '/') {
      res.writeHead(302, { location: '/sso/Login?forwardTo=22&RL=1&ip2loc=on' })
      res.end()
      return
    }
    const target = path

    const fwd = client.request(
      { hostname: gw.hostname, port: gw.port, path: target, method: req.method, headers: forwardHeaders(req, gw), rejectUnauthorized: false },
      (r) => {
        const headers = { ...r.headers }
        if (headers.location) headers.location = rewriteLocation(String(headers.location), gw, host, opts.port)
        if (headers['set-cookie']) headers['set-cookie'] = headers['set-cookie'].map(plainCookie)
        delete headers['strict-transport-security']
        res.writeHead(r.statusCode ?? 502, headers)
        r.on('error', () => res.destroy())
        if (process.env.IBKR_LOGIN_DEBUG && /^\/sso\/Authenticator/i.test(path)) traceAuthenticator(req, r)
        r.pipe(res)
      },
    )
    // Never throw out of here: this runs inside the Vite dev server, and an uncaught error
    // takes the app down with it.
    fwd.on('error', () => {
      if (res.headersSent) return void res.destroy()
      res.writeHead(502, { 'content-type': 'text/html; charset=utf-8' })
      res.end('<p style="font:17px system-ui;padding:24px">The IBKR gateway on this computer isn’t running. Start it, then reload this page.</p>')
    })
    req.on('error', () => fwd.destroy())
    res.on('error', () => fwd.destroy())
    req.pipe(fwd)
  })
  server.on('clientError', (_e, socket) => socket.destroy())
  server.on('error', (e) => console.warn(`[ibkr-login] ${(e as Error).message}`))
  server.listen(opts.port, '0.0.0.0')
  return server
}

function sendDone(res: http.ServerResponse, app: string, cookies?: string[]): void {
  const headers: http.OutgoingHttpHeaders = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }
  if (cookies) headers['set-cookie'] = cookies.map(plainCookie)
  res.writeHead(200, headers)
  res.end(DONE_PAGE(app))
}

function forwardHeaders(req: http.IncomingMessage, gw: URL): http.OutgoingHttpHeaders {
  const h: http.OutgoingHttpHeaders = { ...req.headers, host: gw.host }
  // The gateway compares these with its own address.
  if (h.origin) h.origin = gw.origin
  if (h.referer) h.referer = String(h.referer).replace(/^https?:\/\/[^/]+/, gw.origin)
  // The gateway answers a revalidation (If-None-Match / If-Modified-Since) by dropping the
  // connection, so a reload of the login page lost xyz.bundle.min.js (the login script) and
  // the Log in button did nothing. Always ask for the full file.
  delete h['if-none-match']
  delete h['if-modified-since']
  return h
}

/** Keep redirects on this proxy: the gateway's own address (any host form) becomes ours. */
export function rewriteLocation(loc: string, gw: URL, host: string, port: number): string {
  try {
    const u = new URL(loc, gw.origin)
    if (u.port === gw.port || u.host === gw.host || u.hostname === 'localhost' || u.hostname === host) return `http://${host}:${port}${u.pathname}${u.search}${u.hash}`
  } catch {
    /* not a URL: leave it */
  }
  return loc
}

/** A cookie the gateway set for HTTPS, made to stick on this plain-HTTP origin. */
export function plainCookie(c: string): string {
  return c
    .split(';')
    .map((p) => p.trim())
    .filter((p) => !/^secure$/i.test(p) && !/^domain=/i.test(p) && !/^samesite=none$/i.test(p))
    .join('; ')
}

/** Is the gateway already logged in? Any doubt (error, timeout, odd answer) counts as no. */
function authenticated(gw: URL, client: typeof http | typeof https): Promise<boolean> {
  return new Promise((resolve) => {
    const r = client.request(
      { hostname: gw.hostname, port: gw.port, path: '/v1/api/iserver/auth/status', method: 'GET', headers: { 'user-agent': 'MarketSession/0.3', accept: 'application/json' }, rejectUnauthorized: false },
      (res) => {
        let b = ''
        res.on('data', (c) => (b += c))
        res.on('end', () => {
          try {
            resolve(res.statusCode === 200 && JSON.parse(b)?.authenticated === true)
          } catch {
            resolve(false)
          }
        })
        res.on('error', () => resolve(false))
      },
    )
    r.setTimeout(3000, () => r.destroy())
    r.on('error', () => resolve(false))
    r.end()
  })
}

/** Debug only: what each Authenticator step asked and answered, as keys and short flags, never secrets. */
function traceAuthenticator(req: http.IncomingMessage, r: http.IncomingMessage): void {
  let b = ''
  r.on('data', (c: Buffer) => { if (b.length < 20000) b += c.toString('utf8') })
  r.on('end', () => {
    let summary = `len=${b.length}`
    try {
      const j = JSON.parse(b)
      const flags = Object.entries(j).filter(([k, v]) => !/user|name|acc|id|mail|phone/i.test(k) && (typeof v === 'boolean' || typeof v === 'number' || (typeof v === 'string' && v.length <= 24 && !/^[0-9a-f]{16,}$/i.test(v))))
      summary = `keys=${Object.keys(j).join(',')} flags=${JSON.stringify(Object.fromEntries(flags))}`
    } catch { summary += ' (not JSON)' }
    console.log(`[ibkr-login] Authenticator ${req.method} ${req.url?.split('?')[0]} -> ${r.statusCode} ${summary}`)
  })
}
