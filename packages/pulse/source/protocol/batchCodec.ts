import {
	createCodec,
	createDecoder,
	createEncoder,
	toUint8Array,
	writeUint8,
	writeUint8Array,
	writeVarString,
	writeVarUint,
	writeVarUint8Array,
	type Decoder,
	type Encoder,
} from "@gin-quin/codec";
import {
	validateMessage,
	type PulseMessage,
} from "../connection/PulseMessage.js";
import type { PulsePatchRow } from "../connection/PulsePatch.js";
import {
	validateVector,
	type PulseVersionVector,
} from "../connection/PulseVersionVector.js";
import { GAP_OPERATIONS, isGap } from "../core/operations.js";
import { integerAt, parseNodeId } from "./compactSet.js";
import { PulseError } from "./errors.js";
import {
	MAX_FRAME_BYTES,
	MAX_MESSAGE_ROWS,
	MAX_PATCH_BYTES,
	MAX_VECTOR_ENTRIES,
} from "./limits.js";
import { MAX_LOG_BYTES } from "./PatchLog.js";
import {
	requireRun,
	rowDependencies,
	rowOperations,
	runDependencies,
	text,
	uint,
	vector,
	writeVector,
} from "./scalarRuns.js";
import { validateDocId } from "./validateDocId.js";
import { OPERATIONS_VERSION } from "./versions.js";

/**
 * Envelope 6: lossless, schema-free compact batch of exact rows.
 * Four payload modes only: GAP, STRUCT_SINGLE, STRUCT_MULTI, RAW.
 */
export const BATCH_VERSION = 6;

const FLAG_CLOCK = 1,
	FLAG_SPAN = 2,
	FLAG_DEP_SHIFT = 2,
	FLAG_MODE_SHIFT = 4,
	FLAG_SCHEMA = 64,
	FLAG_LAMPORT = 128;
const DEP_SAME = 0,
	DEP_DELTA = 1,
	DEP_FULL_EXT = 2,
	DEP_IRREGULAR = 3;
const MODE_GAP = 0,
	MODE_STRUCT_SINGLE = 1,
	MODE_STRUCT_MULTI = 2,
	MODE_RAW = 3;
const VAL_CONSTANTS = 1,
	VAL_TEXTS = 2,
	VAL_INTEGER = 4,
	VAL_LAYOUT_SHIFT = 3,
	VAL_LAYOUT_ESC = 31;
const MAX_HALF_SAFE = Math.floor(Number.MAX_SAFE_INTEGER / 2);

type BatchMessage = Extract<PulseMessage, { kind: 2 | 3 | 4 }>;
type ParsedValue = {
	layout: number;
	data: Uint8Array | number;
	constants: string[][];
	texts: string[][];
};
type ParsedOp =
	| { kind: 0; value: ParsedValue }
	| { kind: 1 | 7; target: number; field: number; value: ParsedValue }
	| { kind: 2 | 8; target: number; field: number }
	| {
			kind: 3;
			target: number;
			after: number;
			deletes: number[];
			values: ParsedValue[];
	  }
	| { kind: 4; target: number; entry: number; value: ParsedValue }
	| { kind: 5; target: number; entries: number[]; attributes: Uint8Array }
	| { kind: 6; target: number; entries: number[]; after: number }
	| { kind: 9; time: number }
	| { kind: 10; version: PulseVersionVector; generation: number }
	| {
			kind: 11;
			target: number;
			first: number;
			count: number;
			attributes: Uint8Array;
	  }
	| {
			kind: 12;
			target: number;
			after: number;
			text: string;
			attributes: Uint8Array;
	  }
	| { kind: 13; target: number; first: number; count: number };
type ParsedPayload = {
	lamport: number;
	schema: number;
	ops: ParsedOp[];
};

const unknownCodec = createCodec("unknown");
const scratch = new DataView(new ArrayBuffer(8));
const scratchBytes = new Uint8Array(scratch.buffer);

const encodeZigZag = (n: number) => (n >= 0 ? n * 2 : -n * 2 - 1);
const decodeZigZag = (z: number) => (z % 2 === 0 ? z / 2 : -(z + 1) / 2);

function readStringList<T>(d: Decoder, read: (d: Decoder) => T): T[] {
	const count = uint(d);
	requireRun(count <= d.arr.length - d.pos, "Invalid string list");
	const out: T[] = new Array(count);
	for (let i = 0; i < count; i++) out[i] = read(d);
	return out;
}
const emptyString = Uint8Array.of(0);
function encodedString(d: Decoder): Uint8Array {
	const start = d.pos;
	return text(d) ? d.arr.subarray(start, d.pos) : emptyString;
}
const noPaths: string[][] = [];
function readPaths(d: Decoder): string[][] {
	const count = uint(d);
	if (!count) return noPaths;
	requireRun(count <= d.arr.length - d.pos, "Invalid path count");
	const paths: string[][] = new Array(count);
	for (let i = 0; i < count; i++) paths[i] = readStringList(d, text);
	return paths;
}
function writePaths(e: Encoder, paths: readonly (readonly string[])[]): void {
	writeVarUint(e, paths.length);
	for (const path of paths) {
		writeVarUint(e, path.length);
		for (const seg of path) writeVarString(e, seg);
	}
}
function parseValue(d: Decoder): ParsedValue {
	const layout = uint(d),
		len = uint(d);
	requireRun(len <= d.arr.length - d.pos, "Truncated value");
	const start = d.pos;
	d.pos += len;
	const integer = len === 8 ? integerAt(d.arr, start) : undefined;
	return {
		layout,
		data: integer ?? d.arr.subarray(start, d.pos),
		constants: readPaths(d),
		texts: readPaths(d),
	};
}
// Assign indexes in first-use order. A noncanonical row falls back to
// raw bytes and must leave the dictionaries exactly as it found them.
class Dictionary {
	readonly values: string[] = [];
	private readonly index = new Map<string, number>();
	private readonly recent: number[] = [];
	// A collision is a miss. Only a complete ASCII match can reuse an index.
	read(d: Decoder): number {
		const start = d.pos,
			len = uint(d),
			end = d.pos + len;
		requireRun(end <= d.arr.length, "Truncated string");
		// Node IDs tend to differ near the end. Use at most 256 slots per table.
		let hash = len;
		for (let i = Math.max(d.pos, end - 5); i < end; i++)
			hash = (hash * 31 + d.arr[i]!) & 255;
		const index = this.recent[hash];
		if (index !== undefined) {
			const previous = this.values[index];
			if (previous?.length === len) {
				let i = 0;
				while (
					i < len &&
					d.arr[d.pos + i]! < 128 &&
					d.arr[d.pos + i] === previous.charCodeAt(i)
				)
					i++;
				if (i === len) {
					d.pos = end;
					return index;
				}
			}
		}
		d.pos = start;
		const next = this.add(text(d));
		this.recent[hash] = next;
		return next;
	}
	add(value: string): number {
		const hit = this.index.get(value);
		if (hit !== undefined) return hit;
		const i = this.values.push(value) - 1;
		this.index.set(value, i);
		return i;
	}
	rollback(size: number) {
		while (this.values.length > size) this.index.delete(this.values.pop()!);
	}
}
function parseField(d: Decoder, fields: Dictionary): number {
	const tag = uint(d);
	requireRun(tag <= 1, "Invalid field tag");
	if (tag === 0) return fields.read(d) * 2 + 1;
	const slot = uint(d);
	requireRun(slot <= MAX_HALF_SAFE, "Field slot overflow");
	return slot * 2;
}
function parseRawUnknown(d: Decoder): Uint8Array {
	const start = d.pos;
	const sub = createDecoder(d.arr.subarray(start));
	unknownCodec.decode(sub);
	d.pos = start + sub.pos;
	return d.arr.subarray(start, d.pos);
}

/** Strict canonical parse of a v3 operations payload; undefined triggers MODE_RAW. */
function parsePayload(
	bytes: Uint8Array,
	ids: Dictionary,
	fields: Dictionary,
	schemas: Dictionary,
): ParsedPayload | undefined {
	try {
		const d = { arr: bytes, pos: 0 } as Decoder;
		if (uint(d) !== OPERATIONS_VERSION) return;
		const lamport = uint(d);
		if (lamport < 1) return;
		const schema = schemas.read(d),
			opCount = uint(d);
		if (opCount < 1 || opCount > d.arr.length - d.pos) return;
		const ops: ParsedOp[] = new Array(opCount);
		for (let i = 0; i < opCount; i++) {
			const kind = uint(d);
			if (kind === 0) ops[i] = { kind: 0, value: parseValue(d) };
			else if (kind === 1 || kind === 7)
				ops[i] = {
					kind,
					target: ids.read(d),
					field: parseField(d, fields),
					value: parseValue(d),
				};
			else if (kind === 2 || kind === 8)
				ops[i] = {
					kind,
					target: ids.read(d),
					field: parseField(d, fields),
				};
			else if (kind === 3) {
				const target = ids.read(d),
					after = ids.read(d),
					deletes = readStringList(d, (reader) => ids.read(reader)),
					valCount = uint(d);
				requireRun(valCount <= d.arr.length - d.pos, "Invalid values");
				const values: ParsedValue[] = new Array(valCount);
				for (let j = 0; j < valCount; j++) values[j] = parseValue(d);
				ops[i] = { kind: 3, target, after, deletes, values };
			} else if (kind === 4)
				ops[i] = {
					kind: 4,
					target: ids.read(d),
					entry: ids.read(d),
					value: parseValue(d),
				};
			else if (kind === 5)
				ops[i] = {
					kind: 5,
					target: ids.read(d),
					entries: readStringList(d, (reader) => ids.read(reader)),
					attributes: parseRawUnknown(d),
				};
			else if (kind === 6) {
				// Moves put the anchor before the entries in the ID table.
				const target = ids.read(d),
					entries = readStringList(d, text),
					after = ids.read(d);
				ops[i] = {
					kind,
					target,
					after,
					entries: entries.map((x) => ids.add(x)),
				};
			} else if (kind === 9) ops[i] = { kind: 9, time: uint(d) };
			else if (kind === 10) {
				const verCount = uint(d);
				if (verCount > MAX_VECTOR_ENTRIES) return;
				const version: PulseVersionVector = new Array(verCount);
				for (let j = 0; j < verCount; j++) {
					const sid = uint(d),
						clock = uint(d);
					if (sid < 65536 || clock < 1) return;
					version[j] = [sid, clock];
				}
				ops[i] = { kind: 10, version, generation: uint(d) };
			} else if (kind === 11)
				ops[i] = {
					kind: 11,
					target: ids.read(d),
					first: ids.read(d),
					count: uint(d),
					attributes: parseRawUnknown(d),
				};
			else if (kind === 12)
				ops[i] = {
					kind: 12,
					target: ids.read(d),
					after: ids.read(d),
					text: text(d),
					attributes: parseRawUnknown(d),
				};
			else if (kind === 13)
				ops[i] = {
					kind: 13,
					target: ids.read(d),
					first: ids.read(d),
					count: uint(d),
				};
			else return;
		}
		return d.pos === bytes.length ? { lamport, schema, ops } : undefined;
	} catch {
		return;
	}
}

function prepareBatch(rows: readonly PulsePatchRow[]) {
	const actorSet = new Set<number>(),
		schemas = new Dictionary(),
		fields = new Dictionary(),
		ids = new Dictionary();
	ids.add("");
	const parsed = new Array<ParsedPayload | undefined>(rows.length);
	let previous: PulseVersionVector = [];
	for (let i = 0; i < rows.length; i++) {
		const row = rows[i]!,
			deps = rowDependencies(row);
		actorSet.add(row.sid);
		// Successive rows mostly depend on the same actors.
		let same = deps.length === previous.length;
		for (let j = 0; same && j < deps.length; j++)
			same = deps[j]![0] === previous[j]![0];
		if (!same) for (const dep of deps) actorSet.add(dep[0]);
		previous = deps;
		const bytes = rowOperations(row);
		if (isGap(bytes)) continue;
		const schemaCount = schemas.values.length,
			idCount = ids.values.length,
			fieldCount = fields.values.length;
		const p = parsePayload(bytes, ids, fields, schemas);
		if (!p) {
			schemas.rollback(schemaCount);
			ids.rollback(idCount);
			fields.rollback(fieldCount);
			continue;
		}
		parsed[i] = p;
		for (const op of p.ops)
			if (op.kind === 10) for (const [sid] of op.version) actorSet.add(sid);
	}
	const structIds: [number, number, number][] = [],
		rawIds: string[] = [],
		idRef = [0];
	// Raw IDs follow all structured IDs, so keep their ranks negative until the split is known.
	for (let i = 1; i < ids.values.length; i++) {
		const id = ids.values[i]!,
			parts = parseNodeId(id);
		if (parts) actorSet.add(parts[0]);
		idRef.push(parts ? structIds.push(parts) : -rawIds.push(id));
	}
	for (let i = 1; i < idRef.length; i++)
		if (idRef[i]! < 0) idRef[i] = structIds.length - idRef[i]!;
	const actors = [...actorSet].sort((a, b) => a - b);
	const actorIndex = new Map(actors.map((sid, i) => [sid, i]));
	for (const parts of structIds) parts[0] = actorIndex.get(parts[0])!;
	return {
		parsed,
		actors,
		actorIndex,
		schemas: schemas.values,
		fields: fields.values,
		structIds,
		rawIds,
		idRef,
	};
}
type Tables = ReturnType<typeof prepareBatch>;
function writeBatchValue(e: Encoder, v: ParsedValue): void {
	const layoutCode = v.layout < VAL_LAYOUT_ESC ? v.layout : VAL_LAYOUT_ESC;
	writeUint8(
		e,
		(v.constants.length ? VAL_CONSTANTS : 0) |
			(v.texts.length ? VAL_TEXTS : 0) |
			(typeof v.data === "number" ? VAL_INTEGER : 0) |
			(layoutCode << VAL_LAYOUT_SHIFT),
	);
	if (layoutCode === VAL_LAYOUT_ESC) writeVarUint(e, v.layout);
	if (typeof v.data === "number") writeVarUint(e, v.data);
	else writeVarUint8Array(e, v.data);
	if (v.constants.length) writePaths(e, v.constants);
	if (v.texts.length) writePaths(e, v.texts);
}
function writeIdList(e: Encoder, list: readonly number[], t: Tables): void {
	writeVarUint(e, list.length);
	for (const id of list) writeVarUint(e, t.idRef[id]!);
}
function writeBatchOp(e: Encoder, op: ParsedOp, t: Tables): void {
	const k = op.kind;
	writeVarUint(e, k);
	if (k !== 0 && k !== 9 && k !== 10) writeVarUint(e, t.idRef[op.target]!);
	if (k === 1 || k === 2 || k === 7 || k === 8) writeVarUint(e, op.field);
	if (op.kind === 0 || op.kind === 1 || op.kind === 7)
		writeBatchValue(e, op.value);
	else if (op.kind === 3) {
		writeVarUint(e, t.idRef[op.after]!);
		writeIdList(e, op.deletes, t);
		writeVarUint(e, op.values.length);
		for (const val of op.values) writeBatchValue(e, val);
	} else if (op.kind === 4) {
		writeVarUint(e, t.idRef[op.entry]!);
		writeBatchValue(e, op.value);
	} else if (op.kind === 5) {
		writeIdList(e, op.entries, t);
		writeVarUint8Array(e, op.attributes);
	} else if (op.kind === 6) {
		writeIdList(e, op.entries, t);
		writeVarUint(e, t.idRef[op.after]!);
	} else if (op.kind === 9) writeVarUint(e, op.time);
	else if (op.kind === 10) {
		writeVarUint(e, op.version.length);
		for (const [sid, clock] of op.version) {
			writeVarUint(e, t.actorIndex.get(sid)!);
			writeVarUint(e, clock);
		}
		writeVarUint(e, op.generation);
	} else if (op.kind === 11 || op.kind === 13) {
		writeVarUint(e, t.idRef[op.first]!);
		writeVarUint(e, op.count);
		if (op.kind === 11) writeVarUint8Array(e, op.attributes);
	} else if (op.kind === 12) {
		writeVarUint(e, t.idRef[op.after]!);
		writeVarString(e, op.text);
		writeVarUint8Array(e, op.attributes);
	}
}

/** Encode a sequence of rows into `e` in envelope 6 batch-body format. */
export function writeBatchBody(
	e: Encoder,
	rows: readonly PulsePatchRow[],
): void {
	writeVarUint(e, rows.length);
	if (!rows.length) return;
	const t = prepareBatch(rows),
		parsed = t.parsed;
	writeVarUint(e, t.actors.length);
	for (let i = 0, prev = 0; i < t.actors.length; i++) {
		const sid = t.actors[i]!;
		writeVarUint(e, i === 0 ? sid : sid - prev - 1);
		prev = sid;
	}
	writeVarUint(e, t.schemas.length);
	for (const s of t.schemas) writeVarString(e, s);
	writeVarUint(e, t.fields.length);
	for (const f of t.fields) writeVarString(e, f);
	writeVarUint(e, t.structIds.length);
	for (const [ai, clock, serial] of t.structIds) {
		writeVarUint(e, ai);
		writeVarUint(e, clock);
		writeVarUint(e, serial);
	}
	writeVarUint(e, t.rawIds.length);
	for (const s of t.rawIds) writeVarString(e, s);

	const runs: { start: number; count: number }[] = [];
	for (let i = 0; i < rows.length;) {
		let j = i + 1;
		while (j < rows.length && rows[j]!.sid === rows[i]!.sid) j++;
		runs.push({ start: i, count: j - i });
		i = j;
	}
	writeVarUint(e, runs.length);
	// Swap the two scratch vectors only when the regular dependencies change.
	let prevExt: number[] = [],
		ext: number[] = [];
	const deltas: number[] = [];
	for (const run of runs) {
		const first = rows[run.start]!;
		writeVarUint(e, t.actorIndex.get(first.sid)!);
		writeVarUint(e, run.count);
		writeVarUint(e, first.clock);
		let expectedClock = first.clock,
			prevLamport = 0,
			prevSchemaIdx = 0;
		prevExt.length = 0;
		for (let k = 0; k < run.count; k++) {
			const idx = run.start + k,
				row = rows[idx]!,
				ops = rowOperations(row),
				deps = rowDependencies(row),
				p = parsed[idx];
			// The other actors' clocks, as `sid, clock` pairs in actor order.
			let own = 0;
			ext.length = 0;
			for (const dep of deps)
				if (dep[0] === row.sid) own = dep[1];
				else ext.push(dep[0], dep[1]);
			const irregular = own !== (row.clock > 1 ? row.clock : 0);
			let depMode = DEP_IRREGULAR;
			deltas.length = 0;
			if (!irregular) {
				let same = ext.length === prevExt.length;
				for (let i = 0; same && i < ext.length; i++)
					same = ext[i] === prevExt[i];
				if (same) depMode = DEP_SAME;
				else {
					// Both are sorted: walk them together, removals first.
					let canDelta = true;
					for (let i = 0, j = 0; i < prevExt.length; i += 2) {
						while (j < ext.length && ext[j]! < prevExt[i]!) j += 2;
						if (ext[j] !== prevExt[i]) deltas.push(prevExt[i]!, 0);
					}
					for (let i = 0, j = 0; i < ext.length; i += 2) {
						while (j < prevExt.length && prevExt[j]! < ext[i]!) j += 2;
						const prev = prevExt[j] === ext[i] ? prevExt[j + 1]! : 0;
						if (ext[i + 1]! < prev) {
							canDelta = false;
							break;
						}
						if (ext[i + 1]! > prev) deltas.push(ext[i]!, ext[i + 1]! - prev);
					}
					depMode =
						canDelta && deltas.length <= ext.length ? DEP_DELTA : DEP_FULL_EXT;
				}
			}
			const lamportDelta = p ? p.lamport - (prevLamport + 1) : 0;
			const structOk =
				p !== undefined && Math.abs(lamportDelta) <= MAX_HALF_SAFE;
			const mode = isGap(ops)
				? MODE_GAP
				: !structOk
					? MODE_RAW
					: p.ops.length === 1
						? MODE_STRUCT_SINGLE
						: MODE_STRUCT_MULTI;
			const isStruct =
				mode === MODE_STRUCT_SINGLE || mode === MODE_STRUCT_MULTI;
			const schemaIdx = isStruct ? p!.schema : prevSchemaIdx;
			const schemaChanged = isStruct && schemaIdx !== prevSchemaIdx;
			const lamportChanged = isStruct && lamportDelta !== 0;
			const flags =
				(row.clock !== expectedClock ? FLAG_CLOCK : 0) |
				(row.span !== 1 ? FLAG_SPAN : 0) |
				(depMode << FLAG_DEP_SHIFT) |
				(mode << FLAG_MODE_SHIFT) |
				(schemaChanged ? FLAG_SCHEMA : 0) |
				(lamportChanged ? FLAG_LAMPORT : 0);
			writeUint8(e, flags);
			if (flags & FLAG_CLOCK) writeVarUint(e, row.clock);
			if (flags & FLAG_SPAN) writeVarUint(e, row.span);
			const pairs = depMode === DEP_FULL_EXT ? ext : deltas;
			if (depMode === DEP_IRREGULAR)
				for (const dep of deps) pairs.push(dep[0], dep[1]);
			if (depMode !== DEP_SAME) writeVarUint(e, pairs.length / 2);
			for (let i = 0; i < pairs.length; i += 2) {
				writeVarUint(e, t.actorIndex.get(pairs[i]!)!);
				writeVarUint(e, pairs[i + 1]!);
			}
			if (!irregular && depMode !== DEP_SAME) {
				const temp = prevExt;
				prevExt = ext;
				ext = temp;
			}
			if (isStruct) {
				if (schemaChanged) {
					writeVarUint(e, schemaIdx);
					prevSchemaIdx = schemaIdx;
				}
				if (lamportChanged) writeVarUint(e, encodeZigZag(lamportDelta));
				prevLamport = p!.lamport;
				if (mode === MODE_STRUCT_MULTI) writeVarUint(e, p!.ops.length);
				for (const op of p!.ops) writeBatchOp(e, op, t);
			} else if (mode === MODE_RAW) writeVarUint8Array(e, ops);
			expectedClock = row.clock + row.span;
		}
	}
}

/** Decode a batch body from `d`, enforcing expanded row/byte limits before allocating. */
export function readBatchBody(
	d: Decoder,
	docId: string,
	maxRows = MAX_MESSAGE_ROWS,
	budget = { remaining: MAX_LOG_BYTES },
): PulsePatchRow[] {
	const rowCount = uint(d);
	if (rowCount > maxRows)
		throw new PulseError("LIMIT_EXCEEDED", "Too many patch rows");
	if (rowCount === 0) return [];
	requireRun(rowCount <= d.arr.length - d.pos, "Truncated batch rows");

	const charge = (bytes: number) => {
		if ((budget.remaining -= bytes) < 0)
			throw new PulseError("LIMIT_EXCEEDED", "Expanded batch limit exceeded");
	};
	const actorCount = uint(d);
	requireRun(
		actorCount >= 1 && actorCount <= d.arr.length - d.pos,
		"Invalid batch actor table",
	);
	const actors: number[] = new Array(actorCount);
	for (let i = 0, prev = 0; i < actorCount; i++) {
		const v = uint(d),
			sid = i === 0 ? v : prev + 1 + v;
		requireRun(
			sid >= 65536 && Number.isSafeInteger(sid) && (i === 0 || sid > prev),
			"Invalid batch actor",
		);
		actors[i] = prev = sid;
	}
	const readActor = () => {
		const idx = uint(d);
		requireRun(idx < actorCount, "Invalid actor index");
		return actors[idx]!;
	};
	// Exact rows use the same length-prefixed UTF-8. Validate each
	// entry once and copy the original bytes at every reference.
	const schemas = readStringList(d, encodedString);
	const fields = readStringList(d, encodedString);
	const structIdCount = uint(d);
	requireRun(
		structIdCount * 3 <= d.arr.length - d.pos,
		"Invalid structured ID table",
	);
	const ids: string[] = [""];
	for (let i = 0; i < structIdCount; i++) {
		const sid = readActor(),
			clock = uint(d),
			serial = uint(d);
		requireRun(clock >= 1, "Invalid structured ID");
		ids.push(`${sid}:${clock}:${serial}`);
	}
	for (const raw of readStringList(d, text)) ids.push(raw);
	const readId = () => {
		const ref = uint(d);
		requireRun(ref < ids.length, "Invalid ID reference");
		return ids[ref]!;
	};

	const rowEnc = createEncoder(256);
	const checkRow = () => {
		if (rowEnc.pos > MAX_PATCH_BYTES)
			throw new PulseError("LIMIT_EXCEEDED", "Patch payload exceeds 1 MiB");
	};
	const copyPaths = () => {
		const count = uint(d);
		requireRun(count <= d.arr.length - d.pos, "Invalid path count");
		writeVarUint(rowEnc, count);
		for (let i = 0; i < count; i++) {
			const len = uint(d);
			requireRun(len <= d.arr.length - d.pos, "Invalid path length");
			writeVarUint(rowEnc, len);
			for (let j = 0; j < len; j++) writeVarString(rowEnc, text(d));
			checkRow();
		}
	};
	const copyIdList = () => {
		const count = uint(d);
		requireRun(count <= d.arr.length - d.pos, "Invalid ID list");
		writeVarUint(rowEnc, count);
		for (let i = 0; i < count; i++) {
			writeVarString(rowEnc, readId());
			checkRow();
		}
	};
	const copyRaw = () => {
		const len = uint(d);
		requireRun(len <= d.arr.length - d.pos, "Truncated attribute bytes");
		if (rowEnc.pos + len > MAX_PATCH_BYTES)
			throw new PulseError("LIMIT_EXCEEDED", "Patch payload exceeds 1 MiB");
		writeUint8Array(rowEnc, d.arr.subarray(d.pos, (d.pos += len)));
	};
	const decodeValue = () => {
		requireRun(d.pos < d.arr.length, "Truncated value header");
		const vFlags = d.arr[d.pos++]!,
			layoutCode = vFlags >> VAL_LAYOUT_SHIFT;
		writeVarUint(rowEnc, layoutCode === VAL_LAYOUT_ESC ? uint(d) : layoutCode);
		if (vFlags & VAL_INTEGER) {
			scratch.setFloat64(0, uint(d), true);
			writeVarUint8Array(rowEnc, scratchBytes);
		} else {
			const len = uint(d);
			requireRun(len <= d.arr.length - d.pos, "Truncated value bytes");
			if (rowEnc.pos + len > MAX_PATCH_BYTES)
				throw new PulseError("LIMIT_EXCEEDED", "Patch payload exceeds 1 MiB");
			writeVarUint8Array(rowEnc, d.arr.subarray(d.pos, (d.pos += len)));
		}
		if (vFlags & VAL_CONSTANTS) copyPaths();
		else writeVarUint(rowEnc, 0);
		if (vFlags & VAL_TEXTS) copyPaths();
		else writeVarUint(rowEnc, 0);
		checkRow();
	};
	const decodeField = () => {
		const code = uint(d);
		if (code % 2 === 0) {
			writeVarUint(rowEnc, 1);
			writeVarUint(rowEnc, code / 2);
		} else {
			const idx = (code - 1) / 2;
			requireRun(idx < fields.length, "Invalid field reference");
			writeVarUint(rowEnc, 0);
			writeUint8Array(rowEnc, fields[idx]!);
		}
	};
	const decodeOp = () => {
		const kind = uint(d);
		writeVarUint(rowEnc, kind);
		if (kind === 0) decodeValue();
		else if (kind === 1 || kind === 7) {
			writeVarString(rowEnc, readId());
			decodeField();
			decodeValue();
		} else if (kind === 2 || kind === 8) {
			writeVarString(rowEnc, readId());
			decodeField();
		} else if (kind === 3) {
			writeVarString(rowEnc, readId());
			writeVarString(rowEnc, readId());
			copyIdList();
			const valCount = uint(d);
			requireRun(valCount <= d.arr.length - d.pos, "Invalid values");
			writeVarUint(rowEnc, valCount);
			for (let i = 0; i < valCount; i++) decodeValue();
		} else if (kind === 4) {
			writeVarString(rowEnc, readId());
			writeVarString(rowEnc, readId());
			decodeValue();
		} else if (kind === 5) {
			writeVarString(rowEnc, readId());
			copyIdList();
			copyRaw();
		} else if (kind === 6) {
			writeVarString(rowEnc, readId());
			copyIdList();
			writeVarString(rowEnc, readId());
		} else if (kind === 9) writeVarUint(rowEnc, uint(d));
		else if (kind === 10) {
			const count = uint(d);
			requireRun(count <= MAX_VECTOR_ENTRIES, "Invalid restore vector");
			writeVarUint(rowEnc, count);
			for (let i = 0; i < count; i++) {
				writeVarUint(rowEnc, readActor());
				writeVarUint(rowEnc, uint(d));
			}
			writeVarUint(rowEnc, uint(d));
		} else if (kind === 11 || kind === 13) {
			writeVarString(rowEnc, readId());
			writeVarString(rowEnc, readId());
			writeVarUint(rowEnc, uint(d));
			if (kind === 11) copyRaw();
		} else if (kind === 12) {
			writeVarString(rowEnc, readId());
			writeVarString(rowEnc, readId());
			writeVarString(rowEnc, text(d));
			copyRaw();
		} else
			throw new PulseError("INVALID_MESSAGE", "Invalid batch operation kind");
		checkRow();
	};

	const runCount = uint(d);
	requireRun(runCount >= 1 && runCount <= rowCount, "Invalid run count");
	const rows: PulsePatchRow[] = [];
	const docOverhead = docId.length * 2 + 40;
	let totalRows = 0;

	for (let r = 0; r < runCount; r++) {
		const sid = readActor(),
			count = uint(d);
		requireRun(
			count >= 1 && totalRows + count <= rowCount,
			"Invalid run length",
		);
		totalRows += count;
		let expectedClock = uint(d),
			prevLamport = 0,
			prevSchemaIdx = 0;
		requireRun(expectedClock >= 1, "Invalid run start clock");
		const ext = new Map<number, number>();
		let external: PulseVersionVector = [];
		for (let k = 0; k < count; k++) {
			requireRun(d.pos < d.arr.length, "Truncated batch row");
			const flags = d.arr[d.pos++]!,
				clock = flags & FLAG_CLOCK ? uint(d) : expectedClock,
				span = flags & FLAG_SPAN ? uint(d) : 1;
			requireRun(
				clock >= 1 && span >= 1 && Number.isSafeInteger(clock + span),
				"Invalid row clock/span",
			);
			const depMode = (flags >> FLAG_DEP_SHIFT) & 3;
			let dependencies: PulseVersionVector;
			if (depMode === DEP_IRREGULAR) {
				const n = uint(d);
				requireRun(n <= MAX_VECTOR_ENTRIES, "Dependency limit exceeded");
				dependencies = new Array(n);
				for (let i = 0; i < n; i++) dependencies[i] = [readActor(), uint(d)];
			} else {
				if (depMode === DEP_DELTA) {
					const n = uint(d);
					requireRun(n <= MAX_VECTOR_ENTRIES, "Dependency delta limit");
					for (let i = 0; i < n; i++) {
						const depSid = readActor();
						requireRun(depSid !== sid, "Self in external delta");
						const delta = uint(d);
						if (delta === 0) ext.delete(depSid);
						else {
							const next = (ext.get(depSid) ?? 0) + delta;
							requireRun(Number.isSafeInteger(next), "Clock overflow");
							ext.set(depSid, next);
						}
					}
				} else if (depMode === DEP_FULL_EXT) {
					ext.clear();
					const n = uint(d);
					requireRun(n <= MAX_VECTOR_ENTRIES, "Dependency limit");
					for (let i = 0, prevDep = 0; i < n; i++) {
						const depSid = readActor(),
							depClock = uint(d);
						requireRun(
							depSid !== sid && depSid > prevDep && depClock >= 1,
							"Invalid external dep",
						);
						prevDep = depSid;
						ext.set(depSid, depClock);
					}
				}
				requireRun(
					ext.size + (clock > 1 ? 1 : 0) <= MAX_VECTOR_ENTRIES,
					"Dependency vector limit",
				);
				// An unchanged vector already has the right actor order.
				if (depMode !== DEP_SAME)
					external = [...ext].sort((a, b) => a[0] - b[0]);
				dependencies = runDependencies({ sid, clock, external }, 0);
			}
			validateVector(dependencies);
			const mode = (flags >> FLAG_MODE_SHIFT) & 3;
			let operations: Uint8Array;
			if (mode === MODE_GAP) {
				requireRun(
					!(flags & (FLAG_SCHEMA | FLAG_LAMPORT)),
					"Invalid gap flags",
				);
				charge(4 + dependencies.length * 16 + docOverhead);
				operations = GAP_OPERATIONS.slice();
			} else if (mode === MODE_RAW) {
				requireRun(
					!(flags & (FLAG_SCHEMA | FLAG_LAMPORT)),
					"Invalid raw flags",
				);
				const len = uint(d);
				if (len > MAX_PATCH_BYTES)
					throw new PulseError("LIMIT_EXCEEDED", "Patch payload exceeds 1 MiB");
				requireRun(
					len >= 1 && len <= d.arr.length - d.pos,
					"Truncated raw row",
				);
				charge(len + dependencies.length * 16 + docOverhead);
				operations = new Uint8Array(d.arr.subarray(d.pos, (d.pos += len)));
			} else {
				if (flags & FLAG_SCHEMA) prevSchemaIdx = uint(d);
				requireRun(prevSchemaIdx < schemas.length, "Invalid schema index");
				const lamport =
					flags & FLAG_LAMPORT
						? prevLamport + 1 + decodeZigZag(uint(d))
						: prevLamport + 1;
				requireRun(
					lamport >= 1 && Number.isSafeInteger(lamport),
					"Invalid batch lamport",
				);
				prevLamport = lamport;
				const opCount = mode === MODE_STRUCT_SINGLE ? 1 : uint(d);
				requireRun(
					opCount >= 1 && opCount <= d.arr.length - d.pos,
					"Invalid op count",
				);
				rowEnc.pos = 0;
				writeVarUint(rowEnc, OPERATIONS_VERSION);
				writeVarUint(rowEnc, lamport);
				writeUint8Array(rowEnc, schemas[prevSchemaIdx]!);
				writeVarUint(rowEnc, opCount);
				for (let i = 0; i < opCount; i++) decodeOp();
				charge(rowEnc.pos + dependencies.length * 16 + docOverhead);
				operations = toUint8Array(rowEnc);
			}
			const ownDep = dependencies.find(([depSid]) => depSid === sid)?.[1] ?? 0;
			requireRun(ownDep <= clock, "Patch precedes its dependencies");
			rows.push({ docId, sid, clock, span, dependencies, operations });
			expectedClock = clock + span;
		}
	}
	requireRun(totalRows === rowCount, "Row count mismatch");
	return rows;
}

export function encodeBatchMessage(
	message: BatchMessage,
): Uint8Array<ArrayBuffer> {
	validateMessage(message);
	const e = createEncoder(512);
	writeVarUint(e, BATCH_VERSION);
	writeVarUint(e, OPERATIONS_VERSION);
	writeVarUint(e, message.kind);
	writeVarString(e, message.docId);
	writeVarUint(e, message.requestId);
	if (message.kind === 2) {
		writeUint8(e, Number(message.found));
		writeUint8(e, Number(message.complete));
	}
	writeVector(e, message.vv);
	writeBatchBody(e, message.rows);
	const out = toUint8Array(e);
	if (out.length > MAX_FRAME_BYTES)
		throw new PulseError("LIMIT_EXCEEDED", "Batch frame exceeds 8 MiB");
	return out;
}

/** Encode a row batch into one or more envelope 6 frames respecting frame & row limits. */
export function encodeBatchFrames(message: BatchMessage): Uint8Array[] {
	const rows = message.rows;
	if (!rows.length) return [encodeBatchMessage(message)];
	const frames: Uint8Array[] = [];
	const target = 2 * 1024 * 1024;
	let start = 0;
	while (start < rows.length) {
		let count = 0,
			bytes = 0;
		while (start + count < rows.length && count < MAX_MESSAGE_ROWS) {
			const rowBytes =
				rowOperations(rows[start + count]!).length +
				rowDependencies(rows[start + count]!).length * 16 +
				64;
			if (count > 0 && bytes + rowBytes > target) break;
			bytes += rowBytes;
			count++;
		}
		while (true) {
			const chunk = rows.slice(start, start + count),
				isLast = start + count >= rows.length;
			const part = (
				message.kind === 2
					? { ...message, complete: isLast, rows: chunk }
					: {
							...message,
							requestId: message.requestId
								? message.requestId + frames.length
								: 0,
							rows: chunk,
						}
			) as BatchMessage;
			try {
				frames.push(encodeBatchMessage(part));
				start += count;
				break;
			} catch (err) {
				if (
					err instanceof PulseError &&
					err.code === "LIMIT_EXCEEDED" &&
					count > 1
				)
					count = Math.floor(count / 2);
				else throw err;
			}
		}
	}
	return frames;
}

export function decodeBatchMessage(bytes: Uint8Array): BatchMessage {
	try {
		if (bytes.length > MAX_FRAME_BYTES)
			throw new PulseError("LIMIT_EXCEEDED", "Batch frame exceeds 8 MiB");
		const d = createDecoder(bytes);
		requireRun(
			uint(d) === BATCH_VERSION && uint(d) === OPERATIONS_VERSION,
			"Unsupported batch version",
		);
		const kind = uint(d);
		requireRun(
			kind === 2 || kind === 3 || kind === 4,
			"Invalid batch message kind",
		);
		const docId = text(d);
		validateDocId(docId);
		const requestId = uint(d);
		let found = false,
			complete = false;
		if (kind === 2) {
			const f = uint(d),
				c = uint(d);
			requireRun(f <= 1 && c <= 1, "Invalid batch boolean");
			found = !!f;
			complete = !!c;
		}
		const vv = vector(d);
		const rows = readBatchBody(d, docId, MAX_MESSAGE_ROWS, {
			remaining: MAX_LOG_BYTES,
		});
		requireRun(d.pos === bytes.length, "Trailing batch bytes");
		return kind === 2
			? { kind, docId, requestId, found, complete, vv, rows }
			: { kind, docId, requestId, vv, rows };
	} catch (error) {
		if (error instanceof PulseError) throw error;
		throw new PulseError("INVALID_MESSAGE", "Cannot decode batch message", {
			cause: error,
		});
	}
}
