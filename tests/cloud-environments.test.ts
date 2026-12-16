// Run only against the temporary project created by scripts/test-cloud.ts.
import { expect, test } from "bun:test";
import {
	createCloudClient,
	createCloudConnector,
	signCloudToken,
} from "pulsify-cloud";
import {
	createPulseScope,
	connectPulse,
	createPulse,
	loadPulse,
} from "pulsify-core";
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
	expect(await development.deleteDocument(id)).toBe(1);
	expect(await development.listDocuments(root)).toEqual({ documents: [] });
	expect(await read(url, process.env["PULSIFY_TOKEN_SECRET"]!)).toBe(
		"Published",
	);
	expect(await production.deleteEnvironment(dev.id)).toBe(true);
	expect(await production.listDocuments(root)).toEqual({ documents: [id] });
}, 15000);
