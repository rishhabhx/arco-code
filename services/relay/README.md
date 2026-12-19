# arco relay

Makes an arco host reachable from anywhere without opening a port. The host keeps one connection to the relay;
devices reach the host through it. Everything between a device and the host is end to end encrypted with the host's
key, so the relay passes bytes it can't read or change. The relay can also serve the web app, so a phone that scans a
pairing code opens the app on the relay and pairs there.

The wire format is in `packages/core/src/remote/relay-wire.ts`. What each connection does is in `src/endpoint.ts`,
and a room (one per host) is in `src/room.ts`.

## On your own machine (Bun)

```sh
bun run build:web                                              # the web app, if the relay should serve it
bun services/relay/src/bun.ts --port 8787 --web apps/web/dist/arco-web
arco serve --relay http://<this machine>:8787
```

## On Cloudflare (Workers and Durable Objects)

Each host's room is a Durable Object. Its sockets use the hibernation API: a room whose host is connected and quiet
sleeps, and costs nothing while it sleeps. The host's keep-alive ping is answered without waking the room.

1. Create a free Cloudflare account at dash.cloudflare.com. You don't need a domain or a card for the free plan.
2. Sign in once, then build the web app and deploy, from the repository's root:

   ```sh
   bun run --cwd services/relay login     # opens the browser once
   bun run deploy:relay                   # prints the relay's address: https://arco-relay.<you>.workers.dev
   ```

   The scripts pin wrangler to 4.172.1, the last version that runs on Node 22.12; later ones need Node 22.19.

3. On each host, run `arco serve --relay https://arco-relay.<you>.workers.dev` (arco's own relay is the default;
   `ARCO_RELAY=https://…` makes yours the default instead, and `ARCO_RELAY=off` none).

The free plan has daily limits that reset at midnight UTC: 100,000 requests to the Worker and 100,000 Durable Object
requests. WebSocket messages into a Durable Object count as one request per 20 messages, and messages it sends count
for nothing. When a limit runs out, new connections fail until the reset. It never bills you. For more, Workers Paid
costs $5 a month. To try the Worker locally without an account, run `bun run --cwd services/relay dev`.

## Accounts (optional)

With accounts on, people sign in on the relay with GitHub (it sees only their name and email, never their code) or a
passkey, and arco's CLI signs in with a code they approve in the browser. There are no passwords. A relay without
accounts works as before.

**On Cloudflare**, once, from `services/relay`:

1. Make the database: `bunx wrangler@4.172.1 d1 create arco-accounts`, then put the id it prints in place of the
   `database_id` in `wrangler.toml` (that one is arco's hosted relay's). D1's free plan allows 5 million rows read
   and 100,000 written a day.
2. Make its tables: `bun run migrate:remote` (again after each update that adds a file to `migrations/`).
3. Give it a secret that signs sign-ins, any long random string: `bunx wrangler@4.172.1 secret put BETTER_AUTH_SECRET`.
4. For GitHub sign-in, register an OAuth App at github.com/settings/developers with the callback
   `https://<your relay>/api/auth/callback/github`, then
   `bunx wrangler@4.172.1 secret put GITHUB_CLIENT_ID` and `... secret put GITHUB_CLIENT_SECRET`.
5. Deploy (`bun run deploy:relay` at the root). `/health` then says `"accounts": true`.

Signing in is rate limited by address and path, counted in a Durable Object so the limit holds across Cloudflare's
many copies of the Worker. Better Auth's own telemetry is off.

Passkeys belong to the relay's address: pick the address for good (your workers.dev one, or your own domain)
before people add them.

**On Bun:** `bun services/relay/src/bun.ts --accounts accounts.db [--public-url https://relay.example.com]`, with
`GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` set for GitHub sign-in. The tables are made at start; the secret is
kept in `accounts.db.secret` unless `BETTER_AUTH_SECRET` is set. Rate limits count by the connection's address; behind
a proxy, name the header it puts the client's address in with `--ip-header`.

### Notices on phones

A phone signed in to an account gets its machines' notices: the machine encrypts each one for that phone's own key
(Web Push's encryption, RFC 8291), and the relay hands it to Apple's or Google's push service, which can't read it
either; the phone shows a plain line ("An agent needs you") until the app opens it. Reaching phones takes the app's
publisher's credentials, so a relay of your own pushes nothing unless you build the app yourself:

- iPhones: an APNs key from developer.apple.com: `APNS_TEAM_ID`, `APNS_KEY_ID`, `APNS_KEY` (the `.p8` file's text)
  and `APNS_TOPIC` (the app's bundle id). On Cloudflare, `bunx wrangler@4.172.1 secret put` each.
- Android: a Firebase service account's JSON key as `FCM_SERVICE_ACCOUNT`.

Without them, phones can still sign up (the account's Mobile clients page lists them), and nothing is sent.

When the accounts' setup (`src/accounts/options.ts`) changes, `bun run --cwd services/relay migration <name>` writes
the next file in `migrations/`; a test checks the files make exactly the tables the setup needs.
