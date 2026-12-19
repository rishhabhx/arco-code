/**
 * joining a host through its account, on the host's devices page: which account it's linked to, whether the
 * account's devices wait for a person or come in at once, and the devices waiting now, each approved (with what it
 * may do) or turned away. what's waiting is the admin scope's: a device without it sees none of this.
 */
import type { HostView } from "@arco/client"
import { ChevronDown, Laptop, ShieldCheck, Smartphone, UserRound } from "lucide-react"
import { useEffect, useState } from "react"
import type { JoinRequest } from "../../lib/joinRequests.ts"
import { Button } from "../../ui/button.tsx"
import { Menu, MenuItem } from "../../ui/menu.tsx"
import { RelativeTime } from "../../ui/misc.tsx"
import { toast, toastError } from "../../ui/toast.tsx"
import { Row, Section } from "./parts.tsx"

interface LinkedAccount {
  relay: string
  email: string
  name: string
}

/** the account the host is linked to (arco connect), and whether its devices wait for approval. */
export function AccountRows({
  host,
  account,
  approveDevices,
  admin,
  onChange,
}: {
  host: HostView
  account: LinkedAccount | null
  approveDevices: boolean
  admin: boolean
  onChange: () => void
}) {
  const [busy, setBusy] = useState(false)
  if (!account)
    return (
      <Row
        icon={<UserRound />}
        title="No account"
        detail="Link it to your account with arco connect: devices signed in to it can then ask to join."
      />
    )
  const flip = async () => {
    setBusy(true)
    try {
      await host.conn.request("remote.set", { approveDevices: !approveDevices })
      toast(approveDevices ? "The account's devices come in at once" : "The account's devices wait for approval")
      onChange()
    } catch (e) {
      toastError(e)
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Row
        icon={<UserRound />}
        title={`Linked to ${account.name || account.email}'s account`}
        detail={`${account.email} on ${account.relay}`}
      />
      <Row
        icon={<ShieldCheck />}
        title="Approve devices from the account"
        detail={
          approveDevices
            ? "A device signed in to the account waits here until someone approves it."
            : "A device signed in to the account comes in at once, able to operate."
        }
      >
        {admin && (
          <Button variant={approveDevices ? "outline" : "ghost"} disabled={busy} onClick={() => void flip()}>
            {approveDevices ? "On" : "Off"}
          </Button>
        )}
      </Row>
    </>
  )
}

const SCOPE_LABELS = { read: "Watch only", operate: "Operate", full: "Full access" } as const

/** the devices waiting to join this host, kept current while the page is open. */
export function JoinRequests({ host, onDecided }: { host: HostView; onDecided?: () => void }) {
  const [list, setList] = useState<JoinRequest[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  useEffect(() => {
    const load = () =>
      host.conn
        .request("devices.requests")
        .then((r) => setList(r as JoinRequest[]))
        .catch(() => setList(null))
    const offLive = host.conn.onLive(load)
    const off = host.conn.on("devices.requests", (d: { requests?: JoinRequest[] }) => setList(d.requests ?? []))
    return () => {
      offLive()
      off()
    }
  }, [host])
  if (!list?.length) return null

  const decide = async (r: JoinRequest, scope: keyof typeof SCOPE_LABELS | null) => {
    setBusy(r.id)
    try {
      if (scope) {
        await host.conn.request("devices.approve", { id: r.id, scope })
        toast(`${r.label} joined ${host.host.label}`)
      } else {
        await host.conn.request("devices.deny", { id: r.id })
        toast(`${r.label} was turned away`)
      }
    } catch (e) {
      toastError(e)
    } finally {
      setBusy(null)
      onDecided?.()
    }
  }

  return (
    <Section
      title="Waiting to join"
      description="Devices signed in to this host's account, asking to join it. Check each key against the one the device shows."
    >
      {list.map((r) => (
        <Row
          key={r.id}
          icon={/phone|android|ios|web/i.test(r.platform ?? "") ? <Smartphone /> : <Laptop />}
          title={r.label}
          detail={
            <>
              {r.email} · key <span className="font-mono text-foreground">{r.thumbprint.slice(0, 8)}</span> · asked{" "}
              <RelativeTime at={r.at} />
            </>
          }
        >
          <Button variant="ghost" disabled={busy !== null} onClick={() => void decide(r, null)}>
            Deny
          </Button>
          <div className="flex">
            <Button
              variant="primary"
              className="rounded-r-none"
              disabled={busy !== null}
              onClick={() => void decide(r, "operate")}
            >
              Approve
            </Button>
            <Menu
              align="end"
              trigger={
                <Button
                  variant="primary"
                  size="icon-sm"
                  className="rounded-l-none border-l border-primary-foreground/20"
                  disabled={busy !== null}
                  aria-label="Approve with other access"
                >
                  <ChevronDown />
                </Button>
              }
            >
              {(Object.keys(SCOPE_LABELS) as (keyof typeof SCOPE_LABELS)[]).map((s) => (
                <MenuItem key={s} onClick={() => void decide(r, s)}>
                  Approve: {SCOPE_LABELS[s]}
                </MenuItem>
              ))}
            </Menu>
          </div>
        </Row>
      ))}
    </Section>
  )
}
