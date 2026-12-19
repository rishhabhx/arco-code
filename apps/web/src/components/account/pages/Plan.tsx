/**
 * the account's plan and what it includes: how many machines it links, and how many it links now. everyone is on
 * the free plan for now; nothing here is paid for.
 */
import { Sparkles } from "lucide-react"
import { relayAccount } from "../../../lib/account.ts"
import { AccountPage, LoadError, RefreshButton, Row, UsageMeter, useLoad } from "../page.tsx"

const PLANS: Record<string, string> = { free: "Free" }

export function PlanPage() {
  const me = useLoad(() => relayAccount.me())
  const plan = me.data?.user.plan ?? null
  const usage = me.data?.hosts ?? null
  return (
    <AccountPage
      title="Plan"
      description="What your account includes on this relay."
      action={<RefreshButton pending={me.pending} onClick={() => void me.refresh()} />}
    >
      {me.error && <LoadError title="Couldn't load your plan" error={me.error} retry={me.refresh} />}
      {!me.data && !me.error && (
        <p className="border-t py-4 text-xs text-muted-foreground" role="status">
          Loading your plan…
        </p>
      )}
      {me.data && (
        <ul className="border-t">
          <Row icon={<Sparkles />}>
            <h3 className="truncate text-sm font-medium leading-[1.125rem]">
              {plan ? (PLANS[plan] ?? plan.charAt(0).toUpperCase() + plan.slice(1)) : "Unknown"}
            </h3>
            <p className="mt-1 text-xs leading-[1.125rem] text-muted-foreground">
              {usage?.limit == null
                ? "No limit on machines on this relay."
                : `Up to ${usage.limit} ${usage.limit === 1 ? "machine" : "machines"} linked to your account.`}{" "}
              {plan === "free" && "Everyone is on the free plan for now."}
            </p>
          </Row>
          {usage && usage.limit !== null && (
            <li className="border-t py-4">
              <UsageMeter used={usage.used} limit={usage.limit} />
            </li>
          )}
        </ul>
      )}
    </AccountPage>
  )
}
