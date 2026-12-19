/**
 * an account on a relay (services/relay/src/accounts), as an app sees it: who's signed in, the hosts the account
 * links and whether each is connected, joining one of them, the hosts asking to be taken, and leaving. signing in
 * itself is Better Auth's, in the app; this only uses the session it made (the relay's cookie on its own page, or a
 * token anywhere else).
 *
 * joining a host: this device asks with its key, a person approves it on the host (unless the host lets the
 * account's devices in at once), and the host is kept as if paired by a link, reached through the relay end to end.
 */
import { isPublicJwk, type PublicJwk, thumbprint } from "@arco/core/remote/keys"
import { ensureKey } from "./pairing.ts"
import type { ClientStorage, HostRecord } from "./storage.ts"

export interface AccountUser {
  id: string
  name: string
  email: string
  image: string | null
  plan: string
}

export interface AccountHost {
  hostId: string
  label: string
  room: string
  linkedAt: string
  /** connected to the relay now. */
  online: boolean
}

/** a host asking this account to take it (arco connect --for), with the code it shows. */
export interface HostRequestView {
  id: string
  hostId: string
  label: string
  code: string
  address: string | null
  createdAt: string
  expiresAt: string
}

/** a phone signed in to the account that gets its machines' notices (never where its push service reaches it). */
export interface AccountPhone {
  id: string
  platform: "ios" | "android" | string
  label: string
  appVersion: string | null
  sandbox: boolean
  /** the kinds of notice it asked for: approval, input, failed, finished, … */
  notify: string[]
  createdAt: string
  updatedAt: string
  lastSentAt: string | null
  lastError: string | null
}

export class AccountError extends Error {
  constructor(
    readonly reason: string,
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

/** how often a device asks whether the host has let it in, and for how long (the relay forgets after ten minutes). */
const JOIN_POLL_MS = 2000
const JOIN_WAIT_MS = 10 * 60_000

export class RelayAccount {
  readonly relay: string

  constructor(
    relay: string,
    private opts: { fetch?: typeof fetch; token?: string | null } = {},
  ) {
    this.relay = new URL(relay).origin
  }

  private async call<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
    const headers: Record<string, string> = {}
    if (init.body !== undefined) headers["content-type"] = "application/json"
    if (this.opts.token) headers.authorization = `Bearer ${this.opts.token}`
    let res: Response
    try {
      res = await (this.opts.fetch ?? fetch)(`${this.relay}${path}`, {
        method: init.method ?? "GET",
        headers,
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        credentials: "include",
      })
    } catch (e) {
      throw new AccountError("relay_unreachable", `Couldn't reach ${this.relay}: ${(e as Error).message}`, 0)
    }
    const b = (await res.json().catch(() => ({}))) as Record<string, any>
    if (!res.ok) throw new AccountError(String(b.error ?? "failed"), String(b.message ?? res.statusText), res.status)
    return b as T
  }

  /** who is signed in, and how many hosts the account links of how many it may; null when no one is. */
  async me(): Promise<{ user: AccountUser; hosts: { used: number; limit: number | null } } | null> {
    try {
      return await this.call("/api/account")
    } catch (e) {
      if (e instanceof AccountError && e.status === 401) return null
      throw e
    }
  }

  hosts(): Promise<{ hosts: AccountHost[]; used: number; limit: number | null }> {
    return this.call("/api/hosts")
  }

  /** the account lets a host go: it's no longer on the list, here or on any device. */
  removeHost(hostId: string): Promise<{ hostId: string; removed: boolean }> {
    return this.call(`/api/hosts/${encodeURIComponent(hostId)}`, { method: "DELETE" })
  }

  async hostRequests(): Promise<HostRequestView[]> {
    return (await this.call<{ requests: HostRequestView[] }>("/api/host-requests")).requests
  }

  approveRequest(id: string): Promise<{ status: "approved"; hostId: string; used: number; limit: number | null }> {
    return this.call(`/api/host-requests/${encodeURIComponent(id)}/approve`, { method: "POST" })
  }

  rejectRequest(id: string): Promise<{ status: "rejected" }> {
    return this.call(`/api/host-requests/${encodeURIComponent(id)}/reject`, { method: "POST" })
  }

  /** the phones that get the account's notices, and which platforms this relay can reach. */
  phones(): Promise<{ devices: AccountPhone[]; reaches: string[] }> {
    return this.call("/api/push/devices")
  }

  /** a phone stops getting the account's notices. */
  removePhone(id: string): Promise<{ removed: boolean }> {
    return this.call(`/api/push/devices/${encodeURIComponent(id)}`, { method: "DELETE" })
  }

  /** asks a host on the account to let this device's key in. */
  askToJoin(
    hostId: string,
    deviceKey: PublicJwk,
    o: { label?: string; platform?: string } = {},
  ): Promise<{ requestId: string; hostId: string; hostKey: PublicJwk; room: string; label: string }> {
    return this.call(`/api/hosts/${encodeURIComponent(hostId)}/join`, {
      method: "POST",
      body: { deviceKey, label: o.label, platform: o.platform },
    })
  }

  joinStatus(
    hostId: string,
    requestId: string,
  ): Promise<
    | { status: "pending" }
    | { status: "approved"; deviceId: string; scopes: string[]; hostKey: PublicJwk; label: string }
    | { status: "refused"; reason: string }
  > {
    return this.call(`/api/hosts/${encodeURIComponent(hostId)}/join/${encodeURIComponent(requestId)}`)
  }
}

/**
 * joins one of the account's hosts from this device, and keeps it: asks with this device's key, then waits for the
 * host's answer. onWaiting gets the key's thumbprint the host shows beside the request, to check it's this device.
 */
export async function joinAccountHost(
  account: RelayAccount,
  storage: ClientStorage,
  hostId: string,
  o: {
    label?: string
    platform?: string
    onWaiting?: (thumbprint: string) => void
    signal?: AbortSignal
    pollMs?: number
  } = {},
): Promise<HostRecord> {
  const key = await ensureKey(storage)
  const asked = await account.askToJoin(hostId, key.publicJwk, o)
  if (!isPublicJwk(asked.hostKey)) throw new AccountError("join_failed", "The relay gave no key for the host.", 0)
  o.onWaiting?.(await thumbprint(key.publicJwk))
  const end = Date.now() + JOIN_WAIT_MS
  for (;;) {
    if (o.signal?.aborted) throw new AccountError("cancelled", "Stopped waiting for the host.", 0)
    if (Date.now() > end) throw new AccountError("join_expired", "The host didn't answer in time. Ask again.", 0)
    await new Promise((r) => setTimeout(r, o.pollMs ?? JOIN_POLL_MS))
    const st = await account.joinStatus(hostId, asked.requestId)
    if (st.status === "pending") continue
    if (st.status === "refused") throw new AccountError("join_refused", st.reason, 0)
    const host: HostRecord = {
      hostId,
      label: asked.label,
      // the host has no address of its own here: the relay's says it's reached only through the relay.
      url: account.relay,
      deviceId: st.deviceId,
      scopes: st.scopes as HostRecord["scopes"],
      addedAt: Date.now(),
      hostKey: asked.hostKey,
      relay: account.relay,
    }
    const others = (await storage.loadHosts()).filter((h) => h.hostId !== hostId)
    await storage.saveHosts([...others, host])
    return host
  }
}
