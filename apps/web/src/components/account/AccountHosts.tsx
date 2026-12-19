/**
 * the computers on the signed-in account that this device hasn't joined yet: tick one to ask to join it. the
 * computer shows the request with this device's key (arco devices requests) until someone approves it there,
 * unless it lets the account's devices in at once; then it's on this device like any paired one.
 */
import type { AccountHost } from "@arco/client"
import { Monitor } from "lucide-react"
import { type ReactNode, useEffect, useState } from "react"
import { relayAccount } from "../../lib/account.ts"
import { catalog, useHosts } from "../../state.ts"
import { cn } from "../../ui/cn.ts"

/** the account's computers, asked again every few seconds while shown. */
export function useAccountHosts(everyMs = 5000) {
  const [hosts, setHosts] = useState<AccountHost[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    const load = () =>
      relayAccount.hosts().then(
        (r) => {
          if (!live) return
          setHosts(r.hosts)
          setError(null)
        },
        (e: Error) => live && setError(e.message),
      )
    void load()
    const t = setInterval(load, everyMs)
    return () => {
      live = false
      clearInterval(t)
    }
  }, [everyMs])
  return { hosts, error }
}

type Joining = { phase: "waiting"; key: string | null } | { phase: "failed"; message: string }

export function AccountHostRows({ empty }: { empty?: ReactNode }) {
  const { hosts, error } = useAccountHosts()
  const here = useHosts()
  const [joining, setJoining] = useState<Record<string, Joining>>({})
  if (error && !hosts) return <p className="text-xs text-destructive">{error}</p>
  if (!hosts) return <p className="text-xs text-muted-foreground">Looking for your computers…</p>
  const paired = new Set(here.map((h) => h.host.hostId))
  const left = hosts.filter((h) => !paired.has(h.hostId))
  if (!left.length) return <>{empty}</>

  const join = (hostId: string) => {
    setJoining((j) => ({ ...j, [hostId]: { phase: "waiting", key: null } }))
    catalog
      .join(relayAccount, hostId, {
        onWaiting: (key) => setJoining((j) => ({ ...j, [hostId]: { phase: "waiting", key } })),
      })
      .then(
        () => setJoining(({ [hostId]: _, ...rest }) => rest),
        (e: Error) => setJoining((j) => ({ ...j, [hostId]: { phase: "failed", message: e.message } })),
      )
  }

  return (
    <div className="space-y-1.5">
      {left.map((h) => {
        const j = joining[h.hostId]
        const waiting = j?.phase === "waiting"
        return (
          <label
            key={h.hostId}
            className="flex cursor-pointer items-center gap-3 rounded-lg border bg-background px-3 py-2.5 has-[:disabled]:cursor-default"
          >
            <input
              type="checkbox"
              className="size-4 shrink-0 accent-[var(--primary)]"
              checked={waiting}
              disabled={waiting || !h.online}
              onChange={(e) => e.target.checked && join(h.hostId)}
            />
            <Monitor aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{h.label}</span>
              {waiting && (
                <span className="mt-0.5 block text-xs text-muted-foreground">
                  Approve it there: <code className="font-mono">arco devices requests</code>
                  {j.key ? (
                    <>
                      {" "}
                      (key <code className="font-mono">{j.key.slice(0, 8)}</code>)
                    </>
                  ) : null}
                </span>
              )}
              {j?.phase === "failed" && <span className="mt-0.5 block text-xs text-destructive">{j.message}</span>}
            </span>
            <span
              className={cn(
                "max-w-[45%] shrink-0 truncate text-xs text-muted-foreground",
                j?.phase === "failed" && "text-destructive",
              )}
            >
              {waiting
                ? "Waiting for approval…"
                : j?.phase === "failed"
                  ? "Not joined"
                  : h.online
                    ? "Available"
                    : "Offline"}
            </span>
          </label>
        )
      })}
    </div>
  )
}
