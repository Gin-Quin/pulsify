import * as core from "pulsify-core";
import { Inspector, parseDocument, type Stored, type Change } from "./engine";
import { samples, makeSample } from "./sample";

// User definitions execute only in this worker. They share Studio's one copy
// of the runtime so schema symbols, codecs and migrations are identical.
let definitions: core.AnyPulseDefinition[] = [];
const stores = new Map<string, Map<string, Stored>>();
let sample: Map<string, Stored> | undefined;
let current: Inspector | undefined;
let preview: ReturnType<Inspector["prepare"]> | undefined;
let stored: Stored | undefined;
const moduleURL = (text: string) =>
	URL.createObjectURL(new Blob([text], { type: "text/javascript" }));
async function importDefinitions(source: string) {
	const exports = Object.keys(core).filter(
		(name) => /^[a-zA-Z_$][\w$]*$/.test(name) && name !== "default",
	);
	Object.assign(globalThis, { studioCore: core });
	const runtime = moduleURL(
		"export const {" + exports.join(",") + "}=globalThis.studioCore;",
	);
	const url = moduleURL(
		source.replace(
			/\bfrom\s*["']pulsify-core["']/g,
			() => "from " + JSON.stringify(runtime),
		),
	);
	try {
		const module = await import(/* @vite-ignore */ url);
		const definitions = Object.values(module).filter(
			(value: any): value is core.AnyPulseDefinition =>
				typeof value?.kind === "string" &&
				Array.isArray(value.migrationChain?.schemaIds),
		);
		if (!definitions.length)
			throw Error(
				"No exported Pulsify definitions found. Export the definitions returned by materialize().",
			);
		return definitions.sort(
			(a, b) => b.migrations.length - a.migrations.length,
		);
	} finally {
		URL.revokeObjectURL(runtime);
		URL.revokeObjectURL(url);
	}
}

type Request =
	| { op: "import"; source: string }
	| { op: "sample"; environment: string }
	| { op: "reset" }
	| { op: "open"; id: string; data?: ArrayBuffer }
	| { op: "history"; id: string; path: string[]; offset: number }
	| { op: "prepare"; id: string; change?: Change }
	| { op: "commitSample"; id: string };
async function run(input: Request) {
	if (input.op === "import") {
		definitions = await importDefinitions(input.source);
		return definitions.map((d) => d.kind);
	}
	if (input.op === "sample") {
		sample =
			stores.get(input.environment) ??
			makeSample(input.environment === "staging");
		stores.set(input.environment, sample);
		return [...sample.keys()];
	}
	if (input.op === "reset") {
		current?.close();
		current = stored = preview = undefined;
		return;
	}
	if (input.op === "open") {
		current?.close();
		preview = undefined;
		stored = input.data
			? parseDocument(input.id, input.data)
			: sample!.get(input.id)!;
		current = new Inspector(stored, input.data ? definitions : samples);
		return current.view;
	}
	if (!current || !stored || input.id !== stored.id)
		throw Error("Reopen the document to continue.");
	if (input.op === "history") return current.history(input.path, input.offset);
	if (input.op === "prepare") {
		preview = current.prepare(input.change);
		return preview;
	}
	if (!preview || !sample || stored !== sample.get(input.id))
		throw Error("Preview expired.");
	const update = core.decodeMessage(preview.frame);
	if (update.kind !== 4) throw Error("Invalid update.");
	sample.set(input.id, {
		id: input.id,
		rows: stored.rows.concat(update.rows),
		vv: preview.vv,
	});
	preview = undefined;
	return;
}
self.onmessage = async ({
	data,
}: {
	data: { key: number; input: Request };
}) => {
	try {
		self.postMessage({ key: data.key, result: await run(data.input) });
	} catch (error) {
		self.postMessage({
			key: data.key,
			error: (error as Error).message || String(error),
		});
	}
};
export type { Request };
