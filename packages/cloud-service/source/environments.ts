import { CloudError, type CloudEnvironment } from "pulsify-cloud";
import {
	authenticateCloudRequest,
	jsonResponse,
	preflightResponse,
	readJson,
	type CloudSecrets,
} from "pulsify-cloud-server";
import { call, type DurableStub } from "./durable.js";

type Environment = Omit<CloudEnvironment, "url">;

/** Only the project's original API key manages environments. */
export async function manageEnvironments(
	request: Request,
	stub: DurableStub,
	base: string,
	rotate: boolean,
): Promise<Response> {
	if (request.method === "OPTIONS") return preflightResponse();
	const config = await call<CloudSecrets | null>(stub, "config");
	if (!config) throw new CloudError("NOT_FOUND", "Unknown project");
	const caller = await authenticateCloudRequest(request, config);
	if (!caller) throw new CloudError("UNAUTHORIZED", "Missing credentials");
	if (caller.kind !== "admin")
		throw new CloudError("FORBIDDEN", "Use the project API key");
	const withUrl = ({ id, ...rest }: Environment) => ({
		id,
		...rest,
		url: id === "production" ? base : `${base}/env/${id}`,
	});
	if (!rotate && request.method === "GET") {
		const environments = await call<Environment[]>(stub, "environments");
		return jsonResponse({ environments: environments.map(withUrl) });
	}
	if (
		rotate
			? request.method !== "POST"
			: !["POST", "PUT", "DELETE"].includes(request.method)
	)
		throw new CloudError(
			"METHOD_NOT_ALLOWED",
			rotate ? "Use POST" : "Use GET, POST, PUT or DELETE",
		);
	const id = new URL(request.url).searchParams.get("id");
	const create = !rotate && request.method === "POST";
	if (!create && (!id || !/^[\w-]{16}$/.test(id)))
		throw new CloudError(
			"BAD_REQUEST",
			"Expected a non-production environment ID",
		);
	if (request.method === "DELETE")
		return jsonResponse({
			removed: await call<boolean>(stub, "deleteEnvironment", id),
		});
	if (rotate) {
		const keys = await call<Environment | null>(stub, "rotateEnvironment", id);
		if (!keys) throw new CloudError("NOT_FOUND", "Unknown environment");
		return jsonResponse(withUrl(keys));
	}
	const body = (await readJson(request)) as {
		name?: unknown;
	} | null;
	const name = body?.name;
	if (typeof name !== "string" || !/^[a-z0-9][a-z0-9_-]{0,62}$/.test(name))
		throw new CloudError(
			"BAD_REQUEST",
			"Expected a lowercase environment name of 1 to 63 characters",
		);
	const saved = await call<Environment | null>(
		stub,
		"saveEnvironment",
		name,
		...(create ? [] : [id]),
	);
	if (!saved)
		throw new CloudError(
			"BAD_REQUEST",
			"Unavailable name or unknown environment",
		);
	return jsonResponse(withUrl(saved), create ? 201 : 200);
}
