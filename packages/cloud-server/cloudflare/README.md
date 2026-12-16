# pulsify-cloud-server/cloudflare

Pulsify Cloud on Cloudflare: a Worker authenticates and routes, and **one
Durable Object per root** stores the root's documents and grants in its SQLite
database. Sockets use the hibernation API and carry their own subscriptions.
A root that nobody has been connected to for a minute compacts its history
from an alarm, so that documents with long histories stay cheap to load
(`PULSIFY_COMPACT_AFTER_MS` changes the delay).

```ts
// worker.ts
export { PulsifyCloudRoot, cloudWorker as default } from "pulsify-cloud-server/cloudflare";
```

```jsonc
// wrangler.jsonc
{
  "name": "pulsify-cloud",
  "main": "worker.ts",
  "compatibility_date": "2026-11-05",
  "durable_objects": {
    "bindings": [{ "name": "PULSIFY_ROOTS", "class_name": "PulsifyCloudRoot" }]
  },
  "migrations": [{ "tag": "v1", "new_sqlite_classes": ["PulsifyCloudRoot"] }]
}
```

```sh
openssl rand -base64 48 | bunx wrangler secret put PULSIFY_TOKEN_SECRET
openssl rand -base64 48 | bunx wrangler secret put PULSIFY_API_KEY
bunx wrangler deploy
```

`handleCloudRequest(request, env)` mounts the routes in a Worker that also
serves other paths. Set `PULSIFY_JURISDICTION` (for example `eu`) before the
first deployment to keep every root in a jurisdiction.

Test against real Durable Objects with `bun run test:cloud --backend cloudflare`.

## Listing roots

`listDocuments(root)` reads IDs from that root's SQLite storage. To expose
`listRoots()` in a standalone Worker, pass your directory function in
`handleCloudRequest(request, { ...env, PULSIFY_LIST_ROOTS: listRoots })`.
It receives `(after: string, count: number)` and returns a `Promise<string[]>`
of up to `count` ordered root IDs strictly after `after` (initially empty).
The gateway verifies the API key and asks for one extra ID to detect the
last page. Without a directory this route answers `NOT_FOUND`.
