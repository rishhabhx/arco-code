/**
 * the account at the foot of the sidebar: a button to sign in, or the signed-in person's picture with what they
 * can do. nothing at all when the page isn't a relay that keeps accounts.
 */
import { LogIn, LogOut, Settings } from "lucide-react"
import { auth, useAccountsHere } from "../../lib/account.ts"
import { cn } from "../../ui/cn.ts"
import { Menu, MenuItem, MenuSeparator } from "../../ui/menu.tsx"
import { toastError } from "../../ui/toast.tsx"
import { openAccount } from "./AccountDialog.tsx"
import { Avatar } from "./Avatar.tsx"
import { openSignIn } from "./SignIn.tsx"

const rowClass =
  "flex h-8 w-full items-center gap-2 rounded-md px-2 text-[13px] text-muted-foreground hover:bg-accent/60 hover:text-foreground"

/** "Sign in to arco", above the sidebar's footer, while no one is signed in. */
export function SidebarSignIn() {
  const here = useAccountsHere()
  if (!here) return null
  return <SignInRow />
}

function SignInRow() {
  const { data, isPending } = auth.useSession()
  if (isPending || data) return null
  return (
    <div className="shrink-0 px-2 pb-1">
      <button type="button" onClick={openSignIn} className={rowClass}>
        <LogIn className="size-4" />
        Sign in to arco
      </button>
    </div>
  )
}

/** the signed-in person's picture in the footer (or a page's header); a menu of their account. */
export function SidebarAvatar({ side = "top" }: { side?: "top" | "bottom" }) {
  const here = useAccountsHere()
  if (!here) return null
  return <AvatarMenu side={side} />
}

function AvatarMenu({ side }: { side: "top" | "bottom" }) {
  const { data } = auth.useSession()
  if (!data) return null
  const me = data.user
  return (
    <Menu
      side={side}
      align="end"
      trigger={
        <button
          type="button"
          aria-label="Your account"
          className={cn("rounded-lg p-1 hover:bg-accent/60 data-[popup-open]:bg-accent")}
        >
          <Avatar me={me} />
        </button>
      }
    >
      <div className="flex items-center gap-3 px-2 py-2">
        <Avatar me={me} className="size-9" />
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{me.name || me.email}</p>
          <p className="truncate text-xs text-muted-foreground">{me.email}</p>
        </div>
      </div>
      <MenuSeparator />
      <MenuItem icon={<Settings />} onClick={() => openAccount()}>
        Manage account
      </MenuItem>
      <MenuItem
        icon={<LogOut />}
        onClick={() => {
          auth.signOut().catch(toastError)
        }}
      >
        Sign out
      </MenuItem>
    </Menu>
  )
}
