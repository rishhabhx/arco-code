/**
 * signing in from the terminal: asking again at the pace the relay sets, slower when it says so, and stopping with
 * the reason when the code is denied or runs out. a sign-in page that isn't on the relay is never opened.
 */
import { expect, test } from "bun:test"
import { type SignInCode, startSignIn, waitForSignIn } from "../src/remote/account.ts"

const RELAY = "https://relay.example"

/** a relay that answers the token asks in turn, and the waits between them. */
function answers(...bodies: object[]) {
  const waits: number[] = []
  let asked = 0
  const f = (async () => Response.json(bodies[Math.min(asked++, bodies.length - 1)])) as unknown as typeof fetch
  const sleep = async (ms: number) => void waits.push(ms)
  return { f, sleep, waits, asked: () => asked }
}

const code = (over: Partial<SignInCode> = {}): SignInCode => ({
  deviceCode: "dc",
  userCode: "ABCD-EFGH",
  url: `${RELAY}/device?user_code=ABCDEFGH`,
  interval: 5,
  expiresAt: Date.now() + 600_000,
  ...over,
})

test("it asks at the relay's pace, slower when told, until the code is approved", async () => {
  const r = answers({ error: "authorization_pending" }, { error: "slow_down" }, { access_token: "tok" })
  expect(await waitForSignIn(RELAY, code(), r)).toBe("tok")
  expect(r.waits).toEqual([5000, 5000, 10_000])
})

test("a denied or expired code ends the wait with its reason", async () => {
  await expect(waitForSignIn(RELAY, code(), answers({ error: "access_denied" }))).rejects.toMatchObject({
    reason: "sign_in_denied",
  })
  await expect(waitForSignIn(RELAY, code(), answers({ error: "expired_token" }))).rejects.toMatchObject({
    reason: "sign_in_expired",
  })
  const late = answers({ error: "authorization_pending" })
  await expect(waitForSignIn(RELAY, code({ expiresAt: Date.now() - 1 }), late)).rejects.toMatchObject({
    reason: "sign_in_expired",
  })
  expect(late.asked()).toBe(0)
})

test("a sign-in page somewhere other than the relay is refused", async () => {
  const f = (async () =>
    Response.json({
      device_code: "dc",
      user_code: "ABCDEFGH",
      verification_uri_complete: "https://elsewhere.example/device?user_code=ABCDEFGH",
      interval: 5,
      expires_in: 600,
    })) as unknown as typeof fetch
  await expect(startSignIn(RELAY, f)).rejects.toMatchObject({ reason: "sign_in_failed" })
})
