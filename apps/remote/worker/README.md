# remote.univerlab.org — blind signaling relay

A tiny Cloudflare Worker that connects a browser to the user's own Canopy
host over WebRTC. It does exactly two things: prove both ends belong to the
same GitHub account, and forward opaque signaling messages between them.

## Routes

| Route | Answer |
|---|---|
| `GET /auth/login` | 302 to GitHub's authorize page (identity only, no scope) |
| `GET /auth/callback` | exchanges the code, sets the `__Host-cr_session` cookie, 302 to `/` |
| `POST /auth/logout` | revokes the session server-side, closes that session's live sockets (`4401 logged_out`), clears the cookie, 303 to `/` |
| `GET /auth/me` | `{login, uid}` for the session cookie, else 401 (`503 revocation_unavailable` when the revocation store cannot be read, as at `/ws/device` and `/turn`) |
| `GET /ws/device` | upgrades a browser socket into the user's room (cookie) |
| `GET /ws/host` | upgrades a host socket into the user's room (GitHub token issued to this app + id + label); a rejected token answers 401 and marks the host `needs_login` (with its registered label) only when tied to the host's credentials (its last verified token hash on a bare 401, or the owner's uid on a foreign-app/wrong-user check); ten rejections in ten minutes from one address answer 429 (`rate_limited`), and a GitHub outage answers 503 (`upstream`) |
| `GET /ws/probe` | public, no auth: upgrades the socket and sends `{"t":"tick","n":k}` at 5, 10, 15, 20, 25 and 30 seconds after the accept, then closes `1000` (`done`); client frames are ignored; without `Upgrade: websocket` answers 426 (`upgrade_required`) |
| `GET /turn` | `{iceServers, ttl}`: Cloudflare TURN credentials plus STUN, valid for four hours (`ttl`, in seconds) — a session cookie mints for its own room only when that room holds a connected host that passed token verification (`not_in_room` else; a device socket alone is not enough); a guest mints via `?owner=<owner_uid>` through the host's room when admitted there and that host is online (`not_in_room` else); a host bearer mints only while its own room holds a paired device and a connected host (`no_paired_device` else); at most 20 grants per uid per hour (`rate_limited`) on every path, and at most 200 credentials per UTC day in total with a per-account cap from the `TURN_DAILY_PER_ACCOUNT_MAX` deploy setting (currently 120 per account; `daily_limited` / `per_account_limited`, each with `resetAt`, 429; 503 with the global limit when the count cannot be read — see Daily budget below). A refused request records and mints nothing. A repeat from the same caller within 5 minutes of its last counted grant mints fresh credentials but is not counted again; a grant the caller abandons, or one Cloudflare fails, is released and spends nothing. A caller that leaves mid-request answers 499 (`client_closed`). The bearer half mirrors the host door: rejected tokens count per address toward the same 429, a GitHub outage answers 503 (`upstream`) |
| `POST /mcp`, `DELETE /mcp` | the Streamable HTTP MCP gateway for cloud AI clients: a scoped bearer `cnpy_<uid>_<hex>` (synced by the paired host, stored as its SHA-256 only) authenticates the call, and the owner's room relays the JSON-RPC body to that host as `mcp_req` and answers with its `mcp_res` (32 s, else 504 `host_timeout`); the relay itself answers a notification with an empty 202 and a `ping` with an empty result; a bad, expired or revoked bearer answers 401 with a `Bearer` challenge, no host online or a drop mid-call answers 503 (JSON-RPC `-32002`), 60 calls a minute per token and 10 in flight per host answer 429 (`-32029`), a body over 256 KiB answers 413, and `DELETE` with `Mcp-Session-Id` closes that session (204) |

## Daily budget

The relay counts every distinct TURN credential it issues — browsers and hosts alike — against one service-wide daily budget: 200 credentials per UTC day in total, with a per-account cap from the `TURN_DAILY_PER_ACCOUNT_MAX` deploy setting (currently 120 per account with a total of 200; 40 is only the default when the setting is absent), exact even under concurrent requests. The singleton `TurnDailyCounter` Durable Object holds the counts (a plain KV namespace would count eventually, not exactly), keyed by UTC day so they reset at midnight; restarts keep them. The per-account cap keeps one account from taking the whole day from everyone else, and the hourly per-uid window above stays as it is.

A repeat request from the same caller within 5 minutes of its last counted grant is answered with fresh credentials but is not counted again. The caller is the account uid together with how it authenticated — a host bearer, or a browser session with its declared device id — so a different device of the same account, or the same caller after 5 minutes, counts again. The 5 minute rule is stored in the daily counter object alongside the daily counts (no new store of credentials is added; credentials are never stored), and the daily total and per-account counts still cover every distinct counted grant. A grant is kept in the daily count only when the credentials reached a caller still waiting: when the caller aborts before the response is sent, or Cloudflare fails or answers something unusable, the grant is released, exactly as a failed mint releases its slot today.

Every `/turn` outcome writes one `turn_outcome` log line with the UTC time, the account uid, how it authenticated (`host` or `browser`), the device id when one was declared, the outcome (`granted_counted`, `granted_repeat`, `released_aborted`, `released_upstream`, `refused_daily`, `refused_per_account`, `refused_hourly`, `refused_unavailable`), and the account's count for the day after the outcome (null when unavailable, as on hourly refusal, when the counter cannot be read, or when a release fails). The line never carries a token, a credential, a username of a credential or an IP address.

Cost math, from Cloudflare's free 1,000 GB a month of data sent to TURN clients (0.05 USD per GB beyond): 1,000 GB / 31 days = 32 GB a day; a 4 hour credential is budgeted at 150 MB (about 10 KB/s for the whole lifetime); 32 GB / 150 MB = 214, rounded down to 200 a day, which is about 930 GB a month. The 150 MB is an assumption to correct with Cloudflare's real usage after the first month. The caps count credentials, not bytes, and five coordinated accounts can still exhaust a day — a risk accepted in exchange for keeping the remote open to every account instead of an allow-list.

Deploy configuration (`keep_vars = true` in `wrangler.toml`, and these three keys are intentionally omitted from `[vars]` so edits in the deployed service via the Cloudflare dashboard survive later deploys with no commit): `TURN_DAILY_MAX` (default `"200"`), `TURN_DAILY_PER_ACCOUNT_MAX` (default `"40"`), and `TURN_ALERT_LOGIN` (default `""`). In the deployed `canopy-remote` worker `TURN_DAILY_PER_ACCOUNT_MAX` is a secret, not a plain variable: delete the secret before creating a plain variable of the same name. When the total first reaches 80% of the global cap in a day, the relay logs a warning and pushes one owner notification to the configured account's devices through the remote's existing notifications; with no account configured only the log fires. Credential payloads are never logged.

Release order: deploy these caps only after the canopy release whose host reuses its TURN credential is published — an older host spends one credential per connection and would burn through the per-account budget on its own.

Anything else is the discovery files or the SPA fallback: `/llms.txt`,
`/sitemap.xml` and the well-known catalogue, ARD manifest and skills are
static documents (see Static assets below), extensionless paths serve the
app's `index.html` — or the markdown service summary when asked — while
unknown well-known probes and file paths no built asset holds answer `404`;
a defined path with the wrong method answers `405`. Every response carries
the relay's security headers
(CSP, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`).

One Durable Object (`UserRoom`) per GitHub user id forwards envelopes
between that user's devices and hosts: a device frame `{to:"h:<host_id>",
body}` reaches the host as `{from:"d:<conn>", body}`, and back. Devices
also get `{t:"hosts"}` whenever the host list changes: rapid changes
coalesce into one frame within 250 ms, while an attaching device gets the
current list at once. A host whose socket dropped with no live socket left
stays listed for 60 seconds as `{state:"reconnecting"}`, then one last
push drops it; a host that reconnects or is rejected with 401 leaves the
entry at once. Caps per room:
frames over 64 KiB are dropped, 8 device sockets at most, 8 guest sockets
at most, 8 host ids at most (a ninth is refused; reconnecting an attached
id replaces its socket and never counts twice), 20 `pair_init` bodies per
10 minutes, and 30 frames per 10
seconds per socket — past the budget the socket closes with 4009. Guests
connect only when a host invited their uid (`{"t":"guest_allow",
"uids":[...]}` over the host-to-room path, empty denies all). Each host
keeps its own list: one socket per guest login per host, a guest routes
only with the host that invited it, and a republished list closes only
that host's connected guests it drops with 4003 (`not_invited`),
announced to that host as `device_left`.
A replaced host socket closes with 4000 (`replaced`).

## What it stores

One KV namespace, `SESSION_REVOKED`: logout writes the session's jti here
(jti → exp, TTL 2592000 like the session itself) and verification refuses
revoked jtis; a revocation read failure refuses instead of passing.
The room closes sockets whose session expired on its alarm (`4401
session_expired`) and re-arms to the nearest expiry still open. Nothing else persists — no D1, no R2. Room state is
per-socket attachments plus the per-host guest allowlists, pair-init counters,
per-uid TURN grant stamps, the host directory (host id → owner uid,
registered label, last seen time, and SHA-256 hash of the last verified
host token — never the token itself), and the owner rooms each guest
session joined (so logout fans out past the guest's own room) in
Durable Object storage, so an evicted room wakes with its state intact;
connection ids are random UUIDs, never reused. The GitHub token is
discarded after verification, and host token verifications live at most
5 minutes in isolate memory.

## Tests

```sh
npm run test:remote-worker     # apps/remote/worker suite, in the Workers runtime via Miniflare
```

The suite covers session sign/verify and tamper rejection, OAuth state
mismatch, host checks with a mocked GitHub, routing both ways, the hosts
list on connect/disconnect, host replacement, every limit, `/turn` with a
mocked Cloudflare API, and that room state survives an eviction.
`npm test` runs it together with the validator and catalogue suites. Tests
use injected fakes (`apps/remote/worker/test/fakes.ts`), never stubbed
globals.

## One-time setup (before the first deploy)

1. **Create the GitHub OAuth App** — owner `UniverLab`, callback
   `https://remote.univerlab.org/auth/callback`. It needs no scopes:
   identity only.
2. **Bind the custom domain** — Workers & Pages → `canopy-remote` →
   Settings → Domains & Routes → *Custom Domain* →
   `remote.univerlab.org` (Cloudflare provisions the TLS certificate).
3. **Set the Worker secrets** — from `apps/remote/worker/`:
   `wrangler secret put` for `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`,
   `SESSION_SECRET`, `TURN_KEY_ID` and `TURN_KEY_API_TOKEN` (the last two
   from a Cloudflare Realtime TURN key). Never in the repo.
4. **Create the revocation namespace** — from `apps/remote/worker/`:
   `wrangler kv namespace create SESSION_REVOKED`, then put the returned
   id in `wrangler.toml` (it ships as `REPLACE_WITH_SESSION_REVOKED_KV_ID`).
   Until then logout only clears the cookie.
5. **Set the repository secret** — `CLOUDFLARE_API_TOKEN`, a token with
   *Edit Workers*. The account id is inlined in `wrangler.toml`, so no
   second secret is needed.

## Static assets

The Worker serves the built browser app (`apps/remote/web/dist`) through the
`[assets]` binding in `wrangler.toml`: `/` and any extensionless path serve
the app (the Worker fetches `index.html` through the `ASSETS` binding, so
`/pair` keeps working, with the agent Link header on the document), while
unknown well-known probes and file paths no built asset holds answer `404`.
`/`, `/auth/*`, `/ws/*`, `/turn` and `/.well-known/*` always reach the
Worker code (`run_worker_first`) — `/` rides with the Worker so the document
carries the Link header and answers markdown when asked. The discovery files
(`/llms.txt`, `/sitemap.xml`, the API catalogue, the ARD manifest, the Agent
Skills index and the skills, plus `/.well-known/oauth-protected-resource`, the
RFC 9728 metadata for the `/mcp` gateway) are static documents the Worker
embeds; there is no MCP card (canopy mcp is a local stdio server, and a card
needs a remote URL). Responses built by the Worker get the security headers from
`src/protocol.ts`; asset responses get the identical headers from the
`_headers` file in `apps/remote/web/public/`, which the deploy workflow keeps
in sync by running `npm run build:remote-web` before `wrangler deploy`.

## Deploy

`.github/workflows/release.yml`, run by hand on `main`: in the trunk-based flow
nothing deploys on merge. It runs CI again, deploys this Worker and the graphs
Worker together, then creates the tag and the GitHub release from the version
in the root `package.json`. To release, bump that version by PR, then:

```sh
gh workflow run release.yml --ref main
```

`.github/workflows/deploy-remote.yml` deploys this Worker alone (`workflow_dispatch`, from `main` only; other refs skip the job).
