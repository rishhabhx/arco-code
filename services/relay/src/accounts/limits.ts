/**
 * rate limits for sign-in that hold across every copy of the relay: on Cloudflare each key (an address and a path)
 * is counted in one Durable Object (LimitsObject in worker.ts), so requests spread over many isolates still meet one
 * count. the counting is here, the same for any store that keeps windows by key.
 */
export interface LimitWindow {
  start: number
  count: number
}

export interface LimitRule {
  /** seconds */
  window: number
  max: number
}

/** counts one request against key; the window starts again once it has passed. */
export function consume(windows: Map<string, LimitWindow>, key: string, rule: LimitRule, now = Date.now()) {
  const w = windows.get(key)
  const span = rule.window * 1000
  if (!w || now - w.start >= span) {
    windows.set(key, { start: now, count: 1 })
    return { allowed: true, retryAfter: null }
  }
  if (w.count >= rule.max) return { allowed: false, retryAfter: Math.ceil((w.start + span - now) / 1000) }
  w.count++
  return { allowed: true, retryAfter: null }
}

/** windows long past are let go, so a store doesn't grow with every address it has seen. */
export function prune(windows: Map<string, LimitWindow>, longest: number, now = Date.now()) {
  for (const [k, w] of windows) if (now - w.start >= longest * 1000) windows.delete(k)
}
