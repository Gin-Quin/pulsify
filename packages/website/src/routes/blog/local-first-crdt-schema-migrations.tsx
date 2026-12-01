import { CodeBlock } from "~/components/CodeBlock";
import { Note } from "~/components/DocsLayout";

const chainExample = `import { createPulse, definePulse, object, optional } from "pulsify-core";

const userV1 = object({
  name: "string",
  email: "string",
});

const userV2 = object({
  name: "string",
  email: "string",
  displayName: "string",
});

const userV3 = object({
  name: "string",
  email: "string",
  displayName: "string",
  avatar: optional("string"),
});

export const User = definePulse("User", userV1)
  // V1 -> V2: derive the new required field from the previous snapshot.
  .migrateTo(userV2, (before) => ({ displayName: before.name }))
  // V2 -> V3: optional fields need no value, while recording the new version.
  .migrateTo(userV3, () => ({}))
  .materialize();

// New documents always start on the latest version.
const user = createPulse(User, {
  name: "Ada",
  email: "ada@example.com",
  displayName: "Ada",
});`;

const fixForwardExample = `export const Person = definePulse("Person", personV1)
  // Already shipped to users: never edit this step again.
  .migrateTo(personV2, (before) => ({ displayName: before.name }))
  // Shipped a bug? Append a correction step instead of rewriting history.
  .migrateTo(personV2, (before) => ({ displayName: before.displayName.trim() }))
  .materialize();`;

const driftExample = `import { loadPulse, MigrationDriftError } from "pulsify-core";

try {
  await loadPulse(User, userId, { connectors: [remote] });
} catch (error) {
  if (error instanceof MigrationDriftError) {
    // Another peer shipped an incompatible V1 -> V2 chain. Nothing was written.
    console.error(error.details);
  }
}`;

const materializeRetire = `const noteV1 = object({
  title: "string",
  legacyCategory: optional("string"),
  tags: array("string"),
});

export const Note = definePulse("Note", noteV1).materialize({
  // Hide legacyCategory from application code while preserving history
  // for older replicas that still sync against this document.
  view: (stored) => ({
    title: stored.title,
    tags: stored.tags,
  }),
});`;

export default function LocalFirstCrdtSchemaMigrations() {
	return (
		<>
			<p>
				In a traditional backend, changing a data model is a single coordinated
				event. You deploy an <code>ALTER TABLE</code> migration, backfill rows
				in PostgreSQL, and ship the new API servers. Within minutes, every row
				in production conforms to the new schema.
			</p>
			<p>
				Local-first apps break that assumption completely. Copies of your
				documents live inside IndexedDB in browser tabs, inside SQLite on
				laptops that have been on an airplane for three days, and inside
				append-only server patch logs. There is no single database you can lock
				and rewrite.
			</p>
			<p>
				That is why schema evolution is one of the hardest unsolved problems in
				most CRDT frameworks. Pulsify solves it directly inside the engine with{" "}
				<strong>lazy, per-document migrations</strong> and cryptographic chain
				verification.
			</p>

			<h2>Why naive CRDT migrations fail in the wild</h2>
			<p>
				Teams using untyped CRDTs usually try one of two workarounds when their
				data model changes, and both come with painful edge cases:
			</p>
			<ul>
				<li>
					<strong>Defensive reads everywhere:</strong> You never migrate stored
					data at all, so every component carries{" "}
					<code>doc.displayName ?? doc.name ?? ""</code> forever. Over two years
					of product changes, your UI turns into an archaeological dig of
					half-remembered legacy fields.
				</li>
				<li>
					<strong>Ad-hoc startup scripts:</strong> On boot, the client checks if
					a field is missing and mutates the CRDT in place. When two offline
					devices upgrade at the same time with slightly different logic or
					non-deterministic defaults, they generate conflicting edits, duplicate
					list items, or silently overwrite newer work.
				</li>
			</ul>
			<p>
				You also cannot simply rewrite old CRDT patches in your server database.
				CRDT convergence depends on immutable causal history: altering past
				operations breaks version vectors and leaves offline peers unable to
				merge.
			</p>

			<h2>Lazy, per-document migrations in Pulsify</h2>
			<p>
				Because Pulsify is a{" "}
				<a href="/blog/the-first-typed-crdt-engine">typed CRDT engine</a>, every
				document definition retains its previous schema layouts and records its
				schema version inside document metadata.
			</p>
			<p>
				When newer application code opens an older document, Pulsify runs the
				missing migration steps in order on that single pulse. Each step emits
				an ordinary patch that synchronizes cleanly to every peer. Documents
				that are never opened cost zero CPU and zero database I/O.
			</p>
			<CodeBlock title="user.ts" code={chainExample} />
			<p>Four design rules keep this model fast and predictable:</p>
			<ol>
				<li>
					<strong>Minimal return values:</strong> Each <code>migrateTo()</code>{" "}
					callback receives a detached copy of the previous version and returns
					only the fields that are new or changed type.
				</li>
				<li>
					<strong>Deterministic by contract:</strong> Callbacks must be pure and
					side-effect free so two peers upgrading the same document offline
					produce converging results.
				</li>
				<li>
					<strong>Zero overhead at the latest version:</strong> If a document is
					already up to date, Pulsify does not allocate or copy a migration view
					at all.
				</li>
				<li>
					<strong>Rich text aware:</strong> Collaborative{" "}
					<code>richText()</code> fields arrive as plain strings inside{" "}
					<code>before</code>, and the target schema restores collaborative
					character semantics automatically.
				</li>
			</ol>

			<h2>Never edit a published migration step</h2>
			<p>
				Once a migration step has reached real users, treat it as immutable. A
				document that already migrated from V1 to V2 will never rerun the V1 to
				V2 callback. If you edit that callback in place, documents created last
				week and documents upgraded next week will disagree.
			</p>
			<p>
				Instead, fix forward by appending a new step, even if the schema shape
				stays identical:
			</p>
			<CodeBlock title="person.ts" code={fixForwardExample} />

			<h2>Catching incompatible clients with chained fingerprints</h2>
			<p>
				What happens if a developer accidentally edits an old schema version on
				a branch, or two teams ship divergent V2 layouts against the same sync
				server?
			</p>
			<p>
				Pulsify hashes every schema version into a chain:{" "}
				<code>Fn = H(Fn-1, n, schemaHash)</code>. Every replica checks incoming
				updates against that chain before applying a single byte.
			</p>
			<ul>
				<li>
					If a peer simply has an older version of your app, Pulsify recognizes
					it as outdated rather than broken.
				</li>
				<li>
					If a peer carries a conflicting schema history for the same version
					number, Pulsify rejects the update with{" "}
					<code>MigrationDriftError</code> before it touches local state and
					logs both chains clearly.
				</li>
			</ul>
			<CodeBlock title="load.ts" code={driftExample} />
			<Note kind="warn">
				Chained fingerprints verify schema layouts, not JavaScript callback
				bodies. Keep published <code>migrateTo()</code> callbacks untouched and
				always append a new step when fixing migration logic.
			</Note>

			<h2>Tightening modifiers and retiring old fields cleanly</h2>
			<p>
				Real-world migrations are not only about adding columns. Two common
				cases deserve special care in distributed documents:
			</p>
			<ul>
				<li>
					<strong>Making a field immutable:</strong> A migration may tighten an
					editable field into <code>constant()</code> or <code>frozen()</code>.
					Whatever value the field holds at that step becomes fixed, and
					concurrent upgrades converge cleanly. The reverse (unlocking a{" "}
					<code>constant()</code> field) is rejected so immutability guarantees
					stay trustworthy across peers.
				</li>
				<li>
					<strong>Retiring a legacy field:</strong> Deleting a field from a CRDT
					schema does not erase old devices still running yesterday’s build. The
					cleanest way to retire a field is{" "}
					<a href="/docs/materialization">materialization</a>: keep the field in
					the stored schema so old peers sync safely, and project a clean public
					view without it for new code.
				</li>
			</ul>
			<CodeBlock title="retire.ts" code={materializeRetire} />

			<h2>Ship schema changes without maintenance windows</h2>
			<p>
				Local-first software should not force you to choose between freezing
				your data model forever and littering your codebase with null checks.
				With lazy migrations, chained schema fingerprints and typed
				materialization, your documents evolve as smoothly as your product.
			</p>
			<ul>
				<li>
					Read the complete <a href="/docs/migrations">Migrations reference</a>
				</li>
				<li>
					Learn how schemas compile into wire validation in{" "}
					<a href="/blog/the-first-typed-crdt-engine">
						The first typed CRDT engine
					</a>
				</li>
				<li>
					See how Pulsify stores patches without ever decoding schemas on the
					server in{" "}
					<a href="/blog/store-crdts-in-postgres-and-sqlite">
						How to store CRDTs in PostgreSQL, SQLite and RocksDB
					</a>
				</li>
			</ul>
		</>
	);
}
