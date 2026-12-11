# Pulsify

Typed collaborative documents for TypeScript, with a versioned binary protocol usable from other languages.

The core implements its own CRDT engine: inline LWW registers for object fields
and an RGA for arrays and rich text. It has no runtime dependency on `json-joy`
or Yjs. `@gin-quin/codec` **2.1.0** compiles the shared application schema and
binary codecs; Pulsify also compiles field slots, value checks and copies.
Normal-looking object and array proxies address stable collaborative nodes.

Connectors exchange binary frames and version vectors. Stores accept encoded patches and query missing actor ranges
without loading the document: PostgreSQL and SQLite stores are included, and any
other database can implement the same `PatchStore` interface. A dependency-free Rust crate implements the
envelope and opaque causal journal independently.

```sh
bun install --frozen-lockfile
bun run check                 # TypeScript, API, wire fixtures, convergence, WebSocket, lifecycle
bun run test:rust             # Rust protocol fixtures and journal
bun run test:interop          # TypeScript ↔ Rust, including real document synchronization
bun run build                 # Browser-compatible ESM + declarations
bun run test:package          # Packed tarball: strict NodeNext types and Node runtime
bun x --no-install playwright install chromium
bun run test:example          # Two real browser tabs, offline edits and reconnection
bun run test:prosemirror      # ProseMirror: formatting, two tabs, offline merge and undo
bun run test:lexical          # Lexical: vanilla editor, two tabs, offline merge and undo
bun run test:runtimes         # Built package: Bun, Node 22+, Deno 2, Chromium
bun run test:workers          # Cloudflare workerd: automatic batching, array/tree moves, offline merge
bun run test:cloudflare       # Cloudflare workerd: Durable Object relay, SQLite store, reader/editor roles
bun run test:codec-local      # Isolated build against ../codec, without changing either repository
bun run test:storage        # Actual SQLite storage integration checks
bun run test:database:rust  # Native SQLite, RocksDB and LMDB contract tests
bun run test:rocksdb        # Rust RocksDB store: parity with the SQLite store, real documents
bun run bench                 # Reproducible performance report
bun run bench:crdt            # Pulsify / native json-joy / Yjs / Loro in Chrome Headless, Node and Bun
bun run bench:database        # Native Rust load: PostgreSQL / SQLite + compatible engines, in Docker
bun run dev                   # Two-tab WebSocket example at http://127.0.0.1:3000
```

The runtime script uses an installed `deno`, or the npm Deno launcher through Bun if unavailable. The example relay keeps data in memory and binds to localhost. Refreshing clients reloads from that relay; restarting it clears its documents.
The ProseMirror demo is at `http://127.0.0.1:3000/prosemirror`; bind an editor to
a `richText()` field with `bindProseMirror(view, note.body)` from
`pulsify-prosemirror` ([usage](packages/pulsify-prosemirror/README.md)).

The vanilla Lexical demo is at `http://127.0.0.1:3000/lexical`. Both editor
bindings use `richText()` and ship independently of the core. Both provide the
same `createPulsifyHistory()` plugin for collaborative undo/redo, with local
stacks and synchronized inverse operations.

- [ProseMirror binding](packages/pulsify-prosemirror/README.md)
- [Lexical binding](packages/pulsify-lexical/README.md)
- [CodeMirror binding](packages/pulsify-codemirror/README.md), for `plainText()` fields
- [Pulsify Cloud client](packages/cloud/README.md) and [server with built-in access control](packages/cloud-server/README.md)
- [Cloud session protocol and management API](docs/CLOUD.md)
- [React hook with fine-grained rendering](packages/pulsify-react/README.md)
- Reactive pulses for [Svelte](packages/pulsify-svelte/README.md), [Vue](packages/pulsify-vue/README.md) and [Solid](packages/pulsify-solid/README.md)
- Local persistence: [IndexedDB](packages/connectors/IndexedDB/README.md), [Electron (better-sqlite3)](packages/connectors/Electron/README.md), [Tauri (rusqlite)](packages/connectors/Tauri/README.md)
- [API and examples](packages/pulse/README.md)
- [Binary format and connector contract](docs/PROTOCOL.md)
- [Benchmarks, methodology and measured baseline](benchmarks/README.md)
- [Database benchmark: setup, architecture and compaction](benchmarks/database/README.md)
- [CRDT comparison and isolated proxy overhead](benchmarks/CRDT-COMPARISON.md)
- [Native core results and remaining performance limits](benchmarks/HYBRID-TRANSPORT.md)
- [Rust protocol crate](crates/pulsify-protocol/README.md)
- [Rust RocksDB store](crates/pulsify-rocksdb/README.md)
- [Operation storage: PostgreSQL, SQLite and other databases](docs/STORAGE.md)
- [Storage requirements and design notes](DATABASES.md)

## Scope

The native core supports nested objects, dense arrays, primitives, binary
values, Unicode rich text, generic ordered trees, identity-preserving array moves, immutable schema fields, migrations, two-way
materialization, subscriptions and offline synchronization. Plain strings are
atomic registers; rich text is selected explicitly with a schema annotation or
`richText()` initializer. Its positions count Unicode code points and its
formatting is available through `toDelta()`. A `plainText()` field is a
collaborative string without formatting: concurrent edits merge, assigning a
string edits only what changed, and its positions count UTF-16 code units.
A `counter()` field is a number that every peer increments, decrements or
sets: it keeps one count per actor, so concurrent changes all add up.
Plain fields and non-versioned containers exchange compact current state by
default between Pulsify 21 pulses (envelopes 5 to 7), while `versioned()`
fields, `plainText()` and `richText()` keep their exact history. Relays,
stores and connectors stay schema-free on envelopes 1 to 3.
A field keeps its last value only, so documents and databases grow with
their size rather than with their edits; `versioned()` keeps every write of
a field, with its time if asked.

The same codec schema describes stored values and typed public fields. Numeric
field slots and specialized codecs avoid repeating schema information in each
mutation. Definitions retain previous layouts for versioned migrations.
Constant fields are initialized once and reject later replacement or nested
edits; frozen fields are replaced only as a whole. Local history is encoded lazily when requested for export.

Exact envelope versions 1/2 and the optional negotiated scalar-state envelope 3
use operations version 3 throughout. Earlier operation versions are unsupported.
Authoritative journals retain every original
transaction; state-only receivers expose separate state/history vectors and can
recover omitted rows. Connection uploads and database persistence stay exact.
Every transaction
uses one contiguous actor sequence number; its separate Lamport timestamp
orders concurrent register writes. The protocol keeps row identities stable
and buffers gaps and missing dependencies. Operation format 1 from the previous
json-joy implementation is incompatible with this payload format.

The supplied relays keep bounded in-memory history. Durable adapters are
available separately through `pulsify-core/storage`; applications connect them
to their relay and acknowledge writes after committing storage. Arbitrary
snapshots, durable journal pruning, restored generations and framework adapters
are not negotiated by this protocol. The host application supplies authentication and
authorization; relays accept read-only sessions that answer uploads with
`FORBIDDEN`. `pulsify-cloud-server` is the managed deployment: one isolated actor
per root pulse, one multiplexed socket per user and root, and per-root grant
tables applied live to open sockets. The benchmark reports describe measured workloads and retained
history differences; they do not claim a universal performance ranking.

## Releases

Push the release commit to `main`, then push its matching version tag:

```sh
git push origin main
git tag vX.Y.Z
git push origin vX.Y.Z
```

The `Publish` workflow checks that the tagged commit belongs to `main` and that
the tag matches the package and Rust crate versions, then deploys
[pulsify.cloud](https://pulsify.cloud) and publishes the npm packages and Rust
crates. The Rust crates publish to crates.io in dependency order:
`pulsify-protocol`, `pulsify-sqlite`, `tauri-plugin-pulsify`, then `pulsify-rocksdb`. Versions already
published to either registry are skipped when retrying. A push to `main` without
a version tag runs checks only.

Website deployment needs the `CLOUDFLARE_API_TOKEN` GitHub Actions secret, scoped
to the Pulsify account and the `pulsify.cloud` zone. npm and crates.io use trusted
publishing through GitHub Actions and need no registry tokens in GitHub secrets.
Each Rust crate must configure `Gin-Quin/pulsify` and workflow `publish.yml` as a
trusted GitHub publisher in its crates.io settings, without an environment restriction.

## License

[Apache-2.0](LICENSE), except `packages/cloud-server` (the Pulsify Cloud
server) and `packages/cloud-service` (the hosted service built on it), under the
[Functional Source License](packages/cloud-server/LICENSE.md) (`FSL-1.1-ALv2`):
any use except a competing service, and Apache-2.0 two years after each release.

The hosted Pulsify Cloud has its own [terms](https://pulsify.cloud/legal).
