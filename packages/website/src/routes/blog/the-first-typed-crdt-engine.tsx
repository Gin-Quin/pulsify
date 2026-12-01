import { CodeBlock } from "~/components/CodeBlock";
import { Note } from "~/components/DocsLayout";
import blog from "~/components/Blog.module.css";

const untypedProblem = `// An untyped CRDT with a TypeScript wrapper looks safe at compile time:
//   interface Note { title: string; priority: number; tags: string[] }
//
// At runtime, the underlying map is still untyped. Any stale client, buggy
// script, or DevTools console can send an update that corrupts the state:
remoteMap.set("priority", "urgent"); // string written into a number field
remoteMap.set("tags", { broken: true }); // object replaces an array

// Every connected replica merges it without complaining.
// Your UI crashes with: TypeError: note.tags.map is not a function`;

const schemaDefinition = `import { array, constant, ..., versioned } from "pulsify-core";

export const Issue = definePulse(
  "Issue",
  object({
    id: constant("string"),                       // set once, immutable across peers
    title: "string",                              // atomic LWW register
    summary: plainText(),                         // collaborative UTF-16 string
    description: richText(),                      // formatted Unicode rich text
    status: union([
      literal("todo"),
      literal("in_progress"),
      literal("done"),
    ]),
    votes: counter(),                             // concurrent increments add up
    coords: frozen(tuple("float64", "float64")),  // replaced as a whole, fixed length
    tags: array("string"),
    assignee: optional("string"),
    budget: versioned("float64", { timestamps: true }), // opt-in audit history
  }),
).materialize();`;

const usageExample = `const issue = createPulse(Issue, {
  id: "ISS-42",
  title: "Ship typed CRDTs",
  summary: "Compile schemas into the sync engine",
  description: "Works offline and merges cleanly.",
  status: "todo",
  votes: 0,
  coords: [48.8566, 2.3522],
  tags: ["core"],
});

// Plain TypeScript objects and arrays, with no transaction boilerplate.
issue.title = "Ship typed CRDT engine";
issue.tags.push("v3");
issue.votes.increment();
issue.summary.insert(0, "Goal: ");

// Caught by TypeScript at compile time AND rejected at runtime:
// issue.id = "ISS-99";          // constant field
// issue.coords[0] = 0;          // frozen container
// issue.coords.push(1);         // fixed-length tuple
// issue.status = "invalid";     // outside the union`;

const migrationExample = `const issueV1 = object({
  title: "string",
  done: "boolean",
});

const issueV2 = object({
  title: "string",
  status: union([literal("todo"), literal("done")]),
});

export const Issue = definePulse("Issue", issueV1)
  .migrateTo(issueV2, (before) => ({
    title: before.title,
    status: before.done ? "done" : "todo",
  }))
  .materialize();`;

export default function FirstTypedCrdtEngine() {
	return (
		<>
			<p>
				If you have ever built a collaborative application with Yjs, Automerge
				or Loro in TypeScript, you have probably met the same friction: the CRDT
				engine itself is untyped. Documents are bags of arbitrary maps, lists
				and JSON values. To get autocomplete, you layer TypeScript interfaces or
				a proxy wrapper on top.
			</p>
			<p>
				That works right up until real users, and real networks, show up.{" "}
				<strong>
					TypeScript wrappers disappear the moment your code compiles.
				</strong>{" "}
				They protect your editor, not your documents.
			</p>
			<p>
				Pulsify takes a different path. It is the first{" "}
				<strong>typed CRDT engine</strong>: the schema is not a thin wrapper
				sitting on top of an untyped document tree. It is compiled directly into
				the CRDT runtime, the binary wire codec and the patch validator.
			</p>

			<h2>Why TypeScript wrappers over untyped CRDTs break in production</h2>
			<p>
				In a traditional REST or GraphQL backend, the server acts as a schema
				gatekeeper. Even if a buggy client sends malformed JSON, a Zod or
				Valibot check rejects the request before it ever touches the database.
			</p>
			<p>
				Local-first apps invert that model. Clients author state locally and
				exchange binary CRDT patches directly or through a lightweight relay.
				Every replica merges patches from every other replica. If the underlying
				CRDT engine does not understand your schema, any peer can corrupt a
				shared document:
			</p>
			<ul>
				<li>
					A stale mobile build writes an outdated field shape after reconnecting
					from a week offline.
				</li>
				<li>
					A bug in a background worker casts a field to the wrong type and
					broadcasts the patch.
				</li>
				<li>
					A curious user opens DevTools and injects an unexpected value into a
					synced map or array.
				</li>
			</ul>
			<CodeBlock title="untyped-crdt.ts" code={untypedProblem} />
			<p>
				Because an untyped CRDT only checks structural well-formedness, it
				dutifully merges the bad write and replicates the crash to every open
				tab. Once corrupted, a CRDT document is notoriously hard to clean up
				because the bad operation lives inside the causal history.
			</p>

			<h2>What changes when the schema lives inside the CRDT</h2>
			<p>
				In Pulsify, you define your document once with{" "}
				<code>definePulse()</code>. That single schema is compiled ahead of time
				using <code>@gin-quin/codec</code> into five tightly integrated layers:
			</p>
			<ol>
				<li>
					<strong>Inferred TypeScript types</strong> over normal-looking object
					and array proxies, with no custom <code>Y.Map</code> or{" "}
					<code>get()/set()</code> ceremony.
				</li>
				<li>
					<strong>Compiled runtime validation</strong> on both local writes and
					incoming remote patches before anything commits to state or history.
				</li>
				<li>
					<strong>Compact binary wire encoding</strong> using numeric field
					slots instead of repeating property names in every patch.
				</li>
				<li>
					<strong>Type-driven CRDT semantics</strong> where the schema declares
					exactly how concurrent edits merge for every field.
				</li>
				<li>
					<strong>Versioned schema layouts</strong> for lazy, per-document
					migrations.
				</li>
			</ol>
			<CodeBlock title="issue.ts" code={schemaDefinition} />
			<p>
				Working with an instance looks like ordinary TypeScript. Assign fields,
				push to arrays, narrow discriminated unions: every mutation records an
				exact CRDT operation under the hood:
			</p>
			<CodeBlock title="app.ts" code={usageExample} />

			<h2>A CRDT that cannot be corrupted</h2>
			<p>
				Before a local write commits, Pulsify runs the compiled validator for
				the affected field slot. Before a remote patch is applied, Pulsify
				pre-validates its payload types, modifiers, metadata and causal
				references without cloning the document.
			</p>
			<p>
				If a peer sends a string for a <code>float64</code> field, tries to
				mutate a <code>constant()</code> ID, pushes to a fixed-length{" "}
				<code>tuple()</code>, or edits inside a <code>frozen()</code> object,
				the patch is rejected rather than merged. Your application state stays
				valid by construction, even across untrusted clients.
			</p>
			<Note>
				The same contract holds on the wire: Pulsify’s server relays and
				database stores never even need to decode your application schema to
				sync patches, while every receiving replica enforces the exact schema
				rules before applying a single operation.
			</Note>

			<h2>Type-driven CRDT semantics, not one-size-fits-all JSON</h2>
			<p>
				Generic JSON CRDTs have to guess how you want data to merge, or force
				you to pick raw container types manually. With a typed CRDT engine, the
				field type declares both its shape and its conflict resolution rule:
			</p>
			<div class={blog.tableWrap}>
				<table>
					<thead>
						<tr>
							<th>Schema type</th>
							<th>Merge behavior</th>
							<th>Best for</th>
						</tr>
					</thead>
					<tbody>
						<tr>
							<td>
								<code>"string"</code>, <code>"int"</code>,{" "}
								<code>"float64"</code>, <code>"boolean"</code>
							</td>
							<td>Inline last-write-wins (LWW) register</td>
							<td>Titles, flags, URLs, numeric fields, enums</td>
						</tr>
						<tr>
							<td>
								<code>plainText()</code>
							</td>
							<td>Character-level RGA (UTF-16 code units)</td>
							<td>Collaborative inputs, CodeMirror editors, descriptions</td>
						</tr>
						<tr>
							<td>
								<code>richText()</code>
							</td>
							<td>Formatted Unicode RGA with Delta output</td>
							<td>ProseMirror and Lexical rich-text documents</td>
						</tr>
						<tr>
							<td>
								<code>counter()</code>
							</td>
							<td>Per-actor PN-counter</td>
							<td>Votes, inventory deltas, view counts</td>
						</tr>
						<tr>
							<td>
								<code>array(...)</code>
							</td>
							<td>Dense RGA with identity-preserving moves</td>
							<td>Ordered lists, Kanban columns, playlists</td>
						</tr>
						<tr>
							<td>
								<code>tree(...)</code>
							</td>
							<td>Ordered movable tree with deterministic cycle breaking</td>
							<td>Folders, outlines, nested documents</td>
						</tr>
						<tr>
							<td>
								<code>constant()</code> / <code>frozen()</code>
							</td>
							<td>Immutable once created / atomic whole-value replacement</td>
							<td>IDs, audit metadata, coordinate pairs</td>
						</tr>
						<tr>
							<td>
								<code>versioned()</code>
							</td>
							<td>Retains every write (optionally with timestamps)</td>
							<td>Audit trails, time-travel snapshots</td>
						</tr>
					</tbody>
				</table>
			</div>
			<p>
				Notice an important side effect of separating plain{" "}
				<code>"string"</code> from <code>plainText()</code> and{" "}
				<code>richText()</code>: a title or an enum does not carry character
				tombstones, and ordinary fields retain only their latest value by
				default, so your documents and databases scale with document size, not
				with total edit count. See <a href="/docs/values">Value types</a> and{" "}
				<a href="/docs/modifiers">Modifiers</a> for the full list.
			</p>

			<h2>Smaller payloads and faster writes because the schema is known</h2>
			<p>
				Developers often assume runtime validation makes a CRDT slower. In
				Pulsify, knowing the schema ahead of time makes the engine{" "}
				<strong>faster and smaller on the wire</strong>:
			</p>
			<ul>
				<li>
					<strong>Numeric field slots instead of string keys:</strong> Peers
					never ship <code>"description"</code> or <code>"updatedAt"</code> in
					every update frame. An incremental scalar update encodes to{" "}
					<strong>24 bytes</strong>, versus 33–87 bytes in untyped engines.
				</li>
				<li>
					<strong>Compiled straight-line codecs and copies:</strong> Snapshot
					materialization and binary encoding skip generic recursive object
					walks whenever the schema shape is static.
				</li>
				<li>
					<strong>Lazy binary encoding:</strong> Local mutations record compact
					in-memory patches in <strong>0.14–0.27 µs</strong> and only encode
					bytes when a connector or export asks for them.
				</li>
			</ul>
			<p>
				You can inspect every measured number in our{" "}
				<a href="/blog/crdt-benchmarks-yjs-loro-json-joy-pulsify">
					CRDT benchmark comparison
				</a>{" "}
				or on the live <a href="/benchmarks">benchmarks page</a>.
			</p>

			<h2>What happens when the schema evolves?</h2>
			<p>
				A strict schema is only practical if you can change it safely after
				launch. In a local-first app, you cannot pause the world and run an{" "}
				<code>ALTER TABLE</code> across ten thousand laptops when half of them
				are on airplanes.
			</p>
			<p>
				Pulsify retains previous schema layouts directly in the definition chain
				and runs migrations lazily per document when a replica opens an older
				version:
			</p>
			<CodeBlock title="migrations.ts" code={migrationExample} />
			<p>
				Two peers running the same migration chain converge deterministically,
				and if a rogue client ships a conflicting chain, Pulsify detects the
				mismatch with <code>MigrationDriftError</code> instead of silently
				corrupting data. Read the full details in{" "}
				<a href="/docs/migrations">Migrations</a>.
			</p>

			<h2>Try a typed CRDT in five minutes</h2>
			<p>
				You do not have to choose between TypeScript ergonomics, runtime safety
				and raw CRDT performance. Install <code>pulsify-core</code>, define one
				schema, and let the engine handle types, validation, wire encoding and
				offline sync together.
			</p>
			<ul>
				<li>
					Start with the{" "}
					<a href="/docs/getting-started">Getting started guide</a>
				</li>
				<li>
					Try the interactive <a href="/demos">collaborative demos</a> (Kanban
					board, ProseMirror editor, whiteboard)
				</li>
				<li>
					Explore how Pulsify scales storage in{" "}
					<a href="/blog/one-database-per-user-scalability">
						One database per user
					</a>
				</li>
			</ul>
		</>
	);
}
