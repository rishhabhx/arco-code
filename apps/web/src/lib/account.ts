/**
 * the account on the relay this app is served from (services/relay/src/accounts). it's there only when the page is
 * a relay's that keeps accounts: the app a host serves, or a relay without accounts, shows none of it.
 *
 * signing in is Better Auth's client (GitHub, a passkey); the session is the relay's cookie, on its own page. the
 * account's hosts, joining them and the hosts asking to be taken go through @arco/client's RelayAccount.
 */
import { passkeyClient } from "@better-auth/passkey/client"
import { RelayAccount } from "@arco/client"
import { deviceAuthorizationClient } from "better-auth/client/plugins"
import { createAuthClient } from "better-auth/react"
import { useSyncExternalStore } from "react"

export interface AccountsHere {
  relay: string
  /** the ways in this relay offers: "github", "passkey". */
  signIn: string[]
}

let here: AccountsHere | null | undefined
const listeners = new Set<() => void>()

/** asks the page's own address whether it's a relay that keeps accounts; once. */
async function check() {
  try {
    const h = (await (await fetch("/health", { cache: "no-store" })).json()) as Record<string, unknown>
    here =
      h?.app === "arco-relay" && h.accounts === true
        ? { relay: location.origin, signIn: Array.isArray(h.signIn) ? (h.signIn as string[]) : [] }
        : null
  } catch {
    here = null
  }
  for (const fn of listeners) fn()
}
void check()

/** the relay's accounts, if this page has them: undefined while asking, null when it doesn't. */
export function useAccountsHere(): AccountsHere | null | undefined {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    () => here,
  )
}

export const auth = createAuthClient({
  baseURL: location.origin,
  plugins: [passkeyClient(), deviceAuthorizationClient()],
})

export const relayAccount = new RelayAccount(location.origin)

/** the signed-in person, as the account dialog and the sidebar show them. */
export interface Me {
  id: string
  name: string
  email: string
  image: string | null
}

/** initials for someone with no picture: the first letters of two words of their name, or of their email. */
export function initials(me: { name?: string | null; email?: string | null }): string {
  const words = (me.name || me.email || "?").split(/[\s@._-]+/).filter(Boolean)
  return ((words[0]?.[0] ?? "?") + (words[1]?.[0] ?? "")).toUpperCase()
}
