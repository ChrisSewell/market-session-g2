import { defineConfig, type Plugin } from 'vite'
import { startLoginProxy } from './dev/login-proxy'

const GATEWAY = process.env.IBKR_GATEWAY_URL || 'https://localhost:5000'
/** Plain-HTTP IBKR login on this port (dev/login-proxy.ts): no cert warning, no "Dispatcher" download. */
const LOGIN_PORT = Number(process.env.IBKR_LOGIN_PORT || 5180)

// Vite re-runs this config on edits without restarting the process: keep one login server,
// closing the old one first so the new code (and port) takes over without a manual restart.
const g = globalThis as { __ibkrLogin?: import('node:http').Server }

function ibkrLogin(): Plugin {
  return {
    name: 'ibkr-login',
    configureServer(server) {
      const start = () => {
        const addr = server.httpServer?.address()
        const appPort = typeof addr === 'object' && addr ? addr.port : 5173
        const old = g.__ibkrLogin
        const go = () => (g.__ibkrLogin = startLoginProxy({ gateway: GATEWAY, port: LOGIN_PORT, appUrl: `http://{host}:${appPort}/?broker=ibkr` }))
        if (old) old.close(() => go()), old.closeAllConnections?.()
        else go()
      }
      if (server.httpServer?.listening) start()
      else server.httpServer?.once('listening', start)
    },
  }
}

/** Dev only: the app on the glasses posts trace lines here so they show up in the Vite log. */
function devLog(): Plugin {
  return {
    name: 'dev-log',
    configureServer(server) {
      server.middlewares.use('/__devlog', (req, res) => {
        let b = ''
        req.on('data', (c) => (b += c))
        req.on('end', () => {
          console.log(`[glasses] ${b.slice(0, 500)}`)
          res.statusCode = 204
          res.end()
        })
      })
    },
  }
}

export default defineConfig({
  // The phone opens the gateway's own login page on this computer's address at this port.
  define: { __IBKR_GATEWAY_PORT__: JSON.stringify(new URL(GATEWAY).port || '5000'), __IBKR_LOGIN_PORT__: JSON.stringify(String(LOGIN_PORT)) },
  plugins: [ibkrLogin(), devLog()],
  server: {
    host: true,
    port: 5173,
    // Prototype mode with IBKR: the phone loads the app from this dev server, which
    // forwards /ibkr-gw to the Client Portal Gateway on this computer. The gateway uses a
    // self-signed certificate (secure: false) and rejects browser Origin headers.
    proxy: {
      // Free public news feeds for "Why is it moving?" (no keys). Same-origin, so no CORS.
      '/news/yahoo': { target: 'https://feeds.finance.yahoo.com', changeOrigin: true, rewrite: (p) => p.replace(/^\/news\/yahoo/, ''), configure: (px) => px.on('proxyReq', (r) => r.setHeader('user-agent', 'Mozilla/5.0 MarketSession')) },
      '/news/google': { target: 'https://news.google.com', changeOrigin: true, rewrite: (p) => p.replace(/^\/news\/google/, '') },
      '/ibkr-gw': {
        target: GATEWAY,
        secure: false,
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/ibkr-gw/, ''),
        configure: (proxy) => {
          proxy.on('proxyReq', (req) => {
            req.removeHeader('origin')
            req.removeHeader('referer')
            req.setHeader('user-agent', 'MarketSession/0.3')
          })
          // Gateway not running: answer 502 so the app shows "start the gateway" and keeps retrying.
          proxy.on('error', (_err, _req, res) => {
            const r = res as import('node:http').ServerResponse
            if (!r.headersSent && typeof r.writeHead === 'function') r.writeHead(502, { 'content-type': 'application/json' })
            r.end?.(JSON.stringify({ error: 'gateway unreachable' }))
          })
        },
      },
    },
  },
  build: { target: 'esnext' },
})
