/**
 * the daemon's requests about this host's account on a relay (arco connect): linking it, with a sign-in the CLI got
 * in the browser, and leaving. linked, the host is on the account's list on every device signed in to it, and
 * reachable through the relay; a device there asks to join, and a person approves it here (arco devices requests),
 * unless approval is off.
 */
import os from "node:os"
import type { Daemon } from "../../daemon.ts"
import { defaultRelay, saveRemote } from "../../platform/config.ts"
import { ArcoError } from "../../protocol.ts"
import {
  accountOf,
  cancelHostRequest,
  hostRequestStatus,
  type LinkedAccount,
  linkHost,
  requestHost,
  signOut,
  unlinkHost,
} from "../../remote/account.ts"
import { cleanLabel } from "../../remote/devices.ts"
import { isPublicJwk, type PublicJwk, thumbprint } from "../../remote/keys.ts"
import type { JoinAnswer, RelayJoin } from "../../remote/relay.ts"
import { relayBase } from "../../remote/relay-wire.ts"
import { GRANTS, type Scope } from "../../remote/scopes.ts"
import { sendNotices } from "../notices.ts"
import { type Handler, log } from "../shared.ts"
import { scopesOf, startListening, syncRelay } from "./remote.ts"

/** a device asking to join, as a person sees it before approving. */
export interface JoinRequestView {
  id: string
  email: string
  name: string
  label: string
  platform: string | null
  /** the device's key's thumbprint: the device shows the same, to check it's the one in your hand. */
  thumbprint: string
  at: number
}

export interface PendingJoin extends JoinRequestView {
  deviceKey: PublicJwk
  answer: (a: JoinAnswer) => void
}

/** as long as the relay keeps a request. */
const JOIN_TTL_MS = 10 * 60_000
const JOINS_MAX = 16
/** what a device that joins through the account can do, unless the person approving says otherwise. */
const JOIN_SCOPES: Scope[] = GRANTS.operate!

const viewOf = ({ deviceKey: _k, answer: _a, ...v }: PendingJoin): JoinRequestView => v

function requests(d: Daemon): JoinRequestView[] {
  const now = Date.now()
  for (const [id, j] of d.joins) if (now - j.at > JOIN_TTL_MS) d.joins.delete(id)
  return [...d.joins.values()].map(viewOf)
}

const changed = (d: Daemon) => d.emit("devices.requests", { requests: requests(d) })

/**
 * a device signed in to the relay asks to join: from this host's own account it waits for a person (or, approval
 * off, comes in); from any other, it's refused. a device already paired, the same key, comes in at once.
 */
export async function onJoin(d: Daemon, m: RelayJoin, answer: (a: JoinAnswer) => void) {
  const account = d.devices.account()
  if (!account || account.userId !== m.userId || d.relay?.url !== account.relay)
    return answer({ ok: false, reason: "This host isn't on that account." })
  if (!isPublicJwk(m.deviceKey)) return answer({ ok: false, reason: "That isn't a device's key." })
  const thumb = await thumbprint(m.deviceKey)
  if (d.devices.revokedKey(thumb)) return answer({ ok: false, reason: "This device was revoked here." })
  const join: PendingJoin = {
    id: m.id,
    email: m.email,
    name: m.name,
    label: cleanLabel(m.label, "device"),
    platform: m.platform ? cleanLabel(m.platform, "").slice(0, 40) || null : null,
    thumbprint: thumb,
    at: Date.now(),
    deviceKey: m.deviceKey,
    answer,
  }
  if (d.devices.byThumbprint(thumb) || !d.config().remote.approveDevices) return approve(d, join, JOIN_SCOPES)
  if (requests(d).length >= JOINS_MAX) return answer({ ok: false, reason: "Too many devices are waiting to join." })
  d.joins.set(join.id, join)
  log(`connect: ${join.label} (${join.email}) asks to join; arco devices approve ${join.id}`)
  changed(d)
  void sendNotices(d, [
    {
      id: `join:${join.id}`,
      kind: "approval",
      agent: "arco",
      title: `${join.label} (${join.email})`,
      project: null,
      text: "A device wants to join this machine",
      at: join.at,
    },
  ]).catch(() => {})
}

async function approve(d: Daemon, join: PendingJoin, scopes: Scope[]) {
  const device = await d.devices.addJoined(join.deviceKey, { label: join.label, platform: join.platform, scopes })
  d.joins.delete(join.id)
  join.answer({ ok: true, deviceId: device.id, scopes: device.scopes })
  log(`connect: ${device.id} (${device.label}) joined through ${join.email}'s account`)
  changed(d)
  return device
}

function pending(d: Daemon, id: unknown): PendingJoin {
  requests(d)
  const j = typeof id === "string" ? d.joins.get(id) : undefined
  if (!j) throw new ArcoError("not_found", `No device is waiting to join as ${String(id)}.`, "arco devices requests")
  return j
}

/** linked to an account: kept, and the relay becomes this host's (the listener comes on). */
function linked(d: Daemon, account: LinkedAccount): LinkedAccount {
  d.devices.setAccount(account)
  if (d.config().remote.relay !== account.relay || !d.config().remote.enabled)
    saveRemote({ relay: account.relay, enabled: true })
  d.cfg.at = 0
  startListening(d)
  syncRelay(d)
  log(`connect: linked to ${account.email}'s account on ${account.relay}`)
  return account
}

function relayOf(d: Daemon, given: string | undefined): string {
  // a machine served without a relay still links to an account on arco's own.
  const relay = (given || d.config().remote.relay || defaultRelay()).replace(/\/+$/, "")
  if (!relay)
    throw new ArcoError(
      "invalid_arguments",
      "Name the relay the account is on.",
      "arco connect --relay https://<relay>",
    )
  try {
    relayBase(relay)
  } catch {
    throw new ArcoError("invalid_arguments", `${relay} isn't a relay's address (https://…).`)
  }
  return relay
}

export function connectHandlers(d: Daemon) {
  return {
    /**
     * links this host to the account a sign-in token is for, then signs that token out: the host keeps which
     * account it's on, never a way to act as it. the relay becomes this host's (and the listener comes on).
     */
    "connect.link": async (_c, p: { token?: string; relay?: string; label?: string }) => {
      if (typeof p.token !== "string" || !p.token)
        throw new ArcoError("invalid_arguments", "Linking needs a sign-in: run arco connect.")
      const relay = relayOf(d, p.relay)
      try {
        const user = await accountOf(relay, p.token)
        const key = await d.devices.identity()
        const label = cleanLabel(p.label ?? os.hostname(), "host")
        const { used, limit } = await linkHost(relay, p.token, {
          hostId: d.devices.hostId(),
          label,
          userId: user.id,
          key,
        })
        const account = linked(d, { relay, userId: user.id, email: user.email, name: user.name, linkedAt: Date.now() })
        return { account, label, used, limit }
      } finally {
        await signOut(relay, p.token)
      }
    },
    /**
     * asks the account with this email to take this host, for a machine with no browser at hand (arco connect --for):
     * the owner approves it signed in on the relay, checking the code against this host's.
     */
    "connect.request": async (_c, p: { email?: string; relay?: string; label?: string }) => {
      if (typeof p.email !== "string" || !p.email.includes("@"))
        throw new ArcoError("invalid_arguments", "Name the account by its email.", "arco connect --for <email>")
      const relay = relayOf(d, p.relay)
      const label = cleanLabel(p.label ?? os.hostname(), "host")
      const r = await requestHost(relay, p.email, {
        hostId: d.devices.hostId(),
        label,
        key: await d.devices.identity(),
      })
      log(`connect: asked ${p.email}'s account on ${relay} to take this host (code ${r.code})`)
      return { ...r, relay, email: p.email.trim().toLowerCase(), label }
    },
    /** where a request stands; approved, this host is linked to the account that took it. */
    "connect.check": async (_c, p: { relay?: string; requestId?: string }) => {
      if (typeof p.requestId !== "string" || !p.requestId)
        throw new ArcoError("invalid_arguments", "Which request? arco connect --for <email> makes one.")
      const relay = relayOf(d, p.relay)
      const st = await hostRequestStatus(relay, p.requestId)
      if (st.status !== "approved") return { status: st.status, account: null }
      if (st.hostId !== d.devices.hostId()) throw new ArcoError("request_failed", "That request was another host's.")
      const account = linked(d, { relay, ...st.account, linkedAt: Date.now() })
      return { status: st.status, account }
    },
    "connect.cancel": async (_c, p: { relay?: string; requestId?: string }) => {
      if (typeof p.requestId === "string") await cancelHostRequest(relayOf(d, p.relay), p.requestId)
      return { cancelled: true }
    },
    /** this host leaves its account, signing for itself; it's forgotten here even when the relay can't be reached. */
    "connect.unlink": async () => {
      const account = d.devices.account()
      if (!account) throw new ArcoError("not_found", "This host isn't linked to an account.", "arco connect")
      let unlinked = false
      let error: string | null = null
      try {
        unlinked = await unlinkHost(account.relay, { hostId: d.devices.hostId(), key: await d.devices.identity() })
      } catch (e) {
        error = (e as Error).message
      }
      d.devices.setAccount(null)
      // devices waiting to join came through the account: they're turned away with it.
      for (const j of d.joins.values()) j.answer({ ok: false, reason: "The host left the account." })
      d.joins.clear()
      changed(d)
      log(`connect: left ${account.email}'s account on ${account.relay}${error ? ` (the relay: ${error})` : ""}`)
      return { account, unlinked, error }
    },
    /** the devices waiting to join through the account. */
    "devices.requests": () => requests(d),
    /** let a waiting device in: its key becomes a device, with these scopes (operate unless said). */
    "devices.approve": async (_c, p: { id: string; scope?: string; scopes?: string[] }) => {
      const j = pending(d, p.id)
      const scopes = p.scope === undefined && p.scopes === undefined ? JOIN_SCOPES : scopesOf(p)
      return approve(d, j, scopes)
    },
    /** turn a waiting device away. */
    "devices.deny": (_c, p: { id: string }) => {
      const j = pending(d, p.id)
      d.joins.delete(j.id)
      j.answer({ ok: false, reason: "The host turned this device away." })
      log(`connect: turned away ${j.label} (${j.email})`)
      changed(d)
      return viewOf(j)
    },
  } satisfies Record<string, Handler>
}
