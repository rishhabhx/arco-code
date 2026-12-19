/**
 * remote access: this machine as a host (serve, pair, devices, connect) and as a device of other hosts (hosts).
 */
import { ArcoError } from "@arco/core/protocol"
import { startSignIn, waitForSignIn } from "@arco/core/remote/account"
import { openUrl } from "@arco/core/platform/open-url"
import { defaultRelay, loadUserConfig } from "@arco/core/platform/config"
import type { Command, CommandModule, Ctx, OfflineCtx } from "./shared.ts"
import { boxTable, flagText, out } from "./shared.ts"
import { qrLines } from "../qr.ts"

const ago = (t: number | null) => {
  if (!t) return "never"
  const s = Math.round((Date.now() - t) / 1000)
  if (s < 60) return "just now"
  if (s < 3600) return `${Math.round(s / 60)}m ago`
  if (s < 86400) return `${Math.round(s / 3600)}h ago`
  return `${Math.round(s / 86400)}d ago`
}

/**
 * arco serve [on [--tailscale | --url <address>] | off]: whether paired devices can reach this machine, and the
 * address they reach it by from elsewhere.
 */
const serveCommand: Command = async ({ c, rest, flags, json }) => {
  const want = rest[0]
  if (want !== undefined && want !== "on" && want !== "off" && want !== "status")
    throw new ArcoError("invalid_arguments", "arco serve takes on, off or status.", "arco serve on")
  const url = flagText(flags, "url")
  const tailscale = flags.tailscale === true ? true : flags.tailscale === false ? false : undefined
  if (url !== undefined && tailscale) throw new ArcoError("invalid_arguments", "Give --tailscale or --url, not both.")
  // --relay <address> names one, --no-relay leaves it.
  const relay = flags.relay === false ? null : flagText(flags, "relay")
  const st =
    want === "on" || want === "off" || url !== undefined || tailscale !== undefined || relay !== undefined
      ? await c.request("remote.set", {
          enabled: want === undefined ? undefined : want === "on",
          tailscale,
          publicUrl: url,
          relay,
        })
      : await c.request("remote.status")
  out(json, st, () => {
    if (st.error) return `✗ Not listening: ${st.error}`
    if (!st.listening)
      return "Off: no device can reach this machine. Turn it on with arco serve on, or pair one: arco pair"
    return [
      `Listening on ${st.urls.join(", ")} (host ${st.hostId}).`,
      `${st.connected.length} device${st.connected.length === 1 ? "" : "s"} connected.`,
      st.publicUrl
        ? `Devices elsewhere reach it at ${st.publicUrl}${st.tailscale ? " (tailscale serve, on your tailnet)" : ""}.`
        : "It listens on this machine only: arco serve on --tailscale gives it an HTTPS address on your tailnet, or --url names a tunnel of your own.",
      st.relay
        ? st.relay.connected
          ? `Reachable from anywhere through the relay ${st.relay.url} (end to end encrypted).`
          : st.relay.error
            ? `✗ Not connected to the relay ${st.relay.url}: ${st.relay.error}`
            : `Connecting to the relay ${st.relay.url}…`
        : "",
      "Devices sign in with their own keys, whichever way they come. Pair one: arco pair",
    ]
      .filter(Boolean)
      .join("\n")
  })
  return st.error ? 1 : 0
}

const LOCAL = /^https?:\/\/(127\.|localhost|\[::1\])/

/** arco pair [--scope read|operate|full] [--label phone] [--minutes 5]: a one-time link a device pairs with. */
const pairCommand: Command = async ({ c, flags, json }) => {
  const minutes = flagText(flags, "minutes")
  const p = await c.request("devices.pair", {
    scope: flagText(flags, "scope"),
    label: flagText(flags, "label"),
    ttlMinutes: minutes === undefined ? undefined : Number(minutes),
  })
  out(json, p, () =>
    [
      `Pair a device with this link (once, within ${Math.round((p.expiresAt - Date.now()) / 60_000)} minutes; it can ${p.scopes.join(", ")}):`,
      "",
      ...p.urls.map((u) => `    ${u}`),
      "",
      // a phone scans the address other devices reach, when there is one.
      ...(process.stdout.isTTY
        ? [...qrLines(p.urls.find((u) => !LOCAL.test(u)) ?? p.urls[0] ?? "").map((l) => `    ${l}`), ""]
        : []),
      "On another machine running arco:  arco hosts add '<link>'",
      "Through a tunnel or tailscale serve, give the address it reaches this one by: arco hosts add '<link>' --url https://…",
      p.scopes.includes("terminal")
        ? "! This device will be able to type into terminals: that is a shell on this machine as you."
        : "",
    ]
      .filter((l, i, a) => l !== "" || a[i - 1] !== "")
      .join("\n"),
  )
  return 0
}

/**
 * arco devices [rm <id> | rename <id> <name> | requests | approve <request> [--scope s] | deny <request> |
 * approval on|off]: the devices paired with this machine, and those asking to join through its account.
 */
const devicesCommand: Command = async ({ c, rest, flags, json }) => {
  const [sub, id, ...name] = rest
  if (sub === "requests") {
    const list = await c.request("devices.requests")
    out(json, list, () =>
      list.length
        ? [
            boxTable(
              list.map((r) => [r.id, r.label, r.platform ?? "", r.email, r.thumbprint.slice(0, 8), ago(r.at)]),
              ["REQUEST", "DEVICE", "PLATFORM", "ACCOUNT", "KEY", "ASKED"],
            ),
            "Check KEY against the device, then: arco devices approve <request> (or deny <request>)",
          ].join("\n")
        : "No device is waiting to join.",
    )
    return 0
  }
  if (sub === "approve") {
    if (!id)
      throw new ArcoError("missing_argument", "Which request? It's in arco devices requests.", "arco devices requests")
    const d = await c.request("devices.approve", { id, scope: flagText(flags, "scope") })
    out(json, d, () => `${d.label} joined as ${d.id} (it can ${d.scopes.join(", ")}).`)
    return 0
  }
  if (sub === "deny") {
    if (!id)
      throw new ArcoError("missing_argument", "Which request? It's in arco devices requests.", "arco devices requests")
    const r = await c.request("devices.deny", { id })
    out(json, r, () => `Turned ${r.label} (${r.email}) away.`)
    return 0
  }
  if (sub === "approval") {
    if (id !== "on" && id !== "off")
      throw new ArcoError("invalid_arguments", "arco devices approval takes on or off.", "arco devices approval on")
    const st = await c.request("remote.set", { approveDevices: id === "on" })
    out(json, { approveDevices: st.approveDevices }, () =>
      st.approveDevices
        ? "A device joining through this machine's account waits for you to approve it here."
        : "Every device signed in to this machine's account joins at once, without asking.",
    )
    return 0
  }
  if (sub === "rm" || sub === "revoke") {
    if (!id) throw new ArcoError("missing_argument", "Which device? Its id is in arco devices.", "arco devices")
    const r = await c.request("devices.revoke", { id })
    out(json, r, () => (r.revoked ? `Revoked ${id}: it can't connect again.` : `${id} was already revoked.`))
    return 0
  }
  if (sub === "rename") {
    if (!id || !name.length) throw new ArcoError("missing_argument", "arco devices rename <id> <name>", "arco devices")
    const r = await c.request("devices.rename", { id, label: name.join(" ") })
    out(json, r, () => `${id} is now ${r?.label}.`)
    return 0
  }
  if (sub !== undefined && sub !== "ls" && sub !== "list")
    throw new ArcoError("invalid_arguments", `Unknown devices command ${sub}.`, "arco devices")
  const list = await c.request("devices.list")
  out(json, list, () =>
    list.length
      ? boxTable(
          list.map((x) => [
            x.id,
            x.label,
            x.scopes.join(","),
            x.revokedAt ? "revoked" : x.connected ? "connected" : `seen ${ago(x.lastSeenAt)}`,
          ]),
          ["ID", "NAME", "CAN", "NOW"],
        )
      : "No devices paired yet. Pair one: arco pair",
  )
  if (!json) {
    const waiting = await c.request("devices.requests")
    if (waiting.length)
      process.stdout.write(
        `\n${waiting.length} device${waiting.length === 1 ? " is" : "s are"} waiting to join: arco devices requests\n`,
      )
  }
  return 0
}

/** arco hosts [add <link> [--name n] [--url u] | rm <name>]: the hosts this machine is paired with. */
async function hostsCommand({ rest, flags, json }: OfflineCtx): Promise<number> {
  const { addHost, loadHosts, removeHost } = await import("@arco/core/remote/identity")
  const [sub, arg] = rest
  if (sub === "add") {
    if (!arg) throw new ArcoError("missing_argument", "Give the link arco pair printed on the host.", "arco hosts")
    const h = await addHost(arg, { name: flagText(flags, "name"), url: flagText(flags, "url") })
    out(
      json,
      h,
      () =>
        `Paired with ${h.label} as ${h.name} (it lets this machine ${h.scopes.join(", ")}).\n\n    arco --host ${h.name}`,
    )
    return 0
  }
  if (sub === "rm" || sub === "remove") {
    if (!arg) throw new ArcoError("missing_argument", "Which host?", "arco hosts")
    const h = removeHost(arg)
    out(json, h, () => `Forgot ${h.name}. To revoke this machine there too: arco --host <it> devices rm ${h.deviceId}`)
    return 0
  }
  if (sub !== undefined && sub !== "ls" && sub !== "list")
    throw new ArcoError("invalid_arguments", `Unknown hosts command ${sub}.`, "arco hosts")
  const hosts = loadHosts()
  out(json, hosts, () =>
    hosts.length
      ? boxTable(
          hosts.map((h) => [
            h.name,
            h.label,
            h.relay && h.relay !== h.url ? `${h.url} (or its relay)` : h.relay ? `${h.url} (relay)` : h.url,
            h.scopes.join(","),
          ]),
          ["NAME", "MACHINE", "ADDRESS", "CAN"],
        )
      : "No hosts yet. On the other machine run arco pair, then here: arco hosts add '<link>'",
  )
  return 0
}

/**
 * arco connect [--relay <address>] [--label <name>] [--no-browser] [--for <email>] | off | status: links this machine to your account
 * on a relay (arco's own unless named), signing in with a code you approve in the browser. linked, it's on the account's list on every device
 * signed in to it. this machine keeps which account it's on, never a way to act as it.
 */
const connectCommand: Command = async ({ c, rest, flags, json }) => {
  const sub = rest[0]
  if (sub === "off") {
    const r = await c.request("connect.unlink")
    out(json, r, () =>
      r.error
        ? `This machine left ${r.account.email}'s account here, but the relay couldn't be told (${r.error}). Remove it on the account's page too.`
        : `This machine left ${r.account.email}'s account on ${r.account.relay}.`,
    )
    return 0
  }
  const st = await c.request("remote.status")
  if (sub === "status") {
    const a = st.account
    out(json, { account: a, relay: st.relay }, () =>
      a
        ? [
            `Linked to ${a.email}'s account on ${a.relay}.`,
            st.relay?.connected
              ? "Connected to the relay: devices signed in to the account can reach this machine."
              : st.relay?.error
                ? `✗ Not connected to the relay: ${st.relay.error}`
                : "Not connected to the relay yet.",
          ].join("\n")
        : "This machine isn't linked to an account. Link it: arco connect",
    )
    return 0
  }
  if (sub !== undefined) throw new ArcoError("invalid_arguments", "arco connect takes off or status.", "arco connect")
  // the account's relay, then this machine's, then arco's own.
  const relay = (
    flagText(flags, "relay") ??
    st.account?.relay ??
    (st.relay?.url || loadUserConfig().remote.relay || defaultRelay())
  ).replace(/\/+$/, "")
  if (!relay)
    throw new ArcoError(
      "missing_argument",
      "Name the relay your account is on.",
      "arco connect --relay https://<relay>",
    )
  const forEmail = flagText(flags, "for")
  if (forEmail !== undefined) return requestFor(c, relay, forEmail, flagText(flags, "label"), json)
  const code = await startSignIn(relay)
  const opened = flags.browser !== false && openUrl(code.url)
  process.stderr.write(
    [
      `To link this machine, sign in on the relay and approve the code ${code.userCode}:`,
      "",
      `    ${code.url}`,
      "",
      opened ? "(opened in your browser) Waiting…" : "Waiting…",
      "",
    ].join("\n"),
  )
  const token = await waitForSignIn(relay, code)
  const r = await c.request("connect.link", { token, relay, label: flagText(flags, "label") })
  out(json, r, () =>
    [
      `Linked as ${r.label} to ${r.account.email}'s account on ${relay}${r.limit === null ? "" : ` (${r.used} of ${r.limit} machines)`}.`,
      "Devices signed in to the account can reach it, end to end encrypted. Leave with: arco connect off",
    ].join("\n"),
  )
  return 0
}

/**
 * arco connect --for <email>: for a machine with no browser at hand, asks the account with that email to take it;
 * its owner approves it signed in on the relay, checking the code printed here. waits for the answer.
 */
async function requestFor(c: Ctx["c"], relay: string, email: string, label: string | undefined, json: boolean) {
  const r = await c.request("connect.request", { relay, email, label })
  // given up on here (Ctrl-C): the request is taken back, so no one approves a machine that stopped asking.
  const cancel = () => {
    void c.request("connect.cancel", { relay, requestId: r.requestId }).finally(() => process.exit(130))
  }
  process.once("SIGINT", cancel)
  process.stderr.write(
    [
      `Asked ${r.email}'s account on ${relay} to take this machine (${r.label}).`,
      `Sign in there as ${r.email}, find it among the machines waiting to join, check the code ${r.code} and approve it:`,
      "",
      `    ${r.approveUrl}`,
      "",
      "Waiting…",
      "",
    ].join("\n"),
  )
  try {
    for (;;) {
      await Bun.sleep(r.interval * 1000)
      const st = await c.request("connect.check", { relay, requestId: r.requestId })
      if (st.status === "rejected")
        throw new ArcoError("request_rejected", `${r.email}'s account turned this machine away.`)
      if (st.status === "approved" && st.account) {
        const a = st.account
        out(json, { account: a, label: r.label }, () =>
          [
            `Linked as ${r.label} to ${a.email}'s account on ${relay}.`,
            "Devices signed in to the account can reach it, end to end encrypted. Leave with: arco connect off",
          ].join("\n"),
        )
        return 0
      }
    }
  } finally {
    process.off("SIGINT", cancel)
  }
}

export const commands: CommandModule["commands"] = {
  serve: serveCommand,
  pair: pairCommand,
  devices: devicesCommand,
  connect: connectCommand,
}
export const offline: CommandModule["offline"] = { hosts: hostsCommand }
