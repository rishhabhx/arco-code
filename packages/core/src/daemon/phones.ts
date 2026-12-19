/**
 * notices on the phones of the account this host is linked to (arco connect): the relay says which phones there are
 * (asked again after a minute), and each gets the notices of the kinds it asked for, encrypted for its own key
 * (RFC 8291, as web push is) and signed by this host, so the relay and the phone's push service carry what they
 * can't read. a phone the relay says is gone is forgotten here at once.
 */
import type { Daemon } from "../daemon.ts"
import type { Notice } from "../platform/notify.ts"
import { type PushTarget, pushSend, pushTargets } from "../remote/account.ts"
import { b64url, encryptPayload } from "../remote/push.ts"
import { log } from "./shared.ts"

/** how long the account's phones are taken as known. */
const TARGETS_MS = 60_000
/** a notice's words, cut so the sealed notice fits what Apple carries. */
const TITLE_MAX = 120
const BODY_MAX = 600

// the phones last learned, and for which account on which relay: linked to another, they're asked for again.
const kept = new WeakMap<Daemon, { account: string; at: number; list: PushTarget[] }>()

const cut = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1)}…`)

/** what a phone opens: the words, where a tap on it goes (in the app), and what a later one replaces. */
export interface PhoneNotice {
  title: string
  body: string
  hostId: string
  /** a path in the app: a thread, or the host's devices for one asking to join. */
  url: string | null
  tag: string | null
}

/** sends the gathered notices to the account's phones; how many took them. none linked: none. */
export async function pushToPhones(
  d: Daemon,
  batch: Notice[],
  sum: { title: string; body: string },
  urgent: boolean,
): Promise<number> {
  const account = d.devices.account()
  if (!account) return 0
  const host = { hostId: d.devices.hostId(), key: await d.devices.identity() }
  const which = `${account.relay} ${account.userId}`
  let k = kept.get(d)
  // none known yet: asked each time, so a phone that just signed up isn't missed for a minute.
  if (!k || k.account !== which || !k.list.length || Date.now() - k.at > TARGETS_MS) {
    k = { account: which, at: Date.now(), list: await pushTargets(account.relay, host) }
    kept.set(d, k)
  }
  const kinds = new Set<string>(batch.map((n) => n.kind))
  const to = k.list.filter((p) => p.notify.some((x) => kinds.has(x)))
  if (!to.length) return 0

  const ids = [...new Set(batch.map((n) => n.id))]
  const one = ids.length === 1 ? ids[0]! : null
  const notice: PhoneNotice = {
    title: cut(sum.title, TITLE_MAX),
    body: cut(sum.body, BODY_MAX),
    hostId: host.hostId,
    url: !one
      ? null
      : one.startsWith("join:")
        ? "/settings/devices"
        : `/t/${encodeURIComponent(host.hostId)}/${encodeURIComponent(one)}`,
    tag: one,
  }
  const bytes = new TextEncoder().encode(JSON.stringify(notice))
  const messages = await Promise.all(
    to.map(async (p) => ({ device: p.id, sealed: b64url(await encryptPayload(p, bytes)), urgent, tag: one })),
  )
  const r = await pushSend(account.relay, host, messages)
  if (r.gone.length) k.list = k.list.filter((p) => !r.gone.includes(p.id))
  for (const f of r.failed) log(`notice to a phone: ${f.error}`)
  return r.sent
}
