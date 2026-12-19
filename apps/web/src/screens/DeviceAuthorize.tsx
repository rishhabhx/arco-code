/**
 * /device on a relay with accounts: where arco connect sends you to let your terminal use your account. you sign in
 * if need be, check the code is the one the terminal shows, and approve or deny it (the device authorization
 * grant: the terminal only waits for the answer). a link without its code asks for it.
 */
import { Check, X } from "lucide-react"
import { type ReactNode, useEffect, useRef, useState } from "react"
import { openSignIn } from "../components/account/SignIn.tsx"
import { Logo } from "../components/sidebar/Sidebar.tsx"
import { auth } from "../lib/account.ts"
import { navigate } from "../router.ts"
import { Button } from "../ui/button.tsx"
import { Spinner } from "../ui/misc.tsx"

/** a page of its own, with one card in the middle. */
export function StandalonePage({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-dvh items-center justify-center overflow-y-auto bg-background px-4 py-10 text-foreground sm:px-6">
      <section className="dialog-glass my-auto w-full max-w-xl rounded-2xl border p-6">{children}</section>
    </div>
  )
}

export function StandaloneHeader({
  context,
  title,
  description,
}: {
  context?: ReactNode
  title: ReactNode
  description: ReactNode
}) {
  return (
    <>
      <div className="flex items-center justify-between gap-3 text-muted-foreground">
        <span className="flex items-center gap-2">
          <Logo className="size-5" />
          <span className="text-lg font-medium tracking-tight text-foreground">arco</span>
        </span>
        {context ? <span className="text-sm">{context}</span> : null}
      </div>
      <h1 className="mt-6 text-xl font-semibold leading-tight">{title}</h1>
      <div className="mt-2 text-sm text-muted-foreground">{description}</div>
    </>
  )
}

/** a code as the terminal prints it: two groups of four. */
const shown = (code: string) => {
  const c = code.replace(/[^A-Za-z0-9]/g, "").toUpperCase()
  return c.length === 8 ? `${c.slice(0, 4)}-${c.slice(4)}` : c
}

type Step =
  | { phase: "checking" }
  | { phase: "review"; client: string | null }
  | { phase: "approved" }
  | { phase: "denied" }
  | { phase: "invalid"; message: string }

/** an error from the device endpoints, in words, as a sentence. */
const said = (e: unknown, fallback: string) => {
  const x = e as { error_description?: string; message?: string } | null
  const text = (x?.error_description || x?.message || fallback).trim()
  return /[.!?]$/.test(text) ? text : `${text}.`
}

export function DeviceAuthorize({ code }: { code: string | null }) {
  const { data, isPending } = auth.useSession()
  const signedIn = Boolean(data)
  const [step, setStep] = useState<Step>({ phase: "checking" })
  const [busy, setBusy] = useState<"approve" | "deny" | null>(null)
  const asked = useRef(false)

  // signed out: the sign-in opens by itself, once.
  useEffect(() => {
    if (!code || isPending || signedIn || asked.current) return
    asked.current = true
    openSignIn()
  }, [code, isPending, signedIn])

  // signed in: claim the code for this account, which shows what's asking.
  useEffect(() => {
    if (!code || !signedIn) return
    let live = true
    setStep({ phase: "checking" })
    auth
      .device({ query: { user_code: code } })
      .then(({ data, error }) => {
        if (!live) return
        if (error) return setStep({ phase: "invalid", message: said(error, "This code isn't valid.") })
        const d = data as { status?: string; client_id?: string } | null
        if (d?.status === "approved") return setStep({ phase: "approved" })
        if (d?.status === "denied") return setStep({ phase: "denied" })
        if (d?.status !== "pending" || !d.client_id)
          return setStep({ phase: "invalid", message: "This code is already being used by another account." })
        setStep({ phase: "review", client: d.client_id })
      })
      .catch((e) => live && setStep({ phase: "invalid", message: said(e, "Couldn't check this code.") }))
    return () => {
      live = false
    }
  }, [code, signedIn])

  if (!code) return <EnterCode />

  const decide = async (approve: boolean) => {
    setBusy(approve ? "approve" : "deny")
    const r = approve ? await auth.device.approve({ userCode: code }) : await auth.device.deny({ userCode: code })
    setBusy(null)
    if (r.error) setStep({ phase: "invalid", message: said(r.error, "That didn't go through.") })
    else setStep({ phase: approve ? "approved" : "denied" })
  }

  if (step.phase === "approved")
    return (
      <StandalonePage>
        <StandaloneHeader
          context="Browser authorization"
          title="Terminal connected"
          description="You can close this tab and go back to your terminal."
        />
        <Check className="mt-6 size-6 text-success" aria-hidden="true" />
      </StandalonePage>
    )
  if (step.phase === "denied")
    return (
      <StandalonePage>
        <StandaloneHeader
          context="Browser authorization"
          title="Request denied"
          description="Your terminal won't be connected to your account. You can close this tab."
        />
        <X className="mt-6 size-6 text-muted-foreground" aria-hidden="true" />
      </StandalonePage>
    )
  if (step.phase === "invalid")
    return (
      <StandalonePage>
        <StandaloneHeader
          context="Browser authorization"
          title="This code can't be used"
          description={
            <>
              {step.message} Run <code className="font-mono text-foreground">arco connect</code> again and open the link
              it prints.
            </>
          }
        />
      </StandalonePage>
    )

  return (
    <StandalonePage>
      <StandaloneHeader
        context="Browser authorization"
        title="Connecting your terminal"
        description={
          !signedIn
            ? "Sign in to continue authorizing arco on your computer."
            : "arco on a computer asks to use your account, to link that computer to it. Approve only if you just ran arco connect and your terminal shows this code."
        }
      />
      {!signedIn ? (
        <div className="mt-6">
          <Button variant="primary" size="md" disabled={isPending} onClick={openSignIn}>
            Sign in
          </Button>
        </div>
      ) : step.phase === "checking" ? (
        <Spinner className="mt-6" />
      ) : (
        <>
          <p className="mt-6 rounded-lg border bg-code px-4 py-3 text-center font-mono text-2xl tracking-[0.2em]">
            {shown(code)}
          </p>
          <p className="mt-3 text-xs text-muted-foreground">
            Signed in as <span className="text-foreground">{data?.user.email}</span>
            {step.client ? ` · asked by ${step.client}` : ""}
          </p>
          <div className="mt-6 flex justify-end gap-2">
            <Button variant="ghost" size="md" disabled={busy !== null} onClick={() => void decide(false)}>
              {busy === "deny" ? <Spinner /> : null}
              Deny
            </Button>
            <Button variant="primary" size="md" disabled={busy !== null} onClick={() => void decide(true)}>
              {busy === "approve" ? <Spinner /> : null}
              Approve
            </Button>
          </div>
        </>
      )}
    </StandalonePage>
  )
}

/** the link came without its code: type the one the terminal shows. */
function EnterCode() {
  const [value, setValue] = useState("")
  const clean = value.replace(/[^A-Za-z0-9]/g, "").toUpperCase()
  return (
    <StandalonePage>
      <StandaloneHeader
        context="Browser authorization"
        title="Connecting your terminal"
        description="Enter the code your terminal shows after arco connect."
      />
      <form
        className="mt-6 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (clean.length >= 8) navigate(`/device?user_code=${encodeURIComponent(clean)}`, true)
        }}
      >
        <input
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="ABCD-EFGH"
          aria-label="Code from your terminal"
          autoComplete="one-time-code"
          className="h-9 min-w-0 flex-1 rounded-[var(--radius-control)] border border-input bg-background px-3 font-mono text-sm uppercase tracking-widest outline-none focus:border-ring"
        />
        <Button type="submit" variant="primary" size="md" disabled={clean.length < 8}>
          Continue
        </Button>
      </form>
    </StandalonePage>
  )
}
