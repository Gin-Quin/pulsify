import { Seo } from "~/components/Seo";
import { CodeBlock } from "~/components/CodeBlock";

const definitions = `// Re-export the same definitions your app uses.
export { Note, Notebook } from "./src/definitions";`;

const bundle = `bun build ./definitions.ts --target browser --format esm --external pulsify-core --outfile ./studio.js`;

const local = `# Terminal 1
bun run pulsify dev

# Terminal 2
bun run pulsify studio dev --definitions ./definitions.ts`;

export default function CloudStudio() {
	return (
		<>
			<Seo
				title="Pulsify Studio · Pulsify Docs"
				description="Browse Pulsify documents by environment, inspect schemas and retained history, and preview edits and migrations in the browser or on a local Cloud server."
			/>
			<h1>Pulsify Studio</h1>
			<p>
				Studio lets you inspect a document as it is stored. Two notes can have
				different schemas even in the same project. Opening either one leaves
				its version unchanged.
			</p>
			<h2 id="open">Choose an environment</h2>
			<p>
				Open <a href="https://studio.pulsify.cloud">Studio</a> and sign in with
				the code emailed to your account address. Choose the environment in the
				header. From the <a href="/dashboard">dashboard</a>, under{" "}
				<strong>Environments</strong>, <strong>Open Studio</strong> opens it on
				that environment with the same session. Create environments in the
				dashboard and save their credentials when they appear.
			</p>
			<p>
				Choose a root in the explorer and open a document. The filter searches
				loaded IDs. Use <strong>Load more documents</strong> to extend the list.
				Switching environments resets Studio to read mode. For example, an edit
				to <code>alice/notes</code> in staging leaves <code>alice/notes</code>{" "}
				in production untouched.
			</p>
			<p>
				To try the tools without opening your own data, use the{" "}
				<a href="https://studio.pulsify.cloud/?demo=1">sample project</a>. Open{" "}
				<code>members/maya-chen</code> in the production sample, inspect the
				history of <code>role</code> and preview the v2 migration. Reload the
				page to reset the sample.
			</p>

			<h2 id="definitions">Load your definitions</h2>
			<p>
				Cloud stores the schema fingerprint with each patch. Studio can list IDs
				and read storage metadata immediately. To decode typed fields, it needs
				your application's materialized definitions, including the complete{" "}
				<a href="/docs/migrations">migration chain</a>. Export them from a
				browser-compatible entry point.
			</p>
			<CodeBlock title="definitions.ts" code={definitions} />
			<CodeBlock title="terminal" code={bundle} />
			<p>
				Choose <strong>Definitions</strong> in the sidebar and open{" "}
				<code>studio.js</code>. Studio runs this code in a Web Worker with
				access to the documents you open. Only load trusted code. Keep
				credentials and server initialization out of the bundle. The file stays
				in your tab and must be reopened after a reload.
			</p>

			<h2 id="inspect">Inspect a document</h2>
			<ul>
				<li>
					<strong>Document</strong> shows the stored values as a tree or JSON.
					In the tree, filter by name, value or type. Choose{" "}
					<strong>Versioned</strong> or <strong>Latest only</strong> to see
					which fields retain earlier values.
				</li>
				<li>
					<strong>Schema</strong> lists field paths, layouts and retention for
					each version in the loaded definition. The stored version is marked in
					the selector.
				</li>
				<li>
					Click a field name or a value in the tree to copy it. A{" "}
					<code>sub()</code> field shows the ID of its sub-document as a link
					that opens it.
				</li>
				<li>
					<strong>History</strong> shows retained revisions for a field. A fully
					versioned document also has whole-document revisions. Studio cannot
					recover discarded values from latest-only fields.
				</li>
				<li>
					<strong>Migrations</strong> shows which steps are pending for this
					document. The latest version comes from the definitions you loaded.
				</li>
			</ul>

			<h2 id="write">Edit or migrate</h2>
			<p>
				Check the environment and select <strong>Read only</strong> to switch to
				write mode. Click an editable value in the tree, choose{" "}
				<strong>Preview change</strong> and review the result before selecting{" "}
				<strong>Save change</strong>. Studio validates strings, numbers and
				booleans against the stored schema. Constants, references, formatted
				rich text, untyped data and structural changes stay read-only.
			</p>
			<p>
				To upgrade the selected document, first check that the clients writing
				to it support the new schema. Open <strong>Migrations</strong>, choose{" "}
				<strong>Preview migration</strong> and review the changed top-level
				fields. <strong>Apply migration</strong> saves all pending steps for
				this document.
			</p>
			<p>
				Studio keeps the snapshot you opened until you refresh or save. If
				another client writes first, Studio rejects the stale save. Refresh the
				document and review the new values before trying again.
			</p>

			<h2 id="local">Use a local Cloud</h2>
			<p>
				The <code>pulsify-cloud-server</code> package includes Studio. Use the
				same version for both commands. The CLI bundles your definitions for you
				and opens <code>http://127.0.0.1:3346</code>. Each local project appears
				in the selector.
			</p>
			<CodeBlock title="terminal" code={local} />
			<p>
				For an inspection session, add <code>--read-only</code> to disable
				writes on the Studio server. See{" "}
				<a href="/docs/cloud/local#studio">local development</a> for custom
				ports, a running server or a stopped server's SQLite directory.
			</p>
		</>
	);
}
