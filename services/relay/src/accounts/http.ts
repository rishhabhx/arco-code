/**
 * the account's paths, the same on both relays: Better Auth's under /api/auth, and arco's own under /api:
 *
 *   GET    /api/account             who is signed in, their plan, and how many hosts it links
 *   GET    /api/hosts               the hosts linked to the account, and whether each is connected here
 *   POST   /api/hosts               link a host: it signs linkText with its identity key
 *   DELETE /api/hosts/:hostId       the account lets a host go
 *   POST   /api/hosts/unlink        a host leaves its account, signing unlinkText (no sign-in needed)
 *   POST   /api/hosts/:hostId/join  a device signed in to the account asks to join one of its hosts, with its key
 *   GET    /api/hosts/:hostId/join/:id   the host's answer: still waiting, approved (the device's id), or refused
 *   …      /api/host-requests…      a host asking an account it isn't signed in to to take it (requests.ts)
 *   …      /api/push…               the account's phones, and its hosts' notices to them (push.ts)
 *
 * a device that joins is paired with the host as if by a link: the host keeps the device's key, and the device
 * reaches it end to end through the relay. the relay says who asked; the host decides (by default, a person
 * approves each device on the host).
 * a path that isn't one of these is left to the relay (null).
 */
import { isPublicJwk, type PublicJwk, thumbprint, verify } from "@arco/core/remote/keys"
import { linkText, unlinkText } from "@arco/core/remote/relay-wire"
import type { Auth } from "./options.ts"
import { hostPushRoute, ownerPushRoute } from "./push.ts"
import { hostRequestsRoute, ownerRequestsRoute } from "./requests.ts"
import {
  type AccountsContext,
  type AccountUser,
  cleanLabel,
  fail,
  fresh,
  fromTrusted,
  HOST_ID,
  hostsOf,
  limitOf,
  putHost,
} from "./shared.ts"

export type { AccountsContext } from "./shared.ts"

export async function accountsRoute(req: Request, auth: Auth, ctx: AccountsContext): Promise<Response | null> {
  const url = new URL(req.url)
  if (url.pathname.startsWith("/api/auth/")) return auth.handler(req)
  if (!url.pathname.startsWith("/api/")) return null
  const path = url.pathname
  // a host leaving needs no account: its signature is the proof. nor does a host asking an account to take it.
  if (path === "/api/hosts/unlink" && req.method === "POST") return unlink(req, auth)
  const asked = await hostRequestsRoute(req, path, auth, ctx)
  if (asked) return asked
  // nor does a host pushing to its account's phones: it signs that too.
  const pushed = await hostPushRoute(req, path, auth, ctx)
  if (pushed) return pushed

  const s = await auth.api.getSession({ headers: req.headers })
  if (!s) return fail(401, "signed_out", "Sign in first.")
  if (req.method !== "GET" && !(await fromTrusted(req, auth)))
    return fail(403, "bad_origin", "This request didn't come from a page that can use this account.")
  const user = s.user as AccountUser
  const db = (await auth.$context).adapter
  const hosts = () => hostsOf(db, user.id)
  const limit = limitOf(user, ctx)
  const owned = await ownerRequestsRoute(req, path, auth, ctx, user)
  if (owned) return owned
  const phones = await ownerPushRoute(req, path, auth, ctx, user)
  if (phones) return phones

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
    const label = cleanLabel(body.label)
    const put = await putHost(db, user.id, limit, { hostId, key, room, label })
    if ("error" in put)
      return fail(403, "host_limit", `This account links up to ${limit} hosts. Remove one first.`, {
        used: put.used,
        limit,
      })
    return Response.json({ hostId, label, room, used: put.used, limit })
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

  const join = path.match(/^\/api\/hosts\/([^/]+)\/join(?:\/([^/]+))?$/)
  if (join) {
    const hostId = decodeURIComponent(join[1]!)
    const row = (await hosts()).find((h) => h.hostId === hostId)
    if (!row) return fail(404, "not_found", `No host ${hostId} on this account.`)
    const host = { hostId, hostKey: JSON.parse(row.hostKey) as PublicJwk, room: row.room, label: row.label }
    if (join[2] === undefined && req.method === "POST") {
      const body = (await req.json().catch(() => null)) as {
        deviceKey?: unknown
        label?: unknown
        platform?: unknown
      } | null
      if (!isPublicJwk(body?.deviceKey)) return fail(400, "invalid_arguments", "Joining a host takes the device's key.")
      const asked = await ctx.join(row.room, {
        userId: user.id,
        email: user.email,
        name: user.name,
        deviceKey: body.deviceKey,
        label: cleanLabel(body.label, "device"),
        platform: typeof body.platform === "string" ? cleanLabel(body.platform, "").slice(0, 32) || null : null,
      })
      if ("error" in asked)
        return asked.error === "offline"
          ? fail(409, "host_offline", `${row.label} isn't connected to the relay.`)
          : fail(429, "too_many_requests", `${row.label} has too many devices waiting to join. Try again later.`)
      return Response.json({ requestId: asked.id, status: "pending", ...host }, { status: 202 })
    }
    if (join[2] !== undefined && req.method === "GET") {
      const st = await ctx.joinStatus(row.room, decodeURIComponent(join[2]), user.id)
      if (!st)
        return fail(404, "not_found", "No such request: it was answered long ago, or the relay restarted. Ask again.")
      return Response.json({ ...st, ...host })
    }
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
