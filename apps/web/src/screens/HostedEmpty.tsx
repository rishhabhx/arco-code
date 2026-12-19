/**
 * the first screen on a relay that keeps accounts, before this device has any computer: sign in, run arco connect
 * on the computer, then pick it here. a pairing link still works too.
 */
import { Check, Copy } from "lucide-react"
import { type ReactNode, useState } from "react"
import { AccountHostRows } from "../components/account/AccountHosts.tsx"
import { SidebarAvatar } from "../components/account/SidebarAccount.tsx"
import { openSignIn } from "../components/account/SignIn.tsx"
import { auth } from "../lib/account.ts"
import { navigate } from "../router.ts"
import { Button } from "../ui/button.tsx"
import { HOSTED_RELAY } from "@arco/core/remote/relay-wire"

export function HostedEmpty() {
  return (
    <div className="flex h-dvh min-h-0 flex-1 flex-col bg-background">
      <header className="safe-top flex h-12 shrink-0 items-center justify-between border-b px-4">
        <span className="text-sm font-medium text-muted-foreground/60">arco</span>
        <SidebarAvatar side="bottom" />
      </header>
      <div className="flex flex-1 items-center justify-center p-6">
        <div className="flex w-full max-w-sm flex-col items-center gap-6 text-center">
          <div>
            <h1 className="text-lg font-semibold">No computer connected</h1>
            <p className="mt-1 text-sm text-muted-foreground">Your agents run on your computer.</p>
          </div>
          <ol className="w-full space-y-4 text-left text-sm">
            <Steps />
          </ol>
          <button
            type="button"
            onClick={() => navigate("/add")}
            className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
          >
            Or pair with a link
          </button>
        </div>
      </div>
    </div>
  )
}

function Steps() {
  const { data, isPending } = auth.useSession()
  return (
    <>
      <Step n={1}>
        {data ? (
          <p className="flex items-center gap-1.5 text-muted-foreground">
            <Check className="size-4" />
            Signed in
          </p>
        ) : (
          <Button variant="primary" disabled={isPending} onClick={openSignIn}>
            Sign in
          </Button>
        )}
      </Step>
      <Step n={2}>
        <p>Run on your computer:</p>
        <CommandLine
          command={location.origin === HOSTED_RELAY ? "arco connect" : `arco connect --relay ${location.origin}`}
        />
        {data ? (
          <div className="mt-4">
            <AccountHostRows empty={<p className="text-xs text-muted-foreground">Waiting for your computer…</p>} />
          </div>
        ) : null}
      </Step>
    </>
  )
}

function Step({ n, children }: { n: number; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="w-2 shrink-0 pt-1 text-muted-foreground">{n}</span>
      <div className="min-w-0 flex-1">{children}</div>
    </li>
  )
}

/** a command to run, and a button that copies it. */
export function CommandLine({ command }: { command: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="mt-2 flex items-center gap-2 rounded-lg border bg-code py-1.5 pl-3 pr-1.5">
      <code className="min-w-0 flex-1 truncate font-mono text-xs">{command}</code>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Copy"
        onClick={() =>
          void navigator.clipboard.writeText(command).then(() => {
            setCopied(true)
            setTimeout(() => setCopied(false), 1500)
          })
        }
      >
        {copied ? <Check /> : <Copy />}
      </Button>
    </div>
  )
}
