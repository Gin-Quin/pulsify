import { createDecoder, readVarUint, readVarString } from "@gin-quin/codec";
import {
	getPulseMeta,
	createPulseScope,
	destroyPulse,
	snapshotPulse,
	getPulseHistory,
	decodeMessage,
	encodeMessage,
	definePulse,
	type PulseLayout,
	type AnyPulseDefinition,
	type PulseVersionVector,
	type Pulse,
} from "pulsify-core";
import type { PulsePatchRow } from "pulsify-core/protocol";
import { createRuntime } from "../../pulse/source/pulses/PulseRuntime";
import { defaultPulseOptions } from "../../pulse/source/pulses/PulseOptions";
import { rowToPatch } from "../../pulse/source/connection/PulsePatch";
import { isGapRow } from "../../pulse/source/protocol/PatchLog";
import {
	compileMigrationChain,
	migrationVersion,
} from "../../pulse/source/migration/MigrationChain";

export type Stored = {
	id: string;
	vv: PulseVersionVector;
	rows: PulsePatchRow[];
};
export type Field = {
	path: string[];
	type: string;
	tracked: boolean;
	locked: boolean;
	editable: boolean;
	value: unknown;
	children?: Field[];
	/** A sub() field: its value is the ID of a child document of kind `type`. */
	ref?: true;
	/** Rich text with its formatting, read from the pulse. */
	delta?: { insert: string; attributes?: Record<string, unknown> }[];
};
export type LayoutInfo = {
	type: string;
	path: string;
	tracked: boolean;
	locked: boolean;
	timed: boolean;
};
export type Inspection = {
	id: string;
	version: number;
	latest: number;
	fingerprint: string;
	kind?: string;
	rows: number;
	actors: number;
	size: number;
	fields?: Field[];
	data?: unknown;
	schemas?: { id: string; fields: LayoutInfo[] }[];
	whole?: boolean;
	issue?: string;
};
export type Change = { path: string[]; value: unknown };
export type Revision = {
	actor: number;
	clock: number;
	time?: number;
	migration?: true;
	value?: unknown;
};
const managed = new Set(["id", "kind", "version", "generation"]);
const primitives = ["number", "boolean", "string"];

export function parseDocument(id: string, buffer: ArrayBuffer): Stored {
	const view = new DataView(buffer);
	let vv: PulseVersionVector = [];
	const rows: PulsePatchRow[] = [];
	let complete = false;
	for (let pos = 0; pos < buffer.byteLength;) {
		const length = view.getUint32(pos);
		pos += 4;
		const msg = decodeMessage(new Uint8Array(buffer, pos, length));
		pos += length;
		if (msg.kind === 6) throw Error(msg.message);
		if (msg.kind !== 2 || msg.docId !== id || complete)
			throw Error("Invalid Studio response");
		complete = msg.complete;
		vv = msg.vv;
		for (const row of msg.rows) rows.push(row);
	}
	if (!complete || !rows.length) throw Error("Incomplete document");
	return { id, vv, rows };
}
function typeOf(layout?: PulseLayout, value?: unknown): string {
	if (layout?.sub) return layout.sub.kind;
	if (layout?.counter) return "counter";
	if (layout?.plainText) return "plainText";
	if (layout?.richText) return "richText";
	if (layout?.tree) return "tree";
	return (
		layout?.kind ??
		(Array.isArray(value) ? "array" : value === null ? "null" : typeof value)
	);
}
function schemaFields(
	layout: PulseLayout,
	path = "",
	seen = new Set<PulseLayout>(),
): LayoutInfo[] {
	const result: LayoutInfo[] = [];
	if (path)
		result.push({
			path,
			type: typeOf(layout),
			locked: layout.constant,
			tracked: layout.versioned || layout.richText,
			timed: layout.timestamps,
		});
	if (seen.has(layout)) return result;
	const next = new Set([...seen, layout]);
	for (const field of layout.fields)
		result.push(
			...schemaFields(
				field.layout,
				path ? path + "." + field.key : field.key,
				next,
			),
		);
	if (layout.element)
		result.push(...schemaFields(layout.element, path + "[]", next));
	if (layout.value)
		result.push(...schemaFields(layout.value, path + "?", next));
	layout.elements?.forEach((item, index) =>
		result.push(...schemaFields(item, path + "[" + index + "]", next)),
	);
	layout.variants?.forEach((item, key) =>
		result.push(...schemaFields(item, path + "<" + key + ">", next)),
	);
	return result;
}
function fieldsOf(
	data: unknown,
	definition: AnyPulseDefinition,
	path: string[] = [],
	value: unknown = data,
	locked = false,
): Field[] {
	if (!value || typeof value !== "object" || value instanceof Uint8Array)
		return [];
	const entries =
		value instanceof Map
			? Array.from(value, ([k, v]) => [String(k), v] as const)
			: Object.entries(value);
	return entries
		.filter(([k]) => path.length || !managed.has(k))
		.map(([k, v]) => {
			const keys = [...path, k];
			const layout = definition.compiledSchema?.layoutAt(keys, data);
			const fixed =
				locked ||
				!!layout?.constant ||
				!!layout?.sub ||
				(!!layout?.richText && !layout.plainText) ||
				value instanceof Map;
			const field: Field = {
				path: keys,
				value: v,
				type: typeOf(layout, v),
				tracked: !!(layout?.versioned || layout?.richText),
				locked: fixed,
				editable: !!layout && !fixed && primitives.includes(typeof v),
			};
			if (layout?.sub) field.ref = true;
			if (v && typeof v === "object" && !(v instanceof Uint8Array))
				field.children = fieldsOf(
					data,
					definition,
					keys,
					v,
					fixed || layout?.frozen || layout?.tree,
				);
			return field;
		});
}

/** Snapshots hold rich text as a string: read its formatting from the pulse. */
function addDeltas(fields: Field[], pulse: unknown) {
	for (const field of fields) {
		if (field.children) addDeltas(field.children, pulse);
		if (field.type !== "richText") continue;
		let node: any = pulse;
		for (const key of field.path)
			node =
				node instanceof Map
					? [...node].find(([k]) => String(k) === key)?.[1]
					: node?.[key];
		if (typeof node?.toDelta === "function") field.delta = node.toDelta();
	}
}
/** Read the highest stored schema identity before choosing a definition. Never run
 * a newer migration just to display an old document. */
function metadata(stored: Stored): Inspection {
	let fingerprint = "",
		version = 1,
		size = 0;
	for (const row of stored.rows) {
		size += row.operations.byteLength;
		if (isGapRow(row)) continue;
		const decoder = createDecoder(row.operations);
		readVarUint(decoder);
		readVarUint(decoder);
		const schema = readVarString(decoder);
		const n = migrationVersion(schema) ?? 1;
		if (n >= version) {
			version = n;
			fingerprint = schema;
		}
	}
	return {
		id: stored.id,
		fingerprint,
		version,
		latest: version,
		rows: stored.rows.length,
		actors: stored.vv.length,
		size,
	};
}
function atVersion(def: AnyPulseDefinition, n: number): AnyPulseDefinition {
	const schemas = def.schemas?.slice(0, n) ?? Array(n).fill(undefined);
	return {
		kind: def.kind,
		migrations: def.migrations.slice(0, n - 1),
		schemas,
		compiledSchema: schemas[n - 1],
		schema: schemas[n - 1]?.schema,
		migrationChain: compileMigrationChain(def.kind, schemas),
	};
}
function open(stored: Stored, definition: AnyPulseDefinition) {
	const pulse = createRuntime(definition, stored.id, {
		...defaultPulseOptions,
		scope: createPulseScope(),
		connectors: [],
		subPulses: false,
	});
	try {
		const meta = getPulseMeta(pulse);
		meta.applyRows(stored.rows);
		if (!meta.loaded || meta.log.pendingCount)
			throw Error("The document is incomplete.");
		return pulse;
	} catch (error) {
		destroyPulse(pulse);
		throw error;
	}
}
export class Inspector {
	private pulse: Pulse<any> | undefined;
	private def?: AnyPulseDefinition;
	readonly view: Inspection;
	constructor(
		private stored: Stored,
		definitions: AnyPulseDefinition[],
	) {
		const info = (this.view = metadata(stored));
		const candidates = definitions.filter(
			(d) => d.migrationChain?.schemaIds[info.version - 1] === info.fingerprint,
		);
		if (!info.fingerprint) {
			for (const row of stored.rows) {
				if (isGapRow(row)) continue;
				try {
					const op = rowToPatch(row).ops.find((o) => o.kind === 0);
					const kind = (op?.value.value as { kind?: string })?.kind;
					if (kind) {
						candidates.push(definePulse(kind).materialize());
						break;
					}
				} catch {
					continue;
				}
			}
		}
		for (const def of candidates) {
			const current = atVersion(def, info.version);
			try {
				const pulse = open(stored, current);
				this.pulse = pulse;
				const data = snapshotPulse(pulse);
				this.def = def;
				info.kind = pulse.kind;
				info.latest = def.migrations.length + 1;
				info.data = data;
				info.fields = fieldsOf(data, current);
				addDeltas(info.fields, pulse);
				info.whole = !!current.compiledSchema?.root.versioned;
				info.schemas =
					def.migrationChain?.schemaIds.map((id, i) => ({
						id,
						fields: def.schemas?.[i] ? schemaFields(def.schemas[i]!.root) : [],
					})) ?? [];
				delete info.issue;
				return;
			} catch (e) {
				this.close();
				info.issue = (e as Error).message;
			}
		}
		info.issue ??=
			"Import the application’s definitions to decode this document.";
	}
	close() {
		if (this.pulse) destroyPulse(this.pulse);
		this.pulse = undefined;
	}
	history(path: string[], offset = 0) {
		if (!this.pulse) throw Error("A matching schema is required.");
		const p = this.pulse;
		const versions = path.length
			? getPulseHistory(p, path)
			: getPulseHistory(p);
		// Full snapshots replay retained rows. Reconstruct only a page at a time.
		const limit = Math.min(
			25,
			Math.max(1, Math.floor(4_000_000 / Math.max(this.view.size, 1))),
		);
		const end = versions.length - offset;
		const items: Revision[] = versions
			.slice(Math.max(0, end - limit), end)
			.reverse()
			.map(({ version, ...item }) => ({
				...item,
				...(!path.length && this.view.whole
					? { value: snapshotPulse(p, { at: version }) }
					: {}),
			}));
		return { items, total: versions.length };
	}
	prepare(change?: Change) {
		if (!this.def || !this.pulse) throw Error("A matching schema is required.");
		if (!change && this.view.latest <= this.view.version)
			throw Error("Already up to date.");
		const def = atVersion(
			this.def,
			change ? this.view.version : this.view.latest,
		);
		const pulse = open(this.stored, def);
		try {
			if (change) {
				let parent: any = pulse;
				let fields = this.view.fields;
				for (const [i, key] of change.path.entries()) {
					const field: Field | undefined = fields?.find(
						(f) => f.path.at(-1) === key,
					);
					if (!field) throw Error("Unknown field");
					if (i === change.path.length - 1) {
						if (!field.editable || typeof change.value !== typeof field.value)
							throw Error("Expected " + field.type);
						if (Object.is(change.value, field.value))
							throw Error("The value has not changed.");
						if (field.type === "plainText") {
							const text = parent[key];
							if (text.length) text.delete(0, text.length);
							if (change.value) text.insert(0, change.value);
						} else parent[key] = change.value;
					} else {
						parent = parent[key];
						fields = field.children;
					}
				}
			}
			const meta = getPulseMeta(pulse);
			const rows = meta.log.borrowMissing(this.stored.vv);
			if (!rows.length) throw Error("No changes to save.");
			const frame = encodeMessage({
				kind: 4,
				docId: this.stored.id,
				requestId: 1,
				vv: this.stored.vv,
				rows,
			});
			return { frame, data: snapshotPulse(pulse), vv: meta.log.vector };
		} finally {
			destroyPulse(pulse);
		}
	}
}
