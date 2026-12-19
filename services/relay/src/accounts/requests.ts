/**
 * a host asking an account it isn't signed in to to take it (arco connect --for <email>), for a machine with no
 * browser at hand. the host signs the request with its identity key; the account's owner, signed in, sees it with a
 * code the host shows too, and approves or rejects it; the host asks until it's answered.
 *
 *   POST   /api/host-requests                 a host asks (no sign-in): its id, key and label, the email, signed
 *   GET    /api/host-requests/:id             the host asks where it stands (the id is known only to it and the owner)
 *   DELETE /api/host-requests/:id             the host stops asking
 *   GET    /api/host-requests                 the owner: hosts asking for their (verified) email
 *   POST   /api/host-requests/:id/approve     the owner takes the host: it's linked as if it had signed in
 *   POST   /api/host-requests/:id/reject      the owner turns it away
 *
 * a request says nothing about whether the email has an account here. it lasts REQUEST_MS; asking again from the
 * same host replaces it. requests are counted by address and by email, so no one floods an owner with them.
 */
import { isPublicJwk, type PublicJwk, thumbprint, verify } from "@arco/core/remote/keys"
import { requestText } from "@arco/core/remote/relay-wire"
import type { Auth } from "./options.ts"
import {
  type AccountsContext,
  type AccountUser,
  cleanLabel,
  fail,
  fresh,
  fromTrusted,
  HOST_ID,
  limitOf,
  putHost,
} from "./shared.ts"

export interface HostRequestRow {
  id: string
  email: string
  hostId: string
  hostKey: string
  room: string
  label: string
  code: string
  status: "pending" | "approved" | "rejected"
  userId: string | null
  address: string | null
  createdAt: Date
  expiresAt: Date
  decidedAt: Date | null
}

/** how long a request waits for its owner, and then how long its answer waits for the host. */
export const REQUEST_MS = 15 * 60_000
/** requests one address, or one email, gets in an hour. */
export const REQUEST_RULE = { window: 3600, max: 10 }
/** seconds between a host's asks while it waits. */
export const REQUEST_POLL_SECONDS = 3
const EMAIL = /^[^\s@]+@[^\s@]+$/

const dbOf = async (auth: Auth) => (await auth.$context).adapter

async function prune(auth: Auth) {
  const db = await dbOf(auth)
  await db.deleteMany({ model: "hostRequest", where: [{ field: "expiresAt", value: new Date(), operator: "lt" }] })
  return db
}

/** six digits, read out as two threes: what the owner checks against the host's screen. */
function newCode(): string {
  const n = crypto.getRandomValues(new Uint32Array(1))[0]! % 1_000_000
  const s = String(n).padStart(6, "0")
  return `${s.slice(0, 3)}-${s.slice(3)}`
}

/** the host's side: asking, asking where it stands, and giving up. null for any other path. */
export async function hostRequestsRoute(
  req: Request,
  path: string,
  auth: Auth,
  ctx: AccountsContext,
): Promise<Response | null> {
  if (path === "/api/host-requests" && req.method === "POST") return create(req, auth, ctx)
  const one = path.match(/^\/api\/host-requests\/([^/]+)$/)
  if (!one || (req.method !== "GET" && req.method !== "DELETE")) return null
  const id = decodeURIComponent(one[1]!)
  const db = await prune(auth)
  const row = await db.findOne<HostRequestRow>({ model: "hostRequest", where: [{ field: "id", value: id }] })
  if (!row) return fail(404, "not_found", "No such request: it ran out, or was never made. Ask again.")
  if (req.method === "DELETE") {
    if (row.status === "pending") await db.deleteMany({ model: "hostRequest", where: [{ field: "id", value: id }] })
    return Response.json({ id, cancelled: row.status === "pending" })
  }
  if (row.status !== "approved") return Response.json({ status: row.status, expiresAt: iso(row.expiresAt) })
  const owner = row.userId
    ? await db.findOne<AccountUser>({ model: "user", where: [{ field: "id", value: row.userId }] })
    : null
  if (!owner) return fail(404, "not_found", "The account that took this host is gone.")
  return Response.json({
    status: "approved",
    hostId: row.hostId,
    label: row.label,
    account: { userId: owner.id, email: owner.email, name: owner.name },
  })
}

async function create(req: Request, auth: Auth, ctx: AccountsContext): Promise<Response> {
  const body = (await req.json().catch(() => null)) as {
    email?: unknown
    hostId?: unknown
    hostKey?: unknown
    label?: unknown
    at?: unknown
    sig?: unknown
  } | null
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : ""
  const hostId = typeof body?.hostId === "string" ? body.hostId : ""
  const at = typeof body?.at === "string" ? body.at : ""
  if (!EMAIL.test(email) || email.length > 254) return fail(400, "invalid_arguments", "Name the account by its email.")
  if (!HOST_ID.test(hostId) || !isPublicJwk(body?.hostKey) || typeof body?.sig !== "string")
    return fail(400, "invalid_arguments", "A request names the host, its key and its signature.")
  if (!fresh(at)) return fail(400, "stale_proof", "The host's signature is too old (or its clock is off).")
  const key = body.hostKey as PublicJwk
  const relay = (await auth.$context).baseURL
  if (!(await verify(key, requestText(relay, email, hostId, at), body.sig).catch(() => false)))
    return fail(403, "bad_proof", "The signature isn't the host's.")
  const address = ctx.address(req)
  for (const k of [`host-request:address:${address}`, `host-request:email:${email}`]) {
    const r = await ctx.limit(k, REQUEST_RULE)
    if (!r.allowed)
      return Response.json(
        { error: "too_many_requests", message: "Too many requests: try again later." },
        { status: 429, headers: r.retryAfter ? { "retry-after": String(r.retryAfter) } : {} },
      )
  }
  const room = await thumbprint(key)
  const db = await prune(auth)
  // asking again replaces what the host asked before.
  await db.deleteMany({
    model: "hostRequest",
    where: [
      { field: "room", value: room },
      { field: "status", value: "pending" },
    ],
  })
  const now = Date.now()
  const row = await db.create<Omit<HostRequestRow, "id">, HostRequestRow>({
    model: "hostRequest",
    data: {
      email,
      hostId,
      hostKey: JSON.stringify(key),
      room,
      label: cleanLabel(body.label),
      code: newCode(),
      status: "pending",
      userId: null,
      address: address || null,
      createdAt: new Date(now),
      expiresAt: new Date(now + REQUEST_MS),
      decidedAt: null,
    },
  })
  return Response.json(
    {
      requestId: row.id,
      code: row.code,
      expiresAt: iso(row.expiresAt),
      interval: REQUEST_POLL_SECONDS,
      // where the owner approves it: the account's page on this relay.
      approveUrl: `${new URL(relay).origin}/account`,
    },
    { status: 202 },
  )
}

/** the owner's side: the hosts asking for their email, approving and rejecting. null for any other path. */
export async function ownerRequestsRoute(
  req: Request,
  path: string,
  auth: Auth,
  ctx: AccountsContext,
  user: AccountUser,
): Promise<Response | null> {
  if (path === "/api/host-requests" && req.method === "GET") {
    const rows = await mine(auth, user)
    return Response.json({
      requests: rows
        .filter((r) => r.status === "pending")
        .map((r) => ({
          id: r.id,
          hostId: r.hostId,
          label: r.label,
          code: r.code,
          address: r.address,
          createdAt: iso(r.createdAt),
          expiresAt: iso(r.expiresAt),
        })),
    })
  }
  const one = path.match(/^\/api\/host-requests\/([^/]+)\/(approve|reject)$/)
  if (!one || req.method !== "POST") return null
  if (!(await fromTrusted(req, auth)))
    return fail(403, "bad_origin", "This request didn't come from a page that can use this account.")
  const id = decodeURIComponent(one[1]!)
  const row = (await mine(auth, user)).find((r) => r.id === id && r.status === "pending")
  if (!row) return fail(404, "not_found", "No host is waiting for this account as that.")
  const db = await dbOf(auth)
  const decided = (status: "approved" | "rejected") =>
    db.update({
      model: "hostRequest",
      where: [{ field: "id", value: id }],
      update: { status, userId: user.id, decidedAt: new Date(), expiresAt: new Date(Date.now() + REQUEST_MS) },
    })
  if (one[2] === "reject") {
    await decided("rejected")
    return Response.json({ id, status: "rejected" })
  }
  const limit = limitOf(user, ctx)
  const key = JSON.parse(row.hostKey) as PublicJwk
  const put = await putHost(db, user.id, limit, { hostId: row.hostId, key, room: row.room, label: row.label })
  if ("error" in put)
    return fail(403, "host_limit", `This account links up to ${limit} hosts. Remove one first.`, {
      used: put.used,
      limit,
    })
  await decided("approved")
  return Response.json({ id, status: "approved", hostId: row.hostId, label: row.label, used: put.used, limit })
}

/** requests for this account's email; none until GitHub (or whoever) has said the email is theirs. */
async function mine(auth: Auth, user: AccountUser): Promise<HostRequestRow[]> {
  if (!user.emailVerified) return []
  const db = await prune(auth)
  return db.findMany<HostRequestRow>({
    model: "hostRequest",
    where: [{ field: "email", value: user.email.trim().toLowerCase() }],
  })
}

const iso = (d: Date | string) => new Date(d).toISOString()
