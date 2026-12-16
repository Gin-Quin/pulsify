import { assertRoot, assertDocumentOf, CloudError } from "pulsify-cloud";
import { callerToHeaders, jsonResponse } from "pulsify-cloud-server";
import { ROOT_HEADERS } from "pulsify-cloud-server/cloudflare";
import { call, type DurableStub } from "./durable.js";
import { PROJECT_HEADER, STUDIO_ACTION } from "./Root.js";
import type { ServiceEnv } from "./worker.js";

export function studioOrigin(env: ServiceEnv) {
	return env.API_URL.startsWith("http://")
		? "http://localhost:5174"
		: "https://studio.pulsify.cloud";
}

/** Only reachable under /account, after verifying the dashboard session.
 * The Studio origin never receives either of the project's credentials. */
export async function studio(
	request: Request,
	env: ServiceEnv,
	project: string,
	stub: DurableStub,
	action: string,
): Promise<Response> {
	const url = new URL(request.url);
	const params = url.searchParams;
	const environments = await call<{ id: string; name: string }[]>(
		stub,
		"environments",
	);
	if (action === "studio" && request.method === "GET")
		return jsonResponse({ project, environments });
	if (params.get("project") !== project)
		throw new CloudError("FORBIDDEN", "Project changed. Reload Studio.");
	const environment = params.get("environment");
	if (!environment || !environments.some((e) => e.id === environment))
		throw new CloudError("NOT_FOUND", "Unknown environment");
	const id = environment === "production" ? "" : environment;
	const prefix = id ? project + "/" + id : project;
	if (action === "studio/roots" && request.method === "GET") {
		const after = params.get("after");
		if (after !== null) assertRoot(after);
		const roots = await call<string[]>(stub, "listRoots", after ?? "", 101, id);
		return jsonResponse({
			roots: roots.slice(0, 100),
			next: roots.length > 100 ? roots[99] : undefined,
		});
	}
	const root = params.get("root");
	assertRoot(root);
	const documents = action === "studio/documents" && request.method === "GET";
	if (!documents && action !== "studio/document")
		throw new CloudError("NOT_FOUND", "Unknown Studio action");
	if (!documents) assertDocumentOf(root, params.get("docId"));
	if (
		request.method === "POST" &&
		request.headers.get("X-Pulsify-Mode") !== "write"
	)
		throw new CloudError("FORBIDDEN", "Switch to write mode first");
	const headers = {
		...callerToHeaders({ kind: "admin" }),
		[PROJECT_HEADER]: prefix,
		[ROOT_HEADERS.root]: encodeURIComponent(root),
		[ROOT_HEADERS.action]: documents ? "documents" : STUDIO_ACTION,
	};
	return env.ROOTS.get(env.ROOTS.idFromName(prefix + "/" + root)).fetch(
		new Request(url, { method: request.method, headers, body: request.body }),
	);
}
