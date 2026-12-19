/**
 * handing a sealed notice to a phone's push service: Apple's (APNs) for iOS, Google's (FCM) for Android. what's
 * handed over is the notice the host encrypted for that phone, which neither the relay nor the push service can
 * read, with a plain line in its place that the app replaces once it has opened it.
 *
 * the credentials are the app's publisher's (a relay of your own has none, and pushes nothing): an APNs key (.p8)
 * signs a token for Apple, a Firebase service account signs one for Google. both tokens are kept until near their
 * end. a phone the service says is gone (uninstalled, signed out) is reported so the relay can drop it.
 */

/** one phone, as delivery needs it. */
export interface PushTo {
  platform: string
  token: string
  /** an iOS development build: Apple's sandbox. */
  sandbox: boolean
}

export interface PushNote {
  /** the notice, encrypted for this phone alone (RFC 8291 aes128gcm), base64url. */
  sealed: string
  /** something needs a person (an approval, a question), rather than news (a turn finished). */
  urgent: boolean
  /** a later notice with the same tag replaces this one. */
  tag: string | null
}

export type Delivery = { ok: true } | { gone: true } | { error: string }

export interface Pusher {
  /** whether a platform's phones can be reached at all (its credentials are set). */
  reaches(platform: string): boolean
  deliver(to: PushTo, note: PushNote): Promise<Delivery>
}

export interface PushConfig {
  apns?: {
    teamId: string
    keyId: string
    /** the .p8 key's text (PEM). */
    key: string
    /** the app's bundle id. */
    topic: string
  } | null
  /** the Firebase service account's JSON (project_id, client_email, private_key). */
  fcm?: { projectId: string; clientEmail: string; privateKey: string } | null
  /** tests: what would be handed over, instead of handing it over; the answer is what the service would say. */
  capture?: (to: PushTo, note: PushNote) => Delivery | undefined
}

/** what a phone shows until the app opens the notice: nothing of what it says. */
export const PLACEHOLDER = { title: "arco", urgent: "An agent needs you", news: "An agent has news" }

const enc = new TextEncoder()
const b64url = (b: ArrayBuffer | Uint8Array) =>
  Buffer.from(b instanceof Uint8Array ? b : new Uint8Array(b)).toString("base64url")
const pemBody = (pem: string) =>
  new Uint8Array(Buffer.from(pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, ""), "base64"))

/** a JWT signed with a key from a PEM (PKCS #8): ES256 for Apple, RS256 for Google. */
async function jwt(alg: "ES256" | "RS256", pem: string, header: object, claims: object): Promise<string> {
  const algo =
    alg === "ES256"
      ? { import: { name: "ECDSA", namedCurve: "P-256" }, sign: { name: "ECDSA", hash: "SHA-256" } }
      : { import: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, sign: { name: "RSASSA-PKCS1-v1_5" } }
  const key = await crypto.subtle.importKey("pkcs8", pemBody(pem), algo.import, false, ["sign"])
  const head = `${b64url(enc.encode(JSON.stringify({ alg, typ: "JWT", ...header })))}.${b64url(enc.encode(JSON.stringify(claims)))}`
  return `${head}.${b64url(await crypto.subtle.sign(algo.sign, key, enc.encode(head)))}`
}

/** a token kept until a minute before it runs out, made again by one caller at a time. */
function cached(make: () => Promise<{ token: string; expiresAt: number }>) {
  let kept: { token: string; expiresAt: number } | null = null
  let making: Promise<{ token: string; expiresAt: number }> | null = null
  return async () => {
    if (kept && kept.expiresAt - 60_000 > Date.now()) return kept.token
    making ??= make().finally(() => {
      making = null
    })
    kept = await making
    return kept.token
  }
}

function apns(c: NonNullable<PushConfig["apns"]>) {
  // Apple takes a token for up to an hour, and asks that it not be made more often than every twenty minutes.
  const token = cached(async () => ({
    token: await jwt("ES256", c.key, { kid: c.keyId }, { iss: c.teamId, iat: Math.floor(Date.now() / 1000) }),
    expiresAt: Date.now() + 50 * 60_000,
  }))
  return async (to: PushTo, note: PushNote): Promise<Delivery> => {
    const host = to.sandbox ? "https://api.sandbox.push.apple.com" : "https://api.push.apple.com"
    const headers: Record<string, string> = {
      authorization: `bearer ${await token()}`,
      "apns-topic": c.topic,
      "apns-push-type": "alert",
      "apns-priority": note.urgent ? "10" : "5",
      "content-type": "application/json",
    }
    if (note.tag) headers["apns-collapse-id"] = note.tag.slice(0, 64)
    const body = {
      // the app's notification service extension opens e and puts what it says in place of the alert.
      aps: {
        alert: { title: PLACEHOLDER.title, body: note.urgent ? PLACEHOLDER.urgent : PLACEHOLDER.news },
        "mutable-content": 1,
        sound: note.urgent ? "default" : undefined,
        "thread-id": note.tag ?? undefined,
      },
      e: note.sealed,
    }
    const r = await fetch(`${host}/3/device/${encodeURIComponent(to.token)}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    })
    if (r.ok) return { ok: true }
    const reason = String(((await r.json().catch(() => ({}))) as { reason?: string }).reason ?? r.statusText)
    if (r.status === 410 || reason === "BadDeviceToken" || reason === "Unregistered") return { gone: true }
    return { error: `APNs ${r.status} ${reason}` }
  }
}

function fcm(c: NonNullable<PushConfig["fcm"]>) {
  const token = cached(async () => {
    const now = Math.floor(Date.now() / 1000)
    const assertion = await jwt(
      "RS256",
      c.privateKey,
      {},
      {
        iss: c.clientEmail,
        scope: "https://www.googleapis.com/auth/firebase.messaging",
        aud: "https://oauth2.googleapis.com/token",
        iat: now,
        exp: now + 3600,
      },
    )
    const r = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
    })
    const b = (await r.json().catch(() => ({}))) as { access_token?: string; expires_in?: number }
    if (!r.ok || !b.access_token) throw new Error(`Google sign-in for FCM failed (${r.status})`)
    return { token: b.access_token, expiresAt: Date.now() + (b.expires_in ?? 3600) * 1000 }
  })
  return async (to: PushTo, note: PushNote): Promise<Delivery> => {
    const message = {
      token: to.token,
      // a data message: the app opens e and shows what it says; nothing is shown before it has.
      data: { e: note.sealed, u: note.urgent ? "1" : "0", ...(note.tag ? { t: note.tag } : {}) },
      android: {
        priority: note.urgent ? "high" : "normal",
        ...(note.tag ? { collapse_key: note.tag.slice(0, 64) } : {}),
      },
    }
    const r = await fetch(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(c.projectId)}/messages:send`, {
      method: "POST",
      headers: { authorization: `Bearer ${await token()}`, "content-type": "application/json" },
      body: JSON.stringify({ message }),
    })
    if (r.ok) return { ok: true }
    const b = (await r.json().catch(() => ({}))) as {
      error?: { status?: string; message?: string; details?: { errorCode?: string }[] }
    }
    const code = b.error?.details?.find((d) => d.errorCode)?.errorCode ?? b.error?.status ?? ""
    if (r.status === 404 || code === "UNREGISTERED") return { gone: true }
    return { error: `FCM ${r.status} ${code || b.error?.message || r.statusText}` }
  }
}

export function makePusher(c: PushConfig | null | undefined): Pusher {
  const ios = c?.apns ? apns(c.apns) : null
  const android = c?.fcm ? fcm(c.fcm) : null
  return {
    reaches: (platform) =>
      Boolean(c?.capture) || (platform === "ios" ? Boolean(ios) : platform === "android" && Boolean(android)),
    async deliver(to, note) {
      if (c?.capture) return c.capture(to, note) ?? { ok: true }
      const send = to.platform === "ios" ? ios : to.platform === "android" ? android : null
      if (!send) return { error: `This relay can't reach ${to.platform} phones.` }
      try {
        return await send(to, note)
      } catch (e) {
        return { error: (e as Error).message || String(e) }
      }
    },
  }
}

/** the Firebase service account's JSON, as its console gives it, in the shape makePusher takes. */
export function fcmFrom(json: string | undefined): PushConfig["fcm"] {
  if (!json) return null
  try {
    const a = JSON.parse(json) as { project_id?: string; client_email?: string; private_key?: string }
    return a.project_id && a.client_email && a.private_key
      ? { projectId: a.project_id, clientEmail: a.client_email, privateKey: a.private_key }
      : null
  } catch {
    return null
  }
}

/** the credentials as a relay's environment gives them (APNS_*, FCM_SERVICE_ACCOUNT); none set, none used. */
export function pushFromEnv(env: Record<string, string | undefined>): PushConfig {
  const { APNS_TEAM_ID: teamId, APNS_KEY_ID: keyId, APNS_KEY: key, APNS_TOPIC: topic } = env
  return {
    apns: teamId && keyId && key && topic ? { teamId, keyId, key, topic } : null,
    fcm: fcmFrom(env.FCM_SERVICE_ACCOUNT),
  }
}
