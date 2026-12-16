import type { JSX } from "solid-js";
import { CodeBlock } from "~/components/CodeBlock";
import { Note } from "~/components/DocsLayout";
import blog from "~/components/Blog.module.css";

const sampleSchema = `import { array, definePulse, object, versioned } from "pulsify-core";

const fields = {
  name: versioned("string", { timestamps: true }),
  email: "string",
  role: versioned("string", { timestamps: true }),
  active: "boolean",
  visits: "uint",
  location: object({ city: "string", country: "string" }),
  tags: array("string"),
};

export const Member = definePulse("Member", object(fields))
  // v2 adds one field. Documents migrate one by one, when they are opened.
  .migrateTo(object({ ...fields, notifications: "boolean" }), () => ({
    notifications: true,
  }))
  .materialize();`;

const definitions = `// Re-export the same definitions your app uses.
export { Member, Project, Preferences } from "./src/definitions";`;

const bundle = `bun build ./definitions.ts --target browser --format esm --external pulsify-core --outfile ./studio.js`;

const local = `# Terminal 1: the local Cloud
bun run pulsify dev

# Terminal 2: Studio, on http://127.0.0.1:3346
bun run pulsify studio dev --definitions ./src/definitions.ts`;

/** A capture of Studio. Dimensions are the intrinsic ones, at 2x. */
function Shot(props: {
	name: string;
	alt: string;
	width: number;
	height: number;
	wide?: boolean;
	children: JSX.Element;
}) {
	const src = `/images/blog/pulsify-studio/${props.name}.webp`;
	return (
		<figure class={props.wide ? `${blog.shot} ${blog.wide}` : blog.shot}>
			{/* target keeps the router from handling a link to a static file. */}
			<a href={src} target="_blank" rel="noopener">
				<img
					src={src}
					alt={props.alt}
					width={props.width}
					height={props.height}
					loading="lazy"
				/>
			</a>
			<figcaption>{props.children}</figcaption>
		</figure>
	);
}

export default function IntroducingPulsifyStudio() {
	return (
		<>
			<p>
				Local-first data is hard to look at. In a classic stack you open a SQL
				client, run a query and read the row. With CRDTs, the row is a list of
				binary patches, and the document only exists once a client has loaded
				and merged them.
			</p>
			<p>
				In Pulsify this is by design.{" "}
				<a href="/blog/store-crdts-in-postgres-and-sqlite">
					Servers store immutable patch rows
				</a>{" "}
				and relay them without ever loading the document. That keeps them fast
				and free of your schemas. It also means that a simple question such as
				"what is in this user's document right now?" used to need a script.
			</p>
			<p>
				Today we are releasing <strong>Pulsify Studio</strong>, a data browser
				for Pulsify. It lists the documents of a Pulsify Cloud environment or of
				a local project, decodes them with your own schemas, shows the history
				they retain, and lets you preview an edit or a migration before anything
				is saved.
			</p>

			<h2>Browse documents by environment</h2>
			<p>
				The explorer lists the <strong>roots</strong> of the selected
				environment and the documents stored in each one. Type in the filter to
				narrow the loaded IDs, and load more pages when a root is large.
			</p>
			<Shot
				name="document"
				alt="Pulsify Studio showing the explorer with the members and projects roots, the typed field tree of the document members/maya-chen and its storage details"
				width={2240}
				height={1440}
				wide
			>
				The sample project in Studio: the explorer, the typed tree of one
				document and what storage holds for it.
			</Shot>
			<p>
				The environment switcher sits in the header. Each{" "}
				<a href="/docs/cloud/documents#environments">environment</a> is an
				independent namespace, so <code>alice/notes</code> in staging and{" "}
				<code>alice/notes</code> in production are two different documents, and
				the header always tells you which one you are reading.
			</p>
			<p>
				Opening a document is only a read. Studio shows the stored version as it
				is, as a tree or as JSON, and never upgrades a schema because you looked
				at it. The panel on the right shows what storage holds: the schema
				version, the stored bytes, the actors and the patch rows.
			</p>

			<h2>Your schemas stay in your tab</h2>
			<p>
				Pulsify Cloud does not know your schemas. It stores a fingerprint with
				each patch, while the layouts and the migration functions live in your
				application. Studio can list IDs and read storage metadata right away.
				To decode typed fields, it needs your <strong>definitions</strong>.
				Export them from one module and bundle it:
			</p>
			<CodeBlock title="definitions.ts" code={definitions} />
			<CodeBlock title="terminal" code={bundle} />
			<p>
				Choose <strong>Definitions</strong> in the sidebar and open{" "}
				<code>studio.js</code>. The code runs in a dedicated Web Worker in your
				tab. Neither the file nor its code is uploaded, and the Cloud service
				never executes application code. Only load code you trust, since it can
				read the documents you open.
			</p>

			<h2>Read the schema and the history</h2>
			<p>
				The captures in this article come from the sample project bundled with
				Studio. Here is the definition behind its <code>members</code> root:
			</p>
			<CodeBlock title="definitions.ts" code={sampleSchema} />
			<p>
				The <strong>Schema</strong> tab lists every path of a definition with
				its layout and its retention, for each of its versions. In the tree, the{" "}
				<strong>History</strong> column marks the fields that keep their earlier
				values.
			</p>
			<p>
				Pulsify{" "}
				<a href="/blog/bounding-crdt-history-and-storage-size">
					bounds history by default
				</a>
				: a plain field keeps its latest value only, and you opt in to a trail
				with <code>versioned()</code>. Studio shows exactly what was retained.
				For a versioned field, the <strong>History</strong> tab replays its
				revisions with their actor, clock and timestamp:
			</p>
			<Shot
				name="history"
				alt="The History tab of Pulsify Studio listing three retained revisions of the role field: Viewer, Editor, then Admin"
				width={2240}
				height={1440}
				wide
			>
				The retained revisions of the versioned <code>role</code> field.
			</Shot>
			<p>
				Studio cannot recover what was never kept: a latest-only field has no
				past to show.
			</p>

			<h2>Edit a value and see the result first</h2>
			<p>
				Studio starts in <strong>read only</strong> and returns to it whenever
				you switch environments or load new definitions. Turn on{" "}
				<strong>write mode</strong> and the editable values get a pen: strings,
				numbers and booleans backed by a schema.
			</p>
			<p>
				An edit is not sent as you type. Studio applies it to an isolated copy
				of the document with the real schema, so validation is the same as in
				your app, then shows the value before and after. Only{" "}
				<strong>Save change</strong> submits the prepared patch.
			</p>
			<Shot
				name="edit"
				alt="The Edit field dialog of Pulsify Studio comparing the role field before, Admin, and after, Owner, with a Save change button"
				width={1632}
				height={750}
			>
				Every edit is previewed on a copy before it is saved.
			</Shot>
			<p>
				A saved update takes the same path as any other write. It is persisted,
				then broadcast to the connected clients, so your app updates live. If
				another client wrote first, Studio rejects the stale save: refresh,
				review the new state and try again.
			</p>
			<p>
				Constants, references, maps, formatted rich text, untyped values and
				structural changes stay read-only.
			</p>

			<h2>Preview a migration on one document</h2>
			<p>
				Pulsify migrations are{" "}
				<a href="/blog/local-first-crdt-schema-migrations">
					lazy and per document
				</a>
				: a document is upgraded when newer application code opens it. In a live
				project, documents therefore sit at different versions, and Studio shows
				each one at the version it was stored with. In the sample, Maya's
				document is still at v1 while the definition is at v2.
			</p>
			<p>
				The <strong>Migrations</strong> tab lists the chain and the pending
				steps. <strong>Preview migration</strong> runs your migration functions
				on a copy and shows the top-level fields that change. Nothing is written
				until you choose <strong>Apply migration</strong>.
			</p>
			<Shot
				name="migration"
				alt="The Migrate to v2 dialog of Pulsify Studio showing the version going from 1 to 2 and the new notifications field, with an Apply migration button"
				width={1632}
				height={860}
			>
				The v2 migration of one document, previewed before it is applied.
			</Shot>
			<Note kind="warn">
				Applying a migration upgrades the stored document. Check first that the
				clients writing to it support the new schema.
			</Note>

			<h2>Run Studio on your machine</h2>
			<p>
				Studio also ships inside <code>pulsify-cloud-server</code>, next to the
				local Cloud. It needs no account and no Internet connection:
			</p>
			<CodeBlock title="terminal" code={local} />
			<p>
				The CLI bundles your definitions at startup and lists each local project
				in the selector. Add <code>--read-only</code> to disable writes on the
				Studio server itself, or <code>--dir</code> to open the SQLite directory
				of a stopped server, such as a backup. The{" "}
				<a href="/docs/cloud/local#studio">local development guide</a> lists
				every option.
			</p>

			<h2>What Studio never does</h2>
			<ul>
				<li>
					<strong>It never receives your secrets.</strong> The hosted Studio
					uses your dashboard session and can only call the Studio routes of
					your account. No API key and no token secret is sent to Studio.
				</li>
				<li>
					<strong>It never uploads your code.</strong> Definitions are loaded
					from a file and run in a worker in your tab.
				</li>
				<li>
					<strong>It never writes on its own.</strong> Reads leave documents
					untouched, and every write goes through write mode, a preview and a
					confirmation.
				</li>
			</ul>

			<h2>Try it</h2>
			<ul>
				<li>
					Open the{" "}
					<a href="https://studio.pulsify.cloud/?demo=1">sample project</a>. It
					lives in memory in your tab: open <code>members/maya-chen</code>, read
					the history of <code>role</code> and preview the v2 migration.
				</li>
				<li>
					Sign in to the <a href="/dashboard">dashboard</a> and choose{" "}
					<strong>Open Studio</strong> next to an environment.
				</li>
				<li>
					Read the <a href="/docs/cloud/studio">Studio documentation</a>, or run{" "}
					<code>bun run pulsify studio</code> beside your local Cloud.
				</li>
			</ul>
		</>
	);
}
