/**
 * opens an http(s) address in the person's browser, without a shell: the address is one argument to the system's
 * opener, so nothing in it is read as a command. ARCO_NO_BROWSER=1 (tests, and anyone who'd rather copy the link)
 * opens nothing. whether a browser came up isn't known; callers print the address too.
 */
import { spawn } from "node:child_process"

export function openUrl(url: string): boolean {
  if (process.env.ARCO_NO_BROWSER) return false
  const u = new URL(url)
  if (u.protocol !== "https:" && u.protocol !== "http:") return false
  const argv =
    process.platform === "win32"
      ? ["rundll32", "url.dll,FileProtocolHandler", u.href]
      : process.platform === "darwin"
        ? ["open", u.href]
        : ["xdg-open", u.href]
  try {
    const child = spawn(argv[0]!, argv.slice(1), { detached: true, stdio: "ignore", windowsHide: true })
    child.on("error", () => {})
    child.unref()
    return true
  } catch {
    return false
  }
}
