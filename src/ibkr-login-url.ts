/**
 * Where the phone logs in to IBKR.
 *
 * Default: the gateway's own HTTPS login page on this computer. It works: the page needs a
 * secure context, and on plain http://<lan-ip> browsers hide crypto.subtle, so IBKR's login
 * script fails quietly and the form comes straight back (seen on hardware 2026-11-29). The
 * catch: a certificate warning to accept once, and a successful login ends on a bare
 * "Client login succeeds" that the browser may save as a file. That file means it worked.
 *
 * ?login=helper uses the dev server's plain-HTTP login helper on port __IBKR_LOGIN_PORT__
 * instead (fine on http://localhost, not on a LAN address).
 */
export function ibkrLoginUrl(): string {
  if (new URLSearchParams(location.search).get('login') === 'helper') return `http://${location.hostname}:${__IBKR_LOGIN_PORT__}/`
  return `https://${location.hostname}:${__IBKR_GATEWAY_PORT__}/sso/Login?forwardTo=22&RL=1&ip2loc=on`
}
