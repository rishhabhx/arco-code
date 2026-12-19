/**
 * the relay on Bun: rooms in memory, one process. for tests, and for anyone running their own relay
 * (`bun services/relay/src/bun.ts --port 8787 [--web apps/web/dist/arco-web]`); arco's hosted relay runs the same rooms on Cloudflare (worker.ts).
 * the paths are relay-wire.ts's (in core); what each connection does is endpoint.ts's.
 */
import { Database } from "bun:sqlite"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import type { Server } from "bun"
import { accountsRoute } from "./accounts/http.ts"
import { consume, type LimitRule, type LimitWindow, prune } from "./accounts/limits.ts"
import { migrate } from "./accounts/migrate.ts"
import { type AccountsConfig, type Auth, makeAuth, PLAN_HOSTS } from "./accounts/options.ts"
import { makePusher, pushFromEnv } from "./accounts/pushers.ts"
import { closed, health, opened, received, type Side, sideOf } from "./endpoint.ts"
import { type JoinRequest, LIMITS, Room } from "./room.ts"
import { webAppResponse } from "@arco/core/remote/webapp"

type Data = { room: string; side: Side }

/** accounts on a Bun relay: kept in an SQLite file (or in memory), the rest as on Cloudflare. */
export interface BunAccounts extends Partial<AccountsConfig> {
  /** the database file; ":memory:" (the default) keeps nothing. */
  db?: string
  /** behind a proxy: the header it puts the client's address in. otherwise the address is the connection's. */
  ipHeader?: string
}

/** the client's address, as this relay saw it: whatever a client sends under this name is replaced. */
const CLIENT_IP = "x-arco-client-ip"

export function startRelay(
  opts: { port?: number; hostname?: string; web?: string | null; accounts?: BunAccounts | null } = {},
) {
  const rooms = new Map<string, Room>()
  const roomOf = (name: string) => {
    let r = rooms.get(name)
    if (!r) rooms.set(name, (r = new Room(name)))
    return r
  }
  // a room with no host and no streams is forgotten.
  const tidy = (name: string) => {
    const r = rooms.get(name)
    if (r && !r.online && r.streamCount === 0) rooms.delete(name)
  }

  let auth: Auth | null = null
  const windows = new Map<string, LimitWindow>()
  const accountsCtx = {
    online: async (room: string) => rooms.get(room)?.online ?? false,
    join: async (room: string, req: JoinRequest) => rooms.get(room)?.requestJoin(req) ?? { error: "offline" as const },
    joinStatus: async (room: string, id: string, userId: string) => rooms.get(room)?.joinStatus(id, userId) ?? null,
    address: (req: Request) => req.headers.get(CLIENT_IP) ?? "",
    limit: async (key: string, rule: LimitRule) => {
      prune(windows, 3600)
      return consume(windows, key, rule)
    },
    planHosts: opts.accounts?.planHosts === undefined ? PLAN_HOSTS : opts.accounts.planHosts,
    push: makePusher(opts.accounts?.push),
  }
  const server: Server<Data> = Bun.serve<Data>({
    port: opts.port ?? 8787,
    hostname: opts.hostname ?? "127.0.0.1",
    async fetch(req, srv) {
      const url = new URL(req.url)
      if (url.pathname === "/health")
        return Response.json(
          health(Boolean(opts.web), Boolean(auth), [...(opts.accounts?.github ? ["github"] : []), "passkey"]),
        )
      if (url.pathname.startsWith("/api/")) {
        if (!auth) return Response.json({ error: "no_accounts" }, { status: 404 })
        const r = new Request(req)
        const via = opts.accounts?.ipHeader
        r.headers.set(CLIENT_IP, (via ? req.headers.get(via) : srv.requestIP(req)?.address) ?? "")
        return (await accountsRoute(r, auth, accountsCtx)) ?? notFound()
      }
      const data = sideOf(url)
      if (!data) {
        // the web app, when this relay serves it: a phone opens a pairing link here.
        const page = opts.web && req.method === "GET" ? webAppResponse(url.pathname, opts.web) : null
        return page ?? notFound()
      }
      return srv.upgrade(req, { data }) ? undefined : new Response("a WebSocket is expected here\n", { status: 426 })
    },
    websocket: {
      maxPayloadLength: LIMITS.message,
      open(ws) {
        opened(roomOf(ws.data.room), ws.data.side, ws)
        tidy(ws.data.room)
      },
      async message(ws, msg) {
        await received(roomOf(ws.data.room), ws.data.side, ws, typeof msg === "string" ? msg : new Uint8Array(msg))
      },
      close(ws, code, reason) {
        const r = rooms.get(ws.data.room)
        if (!r) return
        closed(r, ws.data.side, ws, code, reason)
        tidy(ws.data.room)
      },
    },
  })
  const url = `http://${server.hostname}:${server.port}`
  let db: Database | null = null
  if (opts.accounts) {
    const a = opts.accounts
    db = new Database(a.db ?? ":memory:")
    migrate(db)
    auth = makeAuth(db, {
      ...a,
      baseURL: a.baseURL ?? url,
      secret: a.secret ?? process.env.BETTER_AUTH_SECRET ?? secretFor(a.db),
      ipHeaders: [CLIENT_IP],
    })
  }
  return {
    url,
    rooms,
    auth,
    stop: () => {
      server.stop(true)
      db?.close()
    },
  }
}

const notFound = () => new Response("not found\n", { status: 404 })

/** a relay that wasn't given a secret makes one, kept beside its database so sign-ins outlive a restart. */
function secretFor(db: string | undefined): string {
  const fresh = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url")
  if (!db || db === ":memory:") return fresh()
  const file = `${db}.secret`
  if (existsSync(file)) return readFileSync(file, "utf8").trim()
  const s = fresh()
  writeFileSync(file, s, { mode: 0o600 })
  return s
}

if (import.meta.main) {
  const arg = (name: string) => {
    const at = process.argv.indexOf(name)
    return at > 0 ? process.argv[at + 1] : undefined
  }
  // --web <dir>: the web app's build (apps/web/dist/arco-web, after bun run build:web) is served here too.
  const web = arg("--web")
  // --accounts <file>: people can sign in, their accounts kept in that SQLite file. --public-url: the address people
  // reach this relay at, when it isn't the one it listens on. --ip-header: behind a proxy, the header with the
  // client's address (for sign-in's rate limits). GitHub sign-in needs GITHUB_CLIENT_ID and _SECRET.
  const db = arg("--accounts")
  const github =
    process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET
      ? { clientId: process.env.GITHUB_CLIENT_ID, clientSecret: process.env.GITHUB_CLIENT_SECRET }
      : null
  // notices to phones need the app's publisher's credentials: APNS_TEAM_ID, APNS_KEY_ID, APNS_KEY (the .p8's text)
  // and APNS_TOPIC (the app's bundle id) for iPhones; FCM_SERVICE_ACCOUNT (the service account's JSON) for Android.
  const push = pushFromEnv(process.env)
  const r = startRelay({
    port: arg("--port") ? Number(arg("--port")) : undefined,
    hostname: process.env.HOST,
    web,
    // a relay of your own caps no one's hosts.
    accounts: db
      ? { db, github, baseURL: arg("--public-url"), ipHeader: arg("--ip-header"), planHosts: null, push }
      : null,
  })
  console.log(`arco relay on ${r.url}`)
}
