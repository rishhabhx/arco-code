/**
 * the machines linked to the account: how many of the plan's it uses, the machines asking to join it (arco connect
 * --for <email>) with the code each shows, and each linked machine, which the account can let go.
 */
import type { AccountHost, HostRequestView } from "@arco/client"
import { MonitorSmartphone, Server } from "lucide-react"
import { useState } from "react"
import { relayAccount } from "../../../lib/account.ts"
import { Button } from "../../../ui/button.tsx"
import { ago } from "../../../ui/misc.tsx"
import { toast } from "../../../ui/toast.tsx"
import { AccountPage, dateLabel, EmptyList, LoadError, RefreshButton, Row, UsageMeter, useLoad } from "../page.tsx"

export function ConnectPage() {
  const hosts = useLoad(() => relayAccount.hosts())
  const requests = useLoad(() => relayAccount.hostRequests())
  const [removing, setRemoving] = useState<string | null>(null)
  const [confirming, setConfirming] = useState<string | null>(null)
  const refreshAll = () => {
    void hosts.refresh()
    void requests.refresh()
  }

  const deregister = async (h: AccountHost) => {
    if (removing) return
    setRemoving(h.hostId)
    try {
      await relayAccount.removeHost(h.hostId)
      toast(`${h.label} left your account`)
    } catch (e) {
      toast(`Couldn't remove ${h.label}: ${(e as Error).message}`, { tone: "error" })
    } finally {
      setRemoving(null)
      setConfirming(null)
      void hosts.refresh()
    }
  }

  return (
    <AccountPage
      title="Connect"
      description="Machines linked to your account. Devices signed in to it reach them through this relay, end to end encrypted."
      action={
        <RefreshButton pending={hosts.pending || requests.pending} disabled={removing !== null} onClick={refreshAll} />
      }
    >
      <HostRequests requests={requests} onDecided={refreshAll} />
      {hosts.data && hosts.data.limit !== null && (
        <div className="border-t py-4">
          <UsageMeter used={hosts.data.used} limit={hosts.data.limit} />
          {hosts.data.used >= hosts.data.limit && (
            <p className="mt-2 text-xs text-muted-foreground">Your plan is full: remove a machine to link another.</p>
          )}
        </div>
      )}
      {hosts.error && <LoadError title="Couldn't load your machines" error={hosts.error} retry={hosts.refresh} />}
      {!hosts.data && !hosts.error ? (
        <p className="border-t py-4 text-xs text-muted-foreground" role="status">
          Loading machines…
        </p>
      ) : hosts.data && hosts.data.hosts.length > 0 ? (
        <ul className="border-t">
          {hosts.data.hosts.map((h) => (
            <HostRow
              key={h.hostId}
              host={h}
              confirming={confirming === h.hostId}
              busy={removing !== null}
              onConfirm={(open) => setConfirming(open ? h.hostId : null)}
              onRemove={() => void deregister(h)}
            />
          ))}
        </ul>
      ) : hosts.data ? (
        <div className="border-t">
          <EmptyList icon={<Server />} title="No machines linked">
            Run <code className="font-mono">arco connect</code> on a machine to link it to your account.
          </EmptyList>
        </div>
      ) : null}
    </AccountPage>
  )
}

function HostRow({
  host,
  confirming,
  busy,
  onConfirm,
  onRemove,
}: {
  host: AccountHost
  confirming: boolean
  busy: boolean
  onConfirm: (open: boolean) => void
  onRemove: () => void
}) {
  return (
    <Row icon={<Server />}>
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-sm font-medium leading-[1.125rem]">{host.label}</h3>
          <p className="mt-1 flex items-center gap-1.5 text-xs leading-[1.125rem] text-muted-foreground">
            <span>Linked {dateLabel(host.linkedAt)}</span>
            <span aria-hidden="true">·</span>
            <span className={host.online ? "text-success" : undefined}>{host.online ? "Online" : "Offline"}</span>
          </p>
        </div>
        <Button
          variant="outline"
          className="border-destructive/40 text-destructive hover:bg-destructive/10"
          disabled={busy}
          onClick={() => onConfirm(!confirming)}
          aria-expanded={confirming}
        >
          Deregister
        </Button>
      </div>
      {confirming && (
        <div className="pt-3">
          <section
            className="rounded-lg border border-input bg-muted px-5 py-4"
            aria-label={`Confirm removing ${host.label}`}
          >
            <h4 className="text-sm font-semibold">Deregister machine</h4>
            <p className="mt-1 text-xs text-muted-foreground">“{host.label}” will be removed from this account.</p>
            <p className="mt-4 max-w-xl text-xs text-muted-foreground">
              Devices signed in to the account stop finding it here, and a machine space becomes free. Devices it
              already let in keep their access until you remove them on it (arco devices).
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="ghost" disabled={busy} onClick={() => onConfirm(false)}>
                Cancel
              </Button>
              <Button variant="danger" disabled={busy} onClick={onRemove}>
                {busy ? "Deregistering…" : "Deregister"}
              </Button>
            </div>
          </section>
        </div>
      )}
    </Row>
  )
}

/** "just now", "5m ago", or a date for something older than a month. */
function sinceLabel(at: string): string {
  const a = ago(Date.parse(at))
  if (!a) return "at an unknown time"
  return a === "now" ? "just now" : /^\d+[mhd]$/.test(a) ? `${a} ago` : `on ${a}`
}

/** machines asking to join this account (arco connect --for): shown only while there are some. */
function HostRequests({
  requests,
  onDecided,
}: {
  requests: { data: HostRequestView[] | null; error: string | null; refresh: () => Promise<void> }
  onDecided: () => void
}) {
  const [pending, setPending] = useState<string | null>(null)
  const list = requests.data ?? []
  if (!list.length && !requests.error) return null

  const decide = async (r: HostRequestView, approve: boolean) => {
    if (pending) return
    setPending(r.id)
    try {
      if (approve) await relayAccount.approveRequest(r.id)
      else await relayAccount.rejectRequest(r.id)
      toast(approve ? `${r.label} joined your account` : `${r.label} was turned away`)
    } catch (e) {
      toast(`${approve ? "Couldn't add" : "Couldn't reject"} ${r.label}: ${(e as Error).message}`, { tone: "error" })
    } finally {
      setPending(null)
      onDecided()
    }
  }

  return (
    <section className="border-t py-4" aria-labelledby="connect-host-requests">
      <h3 id="connect-host-requests" className="text-sm font-medium">
        Machines waiting to join
      </h3>
      {requests.error && (
        <div className="mt-2 flex items-start justify-between gap-4 text-xs" role="alert">
          <p className="min-w-0 text-destructive">{requests.error}</p>
          <Button variant="outline" onClick={() => void requests.refresh()}>
            Retry
          </Button>
        </div>
      )}
      <ul className="mt-2">
        {list.map((r) => (
          <Row key={r.id} icon={<MonitorSmartphone />}>
            <div className="flex items-start gap-4">
              <div className="min-w-0 flex-1 text-xs leading-[1.125rem] text-muted-foreground">
                <h4 className="truncate text-sm font-medium text-foreground">{r.label}</h4>
                {r.address && <p className="mt-1">Seen from {r.address}</p>}
                <p>Requested {sinceLabel(r.createdAt)}</p>
              </div>
              <div className="flex shrink-0 gap-2">
                <Button variant="ghost" disabled={pending !== null} onClick={() => void decide(r, false)}>
                  Reject
                </Button>
                <Button variant="primary" disabled={pending !== null} onClick={() => void decide(r, true)}>
                  Add machine
                </Button>
              </div>
            </div>
            <p className="mt-2 font-mono text-sm">{r.code}</p>
            <p className="text-xs text-muted-foreground" role="status">
              Add it only if the machine shows this code.
            </p>
          </Row>
        ))}
      </ul>
    </section>
  )
}
