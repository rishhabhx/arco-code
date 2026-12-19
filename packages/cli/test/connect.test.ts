/**
 * arco connect: the CLI signs in on a relay with a code the person approves in the browser, the daemon links this
 * host to their account with its identity key and signs that sign-in out, the host comes up on the account's list,
 * connected through the relay, and leaves it with arco connect off. a device signed in to the account asks to join
 * the host, waits for a person to approve it here (unless approval is off), then reaches it end to end.
 */
import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, realpathSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { startRelay } from "../../../services/relay/src/bun.ts"
import { Catalog, Connection, memoryStorage, RelayAccount } from "../../client/src/index.ts"
import { exportPublic, newKeyPair, thumbprint } from "../../core/src/remote/keys.ts"
import { removeWhenFree } from "../../core/test/support/cleanup.ts"
import { newReceiver } from "../../core/test/support/push-receiver.ts"
import type { PushNote, PushTo } from "../../../services/relay/src/accounts/pushers.ts"
import { cli, isolatedEnv, MAIN } from "./harness.ts"

const tmp = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), "arco-connect-")))
const notices = path.join(tmp, "notices.jsonl")
const env = isolatedEnv(path.join(tmp, "host"), "connect-host", {
  extra: { ARCO_REMOTE_PORT: "0", ARCO_NO_BROWSER: "1", ARCO_NOTIFY_LOG: notices },
})
const { arco, run } = cli(env, () => tmp)
// what the relay would hand to Apple's or Google's push service, instead of handing it over.
const pushed: { to: PushTo; note: PushNote }[] = []
const relay = startRelay({
  port: 0,
  accounts: { test: true, pollSeconds: 1, push: { capture: (to, note) => void pushed.push({ to, note }) } },
})

afterAll(async () => {
  await run("daemon", "stop")
  relay.stop()
  await Bun.sleep(400)
  await removeWhenFree(tmp)
})

/** the relay's test helpers (Better Auth's), as much of them as this uses. */
interface Helpers {
  createUser(u: { email: string; emailVerified?: boolean }): object
  saveUser(u: object): Promise<{ id: string }>
  getAuthHeaders(o: { userId: string }): Promise<Headers>
  login(o: { userId: string }): Promise<{ token: string }>
}
const helpers = async () => ((await relay.auth!.$context) as unknown as { test: Helpers }).test

/** a client on this host's own socket, as the dashboard is: it may do and see everything. */
async function localClient() {
  const { ArcoClient } = await import("../../core/src/client.ts")
  const was = { home: process.env.ARCO_HOME, socket: process.env.ARCO_SOCKET }
  Object.assign(process.env, { ARCO_HOME: env.ARCO_HOME, ARCO_SOCKET: env.ARCO_SOCKET })
  try {
    return await ArcoClient.connect({ autostart: false, client: "connect-test" })
  } finally {
    for (const [k, v] of [
      ["ARCO_HOME", was.home],
      ["ARCO_SOCKET", was.socket],
    ] as const)
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
  }
}

async function until<T>(fn: () => Promise<T | null | undefined | false>, ms = 8000): Promise<T> {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    const v = await fn()
    if (v) return v
    await Bun.sleep(100)
  }
  throw new Error("timed out")
}

/**
 * arco connect, as a person does it: the CLI prints the page and the code on stderr and waits; signed in on the
 * relay's page, they claim the code and approve it.
 */
async function connectAs(email: string, label: string) {
  const t = await helpers()
  const user = await t.saveUser(t.createUser({ email }))
  const p = Bun.spawn([process.execPath, MAIN, "connect", "--relay", relay.url, "--label", label, "--json"], {
    env,
    cwd: tmp,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  })
  const stdout = new Response(p.stdout).text()
  let said = ""
  const reader = p.stderr.getReader()
  const dec = new TextDecoder()
  const userCode = await until(async () => {
    const { value, done } = await reader.read()
    if (done) throw new Error(`arco connect ended: ${said}`)
    said += dec.decode(value)
    return said.match(/user_code=([A-Z0-9]+)/)?.[1]
  }, 15_000)
  reader.releaseLock()

  const cookie = new Headers(await t.getAuthHeaders({ userId: user.id }))
  cookie.set("origin", relay.url)
  cookie.set("content-type", "application/json")
  expect((await fetch(`${relay.url}/api/auth/device?user_code=${userCode}`, { headers: cookie })).status).toBe(200)
  const approved = await fetch(`${relay.url}/api/auth/device/approve`, {
    method: "POST",
    headers: cookie,
    body: JSON.stringify({ userCode }),
  })
  expect(approved.status).toBe(200)
  expect(await p.exited).toBe(0)
  const { token } = await t.login({ userId: user.id })
  return { user, said, userCode, token, linked: JSON.parse(await stdout) }
}

test("arco connect links this host to the account that approves its code, and arco connect off leaves it", async () => {
  const { hostId } = await arco("serve")
  const { user, said, userCode, token, linked } = await connectAs("ada@connect.dev", "ada-laptop")
  expect(said).toContain(`${relay.url}/device?user_code=${userCode}`)
  expect(linked).toMatchObject({
    account: { relay: relay.url, userId: user.id, email: "ada@connect.dev" },
    label: "ada-laptop",
    used: 1,
    limit: 3,
  })

  // the sign-in the CLI got is gone: only the page's own remains (and the one this test signs in with).
  const db = (await relay.auth!.$context).adapter
  const sessions = await db.findMany({ model: "session", where: [{ field: "userId", value: user.id }] })
  expect(sessions).toHaveLength(2)

  // the host is on the account's list, and connects to the relay as itself.
  const hosts = () =>
    fetch(`${relay.url}/api/hosts`, { headers: { authorization: `Bearer ${token}` } }).then((r) => r.json())
  expect((await hosts()).hosts).toMatchObject([{ hostId, label: "ada-laptop" }])
  await until(async () => (await hosts()).hosts[0]?.online === true)
  const status = await arco("connect", "status")
  expect(status.account).toMatchObject({ email: "ada@connect.dev", relay: relay.url })
  expect(status.relay).toMatchObject({ url: relay.url, connected: true })

  // it leaves by its own signature, and isn't linked here anymore.
  expect(await arco("connect", "off")).toMatchObject({ unlinked: true, error: null })
  expect((await hosts()).hosts).toEqual([])
  expect((await arco("connect", "status")).account).toBeNull()
  const again = await run("connect", "off")
  expect(again.code).toBe(1)
  expect(again.err.reason).toBe("not_found")
}, 60_000)

test("a device signed in to the account joins the host once a person approves it here, then reaches it", async () => {
  const { hostId } = await arco("serve")
  const { token } = await connectAs("bo@connect.dev", "bo-desk")
  const auth = { authorization: `Bearer ${token}`, "content-type": "application/json" }
  const hosts = () => fetch(`${relay.url}/api/hosts`, { headers: auth }).then((r) => r.json())
  await until(async () => (await hosts()).hosts[0]?.online === true)

  const newDevice = async () => {
    const pair = await newKeyPair(false)
    return { privateKey: pair.privateKey, publicJwk: await exportPublic(pair.publicKey) }
  }
  const ask = async (key: { publicJwk: unknown }, label: string) => {
    const r = await fetch(`${relay.url}/api/hosts/${hostId}/join`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ deviceKey: key.publicJwk, label, platform: "ios" }),
    })
    expect(r.status).toBe(202)
    const body = await r.json()
    const status = () =>
      fetch(`${relay.url}/api/hosts/${hostId}/join/${body.requestId}`, { headers: auth }).then((x) => x.json())
    const answered = () =>
      until(async () => {
        const st = await status()
        return st.status !== "pending" && st
      })
    return { ...body, status, answered }
  }

  // the host keeps the request for a person, and tells them.
  const phone = await newDevice()
  const asked = await ask(phone, "bo-phone")
  const waiting = await until(async () => {
    const r = await arco("devices", "requests")
    return r.length && r
  })
  expect(waiting).toMatchObject([
    { label: "bo-phone", platform: "ios", email: "bo@connect.dev", thumbprint: await thumbprint(phone.publicJwk) },
  ])
  expect((await asked.status()).status).toBe("pending")
  const told = await until(async () => readFileSync(notices, "utf8").includes("A device wants to join"))
  expect(told).toBe(true)

  const device = await arco("devices", "approve", waiting[0].id)
  expect(device).toMatchObject({ label: "bo-phone", scopes: ["read", "operate"], pairedVia: "account" })
  const approved = await asked.answered()
  expect(approved).toMatchObject({ status: "approved", deviceId: device.id, scopes: ["read", "operate"] })
  expect(await arco("devices", "requests")).toEqual([])

  // the device reaches the host through the relay, end to end, with the key it joined with.
  const conn = new Connection(
    {
      hostId,
      label: approved.label,
      url: "http://127.0.0.1:9",
      deviceId: approved.deviceId,
      scopes: approved.scopes,
      addedAt: Date.now(),
      hostKey: approved.hostKey,
      relay: relay.url,
    },
    phone,
  )
  conn.start()
  const local = await localClient()
  try {
    await until(async () => conn.phase === "live", 15_000)
    expect(conn.state.get().route).toBe("relay")
    expect((await conn.request("daemon.info")).pid).toBeGreaterThan(0)

    // who's asking to join is the admin scope's to see: a device that can only operate isn't told.
    const heard: string[] = []
    conn.on("devices.requests", () => heard.push("device"))
    await conn.request("subscribe")
    local.on("devices.requests", () => heard.push("local"))
    await local.request("subscribe")

    // turned away, a device hears so.
    const stranger = await ask(await newDevice(), "not mine")
    const [w] = await until(async () => {
      const r = await arco("devices", "requests")
      return r.length && r
    })
    expect(await arco("devices", "deny", w.id)).toMatchObject({ label: "not mine" })
    expect(await stranger.answered()).toMatchObject({ status: "refused" })
    await until(async () => heard.filter((h) => h === "local").length >= 2)
    expect(heard).not.toContain("device")
  } finally {
    conn.stop()
    local.close()
  }

  // with approval off, a device joins at once.
  expect(await arco("devices", "approval", "off")).toEqual({ approveDevices: false })
  try {
    const tablet = await ask(await newDevice(), "bo-tablet")
    expect(await tablet.answered()).toMatchObject({ status: "approved", scopes: ["read", "operate"] })
  } finally {
    await arco("devices", "approval", "on")
  }
  // a device already paired asks again: it comes in as the device it is.
  const again = await ask(phone, "bo-phone")
  expect(await again.answered()).toMatchObject({ status: "approved", deviceId: device.id })
  // revoked, its key stays out: asking again is refused at once, without asking anyone.
  await arco("devices", "rm", device.id)
  const revoked = await ask(phone, "bo-phone")
  expect(await revoked.answered()).toMatchObject({ status: "refused", reason: expect.stringContaining("revoked") })
  expect(await arco("devices", "requests")).toEqual([])
  await arco("connect", "off")
}, 90_000)

test("an app joins an account's host through the client: approved on the host, it connects through the relay", async () => {
  const { hostId } = await arco("serve")
  const { token } = await connectAs("dee@connect.dev", "dee-desk")
  const account = new RelayAccount(relay.url, { token })
  expect((await account.me())?.user).toMatchObject({ email: "dee@connect.dev", plan: "free" })
  await until(async () => (await account.hosts()).hosts[0]?.online === true)
  const catalog = new Catalog(memoryStorage(), { label: "dee-phone", platform: "web" })
  await catalog.open()
  try {
    let shown = ""
    const joining = catalog.join(account, hostId, { onWaiting: (t) => (shown = t), pollMs: 200 })
    const [w] = await until(async () => {
      const r = await arco("devices", "requests")
      return r.length && r
    })
    expect(w).toMatchObject({ label: "dee-phone", platform: "web" })
    expect(w.thumbprint).toBe(shown)
    await arco("devices", "approve", w.id)
    const view = await joining
    expect(view.host).toMatchObject({ hostId, label: "dee-desk", url: relay.url, relay: relay.url })
    await until(async () => view.conn.phase === "live", 15_000)
    expect(view.conn.state.get().route).toBe("relay")
    expect((await view.conn.request("daemon.info")).pid).toBeGreaterThan(0)

    // the host's own address, as it says through the relay: reached there from now on, the relay kept behind it.
    const { urls } = await view.conn.request("remote.status")
    await expect(catalog.reachDirectly(hostId, relay.url)).rejects.toThrow("isn't an arco host")
    const direct = await catalog.reachDirectly(hostId, urls[0]!)
    expect(direct.host).toMatchObject({ hostId, url: new URL(urls[0]!).origin, relay: relay.url })
    await until(async () => direct.conn.phase === "live", 15_000)
    expect(direct.conn.state.get().route).toBe("direct")
    expect((await direct.conn.request("daemon.info")).pid).toBeGreaterThan(0)
  } finally {
    catalog.close()
  }
  // signed out, there's no account.
  expect(await new RelayAccount(relay.url).me()).toBeNull()
  await arco("connect", "off")
}, 60_000)

/** arco connect --for, waiting: what it printed so far, and how it ends. */
function askFor(email: string, label: string) {
  const p = Bun.spawn(
    [process.execPath, MAIN, "connect", "--relay", relay.url, "--for", email, "--label", label, "--json"],
    { env, cwd: tmp, stdout: "pipe", stderr: "pipe", windowsHide: true },
  )
  let said = ""
  const reader = p.stderr.getReader()
  const dec = new TextDecoder()
  const code = until(async () => {
    const { value, done } = await reader.read()
    if (done) throw new Error(`arco connect ended: ${said}`)
    said += dec.decode(value)
    return said.match(/check the code (\d{3}-\d{3})/)?.[1]
  }, 15_000)
  const ended = (async () => {
    await code
    const rest = (async () => {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) return
        said += dec.decode(value)
      }
    })()
    const [stdout, exit] = await Promise.all([new Response(p.stdout).text(), p.exited, rest])
    return { exit, out: stdout.trim() ? JSON.parse(stdout) : null, said }
  })()
  return { code, ended }
}

test("a machine with no browser asks an account by email; its owner approves it there, and it's linked", async () => {
  const t = await helpers()
  const owner = await t.saveUser(t.createUser({ email: "cy@connect.dev", emailVerified: true }))
  const { token } = await t.login({ userId: owner.id })
  const auth = { authorization: `Bearer ${token}`, "content-type": "application/json" }
  const waiting = () => fetch(`${relay.url}/api/host-requests`, { headers: auth }).then((r) => r.json())

  const asked = askFor("cy@connect.dev", "cy-server")
  const code = await asked.code
  // the owner sees it with the same code, and approves it.
  const [req] = (await until(async () => (await waiting()).requests.length && waiting())).requests
  expect(req).toMatchObject({ label: "cy-server", code })
  expect(
    (await fetch(`${relay.url}/api/host-requests/${req.id}/approve`, { method: "POST", headers: auth })).status,
  ).toBe(200)
  const done = await asked.ended
  expect(done.exit).toBe(0)
  expect(done.out).toMatchObject({ account: { email: "cy@connect.dev", userId: owner.id }, label: "cy-server" })
  expect((await arco("connect", "status")).account).toMatchObject({ email: "cy@connect.dev", relay: relay.url })
  await arco("connect", "off")

  // turned away, it says so.
  const again = askFor("cy@connect.dev", "cy-server")
  await again.code
  const [next] = (await until(async () => (await waiting()).requests.length && waiting())).requests
  await fetch(`${relay.url}/api/host-requests/${next.id}/reject`, { method: "POST", headers: auth })
  const refused = await again.ended
  expect(refused.exit).toBe(1)
  expect(refused.said).toContain("request_rejected")
  expect((await arco("connect", "status")).account).toBeNull()
}, 60_000)

test("a phone on the account gets the host's notices, sealed for it alone, through the relay", async () => {
  const { hostId } = await arco("serve")
  const { token } = await connectAs("fy@connect.dev", "fy-desk")
  const auth = { authorization: `Bearer ${token}`, "content-type": "application/json" }
  // the phone signs up with its push service's address and its own key for notices.
  const phone = await newReceiver()
  const put = await fetch(`${relay.url}/api/push/devices`, {
    method: "PUT",
    headers: auth,
    body: JSON.stringify({
      platform: "ios",
      token: "apns-fy",
      p256dh: phone.p256dh,
      auth: phone.auth,
      label: "fy-phone",
    }),
  })
  expect(put.status).toBe(201)
  await until(async () => (await (await fetch(`${relay.url}/api/hosts`, { headers: auth })).json()).hosts[0]?.online)

  // a device asks to join: the host tells the account's phone.
  pushed.length = 0
  const pair = await newKeyPair(false)
  const asked = await fetch(`${relay.url}/api/hosts/${hostId}/join`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ deviceKey: await exportPublic(pair.publicKey), label: "fy-tablet", platform: "web" }),
  })
  expect(asked.status).toBe(202)
  const [got] = await until(async () => pushed.length > 0 && pushed, 15_000)
  expect(got!.to).toEqual({ platform: "ios", token: "apns-fy", sandbox: false })
  expect(got!.note.urgent).toBe(true)
  // the relay handed over only what it can't read: the phone's key opens it.
  expect(got!.note.sealed).not.toContain("fy-tablet")
  const opened = JSON.parse(await phone.open(new Uint8Array(Buffer.from(got!.note.sealed, "base64url"))))
  expect(opened).toMatchObject({
    hostId,
    url: "/settings/devices",
    title: expect.stringContaining("A device wants to join"),
  })
  expect(opened.body).toContain("fy-tablet")

  const [w] = await arco("devices", "requests")
  await arco("devices", "deny", w.id)
  await arco("connect", "off")
}, 60_000)

test("a relay that keeps no accounts says so", async () => {
  const bare = startRelay({ port: 0 })
  try {
    const r = await run("connect", "--relay", bare.url)
    expect(r.code).toBe(1)
    expect(r.err.reason).toBe("no_accounts")
  } finally {
    bare.stop()
  }
})
