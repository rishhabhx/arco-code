/** this device's own settings: theme, notifications, and the hosts it's paired with. */
import type { HostView } from "@arco/client"
import { Bell, BellRing, Monitor, MonitorSmartphone, Moon, Plus, Sun, Trash2, Waypoints } from "lucide-react"
import { useEffect, useState } from "react"
import { ConnDot } from "../../components/sidebar/Sidebar.tsx"
import {
  accountHosts,
  joinAccountMachine,
  leaveAccountMachine,
  notJoined,
  useAccountHostsState,
} from "../../lib/accountHosts.ts"
import { useLocal } from "../../lib/local.ts"
import { askNotifications } from "../../lib/notify.ts"
import { disablePush, enablePush, pushState, pushSupported } from "../../lib/push.ts"
import { setTheme, type ThemePref, useTheme } from "../../lib/theme.ts"
import { navigate } from "../../router.ts"
import { catalog, useHosts, useLive, useObservable } from "../../state.ts"
import { Button } from "../../ui/button.tsx"
import { cn } from "../../ui/cn.ts"
import { confirm } from "../../ui/dialog.tsx"
import { Menu, MenuItem } from "../../ui/menu.tsx"
import { toast, toastError } from "../../ui/toast.tsx"
import { Tip } from "../../ui/tooltip.tsx"
import { Row, Section } from "./parts.tsx"

/** this browser's notifications from one host by web push, even while arco isn't open. */
function PushToggle({ h }: { h: HostView }) {
  const [on, setOn] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    void pushState(h).then(setOn)
  }, [h])
  if (!pushSupported()) return null
  const flip = () => {
    setBusy(true)
    ;(on ? disablePush(h) : enablePush(h))
      .then(() => {
        setOn(!on)
        toast(on ? "Push notifications off" : "Push notifications on")
      })
      .catch(toastError)
      .finally(() => setBusy(false))
  }
  return (
    <>
      {on && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() =>
            h.conn
              .request("push.test")
              .then((r) =>
                toast(
                  r.results.every((x) => x.result === "sent") ? "Test sent" : r.results.map((x) => x.result).join(", "),
                ),
              )
              .catch(toastError)
          }
        >
          Test
        </Button>
      )}
      <Tip
        content={
          on
            ? "Notifications from this host reach this browser even when arco is closed"
            : "Get this host's notifications here even when arco is closed"
        }
      >
        <Button variant={on ? "outline" : "ghost"} size="sm" disabled={busy || on === null} onClick={flip}>
          <BellRing /> {on ? "Push on" : "Push off"}
        </Button>
      </Tip>
    </>
  )
}

const originOf = (u: string) => {
  try {
    return new URL(u).origin
  } catch {
    return u
  }
}
const loopback = (u: string) => /^https?:\/\/(127\.|localhost|\[::1\])/.test(u)

/**
 * a host this device reaches only through its relay (joined from the account): reached at an address of its own
 * instead, the relay kept for when that doesn't answer. only addresses this page can open are offered: an https page
 * can't open plain ws://, and the host's loopback address is the host's alone.
 */
function PairDirectly({ h }: { h: HostView }) {
  const live = useLive(h)
  const [urls, setUrls] = useState<string[] | null>(null)
  const [busy, setBusy] = useState(false)
  const onRelay = Boolean(h.host.relay) && originOf(h.host.url) === originOf(h.host.relay ?? "")
  useEffect(() => {
    if (!onRelay || !live) return
    h.conn
      .request("remote.status")
      .then((st) => setUrls(st.urls))
      .catch(() => setUrls(null))
  }, [h, onRelay, live])
  if (!onRelay || !urls) return null
  const usable = urls.filter(
    (u) => (location.protocol !== "https:" || u.startsWith("https:")) && (!loopback(u) || loopback(location.href)),
  )
  if (!usable.length) return null
  const go = async (url: string) => {
    setBusy(true)
    try {
      await catalog.reachDirectly(h.host.hostId, url)
      toast(`Reaching ${h.host.label} at ${originOf(url)}; its relay stays behind it`)
    } catch (e) {
      toastError(e)
    } finally {
      setBusy(false)
    }
  }
  const tip = "Reach it at its own address; the relay is kept for when that doesn't answer"
  if (usable.length === 1)
    return (
      <Tip content={tip}>
        <Button variant="ghost" disabled={busy} onClick={() => void go(usable[0]!)}>
          <Waypoints /> Pair directly
        </Button>
      </Tip>
    )
  return (
    <Menu
      align="end"
      trigger={
        <Button variant="ghost" disabled={busy}>
          <Waypoints /> Pair directly
        </Button>
      }
    >
      {usable.map((u) => (
        <MenuItem key={u} onClick={() => void go(u)}>
          {originOf(u)}
        </MenuItem>
      ))}
    </Menu>
  )
}

function HostRow({ h }: { h: HostView }) {
  const st = useObservable(h.conn.state)
  return (
    <Row
      icon={<MonitorSmartphone />}
      title={
        <span className="flex items-center gap-2">
          {h.host.label}
          <ConnDot state={st} />
        </span>
      }
      detail={`${st.route === "relay" && st.phase === "live" ? `through its relay (${h.host.relay})` : h.host.url} · ${h.host.scopes.join(", ")}${st.version ? ` · arco ${st.version}` : ""}${st.error && st.phase !== "live" ? ` · ${st.error}` : ""}`}
    >
      <PairDirectly h={h} />
      <PushToggle h={h} />
      <Button
        variant="ghost"
        size="icon-sm"
        onClick={async () => {
          const ok = await confirm({
            title: `Forget ${h.host.label}?`,
            body: "This device stops connecting to it. It stays paired on the host until removed there (Settings → Devices, or arco devices rm).",
            confirm: "Forget",
            danger: true,
          })
          if (!ok) return
          // its push subscription goes with it, while it can still be told.
          await disablePush(h).catch(() => {})
          await catalog.forget(h.host.hostId)
          // one of the account's machines isn't joined here again until picked.
          if (accountHosts.get().hosts?.some((a) => a.hostId === h.host.hostId)) leaveAccountMachine(h.host.hostId)
        }}
      >
        <Trash2 />
      </Button>
    </Row>
  )
}

/** the account's machines left out on this device (removed here, or it turned this device away): each can be added. */
function LeftOutMachines() {
  const s = useAccountHostsState()
  useHosts()
  const rows = notJoined(s).filter((h) => h.left && !h.joining)
  if (!rows.length) return null
  return (
    <Section title="On your account" description="Your account's machines that aren't on this device.">
      {rows.map((h) => (
        <Row
          key={h.hostId}
          icon={<Monitor />}
          title={h.label}
          detail={`${h.left === "refused" ? "It turned this device away" : "Removed on this device"} · ${h.online ? "online" : "offline"}`}
        >
          <Button disabled={!h.online} onClick={() => joinAccountMachine(h.hostId)}>
            <Plus /> Add
          </Button>
        </Row>
      ))}
    </Section>
  )
}

export function General() {
  const theme = useTheme()
  const hosts = useHosts()
  const [notify, setNotify] = useLocal("notify", true)
  const [perm, setPerm] = useState(typeof Notification === "undefined" ? "denied" : Notification.permission)
  const themes: { id: ThemePref; label: string; icon: typeof Sun }[] = [
    { id: "light", label: "Light", icon: Sun },
    { id: "dark", label: "Dark", icon: Moon },
    { id: "system", label: "System", icon: Monitor },
  ]
  return (
    <>
      <Section title="Appearance">
        <Row title="Theme">
          <div className="flex rounded-lg border p-0.5">
            {themes.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTheme(t.id)}
                className={cn(
                  "flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[13px]",
                  theme === t.id ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
                )}
              >
                <t.icon className="size-3.5" />
                {t.label}
              </button>
            ))}
          </div>
        </Row>
      </Section>
      <Section title="Notifications">
        <Row
          icon={<Bell />}
          title="When a thread needs you or finishes"
          detail={
            perm === "granted"
              ? "While arco is open in this browser."
              : perm === "denied"
                ? "This browser blocks notifications for this site."
                : "Allow notifications to be told."
          }
        >
          {perm === "granted" ? (
            <input
              type="checkbox"
              checked={notify}
              onChange={(e) => setNotify(e.target.checked)}
              className="size-4 accent-[var(--primary)]"
            />
          ) : perm !== "denied" ? (
            <Button variant="primary" onClick={() => askNotifications().then(setPerm)}>
              Allow
            </Button>
          ) : null}
        </Row>
      </Section>
      <Section
        title="Hosts"
        description="The machines this device is paired with."
        right={
          <Button onClick={() => navigate("/add")}>
            <Plus /> Add host
          </Button>
        }
      >
        {hosts.map((h) => (
          <HostRow key={h.host.hostId} h={h} />
        ))}
      </Section>
      <LeftOutMachines />
    </>
  )
}
