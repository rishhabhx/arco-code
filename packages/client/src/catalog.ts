/**
 * every host this device is paired with, each with its connection and sessions: what an app shows as one list.
 * one connection per host, started when the catalog opens; wake() is for the app coming back to the foreground
 * or the network changing.
 */
import type { SessionInfo } from "@arco/core/types"
import { Connection, type ConnectionOptions } from "./connection.ts"
import { Observable } from "./observable.ts"
import { ensureKey, health, PairingError, pair } from "./pairing.ts"
import { joinAccountHost, type RelayAccount } from "./account.ts"
import type { ClientStorage, DeviceKey, HostRecord } from "./storage.ts"
import { type ProjectsState, projectsStore, sessionsStore, type SessionsState } from "./stores.ts"

export interface HostView {
  host: HostRecord
  conn: Connection
  sessions: Observable<SessionsState>
  projects: Observable<ProjectsState>
  /** ask for the host's projects again (after adding or removing one). */
  reloadProjects: () => void
}

export interface CatalogSession {
  host: HostRecord
  session: SessionInfo
}

export class Catalog {
  readonly hosts = new Observable<HostView[]>([])
  private closers = new Map<string, () => void>()
  private key: DeviceKey | null = null

  constructor(
    private storage: ClientStorage,
    private opts: ConnectionOptions & { label?: string; platform?: string } = {},
  ) {}

  async open() {
    this.key = await this.storage.loadKey()
    for (const h of await this.storage.loadHosts()) this.add(h)
  }

  /** pair with a host from its link, and connect to it. */
  async pair(link: string, opts: { url?: string } = {}): Promise<HostView> {
    const host = await pair(link, this.storage, {
      label: this.opts.label,
      platform: this.opts.platform,
      WebSocket: this.opts.WebSocket,
      ...opts,
    })
    this.key = await ensureKey(this.storage)
    this.remove(host.hostId)
    return this.add(host)
  }

  /**
   * join one of an account's hosts (a person approves this device on it), and connect to it. onWaiting gets this
   * device's key's thumbprint, which the host shows beside the request.
   */
  async join(
    account: RelayAccount,
    hostId: string,
    o: { onWaiting?: (thumbprint: string) => void; signal?: AbortSignal; pollMs?: number } = {},
  ): Promise<HostView> {
    const host = await joinAccountHost(account, this.storage, hostId, {
      label: this.opts.label,
      platform: this.opts.platform,
      ...o,
    })
    this.key = await ensureKey(this.storage)
    this.remove(host.hostId)
    return this.add(host)
  }

  /**
   * reach a host this device has (joined through a relay, say) at an address of its own from now on, the relay
   * staying the way in when that address doesn't answer. the address must answer as this host: take it from the
   * host itself (remote.status), and the host's identity key is still the one it paired with.
   */
  async reachDirectly(hostId: string, url: string): Promise<HostView> {
    const all = await this.storage.loadHosts()
    const kept = all.find((h) => h.hostId === hostId)
    if (!kept) throw new PairingError("not_paired", `This device has no host ${hostId}.`)
    const at = new URL(url).origin
    const h = await health(at)
    if (h.hostId !== hostId) throw new PairingError("wrong_host", `${at} is ${h.label}, not ${kept.label}.`)
    const host: HostRecord = { ...kept, url: at }
    await this.storage.saveHosts(all.map((x) => (x.hostId === hostId ? host : x)))
    this.remove(hostId)
    return this.add(host)
  }

  /** forget a host here (it stays paired there until revoked: arco devices rm). */
  async forget(hostId: string) {
    this.remove(hostId)
    await this.storage.saveHosts((await this.storage.loadHosts()).filter((h) => h.hostId !== hostId))
  }

  wake() {
    for (const h of this.hosts.get()) void h.conn.wake()
  }

  close() {
    for (const id of [...this.closers.keys()]) this.remove(id)
  }

  get(hostId: string): HostView | undefined {
    return this.hosts.get().find((h) => h.host.hostId === hostId)
  }

  /** every host's sessions, newest first. */
  allSessions(): CatalogSession[] {
    return this.hosts
      .get()
      .flatMap((h) => h.sessions.get().sessions.map((session) => ({ host: h.host, session })))
      .sort((a, b) => b.session.createdAt - a.session.createdAt)
  }

  private add(host: HostRecord): HostView {
    if (!this.key) throw new Error("no device key")
    const conn = new Connection(host, this.key, {
      ...this.opts,
      onHostChange: (hostId, patch) => {
        void this.storage
          .loadHosts()
          .then((all) => this.storage.saveHosts(all.map((h) => (h.hostId === hostId ? { ...h, ...patch } : h))))
        this.opts.onHostChange?.(hostId, patch)
      },
    })
    const s = sessionsStore(conn)
    const p = projectsStore(conn)
    const view: HostView = { host, conn, sessions: s.state, projects: p.state, reloadProjects: p.reload }
    this.closers.set(host.hostId, () => {
      s.close()
      p.close()
      conn.stop()
    })
    this.hosts.update((l) => [...l.filter((x) => x.host.hostId !== host.hostId), view])
    conn.start()
    return view
  }

  private remove(hostId: string) {
    this.closers.get(hostId)?.()
    this.closers.delete(hostId)
    this.hosts.update((l) => l.filter((x) => x.host.hostId !== hostId))
  }
}
