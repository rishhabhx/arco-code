/**
 * what the relay does with each connection, the same on Bun (bun.ts) and on Cloudflare (worker.ts): which side it
 * is from its path, and what its opening, messages and closing do to its room.
 */
import { CLOSE, PING, PONG, RELAY_VERSION, type RelaySocket, type Room } from "./room.ts"

export type Side =
  | { kind: "host"; nonce: string; registered: boolean }
  | { kind: "device"; stream: string | null }
  | { kind: "stream"; stream: string; joined: boolean }

/** a room's name: the thumbprint of its host's key (RFC 7638, base64url SHA-256). */
export const ROOM = /^[A-Za-z0-9_-]{43}$/

/**
 * who this relay is. web: it serves arco's web app too, so a pairing link can open on it. accounts: people can sign
 * in on it (src/accounts), the ways in signIn ("github", "passkey").
 */
export const health = (web = false, accounts = false, signIn: string[] = []) => ({
  app: "arco-relay",
  version: RELAY_VERSION,
  web,
  accounts,
  signIn: accounts ? signIn : [],
})

/** the side a request's path asks to be, and the room it's for; null when it isn't one. */
export function sideOf(url: URL): { room: string; side: Side } | null {
  const room = url.searchParams.get("room") ?? ""
  if (!ROOM.test(room)) return null
  if (url.pathname === "/host") return { room, side: { kind: "host", nonce: nonce(), registered: false } }
  if (url.pathname === "/connect") return { room, side: { kind: "device", stream: null } }
  if (url.pathname === "/stream")
    return { room, side: { kind: "stream", stream: url.searchParams.get("stream") ?? "", joined: false } }
  return null
}

const nonce = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))))

export function opened(room: Room, side: Side, socket: RelaySocket) {
  if (side.kind === "host") socket.send(JSON.stringify({ t: "challenge", nonce: side.nonce, v: RELAY_VERSION }))
  else if (side.kind === "device") side.stream = room.openStream(socket)
  else if (room.joinStream(side.stream, socket)) side.joined = true
  else socket.close(CLOSE.refused, "no such stream")
}

export async function received(room: Room, side: Side, socket: RelaySocket, data: string | Uint8Array) {
  if (side.kind === "device") {
    if (side.stream) room.fromDevice(side.stream, data)
    return
  }
  if (side.kind === "stream") {
    if (side.joined) room.fromHost(side.stream, data)
    return
  }
  // a host's control connection says who it is, then "ping" (to keep it open through whatever is between) and its
  // answers to devices asking to join it.
  if (data === PING) return socket.send(PONG)
  if (typeof data !== "string") return
  let m: any = null
  try {
    m = JSON.parse(data)
  } catch {}
  if (side.registered) {
    if (m?.t === "join-answer") room.answerJoin(socket, m)
    return
  }
  if (m?.t === "register" && (await room.register(socket, side.nonce, m))) side.registered = true
  else socket.close(CLOSE.refused, "that isn't this room's host key")
}

export function closed(room: Room, side: Side, socket: RelaySocket, code: number, reason: string) {
  if (side.kind === "host") return room.controlClosed(socket)
  // only a socket that is a stream's side ends it: one refused (a second join) leaves it be. the other side hears
  // why, when it was arco's own reason (a refused device, a handshake gone wrong).
  const stream = side.kind === "device" ? side.stream : side.joined ? side.stream : null
  if (!stream) return
  if (code >= 4000 && code < 5000) room.end(stream, code, reason)
  else room.end(stream)
}
