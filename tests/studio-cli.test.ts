// Run after bun run build. Exercise the installed entry point and its bundled UI.
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
	createCloudClient,
	createCloudConnector,
	signCloudToken,
} from "pulsify-cloud";
import {
	createPulse,
	connectPulse,
	createPulseScope,
	definePulse,
	object,
} from "pulsify-core";
import { Inspector, parseDocument } from "../packages/studio/src/engine.js";

const cli = join(import.meta.dir, "../packages/cloud-server/dist/local/cli.js");
const apiKey = crypto.randomUUID();
const tokenSecret = crypto.randomUUID();
const headers = { "X-Pulsify-Studio": "local" };
function launch(args: string[], url?: string) {
	return Bun.spawn([process.execPath, cli, ...args], {
		env: {
			...process.env,
			PULSIFY_URL: url,
			PULSIFY_API_KEY: apiKey,
			PULSIFY_TOKEN_SECRET: tokenSecret,
		},
		stdout: "pipe",
		stderr: "pipe",
	});
}
async function address(child: ReturnType<typeof launch>) {
	const { value } = await child.stdout.getReader().read();
	const url = new TextDecoder()
		.decode(value)
		.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
	if (!url) throw Error(await new Response(child.stderr).text());
	return url;
}
async function stop(child: ReturnType<typeof launch>) {
	if (child.exitCode === null) child.kill();
	await child.exited;
}

test("studio attaches to dev, broadcasts edits, then reopens the SQLite data read only", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pulsify-cli-"));
	const cloud = launch(["dev", "--port", "0", "--dir", dir]);
	const children = [cloud];
	try {
		const server = await address(cloud);
		const endpoint = server + "/dev";
		const client = createCloudClient({ url: endpoint, credential: apiKey });
		await client.grant({ subject: "alice", prefix: "alice", role: "owner" });
		const id = "alice/notes";
		const Note = definePulse("Note", object({ title: "string" })).materialize();
		const connector = createCloudConnector({
			url: endpoint,
			token: () => signCloudToken({ subject: "alice" }, tokenSecret),
			lingerMs: 0,
		});
		const path =
			"/account/studio/document?project=local&environment=dev&root=alice&docId=" +
			id;
		const read = async (url: string) => {
			const response = await fetch(url + path, { headers });
			expect(response.status).toBe(200);
			return new Inspector(parseDocument(id, await response.arrayBuffer()), [
				Note,
			]);
		};
		const send = (url: string, body: Uint8Array<ArrayBuffer>) =>
			fetch(url + path, {
				method: "POST",
				body,
				headers: { ...headers, "X-Pulsify-Mode": "write", Origin: url },
			});
		try {
			const doc = createPulse(
				Note,
				{ id, title: "Initial" },
				{ connectors: [connector], scope: createPulseScope() },
			);
			await connectPulse(doc).synced;
			expect((await fetch(endpoint + "/v1/studio")).status).toBe(401);
			const studio = launch(["studio", "--no-open", "--port", "0"], endpoint);
			children.push(studio);
			const url = await address(studio);
			const html = await (await fetch(url)).text();
			expect(html).toContain("data-pulsify-local");
			expect(html).not.toContain(apiKey);
			const asset = html.match(/src="(\/assets\/[^"]+.js)"/)?.[1];
			expect(asset).toBeDefined();
			expect((await fetch(url + asset)).status).toBe(200);
			const api = url + "/account/studio";
			expect((await fetch(api)).status).toBe(403);
			expect(await (await fetch(api, { headers })).json()).toEqual({
				project: "local",
				environments: [{ id: "dev", name: "dev" }],
				defaultEnvironment: "dev",
				readOnly: false,
				definitions: false,
			});
			expect(
				await (
					await fetch(api + "/roots?project=local&environment=dev", { headers })
				).json(),
			).toEqual({ roots: ["alice"] });
			expect(
				await (
					await fetch(
						api + "/documents?project=local&environment=dev&root=alice",
						{ headers },
					)
				).json(),
			).toEqual({ documents: [id] });
			const first = await read(url);
			const { frame } = first.prepare({ path: ["title"], value: "Edited" });
			first.close();
			expect((await send(url, frame)).status).toBe(200);
			expect((await send(url, frame)).status).toBe(409);
			for (let i = 0; i < 100 && doc.title !== "Edited"; i++)
				await Bun.sleep(10);
			expect(doc.title).toBe("Edited");
			await stop(studio);
		} finally {
			connector.close();
		}
		await stop(cloud);
		const offline = launch([
			"studio",
			"dev",
			"--dir",
			dir,
			"--no-open",
			"--port",
			"0",
			"--read-only",
		]);
		children.push(offline);
		const url = await address(offline);
		const reopened = await read(url);
		expect(reopened.view.data).toMatchObject({ title: "Edited" });
		const { frame } = reopened.prepare({ path: ["title"], value: "Blocked" });
		reopened.close();
		expect((await send(url, frame)).status).toBe(403);
	} finally {
		for (const child of children.reverse()) await stop(child);
		rmSync(dir, { recursive: true, force: true });
	}
}, 15000);

test("studio rejects invalid flags and non-local targets", async () => {
	for (const args of [
		["--port", "65536"],
		["--host", "0.0.0.0"],
		["--url", "https://example.com/dev"],
		["dev", "staging"],
		["--dir", ".", "--url", "http://localhost:3345"],
	]) {
		const child = launch(["studio", "--no-open", ...args]);
		expect(await child.exited).toBe(1);
	}
});
