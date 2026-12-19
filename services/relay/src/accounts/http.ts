/**
 * the account's paths, the same on both relays: Better Auth's under /api/auth, and arco's own under /api:
 *
 *   GET    /api/account             who is signed in, their plan, and how many hosts it links
 *   GET    /api/hosts               the hosts linked to the account, and whether each is connected here
 *   POST   /api/hosts               link a host: it signs linkText with its identity key
 *   DELETE /api/hosts/:hostId       the account lets a host go
 *   POST   /api/hosts/unlink        a host leaves its account, signing unlinkText (no sign-in needed)
 *
 * a path that isn't one of these is left to the relay (null).
 */
import { isPublicJwk, type PublicJwk, thumbprint, verify } from "@arco/core/remote/keys"
import { LINK_PROOF_MS, linkText, unlinkText } from "@arco/core/remote/relay-wire"
import type { Auth } from "./options.ts"

/** what the account paths need from the relay they run on. */
export interface AccountsContext {
  /** whether the host whose key names this room is connected to it now. */
  online(room: string): Promise<boolean>
  /** hosts per plan; null: no cap. */
  planHosts: Record<string, number> | null
}

interface HostRow {
  id: string
  userId: string
  hostId: string
  hostKey: string
  room: string
  label: string
  createdAt: Date
  updatedAt: Date
}

interface AccountUser {
  id: string
  name: string
  email: string
  image?: string | null
  plan?: string | null
  hostLimit?: number | null
}

const HOST_ID = /^h_[A-Za-z0-9_-]{4,64}$/
const LABEL_MAX = 64

export async function accountsRoute(req: Request, auth: Auth, ctx: AccountsContext): Promise<Response | null> {
  const url = new URL(req.url)
  if (url.pathname.startsWith("/api/auth/")) return auth.handler(req)
  if (!url.pathname.startsWith("/api/")) return null
  const path = url.pathname
  // a host leaving needs no account: its signature is the proof.
  if (path === "/api/hosts/unlink" && req.method === "POST") return unlink(req, auth)

  const s = await auth.api.getSession({ headers: req.headers })
  if (!s) return fail(401, "signed_out", "Sign in first.")
  if (req.method !== "GET" && !(await fromTrusted(req, auth)))
    return fail(403, "bad_origin", "This request didn't come from a page that can use this account.")
  const user = s.user as AccountUser
  const db = (await auth.$context).adapter
  const hosts = () => db.findMany<HostRow>({ model: "host", where: [{ field: "userId", value: user.id }] })
  const limit = limitOf(user, ctx)

  if (path === "/api/account" && req.method === "GET") {
    const used = (await hosts()).length
    return Response.json({
      user: { id: user.id, name: user.name, email: user.email, image: user.image ?? null, plan: user.plan ?? "free" },
      hosts: { used, limit },
    })
  }

  if (path === "/api/hosts" && req.method === "GET") {
    const rows = await hosts()
    const list = await Promise.all(
      rows.map(async (h) => ({
        hostId: h.hostId,
        label: h.label,
        room: h.room,
        linkedAt: new Date(h.createdAt).toISOString(),
        online: await ctx.online(h.room).catch(() => false),
      })),
    )
    list.sort((a, b) => a.linkedAt.localeCompare(b.linkedAt))
    return Response.json({ hosts: list, used: list.length, limit })
  }

  if (path === "/api/hosts" && req.method === "POST") {
    const body = (await req.json().catch(() => null)) as {
      hostId?: unknown
      hostKey?: unknown
      label?: unknown
      at?: unknown
      sig?: unknown
    } | null
    const hostId = typeof body?.hostId === "string" ? body.hostId : ""
    const at = typeof body?.at === "string" ? body.at : ""
    if (!HOST_ID.test(hostId) || !isPublicJwk(body?.hostKey) || typeof body?.sig !== "string")
      return fail(400, "invalid_arguments", "A link names the host, its key and its signature.")
    const key = body.hostKey as PublicJwk
    if (!fresh(at)) return fail(400, "stale_proof", "The host's signature is too old (or its clock is off).")
    const relay = (await auth.$context).baseURL
    if (!(await verify(key, linkText(relay, user.id, hostId, at), body.sig).catch(() => false)))
      return fail(403, "bad_proof", "The signature isn't the host's.")
    const room = await thumbprint(key)
    const mine = await hosts()
    const existing = mine.find((h) => h.hostId === hostId)
    if (!existing && limit !== null && mine.length >= limit)
      return fail(403, "host_limit", `This account links up to ${limit} hosts. Remove one first.`, {
        used: mine.length,
        limit,
      })
    const label = cleanLabel(body.label)
    // a host is linked to one account at a time: the one it last asked for.
    await db.deleteMany({
      model: "host",
      where: [
        { field: "room", value: room },
        { field: "userId", value: user.id, operator: "ne" },
      ],
    })
    const now = new Date()
    if (existing)
      await db.update({
        model: "host",
        where: [{ field: "id", value: existing.id }],
        update: { hostKey: JSON.stringify(key), room, label, updatedAt: now },
      })
    else
      await db.create({
        model: "host",
        data: { userId: user.id, hostId, hostKey: JSON.stringify(key), room, label, createdAt: now, updatedAt: now },
      })
    return Response.json({ hostId, label, room, used: existing ? mine.length : mine.length + 1, limit })
  }

  const one = path.match(/^\/api\/hosts\/([^/]+)$/)
  if (one && req.method === "DELETE") {
    const hostId = decodeURIComponent(one[1]!)
    const gone = await db.deleteMany({
      model: "host",
      where: [
        { field: "userId", value: user.id },
        { field: "hostId", value: hostId },
      ],
    })
    if (!gone) return fail(404, "not_found", `No host ${hostId} on this account.`)
    return Response.json({ hostId, removed: true })
  }

  return fail(404, "not_found", "No such path.")
}

async function unlink(req: Request, auth: Auth): Promise<Response> {
  const body = (await req.json().catch(() => null)) as {
    hostId?: unknown
    hostKey?: unknown
    at?: unknown
    sig?: unknown
  } | null
  const hostId = typeof body?.hostId === "string" ? body.hostId : ""
  const at = typeof body?.at === "string" ? body.at : ""
  if (!HOST_ID.test(hostId) || !isPublicJwk(body?.hostKey) || typeof body?.sig !== "string")
    return fail(400, "invalid_arguments", "Leaving names the host, its key and its signature.")
  if (!fresh(at)) return fail(400, "stale_proof", "The host's signature is too old (or its clock is off).")
  const key = body.hostKey as PublicJwk
  const ctx = await auth.$context
  if (!(await verify(key, unlinkText(ctx.baseURL, hostId, at), body.sig).catch(() => false)))
    return fail(403, "bad_proof", "The signature isn't the host's.")
  const room = await thumbprint(key)
  const gone = await ctx.adapter.deleteMany({
    model: "host",
    where: [
      { field: "room", value: room },
      { field: "hostId", value: hostId },
    ],
  })
  return Response.json({ hostId, unlinked: gone > 0 })
}

/** a host's own cap, its plan's, or none. */
function limitOf(user: AccountUser, ctx: AccountsContext): number | null {
  if (typeof user.hostLimit === "number") return user.hostLimit
  if (!ctx.planHosts) return null
  return ctx.planHosts[user.plan ?? "free"] ?? null
}

/** a change signed in by cookie must come from a page that may use the account; one by token (the CLI) needn't. */
async function fromTrusted(req: Request, auth: Auth): Promise<boolean> {
  if (req.headers.get("authorization")?.startsWith("Bearer ")) return true
  const origin = req.headers.get("origin")
  if (!origin) return false
  const ctx = await auth.$context
  return origin === new URL(ctx.baseURL).origin || ctx.isTrustedOrigin(origin)
}

function fresh(at: string): boolean {
  const t = Date.parse(at)
  return Number.isFinite(t) && Math.abs(Date.now() - t) <= LINK_PROOF_MS
}

function cleanLabel(v: unknown): string {
  const s = typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, "").trim() : ""
  return s.slice(0, LABEL_MAX) || "host"
}

const fail = (status: number, error: string, message: string, extra?: Record<string, unknown>) =>
  Response.json({ error, message, ...extra }, { status })
