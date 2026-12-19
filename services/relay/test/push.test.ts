/**
 * notices on an account's phones: a phone says where its push service reaches it and gives its key; a host linked
 * to the account, signing with its key, learns the phones and sends each a notice sealed for it; the relay hands
 * those over without reading them, drops a phone the push service says is gone, and refuses what isn't signed.
 */
import { afterAll, expect, test } from "bun:test"
import type { TestHelpers } from "better-auth/plugins"
import { exportPublic, newKeyPair, sha256, sign } from "../../../packages/core/src/remote/keys.ts"
import { linkText, pushSendText, pushTargetsText } from "../../../packages/core/src/remote/relay-wire.ts"
import type { PushNote, PushTo } from "../src/accounts/pushers.ts"
import { startRelay } from "../src/bun.ts"

const handed: { to: PushTo; note: PushNote }[] = []
const goneTokens = new Set<string>()
const relay = startRelay({
  port: 0,
  accounts: {
    test: true,
    push: {
      capture: (to, note) => {
        handed.push({ to, note })
        return goneTokens.has(to.token) ? { gone: true } : undefined
      },
    },
  },
})
afterAll(() => relay.stop())

async function person(email: string) {
  const t = ((await relay.auth!.$context) as unknown as { test: TestHelpers }).test
  const user = await t.saveUser(t.createUser({ email }))
  const { token } = await t.login({ userId: user.id })
  return { user, auth: { authorization: `Bearer ${token}` } }
}

const call = (path: string, init: { method?: string; headers?: Record<string, string>; body?: unknown } = {}) =>
  fetch(`${relay.url}${path}`, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json", ...init.headers },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })

/** a phone's keys for notices, as a push subscription gives them. */
async function phoneKeys() {
  const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ])) as CryptoKeyPair
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))
  return {
    p256dh: Buffer.from(raw).toString("base64url"),
    auth: Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url"),
  }
}

async function linkedHost(owner: { user: { id: string }; auth: Record<string, string> }, id: string) {
  const pair = await newKeyPair(false)
  const host = { id, privateKey: pair.privateKey, publicJwk: await exportPublic(pair.publicKey) }
  const at = new Date().toISOString()
  const r = await call("/api/hosts", {
    method: "POST",
    headers: owner.auth,
    body: {
      hostId: id,
      hostKey: host.publicJwk,
      label: id,
      at,
      sig: await sign(host.privateKey, linkText(relay.url, owner.user.id, id, at)),
    },
  })
  expect(r.status).toBe(200)
  return host
}
type Host = Awaited<ReturnType<typeof linkedHost>>

async function targets(host: Host, at = new Date().toISOString()) {
  return call("/api/push/targets", {
    method: "POST",
    body: {
      hostId: host.id,
      hostKey: host.publicJwk,
      at,
      sig: await sign(host.privateKey, pushTargetsText(relay.url, host.id, at)),
    },
  })
}

async function send(host: Host, messages: unknown[], o: { tamper?: boolean } = {}) {
  const at = new Date().toISOString()
  const raw = JSON.stringify(messages)
  const sig = await sign(host.privateKey, pushSendText(relay.url, host.id, at, await sha256(raw)))
  return call("/api/push/send", {
    method: "POST",
    body: { hostId: host.id, hostKey: host.publicJwk, at, sig, messages: o.tamper ? raw.replace("x", "y") : raw },
  })
}

test("a phone signs up for its account's notices, is listed without its push address, and can leave", async () => {
  const ada = await person("ada@push.dev")
  const keys = await phoneKeys()
  const put = (body: Record<string, unknown>) => call("/api/push/devices", { method: "PUT", headers: ada.auth, body })
  const r = await put({ platform: "ios", token: "apns-token-1", ...keys, label: "Ada's iPhone", appVersion: "1.0" })
  expect(r.status).toBe(201)
  const { device } = await r.json()
  expect(device).toMatchObject({
    platform: "ios",
    label: "Ada's iPhone",
    notify: ["approval", "input", "failed", "finished"],
  })

  // the same push address again is the same phone, updated.
  const again = await put({
    platform: "ios",
    token: "apns-token-1",
    ...keys,
    label: "Ada's iPhone",
    notify: ["approval"],
  })
  expect(again.status).toBe(200)
  const list = await (await call("/api/push/devices", { headers: ada.auth })).json()
  expect(list.devices).toEqual([expect.objectContaining({ id: device.id, notify: ["approval"] })])
  expect(JSON.stringify(list)).not.toContain("apns-token-1")
  expect(JSON.stringify(list)).not.toContain(keys.auth)
  expect(list.reaches).toEqual(["ios", "android"])

  // a key that isn't one, or a platform there isn't, is refused.
  expect((await put({ platform: "ios", token: "t2", p256dh: "abc", auth: keys.auth })).status).toBe(400)
  expect((await put({ platform: "palm", token: "t2", ...keys })).status).toBe(400)

  // signed in to another account with the same app, the phone is that account's now.
  const bob = await person("bob@push.dev")
  expect(
    (
      await call("/api/push/devices", {
        method: "PUT",
        headers: bob.auth,
        body: { platform: "ios", token: "apns-token-1", ...keys },
      })
    ).status,
  ).toBe(201)
  expect((await (await call("/api/push/devices", { headers: ada.auth })).json()).devices).toEqual([])

  const bobs = (await (await call("/api/push/devices", { headers: bob.auth })).json()).devices
  // only the phone's own account removes it.
  expect(await (await call(`/api/push/devices/${bobs[0].id}`, { method: "DELETE", headers: ada.auth })).json()).toEqual(
    {
      removed: false,
    },
  )
  expect(await (await call(`/api/push/devices/${bobs[0].id}`, { method: "DELETE", headers: bob.auth })).json()).toEqual(
    {
      removed: true,
    },
  )
})

test("a linked host learns its account's phones and sends each a sealed notice, which the relay hands over", async () => {
  const cy = await person("cy@push.dev")
  const phone = await phoneKeys()
  const { device } = await (
    await call("/api/push/devices", {
      method: "PUT",
      headers: cy.auth,
      body: { platform: "android", token: "fcm-token-cy", ...phone, label: "Cy's Pixel" },
    })
  ).json()
  const host = await linkedHost(cy, "h_cydesk01")

  const t = await targets(host)
  expect(t.status).toBe(200)
  expect((await t.json()).devices).toEqual([
    { id: device.id, p256dh: phone.p256dh, auth: phone.auth, notify: ["approval", "input", "failed", "finished"] },
  ])

  handed.length = 0
  const r = await send(host, [
    { device: device.id, sealed: "c2VhbGVk", urgent: true, tag: "s_1" },
    { device: "someone-elses", sealed: "c2VhbGVk" },
  ])
  expect(r.status).toBe(200)
  expect(await r.json()).toEqual({ sent: 1, gone: ["someone-elses"], failed: [] })
  expect(handed).toEqual([
    {
      to: { platform: "android", token: "fcm-token-cy", sandbox: false },
      note: { sealed: "c2VhbGVk", urgent: true, tag: "s_1" },
    },
  ])
  const listed = (await (await call("/api/push/devices", { headers: cy.auth })).json()).devices
  expect(listed[0].lastSentAt).toEqual(expect.any(String))

  // a phone the push service says is gone is dropped.
  goneTokens.add("fcm-token-cy")
  expect(await (await send(host, [{ device: device.id, sealed: "eA" }])).json()).toEqual({
    sent: 0,
    gone: [device.id],
    failed: [],
  })
  expect((await (await call("/api/push/devices", { headers: cy.auth })).json()).devices).toEqual([])
})

test("what the host didn't sign, a host on no account, and an old signature send nothing", async () => {
  const di = await person("di@push.dev")
  const phone = await phoneKeys()
  const { device } = await (
    await call("/api/push/devices", {
      method: "PUT",
      headers: di.auth,
      body: { platform: "ios", token: "apns-di", ...phone },
    })
  ).json()
  const host = await linkedHost(di, "h_didesk01")
  handed.length = 0

  // the messages changed after signing: the digest doesn't match.
  expect((await send(host, [{ device: device.id, sealed: "xx" }], { tamper: true })).status).toBe(403)
  expect((await targets(host, new Date(Date.now() - 10 * 60_000).toISOString())).status).toBe(400)
  const stranger = { ...host, id: "h_stranger1" }
  expect((await targets(stranger)).status).toBe(404)
  // another host's key, claiming this host's id.
  const other = await newKeyPair(false)
  const forged = { ...host, privateKey: other.privateKey }
  expect((await targets(forged)).status).toBe(403)
  // another account's phone, by its id: nothing reaches it.
  const eve = await person("eve@push.dev")
  const theirs = (
    await (
      await call("/api/push/devices", {
        method: "PUT",
        headers: eve.auth,
        body: { platform: "ios", token: "apns-eve", ...(await phoneKeys()) },
      })
    ).json()
  ).device
  expect(await (await send(host, [{ device: theirs.id, sealed: "eA" }])).json()).toEqual({
    sent: 0,
    gone: [theirs.id],
    failed: [],
  })
  expect(handed).toEqual([])
})
