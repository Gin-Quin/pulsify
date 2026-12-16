import { Seo } from "~/components/Seo";
import { CodeBlock } from "~/components/CodeBlock";

const environments = `import { createCloudClient, signCloudToken } from "pulsify-cloud";

const project = createCloudClient({ url, credential: process.env.PULSIFY_API_KEY! });
// Provision once. Store both returned secrets on the backend.
const dev = await project.createEnvironment("dev");
const cloud = createCloudClient({ url, credential: dev.apiKey });
await cloud.grant({ subject: "alice", prefix: "alice", role: "owner" });

// After Alice signs in, send only dev.url and this token to her browser.
const token = await signCloudToken({ subject: "alice" }, dev.tokenSecret);`;

const listing = `import { createCloudClient } from "pulsify-cloud";

const cloud = createCloudClient({ url, credential: process.env.DEV_API_KEY! });
let afterRoot: string | undefined;
do {
  const page = await cloud.listRoots({ after: afterRoot });
  for (const root of page.roots) {
    let after: string | undefined;
    do {
      const docs = await cloud.listDocuments(root, { after, limit: 100 });
      for (const id of docs.documents) console.log(id);
      after = docs.next;
    } while (after);
  }
  afterRoot = page.next;
} while (afterRoot);`;

const deletion = `import { createCloudClient } from "pulsify-cloud";

const cloud = createCloudClient({ url, credential: process.env.PULSIFY_API_KEY! });
await cloud.deleteDocument("alice/notes/n1"); // the note, its sub-documents, their grants
await cloud.deleteDocument("alice");          // the whole root and all its descendants`;

const cloudSnapshots = `import { destroyPulse, restorePulse } from "pulsify-core";
import { createCloudClient } from "pulsify-cloud";

// In the browser, with the user's token: an editor snapshots, a reader opens.
const cloud = createCloudClient({ url, credential: () => fetchToken() });

const saved = await cloud.snapshot(note.id, { label: "Sent to the client" });
await cloud.snapshots(note.id); // [{ id, time, label, subject, version }], oldest first

const old = await cloud.loadSnapshot(Note, note.id, saved.id); // a read-only pulse
restorePulse(note, old); // the client writes the restore, sent like any edit
destroyPulse(old);

await cloud.deleteSnapshot(note.id, saved.id); // an owner`;

const authors = `import { getPulseHistory } from "pulsify-core";
import { createCloudClient } from "pulsify-cloud";

// With the token of a reader of the document, or the API key.
const cloud = createCloudClient({ url, credential: () => fetchToken() });

// The user an actor of the history belongs to: the subject of their token.
for (const version of getPulseHistory(invoice, "total")) {
  const userId = await cloud.actorSubject(invoice.id, version.actor);
  console.log(version.value, userId ?? "unknown");
}

// Everything for one document in one request, write by write.
const who = await cloud.authors(invoice.id);
for (const version of getPulseHistory(invoice, "total")) {
  const { subject, receivedFrom, verified } = who.of(version);
  // verified: \`subject\` claimed the actor and sent this write itself
}`;

const accounts = `import { createPulseScope, setDefaultPulseOptions } from "pulsify-core";
import { createCloudConnector } from "pulsify-cloud";

// On sign-in: \`identity\` is the subject you sign into that user's tokens.
const cloud = createCloudConnector({ url, token: fetchToken });
setDefaultPulseOptions({
  scope: createPulseScope({ identity: user.id }),
  connectors: [cloud, local],
});
// On sign-out: cloud.close(), then a new scope and connector for the next user.`;

const expiry = `import { createCloudClient } from "pulsify-cloud";

const cloud = createCloudClient({ url, credential: process.env.PULSIFY_API_KEY! });

// A meeting room, a game, a whiteboard: it lives while someone uses it.
const room = \`room-\${crypto.randomUUID()}\`;
await cloud.grant({ subject: "*", prefix: room, role: "editor" });
await cloud.expire(room, { idleMs: 10 * 60_000 }); // erased ten minutes after the last socket closed`;

export default function CloudDocuments() {
	return (
		<>
			<Seo
				title="Managing cloud documents · Pulsify Docs"
				description="List document IDs by environment on Pulsify Cloud, manage keys, delete documents, restore snapshots and see who wrote what."
			/>
			<h1>Managing documents</h1>
			<p>
				To browse the data in your browser, open{" "}
				<a href="/docs/cloud/studio">Pulsify Studio</a> from the dashboard.
				Choose an environment to inspect its documents, schemas and history.
			</p>
			<p>
				Use <code>createCloudClient</code> on your backend to browse document
				IDs, manage environments and control access. Keep API keys and token
				secrets on the server.
			</p>
			<h2 id="environments">Environments</h2>
			<p>
				On Pulsify Cloud, your existing project URL and keys work in{" "}
				<code>production</code>. Create a separate environment for development
				or staging so that <code>alice/notes</code> can have independent
				content, access rules and snapshots in each. All environments share the
				project’s quotas.
			</p>
			<CodeBlock title="provision.ts" code={environments} />
			<p>
				At the project URL, the API key selects the environment. For a browser,
				pass the environment’s URL and a signed user token to{" "}
				<code>createCloudConnector</code>. Give each environment its own pulse
				scope and offline database to keep local copies separate.
			</p>
			<p>
				The original project key lets you call <code>listEnvironments()</code>{" "}
				for IDs, names and URLs. <code>renameEnvironment(id, name)</code> keeps
				the URL and both keys. <code>rotateEnvironmentKeys(id)</code> replaces
				both secrets for new requests. Save the new values when you receive
				them. Existing sockets remain connected.
			</p>
			<p>
				<code>deleteEnvironment(id)</code> revokes access and schedules
				permanent deletion of every root in the environment. Reusing the name
				starts fresh. Production is permanent and its keys are managed from the
				dashboard.
			</p>
			<h2 id="listing">List document IDs</h2>
			<p>
				Use the environment’s API key to list roots, then request the IDs for
				each root without downloading their contents. Pass <code>next</code> as{" "}
				<code>after</code> until the last page omits it. Each page defaults to
				100 IDs and accepts a limit from 1 to 1000.
			</p>
			<CodeBlock title="list.ts" code={listing} />
			<p>
				A root can be empty or expired. <code>listDocuments</code> includes the
				root document if stored and all descendants with committed writes, even
				if a parent no longer references them. Deleted and offline-only
				documents stay out of the list.
			</p>

			<h2>Delete documents</h2>
			<p>
				<code>deleteDocument</code> erases a document, everything below it and
				the grants on them. It takes the API key, or the token of an owner of
				the document. Open pulses of an erased document stop with{" "}
				<code>NOT_FOUND</code> instead of uploading it again. Deleting the root
				retires its name and all descendant IDs permanently.
			</p>
			<CodeBlock title="delete.ts" code={deletion} />
			<p>
				The server keeps a deletion marker so that an offline client cannot
				upload the document again. Use a fresh ID for a new document.
			</p>

			<h2 id="snapshots">Snapshots</h2>
			<p>
				A field keeps its last value only, unless it is{" "}
				<a href="/docs/modifiers#versioned">versioned</a>. To go back to a past
				state of a document without keeping every edit, take snapshots of it:
				the server copies the rows it holds for the document, with its clock and
				the subject of the token, without ever reading them. A snapshot has the
				size of the document, counts in your storage, and is erased with it. For
				a document that keeps every write, it is the version alone and stores
				nothing more.
			</p>
			<CodeBlock title="snapshots.ts" code={cloudSnapshots} />
			<p>
				An editor of the document creates snapshots, a reader lists and opens
				them, an owner erases them, and the API key does all of it. The server
				copies what it has received, so take a snapshot once the pulse is{" "}
				<code>synced</code>. Opening one gives a read-only pulse, detached from
				the live document, to render with the same components; the{" "}
				<a href="/docs/migrations">migrations</a> added since it was made are
				applied to it. <code>restorePulse</code> then replaces the live document
				by a new <a href="/docs/modifiers#restore">generation</a> of it.
			</p>

			<h2 id="authors">Who wrote a document</h2>
			<p>
				The <a href="/docs/modifiers#history">history</a> of a document names
				the <em>actor</em> of every write: a number a page or a device writes
				under, not a user. Pulsify Cloud knows who is behind it. When a client
				first uploads writes of an actor it created, the root binds that actor
				to the subject of the connection's token, for good: one actor has one
				user. <code>actorSubject</code> asks the root, and resolves to{" "}
				<code>undefined</code> for an actor that no account has claimed.
			</p>
			<CodeBlock title="authors.ts" code={authors} />
			<p>
				A reader of the document can ask about the actors that wrote it, and the
				API key about any actor of the root. That is who owns the actor. A
				client also uploads writes it did not make, those another replica gave
				it offline or through another connector, so the root also keeps which
				account sent each write: <code>authors</code> returns both. Show{" "}
				<code>subject</code> as the author when <code>verified</code> is true.
				When it is false the server cannot tell: the write was relayed by{" "}
				<code>receivedFrom</code>, or its actor was never claimed. Writes are
				not signed, so this is as strong as your tokens: nobody can make a write
				appear as verified for another user, and an editor can take credit only
				for an actor that no one has claimed yet. <code>actorSubject</code> says
				whose the actor is, which is the author as long as only that user wrote
				under it: a dishonest editor can write under someone else's actor, and{" "}
				<code>verified</code> is what tells. A version with{" "}
				<code>migration: true</code> is a{" "}
				<a href="/docs/migrations">migration</a> that ran on that user's device:
				they edited nothing.
			</p>
			<p>
				Where the account can change on a device, give each account its own
				scope and connector: it is what keeps two accounts from writing under
				one actor, and what lets a page upload as its own what an earlier page
				of the same account wrote offline. A connector serves one account, and
				refuses a scope whose <code>identity</code> is not the subject of its
				token. Without an <code>identity</code>, the accounts of a profile share
				its actors: the server refuses the second account an actor of the first,
				and its client reports a <code>FORBIDDEN</code> error and writes under
				another actor from then on. Keep the local store on sign-out: it may
				hold writes that were not uploaded yet.
			</p>
			<CodeBlock title="accounts.ts" code={accounts} />

			<h2>Expire roots</h2>
			<p>
				Some roots only matter while people use them: a call, a game, a
				whiteboard shared for a meeting. <code>expire</code> gives a root a
				lifetime without sockets. Once its last socket has been closed for{" "}
				<code>idleMs</code>, the root erases itself with its documents, its
				grants and its Durable Object, and no longer counts in your storage. Any
				socket that opens in the meantime starts the countdown again, so a
				reload or a lost network does not end a room. A root that nobody
				connects to expires too, counted from the call.
			</p>
			<CodeBlock title="rooms.ts" code={expiry} />
			<p>
				It takes the API key, or the token of an owner of the root, and{" "}
				<code>idleMs</code> from a minute to thirty days. Calling it again
				replaces the lifetime. An expiring root is erased instead of compacted.
				Unlike <code>deleteDocument</code>, an expired root leaves no tombstone:
				its ID can be used again, as a new and empty root, after you grant
				access to it again. Until then, clients that still have the link get{" "}
				<code>FORBIDDEN</code>, and the empty root they wake up erases itself
				once they leave. The <a href="/demos">demos</a> work this way.
			</p>
		</>
	);
}
