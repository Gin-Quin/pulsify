import { CodeBlock } from "~/components/CodeBlock";
import { Note } from "~/components/DocsLayout";
import blog from "~/components/Blog.module.css";

const postgresStore = `import { SQL } from "bun";
import { PostgresPatchStore } from "pulsify-core/storage";

const sql = new SQL(process.env.DATABASE_URL!);
const store = new PostgresPatchStore((query, params) =>
  sql.unsafe(query, params as never[]),
);

// Run once at startup to install tables and the pulsify_append() function.
await store.initialize();

// Persist an incoming binary frame in one round trip, with zero CRDT decoding.
await store.appendEncoded(frameBytes);

// Answer a reconnecting client using only indexed actor-clock ranges.
const rows = await store.missing(docId, clientVersionVector);
const vector = await store.vector(docId);`;

const sqliteStore = `import { Database } from "bun:sqlite";
import { SqlitePatchStore } from "pulsify-core/storage";

const store = new SqlitePatchStore(new Database("pulsify.db"), {
  packAppends: true, // packs 8..64 consecutive ops per actor up to 16 KiB
});

await store.appendEncoded(frameBytes);`;

const rocksdbStore = `use pulsify_rocksdb::RocksStore;

let mut store = RocksStore::open("pulsify.rocksdb")?;
// Packs 8..64 consecutive ready operations per actor under one key (< 4 KiB)
// and commits both the packed segment and version vector in one write batch.`;

const customInterface = `import type { PatchStore } from "pulsify-core/storage";

class CustomPatchStore implements PatchStore {
  append(rows) { /* commit a batch of immutable patch rows atomically */ }
  appendEncoded(frame) { /* decode only the envelope and append */ }
  vector(docId) { /* return the contiguous causal frontier per actor */ }
  missing(docId, remoteVector) { /* return only the rows the peer lacks */ }
}`;

export default function StoreCrdtsInPostgresAndSqlite() {
	return (
		<>
			<p>
				Most CRDT tutorials end right when the hard part begins. Getting two
				browser tabs to sync over an in-memory WebSocket relay takes twenty
				lines of code. Persisting thousands of collaborative documents safely in
				PostgreSQL or SQLite without blowing up server RAM is where teams get
				stuck.
			</p>
			<p>
				The usual approach is to store each document as a single opaque binary
				blob. Whenever a client reconnects and asks for changes it missed, the
				server loads the entire blob out of the database, instantiates the CRDT
				in memory, computes a diff against the client’s state vector, and sends
				the update. On every edit, it either rewrites the whole blob or appends
				unindexed chunks that still force a full hydration on load.
			</p>
			<p>
				Pulsify takes a cleaner architectural boundary:{" "}
				<strong>
					the database stores immutable, indexed patch rows and answers sync
					queries directly, without ever loading or decoding a CRDT document on
					the server.
				</strong>
			</p>

			<h2>Why blob-based CRDT storage hurts at scale</h2>
			<p>
				Treating a CRDT as an opaque blob works for small demos, then breaks
				down under production load for three predictable reasons:
			</p>
			<ul>
				<li>
					<strong>Memory amplification:</strong> Reconnecting 500 clients to 500
					documents forces your server to hydrate 500 full CRDT graphs in RAM
					just to discover that 480 of them only missed two edits.
				</li>
				<li>
					<strong>Write amplification:</strong> Re-encoding and overwriting a
					200 KB document snapshot on every keystroke burns PostgreSQL WAL
					bandwidth and creates lock contention between concurrent editors.
				</li>
				<li>
					<strong>Tight schema coupling:</strong> If the server has to decode
					application documents to persist or diff them, every schema change
					requires coordinated server and client deploys.
				</li>
			</ul>

			<h2>The PatchStore contract: two indexed queries, zero decoding</h2>
			<p>
				In Pulsify’s binary protocol, every committed transaction produces an
				immutable row:{" "}
				<code>(docId, actor, clock, span, dependencies, bytes)</code>. The
				database never inspects <code>bytes</code> and never imports your
				application schemas or migrations.
			</p>
			<p>Two indexed operations power the entire sync protocol:</p>
			<ul>
				<li>
					<code>vector(docId)</code> returns the contiguous causal frontier per
					actor for a document.
				</li>
				<li>
					<code>missing(docId, remoteVector)</code> fetches only the rows whose{" "}
					<code>(actor, clock)</code> ranges exceed what the client already has,
					straight from the index.
				</li>
			</ul>
			<p>
				Correctness guarantees live at the storage layer too. Rows that arrive
				out of order stay dangling until their predecessors land, so a partial
				upload is never served as complete. Duplicate deliveries are idempotent,
				and conflicting forks for the same actor sequence roll back the entire
				batch atomically.
			</p>
			<CodeBlock title="PatchStore.ts" code={customInterface} />

			<h2>PostgreSQL: one round trip with pulsify_append()</h2>
			<p>
				PostgreSQL is a first-class target via <code>PostgresPatchStore</code>{" "}
				in <code>pulsify-core/storage</code>. Instead of chatting back and forth
				between Node or Bun and the database, <code>appendEncoded()</code> calls
				a single stored function, <code>pulsify_append()</code>.
			</p>
			<p>
				Inside one database round trip, <code>pulsify_append()</code> acquires a
				per-document advisory lock, inspects only neighboring actor segments,
				inserts the binary payloads as native <code>bytea[]</code> (never
				base64), and promotes any waiting rows whose causal dependencies are now
				satisfied.
			</p>
			<CodeBlock title="postgres.ts" code={postgresStore} />

			<h2>SQLite and RocksDB: packed segments for tiny footprints</h2>
			<p>
				Single-node servers, edge actors and desktop apps want embedded storage
				without network hops. Pulsify ships both <code>SqlitePatchStore</code>{" "}
				(TypeScript and Rust) and <code>pulsify-rocksdb</code> (native Rust)
				implementing the exact same causal journal contract.
			</p>
			<CodeBlock title="sqlite.ts" code={sqliteStore} />
			<p>
				When <code>packAppends: true</code> is enabled (the default in Pulsify
				Cloud), SQLite packs runs of 8 to 64 consecutive ready operations from
				the same actor into segments of up to 16 KiB inside the upload
				transaction. The relay acknowledges the client only after that
				transaction commits, while downloads unpack individual operations
				transparently.
			</p>
			<CodeBlock title="rocksdb.rs" code={rocksdbStore} />
			<p>
				The Rust <code>pulsify-rocksdb</code> crate does the same under a single
				key (keeping packed segments under 4 KiB) and commits both the packed
				segment and updated version vector in one atomic RocksDB write batch.
			</p>

			<h2>Choosing the right storage engine for your deployment</h2>
			<div class={blog.tableWrap}>
				<table>
					<thead>
						<tr>
							<th>Backend</th>
							<th>Best fit</th>
							<th>Key strength</th>
						</tr>
					</thead>
					<tbody>
						<tr>
							<td>
								<strong>PostgreSQL</strong>
							</td>
							<td>Existing Postgres infrastructure, multi-node relays</td>
							<td>
								Single-round-trip <code>pulsify_append()</code>, native{" "}
								<code>bytea[]</code>, per-document advisory locks
							</td>
						</tr>
						<tr>
							<td>
								<strong>SQLite</strong>
							</td>
							<td>
								Pulsify Cloud roots, single-node servers, Tauri and Electron
								desktop apps
							</td>
							<td>
								Zero network hop, immediate transactions, packed append segments
							</td>
						</tr>
						<tr>
							<td>
								<strong>RocksDB</strong> (Rust)
							</td>
							<td>High-throughput Rust sync services</td>
							<td>
								Atomic write batches, sub-4 KiB packed segments, native LSM
								write speed
							</td>
						</tr>
						<tr>
							<td>
								<strong>Custom PatchStore</strong>
							</td>
							<td>Internal KV stores or specialized databases</td>
							<td>
								Four small methods; zero CRDT engine code required in storage
							</td>
						</tr>
					</tbody>
				</table>
			</div>
			<Note>
				Want to compare real throughput, p50/p99 latency and on-disk storage
				across PostgreSQL, SQLite, RocksDB, LMDB, LevelDB, OrioleDB and AlloyDB
				Omni? Every measured cell is published on the{" "}
				<a href="/benchmarks#databases">database benchmarks page</a>.
			</Note>

			<h2>Self-host or let Pulsify Cloud run SQLite per root</h2>
			<p>
				Because Pulsify Cloud uses the exact same patch-row storage format as
				the self-hosted stores, you are never locked into one topology. Run
				PostgreSQL on your own cluster today, or move to one isolated SQLite
				database per user on Pulsify Cloud with a one-line connector change.
			</p>
			<ul>
				<li>
					Read the full setup guide in{" "}
					<a href="/docs/databases">Self-host: databases</a>
				</li>
				<li>
					Explore the per-user edge model in{" "}
					<a href="/blog/one-database-per-user-scalability">
						One database per user
					</a>
				</li>
				<li>
					See how Pulsify keeps stored document size bounded over time in{" "}
					<a href="/blog/bounding-crdt-history-and-storage-size">
						Why your CRDT database keeps growing
					</a>
				</li>
			</ul>
		</>
	);
}
