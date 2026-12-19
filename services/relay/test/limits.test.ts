/** sign-in's rate limits: counted by address and path, the same count for every copy of the relay. */
import { afterAll, expect, test } from "bun:test"
import { consume, type LimitWindow, prune } from "../src/accounts/limits.ts"
import { CLI_CLIENT } from "../src/accounts/options.ts"
import { startRelay } from "../src/bun.ts"

test("a window lets max requests through, then says when to try again, then starts over", () => {
  const w = new Map<string, LimitWindow>()
  const rule = { window: 60, max: 2 }
  expect(consume(w, "k", rule, 0)).toEqual({ allowed: true, retryAfter: null })
  expect(consume(w, "k", rule, 1000)).toEqual({ allowed: true, retryAfter: null })
  expect(consume(w, "k", rule, 20_000)).toEqual({ allowed: false, retryAfter: 40 })
  // another key counts for itself.
  expect(consume(w, "other", rule, 20_000).allowed).toBe(true)
  expect(consume(w, "k", rule, 60_000)).toEqual({ allowed: true, retryAfter: null })
  prune(w, 60, 200_000)
  expect(w.size).toBe(0)
})

const relay = startRelay({ port: 0, accounts: { rateLimit: { window: 60, max: 3 } } })
afterAll(() => relay.stop())

test("asking too often is refused, counted by the address the relay saw, whatever the client claims", async () => {
  const ask = (claim: string) =>
    fetch(`${relay.url}/api/auth/device/code`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-arco-client-ip": claim },
      body: JSON.stringify({ client_id: CLI_CLIENT }),
    })
  // a client changing the address it claims is still one client.
  const codes = await Promise.all(["1.1.1.1", "2.2.2.2", "3.3.3.3"].map(ask))
  expect(codes.map((r) => r.status)).toEqual([200, 200, 200])
  const refused = await ask("4.4.4.4")
  expect(refused.status).toBe(429)
  expect(Number(refused.headers.get("x-retry-after"))).toBeGreaterThan(0)
})
