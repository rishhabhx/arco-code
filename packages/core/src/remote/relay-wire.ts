/**
 * what a host, a device and the relay agree on (services/relay is the relay, remote/relay.ts the host's side):
 *
 *   WS /host?room=<thumbprint>                     a host's control connection: {t:"challenge",nonce}, then the
 *                                                  host's {t:"register",hostKey,sig}; {t:"open",stream} per device
 *   WS /connect?room=<thumbprint>                  a device, for that host
 *   WS /stream?room=<thumbprint>&stream=<id>       the host joining a device's stream
 *
 * a room is named by the thumbprint of the host's identity key (RFC 7638). on a stream the device sends an
 * e2e.hello (text), the host an e2e.reply, the device an e2e.auth; then both send sealed frames (binary), e2e.ts.
 */
export const RELAY_VERSION = "arco-relay/1"

/** arco's own relay: where hosts are reached from anywhere, and accounts kept, unless another is named. */
export const HOSTED_RELAY = "https://arco-relay.arcocode-relay.workers.dev"

/** what a host sends on its control connection to keep it open, and the relay's answer. */
export const PING = "ping"
export const PONG = "pong"
/** how often a host pings; two unanswered and it connects again. */
export const PING_MS = 30_000

/** what a host signs to take its room: bound to this relay connection's nonce. */
export const registerText = (room: string, nonce: string) => `${RELAY_VERSION}\nhost\n${room}\n${nonce}`

/**
 * what a host signs to be linked to an account on a relay (POST /api/hosts), and to leave it (POST
 * /api/hosts/unlink): bound to the relay, the account and the time, so it can't be used for another of either, and
 * is accepted for LINK_PROOF_MS either side of it. replayed, it only does again what was done.
 */
export const linkText = (relay: string, userId: string, hostId: string, at: string) =>
  `${RELAY_VERSION}\nlink\n${new URL(relay).origin}\n${userId}\n${hostId}\n${at}`
export const unlinkText = (relay: string, hostId: string, at: string) =>
  `${RELAY_VERSION}\nunlink\n${new URL(relay).origin}\n${hostId}\n${at}`
/**
 * what a host signs to ask an account it isn't signed in to to take it (POST /api/host-requests, arco connect
 * --for <email>): the account's owner approves it, signed in on the relay.
 */
export const requestText = (relay: string, email: string, hostId: string, at: string) =>
  `${RELAY_VERSION}\nrequest\n${new URL(relay).origin}\n${email.trim().toLowerCase()}\n${hostId}\n${at}`
/**
 * what a host linked to an account signs to push to the account's phones: to learn which there are and their keys
 * (POST /api/push/targets), and to send each one a notice it encrypted for that phone alone (POST /api/push/send,
 * over the digest of exactly what it sends). the relay only forwards what it can't read.
 */
export const pushTargetsText = (relay: string, hostId: string, at: string) =>
  `${RELAY_VERSION}\npush-targets\n${new URL(relay).origin}\n${hostId}\n${at}`
export const pushSendText = (relay: string, hostId: string, at: string, digest: string) =>
  `${RELAY_VERSION}\npush-send\n${new URL(relay).origin}\n${hostId}\n${at}\n${digest}`
export const LINK_PROOF_MS = 5 * 60_000

/** close codes: why a relay connection ended, for the side that reads them. */
export const CLOSE = {
  hostOffline: 4404,
  replaced: 4409,
  refused: 4403,
  tooMany: 4429,
  timeout: 4408,
  tooBig: 4413,
  peerGone: 4410,
} as const

/** a relay's address as given (https://relay.example) to its WebSocket base (wss://relay.example). */
export function relayBase(url: string): string {
  const u = new URL(url)
  if (u.protocol === "https:") u.protocol = "wss:"
  else if (u.protocol === "http:") u.protocol = "ws:"
  else if (u.protocol !== "wss:" && u.protocol !== "ws:") throw new Error(`${url} isn't a relay address (https://…)`)
  return u.toString().replace(/\/+$/, "")
}
