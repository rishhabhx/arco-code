/**
 * how the account is kept safe: its passkeys (added here, signed in with anywhere), where it's signed in now (each
 * can be signed out), and deleting it. adding a passkey and deleting the account need a sign-in from the last day.
 */
import { KeyRound, Monitor, MoreHorizontal, Plus, Smartphone } from "lucide-react"
import { useState } from "react"
import { auth } from "../../../lib/account.ts"
import { Button } from "../../../ui/button.tsx"
import { askText } from "../../../ui/prompt.tsx"
import { Menu, MenuItem } from "../../../ui/menu.tsx"
import { Spinner } from "../../../ui/misc.tsx"
import { toast, toastError } from "../../../ui/toast.tsx"
import { openSignIn } from "../SignIn.tsx"
import { AccountPage, dateLabel, must, Section, tooOld, useLoad } from "../page.tsx"

export function SecurityPage({ onDeleted }: { onDeleted: () => void }) {
  return (
    <AccountPage title="Security">
      <Section label="Passkeys">
        <Passkeys />
      </Section>
      <Section label="Active devices">
        <Sessions />
      </Section>
      <Section label="Delete account">
        <DeleteAccount onDeleted={onDeleted} />
      </Section>
    </AccountPage>
  )
}

/** a sign-in that's too old for what was asked: sign in again, then ask again. */
function SignInAgain({ what }: { what: string }) {
  return (
    <p className="mt-2 text-xs text-muted-foreground" role="status">
      To {what}, sign in again first: your sign-in is more than a day old.{" "}
      <button
        type="button"
        className="text-foreground underline underline-offset-2"
        onClick={() => {
          void auth.signOut().then(openSignIn)
        }}
      >
        Sign in again
      </button>
    </p>
  )
}

function Passkeys() {
  const keys = useLoad(() => must(auth.passkey.listUserPasskeys()))
  const [adding, setAdding] = useState(false)
  const [stale, setStale] = useState(false)
  const add = async () => {
    setAdding(true)
    setStale(false)
    try {
      await must(auth.passkey.addPasskey({ name: deviceOf(navigator.userAgent).os }))
      await keys.refresh()
      toast("Passkey added")
    } catch (e) {
      if (tooOld(e)) setStale(true)
      else toastError(e)
    } finally {
      setAdding(false)
    }
  }
  const rename = async (id: string, was: string) => {
    const name = await askText({ title: "Rename passkey", value: was, confirm: "Save" })
    if (!name?.trim()) return
    must(auth.passkey.updatePasskey({ id, name: name.trim() }))
      .then(keys.refresh)
      .catch(toastError)
  }
  const remove = (id: string) => must(auth.passkey.deletePasskey({ id })).then(keys.refresh).catch(toastError)

  return (
    <div>
      {keys.error && <p className="pt-1.5 text-xs text-destructive">{keys.error}</p>}
      {!keys.data && !keys.error && <Spinner className="mt-2" />}
      {keys.data && keys.data.length > 0 && (
        <ul className="mb-2 flex flex-col">
          {keys.data.map((k) => (
            <li key={k.id} className="flex items-center gap-3 py-1.5">
              <KeyRound className="size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13px] font-medium">{k.name || "Passkey"}</p>
                <p className="text-xs text-muted-foreground">Added {dateLabel(k.createdAt)}</p>
              </div>
              <Menu
                align="end"
                trigger={
                  <Button variant="ghost" size="icon-sm" aria-label={`Passkey ${k.name || ""} options`}>
                    <MoreHorizontal />
                  </Button>
                }
              >
                <MenuItem onClick={() => void rename(k.id, k.name || "")}>Rename</MenuItem>
                <MenuItem danger onClick={() => void remove(k.id)}>
                  Remove
                </MenuItem>
              </Menu>
            </li>
          ))}
        </ul>
      )}
      <Button variant="ghost" disabled={adding} onClick={() => void add()}>
        {adding ? <Spinner /> : <Plus />}
        Add a passkey
      </Button>
      {stale && <SignInAgain what="add a passkey" />}
    </div>
  )
}

/** what a user agent says about the device: its system and browser, for people to tell their sessions apart. */
export function deviceOf(ua: string | null | undefined): { os: string; browser: string; mobile: boolean } {
  const s = ua ?? ""
  const os = /Windows/.test(s)
    ? "Windows"
    : /iPhone|iPad|iPod/.test(s)
      ? "iOS"
      : /Android/.test(s)
        ? "Android"
        : /Mac OS X|Macintosh/.test(s)
          ? "macOS"
          : /CrOS/.test(s)
            ? "ChromeOS"
            : /Linux/.test(s)
              ? "Linux"
              : "Unknown device"
  const v = (re: RegExp) => s.match(re)?.[1]
  const browser = v(/Edg\/(\d+)/)
    ? `Edge ${v(/Edg\/(\d+)/)}`
    : v(/OPR\/(\d+)/)
      ? `Opera ${v(/OPR\/(\d+)/)}`
      : v(/Firefox\/(\d+)/)
        ? `Firefox ${v(/Firefox\/(\d+)/)}`
        : v(/Chrome\/(\d+)/)
          ? `Chrome ${v(/Chrome\/(\d+)/)}`
          : v(/Version\/(\d+)[^ ]* (?:Mobile\/\S+ )?Safari/)
            ? `Safari ${v(/Version\/(\d+)/)}`
            : /^arco|Bun\//.test(s)
              ? "arco"
              : ""
  return { os, browser, mobile: /Mobi|iPhone|Android/.test(s) }
}

function Sessions() {
  const { data } = auth.useSession()
  const sessions = useLoad(() => must(auth.listSessions()))
  const here = data?.session.id
  const signOut = (token: string) => must(auth.revokeSession({ token })).then(sessions.refresh).catch(toastError)
  if (sessions.error) return <p className="pt-1.5 text-xs text-destructive">{sessions.error}</p>
  if (!sessions.data) return <Spinner className="mt-2" />
  const list = [...sessions.data].sort(
    (a, b) => Number(b.id === here) - Number(a.id === here) || +new Date(b.updatedAt) - +new Date(a.updatedAt),
  )
  return (
    <ul className="flex flex-col gap-3">
      {list.map((s) => {
        const d = deviceOf(s.userAgent)
        const Icon = d.mobile ? Smartphone : Monitor
        return (
          <li key={s.id} className="flex items-start gap-3">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-lg border bg-muted text-muted-foreground">
              <Icon className="size-5" />
            </div>
            <div className="min-w-0 flex-1 text-xs leading-5 text-muted-foreground">
              <p className="flex items-center gap-2 text-[13px] font-medium text-foreground">
                {d.os}
                {s.id === here && (
                  <span className="rounded-md border px-1.5 text-[11px] font-normal text-muted-foreground">
                    This device
                  </span>
                )}
              </p>
              {d.browser && <p>{d.browser}</p>}
              {s.ipAddress && <p>{s.ipAddress}</p>}
              <p>{dateLabel(s.updatedAt, true)}</p>
            </div>
            {s.id !== here && (
              <Menu
                align="end"
                trigger={
                  <Button variant="ghost" size="icon-sm" aria-label="Device options">
                    <MoreHorizontal />
                  </Button>
                }
              >
                <MenuItem danger onClick={() => void signOut(s.token)}>
                  Sign out of device
                </MenuItem>
              </Menu>
            )}
          </li>
        )
      })}
    </ul>
  )
}

const CONFIRM = "Delete account"

function DeleteAccount({ onDeleted }: { onDeleted: () => void }) {
  const [open, setOpen] = useState(false)
  const [typed, setTyped] = useState("")
  const [busy, setBusy] = useState(false)
  const [stale, setStale] = useState(false)
  if (!open)
    return (
      <Button variant="ghost" className="text-destructive! hover:bg-destructive/10" onClick={() => setOpen(true)}>
        Delete account
      </Button>
    )
  const run = async () => {
    setBusy(true)
    setStale(false)
    try {
      await must(auth.deleteUser({}))
      toast("Your account is deleted")
      onDeleted()
    } catch (e) {
      if (tooOld(e)) setStale(true)
      else toastError(e)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="rounded-lg border border-destructive/35 bg-destructive/5 p-4">
      <h4 className="text-[13px] font-semibold">Delete account</h4>
      <p className="mt-1 text-xs text-muted-foreground">
        Are you sure you want to delete your account? This can't be undone. The machines linked to it leave it; devices
        you paired with a machine directly keep working.
      </p>
      <label className="mt-4 block text-xs text-muted-foreground" htmlFor="account-delete">
        Type "{CONFIRM}" below to continue.
      </label>
      <input
        id="account-delete"
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
        autoComplete="off"
        className="mt-1.5 h-8 w-full rounded-[var(--radius-control)] border border-input bg-background px-2.5 text-[13px] outline-none focus:border-ring"
      />
      {stale && <SignInAgain what="delete your account" />}
      <div className="mt-4 flex justify-end gap-2">
        <Button
          variant="ghost"
          disabled={busy}
          onClick={() => {
            setOpen(false)
            setTyped("")
          }}
        >
          Cancel
        </Button>
        <Button variant="danger" disabled={busy || typed !== CONFIRM} onClick={() => void run()}>
          {busy ? <Spinner /> : null}
          Delete account
        </Button>
      </div>
    </div>
  )
}
