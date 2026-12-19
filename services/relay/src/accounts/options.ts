/**
 * accounts on the relay: one Better Auth setup for both relays, on Cloudflare D1 (worker.ts) and on bun:sqlite
 * (bun.ts). people sign in with GitHub (identity and email only: the account never reaches code) or a passkey; arco
 * on a machine without a browser signs in with a code approved in one (the device authorization grant). every
 * account has a plan; everyone is on the free one for now.
 */
import { passkey } from "@better-auth/passkey"
import { type BetterAuthOptions, type BetterAuthPlugin, betterAuth } from "better-auth"
import { bearer, deviceAuthorization, oneTimeToken, testUtils } from "better-auth/plugins"
import type { PushConfig } from "./pushers.ts"

type RateLimitStorage = NonNullable<NonNullable<BetterAuthOptions["rateLimit"]>["customStorage"]>

/** the client id arco's CLI asks for a device code with. */
export const CLI_CLIENT = "arco-cli"

/** how many hosts each plan links; a plan not named links as many as it likes. */
export const PLAN_HOSTS: Record<string, number> = { free: 3 }

/**
 * arco's own tables, beside Better Auth's. a host linked to an account: its id, its identity key (and the room
 * that key names on this relay), and what it calls itself. a host is linked to one account at a time.
 */
const arcoTables = {
  id: "arco",
  schema: {
    host: {
      fields: {
        userId: {
          type: "string",
          required: true,
          references: { model: "user", field: "id", onDelete: "cascade" },
          index: true,
        },
        hostId: { type: "string", required: true },
        hostKey: { type: "string", required: true },
        room: { type: "string", required: true, index: true },
        label: { type: "string", required: true },
        createdAt: { type: "date", required: true },
        updatedAt: { type: "date", required: true },
      },
    },
    // a host asking an account it isn't signed in to to take it (requests.ts): kept until it runs out.
    hostRequest: {
      fields: {
        email: { type: "string", required: true, index: true },
        hostId: { type: "string", required: true },
        hostKey: { type: "string", required: true },
        room: { type: "string", required: true, index: true },
        label: { type: "string", required: true },
        code: { type: "string", required: true },
        status: { type: "string", required: true },
        userId: {
          type: "string",
          required: false,
          references: { model: "user", field: "id", onDelete: "cascade" },
        },
        address: { type: "string", required: false },
        createdAt: { type: "date", required: true },
        expiresAt: { type: "date", required: true, index: true },
        decidedAt: { type: "date", required: false },
      },
    },
    // a phone signed in to the account that gets its machines' notices (push.ts): where its push service reaches it,
    // and its own key, which the notices are encrypted for. the relay never reads a notice.
    pushDevice: {
      fields: {
        userId: {
          type: "string",
          required: true,
          references: { model: "user", field: "id", onDelete: "cascade" },
          index: true,
        },
        // ios or android
        platform: { type: "string", required: true },
        // where the platform's push service reaches this app on this phone
        token: { type: "string", required: true, index: true },
        // an iOS development build, reached through Apple's sandbox
        sandbox: { type: "boolean", required: false },
        // the phone's key and secret for notices (RFC 8291), base64url
        p256dh: { type: "string", required: true },
        auth: { type: "string", required: true },
        label: { type: "string", required: true },
        appVersion: { type: "string", required: false },
        // the kinds of notice it wants, comma-separated (approval, input, failed, finished, …)
        notify: { type: "string", required: true },
        createdAt: { type: "date", required: true },
        updatedAt: { type: "date", required: true },
        lastSentAt: { type: "date", required: false },
        lastError: { type: "string", required: false },
      },
    },
  },
} satisfies BetterAuthPlugin

export interface AccountsConfig {
  /** where the relay is reached: links, cookies and passkeys are made for it. */
  baseURL: string
  secret: string
  github?: { clientId: string; clientSecret: string } | null
  /** other origins whose pages may use the account (a web app served by a host). */
  trustedOrigins?: string[]
  /** headers that carry the client's address (behind Cloudflare: cf-connecting-ip). */
  ipHeaders?: string[]
  /** where sign-in's rate limits are counted (on Cloudflare a Durable Object); in this process when not given. */
  limits?: RateLimitStorage
  /** requests per window, by address and path; Better Auth's (100 a minute, fewer for signing in) when not given. */
  rateLimit?: { window: number; max: number }
  /** hosts per plan (PLAN_HOSTS when not given); null: no cap, as on a relay of your own. */
  planHosts?: Record<string, number> | null
  /** seconds between a CLI's asks while it waits for its code to be approved (5). */
  pollSeconds?: number
  /** how notices reach phones (pushers.ts): the app publisher's credentials; none, and phones get nothing. */
  push?: PushConfig | null
  /** tests sign people in without GitHub. */
  test?: boolean
}

export function authOptions(database: BetterAuthOptions["database"], c: AccountsConfig) {
  return {
    appName: "arco",
    database,
    baseURL: c.baseURL,
    secret: c.secret,
    trustedOrigins: c.trustedOrigins ?? [],
    socialProviders: c.github ? { github: c.github } : {},
    user: {
      additionalFields: {
        // only the relay sets it: not at sign-up, not from a profile, not by the person.
        plan: { type: "string", required: false, defaultValue: "free", input: false },
        // a cap for this account alone, in place of its plan's: set by the relay's operator, never by the person.
        hostLimit: { type: "number", required: false, input: false },
      },
      // a person deletes their own account from a session signed in within the last day (Better Auth's fresh age):
      // older, they sign in again first.
      deleteUser: { enabled: true },
    },
    databaseHooks: {
      user: {
        delete: {
          // the hosts it linked go with it (so do its sessions and sign-ins), and so do requests made for its
          // email that no one decided yet: nothing about the account stays behind.
          after: async (user, ctx) => {
            const db = ctx?.context.adapter
            if (!db) return
            await db.deleteMany({ model: "host", where: [{ field: "userId", value: user.id }] })
            await db.deleteMany({ model: "hostRequest", where: [{ field: "userId", value: user.id }] })
            await db.deleteMany({ model: "hostRequest", where: [{ field: "email", value: user.email.toLowerCase() }] })
            await db.deleteMany({ model: "pushDevice", where: [{ field: "userId", value: user.id }] })
          },
        },
      },
    },
    advanced: {
      // over https the session cookie is Secure (and httpOnly, as always): no page script and no plain connection
      // gets it.
      useSecureCookies: c.baseURL.startsWith("https:"),
      ...(c.ipHeaders ? { ipAddress: { ipAddressHeaders: c.ipHeaders } } : {}),
    },
    // on everywhere but tests, which sign in many times in a row (unless a test sets its own limit).
    rateLimit: {
      enabled: !c.test || Boolean(c.rateLimit),
      window: c.rateLimit?.window ?? 60,
      max: c.rateLimit?.max ?? 100,
      ...(c.limits ? { customStorage: c.limits } : {}),
    },
    // nothing about the relay or the people on it is sent anywhere.
    telemetry: { enabled: false },
    plugins: [
      // a passkey is added once signed in (with GitHub), never as a way to make an account.
      passkey({ rpID: new URL(c.baseURL).hostname, rpName: "arco", origin: new URL(c.baseURL).origin }),
      // only arco's CLI asks for a code, and a code that isn't approved within ten minutes is gone.
      deviceAuthorization({
        verificationUri: "/device",
        validateClient: (id) => id === CLI_CLIENT,
        expiresIn: "10m",
        interval: `${c.pollSeconds ?? 5}s`,
      }),
      bearer(),
      oneTimeToken(),
      arcoTables,
      ...(c.test ? [testUtils()] : []),
    ],
  } satisfies BetterAuthOptions
}

export function makeAuth(database: BetterAuthOptions["database"], c: AccountsConfig) {
  return betterAuth(authOptions(database, c))
}

export type Auth = ReturnType<typeof makeAuth>
