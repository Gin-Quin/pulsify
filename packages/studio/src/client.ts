import type { Request } from "./worker";
export const dashboard = import.meta.env.DEV
	? "http://localhost:" +
		(import.meta.env.VITE_DASHBOARD_PORT ?? "3000") +
		"/dashboard"
	: "https://pulsify.cloud/dashboard";
export const local =
	document.documentElement.hasAttribute("data-pulsify-local");
const api = local
	? location.origin
	: import.meta.env.DEV
		? "http://localhost:8787"
		: "https://api.pulsify.cloud";
export type Environment = { id: string; name: string };
export type Session = {
	project: string;
	environments: Environment[];
	defaultEnvironment?: string;
	readOnly?: boolean;
	definitions?: boolean;
};
export type Pending = { frame: Uint8Array<ArrayBuffer>; data: unknown };
export class SignedOut extends Error {}
export async function cloud<T>(
	path: string,
	params: Record<string, string> = {},
	frame?: Uint8Array<ArrayBuffer>,
): Promise<T> {
	const url = new URL(api + "/account/studio" + path);
	url.search = new URLSearchParams(params).toString();
	const response = await fetch(url, {
		credentials: local ? "omit" : "include",
		cache: "no-store",
		headers: {
			...(local ? { "X-Pulsify-Studio": "local" } : {}),
			...(frame
				? {
						"Content-Type": "application/octet-stream",
						"X-Pulsify-Mode": "write",
					}
				: {}),
		},
		...(frame ? { method: "POST", body: frame } : {}),
	});
	if (!local && response.status === 401)
		throw new SignedOut("Sign in to Pulsify Cloud to continue.");
	await failure(response);
	return path === "/document" && !frame
		? ((await response.arrayBuffer()) as T)
		: response.json();
}

async function failure(response: Response) {
	if (response.ok) return;
	const { error } = await response.json().catch(() => ({}));
	throw new Error(
		typeof error === "string"
			? error
			: (error?.message ?? "Pulsify Cloud could not complete this request."),
	);
}
/** The dashboard's sign-in: `login` emails a code, `code` sets the session cookie. */
export async function account(
	action: "login" | "code",
	body: Record<string, string>,
) {
	await failure(
		await fetch(api + "/account/" + action, {
			method: "POST",
			credentials: "include",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		}),
	);
}

let worker: Worker | undefined;
let key = 0;
const pending = new Map<
	number,
	{ resolve: (value: any) => void; reject: (error: Error) => void }
>();
export function dispose() {
	worker?.terminate();
	worker = undefined;
	for (const p of pending.values()) p.reject(Error("Inspector closed."));
	pending.clear();
}
export function inspect<T>(input: Request): Promise<T> {
	if (!worker) {
		worker = new Worker(new URL("./worker.ts", import.meta.url), {
			type: "module",
		});
		worker.onmessage = ({ data }) => {
			const listener = pending.get(data.key);
			pending.delete(data.key);
			if (data.error) listener?.reject(Error(data.error));
			else listener?.resolve(data.result);
		};
		worker.onerror = () => dispose();
	}
	const id = ++key;
	return new Promise((resolve, reject) => {
		pending.set(id, { resolve, reject });
		worker!.postMessage(
			{ key: id, input },
			input.op === "open" && input.data ? [input.data] : [],
		);
	});
}

export function asJSON(value: unknown, pretty = false) {
	return (
		JSON.stringify(
			value,
			(_, v) =>
				v instanceof Map
					? Object.fromEntries(v)
					: v instanceof Uint8Array
						? Array.from(v)
						: typeof v === "bigint"
							? String(v)
							: v,
			pretty ? 2 : undefined,
		) ?? "undefined"
	);
}
export const message = (e: unknown) =>
	e instanceof Error ? e.message : String(e);
