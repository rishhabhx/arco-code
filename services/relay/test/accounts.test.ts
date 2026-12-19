/**
 * accounts on the relay: signed out and in, a plan only the relay sets, arco's CLI signing in with a code approved in
 * a browser, and tables that match what the accounts' setup needs.
 */
import { Database } from "bun:sqlite"
import { afterAll, expect, test } from "bun:test"
import { getMigrations } from "better-auth/db/migration"
import type { TestHelpers } from "better-auth/plugins"
import { migrate } from "../src/accounts/migrate.ts"
import { authOptions, CLI_CLIENT } from "../src/accounts/options.ts"
import { startRelay } from "../src/bun.ts"

const relay = startRelay({ port: 0, accounts: { test: true } })
const plain = startRelay({ port: 0 })
afterAll(() => {
  relay.stop()
  plain.stop()
})

const helpers = async () => ((await relay.auth!.$context) as unknown as { test: TestHelpers }).test

async function signedIn(email: string) {
  const t = await helpers()
  const user = await t.saveUser(t.createUser({ email, name: "Ada" }))
  const headers = await t.getAuthHeaders({ userId: user.id })
  // a browser on the relay's page sends where it's from with every change.
  headers.set("origin", relay.url)
  return { user, headers }
}

const api = (path: string, init?: RequestInit) => fetch(`${relay.url}${path}`, init)
const post = (path: string, body: unknown, headers?: Headers) => {
  const h = new Headers(headers)
  h.set("content-type", "application/json")
  return api(path, { method: "POST", headers: h, body: JSON.stringify(body) })
}

test("a relay with accounts says so; one without turns account paths away", async () => {
  // no GitHub app set up here: a passkey is the only way in it names.
  expect(await (await fetch(`${relay.url}/health`)).json()).toMatchObject({ accounts: true, signIn: ["passkey"] })
  expect(await (await fetch(`${plain.url}/health`)).json()).toMatchObject({ accounts: false, signIn: [] })
  const r = await fetch(`${plain.url}/api/account`)
  expect(r.status).toBe(404)
  expect(await r.json()).toEqual({ error: "no_accounts" })
})

test("the account is the signed-in person's, on the free plan; signed out, there is none", async () => {
  const out = await api("/api/account")
  expect(out.status).toBe(401)
  expect(await out.json()).toMatchObject({ error: "signed_out" })

  const { user, headers } = await signedIn("ada@example.com")
  const r = await api("/api/account", { headers })
  expect(r.status).toBe(200)
  expect(await r.json()).toEqual({
    user: { id: user.id, name: "Ada", email: "ada@example.com", image: null, plan: "free" },
    hosts: { used: 0, limit: 3 },
  })
})

test("no one picks their own plan", async () => {
  const { headers } = await signedIn("grace@example.com")
  await post("/api/auth/update-user", { name: "Grace", plan: "pro" }, headers)
  const me = await (await api("/api/account", { headers })).json()
  expect(me.user.plan).toBe("free")
})

test("arco's CLI signs in with a code approved in a browser, then uses the account with what it was given", async () => {
  // anything but arco's CLI is refused a code.
  expect((await post("/api/auth/device/code", { client_id: "someone-else" })).status).toBe(400)

  const newCode = async () => (await post("/api/auth/device/code", { client_id: CLI_CLIENT })).json()
  // the CLI asks every five seconds; any sooner is told to slow down.
  const poll = (code: { device_code: string }) =>
    post("/api/auth/device/token", {
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: code.device_code,
      client_id: CLI_CLIENT,
    }).then((r) => r.json())
  expect((await poll(await newCode())).error).toBe("authorization_pending")

  // the person, signed in on the relay's page, looks at the code and approves it.
  const code = await newCode()
  expect(code.verification_uri_complete).toBe(`${relay.url}/device?user_code=${code.user_code}`)
  const { user, headers } = await signedIn("linus@example.com")
  expect((await api(`/api/auth/device?user_code=${code.user_code}`, { headers })).status).toBe(200)
  expect((await post("/api/auth/device/approve", { userCode: code.user_code }, headers)).status).toBe(200)

  const token = await poll(code)
  expect(token.token_type).toBe("Bearer")
  const me = await (await api("/api/account", { headers: { authorization: `Bearer ${token.access_token}` } })).json()
  expect(me.user.id).toBe(user.id)
})

test("the migrations make exactly the tables the accounts' setup needs", async () => {
  const db = new Database(":memory:")
  migrate(db)
  const m = await getMigrations(authOptions(db, { baseURL: "http://127.0.0.1", secret: "s".repeat(32) }))
  expect(m.toBeCreated).toEqual([])
  expect(m.toBeAdded).toEqual([])
  // run again, nothing is run twice.
  expect(migrate(db)).toEqual([])
})
