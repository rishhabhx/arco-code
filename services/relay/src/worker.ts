/**
 * the relay on Cloudflare: a Worker in front, a Durable Object per room (one per host, named by its key's
 * thumbprint), so a host and the devices that come for it always meet in the same place. each object runs the
 * same room and endpoint code as the Bun relay; a room stores nothing, and one that empties is let go. with a D1
 * database (DB) and a secret, people can sign in too (src/accounts).
 *
 * deploy (on your own Cloudflare account): `bun run deploy:relay` at the root. local: `bun run --cwd services/relay dev`.
 */
import { type AccountsContext, accountsRoute } from "./accounts/http.ts"
import { consume, type LimitRule, type LimitWindow, prune } from "./accounts/limits.ts"
import { type Auth, makeAuth, PLAN_HOSTS } from "./accounts/options.ts"
import { makePusher, type Pusher, pushFromEnv } from "./accounts/pushers.ts"
import { closed, health, opened, ROOM, received, type Side, sideOf } from "./endpoint.ts"
import { CLOSE, type JoinRequest, type JoinStatus, PING, PONG, type RelaySocket, Room } from "./room.ts"
import { WEB_HEADERS } from "@arco/core/remote/web-headers"

// the few Workers types this needs, so the workspace doesn't carry Cloudflare's.
interface CfSocket {
  send(data: string | ArrayBuffer): void
  close(code?: number, reason?: string): void
  serializeAttachment(v: unknown): void
  deserializeAttachment(): unknown
}
declare const WebSocketPair: { new (): { 0: CfSocket; 1: CfSocket } }
declare const WebSocketRequestResponsePair: { new (request: string, response: string): unknown }
interface DurableObjectState {
  acceptWebSocket(ws: CfSocket, tags?: string[]): void
  getWebSockets(tag?: string): CfSocket[]
  setWebSocketAutoResponse(pair: unknown): void
}
type DurableObjectId = object
interface DurableObjectNamespace {
  idFromName(name: string): DurableObjectId
  get(id: DurableObjectId): { fetch(req: Request): Promise<Response> }
}
interface Env {
  ROOMS: DurableObjectNamespace
  /** sign-in's rate limits, one object per key (LimitsObject). */
  LIMITS?: DurableObjectNamespace
  /** the web app's build (wrangler.toml [assets]), when this relay serves it. */
  ASSETS?: { fetch(req: Request): Promise<Response> }
  /** the accounts' database (D1). with BETTER_AUTH_SECRET set too, people can sign in. */
  DB?: unknown
  BETTER_AUTH_SECRET?: string
  /** where people reach the relay; by default the address a request came to. */
  BETTER_AUTH_URL?: string
  GITHUB_CLIENT_ID?: string
  GITHUB_CLIENT_SECRET?: string
  /** notices to iPhones: the app publisher's APNs key (.p8 text), its id, the team's, and the app's bundle id. */
  APNS_TEAM_ID?: string
  APNS_KEY_ID?: string
  APNS_KEY?: string
  APNS_TOPIC?: string
  /** notices to Android phones: the Firebase service account's JSON. */
  FCM_SERVICE_ACCOUNT?: string
}

// the push services' tokens are kept for the isolate's life.
let pusher: Pusher | undefined
const pusherOf = (env: Env) =>
  (pusher ??= makePusher(pushFromEnv(env as unknown as Record<string, string | undefined>)))

// accounts, made once per isolate: on the first request, which says where the relay is reached.
let auth: Auth | null | undefined
function accounts(env: Env, req: Request): Auth | null {
  if (auth !== undefined) return auth
  if (!env.DB || !env.BETTER_AUTH_SECRET) return (auth = null)
  try {
    auth = makeAuth(env.DB as never, {
      baseURL: env.BETTER_AUTH_URL || new URL(req.url).origin,
      secret: env.BETTER_AUTH_SECRET,
      github:
        env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET
          ? { clientId: env.GITHUB_CLIENT_ID, clientSecret: env.GITHUB_CLIENT_SECRET }
          : null,
      ipHeaders: ["cf-connecting-ip"],
      limits: env.LIMITS ? limitsIn(env.LIMITS) : undefined,
    })
  } catch (e) {
    console.error("accounts are off:", e)
    auth = null
  }
  return auth
}

/** rate limits counted in a Durable Object per key; if one can't be reached, the request isn't held up for it. */
function limitsIn(ns: DurableObjectNamespace) {
  return {
    async consume(key: string, rule: LimitRule) {
      try {
        const r = await ns
          .get(ns.idFromName(key))
          .fetch(new Request("https://limits/consume", { method: "POST", body: JSON.stringify({ key, rule }) }))
        return (await r.json()) as { allowed: boolean; retryAfter: number | null }
      } catch (e) {
        console.error("rate limit store unreachable:", e)
        return { allowed: true, retryAfter: null }
      }
    },
  }
}

/**
 * what the account paths ask of a room, answered by the room's object (they hold its host's connection): whether
 * the host is there, and the join requests it's handed. these paths are the Worker's own: nothing from outside
 * reaches them.
 */
async function askRoom<T>(env: Env, room: string, path: string, body?: unknown): Promise<T> {
  const r = await env.ROOMS.get(env.ROOMS.idFromName(room)).fetch(
    new Request(`https://room${path}${path.includes("?") ? "&" : "?"}room=${encodeURIComponent(room)}`, {
      method: body === undefined ? "GET" : "POST",
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  )
  return (await r.json()) as T
}

const roomsOf = (env: Env): Pick<AccountsContext, "online" | "join" | "joinStatus"> => ({
  online: async (room) => (await askRoom<{ online?: boolean }>(env, room, "/status")).online === true,
  join: (room, req) => askRoom(env, room, "/join", req),
  joinStatus: async (room, id, userId) =>
    (
      await askRoom<{ status: JoinStatus | null }>(
        env,
        room,
        `/join-status?id=${encodeURIComponent(id)}&user=${encodeURIComponent(userId)}`,
      )
    ).status,
})

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url)
    if (url.pathname === "/health") {
      const github = Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET)
      return Response.json(
        health(Boolean(env.ASSETS), Boolean(accounts(env, req)), [...(github ? ["github"] : []), "passkey"]),
      )
    }
    if (url.pathname.startsWith("/api/")) {
      const a = accounts(env, req)
      if (!a) return Response.json({ error: "no_accounts" }, { status: 404 })
      const limits = env.LIMITS ? limitsIn(env.LIMITS) : null
      const ctx: AccountsContext = {
        ...roomsOf(env),
        address: (r) => r.headers.get("cf-connecting-ip") ?? "",
        limit: async (key, rule) => (limits ? limits.consume(key, rule) : { allowed: true, retryAfter: null }),
        planHosts: PLAN_HOSTS,
        push: pusherOf(env),
      }
      return (await accountsRoute(req, a, ctx)) ?? new Response("not found\n", { status: 404 })
    }
    const at = sideOf(url)
    if (!at) {
      if (!env.ASSETS || req.method !== "GET") return new Response("not found\n", { status: 404 })
      // the web app, with the headers it's always served with.
      const page = await env.ASSETS.fetch(req)
      const res = new Response(page.body, page)
      for (const [k, v] of Object.entries(WEB_HEADERS)) res.headers.set(k, v)
      return res
    }
    if (req.headers.get("upgrade")?.toLowerCase() !== "websocket")
      return new Response("a WebSocket is expected here\n", { status: 426 })
    return env.ROOMS.get(env.ROOMS.idFromName(at.room)).fetch(req)
  },
}

/** what each socket of a room carries through the room's sleep: which room, and which side it is. */
interface Attachment {
  room: string
  side: Side
}

/**
 * one host's room. its sockets are accepted through the hibernation API: a room with only its host connected, and
 * nothing said, sleeps and costs nothing, its sockets kept open. the host's ping is answered without waking it. woken,
 * the room is put back together from what each socket carries.
 */
export class RoomObject {
  private room: Room | null = null
  private socks = new WeakMap<CfSocket, RelaySocket>()

  constructor(private state: DurableObjectState) {
    state.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG))
  }

  /** what the room sends goes as an ArrayBuffer of exactly its bytes: workerd sends a view's buffer, not the view. */
  private sock(ws: CfSocket): RelaySocket {
    let s = this.socks.get(ws)
    if (!s) {
      s = {
        send: (d) =>
          ws.send(
            typeof d === "string" ? d : (d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) as ArrayBuffer),
          ),
        close: (code, reason) => ws.close(code, reason),
      }
      this.socks.set(ws, s)
    }
    return s
  }

  private roomFor(name: string): Room {
    if (this.room) return this.room
    const room = new Room(name)
    this.room = room
    // woken from sleep: the host's connection and the streams as they were.
    const sides = this.state.getWebSockets().map((ws) => ({ ws, a: ws.deserializeAttachment() as Attachment | null }))
    for (const { ws, a } of sides) if (a?.side.kind === "host" && a.side.registered) room.adoptControl(this.sock(ws))
    for (const { ws, a } of sides) {
      if (a?.side.kind !== "device" || !a.side.stream) continue
      const id = a.side.stream
      const host = sides.find((x) => x.a?.side.kind === "stream" && x.a.side.joined && x.a.side.stream === id)
      if (host) room.adoptStream(id, this.sock(ws), this.sock(host.ws))
      else ws.close(CLOSE.peerGone, "the stream was lost")
    }
    return room
  }

  private attachment(ws: CfSocket): Attachment | null {
    return ws.deserializeAttachment() as Attachment | null
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url)
    // the Worker asking for the account paths (askRoom): whether the host is here, and join requests.
    if (url.pathname === "/status" || url.pathname === "/join" || url.pathname === "/join-status") {
      const name = url.searchParams.get("room") ?? ""
      if (!ROOM.test(name)) return new Response("not a room\n", { status: 400 })
      const room = this.roomFor(name)
      if (url.pathname === "/status") return Response.json({ online: room.online })
      if (url.pathname === "/join") return Response.json(room.requestJoin((await req.json()) as JoinRequest))
      const { searchParams: q } = url
      return Response.json({ status: room.joinStatus(q.get("id") ?? "", q.get("user") ?? "") })
    }
    const at = sideOf(url)
    if (!at) return new Response("not found\n", { status: 404 })
    const room = this.roomFor(at.room)
    const pair = new WebSocketPair()
    const ws = pair[1]
    this.state.acceptWebSocket(ws)
    opened(room, at.side, this.sock(ws))
    ws.serializeAttachment({ room: at.room, side: at.side } satisfies Attachment)
    return new Response(null, { status: 101, webSocket: pair[0] } as ResponseInit)
  }

  async webSocketMessage(ws: CfSocket, msg: string | ArrayBuffer) {
    const a = this.attachment(ws)
    if (!a) return ws.close(1011, "relay error")
    const room = this.roomFor(a.room)
    const data = typeof msg === "string" ? msg : new Uint8Array(msg)
    const before = JSON.stringify(a.side)
    await received(room, a.side, this.sock(ws), data)
    // a host that signed in is kept as signed in, for when the room wakes.
    if (JSON.stringify(a.side) !== before) ws.serializeAttachment(a)
  }

  async webSocketClose(ws: CfSocket, code: number, reason: string) {
    const a = this.attachment(ws)
    if (a) closed(this.roomFor(a.room), a.side, this.sock(ws), code, reason)
  }

  async webSocketError(ws: CfSocket) {
    await this.webSocketClose(ws, 1006, "")
  }
}

/** one rate-limit key's count (accounts/limits.ts): a single object sees every request for it, in order. */
export class LimitsObject {
  private windows = new Map<string, LimitWindow>()

  async fetch(req: Request): Promise<Response> {
    const { key, rule } = (await req.json()) as { key: string; rule: LimitRule }
    prune(this.windows, rule.window)
    return Response.json(consume(this.windows, key, rule))
  }
}
