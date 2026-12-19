/** what the account paths share: who's signed in, the hosts they link, and how a request is refused. */
import type { PublicJwk } from "@arco/core/remote/keys"
import { LINK_PROOF_MS } from "@arco/core/remote/relay-wire"
import type { JoinRequest, JoinStatus } from "../room.ts"
import type { LimitRule } from "./limits.ts"
import type { Auth } from "./options.ts"
import type { Pusher } from "./pushers.ts"

/** what the account paths need from the relay they run on. */
export interface AccountsContext {
  /** whether the host whose key names this room is connected to it now. */
  online(room: string): Promise<boolean>
  /** hands a host a device's request to join it. */
  join(room: string, req: JoinRequest): Promise<{ id: string } | { error: "offline" | "busy" }>
  /** where a join request stands, for the account that made it. */
  joinStatus(room: string, id: string, userId: string): Promise<JoinStatus | null>
  /** the address a request came from, as the relay saw it. */
  address(req: Request): string
  /** counts a request against a limit kept across every copy of the relay. */
  limit(key: string, rule: LimitRule): Promise<{ allowed: boolean; retryAfter: number | null }>
  /** hands sealed notices to phones' push services. */
  push: Pusher
  /** hosts per plan; null: no cap. */
  planHosts: Record<string, number> | null
}

export interface HostRow {
  id: string
  userId: string
  hostId: string
  hostKey: string
  room: string
  label: string
  createdAt: Date
  updatedAt: Date
}

export interface AccountUser {
  id: string
  name: string
  email: string
  emailVerified?: boolean
  image?: string | null
  plan?: string | null
  hostLimit?: number | null
}

type Db = Awaited<Auth["$context"]>["adapter"]

export const HOST_ID = /^h_[A-Za-z0-9_-]{4,64}$/
const LABEL_MAX = 64

/** an account's own cap, its plan's, or none. */
export function limitOf(user: AccountUser, ctx: AccountsContext): number | null {
  if (typeof user.hostLimit === "number") return user.hostLimit
  if (!ctx.planHosts) return null
  return ctx.planHosts[user.plan ?? "free"] ?? null
}

export const hostsOf = (db: Db, userId: string) =>
  db.findMany<HostRow>({ model: "host", where: [{ field: "userId", value: userId }] })

/**
 * links a host to an account, the host's proof already checked: linked again, it's the same link (renamed); new, it
 * counts against the cap. a host is linked to one account at a time: the one it last asked for.
 */
export async function putHost(
  db: Db,
  userId: string,
  limit: number | null,
  h: { hostId: string; key: PublicJwk; room: string; label: string },
): Promise<{ used: number } | { error: "host_limit"; used: number }> {
  const mine = await hostsOf(db, userId)
  const existing = mine.find((x) => x.hostId === h.hostId)
  if (!existing && limit !== null && mine.length >= limit) return { error: "host_limit", used: mine.length }
  await db.deleteMany({
    model: "host",
    where: [
      { field: "room", value: h.room },
      { field: "userId", value: userId, operator: "ne" },
    ],
  })
  const now = new Date()
  const fields = { hostKey: JSON.stringify(h.key), room: h.room, label: h.label, updatedAt: now }
  if (existing) await db.update({ model: "host", where: [{ field: "id", value: existing.id }], update: fields })
  else await db.create({ model: "host", data: { userId, hostId: h.hostId, createdAt: now, ...fields } })
  return { used: existing ? mine.length : mine.length + 1 }
}

/** a change signed in by cookie must come from a page that may use the account; one by token (the CLI) needn't. */
export async function fromTrusted(req: Request, auth: Auth): Promise<boolean> {
  if (req.headers.get("authorization")?.startsWith("Bearer ")) return true
  const origin = req.headers.get("origin")
  if (!origin) return false
  const ctx = await auth.$context
  return origin === new URL(ctx.baseURL).origin || ctx.isTrustedOrigin(origin)
}

/** a host's signature is for now, give or take its clock. */
export function fresh(at: string): boolean {
  const t = Date.parse(at)
  return Number.isFinite(t) && Math.abs(Date.now() - t) <= LINK_PROOF_MS
}

export function cleanLabel(v: unknown, fallback = "host"): string {
  const s = typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, "").trim() : ""
  return s.slice(0, LABEL_MAX) || fallback
}

export const fail = (status: number, error: string, message: string, extra?: Record<string, unknown>) =>
  Response.json({ error, message, ...extra }, { status })
