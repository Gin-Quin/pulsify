import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { MAX_FRAME_BYTES } from "pulsify-core/protocol";
import { startLocalCloud } from "./index.js";
import { PROJECT } from "./project.js";

type Options = {
	host: string;
	port: number;
	project?: string | undefined;
	url?: string | undefined;
	directory?: string | undefined;
	definitions?: string | undefined;
	apiKey: string;
	readOnly: boolean;
};

const loopback = new Set(["127.0.0.1", "localhost", "[::1]"]);
const prefix = "/account/studio";
const localCloud = "http://127.0.0.1:3345";

function target(options: Options) {
	if (options.directory && options.url)
		throw Error("Choose either --dir or --url.");
	const url = new URL(options.url ?? localCloud);
	if (
		!loopback.has(url.hostname) ||
		!["http:", "https:"].includes(url.protocol) ||
		url.username ||
		url.password ||
		url.search ||
		url.hash
	)
		throw Error(
			"Use a local Pulsify Cloud URL such as http://127.0.0.1:3345/dev.",
		);
	const path = url.pathname.slice(1).replace(/\/$/, "");
	const project = options.project ?? (path || "dev");
	if ((path && !PROJECT.test(path)) || !PROJECT.test(project))
		throw Error(
			"Expected a local project name of 1 to 64 lowercase letters, digits or hyphens.",
		);
	return { origin: url.origin, project };
}

async function bundle(path: string) {
	const build = await Bun.build({
		entrypoints: [resolve(path)],
		target: "browser",
		format: "esm",
		external: ["pulsify-core"],
		throw: false,
	});
	if (!build.success || build.outputs.length !== 1)
		throw Error(
			"Could not bundle definitions from " +
				path +
				". " +
				build.logs.join("\n"),
		);
	return build.outputs[0]!.text();
}

function assets() {
	const packaged = join(import.meta.dir, "../studio");
	const dir = existsSync(join(packaged, "index.html"))
		? packaged
		: join(import.meta.dir, "../../../studio/dist");
	if (!existsSync(join(dir, "index.html")))
		throw Error(
			"Studio assets are missing. Run bun run build:studio in the workspace or reinstall pulsify-cloud-server.",
		);
	const files = new Map([["/favicon.svg", Bun.file(join(dir, "favicon.svg"))]]);
	for (const asset of readdirSync(join(dir, "assets")))
		files.set("/assets/" + asset, Bun.file(join(dir, "assets", asset)));
	return { files, html: Bun.file(join(dir, "index.html")).text() };
}

function standalone(directory: string) {
	// An independent, temporary listener. Only this process knows the keys.
	const apiKey = crypto.randomUUID();
	const server = startLocalCloud({
		directory,
		port: 0,
		secrets: { apiKey, tokenSecret: crypto.randomUUID() },
	});
	return { origin: server.url, apiKey, stop: server.stop };
}

async function connect(options: Options) {
	const { origin, project } = target(options);
	let backend = options.directory
		? standalone(options.directory)
		: { origin, apiKey: options.apiKey, stop() {} };
	function request(name: string, path: string, update?: ArrayBuffer) {
		return fetch(backend.origin + "/" + name + "/v1/" + path, {
			method: update ? "POST" : "GET",
			redirect: "error",
			headers: {
				Authorization: "Bearer " + backend.apiKey,
				...(update
					? {
							"X-Pulsify-Mode": "write",
							"Content-Type": "application/octet-stream",
						}
					: {}),
			},
			...(update ? { body: update } : {}),
			signal: AbortSignal.timeout(30000),
		});
	}
	try {
		const response = await request(project, "studio").catch(
			(error: unknown) => {
				if (
					options.url ||
					options.directory ||
					(error as { code?: string }).code !== "ECONNREFUSED"
				)
					throw Error(
						"Cannot reach " +
							backend.origin +
							". Check --url or start pulsify dev.",
					);
				backend = standalone(".pulsify");
				return request(project, "studio");
			},
		);
		if (response.status === 401 || response.status === 403)
			throw Error("Local Cloud refused Studio. Check PULSIFY_API_KEY.");
		if (!response.ok)
			throw Error(
				"Studio is unavailable on " +
					backend.origin +
					". Restart pulsify dev with the same version of pulsify-cloud-server.",
			);
		const { projects } = (await response.json()) as { projects: string[] };
		if (
			!Array.isArray(projects) ||
			!projects.includes(project) ||
			!projects.every((name) => typeof name === "string" && PROJECT.test(name))
		)
			throw Error("Invalid local Cloud project list.");
		return {
			request,
			project,
			projects,
			stop: backend.stop,
			source:
				backend.origin === origin
					? origin
					: resolve(options.directory ?? ".pulsify"),
		};
	} catch (error) {
		backend.stop();
		throw error;
	}
}

const error = (message: string, status: number) =>
	Response.json(
		{ error: message },
		{ status, headers: { "Cache-Control": "no-store" } },
	);
const pagePolicy =
	"default-src 'self'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
const workerPolicy =
	"default-src 'none'; connect-src 'none'; script-src 'self' blob: 'unsafe-eval'";

/** Studio assets and a same-origin adapter. The browser never gets the API key. */
export async function startStudio(options: Options) {
	const host = options.host === "::1" ? "[::1]" : options.host;
	if (!loopback.has(host))
		throw Error("Studio must listen on 127.0.0.1, localhost or ::1.");
	const { files, html } = assets();
	const index = (await html).replace("<html ", "<html data-pulsify-local ");
	const definitions = options.definitions
		? await bundle(options.definitions)
		: undefined;
	const cloud = await connect(options);
	try {
		const server = Bun.serve({
			hostname: host === "[::1]" ? "::1" : host,
			port: options.port,
			maxRequestBodySize: MAX_FRAME_BYTES,
			async fetch(request, server) {
				const url = new URL(request.url);
				const authority = host + ":" + server.port;
				if (request.headers.get("host") !== authority)
					return error("Unknown host", 403);
				const page = url.pathname === "/" || url.pathname === "/index.html";
				const file = files.get(url.pathname);
				if ((page || file) && request.method === "GET")
					return new Response(page ? index : file, {
						headers: {
							...(page ? { "Content-Type": "text/html; charset=utf-8" } : {}),
							"Cache-Control": "no-store",
							"Content-Security-Policy": page ? pagePolicy : workerPolicy,
							"X-Content-Type-Options": "nosniff",
							"Referrer-Policy": "no-referrer",
						},
					});
				if (!url.pathname.startsWith(prefix)) return error("Not found", 404);
				const origin = request.headers.get("Origin");
				if (
					request.headers.get("X-Pulsify-Studio") !== "local" ||
					(origin && origin !== "http://" + authority)
				)
					return error("Open Studio on its local URL.", 403);
				const action = url.pathname.slice(prefix.length);
				const write = request.method === "POST";
				if (request.method !== "GET" && !(write && action === "/document"))
					return error("Method not allowed", 405);
				if (
					write &&
					(options.readOnly ||
						request.headers.get("X-Pulsify-Mode") !== "write")
				)
					return error("Studio is read only.", 403);
				const headers = { "Cache-Control": "no-store" };
				if (!action)
					return Response.json(
						{
							project: "local",
							environments: cloud.projects.map((id) => ({ id, name: id })),
							defaultEnvironment: cloud.project,
							readOnly: options.readOnly,
							definitions: definitions !== undefined,
						},
						{ headers },
					);
				if (action === "/definitions" && definitions !== undefined)
					return Response.json({ source: definitions }, { headers });
				if (!["/roots", "/documents", "/document"].includes(action))
					return error("Not found", 404);
				const params = url.searchParams;
				const environment = params.get("environment");
				if (
					params.get("project") !== "local" ||
					!environment ||
					!cloud.projects.includes(environment)
				)
					return error("Unknown local project", 404);
				const path = action === "/roots" ? "roots" : "studio" + action;
				// Forward only the parameters of the document API.
				const search = new URLSearchParams();
				for (const key of ["after", "root", "docId"])
					if (params.has(key)) search.set(key, params.get(key)!);
				try {
					const result = await cloud.request(
						environment,
						path + "?" + search,
						write ? await request.arrayBuffer() : undefined,
					);
					return new Response(result.body, {
						status: result.status,
						headers: {
							...headers,
							"Content-Type":
								result.headers.get("Content-Type") ??
								"application/octet-stream",
							"X-Content-Type-Options": "nosniff",
						},
					});
				} catch {
					return error("Could not reach the local Pulsify Cloud server.", 502);
				}
			},
		});
		return {
			url: "http://" + host + ":" + server.port,
			project: cloud.project,
			source: cloud.source,
			stop() {
				server.stop(true);
				cloud.stop();
			},
		};
	} catch (error) {
		cloud.stop();
		throw error;
	}
}
