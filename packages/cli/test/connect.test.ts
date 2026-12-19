/**
 * arco connect: the CLI signs in on a relay with a code the person approves in the browser, the daemon links this
 * host to their account with its identity key and signs that sign-in out, the host comes up on the account's list,
 * connected through the relay, and leaves it with arco connect off.
 */
import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, realpathSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { startRelay } from "../../../services/relay/src/bun.ts"
import { removeWhenFree } from "../../core/test/support/cleanup.ts"
import { cli, isolatedEnv, MAIN } from "./harness.ts"

const tmp = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), "arco-connect-")))
const env = isolatedEnv(path.join(tmp, "host"), "connect-host", {
  extra: { ARCO_REMOTE_PORT: "0", ARCO_NO_BROWSER: "1" },
})
const { arco, run } = cli(env, () => tmp)
const relay = startRelay({ port: 0, accounts: { test: true, pollSeconds: 1 } })

afterAll(async () => {
  await run("daemon", "stop")
  relay.stop()
  await Bun.sleep(400)
  await removeWhenFree(tmp)
})

/** the relay's test helpers (Better Auth's), as much of them as this uses. */
interface Helpers {
  createUser(u: { email: string }): object
  saveUser(u: object): Promise<{ id: string }>
  getAuthHeaders(o: { userId: string }): Promise<Headers>
  login(o: { userId: string }): Promise<{ token: string }>
}
const helpers = async () => ((await relay.auth!.$context) as unknown as { test: Helpers }).test

async function until<T>(fn: () => Promise<T | null | undefined | false>, ms = 8000): Promise<T> {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    const v = await fn()
    if (v) return v
    await Bun.sleep(100)
  }
  throw new Error("timed out")
}

test("arco connect links this host to the account that approves its code, and arco connect off leaves it", async () => {
  const t = await helpers()
  const user = await t.saveUser(t.createUser({ email: "ada@connect.dev" }))
  const { hostId } = await arco("serve")

  // the CLI prints the page and the code on stderr, and waits.
  const p = Bun.spawn([process.execPath, MAIN, "connect", "--relay", relay.url, "--label", "ada-laptop", "--json"], {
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
  expect(said).toContain(`${relay.url}/device?user_code=${userCode}`)
  reader.releaseLock()

  // the person, signed in on the relay's page, approves it.
  const cookie = new Headers(await t.getAuthHeaders({ userId: user.id }))
  cookie.set("origin", relay.url)
  cookie.set("content-type", "application/json")
  // the page claims the code for the signed-in person, then approves it.
  expect((await fetch(`${relay.url}/api/auth/device?user_code=${userCode}`, { headers: cookie })).status).toBe(200)
  const approved = await fetch(`${relay.url}/api/auth/device/approve`, {
    method: "POST",
    headers: cookie,
    body: JSON.stringify({ userCode }),
  })
  expect(approved.status).toBe(200)

  expect(await p.exited).toBe(0)
  const linked = JSON.parse(await stdout)
  expect(linked).toMatchObject({
    account: { relay: relay.url, userId: user.id, email: "ada@connect.dev" },
    label: "ada-laptop",
    used: 1,
    limit: 3,
  })

  // the sign-in the CLI got is gone: only the page's own remains.
  const db = (await relay.auth!.$context).adapter
  const sessions = await db.findMany({ model: "session", where: [{ field: "userId", value: user.id }] })
  expect(sessions).toHaveLength(1)

  // the host is on the account's list, and connects to the relay as itself.
  const { token } = await t.login({ userId: user.id })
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
