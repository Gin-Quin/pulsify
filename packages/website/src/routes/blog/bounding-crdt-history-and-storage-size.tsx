import { CodeBlock } from "~/components/CodeBlock";
import { Note } from "~/components/DocsLayout";
import blog from "~/components/Blog.module.css";

const boundedByDefault = `import {
  counter,
  definePulse,
  getPulseHistory,
  object,
  plainText,
  versioned,
} from "pulsify-core";

export const Invoice = definePulse("Invoice", object({
  // Bounded by default: keeps only the last winning value.
  // Updating title 50,000 times does not grow the document.
  title: "string",
  cursorX: "float64",

  // Bounded per-actor counter: one entry per contributing actor,
  // regardless of how many thousands of increments occur.
  views: counter(),

  // Collaborative text only where character merging is actually needed.
  notes: plainText(),

  // Opt-in full history ONLY on fields where audit trails matter.
  status: versioned("string"),
  total: versioned("float64", { timestamps: true }),
})).materialize();

// Query historical writes on opt-in versioned fields anytime:
const changes = getPulseHistory(invoice, "total");
// [{ value: 1200, version, actor, time }, { value: 1450, version, actor, time }]`;

const restoreExample = `import { getPulseHistory, restorePulse, snapshotPulse } from "pulsify-core";

// On a versioned document, inspect past states or restore cleanly.
const versions = getPulseHistory(auditedDoc);
const monday = snapshotPulse(auditedDoc, { at: new Date("2026-11-16T09:00") });

// Restoring advances document.generation so every peer converges safely.
restorePulse(auditedDoc, versions[3]!.version);
auditedDoc.generation; // 0 at creation, increments on every restore`;

const sqlitePack = `import { Database } from "bun:sqlite";
import { SqlitePatchStore } from "pulsify-core/storage";

// Pack 8..64 consecutive ready operations per actor into segments up to 16 KiB
// while keeping exact causal history intact for offline peers.
const store = new SqlitePatchStore(new Database("pulsify.db"), {
  packAppends: true,
});`;

export default function BoundingCrdtHistoryAndStorageSize() {
	return (
		<>
			<p>
				Ask an experienced backend engineer why they hesitate to adopt CRDTs in
				production, and the first worry is almost always the same:{" "}
				<strong>unbounded growth</strong>.
			</p>
			<p>
				In many CRDT systems, every keystroke, every drag frame and every
				overwritten field leaves behind history entries or tombstones forever.
				After six months of active editing, a 20 KB settings document balloons
				into a 12 MB binary blob that slows down every page load and eats
				database disk space.
			</p>
			<p>
				Pulsify attacks CRDT bloat at four distinct layers so your documents and
				databases stay fast and predictable years into production.
			</p>

			<h2>1. Bounded fields by default, opt-in history with versioned()</h2>
			<p>
				Most fields in an application do not need an eternal audit log of every
				intermediate edit. If a user drags a card’s x-coordinate across a canvas
				2,000 times or tweaks a title twenty times, only the winning value
				matters.
			</p>
			<p>
				In Pulsify, ordinary fields keep their <strong>last value only</strong>{" "}
				in document state, so documents scale with their{" "}
				<strong>current size</strong> rather than with their total edit count.
				When you genuinely want an audit trail or time-travel history, you opt
				in explicitly per field (or per object) using <code>versioned()</code>.
			</p>
			<CodeBlock title="invoice.ts" code={boundedByDefault} />
			<p>
				Two other schema choices dramatically cut unnecessary CRDT metadata:
			</p>
			<ul>
				<li>
					<strong>Atomic strings vs. collaborative text:</strong> Plain{" "}
					<code>"string"</code> fields are single LWW registers with zero
					character tombstones. You only pay character-level RGA tracking on
					fields explicitly declared as <code>plainText()</code> or{" "}
					<code>richText()</code>.
				</li>
				<li>
					<strong>Per-actor counters:</strong> A <code>counter()</code> stores
					one tally per participating actor rather than one log entry per
					increment, so 100,000 increments from 5 peers stays tiny.
				</li>
			</ul>

			<h2>2. Condensed scalar transport without breaking exact journals</h2>
			<p>
				What happens over the network when a peer catches up after thousands of
				overwritten scalar updates?
			</p>
			<p>
				Pulsify separates <strong>authoritative causal journals</strong> from{" "}
				<strong>condensed scalar-state transfer</strong>. Producers and durable
				stores retain exact operations so offline convergence and storage
				integrity never break. On the wire, Pulsify’s negotiated scalar-state
				envelope can condense long runs of overwritten scalar writes down to
				their winning values while tracking separate state and history version
				vectors on the receiver.
			</p>
			<p>
				If a receiver ever needs the omitted intermediate operations later, its
				separate history vector lets it recover those exact rows from any full
				journal peer.
			</p>

			<h2>3. Packed append segments in SQLite and RocksDB</h2>
			<p>
				Even for exact operation journals on disk, storing every tiny 24-byte
				edit as its own standalone B-tree or LSM row wastes index overhead and
				page space.
			</p>
			<CodeBlock title="pack.ts" code={sqlitePack} />
			<p>
				With <code>packAppends: true</code> (enabled by default in Pulsify Cloud
				and in <code>pulsify-rocksdb</code>), the store packs runs of 8 to 64
				consecutive ready operations from the same actor into compact segments
				(up to 16 KiB in SQLite, under 4 KiB in RocksDB). Packing happens
				atomically inside the upload transaction and preserves every operation’s
				exact clock and dependencies.
			</p>

			<h2>4. Clean snapshots and generation-safe restores</h2>
			<p>
				When you do keep versioned history or export periodic backups,{" "}
				<code>snapshotPulse()</code> lets you inspect any historical timestamp
				or version, and <code>restorePulse()</code> rolls a document back
				cleanly by advancing its <code>generation</code> counter so every
				connected replica converges on the restored state without fighting old
				timestamps.
			</p>
			<CodeBlock title="restore.ts" code={restoreExample} />

			<h2>A quick checklist for keeping CRDT state lean</h2>
			<div class={blog.tableWrap}>
				<table>
					<thead>
						<tr>
							<th>Need</th>
							<th>Use in Pulsify</th>
							<th>Why it stays small</th>
						</tr>
					</thead>
					<tbody>
						<tr>
							<td>Titles, IDs, URLs, enums</td>
							<td>
								<code>"string"</code>
							</td>
							<td>Single LWW register, zero character tombstones</td>
						</tr>
						<tr>
							<td>Live cursors, hover state, typing indicators</td>
							<td>
								<a href="/docs/presence">Presence</a>
							</td>
							<td>Ephemeral memory-only frames, never stored on disk</td>
						</tr>
						<tr>
							<td>Votes, likes, inventory totals</td>
							<td>
								<code>counter()</code>
							</td>
							<td>One number per actor instead of one op per increment</td>
						</tr>
						<tr>
							<td>Audit trail on billing or status</td>
							<td>
								<code>versioned(...)</code>
							</td>
							<td>Retains full history only on the fields that need it</td>
						</tr>
						<tr>
							<td>Collaborative paragraphs or code</td>
							<td>
								<code>richText()</code> / <code>plainText()</code>
							</td>
							<td>Character RGA scoped strictly to text bodies</td>
						</tr>
					</tbody>
				</table>
			</div>
			<Note>
				Notice that live cursors, selections and game paddles (like in our{" "}
				<a href="/demos/pong">60 FPS Pong demo</a>) belong in{" "}
				<a href="/docs/presence">Presence</a>, not in document state. Presence
				never writes a single byte to your database.
			</Note>

			<h2>Keep learning</h2>
			<ul>
				<li>
					Read <a href="/docs/modifiers">Value modifiers</a> for{" "}
					<code>versioned()</code>, <code>constant()</code> and{" "}
					<code>frozen()</code>
				</li>
				<li>
					See how Pulsify measures on-disk database sizes in{" "}
					<a href="/benchmarks#databases">Database benchmarks</a>
				</li>
				<li>
					Learn how Pulsify isolates each user’s storage in{" "}
					<a href="/blog/one-database-per-user-scalability">
						One database per user
					</a>
				</li>
			</ul>
		</>
	);
}
