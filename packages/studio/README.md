# Pulsify Studio

Studio is the private Solid web app for exploring a Pulsify Cloud project. The Cloud dashboard lists environments, creates new ones and opens Studio on the selected environment. The environment switcher and document refresh both read from Cloud. A document stays at the snapshot you opened until you refresh or save.

## Explore a local Pulsify Cloud

Run `bun run pulsify studio` alongside `bun run pulsify dev`. This opens the bundled app on http://127.0.0.1:3346 with the local project selector. Use `bun run pulsify studio dev --definitions ./src/definitions.ts` to have Bun bundle your schemas on startup. See [the CLI options](../cloud-server/README.md#local-studio) for custom ports, offline directories and enforced read-only access. In this repository, run `bun run build` first to build the bundled app.

## Run the dashboard and hosted Studio locally

From the repository root, install with `bun install --frozen-lockfile`. Start `bun run dev:studio` and open [the sample project](http://localhost:5174/?demo=1). Both sample environments live in memory in the tab. Try editing `members/maya-chen`, reading the history of `role`, then previewing the v2 migration. Reload the tab to reset the samples.

To work against the local service, also run `bun run build` and `bun run dev:website`. Open the [dashboard](http://localhost:3000/dashboard), request a code with a local test address and enter `444444`. Use **Open Studio** on an environment. The local service runs on port 8787. Use the same hostname (`localhost`) for all three apps. If the website selected another port, set `VITE_DASHBOARD_PORT` when starting Studio.

## Connect your schemas

Pulsify Cloud stores binary patch rows with schema fingerprints. The complete layouts and migration functions live in your application. Studio can list roots and IDs, inspect storage metadata and display untyped v1 documents without any code from your project. To decode typed documents, export your application's materialized definitions, including the complete migration chain, from one browser-compatible module.

```ts
// definitions.ts
export { Member, Project, Preferences } from "./src/definitions";
```

Build the module using the same Pulsify version as Studio.

```sh
bun build ./definitions.ts --target browser --format esm --external pulsify-core --outfile ./studio.js
```

Choose **Definitions** in the sidebar and open `studio.js`. Import only code you trust. It executes in a dedicated Web Worker in this tab, with access to the documents you open. Keep the module self-contained and free of keys, network calls and side effects. Studio shares its Pulsify runtime with the module. Neither the file nor its code is uploaded. Reopen the file after a page reload or to replace the definitions.

## Inspect and update

- Filter the IDs loaded in the explorer and use **Load more** for additional pages. Each environment has its own document namespace.
- **Document** shows the stored version as a tree or JSON. Filter the tree by field, value or retention. **Schema** lists paths, types and retention for each loaded version. **History** shows retained revisions, including whole-document snapshots for fully versioned documents. Compaction can remove prior values from latest-only fields.
- A document opens without upgrading its schema. **Read only** is the default and is restored on an environment switch or definitions import. Switch to **Write mode** to edit mutable, schema-backed strings, numbers and booleans. Constants, rich text with formatting, references, maps, untyped values and structural changes are read-only.
- Each proposed change runs on an isolated copy using the actual schema. **Migrations** runs the loaded migration chain up to its latest version on that copy. The preview shows the changed top-level fields. Only confirmation submits the prepared rows. A concurrent change causes a conflict. Refresh and review the new state before trying again.

## API and deployment

The browser uses the dashboard's HttpOnly session cookie. Studio's origin can call only the Studio account routes. No project API key or token signing secret is sent to Studio. Document requests are scoped to the signed-in project and use the environment ID, including `production` for the default environment.

| Request | Query parameters | Response |
| --- | --- | --- |
| GET /account/studio | None | Project ID and environment IDs and names |
| GET /account/studio/roots | project, environment, optional after | roots and optional next cursor |
| GET /account/studio/documents | project, environment, root, optional after | documents and optional next cursor |
| GET /account/studio/document | project, environment, root, docId | Length-prefixed Pulsify sync frames, up to 32 MiB |
| POST /account/studio/document | Same as GET | Saved acknowledgement or HTTP 409 for a stale version vector |

Each sync frame has a four-byte big-endian byte length. A write carries a Pulsify update frame with the vector from the read, and requires the `X-Pulsify-Mode` header set to `write`. Studio validates application values locally. The server checks session, origin, environment, document, frame and vector, then persists and broadcasts the update on the root's normal queue. The service does not execute application code. Write mode is a UI guard for project owners.

`bun run build:studio` type-checks and builds the static site. The Wrangler configuration targets `studio.pulsify.cloud` and expects the matching API and dashboard changes. Studio is a separate web app with its own deployment command. It is not published to npm.

Run `bun test packages/studio/tests` for the inspector and definition import, and `bun run test:cloud --backend service` for the session, isolation, live write and migration checks against a temporary project in workerd.
