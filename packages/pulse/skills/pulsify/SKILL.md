---
name: pulsify
description: Basics of Pulsify, the typed CRDT framework for TypeScript (pulsify-core, pulsify-react, pulsify-vue, pulsify-solid, pulsify-svelte, pulsify-cloud). Use when code defines, creates, loads, edits, syncs or renders pulses (definePulse, createPulse, loadPulse), adds connectors, presence or migrations, or sets up Pulsify Cloud or a self-hosted relay.
---

# Pulsify

A **pulse** is a typed collaborative document that reads and writes like a plain object. Edits merge without conflicts across peers, work offline and persist through connectors. The schema is code: it gives the TypeScript type, the runtime validation and the binary layout.

Every docs page is Markdown: fetch the `.md` URLs below for details. https://pulsify.cloud/llms.txt lists them all, and https://pulsify.cloud/llms-full.txt has the whole documentation in one file.

## Define, create, edit

```ts
import { array, createPulse, definePulse, object, subscribePulse, snapshotPulse } from "pulsify-core";

export const Note = definePulse("Note", object({
  title: "string",
  tags: array("string"),
  author: object({ name: "string" }),
})).materialize(); // always end a definition with .materialize()

const note = createPulse(Note, { title: "Draft", tags: [], author: { name: "Ada" } });
subscribePulse(note, (n) => console.log(n.title)); // runs now, then after each commit
note.title = "Ready";          // validated, committed, synced
note.tags.push("review");
snapshotPulse(note);           // plain detached copy
```

- Schema builders (`object`, `array`, `record`, `map`, `tuple`, `optional`, `union`, `literal`) come from `pulsify-core`. Primitives are strings: `"string"`, `"int"`, `"float64"`, `"boolean"`, `"date"`, `"bigint"`, `"uint8Array"`…
- Plain strings are atomic (last writer wins). Use `plainText()` or `richText()` for character-level merging, `counter()` for numbers several peers change.
- Reorder arrays with `arrayOperations(arr).move(from, to)`, not splice + insert. No holes, no `delete arr[i]`.
- Modifiers: `constant(schema)`, `frozen(schema)`, `versioned(schema)`. Trees: `tree(schema)`. Child documents: `sub(Definition)` with `pulseRef(pulse)`.

Details: [Values](https://pulsify.cloud/docs/values.md), [Modifiers](https://pulsify.cloud/docs/modifiers.md), [Pulse methods](https://pulsify.cloud/docs/pulse-methods.md), [API cheat sheet](https://pulsify.cloud/docs/api.md).

## Connect and sync

```ts
import { createWebSocketConnector, loadPulse, setDefaultPulseOptions } from "pulsify-core";
import { createIndexedDbConnector } from "pulsify-indexeddb";

// Once, on the client, before the first pulse is created or loaded.
setDefaultPulseOptions({
  connectors: [
    createIndexedDbConnector({ name: "my-app" }),                 // local: answers first
    createWebSocketConnector("wss://example.com/sync?doc={docId}"), // remote
  ],
  connect: true,
});

const note = await loadPulse(Note, "note-42"); // rejects with PulseError code "NOT_FOUND" if unknown
```

- `connectPulse(pulse)` returns `{ ready, connected, synced }`. Await `.synced` when every connector must hold your edits.
- `disconnectPulse(pulse)` goes offline; edits keep working and merge on reconnection. `destroyPulse(pulse)` releases it.
- Load or create: catch `NOT_FOUND`, then `createPulse(Def, { id, ... })`.

Details: [Getting started](https://pulsify.cloud/docs/getting-started.md), [Sync and offline](https://pulsify.cloud/docs/sync.md), [Local persistence](https://pulsify.cloud/docs/local-persistence.md) (IndexedDB, Electron, Tauri).

## Rules that bite

- **Pulses are client-only.** Never create or load them during server rendering; servers only relay and store patches.
- **Never edit a published migration step.** Append `.migrateTo(schema, fn)` instead; callbacks are deterministic and return only new or changed fields. See [Migrations](https://pulsify.cloud/docs/migrations.md) and [Materialization](https://pulsify.cloud/docs/materialization.md).
- Assigning a whole object or array replaces the container: edit fields in place to keep concurrent edits.
- A reader can edit locally but the server refuses the upload: make the UI read-only.

## Frameworks and editors

Bindings make pulses reactive with fine-grained read tracking across React, Vue, Solid and Svelte: only templates, effects, memos/computed/derived or components whose read fields, array indices, map entries, structures or sub-pulse references changed re-run after a local or remote edit. React: `useLoadPulse(Def, id)` under `<Suspense>`, `usePulse(pulse)`, `usePulsePresence`.

[React](https://pulsify.cloud/docs/frontend/react.md), [Vue](https://pulsify.cloud/docs/frontend/vue.md), [Solid](https://pulsify.cloud/docs/frontend/solid.md), [Svelte](https://pulsify.cloud/docs/frontend/svelte.md), [Rich text editors](https://pulsify.cloud/docs/editors.md) (ProseMirror, Lexical, CodeMirror), [Presence](https://pulsify.cloud/docs/presence.md) (cursors, who is online).

## Servers

- **Pulsify Cloud**: `createCloudConnector({ url, token })` from `pulsify-cloud`. One root per namespace (`alice/notes/n1` lives in root `alice`); your backend signs tokens and grants access. `bun run pulsify dev` (package `pulsify-cloud-server`) runs it locally. See [How Cloud works](https://pulsify.cloud/docs/cloud.md), [Cloud authentication](https://pulsify.cloud/docs/cloud/authentication.md), [Local development](https://pulsify.cloud/docs/cloud/local.md), [Tutorial](https://pulsify.cloud/docs/cloud/tutorial.md).
- **Self-hosted**: `PulseRelay` plus a patch store from `pulsify-core/storage` in front of your database. Authorize once, before the WebSocket upgrade. See [Databases](https://pulsify.cloud/docs/databases.md) and [Authentication](https://pulsify.cloud/docs/auth.md).
