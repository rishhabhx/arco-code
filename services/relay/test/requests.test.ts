/**
 * a host asking an account it isn't signed in to to take it: signed with its key, seen only by the owner of the
 * (verified) email with the code the host shows, approved into a link or rejected, and counted so no one floods an
 * owner with requests.
 */
import { afterAll, expect, test } from "bun:test"
import type { TestHelpers } from "better-auth/plugins"
import { exportPublic, newKeyPair, sign, thumbprint } from "../../../packages/core/src/remote/keys.ts"
import { requestText } from "../../../packages/core/src/remote/relay-wire.ts"
import { REQUEST_RULE } from "../src/accounts/requests.ts"
import { startRelay } from "../src/bun.ts"

// each request says which address it's from, so the tests' counts don't run into each other.
const relay = startRelay({ port: 0, accounts: { test: true, planHosts: { free: 1 }, ipHeader: "x-test-ip" } })
afterAll(() => relay.stop())

let addresses = 0
const anAddress = () => `10.0.0.${++addresses}`

async function person(email: string, emailVerified = true) {
  const t = ((await relay.auth!.$context) as unknown as { test: TestHelpers }).test
  const user = await t.saveUser(t.createUser({ email, emailVerified }))
  const { token } = await t.login({ userId: user.id })
  return { user, auth: { authorization: `Bearer ${token}` } }
}

async function newHost(id: string) {
  const pair = await newKeyPair(false)
  return { id, key: { privateKey: pair.privateKey, publicJwk: await exportPublic(pair.publicKey) } }
}
type Host = Awaited<ReturnType<typeof newHost>>

const call = (path: string, init: { method?: string; headers?: Record<string, string>; body?: unknown } = {}) =>
  fetch(`${relay.url}${path}`, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json", "x-test-ip": anAddress(), ...init.headers },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })

async function askFor(host: Host, email: string, o: { signedFor?: string; at?: string; ip?: string } = {}) {
  const at = o.at ?? new Date().toISOString()
  const sig = await sign(host.key.privateKey, requestText(relay.url, o.signedFor ?? email, host.id, at))
  return call("/api/host-requests", {
    method: "POST",
    headers: o.ip ? { "x-test-ip": o.ip } : {},
    body: { email, hostId: host.id, hostKey: host.key.publicJwk, label: host.id, at, sig },
  })
}

const pendingFor = async (who: { auth: Record<string, string> }) =>
  (await (await call("/api/host-requests", { headers: who.auth })).json()).requests

test("a host asks an account by email; its owner sees it with the code, approves it, and the host is linked", async () => {
  const ada = await person("ada@requests.dev")
  const host = await newHost("h_server01")
  const r = await askFor(host, "Ada@Requests.dev")
  expect(r.status).toBe(202)
  const asked = await r.json()
  expect(asked).toMatchObject({ code: expect.stringMatching(/^\d{3}-\d{3}$/), interval: 3 })
  expect(asked.approveUrl).toBe(`${relay.url}/account`)

  // the host asks where it stands: waiting.
  const status = async () => (await call(`/api/host-requests/${asked.requestId}`)).json()
  expect((await status()).status).toBe("pending")

  // the owner sees it, with the code the host shows; no one else does.
  expect(await pendingFor(ada)).toMatchObject([{ id: asked.requestId, hostId: "h_server01", code: asked.code }])
  expect(await pendingFor(await person("bob@requests.dev"))).toEqual([])

  const ok = await call(`/api/host-requests/${asked.requestId}/approve`, { method: "POST", headers: ada.auth })
  expect(await ok.json()).toMatchObject({ status: "approved", hostId: "h_server01", used: 1, limit: 1 })
  const hosts = await (await call("/api/hosts", { headers: ada.auth })).json()
  expect(hosts.hosts).toMatchObject([{ hostId: "h_server01", room: await thumbprint(host.key.publicJwk) }])
  expect(await status()).toEqual({
    status: "approved",
    hostId: "h_server01",
    label: "h_server01",
    account: { userId: ada.user.id, email: "ada@requests.dev", name: expect.any(String) },
  })
  expect(await pendingFor(ada)).toEqual([])
})

test("an account sees requests for its email only once the email is known to be theirs", async () => {
  const hal = await person("hal@requests.dev", false)
  const asked = await (await askFor(await newHost("h_unverif1"), "hal@requests.dev")).json()
  expect(await pendingFor(hal)).toEqual([])
  const no = await call(`/api/host-requests/${asked.requestId}/approve`, { method: "POST", headers: hal.auth })
  expect(no.status).toBe(404)
  await (await relay.auth!.$context).adapter.update({
    model: "user",
    where: [{ field: "id", value: hal.user.id }],
    update: { emailVerified: true },
  })
  expect(await pendingFor(hal)).toMatchObject([{ id: asked.requestId }])
})

test("a request the host didn't sign, signed for another email, or old is refused", async () => {
  const host = await newHost("h_server02")
  const other = await newHost("h_server02")
  const forged = await askFor(other, "cy@requests.dev")
  const body = await forged.json()
  expect(body.requestId).toBeString()
  const swapped = await call("/api/host-requests", {
    method: "POST",
    body: {
      email: "cy@requests.dev",
      hostId: host.id,
      hostKey: host.key.publicJwk,
      at: new Date().toISOString(),
      sig: await sign(
        other.key.privateKey,
        requestText(relay.url, "cy@requests.dev", host.id, new Date().toISOString()),
      ),
    },
  })
  expect(swapped.status).toBe(403)
  expect((await askFor(host, "cy@requests.dev", { signedFor: "someone@else.dev" })).status).toBe(403)
  const old = await askFor(host, "cy@requests.dev", { at: new Date(Date.now() - 10 * 60_000).toISOString() })
  expect(old.status).toBe(400)
})

test("the owner rejects a host, the cap holds, and asking again replaces the last request", async () => {
  const dee = await person("dee@requests.dev")
  const a = await newHost("h_server03")
  const first = await (await askFor(a, "dee@requests.dev")).json()
  const second = await (await askFor(a, "dee@requests.dev")).json()
  // the host asked again: only its newest request is waiting, and the first is gone.
  expect((await pendingFor(dee)).map((r: { id: string }) => r.id)).toEqual([second.requestId])
  expect((await call(`/api/host-requests/${first.requestId}`)).status).toBe(404)

  const no = await call(`/api/host-requests/${second.requestId}/reject`, { method: "POST", headers: dee.auth })
  expect((await no.json()).status).toBe("rejected")
  expect((await (await call(`/api/host-requests/${second.requestId}`)).json()).status).toBe("rejected")

  // at the cap (1 here), another host can't be taken.
  const b = await newHost("h_server04")
  const c = await newHost("h_server05")
  const rb = await (await askFor(b, "dee@requests.dev")).json()
  await call(`/api/host-requests/${rb.requestId}/approve`, { method: "POST", headers: dee.auth })
  const rc = await (await askFor(c, "dee@requests.dev")).json()
  const full = await call(`/api/host-requests/${rc.requestId}/approve`, { method: "POST", headers: dee.auth })
  expect(full.status).toBe(403)
  expect((await full.json()).error).toBe("host_limit")

  // a host gives up on a request still waiting.
  expect(await (await call(`/api/host-requests/${rc.requestId}`, { method: "DELETE" })).json()).toEqual({
    id: rc.requestId,
    cancelled: true,
  })
  expect(await pendingFor(dee)).toEqual([])
})

test("requests are counted by address and by email", async () => {
  const was = REQUEST_RULE.max
  REQUEST_RULE.max = 2
  try {
    const host = await newHost("h_flood001")
    expect((await askFor(host, "eve@requests.dev", { ip: "10.9.9.9" })).status).toBe(202)
    expect((await askFor(host, "fay@requests.dev", { ip: "10.9.9.9" })).status).toBe(202)
    const third = await askFor(host, "gus@requests.dev", { ip: "10.9.9.9" })
    expect(third.status).toBe(429)
    expect(Number(third.headers.get("retry-after"))).toBeGreaterThan(0)
    // the same email from addresses all over still meets its own count.
    expect((await askFor(host, "eve@requests.dev")).status).toBe(202)
    expect((await askFor(host, "eve@requests.dev")).status).toBe(429)
  } finally {
    REQUEST_RULE.max = was
  }
})

test("deleting the account takes its hosts and the requests made for its email with it", async () => {
  const gone = await person("gone@requests.dev")
  const linked = await newHost("h_deleted1")
  const asked = await (await askFor(linked, "gone@requests.dev")).json()
  expect(
    (await call(`/api/host-requests/${asked.requestId}/approve`, { method: "POST", headers: gone.auth })).status,
  ).toBe(200)
  // a second host asks and is still waiting when the account goes.
  expect((await askFor(await newHost("h_waiting1"), "gone@requests.dev")).status).toBe(202)

  const r = await call("/api/auth/delete-user", { method: "POST", headers: gone.auth, body: {} })
  expect(r.status).toBe(200)
  expect((await call("/api/account", { headers: gone.auth })).status).toBe(401)

  const db = (await relay.auth!.$context).adapter
  expect(await db.findMany({ model: "host", where: [{ field: "userId", value: gone.user.id }] })).toEqual([])
  expect(await db.findMany({ model: "hostRequest", where: [{ field: "email", value: "gone@requests.dev" }] })).toEqual(
    [],
  )
})
