# Changelog

All notable changes to Pulsify are documented in this file.

## [21.2.0]

### Pulsify Studio

- Sign in to Studio with the emailed code, or open it from the Cloud dashboard, to browse documents by environment. The dashboard can also create environments and display their credentials once.
- Inspect the stored schema, tree, JSON and retained history. Load the application's definitions locally to preview schema-checked edits and migrations. Studio starts in read mode and rejects stale writes.
- Run `pulsify studio [project]` with a local Cloud server or open a stopped server's SQLite directory with `--dir`. The CLI bundles the web app and supports enforced read-only access with `--read-only`.
- Click a field name or value in the tree to copy it. Rich text values open a formatted preview. Sub-document fields link to the child document.

Pulsify 21.2 keeps the wire format and synchronization behavior of 21.0.

## [21.1.0]

### Pulsify Cloud

- Added paginated `listRoots()` and `listDocuments(root)` to the management API. The API key selects the environment. Results contain IDs only.
- Added hosted environments with independent document namespaces, API keys and token secrets. Existing URLs, credentials and data stay in production. Project owners can list, create, rename, rotate credentials and delete environments.
- The release workflow tests and deploys the Cloud API before publishing the SDK and website.

Pulsify 21.1 keeps the wire format and synchronization behavior of 21.0.

## [21.0.0]

### Protocol & Sync

- Added three client-only pulse-to-pulse envelopes (`SUPPORTED_PROTOCOL_VERSIONS = [1, 2, 3, 4, 5, 6, 7]`):
  - **Envelope 5**: extends envelope 4 with `LAST` (32) and `GAP` (64) flags so lone plain scalar and counter writes (including after a compacted gap) travel in ~24 bytes and decode back to exact rows byte for byte.
  - **Envelope 6**: lossless, schema-free columnar row batch (actor runs, Lamport deltas, relative dependencies, schema/field/ID tables, 4 modes: `GAP`, `STRUCT_SINGLE`, `STRUCT_MULTI`, `RAW`) that reconstructs every row byte for byte.
  - **Envelope 7**: state-by-default snapshot and partial delta envelope (`state` section + compact envelope-6 `history` section for `versioned()` fields and text, plus creation layout provenance for migrated objects, missing-history ranges, and chunked transfers above 8 MiB).
- State-loaded pulses cold-load directly into CRDT nodes without replaying superseded plain edits. `versioned()` fields and text (`plainText()` / `richText()`) keep their exact history (`getPulseHistory`, `snapshotPulse(pulse, { at })`, `recoverPulseHistory`).
- Migrations preserve untouched fields when their layouts widen. A non-widening change rebuilds the whole root field and drops concurrent edits from older versions anywhere under it. Pulsify 21 reads history written by Pulsify 20. Convergence is guaranteed only if no Pulsify 20 client writes after a schema migration. Upgrade every client before migrating, including for the new transport.
- Non-versioned arrays, records, maps and trees no longer have a guaranteed past after state exchange; wrap them in `versioned()` when exact history is required.
- Relays, stores, `Connection`, cloud servers and the Rust `pulsify-protocol` crate remain schema-free on envelopes 1 to 3 and reject envelopes 4 to 7 as unsupported versions.

## [20.0.0]

### Reactivity

- Added granular change notification in `pulsify-core` (`subscribePulseChanges` in `pulsify-core/bindings`) reporting exact changed nodes, property keys, key presence/structure transitions, array index ranges, counters, plain/rich text, trees, root resets and per-ID sub-pulse reference transitions without scanning all reads on unrelated edits. `subscribePulse` remains fully compatible.
- Upgraded `createPulseViews`, `pulsify-solid` (`createMutablePulse`), `pulsify-vue` (`reactivePulse`), and `pulsify-svelte` (`SveltePulse`) to true fine-grained read tracking across objects, records, materialized bindings, arrays (including moves and Solid `<For>` via `$TRACK`), maps, counters, plain/rich text, trees/tree nodes and sub-pulse references. Unrelated field changes no longer re-run effects, templates, memos/computed/derived or watchers.
- Added `Counter` and fine-grained `Map` tracking support to `pulsify-react` (`usePulse`), preserving `memo` child identity.
- Solid and Svelte pulse views attach and detach core subscriptions lazily as effects mount, drop conditional dependencies, or dispose.

Pulsify 20 uses the same wire format as Pulsify 19.

## [19.1.0]

### Agents

- `pulsify-core` ships an agent skill with the basics of Pulsify and links to the docs. `bun x pulsify-core skill` copies it into `.claude/skills` and `.agents/skills`.

Pulsify 19.1 uses the same wire format as Pulsify 19.

## [19.0.0]

### Storage

- Pulsify Cloud packs consecutive ready SQLite history rows of one actor as part of an upload's existing transaction.
- RocksDB packs eligible history rows by default. Existing rows remain readable. After the first packed write, opening the directory requires Pulsify 19. To keep writing a directory older readers can open, call `RocksStore::set_pack_appends(false)` after each open and before the first packed write.

Pulsify 19 uses the same wire format as Pulsify 18.

## [18.0.0]

### Synchronization

- Sync waits track the version held when they begin. While an upload waits for an acknowledgment, subsequent edits share one follow-up upload.
- A load waiting for selected connectors honors its deadline and abort signal after its data is ready. Valid download pages reset the request inactivity timer.
- Plain WebSocket connectors probe silent sessions after 30 seconds by default. Set `heartbeatMs: false` to disable probes. They use the existing sync request.

### Live delivery

- Pulsify Cloud and `PulseRelay` split oversized legacy broadcasts into ordered update frames and encode each batch once per negotiated envelope. Use `encodeBroadcastFrames` in a custom relay to send all frames for a broadcast.
- If Bun drops a frame, the local Cloud server closes that socket so the client reconnects and downloads the missing rows.
- The TypeScript relay and the Rust `Hub` forward stored rows to healthy sessions even if acknowledging the writer fails.

### Storage and frontend

- PostgreSQL paginates missing history with bounded keyset reads. CI runs its conformance tests against PostgreSQL 16.
- IndexedDB schema version 5 builds a clock index on existing retained values for bounded paging. Older Pulsify releases cannot open the upgraded database.
- React tracks pending pulse loads per scope and document ID. The website closes demo rooms when visitors leave their route.

The wire format is compatible with Pulsify 17.

## [17.0.0]

### Performance

Every bottleneck found by the November 2026 review was removed; each fix has a regression test.

- **Storage**:
  - SQLite and PostgreSQL serve a lagging peer through a clock index: 4,000 values one row behind went from 5.3 s to 0.1 ms.
  - Downloads are paged from one read snapshot per page (`missingPage`, `streamStoreMessage`), so a 48 MiB document no longer peaks at 110 MiB.
  - Resending packed rows, appending behind pending rows and opening a current store no longer redo work.
- **Core model**:
  - Pastes, range deletes, remote keystrokes and inserts into arrays that were once moved are linear in what they change.
  - Tree reads are cached; fractional positions stay short when siblings are appended.
- **Runtime**:
  - Writes no longer walk the document to find `sub()` references.
  - Passive readers stay `synced`.
  - `PulseMap` caches its size and order, and React compares rich text by revision.
- **Journals and relays**:
  - The Rust journal appends without cloning itself.
  - Rows still waiting for their dependencies are no longer served or re-uploaded.
  - Relays encode a broadcast once per protocol version.
- **Editors**:
  - ProseMirror and Lexical reconcile only the blocks a change touches; a keystroke in 1,000 paragraphs went from about 100 ms to 1 ms.
  - Bindings ignore writes to other fields.
- **Connectors**:
  - IndexedDB uses one transaction per upload and per connect, and one queue per document.
  - Electron serves a file-backed store from a worker thread, with a main-thread fallback.
  - Tauri sends recovery frames as raw bytes.

### Breaking changes

- **Operations**: kinds 12 (text insertion with shared attributes) and 13 (range deletion) under operations version 3. A pasted character costs about one wire byte instead of 31; peers before 17 reject these rows. An editor edit over the 1 MiB patch limit is refused locally and reverted.
- **Relays**: a relay's sync `found` and `missing` follow the ready frontier: rows waiting for a dependency are no longer served.
- **Storage schema**: a `pulsify_values_clock` index is added to SQLite and PostgreSQL; PostgreSQL drops `pulsify_rows_frontier`. Both are applied when a store opens.
- **Tauri**: `mark_deleted` takes a raw length-prefixed body; update `pulsify-tauri` and `tauri-plugin-pulsify` together.
- **Sub-pulse refs**: `ref` objects of `sub()` fields are stable per slot, so `pulse.cover === pulse.cover`; two slots that name the same child no longer share one view handle.

## [16.0.0]

### Live sub-documents & `ref.pulse` reactivity

- **Proactive descendant push on Pulsify Cloud (`watch` / `unwatch`)**:
  - Servers advertise `watch: true` in the `welcome` frame (protocol session version unchanged; backward-compatible with older clients and servers).
  - Open parent pulses with `subPulses: true` send `{"type":"watch","docId"}` so the server pushes live broadcast updates (`update`, request ID `0`) for newly created or edited descendants (`docId/…`) that the socket is authorized to read.
  - Watched prefixes survive Cloudflare Durable Object hibernation in the socket attachment (with SQLite overflow in `pulsify_cloud_watches`) and are cleared on `unwatch`, grant revocation, deletion, or disconnect.
  - `CloudConnector` buffers pushed descendant rows (bounded by document count, byte budget, and TTL) and exposes `takePushed` / `onPushed` on the `Connector` interface.
- **Zero-RTT synchronous hydration & live auto-loading**:
  - When a connected parent pulse (`subPulses: true`) applies a remote update introducing a new `sub()` reference, it synchronously hydrates the child pulse from buffered pushed rows *before* notifying parent subscribers — eliminating intermediate `ref.pulse === undefined` states.
  - Falls back to automatic asynchronous loading on non-Cloud connectors, evicted buffers, or out-of-order writes (when a parent links a child ID before the child finishes uploading).
  - Parents loaded with `subPulses: false` remain strictly lazy (no server `watch`, no auto-load).
- **Reactive `ref.pulse` transitions**:
  - `PulseRef.pulse` only returns a pulse once `meta.loaded && !meta.deleted`, preventing reads of half-loaded instances.
  - Whenever a referenced sub-pulse enters or leaves the parent's scope (live auto-load, manual `ref.load()`, deletion, or destruction), the parent notifies its subscribers (`subscribePulse`), `createPulseViews` (Vue, Solid, Svelte), and React's `usePulse`.

### Write authors & per-account scopes

- **Actor-to-account binding & per-write sender tracking on Pulsify Cloud**:
  - Added `actors` / `authors` HTTP routes, `actors` control frames, and `authors` / `subject` fields in `welcome`.
  - `cloud.actorSubject(docId, actor)` and `cloud.authors(docId)` report which account claimed each actor and whether each transaction was sent directly by that account (`verified`).
  - `createPulseScope({ identity })` isolates actors per account and prevents cross-account synchronization on a single `CloudConnector`.
