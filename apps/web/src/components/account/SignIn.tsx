/**
 * signing in to the relay's account, in a card like a hosted sign-in page: GitHub (name and email only, never your
 * code) or a passkey added before. opened from anywhere with openSignIn().
 */
import { KeyRound } from "lucide-react"
import { useState, useSyncExternalStore } from "react"
import { auth, useAccountsHere } from "../../lib/account.ts"
import { Button } from "../../ui/button.tsx"
import { Dialog } from "../../ui/dialog.tsx"
import { Spinner } from "../../ui/misc.tsx"
import { Logo } from "../sidebar/Sidebar.tsx"

let open = false
const fns = new Set<() => void>()
const set = (v: boolean) => {
  open = v
  for (const f of fns) f()
}
export const openSignIn = () => set(true)

export function GitHubMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={className} fill="currentColor">
      <path d="M12 .5a11.5 11.5 0 0 0-3.64 22.41c.58.1.79-.25.79-.56v-2c-3.2.7-3.88-1.37-3.88-1.37-.52-1.33-1.28-1.69-1.28-1.69-1.05-.71.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.78 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.84 1.19 3.1 0 4.42-2.7 5.39-5.26 5.68.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 12 .5Z" />
    </svg>
  )
}

export function SignInDialog() {
  const isOpen = useSyncExternalStore(
    (f) => {
      fns.add(f)
      return () => fns.delete(f)
    },
    () => open,
  )
  const here = useAccountsHere()
  const [busy, setBusy] = useState<"github" | "passkey" | null>(null)
  const [error, setError] = useState<string | null>(null)
  if (!here) return null
  const github = here.signIn.includes("github")

  const withGitHub = async () => {
    setBusy("github")
    setError(null)
    const r = await auth.signIn.social({ provider: "github", callbackURL: location.pathname + location.search })
    if (r.error) {
      setError(r.error.message ?? "GitHub sign-in didn't start.")
      setBusy(null)
    }
  }
  const withPasskey = async () => {
    setBusy("passkey")
    setError(null)
    const r = await auth.signIn.passkey()
    setBusy(null)
    if (r?.error) setError(r.error.message ?? "That passkey didn't sign you in.")
    else set(false)
  }

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(v) => {
        set(v)
        if (!v) setError(null)
      }}
      className="dialog-glass top-[14vh] w-[min(25rem,calc(100vw-2rem))] rounded-2xl p-8"
    >
      <div className="flex flex-col items-start text-start">
        <Logo className="size-8" />
        <h2 className="mt-5 text-xl font-semibold">Sign in to arco</h2>
        <p className="mt-1 text-sm text-muted-foreground">Welcome back! Please sign in to continue</p>
      </div>
      <div className="mt-6 flex flex-col gap-3">
        {github && (
          <Button
            variant="outline"
            size="md"
            className="w-full justify-center"
            disabled={busy !== null}
            onClick={withGitHub}
          >
            {busy === "github" ? <Spinner /> : <GitHubMark className="size-4" />}
            Continue with GitHub
          </Button>
        )}
        {github && (
          <div className="flex items-center gap-3 text-xs text-muted-foreground">
            <span className="h-px flex-1 bg-border" />
            or
            <span className="h-px flex-1 bg-border" />
          </div>
        )}
        <Button
          variant="outline"
          size="md"
          className="w-full justify-center"
          disabled={busy !== null}
          onClick={withPasskey}
        >
          {busy === "passkey" ? <Spinner /> : <KeyRound />}
          Sign in with a passkey
        </Button>
        {error && <p className="text-sm text-destructive">{error}</p>}
      </div>
      <p className="mt-6 text-xs leading-5 text-muted-foreground">
        {github
          ? "GitHub shares your name and email with arco, nothing else: your code and your agents' logins stay on your machines."
          : "Add a passkey from your account once you're signed in."}
      </p>
    </Dialog>
  )
}
