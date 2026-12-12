import {
	createEncoder,
	toUint8Array,
	writeFloat64,
	writeUint8Array,
	writeVarString,
	writeVarUint,
	type Decoder,
} from "@gin-quin/codec";
import type { PulseMessage } from "../connection/PulseMessage.js";
import type { PulsePatchRow } from "../connection/PulsePatch.js";
import type { PulseVersionVector } from "../connection/PulseVersionVector.js";
import type { CoreModel } from "../core/model.js";
import type { CoreField, CoreScalar } from "../core/operations.js";
import { PulseError } from "./errors.js";
import {
	MAX_FRAME_BYTES,
	MAX_PATCH_BYTES,
	MAX_VECTOR_ENTRIES,
} from "./limits.js";
import {
	clockAt,
	gapRow,
	isGapRow,
	MAX_LOG_BYTES,
	nativePatchOf,
	scalarPatchOf,
} from "./PatchLog.js";
import {
	requireRun,
	runOperation,
	runOperationSize,
	runRows,
	scalarEntryOf,
	text,
	uint,
	vector,
	writeVector,
	type ScalarRun,
} from "./scalarRuns.js";
import { validateDocId } from "./validateDocId.js";
import { decodeDeadCompact } from "./stateCodec.js";
import { WireReader } from "./wireCodec.js";
import { OPERATIONS_VERSION } from "./versions.js";

/**
 * Envelope 4: one scalar register write between two pulses of one document.
 * It leaves out what the receiver already holds. The schema identity and the
 * value layout are those of the row that created the target, which a
 * single-version receiver knows as its own. The receiver rebuilds the exact
 * original row, so journals and storage never see this format.
 */
export const COMPACT_VERSION = 4;
export const COMPACT_V5_VERSION = 5;
const REQUEST = 1,
	VECTOR = 2,
	EXTERNAL = 4,
	NAMED = 8,
	INTEGER = 16,
	LAST = 32,
	GAP = 64;
type Model = Pick<CoreModel, "schemaId" | "scalarColumn" | "index" | "isDead">;
type Update = Extract<PulseMessage, { kind: 4 }>;

const frame = createEncoder(256);
const scratch = new DataView(new ArrayBuffer(8));
const scratchBytes = new Uint8Array(scratch.buffer);
const isIntegerValue = (value: number) =>
	Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0);
/** Eight value bytes holding a small integer as a float64 travel as a varint. */
function integerAt(bytes: Uint8Array, at: number): number | undefined {
	for (let i = 0; i < 8; i++) scratchBytes[i] = bytes[at + i]!;
	const value = scratch.getFloat64(0, true);
	return isIntegerValue(value) ? value : undefined;
}
// Read decimal IDs in place. Only validation accepts other numeric
// spellings, since a compact ID must reproduce the original string.
function idPart(
	s: string,
	start: number,
	end: number,
	canonical: boolean,
): number {
	if (canonical && (start === end || (end - start > 1 && s[start] === "0")))
		return NaN;
	let value = 0;
	for (let i = start; i < end; i++) {
		const digit = s.charCodeAt(i) - 48;
		if (digit < 0 || digit > 9)
			return canonical ? NaN : Number(s.slice(start, end));
		value = value * 10 + digit;
	}
	return value;
}
function nodeId(
	target: string,
	canonical = true,
): [number, number, number] | undefined {
	const first = target.indexOf(":"),
		second = target.indexOf(":", first + 1);
	if (first < 0 || second < 0 || target.indexOf(":", second + 1) >= 0) return;
	const sid = idPart(target, 0, first, canonical),
		clock = idPart(target, first + 1, second, canonical),
		serial = idPart(target, second + 1, target.length, canonical);
	if (
		!Number.isSafeInteger(sid) ||
		sid < 65536 ||
		!Number.isSafeInteger(clock) ||
		clock < 1 ||
		!Number.isSafeInteger(serial) ||
		serial < 0
	)
		return;
	return [sid, clock, serial];
}
export { isIntegerValue, integerAt, nodeId as parseNodeId };
/** The sender vector is implied when it is this row's dependencies plus the row. */
function derivedVector(
	sid: number,
	clock: number,
	external: PulseVersionVector,
): PulseVersionVector {
	const vv: PulseVersionVector = [];
	let placed = false;
	for (let i = 0; i < external.length; i++) {
		const actor = external[i]![0];
		requireRun(actor !== sid, "Invalid compact dependencies");
		if (!placed && actor > sid) placed = !!vv.push([sid, clock + 1]);
		vv.push([actor, external[i]![1]]);
	}
	if (!placed) vv.push([sid, clock + 1]);
	return vv;
}
// ponytail: one remembered document ID; interleaved documents decode theirs each time.
let lastDocId: { bytes: Uint8Array; value: string } | undefined;
function documentId(d: Decoder): string {
	const start = d.pos,
		length = uint(d),
		known = lastDocId;
	if (known?.bytes.length === length && d.pos + length <= d.arr.length) {
		let i = 0;
		while (i < length && d.arr[d.pos + i] === known.bytes[i]) i++;
		if (i === length) {
			d.pos += length;
			return known.value;
		}
	}
	d.pos = start;
	const value = text(d);
	validateDocId(value);
	lastDocId = {
		bytes: new Uint8Array(d.arr.subarray(d.pos - length, d.pos)),
		value,
	};
	return value;
}
function sameVector(a: PulseVersionVector, b: PulseVersionVector): boolean {
	return (
		a.length === b.length &&
		a.every(([sid, clock], i) => sid === b[i]![0] && clock === b[i]![1])
	);
}

function parseScalarRow(row: PulsePatchRow, model: Model) {
	try {
		const b = row.operations,
			d = new WireReader(b);
		if (uint(d) !== OPERATIONS_VERSION) return;
		const lamport = uint(d),
			schema = text(d),
			kind = uint(d) === 1 ? uint(d) : 0;
		if (lamport < 1 || schema !== model.schemaId || (kind !== 1 && kind !== 7))
			return;
		const target = text(d),
			tag = uint(d);
		if (tag > 1) return;
		const field: CoreField = tag ? uint(d) : text(d),
			layout = uint(d),
			len = uint(d);
		const data = b.subarray(d.pos, (d.pos += len));
		if (d.pos > b.length || uint(d) || uint(d) || d.pos !== b.length) return;
		const col = model.scalarColumn(target, field),
			last = kind === 7;
		if (!col || layout !== col.id + 2) return;
		const spans = new Uint32Array([0, len]);
		const r = runOperation(
			{ lamport, schema, target, field, layout, source: data, spans, last },
			0,
		);
		if (r.length === b.length && !r.some((x, i) => x !== b[i]))
			return { lamport, schema, target, field, data, last };
	} catch {}
	return;
}

/** Returns nothing for any write this envelope cannot express: keep exact rows then. */
export function encodeCompactSet(
	message: Update,
	rows: readonly PulsePatchRow[],
	vv: PulseVersionVector,
	model: Model,
	allowV5 = false,
): Uint8Array<ArrayBuffer> | undefined {
	let row = rows[0]!,
		skipped = 0;
	if (rows.length === 2 && allowV5) {
		const p = row;
		row = rows[1]!;
		const from = Math.max(clockAt(vv, row.sid), 1);
		const canon =
			isGapRow(p) &&
			sameVector(p.dependencies, p.clock > 1 ? [[p.sid, p.clock]] : []);
		const gapOk =
			p.sid === row.sid &&
			p.clock + p.span === row.clock &&
			p.clock <= from &&
			from < row.clock &&
			(p.clock < from || canon);
		if (!gapOk) return;
		skipped = row.clock - from;
	} else if (rows.length !== 1) return;
	const patch = allowV5 ? scalarPatchOf(row) : nativePatchOf(row),
		entry = patch ? undefined : scalarEntryOf(row);
	const parsed =
		!patch && !entry && allowV5 ? parseScalarRow(row, model) : undefined;
	const source = patch ?? entry?.run ?? parsed;
	const last = Boolean(
		patch ? patch.last : entry ? entry.run.last : parsed?.last,
	);
	if (!source || row.span !== 1 || (!allowV5 && (last || skipped))) return;
	const column = model.scalarColumn(source.target, source.field);
	const bad =
		(last && column?.versioned) ||
		(model.index.get(source.target)?.layout?.counter &&
			source.field !== row.sid);
	if (
		!column ||
		source.schema !== model.schemaId ||
		(entry && entry.run.layout !== column.id + 2) ||
		bad
	)
		return;
	const offset =
		(patch
			? patch.lamport
			: entry
				? entry.run.lamport + entry.offset
				: parsed!.lamport) - row.clock;
	const target = nodeId(source.target);
	let own = 0;
	const external: PulseVersionVector = [];
	for (const dependency of row.dependencies)
		if (dependency[0] === row.sid) own = dependency[1];
		else external.push(dependency);
	const actor = !target
		? -1
		: target[0] === row.sid
			? 0
			: external.findIndex(([sid]) => sid === target[0]) + 1;
	if (
		!target ||
		(!actor && target[0] !== row.sid) ||
		offset < 0 ||
		own !== (row.clock > 1 ? row.clock : 0)
	)
		return;
	const sameVec = sameVector(
		message.vv,
		derivedVector(row.sid, row.clock, external),
	);
	if (!sameVec && !message.vv.length && (last || skipped)) return;
	const named = typeof source.field === "string";
	let flags =
		(message.requestId ? REQUEST : 0) |
		(sameVec ? 0 : VECTOR) |
		(external.length ? EXTERNAL : 0) |
		(named ? NAMED : 0) |
		(last ? LAST : 0) |
		(skipped ? GAP : 0);
	const e = frame;
	e.pos = 0;
	writeVarUint(e, flags & 96 ? COMPACT_V5_VERSION : COMPACT_VERSION);
	writeVarUint(e, OPERATIONS_VERSION);
	writeVarUint(e, 0);
	writeVarString(e, message.docId);
	if (flags & REQUEST) writeVarUint(e, message.requestId);
	writeVarUint(e, row.sid);
	writeVarUint(e, row.clock);
	writeVarUint(e, offset);
	if (flags & GAP) writeVarUint(e, skipped);
	if (flags & EXTERNAL) writeVector(e, external);
	if (flags & VECTOR) writeVector(e, message.vv);
	writeVarUint(e, actor);
	writeVarUint(e, target[1]);
	writeVarUint(e, target[2]);
	if (named) writeVarString(e, source.field as string);
	else writeVarUint(e, source.field as number);
	const start = e.pos;
	const value: CoreScalar | Uint8Array = patch
		? patch.value
		: entry
			? entry.run.source.subarray(
					entry.run.spans[entry.offset * 2],
					entry.run.spans[entry.offset * 2 + 1],
				)
			: parsed!.data;
	if (typeof value === "number" && column.kind === "float64") {
		if (isIntegerValue(value)) {
			flags |= INTEGER;
			writeVarUint(e, value);
		} else writeFloat64(e, value);
	} else {
		if (typeof value === "string" && column.kind === "string")
			writeVarString(e, value);
		else if (value instanceof Uint8Array) writeUint8Array(e, value);
		else return;
		const integer =
			e.pos - start === 8 ? integerAt(e.buffer, start) : undefined;
		if (integer !== undefined) {
			flags |= INTEGER;
			e.pos = start;
			writeVarUint(e, integer);
		}
	}
	if (e.pos === start || e.pos > MAX_FRAME_BYTES) return;
	e.buffer[2] = flags;
	return toUint8Array(e);
}

/** Needs the receiving pulse: the frame names neither its schema nor its layout. */
export function decodeCompactSet(bytes: Uint8Array, model: Model): Update {
	try {
		requireRun(bytes.length <= MAX_FRAME_BYTES, "Compact frame limit");
		const d = new WireReader(bytes);
		const version = uint(d);
		const vOk =
			(version === 4 || version === 5) && uint(d) === OPERATIONS_VERSION;
		requireRun(vOk, "Unsupported compact version");
		const flags = uint(d);
		const fOk = version === 4 ? flags < 32 : flags < 128 && (flags & 96) !== 0;
		requireRun(fOk, "Invalid compact flags");
		const docId = documentId(d);
		const requestId = flags & REQUEST ? uint(d) : 0,
			sid = uint(d),
			clock = uint(d),
			lamport = clock + uint(d),
			skipped = flags & GAP ? uint(d) : 0,
			external = flags & EXTERNAL ? vector(d) : [];
		requireRun(
			(!(flags & REQUEST) || requestId > 0) &&
				sid >= 65536 &&
				clock >= 1 &&
				Number.isSafeInteger(lamport + 1) &&
				(!(flags & GAP) || (skipped >= 1 && skipped < clock)) &&
				(!(flags & EXTERNAL) || external.length > 0) &&
				external.length + 1 <= MAX_VECTOR_ENTRIES,
			"Invalid compact range",
		);
		const derived = derivedVector(sid, clock, external),
			vv = flags & VECTOR ? vector(d) : derived;
		const vCan = (version === 4 || vv.length > 0) && !sameVector(vv, derived);
		requireRun(!(flags & VECTOR) || vCan, "Noncanonical compact vector");
		const actor = uint(d),
			created = uint(d),
			serial = uint(d);
		requireRun(actor <= external.length, "Invalid compact target");
		const target = `${actor ? external[actor - 1]![0] : sid}:${created}:${serial}`,
			field: CoreField = flags & NAMED ? text(d) : uint(d),
			column = model.scalarColumn(target, field);
		const dead =
			!column &&
			version === 5 &&
			flags & LAST &&
			!model.index.has(target) &&
			model.isDead(target);
		if (dead)
			return decodeDeadCompact(d, bytes, flags, requestId, [
				docId,
				sid,
				clock,
				skipped,
				lamport,
				external,
				vv,
			]);
		if (!column)
			throw new PulseError(
				model.index.has(target)
					? "INCOMPATIBLE_DOCUMENT"
					: "HISTORY_UNAVAILABLE",
				"Compact write requires its target in a single-version typed document",
			);
		if (flags & LAST && column.versioned)
			throw new PulseError("INCOMPATIBLE_DOCUMENT", "Versioned LAST");
		// The run owns its value bytes; the caller keeps its frame.
		let source: Uint8Array;
		if (flags & INTEGER) {
			scratch.setFloat64(0, uint(d), true);
			source = scratchBytes.slice();
			requireRun(d.pos === bytes.length, "Trailing compact bytes");
		} else {
			source = new Uint8Array(bytes.subarray(d.pos));
			requireRun(
				source.length > 0 &&
					(source.length !== 8 || integerAt(source, 0) === undefined),
				"Noncanonical compact value",
			);
		}
		const layout = column.id + 2,
			schema = model.schemaId,
			size = runOperationSize(
				{ schema, target, field, layout, lamport },
				0,
				source.length,
			);
		requireRun(size <= MAX_PATCH_BYTES, "Expanded compact payload limit");
		const spans = new Uint32Array(2);
		spans[1] = source.length;
		const run: ScalarRun = {
			docId,
			sid,
			clock,
			count: 1,
			lamport,
			schema,
			target,
			field,
			layout,
			external,
			source,
			spans,
			expandedBytes:
				bytes.length +
				size +
				(external.length + (clock > 1 ? 1 : 0)) * 16 +
				docId.length * 2 +
				40 +
				(skipped
					? 4 + (clock - skipped > 1 ? 16 : 0) + docId.length * 2 + 40
					: 0),
			...(flags & LAST ? { last: true as const } : {}),
		};
		requireRun(
			run.expandedBytes <= MAX_LOG_BYTES,
			"Expanded compact byte limit",
		);
		const rows = runRows(
			run,
			skipped ? gapRow(docId, sid, clock - skipped, skipped) : undefined,
		);
		return { kind: 4, docId, requestId, vv, rows };
	} catch (error) {
		if (error instanceof PulseError) throw error;
		throw new PulseError("INVALID_MESSAGE", "Cannot decode compact write", {
			cause: error,
		});
	}
}
