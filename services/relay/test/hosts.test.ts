/**
 * hosts on an account: a host links itself by signing with its identity key, shows connected while it holds its
 * room, counts against its plan's cap, belongs to one account at a time, and leaves by the account or by itself.
 */
import { afterAll, expect, test } from "bun:test"
import type { TestHelpers } from "better-auth/plugins"
import { exportPublic, newKeyPair, sign, thumbprint } from "../../../packages/core/src/remote/keys.ts"
import { RelayLink } from "../../../packages/core/src/remote/relay.ts"
import { linkText, unlinkText } from "../../../packages/core/src/remote/relay-wire.ts"
import { startRelay } from "../src/bun.ts"

const relay = startRelay({ port: 0, accounts: { test: true, planHosts: { free: 2 } } })
afterAll(() => relay.stop())

async function person(email: string) {
  const t = ((await relay.auth!.$context) as unknown as { test: TestHelpers }).test
  const user = await t.saveUser(t.createUser({ email }))
  const { token } = await t.login({ userId: user.id })
  return { user, auth: { authorization: `Bearer ${token}` } }
}

async function newHost(id: string) {
  const pair = await newKeyPair(false)
  return { id, key: { privateKey: pair.privateKey, publicJwk: await exportPublic(pair.publicKey) } }
}
type Host = Awaited<ReturnType<typeof newHost>>

async function linkBody(host: Host, userId: string, label = host.id, at = new Date().toISOString()) {
  return {
    hostId: host.id,
    hostKey: host.key.publicJwk,
    label,
    at,
    sig: await sign(host.key.privateKey, linkText(relay.url, userId, host.id, at)),
  }
}

const call = (path: string, init: { method?: string; headers?: Record<string, string>; body?: unknown } = {}) =>
  fetch(`${relay.url}${path}`, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json", ...init.headers },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })

test("a host links itself with its key's signature, and shows connected while it holds its room", async () => {
  const ada = await person("ada@hosts.dev")
  const laptop = await newHost("h_laptop01")
  const r = await call("/api/hosts", {
    method: "POST",
    headers: ada.auth,
    body: await linkBody(laptop, ada.user.id, "Ada's laptop"),
  })
  expect(r.status).toBe(200)
  expect(await r.json()).toMatchObject({ hostId: "h_laptop01", label: "Ada's laptop", used: 1, limit: 2 })

  const list = async () => (await (await call("/api/hosts", { headers: ada.auth })).json()).hosts
  expect(await list()).toMatchObject([{ hostId: "h_laptop01", label: "Ada's laptop", online: false }])
  expect((await list())[0].room).toBe(await thumbprint(laptop.key.publicJwk))

  // the host connects to the relay with the same key: its room is taken, and it shows connected.
  const link = new RelayLink(relay.url, {
    identity: async () => laptop.key,
    log: () => {},
  } as unknown as ConstructorParameters<typeof RelayLink>[1])
  link.start()
  try {
    await link.ready(3000)
    expect(await list()).toMatchObject([{ hostId: "h_laptop01", online: true }])
  } finally {
    link.stop()
  }
  expect((await (await call("/api/account", { headers: ada.auth })).json()).hosts).toEqual({ used: 1, limit: 2 })
})

test("a signature that isn't the host's, is for another account, or is old links nothing", async () => {
  const bob = await person("bob@hosts.dev")
  const host = await newHost("h_desktop1")
  const other = await newHost("h_desktop1")
  const forged = { ...(await linkBody(other, bob.user.id)), hostKey: host.key.publicJwk }
  expect((await call("/api/hosts", { method: "POST", headers: bob.auth, body: forged })).status).toBe(403)
  const forSomeoneElse = await linkBody(host, "someone-else")
  expect((await call("/api/hosts", { method: "POST", headers: bob.auth, body: forSomeoneElse })).status).toBe(403)
  const old = await linkBody(host, bob.user.id, "old", new Date(Date.now() - 10 * 60_000).toISOString())
  const stale = await call("/api/hosts", { method: "POST", headers: bob.auth, body: old })
  expect(stale.status).toBe(400)
  expect((await stale.json()).error).toBe("stale_proof")
  expect((await (await call("/api/hosts", { headers: bob.auth })).json()).hosts).toEqual([])
})

test("an account links as many hosts as its plan allows; one linked again doesn't count twice", async () => {
  const cy = await person("cy@hosts.dev")
  const hosts = await Promise.all(["h_one00001", "h_two00002", "h_three003"].map(newHost))
  for (const h of hosts.slice(0, 2))
    expect(
      (await call("/api/hosts", { method: "POST", headers: cy.auth, body: await linkBody(h, cy.user.id) })).status,
    ).toBe(200)
  const full = await call("/api/hosts", {
    method: "POST",
    headers: cy.auth,
    body: await linkBody(hosts[2]!, cy.user.id),
  })
  expect(full.status).toBe(403)
  expect(await full.json()).toMatchObject({ error: "host_limit", used: 2, limit: 2 })
  // renamed, the same host is the same link.
  const again = await call("/api/hosts", {
    method: "POST",
    headers: cy.auth,
    body: await linkBody(hosts[0]!, cy.user.id, "renamed"),
  })
  expect(await again.json()).toMatchObject({ label: "renamed", used: 2 })

  // a cap of the account's own, set by the relay, replaces the plan's.
  await (await relay.auth!.$context).adapter.update({
    model: "user",
    where: [{ field: "id", value: cy.user.id }],
    update: { hostLimit: 3 },
  })
  expect(
    (await call("/api/hosts", { method: "POST", headers: cy.auth, body: await linkBody(hosts[2]!, cy.user.id) }))
      .status,
  ).toBe(200)
})

test("a host belongs to the account it last linked to", async () => {
  const dee = await person("dee@hosts.dev")
  const eve = await person("eve@hosts.dev")
  const shared = await newHost("h_shared01")
  await call("/api/hosts", { method: "POST", headers: dee.auth, body: await linkBody(shared, dee.user.id) })
  await call("/api/hosts", { method: "POST", headers: eve.auth, body: await linkBody(shared, eve.user.id) })
  expect((await (await call("/api/hosts", { headers: dee.auth })).json()).hosts).toEqual([])
  expect((await (await call("/api/hosts", { headers: eve.auth })).json()).hosts).toHaveLength(1)
})

test("the account lets a host go, or the host leaves by itself", async () => {
  const fay = await person("fay@hosts.dev")
  const a = await newHost("h_leaves01")
  const b = await newHost("h_leaves02")
  for (const h of [a, b])
    await call("/api/hosts", { method: "POST", headers: fay.auth, body: await linkBody(h, fay.user.id) })

  expect((await call("/api/hosts/h_leaves01", { method: "DELETE", headers: fay.auth })).status).toBe(200)
  expect((await call("/api/hosts/h_leaves01", { method: "DELETE", headers: fay.auth })).status).toBe(404)

  // the host's own signature is all leaving takes; someone else's key leaves nothing.
  const at = new Date().toISOString()
  const stranger = await newHost("h_leaves02")
  const wrong = {
    hostId: b.id,
    hostKey: stranger.key.publicJwk,
    at,
    sig: await sign(stranger.key.privateKey, unlinkText(relay.url, b.id, at)),
  }
  expect(await (await call("/api/hosts/unlink", { method: "POST", body: wrong })).json()).toMatchObject({
    unlinked: false,
  })
  const own = {
    hostId: b.id,
    hostKey: b.key.publicJwk,
    at,
    sig: await sign(b.key.privateKey, unlinkText(relay.url, b.id, at)),
  }
  expect(await (await call("/api/hosts/unlink", { method: "POST", body: own })).json()).toMatchObject({
    unlinked: true,
  })
  expect((await (await call("/api/hosts", { headers: fay.auth })).json()).hosts).toEqual([])
})

test("a change signed in by cookie has to come from the relay's own page", async () => {
  const t = ((await relay.auth!.$context) as unknown as { test: TestHelpers }).test
  const user = await t.saveUser(t.createUser({ email: "gus@hosts.dev" }))
  const cookie = (await t.getAuthHeaders({ userId: user.id })).get("cookie")!
  const host = await newHost("h_cookie01")
  const body = await linkBody(host, user.id)
  const elsewhere = await call("/api/hosts", {
    method: "POST",
    headers: { cookie, origin: "https://evil.example" },
    body,
  })
  expect(elsewhere.status).toBe(403)
  expect((await call("/api/hosts", { method: "POST", headers: { cookie }, body })).status).toBe(403)
  expect((await call("/api/hosts", { method: "POST", headers: { cookie, origin: relay.url }, body })).status).toBe(200)
})
