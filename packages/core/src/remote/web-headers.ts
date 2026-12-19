/** the headers the web app is served with, wherever it's served from (the host's listener, a relay). */

/**
 * what the app's pages may do: load only what arco serves (and the avatar of someone signed in with GitHub), talk
 * to any host (a device's hosts are on other addresses), never be framed. xterm sets inline styles.
 */
export const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https://avatars.githubusercontent.com",
  "font-src 'self' data:",
  "connect-src 'self' http: https: ws: wss:",
  "worker-src 'self'",
  "manifest-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ")

/** with every page and file of the app. */
export const WEB_HEADERS = {
  "content-security-policy": CSP,
  "x-content-type-options": "nosniff",
  // no address goes to other sites; the app's own requests still say where they're from (a relay's account checks
  // the origin of a change, and with no-referrer a browser sends none).
  "referrer-policy": "same-origin",
}
