/**
 * the account's paths, the same on both relays: Better Auth's under /api/auth, and arco's own under /api. a path
 * that isn't one of these is left to the relay (null).
 */
import type { Auth } from "./options.ts"

export async function accountsRoute(req: Request, auth: Auth): Promise<Response | null> {
  const url = new URL(req.url)
  if (url.pathname.startsWith("/api/auth/")) return auth.handler(req)
  if (url.pathname === "/api/account" && req.method === "GET") {
    const s = await auth.api.getSession({ headers: req.headers })
    if (!s) return signedOut()
    const { id, name, email, image } = s.user
    return Response.json({ user: { id, name, email, image: image ?? null, plan: s.user.plan ?? "free" } })
  }
  if (url.pathname.startsWith("/api/")) return Response.json({ error: "not_found" }, { status: 404 })
  return null
}

const signedOut = () => Response.json({ error: "signed_out", message: "Sign in first." }, { status: 401 })
