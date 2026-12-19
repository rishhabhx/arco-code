/**
 * the phones that get the account's notices: what each is, what it asked to hear about, and when the last notice
 * went to it (or why it didn't). each notice is encrypted by the machine for that phone alone, so the relay and the
 * phone's push service carry what they can't read. a phone can be removed here.
 */
import type { AccountPhone } from "@arco/client"
import { Smartphone } from "lucide-react"
import { useState } from "react"
import { relayAccount } from "../../../lib/account.ts"
import { Button } from "../../../ui/button.tsx"
import { cn } from "../../../ui/cn.ts"
import { toastError } from "../../../ui/toast.tsx"
import { AccountPage, dateLabel, EmptyList, LoadError, RefreshButton, Row, useLoad } from "../page.tsx"

const KINDS: Record<string, string> = {
  approval: "approvals",
  input: "questions",
  failed: "failures",
  finished: "finished turns",
  limit: "usage limits",
  pr: "pull requests",
}

const platformLabel = (p: AccountPhone) =>
  `${p.platform === "ios" ? "iOS" : p.platform === "android" ? "Android" : p.platform}${p.appVersion ? ` · arco ${p.appVersion}` : ""}${p.sandbox ? " · development build" : ""}`

function Badge({ on, children }: { on: boolean; children: string }) {
  return (
    <span
      className={cn(
        "rounded-md border px-1.5 py-0.5 text-[11px]",
        on ? "border-success/40 bg-success/10 text-success" : "text-muted-foreground",
      )}
    >
      {children}
    </span>
  )
}

export function MobileClientsPage() {
  const phones = useLoad(() => relayAccount.phones())
  const [removing, setRemoving] = useState<string | null>(null)
  const remove = async (id: string) => {
    setRemoving(id)
    try {
      await relayAccount.removePhone(id)
      await phones.refresh()
    } catch (e) {
      toastError(e)
    } finally {
      setRemoving(null)
    }
  }
  const list = phones.data?.devices ?? []
  const reaches = phones.data?.reaches ?? []
  return (
    <AccountPage
      title="Mobile clients"
      description="Phones that get notices from your machines, encrypted on the machine for each phone."
      action={<RefreshButton pending={phones.pending} onClick={() => void phones.refresh()} />}
    >
      {phones.error && (
        <LoadError title="Couldn't load your phones" error={phones.error} retry={() => void phones.refresh()} />
      )}
      {!phones.data && !phones.error ? (
        <p className="border-t py-4 text-xs text-muted-foreground" role="status">
          Loading phones…
        </p>
      ) : list.length > 0 ? (
        <ul className="border-t">
          {list.map((p) => {
            const on = p.notify.length > 0
            const reached = reaches.includes(p.platform)
            return (
              <Row key={p.id} icon={<Smartphone />}>
                <div className="flex flex-col gap-0.5 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
                  <div className="min-w-0">
                    <h3 className="truncate text-sm font-medium leading-[1.125rem]">{p.label}</h3>
                    <p className="text-xs leading-[1.125rem] text-muted-foreground">{platformLabel(p)}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className="text-[11px] text-muted-foreground/75">Updated {dateLabel(p.updatedAt, true)}</span>
                    <Button variant="ghost" size="xs" disabled={removing !== null} onClick={() => void remove(p.id)}>
                      Remove
                    </Button>
                  </div>
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  <Badge on={on && reached}>{`Push notifications: ${on && reached ? "On" : "Off"}`}</Badge>
                </div>
                <p className="mt-1.5 text-xs leading-[1.125rem] text-muted-foreground/80">
                  {!reached
                    ? `This relay can't reach ${p.platform === "ios" ? "iPhones" : "Android phones"} yet: it has no push credentials for them.`
                    : on
                      ? `Alerts for ${p.notify.map((k) => KINDS[k] ?? k).join(", ")}.`
                      : "Push notifications are on, but no kinds of alert are chosen."}
                </p>
                {p.lastError ? (
                  <p className="text-xs text-destructive">Last notice failed: {p.lastError}</p>
                ) : p.lastSentAt ? (
                  <p className="text-xs text-muted-foreground/80">Last notice {dateLabel(p.lastSentAt, true)}</p>
                ) : null}
              </Row>
            )
          })}
        </ul>
      ) : phones.data ? (
        <div className="border-t">
          <EmptyList icon={<Smartphone />} title="No mobile clients">
            Phones signed in to your account with the arco app get your machines' notices here, end to end encrypted.
          </EmptyList>
        </div>
      ) : null}
    </AccountPage>
  )
}
