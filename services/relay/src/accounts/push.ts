/**
 * notices from an account's machines on its phones, through the relay without the relay reading them.
 *
 *   PUT    /api/push/devices        a phone signed in to the account says where its push service reaches it, its
 *                                   key, and what it wants to hear about (the same push address again: updated)
 *   GET    /api/push/devices        the account's phones, never their push addresses
 *   DELETE /api/push/devices/:id    a phone stops getting notices
 *   POST   /api/push/targets        a linked host, signing pushTargetsText, learns the account's phones and keys
 *   POST   /api/push/send           it sends each one a notice it encrypted for that phone (RFC 8291), signing the
 *                                   digest of exactly what it sends
 *
 * the relay hands each sealed notice to the phone's push service (pushers.ts) and keeps only when it last did, and
 * the last error. a phone the service says is gone is dropped; a host sends for its own account's phones alone.
 */
import { isPublicJwk, type PublicJwk, sha256, thumbprint, verify } from "@arco/core/remote/keys"
import { pushSendText, pushTargetsText } from "@arco/core/remote/relay-wire"
import type { Auth } from "./options.ts"
import type { PushNote } from "./pushers.ts"
import { type AccountsContext, type AccountUser, cleanLabel, fail, fresh, HOST_ID, type HostRow } from "./shared.ts"

export interface PushDeviceRow {
  id: string
  userId: string
  platform: string
  token: string
  sandbox?: boolean | null
  p256dh: string
  auth: string
  label: string
  appVersion?: string | null
  notify: string
  createdAt: Date
  updatedAt: Date
  lastSentAt?: Date | null
  lastError?: string | null
}

export const PLATFORMS = ["ios", "android"]
/** the kinds of notice a phone can ask for (a host's NotifyKind). */
export const NOTICE_KINDS = ["approval", "input", "failed", "finished", "limit", "pr"]
/** what a phone hears about unless it says: what needs a person, and what ended. */
const DEFAULT_KINDS = ["approval", "input", "failed", "finished"]
/** phones per account. */
const DEVICES_MAX = 20
/** notices per send, and the size of each sealed one (Apple takes 4 KB in all). */
const SEND_MAX = 32
const SEALED_MAX = 3000
/** sends per host, a minute. */
export const SEND_RULE = { window: 60, max: 60 }

const B64URL = /^[A-Za-z0-9_-]+$/

/** a phone as its owner sees it: what it is and hears about, never where its push service reaches it. */
function viewOf(d: PushDeviceRow) {
  return {
    id: d.id,
    platform: d.platform,
    label: d.label,
    appVersion: d.appVersion ?? null,
    sandbox: Boolean(d.sandbox),
    notify: d.notify.split(",").filter(Boolean),
    createdAt: new Date(d.createdAt).toISOString(),
    updatedAt: new Date(d.updatedAt).toISOString(),
    lastSentAt: d.lastSentAt ? new Date(d.lastSentAt).toISOString() : null,
    lastError: d.lastError ?? null,
  }
}

type Db = Awaited<Auth["$context"]>["adapter"]
const devicesOf = (db: Db, userId: string) =>
  db.findMany<PushDeviceRow>({ model: "pushDevice", where: [{ field: "userId", value: userId }] })

/** the signed-in account's phones (PUT, GET, DELETE /api/push/devices…); null for another path. */
export async function ownerPushRoute(
  req: Request,
  path: string,
  auth: Auth,
  ctx: AccountsContext,
  user: AccountUser,
): Promise<Response | null> {
  if (!path.startsWith("/api/push/devices")) return null
  const db = (await auth.$context).adapter

  if (path === "/api/push/devices" && req.method === "GET") {
    const rows = await devicesOf(db, user.id)
    return Response.json({
      devices: rows.map(viewOf),
      reaches: PLATFORMS.filter((p) => ctx.push.reaches(p)),
    })
  }

  if (path === "/api/push/devices" && req.method === "PUT") {
    const b = (await req.json().catch(() => null)) as Record<string, unknown> | null
    const platform = typeof b?.platform === "string" ? b.platform : ""
    const token = typeof b?.token === "string" ? b.token.trim() : ""
    const p256dh = typeof b?.p256dh === "string" ? b.p256dh : ""
    const secret = typeof b?.auth === "string" ? b.auth : ""
    if (!PLATFORMS.includes(platform)) return fail(400, "invalid_arguments", "A phone is ios or android.")
    if (!token || token.length > 4096) return fail(400, "invalid_arguments", "Say where the push service reaches it.")
    // a P-256 point (65 bytes) and a 16-byte secret, as a browser's push subscription gives them.
    if (!B64URL.test(p256dh) || Buffer.from(p256dh, "base64url").length !== 65 || p256dh.length > 100)
      return fail(400, "invalid_arguments", "Its key is a P-256 public key, uncompressed, base64url.")
    if (!B64URL.test(secret) || Buffer.from(secret, "base64url").length !== 16)
      return fail(400, "invalid_arguments", "Its secret is 16 bytes, base64url.")
    const kinds = Array.isArray(b?.notify)
      ? NOTICE_KINDS.filter((k) => (b.notify as unknown[]).includes(k))
      : DEFAULT_KINDS
    const fields = {
      platform,
      sandbox: b?.sandbox === true,
      p256dh,
      auth: secret,
      label: cleanLabel(b?.label, platform === "ios" ? "iPhone" : "Android phone"),
      appVersion: typeof b?.appVersion === "string" ? b.appVersion.slice(0, 32) : null,
      notify: kinds.join(","),
      updatedAt: new Date(),
    }
    // the same push address is the same phone, on whichever account last said so.
    const same = await db.findMany<PushDeviceRow>({ model: "pushDevice", where: [{ field: "token", value: token }] })
    const mine = same.find((d) => d.userId === user.id)
    for (const d of same)
      if (d !== mine) await db.delete({ model: "pushDevice", where: [{ field: "id", value: d.id }] })
    if (mine) {
      await db.update({ model: "pushDevice", where: [{ field: "id", value: mine.id }], update: fields })
      return Response.json({ device: viewOf({ ...mine, ...fields }) })
    }
    if ((await devicesOf(db, user.id)).length >= DEVICES_MAX)
      return fail(409, "device_limit", `An account takes notices on up to ${DEVICES_MAX} phones.`)
    const row = await db.create<Omit<PushDeviceRow, "id">, PushDeviceRow>({
      model: "pushDevice",
      data: { userId: user.id, token, createdAt: new Date(), ...fields },
    })
    return Response.json({ device: viewOf(row) }, { status: 201 })
  }

  const m = path.match(/^\/api\/push\/devices\/([^/]+)$/)
  if (m && req.method === "DELETE") {
    const gone = await db.deleteMany({
      model: "pushDevice",
      where: [
        { field: "id", value: decodeURIComponent(m[1]!) },
        { field: "userId", value: user.id },
      ],
    })
    return Response.json({ removed: gone > 0 })
  }
  return null
}

/** the account a host is linked to, its signature checked against the key it linked with; or why not. */
async function hostAccount(
  auth: Auth,
  b: Record<string, unknown> | null,
  text: (relay: string, hostId: string, at: string) => string,
): Promise<{ userId: string; room: string } | Response> {
  const hostId = typeof b?.hostId === "string" ? b.hostId : ""
  const at = typeof b?.at === "string" ? b.at : ""
  if (!HOST_ID.test(hostId) || !isPublicJwk(b?.hostKey) || typeof b?.sig !== "string")
    return fail(400, "invalid_arguments", "Name the host, its key and its signature.")
  if (!fresh(at)) return fail(400, "stale_proof", "The host's signature is too old (or its clock is off).")
  const key = b.hostKey as PublicJwk
  const ctx = await auth.$context
  if (!(await verify(key, text(ctx.baseURL, hostId, at), b.sig).catch(() => false)))
    return fail(403, "bad_proof", "The signature isn't the host's.")
  const room = await thumbprint(key)
  const [row] = await ctx.adapter.findMany<HostRow>({
    model: "host",
    where: [
      { field: "room", value: room },
      { field: "hostId", value: hostId },
    ],
  })
  if (!row) return fail(404, "not_linked", "This host isn't linked to an account here.")
  return { userId: row.userId, room }
}

/** a host pushing to its account's phones (POST /api/push/targets, /api/push/send); null for another path. */
export async function hostPushRoute(
  req: Request,
  path: string,
  auth: Auth,
  ctx: AccountsContext,
): Promise<Response | null> {
  if (req.method !== "POST" || (path !== "/api/push/targets" && path !== "/api/push/send")) return null
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null
  const db = (await auth.$context).adapter

  if (path === "/api/push/targets") {
    const who = await hostAccount(auth, b, pushTargetsText)
    if (who instanceof Response) return who
    const rows = (await devicesOf(db, who.userId)).filter((d) => ctx.push.reaches(d.platform))
    return Response.json({
      devices: rows.map((d) => ({ id: d.id, p256dh: d.p256dh, auth: d.auth, notify: d.notify.split(",") })),
    })
  }

  // the digest of the messages exactly as sent is what the host signed.
  const raw = typeof b?.messages === "string" ? b.messages : ""
  const digest = await sha256(raw)
  const who = await hostAccount(auth, b, (relay, hostId, at) => pushSendText(relay, hostId, at, digest))
  if (who instanceof Response) return who
  const limited = await ctx.limit(`push:${who.room}`, SEND_RULE)
  if (!limited.allowed)
    return fail(429, "rate_limited", "This host is sending too many notices; it can again shortly.", {
      retryAfter: limited.retryAfter,
    })
  let messages: unknown
  try {
    messages = JSON.parse(raw)
  } catch {
    messages = null
  }
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > SEND_MAX)
    return fail(400, "invalid_arguments", `Send 1 to ${SEND_MAX} notices.`)
  const mine = new Map((await devicesOf(db, who.userId)).map((d) => [d.id, d]))
  const out = { sent: 0, gone: [] as string[], failed: [] as { device: string; error: string }[] }
  for (const m of messages as Record<string, unknown>[]) {
    const id = typeof m?.device === "string" ? m.device : ""
    const sealed = typeof m?.sealed === "string" ? m.sealed : ""
    const d = mine.get(id)
    // a phone that isn't this account's, or no longer is, gets nothing; the host learns it's gone.
    if (!d) {
      out.gone.push(id)
      continue
    }
    if (!sealed || sealed.length > SEALED_MAX || !B64URL.test(sealed)) {
      out.failed.push({ device: id, error: "A notice is sealed, base64url, and small." })
      continue
    }
    const note: PushNote = {
      sealed,
      urgent: m.urgent === true,
      tag: typeof m.tag === "string" && m.tag ? m.tag.slice(0, 64) : null,
    }
    const r = await ctx.push.deliver({ platform: d.platform, token: d.token, sandbox: Boolean(d.sandbox) }, note)
    if ("gone" in r) {
      await db.delete({ model: "pushDevice", where: [{ field: "id", value: d.id }] })
      out.gone.push(id)
    } else if ("error" in r) {
      await db.update({ model: "pushDevice", where: [{ field: "id", value: d.id }], update: { lastError: r.error } })
      out.failed.push({ device: id, error: r.error })
    } else {
      await db.update({
        model: "pushDevice",
        where: [{ field: "id", value: d.id }],
        update: { lastSentAt: new Date(), lastError: null },
      })
      out.sent++
    }
  }
  return Response.json(out)
}
