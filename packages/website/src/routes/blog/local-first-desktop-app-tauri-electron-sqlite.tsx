import { CodeBlock } from "~/components/CodeBlock";
import { Note } from "~/components/DocsLayout";
import blog from "~/components/Blog.module.css";

const connectorPattern = `import { createCloudConnector } from "pulsify-cloud";
import { loadPulse } from "pulsify-core";
import { Notebook } from "./schema";

// Local connector first: the document resolves straight from SQLite on disk,
// then syncs in the background whenever the remote is reachable.
const notebook = await loadPulse(Notebook, user.id, {
  connectors: [local, remote],
});`;

const tauriRustCode = `# src-tauri/Cargo.toml
[dependencies]
tauri-plugin-pulsify = "6"

// src-tauri/src/lib.rs
tauri::Builder::default()
    .plugin(tauri_plugin_pulsify::init()) // opens pulsify.sqlite in app data dir
    .run(tauri::generate_context!())
    .expect("error while running tauri application");`;

const tauriWebviewCode = `// In your Tauri frontend (React, Solid, Svelte, or Vue):
import { createCloudConnector } from "pulsify-cloud";
import { loadPulse } from "pulsify-core";
import { createTauriConnector } from "pulsify-tauri";
import { Notebook } from "./schema";

const local = createTauriConnector();
const remote = createCloudConnector({
  url: "https://api.pulsify.cloud/<your-project>",
  token: () => fetchToken(),
});

const notebook = await loadPulse(Notebook, user.id, {
  connectors: [local, remote],
});`;

const electronMainCode = `// main.ts (Electron main process)
import { app, ipcMain } from "electron";
import { join } from "node:path";
import { servePulsifyStore } from "pulsify-electron/main";

const store = servePulsifyStore({
  ipcMain,
  database: join(app.getPath("userData"), "pulsify.sqlite"), // WAL mode
});
app.on("will-quit", () => void store.close());

// preload.ts
import { contextBridge, ipcRenderer } from "electron";
import { exposePulsifyBridge } from "pulsify-electron";

exposePulsifyBridge({ contextBridge, ipcRenderer }); // binary frames only`;

const electronRendererCode = `// renderer.ts
import { createElectronConnector } from "pulsify-electron";
import { loadPulse } from "pulsify-core";

const local = createElectronConnector();
const notebook = await loadPulse(Notebook, user.id, {
  connectors: [local, remote],
});`;

const webFallback = `// On the web, swap only the local connector:
import { createIndexedDbConnector } from "pulsify-indexeddb";

const local = createIndexedDbConnector({ name: \`notes:\${user.id}\` });`;

export default function LocalFirstDesktopAppTauriElectronSqlite() {
	return (
		<>
			<p>
				The best desktop apps feel instantaneous. Open Linear, Obsidian or
				Things on a flight with no Wi-Fi and every note, project and task is
				already there. Edits commit to disk in milliseconds, survive crashes and
				restarts, and sync quietly the moment you reconnect.
			</p>
			<p>
				Building that architecture from scratch in Tauri or Electron usually
				means maintaining two separate persistence layers: SQLite tables and
				custom migration scripts on the desktop, plus a completely different
				sync and conflict-resolution layer for the cloud and web app.
			</p>
			<p>
				With Pulsify, <strong>local storage is just another connector</strong>.
				You write one TypeScript schema and compose a native SQLite connector
				with your remote sync connector.
			</p>

			<h2>One pattern: local connector first, remote connector second</h2>
			<p>
				Every Pulsify document can attach multiple connectors at once. Passing
				the local store first gives you true local-first behavior out of the
				box:
			</p>
			<CodeBlock title="load.ts" code={connectorPattern} />
			<ul>
				<li>
					<strong>Instant cold start:</strong> Pulsify opens the local SQLite
					connector before the network connector, so <code>loadPulse()</code>{" "}
					resolves directly from disk with zero loading spinners.
				</li>
				<li>
					<strong>Durable commits:</strong> Both local edits and incoming server
					patches commit to SQLite and are acknowledged only after the disk
					transaction finishes.
				</li>
				<li>
					<strong>Identical sync semantics:</strong> The local SQLite file runs
					the exact same causal journal rules as Pulsify’s server stores
					(idempotent duplicates, atomic conflict rollback, dependency
					buffering).
				</li>
				<li>
					<strong>Multi-window sync built in:</strong> Opening a second desktop
					window updates live through the shared SQLite process without even
					touching the network.
				</li>
			</ul>

			<h2>Tauri 2: native rusqlite in the Rust core</h2>
			<p>
				For Tauri 2 apps, Pulsify ships the <code>tauri-plugin-pulsify</code>{" "}
				Rust crate (backed by <code>rusqlite</code> and our dependency-free{" "}
				<code>pulsify-protocol</code> crate) paired with the{" "}
				<code>pulsify-tauri</code> TypeScript connector.
			</p>
			<p>Register the plugin once in Rust:</p>
			<CodeBlock title="src-tauri/src/lib.rs" code={tauriRustCode} />
			<p>
				Then connect your webview with three lines of TypeScript. Every webview
				window shares the same SQLite database managed safely in the Rust core:
			</p>
			<CodeBlock title="app.ts" code={tauriWebviewCode} />

			<h2>Electron: WAL-mode better-sqlite3 in the main process</h2>
			<p>
				For Electron apps, <code>pulsify-electron</code> hosts a single WAL-mode
				SQLite file in the main process via <code>better-sqlite3</code> and
				exposes a minimal binary-frame bridge over <code>contextBridge</code>.
				Your preload stays locked down and never leaks raw SQL access to
				renderer windows.
			</p>
			<CodeBlock title="main-and-preload.ts" code={electronMainCode} />
			<p>
				Inside any renderer window, create the local connector and load your
				pulses identically:
			</p>
			<CodeBlock title="renderer.ts" code={electronRendererCode} />

			<h2>Same codebase across web, Tauri and Electron</h2>
			<p>
				Because your schemas, UI hooks (<code>pulsify-react</code>,{" "}
				<code>pulsify-solid</code>, <code>pulsify-svelte</code>,{" "}
				<code>pulsify-vue</code>), rich-text bindings and remote sync connectors
				never depend on the local storage backend, shipping a web app alongside
				your desktop app is a single connector swap:
			</p>
			<CodeBlock title="web.ts" code={webFallback} />
			<div class={blog.tableWrap}>
				<table>
					<thead>
						<tr>
							<th>Platform</th>
							<th>Local connector</th>
							<th>Engine</th>
							<th>Multi-window / multi-tab</th>
						</tr>
					</thead>
					<tbody>
						<tr>
							<td>Tauri 2</td>
							<td>
								<code>pulsify-tauri</code> + <code>tauri-plugin-pulsify</code>
							</td>
							<td>
								Native SQLite (<code>rusqlite</code>)
							</td>
							<td>Broadcast by Rust core across all webviews</td>
						</tr>
						<tr>
							<td>Electron</td>
							<td>
								<code>pulsify-electron</code>
							</td>
							<td>
								Native SQLite (<code>better-sqlite3</code>, WAL)
							</td>
							<td>Broadcast by main process across all windows</td>
						</tr>
						<tr>
							<td>Web / PWA</td>
							<td>
								<code>pulsify-indexeddb</code>
							</td>
							<td>IndexedDB (one DB per account name)</td>
							<td>Synced live across tabs via BroadcastChannel</td>
						</tr>
					</tbody>
				</table>
			</div>
			<Note>
				Self-healing comes for free: if a local store is temporarily unavailable
				or a database handle closes, Pulsify retries it like any other connector
				and runs a full version-vector resync automatically.
			</Note>

			<h2>Start building local-first on desktop</h2>
			<ul>
				<li>
					Read the full setup and logout cleanup guide in{" "}
					<a href="/docs/local-persistence">Local persistence</a>
				</li>
				<li>
					Pair desktop SQLite with edge sync in{" "}
					<a href="/blog/one-database-per-user-scalability">
						One database per user
					</a>
				</li>
				<li>
					Learn how Pulsify packs SQLite patch history efficiently in{" "}
					<a href="/blog/store-crdts-in-postgres-and-sqlite">
						How to store CRDTs in PostgreSQL, SQLite and RocksDB
					</a>
				</li>
			</ul>
		</>
	);
}
