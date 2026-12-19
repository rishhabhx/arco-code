/**
 * the account, in one dialog like a hosted account page: its pages on the left (Profile, Security, Mobile clients,
 * Connect, Plan) and the open one on the right. opened from the avatar menu, with openAccount(page) from anywhere, or
 * by the relay's /account link (a machine asking to join waits there), which asks to sign in first when no one is.
 */
import { Dialog as D } from "@base-ui/react/dialog"
import { Server, ShieldCheck, Smartphone, Sparkles, UserRound, X } from "lucide-react"
import { type ReactNode, useEffect, useSyncExternalStore } from "react"
import { auth, useAccountsHere } from "../../lib/account.ts"
import { useAccountMachines } from "../../lib/accountHosts.ts"
import { navigate } from "../../router.ts"
import { cn } from "../../ui/cn.ts"
import { ConnectPage } from "./pages/Connect.tsx"
import { MobileClientsPage } from "./pages/MobileClients.tsx"
import { PlanPage } from "./pages/Plan.tsx"
import { ProfilePage } from "./pages/Profile.tsx"
import { SecurityPage } from "./pages/Security.tsx"
import { openSignIn } from "./SignIn.tsx"

export type AccountPageId = "profile" | "security" | "mobile" | "connect" | "plan"

let state: { open: boolean; page: AccountPageId } = { open: false, page: "profile" }
// a page to open once someone signs in (the /account link while signed out).
let afterSignIn: AccountPageId | null = null
const fns = new Set<() => void>()
const set = (s: typeof state) => {
  state = s
  for (const f of fns) f()
}

export const openAccount = (page: AccountPageId = "profile") => set({ open: true, page })

const PAGES: { id: AccountPageId; label: string; icon: ReactNode }[] = [
  { id: "profile", label: "Profile", icon: <UserRound /> },
  { id: "security", label: "Security", icon: <ShieldCheck /> },
  { id: "mobile", label: "Mobile clients", icon: <Smartphone /> },
  { id: "connect", label: "Connect", icon: <Server /> },
  { id: "plan", label: "Plan", icon: <Sparkles /> },
]

export function AccountDialog() {
  const here = useAccountsHere()
  if (!here) return null
  return <Account />
}

function Account() {
  const s = useSyncExternalStore(
    (f) => {
      fns.add(f)
      return () => fns.delete(f)
    },
    () => state,
  )
  const { data, isPending } = auth.useSession()
  const signedIn = Boolean(data)
  // the account's machines join this device while someone is signed in.
  useAccountMachines(signedIn)

  // the relay's /account link: open the account's machines, signing in first if need be. the path stays until
  // then, so a sign-in through GitHub comes back to it.
  useEffect(() => {
    if (location.pathname === "/account") afterSignIn = "connect"
  }, [])
  useEffect(() => {
    if (isPending || !afterSignIn) return
    if (!signedIn) {
      openSignIn()
      return
    }
    openAccount(afterSignIn)
    afterSignIn = null
    if (location.pathname === "/account") navigate("/", true)
  }, [isPending, signedIn])

  const close = () => set({ ...state, open: false })
  const open = s.open && signedIn
  let page: ReactNode
  switch (s.page) {
    case "security":
      page = <SecurityPage onDeleted={close} />
      break
    case "mobile":
      page = <MobileClientsPage />
      break
    case "connect":
      page = <ConnectPage />
      break
    case "plan":
      page = <PlanPage />
      break
    default:
      page = <ProfilePage />
  }

  return (
    <D.Root open={open} onOpenChange={(v) => !v && close()}>
      <D.Portal>
        <D.Backdrop className="fixed inset-0 z-40 bg-black/50 backdrop-blur-[1px] transition-opacity duration-150 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0" />
        <D.Popup
          className={cn(
            "fixed left-1/2 top-1/2 z-50 flex h-[min(44rem,calc(100dvh-2rem))] w-[min(55rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border bg-popover text-foreground shadow-2xl outline-none transition-all duration-150 sm:flex-row",
            "data-[ending-style]:scale-[0.98] data-[ending-style]:opacity-0 data-[starting-style]:scale-[0.98] data-[starting-style]:opacity-0",
          )}
        >
          <nav className="flex shrink-0 flex-col border-b bg-sidebar p-3 sm:w-60 sm:border-b-0 sm:border-r sm:p-5">
            <div className="mb-4 hidden sm:block">
              <D.Title className="text-lg font-semibold">Account</D.Title>
              <D.Description className="text-[13px] text-muted-foreground">Manage your account info.</D.Description>
            </div>
            <div className="flex gap-1 overflow-x-auto sm:flex-col">
              {PAGES.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => set({ open: true, page: p.id })}
                  aria-current={s.page === p.id ? "page" : undefined}
                  className={cn(
                    "flex h-8 shrink-0 items-center gap-2 rounded-md px-2.5 text-[13px] text-muted-foreground hover:bg-accent hover:text-foreground [&_svg]:size-4",
                    s.page === p.id && "bg-accent font-medium text-foreground",
                  )}
                >
                  {p.icon}
                  {p.label}
                </button>
              ))}
            </div>
          </nav>
          <div className="relative min-h-0 flex-1 overflow-y-auto px-5 py-6 sm:px-8 sm:py-8">{page}</div>
          <D.Close
            aria-label="Close"
            className="absolute right-3 top-3 flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X className="size-4" />
          </D.Close>
        </D.Popup>
      </D.Portal>
    </D.Root>
  )
}
