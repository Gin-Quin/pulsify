import { afterEach, describe, expect, test } from "bun:test";
import {
	applyPulseUpdates,
	array,
	connectPulse,
	createPulse,
	createPulseScope,
	decodeMessage,
	definePresence,
	definePulse,
	destroyPulse,
	disconnectPulse,
	encodeMessage,
	exportPulseUpdates,
	getPulseHistory,
	getPulseMeta,
	joinPresence,
	loadPulse,
	object,
	richText,
	sub,
	pulseRef,
	type PulseMessage,
} from "pulsify-core";
import {
	CLOUD_PING,
	CLOUD_PONG,
	CLOUD_SUBPROTOCOLS,
	CLOUD_TOKEN_SUBPROTOCOL,
	cloudPath,
	createCloudClient,
	createCloudConnector,
	signCloudToken,
	type CloudConnection,
	type CloudConnectorOptions,
} from "pulsify-cloud";

export type CloudBackend = {
	url: string;
	tokenSecret: string;
	apiKey: string;
	/** How long a root stays idle before the host evicts it, sockets open. */
	hibernatesAfterMs?: number;
	/** How long after its last socket closed the host compacts a root, if it does. */
	compactsAfterMs?: number;
};

export const Note = definePulse(
	"CloudNote",
	object({ title: "string", body: richText() }),
).materialize();
export const Workspace = definePulse(
	"CloudWorkspace",
	object({ name: "string", notes: array(sub(Note)) }),
).materialize();

export async function eventually(
	check: () => unknown,
	timeoutMs = 5_000,
): Promise<void> {
	const start = Date.now();
	for (;;) {
		try {
			await check();
			return;
		} catch (error) {
			if (Date.now() - start > timeoutMs) throw error;
			await Bun.sleep(20);
		}
	}
}

/**
 * The behavior every Pulsify Cloud backend must share: routing, tokens,
 * grants, one multiplexed socket per root, selective subscriptions and live
 * role changes. Runs against real sockets.
 */
export function describeCloudBackend(
	name: string,
	backend: () => CloudBackend,
): void {
	const unique = (label: string) =>
		`${label}-${crypto.randomUUID().slice(0, 8)}`;
	const sign = (subject: string) =>
		signCloudToken({ subject }, backend().tokenSecret, { expiresIn: "10m" });
	const admin = () =>
		createCloudClient({ url: backend().url, credential: backend().apiKey });
	const userApi = (subject: string) =>
		createCloudClient({ url: backend().url, credential: () => sign(subject) });
	const opened: { close(): void }[] = [];
	afterEach(() => {
		for (const item of opened.splice(0)) item.close();
	});
	const device = (
		subject: string,
		options: Partial<CloudConnectorOptions> = {},
		/** What the scope says its account is; a token decides what it is. */
		identity?: string,
	) => {
		const connector = createCloudConnector({
			url: backend().url,
			token: () => sign(subject),
			lingerMs: 100,
			...options,
		});
		opened.push(connector);
		const errors: Error[] = [];
		const scope = createPulseScope(identity === undefined ? {} : { identity });
		return {
			connector,
			errors,
			options: {
				connectors: [connector],
				scope,
				timeoutMs: 5_000,
				onError: (error: Error) => errors.push(error),
			},
		};
	};
	const raw = async (
		root: string,
		subject: string | undefined,
		protocols: string[] = [CLOUD_SUBPROTOCOLS[2], CLOUD_SUBPROTOCOLS[1]],
		token?: string,
	) => {
		const credential = token ?? (subject ? await sign(subject) : undefined);
		const socket = new WebSocket(
			`${backend().url.replace(/^http/, "ws")}${cloudPath(root, "connect")}`,
			credential
				? [...protocols, CLOUD_TOKEN_SUBPROTOCOL + credential]
				: protocols,
		);
		opened.push(socket);
		socket.binaryType = "arraybuffer";
		const frames: PulseMessage[] = [];
		const texts: unknown[] = [];
		const welcomes: {
			server: Record<string, unknown>;
			presence?: boolean;
		}[] = [];
		/** The type of every message received, in order; `frame` for binary ones. */
		const order: string[] = [];
		socket.addEventListener("message", (event) => {
			if (typeof event.data !== "string") return void order.push("frame");
			const message = JSON.parse(event.data);
			order.push(message.type);
			if (message.type === "welcome") welcomes.push(message);
			else if (message.type !== "pong") texts.push(message);
		});
		socket.addEventListener("message", (event) => {
			if (typeof event.data !== "string")
				frames.push(decodeMessage(new Uint8Array(event.data)));
		});
		const closed = new Promise<CloseEvent>((resolve) =>
			socket.addEventListener("close", resolve),
		);
		const open = await new Promise<boolean>((resolve) => {
			socket.addEventListener("open", () => resolve(true));
			socket.addEventListener("error", () => resolve(false));
			socket.addEventListener("close", () => resolve(false));
		});
		return { socket, open, frames, texts, welcomes, order, closed };
	};
	/** Alice owns a root workspace with two rich-text notes, synced from device A. */
	const seed = async (label: string) => {
		const root = unique(label);
		await admin().grant({ subject: "alice", prefix: root, role: "owner" });
		const a = device("alice");
		const workspace = createPulse(
			Workspace,
			{ id: root, name: "Alice", notes: [] },
			a.options,
		);
		const first = createPulse(
			Note,
			{ title: "First", body: "Hello" },
			{ parent: workspace },
		);
		const second = createPulse(
			Note,
			{ title: "Second", body: "World" },
			{ parent: workspace },
		);
		workspace.notes.push(pulseRef(first), pulseRef(second));
		await Promise.all(
			[workspace, first, second].map((pulse) => connectPulse(pulse).synced),
		);
		return { root, a, workspace, first, second };
	};

	describe(`${name} cloud backend`, () => {
		test("serves health, rejects unknown routes and plain requests", async () => {
			const { url } = backend();
			expect(await (await fetch(`${url}/v1/health`)).json()).toEqual({
				ok: true,
			});
			const missing = await fetch(`${url}/v1/nothing`);
			expect(missing.status).toBe(404);
			expect(await missing.json()).toMatchObject({
				error: { code: "NOT_FOUND" },
			});
			const plain = await fetch(`${url}${cloudPath("root", "connect")}`);
			expect(plain.status).toBe(426);
			const preflight = await fetch(`${url}${cloudPath("root", "grants")}`, {
				method: "OPTIONS",
			});
			expect(preflight.status).toBe(204);
			expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
		});

		test("authenticates sockets and checks rights per document", async () => {
			const root = unique("auth");
			await admin().grant({ subject: "alice", prefix: root, role: "reader" });
			expect((await raw(root, undefined)).open).toBe(false);
			expect((await raw(root, undefined, undefined, "junk")).open).toBe(false);
			const forged = await signCloudToken(
				{ subject: "alice" },
				"another secret that is long enough to sign",
			);
			expect((await raw(root, undefined, undefined, forged)).open).toBe(false);
			const mallory = await raw(root, "mallory");
			expect(mallory.open).toBe(true);
			mallory.socket.send(
				encodeMessage({ kind: 1, docId: root, requestId: 1, vv: [] }),
			);
			await eventually(() => expect(mallory.frames).toHaveLength(1));
			expect(mallory.frames[0]).toMatchObject({ kind: 6, code: "FORBIDDEN" });
			expect(mallory.texts).toEqual([
				{ type: "role", docId: root, role: null },
			]);
			const alice = await raw(root, "alice");
			expect(alice.open).toBe(true);
			expect(alice.socket.protocol).toBe(CLOUD_SUBPROTOCOLS[2]);
			const legacy = await raw(root, "alice", [CLOUD_SUBPROTOCOLS[1]]);
			expect(legacy.socket.protocol).toBe(CLOUD_SUBPROTOCOLS[1]);
			expect((await raw(root, "alice", ["chat"])).open).toBe(false);
		});

		test("manages grants with the API key and lets owners share their subtree", async () => {
			const root = unique("grants");
			const other = unique("other");
			const api = admin();
			expect(
				await api.grant({ subject: "alice", prefix: root, role: "owner" }),
			).toEqual({ subject: "alice", prefix: root, role: "owner" });
			await api.grant({ subject: "dave", prefix: other, role: "owner" });
			for (const invalid of [
				{ subject: "bob", prefix: `${other}/x`, role: "reader" },
				{ subject: "bob", prefix: `${root}/x`, role: "admin" },
				{ subject: "", prefix: root, role: "reader" },
			])
				await expect(
					fetch(`${backend().url}${cloudPath(root, "grants")}`, {
						method: "PUT",
						headers: { Authorization: `Bearer ${backend().apiKey}` },
						body: JSON.stringify(invalid),
					}).then((response) => response.status),
				).resolves.toBe(400);
			const anonymous = await fetch(
				`${backend().url}${cloudPath(root, "grants")}`,
			);
			expect(anonymous.status).toBe(401);
			await expect(
				createCloudClient({ url: backend().url, credential: "junk" }).grants(
					root,
				),
			).rejects.toMatchObject({ code: "UNAUTHORIZED" });

			const alice = userApi("alice");
			const bob = userApi("bob");
			await expect(
				bob.grant({ subject: "bob", prefix: root, role: "owner" }),
			).rejects.toMatchObject({ code: "FORBIDDEN" });
			await alice.grant({
				subject: "bob",
				prefix: `${root}/notes`,
				role: "reader",
			});
			await alice.grant({
				subject: "*",
				prefix: `${root}/public`,
				role: "reader",
			});
			await expect(
				alice.grant({ subject: "bob", prefix: other, role: "reader" }),
			).rejects.toMatchObject({ code: "FORBIDDEN" });
			expect(await alice.grants(root)).toEqual([
				{ subject: "alice", prefix: root, role: "owner" },
				{ subject: "bob", prefix: `${root}/notes`, role: "reader" },
				{ subject: "*", prefix: `${root}/public`, role: "reader" },
			]);
			expect(await bob.grants(root)).toEqual([
				{ subject: "bob", prefix: `${root}/notes`, role: "reader" },
			]);
			expect(await api.grants(root, { subject: "bob" })).toHaveLength(1);
			expect(await api.grants(root, { prefix: `${root}/public` })).toHaveLength(
				1,
			);
			expect(
				await alice.revoke({ subject: "bob", prefix: `${root}/notes` }),
			).toBe(true);
			expect(
				await alice.revoke({ subject: "bob", prefix: `${root}/notes` }),
			).toBe(false);
			await expect(alice.usage(root)).rejects.toMatchObject({
				code: "FORBIDDEN",
			});
			expect(await api.usage(root)).toMatchObject({
				root,
				documents: 0,
				rows: 0,
				bytes: 0,
			});
		});

		test("only the API key can page through live document IDs, without changing subscriptions", async () => {
			const { root, first, second } = await seed("listing");
			const api = admin();
			const children = [first.id, second.id].sort();
			const page = await api.listDocuments(root, { limit: 1 });
			expect(page).toEqual({ documents: [root], next: root });
			expect(await api.listDocuments(root, { after: root, limit: 2 })).toEqual({
				documents: children,
			});
			await expect(userApi("alice").listDocuments(root)).rejects.toMatchObject({
				code: "FORBIDDEN",
			});
			for (const options of [
				{ limit: 0 },
				{ limit: 1001 },
				{ limit: 1.5 },
				{ after: "another/id" },
			])
				await expect(api.listDocuments(root, options)).rejects.toMatchObject({
					code: "BAD_REQUEST",
				});
			const response = await fetch(
				`${backend().url}${cloudPath(root, "documents")}?docId=${encodeURIComponent(root)}`,
				{ headers: { Authorization: `Bearer ${backend().apiKey}` } },
			);
			expect(response.status).toBe(200);
			expect((await api.usage(root)).connections).toBe(1);
			await api.deleteDocument(first.id);
			expect(await api.listDocuments(root)).toEqual({
				documents: [root, second.id],
			});
			await api.deleteDocument(root);
			expect(await api.listDocuments(root)).toEqual({ documents: [] });
		});

		test("multiplexes a root and its sub-documents over one socket", async () => {
			const { root, a, first, second } = await seed("tree");
			expect(a.connector.connections).toHaveLength(1);
			expect([...a.connector.connections[0]!.documents].sort()).toEqual(
				[root, first.id, second.id].sort(),
			);
			expect(a.connector.connections[0]!.envelope).toBe(2);

			const b = device("alice");
			const workspace = await loadPulse(Workspace, root, {
				...b.options,
			});
			const [bFirst, bSecond] = workspace.notes.map((note) => note.pulse!);
			expect(bFirst!.title).toBe("First");
			expect(String(bSecond!.body)).toBe("World");
			expect(b.connector.connections).toHaveLength(1);
			expect(b.connector.connections[0]!.documents).toHaveLength(3);
			expect(b.connector.roleOf(root)).toBe("owner");

			first.body.insert(5, " there");
			await eventually(() => expect(String(bFirst!.body)).toBe("Hello there"));
			bSecond!.title = "Second, from B";
			await eventually(() => expect(second.title).toBe("Second, from B"));

			const usage = await admin().usage(root);
			expect(usage.documents).toBe(3);
			expect(usage.rows).toBeGreaterThan(0);
			expect(usage.connections).toBe(2);
		});

		test("subscribes to the documents a client loads, and only those", async () => {
			const { root, workspace, first, second } = await seed("select");
			const c = device("alice");
			const note = await loadPulse(Note, first.id, c.options);
			expect(c.connector.connections[0]!.documents).toEqual([first.id]);

			const probe = await raw(root, "alice");
			probe.socket.send(
				encodeMessage({ kind: 1, docId: first.id, requestId: 1, vv: [] }),
			);
			await eventually(() =>
				expect(probe.frames.some((frame) => frame.kind === 2)).toBe(true),
			);
			expect(probe.texts).toContainEqual({
				type: "role",
				docId: first.id,
				role: "owner",
			});
			const received = () =>
				probe.frames
					.filter((frame) => frame.kind === 4)
					.map((frame) => frame.docId);

			second.title = "Not for the probe";
			workspace.name = "Not for the probe either";
			first.title = "For the probe";
			await eventually(() => expect(note.title).toBe("For the probe"));
			await eventually(() => expect(received()).toEqual([first.id]));

			probe.socket.send(
				JSON.stringify({ type: "unsubscribe", docId: first.id }),
			);
			probe.socket.send(
				encodeMessage({
					kind: 1,
					docId: `${root}/barrier`,
					requestId: 2,
					vv: [],
				}),
			);
			await eventually(() =>
				expect(probe.frames.some((frame) => frame.requestId === 2)).toBe(true),
			);
			first.title = "After unsubscribing";
			await eventually(() => expect(note.title).toBe("After unsubscribing"));
			await Bun.sleep(50);
			expect(received()).toEqual([first.id]);

			destroyPulse(note);
			await eventually(() => expect(c.connector.connections).toHaveLength(0));
		});

		test("streams a subtree beyond 256 documents in one fetch over a real socket", async () => {
			const root = unique("large-subtree");
			await admin().grant({ subject: "alice", prefix: root, role: "owner" });
			const writer = await raw(root, "alice");
			for (let i = 0; i <= 270; i++) {
				const docId = i ? `${root}/child/${i}` : root;
				writer.socket.send(
					encodeMessage({ kind: 1, docId, requestId: 2 * i + 1, vv: [] }),
				);
				writer.socket.send(
					encodeMessage({
						kind: 4,
						docId,
						requestId: 2 * i + 2,
						vv: [],
						rows: [
							{
								docId,
								sid: 70001,
								clock: 1,
								span: 1,
								dependencies: [],
								operations: Uint8Array.of(99),
							},
						],
					}),
				);
			}
			await eventually(() =>
				expect(
					writer.frames.find((frame) => frame.requestId === 542),
				).toMatchObject({ kind: 5 }),
			);
			let requests = 0,
				acknowledgements = 0;
			const reader = device("alice", {
				createSocket(url, protocols) {
					const socket = new WebSocket(url, protocols),
						send = socket.send.bind(socket);
					socket.send = (data) => {
						if (typeof data === "string") {
							const message = JSON.parse(data);
							if (message.type === "fetch") requests++;
							if (message.type === "fetch-ack") acknowledgements++;
						}
						send(data);
					};
					return socket;
				},
			});
			const result = await reader.connector.prefetch!(root, {
				descendants: true,
				vectors: [],
				timeoutMs: 5000,
			});
			expect(result?.documents.size).toBe(271);
			expect(result?.complete).toBe(true);
			expect(requests).toBe(1);
			expect(acknowledgements).toBeGreaterThan(1);
			expect(reader.connector.connections[0]!.documents).toEqual([]);
		});

		test("enforces reader roles and applies grant changes to live sessions", async () => {
			const { root, first, workspace } = await seed("roles");
			await admin().grant({ subject: "bob", prefix: first.id, role: "reader" });
			const b = device("bob");
			const roles: [string, string | null][] = [];
			b.connector.onRole((docId, role) => roles.push([docId, role]));
			const note = await loadPulse(Note, first.id, b.options);
			expect(note.title).toBe("First");
			expect(b.connector.roleOf(first.id)).toBe("reader");
			await expect(loadPulse(Workspace, root, b.options)).rejects.toMatchObject(
				{
					code: "FORBIDDEN",
				},
			);
			expect(b.connector.roleOf(root)).toBeNull();

			await admin().grant({ subject: "bob", prefix: first.id, role: "editor" });
			await eventually(() =>
				expect(b.connector.roleOf(first.id)).toBe("editor"),
			);
			note.title = "Edited by Bob";
			await eventually(() => expect(first.title).toBe("Edited by Bob"));

			b.errors.length = 0;
			await admin().revoke({ subject: "bob", prefix: first.id });
			await eventually(() => expect(b.connector.roleOf(first.id)).toBeNull());
			await eventually(() => expect(getPulseMeta(note).status).toBe("error"));
			expect(
				b.errors.map((error) => (error as { code?: string }).code),
			).toContain("FORBIDDEN");
			expect(roles).toEqual([
				[first.id, "reader"],
				[root, null],
				[first.id, "editor"],
				[first.id, null],
			]);

			await admin().grant({ subject: "*", prefix: root, role: "reader" });
			const c = device("carol");
			const readOnly = await loadPulse(Workspace, root, c.options);
			readOnly.name = "Carol was here";
			await eventually(() =>
				expect(
					c.errors.map((error) => (error as { code?: string }).code),
				).toContain("FORBIDDEN"),
			);
			await Bun.sleep(50);
			expect(workspace.name).toBe("Alice");
		});

		test("deletes a document with its sub-documents and grants, then a whole root", async () => {
			const { root, a, first, second } = await seed("delete");
			await admin().grant({ subject: "bob", prefix: first.id, role: "editor" });
			await expect(
				userApi("bob").deleteDocument(first.id),
			).rejects.toMatchObject({ code: "FORBIDDEN" });
			await expect(
				userApi("alice").deleteDocument(`${unique("other")}/x`),
			).rejects.toMatchObject({ code: "FORBIDDEN" });

			expect(await userApi("alice").deleteDocument(first.id)).toBe(1);
			await eventually(() => expect(getPulseMeta(first).status).toBe("error"));
			expect(
				a.errors.map((error) => (error as { code?: string }).code),
			).toContain("NOT_FOUND");
			expect(getPulseMeta(second).status).not.toBe("error");
			expect(await admin().grants(root)).toEqual([
				{ subject: "alice", prefix: root, role: "owner" },
			]);
			expect((await admin().usage(root)).documents).toBe(2);

			expect(await admin().deleteDocument(root)).toBe(2);
			await eventually(() => expect(getPulseMeta(second).status).toBe("error"));
			expect(await admin().grants(root)).toEqual([]);
			expect(await admin().usage(root)).toMatchObject({
				documents: 0,
				rows: 0,
			});
		});

		test("deleted prefixes reject offline uploads, unseen descendants and root-name reuse", async () => {
			const { root, first } = await seed("permanent-delete");
			await admin().deleteDocument(first.id);
			const probe = await raw(root, "alice");
			for (const [index, docId] of [
				first.id,
				`${first.id}/never-seen`,
			].entries()) {
				const requestId = index * 2 + 10;
				probe.socket.send(encodeMessage({ kind: 1, docId, requestId, vv: [] }));
				await eventually(() =>
					expect(
						probe.frames.find((frame) => frame.requestId === requestId),
					).toMatchObject({ kind: 6, code: "NOT_FOUND" }),
				);
				const copy = createPulse(
					Note,
					{ id: docId, title: "Offline", body: "Never uploaded" },
					{ scope: createPulseScope(), sessionId: 70002 },
				);
				probe.socket.send(
					encodeMessage({
						kind: 4,
						docId,
						requestId: requestId + 1,
						vv: [],
						rows: getPulseMeta(copy).log.missing([]),
					}),
				);
				await eventually(() =>
					expect(
						probe.frames.find((frame) => frame.requestId === requestId + 1),
					).toMatchObject({ kind: 6, code: "NOT_FOUND" }),
				);
				destroyPulse(copy);
			}
			expect((await admin().usage(root)).documents).toBe(2);
			await admin().deleteDocument(root);
			await expect(
				admin().grant({ subject: "alice", prefix: root, role: "owner" }),
			).rejects.toMatchObject({ code: "NOT_FOUND" });
		});

		test("keeps the subscriptions of an idle root, however many a socket has", async () => {
			const { root, first } = await seed("idle");
			await admin().grant({ subject: "bob", prefix: root, role: "reader" });
			const probe = await raw(root, "bob");
			// More than a socket can carry by itself where idle roots are evicted.
			const documents = [
				first.id,
				...Array.from(
					{ length: 40 },
					(_, index) => `${root}/${"d".repeat(900)}${index}`,
				),
			].sort();
			documents.forEach((docId, index) =>
				probe.socket.send(
					encodeMessage({ kind: 1, docId, requestId: index + 1, vv: [] }),
				),
			);
			const told = (role: string | null) =>
				(probe.texts as { docId: string; role: string | null }[])
					.filter((text) => text.role === role)
					.map((text) => text.docId)
					.sort();
			await eventually(() => expect(told("reader")).toEqual(documents));

			await Bun.sleep(backend().hibernatesAfterMs ?? 0);
			await admin().grant({ subject: "bob", prefix: root, role: "editor" });
			await eventually(() => expect(told("editor")).toEqual(documents));
			first.title = "After the nap";
			await eventually(() =>
				expect(
					probe.frames.some(
						(frame) => frame.kind === 4 && frame.docId === first.id,
					),
				).toBe(true),
			);

			await Bun.sleep(backend().hibernatesAfterMs ?? 0);
			await admin().revoke({ subject: "bob", prefix: root });
			await eventually(() => expect(told(null)).toEqual(documents));
			expect(probe.socket.readyState).toBe(WebSocket.OPEN);
		}, 60_000);

		test("compacts the history of a root nobody is connected to, unseen by clients", async () => {
			const wait = backend().compactsAfterMs;
			// Compaction is scheduled by the host: not every one does.
			if (wait === undefined) return;
			const { root, a, first } = await seed("compaction");
			const connection = getPulseMeta(first).connections[0]!;
			// A title keeps its last value only: the text edits are the history.
			for (let index = 1; index <= 200; index++) {
				first.title = `Title ${index}`;
				first.body.insert(5, "!");
				first.body.delete(5, 1);
				// Leave a long unpacked tail by committing the last edits separately.
				if (index > 160) await connection.whenSynced;
			}
			const b = device("alice");
			const copy = await loadPulse(Note, first.id, b.options);
			await eventually(() => expect(copy.title).toBe("Title 200"));
			const written = (await admin().usage(root)).rows;
			expect(written).toBeGreaterThan(64);

			// Someone comes back before the root stayed idle long enough: nothing moves.
			a.connector.close();
			b.connector.close();
			const visitor = await raw(root, "alice");
			await Bun.sleep(wait + 1000);
			expect(await admin().usage(root)).toMatchObject({
				rows: written,
				connections: 1,
			});

			visitor.socket.close();
			await eventually(
				async () => expect((await admin().usage(root)).rows).toBeLessThan(20),
				wait + 5_000,
			);
			const c = device("alice");
			const workspace = await loadPulse(Workspace, root, c.options);
			const loaded = workspace.notes[0]!.pulse!;
			expect(loaded.title).toBe("Title 200");
			expect(String(loaded.body)).toBe("Hello");
			expect(getPulseMeta(loaded).log.missing([])).toEqual(
				getPulseMeta(first).log.missing([]),
			);
			const packed = (await admin().usage(root)).rows;
			loaded.title = "After the compaction";
			await eventually(async () =>
				expect((await admin().usage(root)).rows).toBe(packed + 1),
			);
		}, 30_000);

		test("says which user is behind each actor of a document's history", async () => {
			const root = unique("authors");
			const api = admin();
			await api.grant({ subject: "alice", prefix: root, role: "owner" });
			await api.grant({ subject: "bob", prefix: root, role: "editor" });
			await api.grant({ subject: "rita", prefix: root, role: "reader" });
			const a = device("alice", {}, "alice");
			const note = createPulse(
				Note,
				{ id: root, title: "Draft", body: "Hello" },
				a.options,
			);
			await connectPulse(note).synced;
			expect(a.connector.connections[0]!.subject).toBe("alice");
			const b = device("bob", {}, "bob");
			const theirs = await loadPulse(Note, root, b.options);
			theirs.title = "Edited by Bob";
			await eventually(() => expect(note.title).toBe("Edited by Bob"));

			// A reader asks the root who is behind the actors of the history.
			const rita = userApi("rita");
			const subjects = async (pulse: typeof note) => {
				const result: (string | undefined)[] = [];
				for (const version of getPulseHistory(pulse))
					result.push(await rita.actorSubject(pulse.id, version.actor));
				return result;
			};
			const mine = getPulseMeta(note).model.sid,
				bobs = getPulseMeta(theirs).model.sid;
			expect(mine).not.toBe(bobs);
			await eventually(async () =>
				expect(await subjects(note)).toEqual(["alice", "bob"]),
			);
			expect(await rita.actorSubject(root, mine)).toBe("alice");
			expect(await rita.actorSubject(root, bobs)).toBe("bob");
			// An actor nobody declared has no user: nothing is made up.
			expect(await rita.actorSubject(root, 123_456_789)).toBeUndefined();
			expect(await api.actorSubject(root, 123_456_789)).toBeUndefined();
			const authors = await rita.authors(root);
			expect(
				getPulseHistory(note).map((version) => authors.of(version)),
			).toEqual([
				{ subject: "alice", receivedFrom: "alice", verified: true },
				{ subject: "bob", receivedFrom: "bob", verified: true },
			]);

			// Who can read the document can ask, and nobody else.
			await expect(
				userApi("mallory").actorSubject(root, mine),
			).rejects.toMatchObject({ code: "FORBIDDEN" });
			await expect(userApi("mallory").authors(root)).rejects.toMatchObject({
				code: "FORBIDDEN",
			});
			const anonymous = await fetch(
				`${backend().url}${cloudPath(root, "actors")}?docId=${root}&actor=${mine}`,
			);
			expect(anonymous.status).toBe(401);

			// The binding is the root's: it outlives the sockets, an idle root
			// and a reconnection, and a new write of the actor is still its
			// user's.
			disconnectPulse(theirs);
			await eventually(() => expect(b.connector.connections).toHaveLength(0));
			await Bun.sleep(backend().hibernatesAfterMs ?? 0);
			theirs.title = "Bob, again";
			await connectPulse(theirs).synced;
			await eventually(() => expect(note.title).toBe("Bob, again"));
			// A title keeps its last write only: Bob's new one took the place
			// of his first.
			expect(await subjects(note)).toEqual(["alice", "bob"]);
			expect(getPulseHistory(note).at(-1)!.clock).toBeGreaterThan(1);
			const later = await rita.authors(root);
			expect(later.of(getPulseHistory(note).at(-1)!)).toEqual({
				subject: "bob",
				receivedFrom: "bob",
				verified: true,
			});

			// Mallory, now an editor, claims Alice's actor and writes under
			// Bob's: neither becomes hers, and neither write is theirs.
			await api.grant({ subject: "mallory", prefix: root, role: "editor" });
			const m = await raw(root, "mallory");
			m.socket.send(
				encodeMessage({ kind: 1, docId: root, requestId: 1, vv: [] }),
			);
			await eventually(() => expect(m.frames).toHaveLength(1));
			m.socket.send(
				JSON.stringify({ type: "actors", docId: root, actors: [mine, bobs] }),
			);
			await eventually(() =>
				expect(m.texts).toContainEqual({
					type: "actors",
					docId: root,
					refused: [mine, bobs],
				}),
			);
			expect(await rita.actorSubject(root, mine)).toBe("alice");
			expect(await rita.actorSubject(root, bobs)).toBe("bob");
		}, 60_000);

		test("never gives relayed writes to the account that relays them", async () => {
			const root = unique("relayed");
			const api = admin();
			await api.grant({ subject: "alice", prefix: root, role: "owner" });
			await api.grant({ subject: "bob", prefix: root, role: "editor" });
			const a = device("alice");
			const note = createPulse(
				Note,
				{ id: root, title: "Draft", body: "Hello" },
				a.options,
			);
			await connectPulse(note).synced;
			const creator = getPulseMeta(note).model.sid;

			// Alice's other device writes offline: its actor has never met the
			// server. Bob gets these rows another way, and uploads them.
			const a2 = device("alice");
			const offline = await loadPulse(Note, root, a2.options);
			disconnectPulse(offline);
			offline.title = "Written offline";
			const actor = getPulseMeta(offline).model.sid;
			expect(actor).not.toBe(creator);
			const b = device("bob");
			const theirs = await loadPulse(Note, root, b.options);
			applyPulseUpdates(
				theirs,
				exportPulseUpdates(offline, getPulseMeta(theirs).log.vector),
			);
			await eventually(() => expect(note.title).toBe("Written offline"));
			const last = () => getPulseHistory(note).at(-1)!;
			expect(last().actor).toBe(actor);
			expect(await api.actorSubject(root, actor)).toBeUndefined();
			expect((await api.authors(root)).of(last())).toEqual({
				receivedFrom: "bob",
				verified: false,
			});

			// Alice's device comes back with one more write. Its actor is hers
			// from now on; what Bob relayed stays what it was.
			const relayed = last();
			offline.title = "Online again";
			await connectPulse(offline).synced;
			await eventually(() => expect(note.title).toBe("Online again"));
			expect(await api.actorSubject(root, actor)).toBe("alice");
			const authors = await api.authors(root);
			expect(authors.of(relayed)).toEqual({
				subject: "alice",
				receivedFrom: "bob",
				verified: false,
			});
			expect(authors.of(last())).toEqual({
				subject: "alice",
				receivedFrom: "alice",
				verified: true,
			});
		});

		test("a client stops writing under an actor that another account holds", async () => {
			const root = unique("taken");
			const api = admin();
			await api.grant({ subject: "alice", prefix: root, role: "owner" });
			await api.grant({ subject: "*", prefix: root, role: "editor" });
			const a = device("alice");
			const note = createPulse(
				Note,
				{ id: root, title: "Draft", body: "Hello" },
				a.options,
			);
			await connectPulse(note).synced;
			const b = device("bob");
			const theirs = await loadPulse(Note, root, b.options);
			// Mallory takes the actor Bob's device is about to write under.
			const taken = getPulseMeta(theirs).model.sid;
			const m = await raw(root, "mallory");
			m.socket.send(
				encodeMessage({ kind: 1, docId: root, requestId: 1, vv: [] }),
			);
			await eventually(() => expect(m.frames).toHaveLength(1));
			m.socket.send(
				JSON.stringify({ type: "actors", docId: root, actors: [taken] }),
			);
			await eventually(async () =>
				expect(await api.actorSubject(root, taken)).toBe("mallory"),
			);

			// Bob's first write was made under it: the server stores it,
			// unverified, and tells his device, which says so and moves on.
			theirs.title = "Bob's first";
			await eventually(() =>
				expect(
					b.errors.map((error) => (error as { code?: string }).code),
				).toContain("FORBIDDEN"),
			);
			theirs.body.insert(0, "Bob: ");
			const next = getPulseMeta(theirs).model.sid;
			expect(next).not.toBe(taken);
			await eventually(() => expect(String(note.body)).toBe("Bob: Hello"));
			expect(note.title).toBe("Bob's first");
			expect(await api.actorSubject(root, next)).toBe("bob");
			const authors = await api.authors(root);
			const of = (actor: number) =>
				authors.of(
					getPulseHistory(note).find((version) => version.actor === actor)!,
				);
			expect(of(taken)).toEqual({
				subject: "mallory",
				receivedFrom: "bob",
				verified: false,
			});
			expect(of(next)).toEqual({
				subject: "bob",
				receivedFrom: "bob",
				verified: true,
			});
		});

		test("refuses a scope whose identity is not the account of the token, and a connector that changes account", async () => {
			const root = unique("identity");
			await admin().grant({ subject: "*", prefix: root, role: "editor" });
			const a = device("alice", {}, "alice");
			const note = createPulse(
				Note,
				{ id: root, title: "Draft", body: "Hello" },
				a.options,
			);
			await connectPulse(note).synced;

			// A token of Bob under a scope that says Alice.
			const stale = device("bob", { lingerMs: 0 }, "alice");
			await expect(
				loadPulse(Note, root, { ...stale.options, reconnect: false }),
			).rejects.toMatchObject({ code: "FORBIDDEN" });

			// A stale token once, at sign-in: the session it opens fails, and
			// the connector is not that account's for it.
			const tokens = ["bob", "alice"];
			const fresh = createCloudConnector({
				url: backend().url,
				token: () => sign(tokens.shift() ?? "alice"),
				lingerMs: 0,
			});
			opened.push(fresh);
			const mine = {
				connectors: [fresh],
				scope: createPulseScope({ identity: "alice" }),
				reconnect: false as const,
			};
			await expect(loadPulse(Note, root, mine)).rejects.toMatchObject({
				code: "FORBIDDEN",
			});
			await eventually(() => expect(fresh.connections).toHaveLength(0));
			expect((await loadPulse(Note, root, mine)).title).toBe("Draft");
			expect(fresh.connections[0]!.subject).toBe("alice");

			// One connector, two accounts in turn.
			let subject = "carol";
			const connector = createCloudConnector({
				url: backend().url,
				token: () => sign(subject),
				lingerMs: 0,
			});
			opened.push(connector);
			const first = await loadPulse(Note, root, {
				connectors: [connector],
				scope: createPulseScope(),
			});
			destroyPulse(first);
			await eventually(() => expect(connector.connections).toHaveLength(0));
			subject = "dave";
			await expect(
				loadPulse(Note, root, {
					connectors: [connector],
					scope: createPulseScope(),
					reconnect: false,
				}),
			).rejects.toMatchObject({ code: "FORBIDDEN" });
		});

		test("relays presence between the sessions of a document and announces departures", async () => {
			const { root, first, second, workspace } = await seed("presence");
			await admin().grant({ subject: "bob", prefix: first.id, role: "reader" });
			const Viewer = definePresence("viewer", object({ name: "string" }), {
				throttleMs: 0,
			});
			const names = (presence: { others: readonly any[] }) =>
				presence.others
					.map((other) => [other.subject, other.state.name])
					.sort();
			// A client that never used presence must not receive its frames.
			const old = await raw(root, "alice");
			await eventually(() => expect(old.welcomes).toHaveLength(1));
			// Presence is a capability a backend announces in its welcome.
			if (!old.welcomes[0]!.presence) return;
			old.socket.send(
				encodeMessage({ kind: 1, docId: first.id, requestId: 1, vv: [] }),
			);
			await eventually(() => expect(old.frames).toHaveLength(1));

			const b = device("bob");
			const note = await loadPulse(Note, first.id, b.options);
			const alice = joinPresence(first, Viewer);
			const bob = joinPresence(note, Viewer);
			alice.set({ name: "Alice" });
			// A reader publishes too, and its subject comes from its token.
			bob.set({ name: "I am Alice" });
			await eventually(() => {
				expect(names(bob)).toEqual([["alice", "Alice"]]);
				expect(names(alice)).toEqual([["bob", "I am Alice"]]);
			});
			expect(alice.others[0]!.peer).not.toBe(bob.others[0]!.peer);

			// Presence belongs to one document: other documents see nothing.
			const elsewhere = joinPresence(second, Viewer);
			const onRoot = joinPresence(workspace, Viewer);
			onRoot.set({ name: "On the workspace" });
			await Bun.sleep(50);
			expect(elsewhere.others).toEqual([]);
			expect(names(bob)).toEqual([["alice", "Alice"]]);

			// A session that arrives later receives the current states.
			const c = device("alice");
			const late = joinPresence(
				await loadPulse(Note, first.id, c.options),
				Viewer,
			);
			await eventually(() =>
				expect(names(late)).toEqual([
					["alice", "Alice"],
					["bob", "I am Alice"],
				]),
			);

			// Leaving a document, without closing the socket, is announced.
			destroyPulse(note);
			await eventually(() => expect(alice.others).toEqual([]));

			// So is losing access to it.
			const again = await loadPulse(Note, first.id, {
				...b.options,
				scope: createPulseScope(),
			});
			joinPresence(again, Viewer).set({ name: "Bob" });
			await eventually(() => expect(names(alice)).toEqual([["bob", "Bob"]]));
			await admin().revoke({ subject: "bob", prefix: first.id });
			await eventually(() => expect(alice.others).toEqual([]));

			expect(old.order.filter((kind) => kind === "frame")).toHaveLength(
				old.frames.length,
			);
		});

		test("every socket starts with a welcome naming its server", async () => {
			const root = unique("welcome");
			await admin().grant({ subject: "alice", prefix: root, role: "owner" });
			const first = await raw(root, "alice");
			await eventually(() => expect(first.welcomes).toHaveLength(1));
			const { server } = first.welcomes[0]!;
			expect(typeof server["backend"]).toBe("string");
			expect(typeof server["id"]).toBe("string");
			expect(server["id"]).not.toBe("");
			first.socket.send(
				encodeMessage({ kind: 1, docId: root, requestId: 1, vv: [] }),
			);
			await eventually(() => expect(first.frames).toHaveLength(1));
			expect(first.order).toEqual(["welcome", "role", "frame"]);
			// The same root is served by the same Durable Object or machine.
			const second = await raw(root, "alice");
			await eventually(() => expect(second.welcomes).toHaveLength(1));
			expect(second.welcomes[0]!.server).toEqual(server);

			const d = device("alice");
			const connections: CloudConnection[] = [];
			d.connector.onConnection((connection) => connections.push(connection));
			await loadPulse(Workspace, root, d.options).catch(() => {});
			expect(connections).toHaveLength(1);
			await eventually(() =>
				expect(connections[0]!.server).toEqual(server as never),
			);
		});

		test("answers a socket ping with a pong, without touching subscriptions", async () => {
			const root = unique("ping");
			await admin().grant({ subject: "alice", prefix: root, role: "owner" });
			const probe = await raw(root, "alice");
			const texts: string[] = [];
			probe.socket.addEventListener("message", (event) => {
				if (event.data === CLOUD_PONG) texts.push(event.data);
			});
			for (let i = 0; i < 3; i++) probe.socket.send(CLOUD_PING);
			await eventually(() =>
				expect(texts).toEqual([CLOUD_PONG, CLOUD_PONG, CLOUD_PONG]),
			);
			probe.socket.send(
				encodeMessage({ kind: 1, docId: root, requestId: 1, vv: [] }),
			);
			await eventually(() => expect(probe.frames).toHaveLength(1));
			expect(probe.frames[0]).toMatchObject({ kind: 2, found: false });
		});

		test("refuses frames outside the root, uploads before connect and garbage", async () => {
			const root = unique("violations");
			await admin().grant({ subject: "alice", prefix: root, role: "owner" });
			const probe = await raw(root, "alice");
			probe.socket.send(
				encodeMessage({
					kind: 1,
					docId: "elsewhere/doc",
					requestId: 7,
					vv: [],
				}),
			);
			const local = createPulse(
				Note,
				{ id: `${root}/local`, title: "Local", body: "" },
				{ scope: createPulseScope() },
			);
			const [upload] = exportPulseUpdates(local, [], { kind: 3, requestId: 8 });
			probe.socket.send(upload as Uint8Array<ArrayBuffer>);
			await eventually(() => expect(probe.frames).toHaveLength(2));
			expect(probe.frames).toMatchObject([
				{ kind: 6, requestId: 7, code: "FORBIDDEN" },
				{ kind: 6, requestId: 8, code: "INVALID_MESSAGE" },
			]);
			probe.socket.send("not json");
			expect((await probe.closed).code).toBe(1008);
		});

		test("keeps one socket per root and connector, with envelope 1 on request", async () => {
			const { root, first } = await seed("sockets");
			const second = unique("second");
			await admin().grant({ subject: "alice", prefix: second, role: "owner" });
			const d = device("alice", { envelope: 1 });
			await loadPulse(Workspace, root, d.options);
			const other = createPulse(
				Workspace,
				{ id: second, name: "Second root", notes: [] },
				d.options,
			);
			await connectPulse(other).synced;
			expect(
				d.connector.connections
					.map((socket) => [socket.root, socket.envelope])
					.sort(),
			).toEqual(
				[
					[root, 1 as const],
					[second, 1 as const],
				].sort(),
			);
			// A second scope loading the same document gets its own socket.
			await loadPulse(Note, first.id, {
				...d.options,
				scope: createPulseScope(),
			});
			expect(
				d.connector.connections.filter(
					(connection) => connection.root === root,
				),
			).toHaveLength(2);
		});
	});
}
