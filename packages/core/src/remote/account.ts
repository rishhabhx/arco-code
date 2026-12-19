/**
 * this machine's side of an account on a relay (services/relay/src/accounts): signing in from the terminal with a
 * code approved in a browser (the device authorization grant), linking this host to the account with its identity
 * key's signature, and leaving. the sign-in's token is used to link and then signed out: a host keeps no account
 * credential, only which account it's linked to.
 */
import { ArcoError } from "../protocol.ts"
import type { PublicJwk } from "./keys.ts"
import { sha256, sign } from "./keys.ts"
import { linkText, pushSendText, pushTargetsText, requestText, unlinkText } from "./relay-wire.ts"

/** the client id arco's CLI signs in as (the relay accepts no other). */
export const CLI_CLIENT = "arco-cli"

export interface SignInCode {
  deviceCode: string
  /** what the person checks in the browser, e.g. G2ER-YE9V. */
  userCode: string
  /** the page that approves it, the code already filled in. */
  url: string
  /** seconds between asks. */
  interval: number
  expiresAt: number
}

/** the account a host is linked to, as the host keeps it. */
export interface LinkedAccount {
  relay: string
  userId: string
  email: string
  name: string
  linkedAt: number
}

type Fetch = typeof fetch

async function call(relay: string, path: string, init: RequestInit & { token?: string } = {}, f: Fetch = fetch) {
  const headers = new Headers(init.headers)
  if (init.body !== undefined) headers.set("content-type", "application/json")
  if (init.token) headers.set("authorization", `Bearer ${init.token}`)
  let r: Response
  try {
    r = await f(`${relay}${path}`, { ...init, headers, signal: init.signal ?? AbortSignal.timeout(15_000) })
  } catch (e) {
    throw new ArcoError("relay_unreachable", `Couldn't reach the relay ${relay}: ${(e as Error).message}`)
  }
  const body = (await r.json().catch(() => null)) as Record<string, unknown> | null
  if (r.status === 404 && body?.error === "no_accounts")
    throw new ArcoError("no_accounts", `The relay ${relay} doesn't keep accounts.`)
  return { status: r.status, body: body ?? {} }
}

/** asks the relay for a code the person approves in a browser. */
export async function startSignIn(relay: string, f: Fetch = fetch): Promise<SignInCode> {
  const { status, body } = await call(
    relay,
    "/api/auth/device/code",
    { method: "POST", body: JSON.stringify({ client_id: CLI_CLIENT }) },
    f,
  )
  if (status !== 200 || typeof body.device_code !== "string")
    throw new ArcoError("sign_in_failed", `The relay didn't give a sign-in code (${status}).`)
  const code = String(body.user_code)
  const url = String(body.verification_uri_complete)
  // the page to open is the relay's own: anything else isn't followed.
  if (new URL(url).origin !== new URL(relay).origin)
    throw new ArcoError("sign_in_failed", "The relay's sign-in page isn't on the relay.")
  return {
    deviceCode: body.device_code,
    userCode: code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code,
    url,
    interval: Number(body.interval) || 5,
    expiresAt: Date.now() + (Number(body.expires_in) || 600) * 1000,
  }
}

/** waits for the person to approve the code; the token it gives signs this machine in until it's signed out. */
export async function waitForSignIn(
  relay: string,
  code: SignInCode,
  o: { sleep?: (ms: number) => Promise<unknown>; f?: Fetch } = {},
): Promise<string> {
  const sleep = o.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)))
  let wait = code.interval
  for (;;) {
    await sleep(wait * 1000)
    if (Date.now() > code.expiresAt) throw new ArcoError("sign_in_expired", "The code expired before it was approved.")
    const { body } = await call(
      relay,
      "/api/auth/device/token",
      {
        method: "POST",
        body: JSON.stringify({
          grant_type: "urn:ietf:params:oauth:grant-type:device_code",
          device_code: code.deviceCode,
          client_id: CLI_CLIENT,
        }),
      },
      o.f,
    )
    if (typeof body.access_token === "string") return body.access_token
    if (body.error === "authorization_pending") continue
    if (body.error === "slow_down") {
      wait += 5
      continue
    }
    if (body.error === "access_denied") throw new ArcoError("sign_in_denied", "The code was denied in the browser.")
    if (body.error === "expired_token")
      throw new ArcoError("sign_in_expired", "The code expired before it was approved.")
    throw new ArcoError("sign_in_failed", `The relay refused the sign-in: ${String(body.error ?? "unknown")}.`)
  }
}

/** who a token signs in. */
export async function accountOf(relay: string, token: string, f: Fetch = fetch) {
  const { status, body } = await call(relay, "/api/account", { token }, f)
  const user = body.user as { id?: unknown; email?: unknown; name?: unknown } | undefined
  if (status !== 200 || typeof user?.id !== "string")
    throw new ArcoError("signed_out", "The sign-in didn't take: run arco connect again.")
  return { id: user.id, email: String(user.email ?? ""), name: String(user.name ?? "") }
}

/** links this host to the token's account, signing with the host's identity key. */
export async function linkHost(
  relay: string,
  token: string,
  host: { hostId: string; label: string; userId: string; key: { privateKey: CryptoKey; publicJwk: PublicJwk } },
  f: Fetch = fetch,
): Promise<{ used: number; limit: number | null }> {
  const at = new Date().toISOString()
  const sig = await sign(host.key.privateKey, linkText(relay, host.userId, host.hostId, at))
  const { status, body } = await call(
    relay,
    "/api/hosts",
    {
      method: "POST",
      token,
      body: JSON.stringify({ hostId: host.hostId, hostKey: host.key.publicJwk, label: host.label, at, sig }),
    },
    f,
  )
  if (status === 403 && body.error === "host_limit")
    throw new ArcoError(
      "host_limit",
      `${String(body.message)} Remove one on the relay's account page.`,
      `${new URL(relay).origin}/settings`,
    )
  if (status !== 200)
    throw new ArcoError("link_failed", `The relay didn't link this host: ${String(body.message ?? status)}`)
  return { used: Number(body.used), limit: body.limit === null ? null : Number(body.limit) }
}

/** this host leaves its account, signing for itself; whether the relay had it linked. */
export async function unlinkHost(
  relay: string,
  host: { hostId: string; key: { privateKey: CryptoKey; publicJwk: PublicJwk } },
  f: Fetch = fetch,
): Promise<boolean> {
  const at = new Date().toISOString()
  const sig = await sign(host.key.privateKey, unlinkText(relay, host.hostId, at))
  const { status, body } = await call(
    relay,
    "/api/hosts/unlink",
    { method: "POST", body: JSON.stringify({ hostId: host.hostId, hostKey: host.key.publicJwk, at, sig }) },
    f,
  )
  if (status !== 200)
    throw new ArcoError("unlink_failed", `The relay didn't let this host go: ${String(body.message ?? status)}`)
  return body.unlinked === true
}

/** one of the account's phones, as a linked host learns it: its key and secret for notices, and what it wants. */
export interface PushTarget {
  id: string
  p256dh: string
  auth: string
  notify: string[]
}

type HostKeyed = { hostId: string; key: { privateKey: CryptoKey; publicJwk: PublicJwk } }

/** the phones of the account this host is linked to, asked with the host's signature. */
export async function pushTargets(relay: string, host: HostKeyed, f: Fetch = fetch): Promise<PushTarget[]> {
  const at = new Date().toISOString()
  const sig = await sign(host.key.privateKey, pushTargetsText(relay, host.hostId, at))
  const { status, body } = await call(
    relay,
    "/api/push/targets",
    { method: "POST", body: JSON.stringify({ hostId: host.hostId, hostKey: host.key.publicJwk, at, sig }) },
    f,
  )
  if (status !== 200)
    throw new ArcoError("push_failed", `The relay didn't say which phones: ${String(body.message ?? status)}`)
  return Array.isArray(body.devices) ? (body.devices as PushTarget[]) : []
}

/** a notice sealed for one phone (encryptPayload), to send through the relay. */
export interface SealedNotice {
  device: string
  sealed: string
  urgent: boolean
  tag: string | null
}

/** hands sealed notices to the relay, signed over exactly what's sent; says which phones are gone. */
export async function pushSend(
  relay: string,
  host: HostKeyed,
  messages: SealedNotice[],
  f: Fetch = fetch,
): Promise<{ sent: number; gone: string[]; failed: { device: string; error: string }[] }> {
  const at = new Date().toISOString()
  const raw = JSON.stringify(messages)
  const sig = await sign(host.key.privateKey, pushSendText(relay, host.hostId, at, await sha256(raw)))
  const { status, body } = await call(
    relay,
    "/api/push/send",
    {
      method: "POST",
      body: JSON.stringify({ hostId: host.hostId, hostKey: host.key.publicJwk, at, sig, messages: raw }),
    },
    f,
  )
  if (status !== 200)
    throw new ArcoError("push_failed", `The relay didn't take the notices: ${String(body.message ?? status)}`)
  return {
    sent: Number(body.sent) || 0,
    gone: Array.isArray(body.gone) ? (body.gone as string[]) : [],
    failed: Array.isArray(body.failed) ? (body.failed as { device: string; error: string }[]) : [],
  }
}

/** ends the token's session on the relay; done once the host is linked, so nothing here can act as the account. */
export async function signOut(relay: string, token: string, f: Fetch = fetch): Promise<void> {
  await call(relay, "/api/auth/sign-out", { method: "POST", token, body: "{}" }, f).catch(() => {})
}

/** a host asking an account it isn't signed in to to take it: what its owner checks, and where they approve it. */
export interface HostRequest {
  requestId: string
  code: string
  expiresAt: string
  /** seconds between asks while it waits. */
  interval: number
  approveUrl: string
}

/** asks the account with this email to take this host (arco connect --for), signing with the host's key. */
export async function requestHost(
  relay: string,
  email: string,
  host: { hostId: string; label: string; key: { privateKey: CryptoKey; publicJwk: PublicJwk } },
  f: Fetch = fetch,
): Promise<HostRequest> {
  const at = new Date().toISOString()
  const sig = await sign(host.key.privateKey, requestText(relay, email, host.hostId, at))
  const { status, body } = await call(
    relay,
    "/api/host-requests",
    {
      method: "POST",
      body: JSON.stringify({ email, hostId: host.hostId, hostKey: host.key.publicJwk, label: host.label, at, sig }),
    },
    f,
  )
  if (status === 429) throw new ArcoError("too_many_requests", "The relay has had too many requests: try again later.")
  if (status !== 202 || typeof body.requestId !== "string")
    throw new ArcoError("request_failed", `The relay didn't take the request: ${String(body.message ?? status)}`)
  const approveUrl = String(body.approveUrl ?? relay)
  return {
    requestId: body.requestId,
    code: String(body.code),
    expiresAt: String(body.expiresAt),
    interval: Number(body.interval) || 3,
    // the page to approve it on is the relay's own: anything else isn't shown.
    approveUrl: new URL(approveUrl).origin === new URL(relay).origin ? approveUrl : relay,
  }
}

export type HostRequestStatus =
  | { status: "pending" | "rejected" }
  | { status: "approved"; hostId: string; account: { userId: string; email: string; name: string } }

/** where a host's request stands; it ran out (or never was) is an error. */
export async function hostRequestStatus(
  relay: string,
  requestId: string,
  f: Fetch = fetch,
): Promise<HostRequestStatus> {
  const { status, body } = await call(relay, `/api/host-requests/${encodeURIComponent(requestId)}`, {}, f)
  if (status === 404) throw new ArcoError("request_expired", "The request ran out before it was answered.")
  if (status !== 200) throw new ArcoError("request_failed", `The relay didn't say: ${String(body.message ?? status)}`)
  if (body.status === "approved") {
    const a = body.account as { userId?: unknown; email?: unknown; name?: unknown } | undefined
    if (typeof a?.userId !== "string") throw new ArcoError("request_failed", "The relay's answer named no account.")
    return {
      status: "approved",
      hostId: String(body.hostId),
      account: { userId: a.userId, email: String(a.email ?? ""), name: String(a.name ?? "") },
    }
  }
  return { status: body.status === "rejected" ? "rejected" : "pending" }
}

/** a host stops asking. */
export async function cancelHostRequest(relay: string, requestId: string, f: Fetch = fetch): Promise<void> {
  await call(relay, `/api/host-requests/${encodeURIComponent(requestId)}`, { method: "DELETE" }, f).catch(() => {})
}
