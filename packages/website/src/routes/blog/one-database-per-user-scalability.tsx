import { CodeBlock } from "~/components/CodeBlock";
import { Note } from "~/components/DocsLayout";
import { SequenceDiagram } from "~/components/SequenceDiagram";
import blog from "~/components/Blog.module.css";

const rootHierarchy = `alice                        root = one actor + one SQLite database
├── alice/notes/n1           sub-document inside alice's root
├── alice/notes/n2           sub-document inside alice's root
└── alice/projects/launch    nested sub-document

acme                         team workspace = its own actor + its own database
├── acme/board               Kanban board
└── acme/docs/roadmap        collaborative doc

bob                          completely isolated from alice and acme`;

const clientCode = `import { createCloudConnector } from "pulsify-cloud";
import { loadPulse } from "pulsify-core";
import { Notebook } from "./schema";

const cloud = createCloudConnector({
  url: "https://api.pulsify.cloud/<your-project>",
  token: () => fetch("/api/pulsify-token").then((res) => res.text()),
});

// Loads the user's root and sub-pulses over a single multiplexed WebSocket.
const notebook = await loadPulse(Notebook, user.id, {
  connectors: [cloud],
});

// Writes apply locally right away and sync to the user's root actor.
notebook.title = "Q4 Notes";`;

const localDevCode = `# Same architecture on your laptop:
# every root is one file at .pulsify/<project>/<root>.sqlite
bun run pulsify dev`;

export default function OneDatabasePerUserScalability() {
	return (
		<>
			<p>
				Almost every web application starts with the same database diagram: one
				PostgreSQL instance holding every row of every user in the system.
			</p>
			<p>
				At 1,000 users it feels effortless. At 100,000 users, especially in a
				real-time collaborative app, you spend half your engineering time
				fighting the consequences of a shared database: connection pool
				exhaustion, noisy neighbors, cross-tenant locks, read-replica lag,
				expensive row-level security predicates and painful manual sharding.
			</p>
			<p>
				Pulsify is built around a different model:{" "}
				<strong>
					one isolated database per user, team or workspace, instead of one
					giant database holding everyone’s data.
				</strong>
			</p>

			<h2>Why monolithic databases struggle with collaborative apps</h2>
			<p>
				Collaborative and local-first software has a very different traffic
				profile from traditional CRUD apps:
			</p>
			<ul>
				<li>
					<strong>High-frequency small writes:</strong> Keystrokes,
					drag-and-drop reorders and cursor updates turn into steady streams of
					incremental patches.
				</li>
				<li>
					<strong>Long-lived connections:</strong> Users keep tabs open for
					hours, expecting sub-50ms fan-out to every teammate looking at the
					same document.
				</li>
				<li>
					<strong>Strict tenant locality:</strong> Alice’s notes rarely need a
					SQL <code>JOIN</code> against Bob’s notes. Nearly 100% of real-time
					reads and writes happen inside one user’s account or one team’s
					workspace.
				</li>
			</ul>
			<p>
				Shoving millions of independent collaborative namespaces into a single
				central database creates artificial contention. Alice’s busy workspace
				competes for the same buffer pool, WAL disk throughput and connection
				slots as Bob’s quiet notebook.
			</p>

			<h2>The Pulsify model: one root, one actor, one database</h2>
			<p>
				In Pulsify Cloud (and in <code>pulsify-cloud-server</code>), documents
				are grouped by their <strong>root</strong>, the segment before the first{" "}
				<code>/</code> in a document ID. Sub-pulses inherit their parent’s root
				automatically:
			</p>
			<CodeBlock title="roots.txt" code={rootHierarchy} />
			<p>
				A root is the unit of <strong>isolation, placement and storage</strong>.
				On Cloudflare, every root runs as its own single-threaded actor (a
				Durable Object) paired with its own embedded SQLite database. Locally
				during development, <code>pulsify dev</code> uses the exact same model:
				one SQLite file per root on disk.
			</p>
			<p>
				<strong>
					One million users does not mean one giant database. It means one
					million tiny, independent databases.
				</strong>
			</p>

			<div class={blog.tableWrap}>
				<table>
					<thead>
						<tr>
							<th>Dimension</th>
							<th>One shared database</th>
							<th>One database per root (Pulsify)</th>
						</tr>
					</thead>
					<tbody>
						<tr>
							<td>Scaling path</td>
							<td>Vertical upgrades, read replicas, manual sharding</td>
							<td>
								Horizontal by default: capacity grows with the number of roots
							</td>
						</tr>
						<tr>
							<td>Noisy neighbors</td>
							<td>One heavy tenant saturates shared IOPS and locks</td>
							<td>Strictly isolated to that tenant’s single-threaded actor</td>
						</tr>
						<tr>
							<td>Geographic latency</td>
							<td>Fixed primary region; distant users pay round-trip tax</td>
							<td>Each root lives near its first user at the edge</td>
						</tr>
						<tr>
							<td>Idle cost</td>
							<td>Cluster stays provisioned 24/7 for peak capacity</td>
							<td>Idle sockets hibernate; pay for activity and stored bytes</td>
						</tr>
						<tr>
							<td>Access control</td>
							<td>Row-level security evaluated across giant shared tables</td>
							<td>Small per-root grant table applied live to open sockets</td>
						</tr>
						<tr>
							<td>Data deletion / GDPR</td>
							<td>
								Cascading <code>DELETE</code> + vacuum across shared tables
							</td>
							<td>Erase the root’s database cleanly in one operation</td>
						</tr>
					</tbody>
				</table>
			</div>

			<h2>How sync stays fast without decoding documents on the server</h2>
			<p>
				A common objection to per-tenant sync actors is memory usage: if a
				workspace holds 500 documents, does the server have to load all 500
				CRDTs into RAM whenever a user connects?
			</p>
			<p>
				No. Pulsify’s binary protocol separates{" "}
				<strong>transport and storage</strong> from{" "}
				<strong>CRDT execution</strong>. Each root’s SQLite database stores
				three lightweight tables:
			</p>
			<ol>
				<li>
					<strong>Opaque patch rows</strong> indexed by document ID, actor and
					sequence range. When a client sends its version vector, the root
					answers with an indexed SQLite range query without decoding or
					instantiating a CRDT in server RAM.
				</li>
				<li>
					<strong>Per-root grants</strong> mapping user subjects to document
					prefixes (<code>reader</code>, <code>editor</code>, <code>owner</code>
					). Grant changes take effect immediately on open WebSockets.
				</li>
				<li>
					<strong>Active subscriptions</strong> so a hibernated actor wakes up
					knowing exactly which sockets care about which document.
				</li>
			</ol>
			<p>
				Every document inside a root shares <strong>one WebSocket</strong> per
				user. Opening ten notes does not open ten sockets: binary frames already
				carry their document ID, so the root multiplexes updates cleanly across
				a single connection.
			</p>
			<SequenceDiagram
				caption="One multiplexed socket per user and root. The root checks grants and answers version-vector queries directly from its own SQLite store."
				actors={["Client", "Edge Gateway", "Root actor (SQLite)"]}
				steps={[
					{ from: 0, to: 1, label: "WebSocket /v1/roots/alice + JWT" },
					{ from: 1, to: 1, label: "verify token → subject" },
					{ from: 1, to: 2, label: "attach socket to root alice" },
					{ from: 0, to: 2, label: "connect alice (version vector)" },
					{
						from: 2,
						to: 0,
						label: "role owner + missing patch rows",
						reply: true,
					},
					{ from: 0, to: 2, label: "connect alice/notes/n1" },
					{
						from: 2,
						to: 0,
						label: "role owner + missing patch rows",
						reply: true,
					},
					{ from: 0, to: 2, label: "update alice/notes/n1" },
					{
						from: 2,
						to: 0,
						label: "ack + fan-out to subscribed peers",
						reply: true,
					},
				]}
			/>

			<h2>Your client code stays untouched</h2>
			<p>
				Because Pulsify’s client engine is local-first, your application writes
				to plain TypeScript objects and persists locally (IndexedDB in the
				browser, SQLite in Tauri or Electron). Connecting to Pulsify Cloud is a
				single connector swap, with no server infrastructure, no connection
				pools, and no database migrations to orchestrate:
			</p>
			<CodeBlock title="sync.ts" code={clientCode} />
			<p>
				And because local development uses the same protocol and per-root SQLite
				layout, you can run the full stack offline on your machine with one
				command:
			</p>
			<CodeBlock title="terminal" code={localDevCode} />

			<h2>What about cross-user queries and lock-in?</h2>
			<p>
				Every architecture has trade-offs, and being honest about them matters:
			</p>
			<ul>
				<li>
					<strong>Global cross-tenant SQL queries:</strong> Per-user databases
					shine for user-owned and workspace-scoped data (notes, boards,
					documents, spreadsheets, design tools, local-first SaaS). If you also
					need global search, public directories or cross-account billing
					reports, keep a thin index or relational table for those global
					projections while letting Pulsify own the collaborative state.
				</li>
				<li>
					<strong>Zero vendor lock-in:</strong> Pulsify Cloud speaks the exact
					same versioned binary protocol as the open-source core and stores
					patch rows in the same format as our self-hosted{" "}
					<a href="/docs/databases">PostgreSQL, SQLite and RocksDB stores</a>.
					You can start on Pulsify Cloud and move to your own servers (or run
					both side by side) without rewriting a line of document logic.
				</li>
			</ul>
			<Note>
				Need to share a workspace across a team rather than one person? Make the
				team or project ID the root (for example <code>acme/board</code> and{" "}
				<code>acme/docs/spec</code>). A root can be any natural collaboration
				boundary, not just a single user.
			</Note>

			<h2>Scale with your users, not your database bill</h2>
			<p>
				When each user or workspace owns its own tiny database and actor,
				scaling stops being a scary cliff. Your tenth user and your millionth
				user get the exact same isolated performance, the same local-first
				instant UI, and zero noisy neighbors.
			</p>
			<ul>
				<li>
					Explore <a href="/cloud">Pulsify Cloud</a> and{" "}
					<a href="/docs/cloud">how roots work under the hood</a>
				</li>
				<li>
					Prefer to self-host? Read <a href="/docs/databases">Databases</a> for
					PostgreSQL, SQLite and RocksDB adapters
				</li>
				<li>
					Read why every patch stays safe across peers in{" "}
					<a href="/blog/the-first-typed-crdt-engine">
						The first typed CRDT engine
					</a>
				</li>
			</ul>
		</>
	);
}
