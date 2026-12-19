/**
 * the daemon's requests about this host's account on a relay (arco connect): linking it, with a sign-in the CLI got
 * in the browser, and leaving. linked, the host is on the account's list on every device signed in to it, and
 * reachable through the relay.
 */
import os from "node:os"
import type { Daemon } from "../../daemon.ts"
import { saveRemote } from "../../platform/config.ts"
import { ArcoError } from "../../protocol.ts"
import { accountOf, linkHost, signOut, unlinkHost } from "../../remote/account.ts"
import { cleanLabel } from "../../remote/devices.ts"
import { relayBase } from "../../remote/relay-wire.ts"
import { type Handler, log } from "../shared.ts"
import { startListening, syncRelay } from "./remote.ts"

function relayOf(d: Daemon, given: string | undefined): string {
  const relay = (given || d.config().remote.relay || "").replace(/\/+$/, "")
  if (!relay)
    throw new ArcoError(
      "invalid_arguments",
      "Name the relay the account is on.",
      "arco connect --relay https://<relay>",
    )
  try {
    relayBase(relay)
  } catch {
    throw new ArcoError("invalid_arguments", `${relay} isn't a relay's address (https://…).`)
  }
  return relay
}

export function connectHandlers(d: Daemon) {
  return {
    /**
     * links this host to the account a sign-in token is for, then signs that token out: the host keeps which
     * account it's on, never a way to act as it. the relay becomes this host's (and the listener comes on).
     */
    "connect.link": async (_c, p: { token?: string; relay?: string; label?: string }) => {
      if (typeof p.token !== "string" || !p.token)
        throw new ArcoError("invalid_arguments", "Linking needs a sign-in: run arco connect.")
      const relay = relayOf(d, p.relay)
      try {
        const user = await accountOf(relay, p.token)
        const key = await d.devices.identity()
        const label = cleanLabel(p.label ?? os.hostname(), "host")
        const { used, limit } = await linkHost(relay, p.token, {
          hostId: d.devices.hostId(),
          label,
          userId: user.id,
          key,
        })
        const account = { relay, userId: user.id, email: user.email, name: user.name, linkedAt: Date.now() }
        d.devices.setAccount(account)
        if (d.config().remote.relay !== relay || !d.config().remote.enabled) saveRemote({ relay, enabled: true })
        d.cfg.at = 0
        startListening(d)
        syncRelay(d)
        log(`connect: linked to ${user.email}'s account on ${relay}`)
        return { account, label, used, limit }
      } finally {
        await signOut(relay, p.token)
      }
    },
    /** this host leaves its account, signing for itself; it's forgotten here even when the relay can't be reached. */
    "connect.unlink": async () => {
      const account = d.devices.account()
      if (!account) throw new ArcoError("not_found", "This host isn't linked to an account.", "arco connect")
      let unlinked = false
      let error: string | null = null
      try {
        unlinked = await unlinkHost(account.relay, { hostId: d.devices.hostId(), key: await d.devices.identity() })
      } catch (e) {
        error = (e as Error).message
      }
      d.devices.setAccount(null)
      log(`connect: left ${account.email}'s account on ${account.relay}${error ? ` (the relay: ${error})` : ""}`)
      return { account, unlinked, error }
    },
  } satisfies Record<string, Handler>
}
