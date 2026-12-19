/**
 * the account's details: the name and picture, the email the account is known by, and the accounts it signs in
 * with (GitHub). the name is the person's to change; the email and picture come from GitHub.
 */
import { useState } from "react"
import { auth } from "../../../lib/account.ts"
import { Button } from "../../../ui/button.tsx"
import { Spinner } from "../../../ui/misc.tsx"
import { toastError } from "../../../ui/toast.tsx"
import { Avatar } from "../Avatar.tsx"
import { AccountPage, must, Section, useLoad } from "../page.tsx"
import { GitHubMark } from "../SignIn.tsx"

export function ProfilePage() {
  const { data } = auth.useSession()
  if (!data) return null
  const me = data.user
  return (
    <AccountPage title="Profile details">
      <Section label="Profile">
        <NameEditor me={me} />
      </Section>
      <Section label="Email address">
        <div className="flex h-8 items-center gap-2 text-[13px]">
          <span className="truncate">{me.email}</span>
          <span className="rounded-md border px-1.5 py-0.5 text-[11px] text-muted-foreground">Primary</span>
          {!me.emailVerified && (
            <span className="rounded-md border border-warning/40 px-1.5 py-0.5 text-[11px] text-warning">
              Unverified
            </span>
          )}
        </div>
      </Section>
      <Section label="Connected accounts">
        <ConnectedAccounts />
      </Section>
    </AccountPage>
  )
}

function NameEditor({ me }: { me: { name: string; email: string; image?: string | null } }) {
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(me.name)
  const [busy, setBusy] = useState(false)
  if (!editing)
    return (
      <div className="flex items-center gap-3">
        <Avatar me={me} className="size-10 text-xs" />
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{me.name || me.email}</span>
        <Button
          variant="ghost"
          onClick={() => {
            setName(me.name)
            setEditing(true)
          }}
        >
          Update profile
        </Button>
      </div>
    )
  const save = async () => {
    setBusy(true)
    try {
      await must(auth.updateUser({ name: name.trim() }))
      setEditing(false)
    } catch (e) {
      toastError(e)
    } finally {
      setBusy(false)
    }
  }
  return (
    <form
      className="rounded-lg border bg-muted p-4"
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      <h4 className="text-[13px] font-semibold">Update profile</h4>
      <div className="mt-3 flex items-center gap-3">
        <Avatar me={me} className="size-12 text-sm" />
        <p className="text-xs text-muted-foreground">Your picture comes from GitHub.</p>
      </div>
      <label className="mt-4 block text-xs font-medium" htmlFor="account-name">
        Name
      </label>
      <input
        id="account-name"
        value={name}
        maxLength={80}
        onChange={(e) => setName(e.target.value)}
        autoFocus
        className="mt-1.5 h-8 w-full rounded-[var(--radius-control)] border border-input bg-background px-2.5 text-[13px] outline-none focus:border-ring"
      />
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="ghost" disabled={busy} onClick={() => setEditing(false)}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={busy || !name.trim() || name.trim() === me.name}>
          {busy ? <Spinner /> : null}
          Save
        </Button>
      </div>
    </form>
  )
}

const PROVIDERS: Record<string, string> = { github: "GitHub" }

function ConnectedAccounts() {
  const accounts = useLoad(() => must(auth.listAccounts()))
  if (accounts.error) return <p className="pt-1.5 text-xs text-destructive">{accounts.error}</p>
  if (!accounts.data) return <Spinner className="mt-2" />
  const list = accounts.data.filter((a) => a.providerId in PROVIDERS)
  if (!list.length) return <p className="pt-1.5 text-xs text-muted-foreground">None</p>
  return (
    <ul className="flex flex-col gap-1">
      {list.map((a) => (
        <li key={a.id} className="flex h-8 items-center gap-2 text-[13px]">
          {a.providerId === "github" && <GitHubMark className="size-4" />}
          <span>{PROVIDERS[a.providerId]}</span>
          <span className="text-muted-foreground">· name and email only</span>
        </li>
      ))}
    </ul>
  )
}
