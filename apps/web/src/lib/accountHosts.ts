/**
 * the account's machines on this device. while someone is signed in, each machine on the account that this device
 * hasn't joined is asked to let it in (it waits for approval there, or lets the account's devices in at once),
 * unless it's left out on this device: removed here, or it turned this device away. what's left out is kept per
 * device, and picking the machine again asks again.
 */
import { AccountError, type AccountHost, Observable } from "@arco/client"
import { useEffect } from "react"
import { catalog, useObservable } from "../state.ts"
import { relayAccount } from "./account.ts"
import { readLocal, writeLocal } from "./local.ts"

export type Joining = { phase: "waiting"; key: string | null } | { phase: "failed"; message: string }

/** why a machine is left out on this device. */
export type LeftOut = "removed" | "refused"

export interface AccountHostsState {
  /** the account's machines; null until known. */
  hosts: AccountHost[] | null
  error: string | null
  /** machines this device is asking to join, or couldn't, since the page opened. */
  joining: Record<string, Joining>
  left: Record<string, LeftOut>
}

const LEFT_KEY = "accountLeft"
const EVERY_MS = 15_000

export const accountHosts = new Observable<AccountHostsState>({
  hosts: null,
  error: null,
  joining: {},
  left: readLocal<Record<string, LeftOut>>(LEFT_KEY, {}),
})

const patch = (p: Partial<AccountHostsState>) => accountHosts.update((s) => ({ ...s, ...p }))
const setJoining = (hostId: string, j: Joining | null) =>
  accountHosts.update((s) => {
    const joining = { ...s.joining }
    if (j) joining[hostId] = j
    else delete joining[hostId]
    return { ...s, joining }
  })
const setLeft = (hostId: string, why: LeftOut | null) =>
  accountHosts.update((s) => {
    const left = { ...s.left }
    if (why) left[hostId] = why
    else delete left[hostId]
    writeLocal(LEFT_KEY, Object.keys(left).length ? left : null)
    return { ...s, left }
  })

const stops = new Map<string, AbortController>()

/** asks to join one of the account's machines; picked by hand, a machine left out here is asked again. */
export function joinAccountMachine(hostId: string) {
  if (stops.has(hostId) || catalog.get(hostId)) return
  setLeft(hostId, null)
  const stop = new AbortController()
  stops.set(hostId, stop)
  setJoining(hostId, { phase: "waiting", key: null })
  catalog
    .join(relayAccount, hostId, {
      signal: stop.signal,
      onWaiting: (key) => setJoining(hostId, { phase: "waiting", key }),
    })
    .then(
      () => setJoining(hostId, null),
      (e: unknown) => {
        const code = e instanceof AccountError ? e.reason : ""
        if (code === "cancelled") return setJoining(hostId, null)
        // turned away: not asked again on this device until picked.
        if (code === "join_refused") setLeft(hostId, "refused")
        setJoining(hostId, { phase: "failed", message: (e as Error).message || String(e) })
      },
    )
    .finally(() => stops.delete(hostId))
}

/** leaves a machine out on this device: it isn't asked to join here again until picked. */
export function leaveAccountMachine(hostId: string) {
  stops.get(hostId)?.abort()
  setJoining(hostId, null)
  setLeft(hostId, "removed")
}

/** the account's machines that aren't on this device, each with where it stands here. */
export function notJoined(s: AccountHostsState): (AccountHost & { joining?: Joining; left?: LeftOut })[] {
  return (s.hosts ?? [])
    .filter((h) => !catalog.get(h.hostId))
    .map((h) => ({ ...h, joining: s.joining[h.hostId], left: s.left[h.hostId] }))
}

async function load() {
  try {
    const r = await relayAccount.hosts()
    patch({ hosts: r.hosts, error: null })
  } catch (e) {
    patch({ error: (e as Error).message || String(e) })
    return
  }
  // new machines, and ones that came online: asked once each while the page is open.
  const s = accountHosts.get()
  for (const h of s.hosts ?? []) {
    if (!h.online || catalog.get(h.hostId) || s.left[h.hostId] || s.joining[h.hostId]) continue
    joinAccountMachine(h.hostId)
  }
}

/** keeps the account's machines current while someone is signed in, and joins the ones not on this device yet. */
export function useAccountMachines(signedIn: boolean) {
  useEffect(() => {
    if (!signedIn) {
      for (const stop of stops.values()) stop.abort()
      patch({ hosts: null, error: null, joining: {} })
      return
    }
    void load()
    const t = setInterval(load, EVERY_MS)
    const onShow = () => document.visibilityState === "visible" && void load()
    document.addEventListener("visibilitychange", onShow)
    return () => {
      clearInterval(t)
      document.removeEventListener("visibilitychange", onShow)
    }
  }, [signedIn])
  return useObservable(accountHosts)
}

export const useAccountHostsState = () => useObservable(accountHosts)

/** asks for the account's machines again now (after a change somewhere else). */
export const reloadAccountMachines = () => void load()
