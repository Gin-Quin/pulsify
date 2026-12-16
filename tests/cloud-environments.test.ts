// Run only against the temporary project created by scripts/test-cloud.ts.
import { expect, test } from "bun:test";
import {
	createCloudClient,
	createCloudConnector,
	signCloudToken,
} from "pulsify-cloud";
import {
	createPulseScope,
	definePulse,
	object,
	richText,
	connectPulse,
	createPulse,
	loadPulse,
} from "pulsify-core";
import { Inspector, parseDocument } from "../packages/studio/src/engine.js";
import { Note } from "../packages/cloud-server/core/tests/conformance.js";

test("the same document ID has independent content and lifecycle in production and dev", async () => {
	const url = process.env["PULSIFY_CLOUD_URL"]!;
	const production = createCloudClient({
		url,
		credential: process.env["PULSIFY_API_KEY"]!,
	});
	const dev = await production.createEnvironment("dev");
	const development = createCloudClient({ url, credential: dev.apiKey });
	const root = "shared-" + crypto.randomUUID();
	const id = root + "/notes";
	const device = (url: string, secret: string) => {
		const connector = createCloudConnector({
			url,
			token: () => signCloudToken({ subject: "alice" }, secret),
			lingerMs: 0,
		});
		return {
			connector,
			options: {
				connectors: [connector],
				scope: createPulseScope(),
				timeoutMs: 5000,
			},
		};
	};
	for (const [client, endpoint, secret, title] of [
		[production, url, process.env["PULSIFY_TOKEN_SECRET"]!, "Published"],
		[development, dev.url, dev.tokenSecret, "Draft"],
	] as const) {
		await client.grant({ subject: "alice", prefix: root, role: "owner" });
		const writer = device(endpoint, secret);
		try {
			const note = createPulse(Note, { id, title, body: "" }, writer.options);
			await connectPulse(note).synced;
		} finally {
			writer.connector.close();
		}
		expect(await client.listDocuments(root)).toEqual({ documents: [id] });
	}
	expect(await development.listRoots()).toEqual({ roots: [root] });
	const read = async (endpoint: string, secret: string) => {
		const reader = device(endpoint, secret);
		try {
			return (await loadPulse(Note, id, reader.options)).title;
		} finally {
			reader.connector.close();
		}
	};
	expect(await read(dev.url, dev.tokenSecret)).toBe("Draft");
	// The Studio origin uses the owner's existing dashboard session, even
	// when the data plane for this environment uses a different key.
	const origin = "http://localhost:5174";
	const headers = {
		Origin: origin,
		Cookie: process.env["PULSIFY_TEST_SESSION"]!,
	};
	const api = new URL("/account/studio", url);
	const session = await fetch(api, { headers });
	expect(session.headers.get("Access-Control-Allow-Origin")).toBe(origin);
	expect(session.headers.get("Cache-Control")).toBe("no-store");
	const project = new URL(url).pathname.slice(1);
	expect(await session.json()).toEqual({
		project,
		environments: [
			{ id: "production", name: "production" },
			{ id: dev.id, name: "dev" },
		],
	});
	expect((await fetch(api, { headers: { Origin: origin } })).status).toBe(401);
	expect(
		(await fetch(api, { headers: { ...headers, Origin: "https://site.test" } }))
			.status,
	).toBe(403);
	const params = new URLSearchParams({
		project,
		environment: dev.id,
		root,
		docId: id,
	});
	const get = (path: string, scope = params) =>
		fetch(api + "/" + path + "?" + scope, { headers });
	expect(await (await get("roots")).json()).toEqual({ roots: [root] });
	expect(await (await get("documents")).json()).toEqual({ documents: [id] });
	const other = new URLSearchParams(params);
	other.set("project", "other");
	expect((await get("document", other)).status).toBe(403);
	const preflight = await fetch(api + "/document?" + params, {
		method: "OPTIONS",
		headers: { Origin: origin },
	});
	expect(preflight.status).toBe(204);
	expect(preflight.headers.get("Access-Control-Allow-Headers")).toContain(
		"X-Pulsify-Mode",
	);
	const response = await get("document");
	expect(response.status).toBe(200);
	const inspector = new Inspector(
		parseDocument(id, await response.arrayBuffer()),
		[Note],
	);
	expect(inspector.view.data).toMatchObject({ title: "Draft" });
	const { frame } = inspector.prepare({ path: ["title"], value: "Revised" });
	inspector.close();
	const send = (mode: string, body = frame) =>
		fetch(api + "/document?" + params, {
			method: "POST",
			headers: { ...headers, "X-Pulsify-Mode": mode },
			body,
		});
	expect((await send("read")).status).toBe(403);
	const watch = device(dev.url, dev.tokenSecret);
	try {
		const note = await loadPulse(Note, id, watch.options);
		expect(note.title).toBe("Draft");
		expect(await (await send("write")).json()).toEqual({ saved: true });
		expect((await send("write")).status).toBe(409);
		for (let i = 0; i < 100 && note.title !== "Revised"; i++)
			await Bun.sleep(10);
		expect(note.title).toBe("Revised");
	} finally {
		watch.connector.close();
	}
	expect(await read(dev.url, dev.tokenSecret)).toBe("Revised");
	// Replay a second actor's edit, then run a migration on the stored data.
	const Latest = definePulse(
		"CloudNote",
		object({ title: "string", body: richText() }),
	)
		.migrateTo(
			object({ title: "string", body: richText(), archived: "boolean" }),
			() => ({ archived: false }),
		)
		.materialize();
	const reopen = async () =>
		new Inspector(
			parseDocument(id, await (await get("document")).arrayBuffer()),
			[Latest],
		);
	const before = await reopen();
	expect(before.view.version).toBe(1);
	expect(before.view.data).toMatchObject({ title: "Revised" });
	const migration = before.prepare();
	before.close();
	expect(await (await send("write", migration.frame)).json()).toEqual({
		saved: true,
	});
	const after = await reopen();
	expect(after.view.version).toBe(2);
	expect(after.view.data).toMatchObject({ title: "Revised", archived: false });
	after.close();
	expect(await development.deleteDocument(id)).toBe(1);
	expect(await development.listDocuments(root)).toEqual({ documents: [] });
	expect(await read(url, process.env["PULSIFY_TOKEN_SECRET"]!)).toBe(
		"Published",
	);
	expect(await production.deleteEnvironment(dev.id)).toBe(true);
	expect((await get("document")).status).toBe(404);
	expect(await production.listDocuments(root)).toEqual({ documents: [id] });
}, 15000);
