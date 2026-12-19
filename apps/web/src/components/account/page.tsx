/**
 * the parts every page of the account dialog is made of: a page with its title and an action, rows with an icon,
 * sections with a label beside them, the meter of machines in use, and a loader that a page refreshes.
 */
import { RefreshCw } from "lucide-react"
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react"
import { Button } from "../../ui/button.tsx"
import { cn } from "../../ui/cn.ts"

export function AccountPage({
  title,
  description,
  action,
  children,
}: {
  title: ReactNode
  description?: ReactNode
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <div className="w-full min-w-0 text-foreground">
      <header className="flex flex-col gap-3 pb-4 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:pr-8">
        <div className="min-w-0">
          <h2 className="text-base font-semibold leading-6">{title}</h2>
          {description ? (
            <p className="mt-1 max-w-[34rem] text-xs leading-[1.125rem] text-muted-foreground">{description}</p>
          ) : null}
        </div>
        {action ? <div className="shrink-0">{action}</div> : null}
      </header>
      {children}
    </div>
  )
}

/** a row of a list on a page: an icon in a box, then what it's about. */
export function Row({ icon, children, className }: { icon: ReactNode; children: ReactNode; className?: string }) {
  return (
    <li className={cn("border-t py-4 first:border-t-0", className)}>
      <div className="flex items-start gap-3">
        <div
          aria-hidden="true"
          className="flex size-8 shrink-0 items-center justify-center rounded-lg border bg-muted text-muted-foreground [&_svg]:size-4"
        >
          {icon}
        </div>
        <div className="min-w-0 flex-1">{children}</div>
      </div>
    </li>
  )
}

/** a section of a details page: its label on the left, what it holds on the right. */
export function Section({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2 border-t py-4 sm:flex-row sm:gap-6">
      <h3 className="shrink-0 pt-1.5 text-[13px] font-medium sm:w-44">{label}</h3>
      <div className="min-w-0 flex-1">{children}</div>
    </section>
  )
}

export function RefreshButton({
  pending,
  disabled,
  onClick,
}: {
  pending: boolean
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <Button variant="outline" disabled={disabled || pending} onClick={onClick}>
      <RefreshCw className={cn(pending && "animate-spin")} aria-hidden="true" />
      Refresh
    </Button>
  )
}

/** "2 of 3 machines linked", with one slot per machine (a bar that fills past ten). */
export function UsageMeter({ used, limit, className }: { used: number; limit: number; className?: string }) {
  const full = used >= limit
  const fill = full ? "bg-warning" : "bg-foreground/70"
  return (
    <div className={cn("flex max-w-sm flex-col gap-1.5", className)}>
      <span className={cn("text-xs tabular-nums", full ? "text-warning" : "text-foreground")}>
        {used} of {limit} {limit === 1 ? "machine" : "machines"} linked
      </span>
      <div
        role="meter"
        aria-label="Machines linked to your account"
        aria-valuemin={0}
        aria-valuemax={limit}
        aria-valuenow={used}
        className="flex h-1.5 gap-1"
      >
        {limit <= 10 ? (
          Array.from({ length: limit }, (_, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the slots are the same each time and never move
            <span key={i} className={cn("flex-1 rounded-full", i < used ? fill : "bg-accent")} />
          ))
        ) : (
          <span className="flex-1 overflow-hidden rounded-full bg-accent">
            <span className={cn("block h-full", fill)} style={{ width: `${Math.min(100, (used / limit) * 100)}%` }} />
          </span>
        )}
      </div>
    </div>
  )
}

/** what a page shows from the relay: loaded once, then again on refresh; null until it's there. */
export function useLoad<T>(load: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(true)
  const fn = useRef(load)
  fn.current = load
  const refresh = useCallback(async () => {
    setPending(true)
    try {
      setData(await fn.current())
      setError(null)
    } catch (e) {
      setError((e as Error).message || String(e))
    } finally {
      setPending(false)
    }
  }, [])
  useEffect(() => {
    void refresh()
  }, [refresh])
  return { data, error, pending, refresh, setData }
}

/** an error line for a page that couldn't load, with a way to try again. */
export function LoadError({ title, error, retry }: { title: string; error: string; retry: () => void }) {
  return (
    <div
      className="mb-4 flex flex-col gap-3 border-t border-destructive/35 py-3 text-xs sm:flex-row sm:items-center sm:justify-between"
      role="alert"
    >
      <div>
        <p className="font-medium text-destructive">{title}</p>
        <p className="mt-0.5 text-muted-foreground">{error}</p>
      </div>
      <Button size="xs" variant="outline" onClick={retry}>
        Try again
      </Button>
    </div>
  )
}

/** an empty list, said plainly, with its icon. */
export function EmptyList({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
      <div className="flex size-9 items-center justify-center rounded-lg border bg-muted text-muted-foreground [&_svg]:size-4">
        {icon}
      </div>
      <p className="text-sm font-medium">{title}</p>
      <p className="max-w-xs text-xs text-muted-foreground">{children}</p>
    </div>
  )
}

/** a Better Auth client answer as a value, or its error thrown. */
export async function must<T>(
  r: Promise<{ data: T | null; error: { message?: string; code?: string; status?: number } | null }>,
): Promise<T> {
  const { data, error } = await r
  if (error) throw Object.assign(new Error(error.message || `failed (${error.status ?? "?"})`), { code: error.code })
  return data as T
}

/** whether an error says the session is too old for this (sign in again first). */
export const tooOld = (e: unknown) => (e as { code?: string })?.code === "SESSION_EXPIRED"

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" })
const dateTimeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" })

/** a date as people read it; "unknown" for one that isn't a date. */
export function dateLabel(v: string | Date | null | undefined, withTime = false): string {
  const d = v ? new Date(v) : null
  if (!d || Number.isNaN(d.getTime())) return "unknown"
  return (withTime ? dateTimeFormat : dateFormat).format(d)
}
