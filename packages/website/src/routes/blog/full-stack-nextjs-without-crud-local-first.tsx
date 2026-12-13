import { CodeBlock } from "~/components/CodeBlock";
import { Note } from "~/components/DocsLayout";
import blog from "~/components/Blog.module.css";

const beforeAfter = `// Classic request-response:
const task = await loadTask(id);
await saveTask(id, { done: true });

// Local-first with Pulsify:
task.done = true; // synced with UI, local DB, Pulsify Cloud and connected peers`;

const nextServer = `import { NextResponse } from "next/server";
import { db } from "@/lib/db";

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const body = await req.json();
  const task = await db.task.update({
    where: { id },
    data: { done: body.done, title: body.title },
  });
  return NextResponse.json(task);
}`;

const nextClient = `"use client";
import { useState } from "react";

export function TaskItem({ task }: { task: { id: string; done: boolean } }) {
  const [done, setDone] = useState(task.done);

  async function toggle(next: boolean) {
    const previous = done;
    setDone(next); // optimistic update
    try {
      const res = await fetch(\`/api/tasks/\${task.id}\`, {
        method: "PATCH",
        body: JSON.stringify({ done: next }),
      });
      if (!res.ok) setDone(previous); // rollback on HTTP error
    } catch {
      setDone(previous); // rollback on network failure
    }
  }

  return (
    <input
      type="checkbox"
      checked={done}
      onChange={(e) => toggle(e.target.checked)}
    />
  );
}`;

const pulsifySchema = `import { definePulse, object } from "pulsify-core";

export const Task = definePulse("Task", object({
  title: "string",
  done: "boolean",
})).materialize();`;

const pulsifySetup = `import { createCloudConnector } from "pulsify-cloud";
import { setDefaultPulseOptions } from "pulsify-core";
import { createIndexedDbConnector } from "pulsify-indexeddb";

setDefaultPulseOptions({
  connectors: [
    createIndexedDbConnector({ name: "my-app" }),
    createCloudConnector({ url: PULSIFY_URL, token }),
  ],
  connect: true,
});`;

const pulsifyReact = `"use client";
import { useLoadPulse } from "pulsify-react";
import { Task } from "@/lib/schema";

export function TaskItem({ id }: { id: string }) {
  const task = useLoadPulse(Task, id);

  return (
    <label>
      <input
        type="checkbox"
        checked={task.done}
        onChange={(e) => (task.done = e.target.checked)}
      />
      <input
        value={task.title}
        onChange={(e) => (task.title = e.target.value)}
      />
    </label>
  );
}`;

const writePipeline = `task.done = true
  -> proxy validates "boolean" and updates memory (~0.18 us)
  -> only components reading task.done re-render
  -> saved to local IndexedDB and broadcast to other open tabs
  -> batched into a ~24-byte frame and synced to Pulsify Cloud + peers`;

export default function FullStackNextjsWithoutCrudLocalFirst() {
	return (
		<>
			<p>
				Think about what you actually want to express when a user checks a box
				in a web app. In memory, it is a single assignment on a plain object:{" "}
				<code>task.done = true</code>.
			</p>
			<p>
				Now think about what a mainstream full-stack React application makes you
				write to ship that single assignment safely to production:
			</p>
			<ul>
				<li>An async loader to fetch the initial JSON</li>
				<li>An API endpoint and a request validation schema</li>
				<li>A SQL query to update the row</li>
				<li>A client mutation hook with loading and error states</li>
				<li>
					An optimistic UI update, a rollback handler and cache invalidation
				</li>
			</ul>
			<CodeBlock title="mental-model.ts" code={beforeAfter} />
			<p>
				Most of the code in a modern web codebase is not business logic. It is{" "}
				<strong>plumbing</strong> that shuttles JSON back and forth between
				React state and a remote database.
			</p>
			<p>
				With <strong>Pulsify</strong> and <strong>Pulsify Cloud</strong>, you
				define your schema once and mutate normal TypeScript objects directly.
				Local persistence, cloud sync and live updates across connected peers
				happen automatically.
			</p>

			<h2>What one checkbox actually takes in Next.js</h2>
			<p>
				Take the smallest possible feature in a classic{" "}
				<strong>Next.js (App Router)</strong> app: toggling{" "}
				<code>task.done</code>. First, you need an API route on the server to
				receive the request and update the database:
			</p>
			<CodeBlock title="app/api/tasks/[id]/route.ts" code={nextServer} />
			<p>
				Then, on the client, you cannot wait for the network before updating the
				checkbox or every click feels sluggish. You have to mirror the value in
				React state, flip it right away, send the <code>PATCH</code> request in
				the background, and revert it if anything fails:
			</p>
			<CodeBlock title="components/TaskItem.tsx" code={nextClient} />
			<p>
				We have not even added Zod validation, cache invalidation (like TanStack
				Query), or editing <code>task.title</code> yet. And despite writing both
				files, look at what is <strong>still missing</strong>:
			</p>
			<ul>
				<li>
					<strong>No live sync:</strong> Open a second tab or share the task
					with a teammate and nothing updates without refreshing, unless you add
					WebSockets on top.
				</li>
				<li>
					<strong>Typing is awkward:</strong> Firing <code>PATCH</code> on every
					keystroke causes out-of-order HTTP responses to fight the user’s
					cursor.
				</li>
				<li>
					<strong>No offline support:</strong> Lose Wi-Fi for two seconds and
					the checkbox snaps right back to its old state.
				</li>
			</ul>

			<h2>The same Next.js app with Pulsify</h2>
			<p>
				With Pulsify, there is no CRUD endpoint to write at all. You wire your
				schema and connectors once, then work with plain objects everywhere.
			</p>

			<h3>1. Define the schema once</h3>
			<p>
				One definition gives you TypeScript types, runtime validation, binary
				encoding and conflict-free merge rules:
			</p>
			<CodeBlock title="lib/schema.ts" code={pulsifySchema} />

			<h3>2. Connect local and cloud storage once</h3>
			<p>
				Configure your connectors once in the browser. IndexedDB opens instantly
				from disk (and works offline), while Pulsify Cloud syncs in the
				background over a single multiplexed WebSocket:
			</p>
			<CodeBlock title="lib/pulsify.ts" code={pulsifySetup} />

			<h3>3. Mutate plain objects in React</h3>
			<p>
				Wrap your tree in React <code>&lt;Suspense&gt;</code>, load the task
				with <code>useLoadPulse()</code>, and assign properties directly:
			</p>
			<CodeBlock title="components/TaskItem.tsx" code={pulsifyReact} />
			<p>
				That small component handles toggling <code>task.done</code> and live
				keystroke editing on <code>task.title</code>, with zero backend CRUD
				routes. There is no <code>await</code>, no <code>fetch()</code>, no
				optimistic rollback code and no cache invalidation. Every edit persists
				offline, survives reloads and appears live on every connected device.
			</p>
			<Note>
				In Next.js, pulses run strictly in <code>"use client"</code> components
				via <code>useLoadPulse()</code>, never in Server Components or Server
				Actions. The browser loads straight from local IndexedDB without holding
				user state in shared Node memory. See the{" "}
				<a href="/docs/frontend/react">React guide</a>.
			</Note>

			<h2>What happens when you write task.done = true?</h2>
			<p>
				There is no hidden blocking network request behind that assignment. The
				local CRDT replica is authoritative, so writes are synchronous:
			</p>
			<CodeBlock title="write-path.txt" code={writePipeline} />
			<div class={blog.tableWrap}>
				<table>
					<thead>
						<tr>
							<th>Concern</th>
							<th>Classic Next.js CRUD</th>
							<th>Next.js + Pulsify</th>
						</tr>
					</thead>
					<tbody>
						<tr>
							<td>Adding a new editable field</td>
							<td>Update route, validator, fetch call and optimistic state</td>
							<td>Add field to schema, assign it in JSX</td>
						</tr>
						<tr>
							<td>Write latency</td>
							<td>Network round-trip unless hand-coded optimistically</td>
							<td>Synchronous (~0.18 µs), zero optimistic boilerplate</td>
						</tr>
						<tr>
							<td>Multi-tab &amp; multiplayer</td>
							<td>Requires separate WebSocket infrastructure</td>
							<td>Built into every property assignment</td>
						</tr>
						<tr>
							<td>Offline &amp; flaky Wi-Fi</td>
							<td>Requests fail and roll back</td>
							<td>Saved in IndexedDB, merges automatically on reconnect</td>
						</tr>
						<tr>
							<td>Payload for one toggle</td>
							<td>HTTP headers + JSON body</td>
							<td>~24-byte binary patch</td>
						</tr>
					</tbody>
				</table>
			</div>

			<h2>What still belongs on your server?</h2>
			<p>
				Skipping CRUD does not mean deleting Next.js Route Handlers altogether.
				Keep server routes for tasks that genuinely need{" "}
				<strong>private secrets or external side effects</strong>: handling
				Stripe webhooks, sending emails or calling third-party APIs.
			</p>
			<p>
				Everything else, the 80% to 90% of code spent loading, validating,
				caching, saving and syncing user-facing state, collapses into{" "}
				<code>item.key = newValue</code>.
			</p>

			<h2>Try it in five minutes</h2>
			<ul>
				<li>
					Read the <a href="/docs/frontend/react">React guide</a> (also
					available for <a href="/docs/frontend/vue">Vue</a>,{" "}
					<a href="/docs/frontend/svelte">Svelte</a> and{" "}
					<a href="/docs/frontend/solid">Solid</a>)
				</li>
				<li>
					Follow the <a href="/docs/cloud/tutorial">Pulsify Cloud tutorial</a>{" "}
					or run <code>bun run pulsify dev</code> locally
				</li>
				<li>
					Explore the live <a href="/demos">collaborative demos</a>
				</li>
			</ul>
		</>
	);
}
