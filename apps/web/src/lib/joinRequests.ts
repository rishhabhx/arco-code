/**
 * devices asking to join a host this device administers (through the host's account): a notice for each one, once,
 * with a way to the host's devices page, where it's approved or turned away. a host tells only devices with the
 * admin scope who's asking, so only those are watched.
 */
import { navigate } from "../router.ts"
import { catalog } from "../state.ts"
import { toast } from "../ui/toast.tsx"
import { writeLocal } from "./local.ts"

/** a device waiting to join, as the host shows it (devices.requests). */
export interface JoinRequest {
  id: string
  email: string
  name: string
  label: string
  platform: string | null
  /** its key's thumbprint: the device shows the same. */
  thumbprint: string
  at: number
}

/** the devices page of one host, where its waiting devices are. */
export function openJoinRequests(hostId: string) {
  writeLocal("settings.host", hostId)
  navigate("/settings/devices")
}

let started = false

export function startJoinNotices() {
  if (started) return
  started = true
  const watched = new Set<string>()
  const told = new Set<string>()
  const watch = () => {
    for (const h of catalog.hosts.get()) {
      const id = h.host.hostId
      if (watched.has(id) || !h.host.scopes.includes("admin")) continue
      watched.add(id)
      const tell = (list: JoinRequest[]) => {
        for (const r of list) {
          if (told.has(`${id}:${r.id}`)) continue
          told.add(`${id}:${r.id}`)
          toast(`${r.label} (${r.email}) wants to join ${h.host.label}`, {
            action: { label: "Review", run: () => openJoinRequests(id) },
            ms: 15_000,
          })
        }
      }
      // waiting when this device connects, and each one after.
      h.conn.onLive(() => {
        h.conn
          .request("devices.requests")
          .then((r) => tell(r as JoinRequest[]))
          .catch(() => {})
      })
      h.conn.on("devices.requests", (d: { requests?: JoinRequest[] }) => tell(d.requests ?? []))
    }
  }
  catalog.hosts.subscribe(watch)
  watch()
}
