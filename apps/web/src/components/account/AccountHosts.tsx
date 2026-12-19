/**
 * the account's machines that aren't on this device, as rows: ticked while this device asks to join one (it waits
 * for approval there: arco devices requests), unticked when it's left out here; ticking one asks again.
 */
import { Monitor, X } from "lucide-react"
import type { ReactNode } from "react"
import {
  joinAccountMachine,
  type Joining,
  leaveAccountMachine,
  notJoined,
  useAccountHostsState,
} from "../../lib/accountHosts.ts"
import { useHosts } from "../../state.ts"
import { Button } from "../../ui/button.tsx"
import { cn } from "../../ui/cn.ts"
import { Tip } from "../../ui/tooltip.tsx"

/** what a machine being joined shows: waiting (with the key the machine shows beside the request), or why not. */
export function joiningText(j: Joining | undefined, online: boolean): string {
  if (j?.phase === "waiting") return "Waiting for approval…"
  if (j?.phase === "failed") return "Not joined"
  return online ? "Available" : "Offline"
}

function WaitingDetail({ j }: { j: Joining }) {
  if (j.phase === "failed") return <span className="mt-0.5 block text-xs text-destructive">{j.message}</span>
  return (
    <span className="mt-0.5 block text-xs text-muted-foreground">
      Approve it there: <code className="font-mono">arco devices requests</code>
      {j.key ? (
        <>
          {" "}
          (key <code className="font-mono">{j.key.slice(0, 8)}</code>)
        </>
      ) : null}
    </span>
  )
}

export function AccountHostRows({ empty }: { empty?: ReactNode }) {
  const s = useAccountHostsState()
  useHosts()
  if (s.error && !s.hosts) return <p className="text-xs text-destructive">{s.error}</p>
  if (!s.hosts) return <p className="text-xs text-muted-foreground">Looking for your computers…</p>
  const left = notJoined(s)
  if (!left.length) return <>{empty}</>
  return (
    <div className="space-y-1.5">
      {left.map((h) => {
        const waiting = h.joining?.phase === "waiting"
        return (
          <label
            key={h.hostId}
            className="flex cursor-pointer items-center gap-3 rounded-lg border bg-background px-3 py-2.5 has-[:disabled]:cursor-default"
          >
            <input
              type="checkbox"
              className="size-4 shrink-0 accent-[var(--primary)]"
              checked={waiting}
              disabled={!h.online && !waiting}
              onChange={(e) => (e.target.checked ? joinAccountMachine(h.hostId) : leaveAccountMachine(h.hostId))}
            />
            <Monitor aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{h.label}</span>
              {h.joining && <WaitingDetail j={h.joining} />}
            </span>
            <span
              className={cn(
                "max-w-[45%] shrink-0 truncate text-xs text-muted-foreground",
                h.joining?.phase === "failed" && "text-destructive",
              )}
            >
              {joiningText(h.joining, h.online)}
            </span>
          </label>
        )
      })}
    </div>
  )
}

/** in the sidebar: the account's machines this device is joining, or couldn't; each can be left out here. */
export function SidebarAccountMachines() {
  const s = useAccountHostsState()
  useHosts()
  const rows = notJoined(s).filter((h) => h.joining)
  if (!rows.length) return null
  return (
    <div className="mt-3">
      <p className="px-2 pb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground/70">
        Joining from your account
      </p>
      {rows.map((h) => (
        <div key={h.hostId} className="group flex items-start gap-2 rounded-md px-2 py-1.5 hover:bg-accent/60">
          <Monitor aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-[13px]">{h.label}</p>
            {h.joining && <WaitingDetail j={h.joining} />}
            {h.joining?.phase === "failed" && h.online && (
              <button
                type="button"
                onClick={() => joinAccountMachine(h.hostId)}
                className="mt-1 text-xs text-foreground underline underline-offset-2"
              >
                Ask again
              </button>
            )}
          </div>
          <Tip content="Leave out on this device">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={`Leave ${h.label} out on this device`}
              className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
              onClick={() => leaveAccountMachine(h.hostId)}
            >
              <X />
            </Button>
          </Tip>
        </div>
      ))}
    </div>
  )
}
