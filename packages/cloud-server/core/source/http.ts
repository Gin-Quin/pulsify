import { assertDocumentOf, assertRoot, CloudError } from "pulsify-cloud";

/**
 * The management API uses bearer credentials, never cookies, so any origin may
 * call it: a browser still needs a valid token to do anything.
 */
export const CORS_HEADERS: Readonly<Record<string, string>> = {
	"Access-Control-Allow-Origin": "*",
	"Access-Control-Allow-Methods": "GET, PUT, POST, DELETE, OPTIONS",
	"Access-Control-Allow-Headers": "Authorization, Content-Type",
	"Access-Control-Max-Age": "86400",
};

export function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json", ...CORS_HEADERS },
	});
}

export function preflightResponse(): Response {
	return new Response(null, { status: 204, headers: CORS_HEADERS });
}

/** `{ error: { code, message } }` with the code's HTTP status. */
export function errorResponse(error: unknown): Response {
	const failure =
		error instanceof CloudError
			? error
			: new CloudError("UNAVAILABLE", "Internal error", { cause: error });
	return jsonResponse(
		{ error: { code: failure.code, message: failure.message } },
		failure.status,
	);
}

export async function readJson(request: Request): Promise<unknown> {
	const text = await request.text();
	if (text.length > 64 * 1024)
		throw new CloudError("LIMIT_EXCEEDED", "Request body is too large");
	try {
		return JSON.parse(text);
	} catch {
		throw new CloudError("BAD_REQUEST", "Expected a JSON body");
	}
}

/** Read one extra ID to tell a full last page from a page with a successor. */
export async function listPage(
	url: URL,
	read: (after: string, count: number) => Promise<string[]>,
	root?: string,
) {
	const after = url.searchParams.get("after");
	if (after !== null) {
		if (root === undefined) assertRoot(after);
		else assertDocumentOf(root, after);
	}
	const raw = url.searchParams.get("limit") ?? "100";
	if (!/^[1-9][0-9]{0,3}$/.test(raw) || Number(raw) > 1000)
		throw new CloudError("BAD_REQUEST", "Expected a limit between 1 and 1000");
	const limit = Number(raw);
	const ids = await read(after ?? "", limit + 1);
	const next = ids.length > limit ? ids[limit - 1] : undefined;
	return { ids: ids.slice(0, limit), next };
}
