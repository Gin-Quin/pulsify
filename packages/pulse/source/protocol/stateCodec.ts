import {
	createDecoder,
	createEncoder,
	readFloat64,
	toUint8Array,
	writeFloat64,
	writeUint8,
	writeUint8Array,
	writeVarString,
	writeVarUint,
	writeVarUint8Array,
	type Decoder,
	type Encoder,
} from "@gin-quin/codec";
import type { PulsePatchRow } from "../connection/PulsePatch.js";
import type { PulseVersionVector } from "../connection/PulseVersionVector.js";
import {
	CoreModel,
	CoreNode,
	decodeWhole,
	emptyMarks,
	entryBefore,
	managedFields,
	newer,
	unknownCodec,
	type CoreEntry,
	type Stamp,
} from "../core/model.js";
import { lastValueOfPatch, type CorePatch } from "../core/operations.js";
import {
	invalidateRichTextStructure,
	isRichTextNode,
	RT_NODE,
	richTextContent,
	trackRichTextAnchor,
} from "../core/richTextBinding.js";
import { isKeyed, type PulseLayout } from "../core/schema.js";
import { freezeConstant } from "../core/values.js";
import { fingerprintBytes } from "../utilities/fingerprint.js";
import { readBatchBody, writeBatchBody } from "./batchCodec.js";
import { isIntegerValue, integerAt, parseNodeId } from "./compactSet.js";
import { PulseError } from "./errors.js";
import { MAX_FRAME_BYTES, MAX_VECTOR_ENTRIES } from "./limits.js";
import {
	clockAt,
	MAX_LOG_BYTES,
	MAX_LOG_ROWS,
	type PatchLog,
} from "./PatchLog.js";
import { requireRun, text, uint, vector, writeVector } from "./scalarRuns.js";
import { validateDocId } from "./validateDocId.js";
import { OPERATIONS_VERSION } from "./versions.js";

/** Envelope 7: state snapshot / partial delta + compact envelope-6 history. */
export const STATE_V7_VERSION = 7;

// Flags: 1=BASE, 2=HISTORY, 4=MISSING, 8=ROOT, 128=CHUNK. Sentinel: 0xff.
// Node header: kind 0..2, 4=PARTIAL, 8=NEXT_ID, 16=WIRE, 32=RESOLVED.
// Field tag: kind 0..3 (leaf,child,del,delta), 4=SAME, 8=SLOT, 16=ACTOR, 5..7=slot(7=esc).
// Entry tag: kind 0..7 (live,tomb,text,move,delEx,repl,delta,marks), 8=PREV, 16=HEAD, 32=CHILD, 64=DIFF, 128=EXTRA.
// Leaf tag: 0=null,1=undef,2=false,3=true,4=int,5=f64,6=str,7=unk,8=frozen, 16..63=short str, 128..255=small int.
const KINDS = ["object", "array", "text"] as const;
const CHUNK_PAYLOAD = 4 * 1024 * 1024;
const MAX_CHUNKS = 64;
const ZERO: Stamp = [0, 0, 0];
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const utf8Enc = new TextEncoder();

export type DeadCompact = readonly [
	string,
	number,
	number,
	number,
	number,
	PulseVersionVector,
	PulseVersionVector,
];
const deadCompacts = new WeakMap<PulsePatchRow[], DeadCompact>();
export const deadCompactOf = (rows: PulsePatchRow[]) => deadCompacts.get(rows);
export function decodeDeadCompact(
	d: Decoder,
	bytes: Uint8Array,
	flags: number,
	requestId: number,
	info: DeadCompact,
) {
	if (flags & 16) {
		uint(d);
		requireRun(d.pos === bytes.length, "Trailing compact bytes");
	} else {
		const n = bytes.length - d.pos;
		const ok = n > 0 && (n !== 8 || integerAt(bytes, d.pos) === undefined);
		requireRun(ok, "Noncanonical compact value");
	}
	const rows: PulsePatchRow[] = [];
	deadCompacts.set(rows, info);
	return { kind: 4 as const, docId: info[0], requestId, vv: info[6], rows };
}

export type StateBudget = { remaining: number };
function charge(budget: StateBudget, bytes: number): void {
	if ((budget.remaining -= bytes) < 0)
		throw new PulseError("LIMIT_EXCEEDED", "State budget limit exceeded");
}

const historyCache = new WeakMap<PulseLayout, boolean>();
export function layoutHasHistory(l: PulseLayout | undefined): boolean {
	if (!l) return false;
	const hit = historyCache.get(l);
	if (hit !== undefined) return hit;
	historyCache.set(l, false);
	let res = Boolean(l.versioned || l.richText || l.plainText);
	if (!res && l.fields)
		res = l.fields.some((f) => f.richText || layoutHasHistory(f.layout));
	if (!res && l.element) res = layoutHasHistory(l.element);
	if (!res && l.elements) res = l.elements.some(layoutHasHistory);
	if (!res && l.value) res = layoutHasHistory(l.value);
	if (!res && l.variants)
		for (const v of l.variants.values())
			if (layoutHasHistory(v)) {
				res = true;
				break;
			}
	historyCache.set(l, res);
	return res;
}
export const modelHasAnyHistory = (m: CoreModel): boolean =>
	m.maxVersion > 1 || layoutHasHistory(m.compiled?.root);

export function classifyPatchHistory(
	patch: CorePatch,
	model: CoreModel,
): boolean {
	if (!patch.ops.length) return false;
	if (patch.time !== undefined) return true;
	const author = model.schemaFor(patch.schema);
	// What a migration makes versioned keeps what older schemas wrote there,
	// which the writes that follow address into: all but a last value, which
	// every journal drops once it is replaced.
	return (
		writesHistory(patch, model, author) ||
		(author !== model.compiled &&
			!lastValueOfPatch(patch) &&
			writesHistory(patch, model, model.compiled, true))
	);
}
function writesHistory(
	patch: CorePatch,
	model: CoreModel,
	ps: ReturnType<CoreModel["schemaFor"]>,
	latest = false,
): boolean {
	if (ps?.root.versioned) return true;
	for (const op of patch.ops) {
		if (op.kind === 0) {
			if (modelHasAnyHistory(model) || op.value.texts.length > 0) return true;
			continue;
		}
		if (op.kind === 10 || op.kind === 5 || op.kind === 12) return true;
		const t = model.index.get(op.target);
		// A last-value write never needs replay prerequisites, even if a
		// state has discarded its target.
		if (!t) return !lastValueOfPatch(patch);
		const l = model.authorLayout(t, ps);
		// The author's layout of the target is unknown: keep the row.
		if (!l && !latest && patch.schema !== model.schemaId) return true;
		if (op.kind === 1 || op.kind === 2) {
			// The key is its author's: the latest schema may spell keys otherwise.
			const key = model.fieldKey(t, op.field, latest ? t.layout : l);
			const managed = !t.parent && managedFields.has(key);
			if (managed) {
				if (key === "version" && modelHasAnyHistory(model)) return true;
				continue;
			}
			if (l?.counter && l.versioned) return true;
			const f = l?.fieldsByKey.get(key);
			const fl = f?.layout ?? (isKeyed(l) ? l.element : undefined);
			if (
				f?.richText ||
				layoutHasHistory(fl) ||
				(op.kind === 1 && op.value.texts.length > 0)
			)
				return true;
		} else if (
			t.kind === "text" ||
			layoutHasHistory(l) ||
			(op.kind === 3 && op.values.some((v) => v.texts.length > 0)) ||
			(op.kind === 4 && op.value.texts.length > 0)
		)
			return true;
	}
	return false;
}

type Tx = readonly [number, number, number, number];
type Marks = Map<string, { stamp: Stamp; value: unknown }>;
type ClockMap = ReadonlyMap<number, number>;
const sameStamp = (a: Stamp, b: Stamp) =>
	a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
const covered = (st: Stamp, since: ClockMap | undefined) =>
	since !== undefined && (since.get(st[1]) ?? 0) > st[2];
function delCovered(
	e: CoreEntry,
	since: ClockMap | undefined,
	cov: ClockMap,
): boolean {
	if (!since) return false;
	if (e.deletedBy) return (since.get(e.deletedBy[0]) ?? 0) > e.deletedBy[1];
	if (!cov.size) return false;
	for (const [sid, clock] of cov)
		if ((since.get(sid) ?? 0) < clock) return false;
	return true;
}
function intersect(
	a: PulseVersionVector,
	b: PulseVersionVector,
): PulseVersionVector {
	const out: PulseVersionVector = [];
	for (const [sid, c] of a) {
		const cb = clockAt(b, sid);
		if (cb > 0) out.push([sid, Math.min(c, cb)]);
	}
	return out;
}
function projected(n: CoreNode): unknown {
	if (n.kind === "text") return richTextContent(n);
	if (!n.layout?.counter) return n.data;
	let sum = 0;
	for (const v of Object.values(n.data as Record<string, number>)) sum += v;
	return sum;
}
const WIRE_KINDS = new Set([
	"object",
	"record",
	"map",
	"unknown",
	"schema",
	"union",
	"untaggedUnion",
]);
const validWireLayout = (l: PulseLayout | undefined) =>
	!l || WIRE_KINDS.has(l.kind) || Boolean(l.counter || l.tree);
const fieldLayout = (l: PulseLayout | undefined, key: string, root: boolean) =>
	root && managedFields.has(key)
		? undefined
		: (l?.fieldsByKey.get(key)?.layout ?? (isKeyed(l) ? l.element : undefined));

type WCtx = {
	e: Encoder;
	model: CoreModel;
	actors: number[];
	idx: Map<number, number>;
};
function actorOf(ctx: WCtx, sid: number): number {
	let i = ctx.idx.get(sid);
	if (i === undefined) {
		i = ctx.actors.length;
		ctx.actors.push(sid);
		ctx.idx.set(sid, i);
	}
	return i;
}
function wParts(
	ctx: WCtx,
	p: readonly [number, number, number],
	omitZero = false,
): void {
	writeVarUint(ctx.e, actorOf(ctx, p[0]));
	writeVarUint(ctx.e, p[1]);
	if (!omitZero || p[2] !== 0) writeVarUint(ctx.e, p[2]);
}
const wId = (ctx: WCtx, id: string) => wParts(ctx, parseNodeId(id)!);
function wStamp(ctx: WCtx, s: Stamp): void {
	writeVarUint(ctx.e, s[0]);
	writeVarUint(ctx.e, actorOf(ctx, s[1]));
	writeVarUint(ctx.e, s[2]);
}
function wLayout(ctx: WCtx, l: PulseLayout | undefined): void {
	const [ver, id] = ctx.model.layoutRef(l);
	writeVarUint(ctx.e, ver);
	if (ver > 0) writeVarUint(ctx.e, id);
}
function wLeaf(ctx: WCtx, v: unknown, l: PulseLayout | undefined): void {
	const e = ctx.e;
	if (v === null) writeUint8(e, 0);
	else if (v === undefined) writeUint8(e, 1);
	else if (typeof v === "boolean") writeUint8(e, v ? 3 : 2);
	else if (typeof v === "string") {
		const raw = utf8Enc.encode(v);
		if (raw.length <= 47) {
			writeUint8(e, 16 + raw.length);
			writeUint8Array(e, raw);
		} else {
			writeUint8(e, 6);
			writeVarUint8Array(e, raw);
		}
	} else if (
		typeof v === "number" &&
		(l?.kind !== "float32" || Math.fround(v) === v)
	) {
		if (isIntegerValue(v)) {
			if (v < 128) writeUint8(e, 128 + v);
			else {
				writeUint8(e, 4);
				writeVarUint(e, v);
			}
		} else {
			writeUint8(e, 5);
			writeFloat64(e, v);
		}
	} else {
		const frz =
			typeof v === "object" &&
			!(v instanceof Uint8Array) &&
			(Boolean(l?.constant || l?.frozen) || Object.isFrozen(v));
		writeUint8(e, frz ? 8 : 7);
		writeVarUint8Array(e, unknownCodec.encode(v));
	}
}
function wMarks(ctx: WCtx, marks: Marks, since: ClockMap | undefined): number {
	const items: [string, { stamp: Stamp; value: unknown }][] = [];
	for (const pair of marks)
		if (!covered(pair[1].stamp, since)) items.push(pair);
	writeVarUint(ctx.e, items.length);
	for (const [k, m] of items) {
		writeVarString(ctx.e, k);
		wStamp(ctx, m.stamp);
		wLeaf(ctx, m.value, undefined);
	}
	return items.length;
}
function sameMarks(a: Marks, b: Marks): boolean {
	if (a.size !== b.size) return false;
	for (const [k, ma] of a) {
		const mb = b.get(k);
		if (!mb || !sameStamp(ma.stamp, mb.stamp) || !Object.is(ma.value, mb.value))
			return false;
	}
	return true;
}
function wKey(ctx: WCtx, node: CoreNode, key: string, base: number): void {
	const e = ctx.e;
	if (node.layout?.counter) {
		writeUint8(e, base | 16);
		writeVarUint(e, actorOf(ctx, Number(key)));
		return;
	}
	const f =
		node.layout?.kind === "object"
			? node.layout.fieldsByKey.get(key)
			: undefined;
	if (f) {
		const code = f.id < 7 ? f.id : 7;
		writeUint8(e, base | 8 | (code << 5));
		if (code === 7) writeVarUint(e, f.id);
	} else {
		writeUint8(e, base);
		writeVarString(e, key);
	}
}
function wField(
	ctx: WCtx,
	node: CoreNode,
	key: string,
	st: Stamp,
	same: boolean,
	tx?: Tx,
): void {
	if (!Object.hasOwn(node.data, key)) {
		wKey(ctx, node, key, 2 | (same ? 4 : 0));
		if (!same) wStamp(ctx, st);
		return;
	}
	const child = node.child(key);
	const fl = fieldLayout(node.layout, key, node === ctx.model.root);
	wKey(ctx, node, key, (child ? 1 : 0) | (same ? 4 : 0));
	if (!same) wStamp(ctx, st);
	if (child) writeNode(ctx, child, fl, undefined, tx);
	else wLeaf(ctx, node.data[key], fl);
}
function writeObjectBody(
	ctx: WCtx,
	node: CoreNode,
	partial: boolean,
	since: ClockMap | undefined,
	tx: Tx,
): number {
	const isRoot = node === ctx.model.root;
	let wrote = 0;
	if (!partial) {
		for (const key in node.data) {
			const st = node.stamps.get(key) ?? node.initialStamp;
			wField(ctx, node, key, st, sameStamp(st, node.initialStamp), tx);
			wrote++;
		}
		for (const [key, st] of node.stamps)
			if (!Object.hasOwn(node.data, key)) {
				wField(ctx, node, key, st, sameStamp(st, node.initialStamp), tx);
				wrote++;
			}
	} else {
		for (const [key, st] of node.stamps) {
			if (covered(st, since)) continue;
			wField(ctx, node, key, st, false);
			wrote++;
		}
		for (const [key, child] of node.children) {
			if (!covered(node.stamps.get(key) ?? node.initialStamp, since)) continue;
			const mark = ctx.e.pos;
			wKey(ctx, node, key, 3);
			if (writeNode(ctx, child, fieldLayout(node.layout, key, isRoot), since))
				wrote++;
			else ctx.e.pos = mark;
		}
	}
	return wrote;
}
function writeSeqBody(
	ctx: WCtx,
	node: CoreNode,
	partial: boolean,
	since: ClockMap | undefined,
): number {
	const e = ctx.e;
	const isText = node.kind === "text";
	const isTuple = node.layout?.kind === "tuple";
	const order = node.order;
	let prev = "";
	let wrote = 0;
	const wAnchor = (tag: number, after: string) => {
		if (after === "") writeUint8(e, tag | 16);
		else if (after === prev) writeUint8(e, tag | 8);
		else {
			writeUint8(e, tag);
			wId(ctx, after);
		}
	};
	const wMarkPatch = (entry: CoreEntry) => {
		const mark = e.pos;
		writeUint8(e, 7);
		wId(ctx, entry.id);
		if (wMarks(ctx, entry.marks, since) > 0) {
			prev = entry.id;
			wrote++;
		} else e.pos = mark;
	};
	for (let i = 0; i < order.length;) {
		const entry = order[i]!;
		const el = isText
			? undefined
			: isTuple
				? node.layout?.elements?.[i]
				: node.layout?.element;
		if (partial && covered(entry.stamp, since)) {
			if (!entry.origin) {
				if (entry.deleted) {
					if (!delCovered(entry, since, ctx.model.stateCoverage)) {
						writeUint8(e, 4 | (entry.deletedBy ? 128 : 0));
						wId(ctx, entry.id);
						if (entry.deletedBy) {
							writeVarUint(e, actorOf(ctx, entry.deletedBy[0]));
							writeVarUint(e, entry.deletedBy[1]);
						}
						prev = entry.id;
						wrote++;
					}
					if (isText && entry.marks.size) wMarkPatch(entry);
				} else if (!isText && !covered(entry.write, since)) {
					writeUint8(e, 5 | (entry.child ? 32 : 0));
					wId(ctx, entry.id);
					wStamp(ctx, entry.write);
					if (entry.child)
						writeNode(ctx, entry.child, isTuple ? undefined : el, undefined);
					else wLeaf(ctx, entry.value, el);
					prev = entry.id;
					wrote++;
				} else if (!isText && entry.child) {
					const mark = e.pos;
					writeUint8(e, 6);
					wId(ctx, entry.id);
					if (writeNode(ctx, entry.child, isTuple ? undefined : el, since)) {
						prev = entry.id;
						wrote++;
					} else e.pos = mark;
				} else if (isText && entry.marks.size) wMarkPatch(entry);
			}
			i++;
			continue;
		}
		if (entry.origin) {
			wAnchor(3, entry.after);
			wId(ctx, entry.id);
			writeVarUint(e, entry.stamp[0]);
			wId(ctx, entry.origin);
			prev = entry.id;
			wrote++;
			i++;
		} else if (entry.deleted) {
			if (isText && entry.marks.size > 0) {
				wAnchor(160, entry.after);
				wId(ctx, entry.id);
				writeVarUint(e, entry.stamp[0]);
				writeVarString(e, entry.value as string);
				wMarks(ctx, entry.marks, undefined);
				prev = entry.id;
				wrote++;
				i++;
				continue;
			}
			const fp = parseNodeId(entry.id)!;
			let n = 1;
			let step = 1;
			while (i + n < order.length) {
				const nx = order[i + n]!;
				if (
					!nx.deleted ||
					nx.origin ||
					(isText && nx.marks.size > 0) ||
					nx.after !== order[i + n - 1]!.id ||
					!sameStamp(nx.stamp, entry.stamp)
				)
					break;
				const np = parseNodeId(nx.id)!;
				if (np[0] !== fp[0] || np[1] !== fp[1]) break;
				const diff = np[2] - (fp[2] + (n - 1) * step);
				if (n === 1) {
					if (diff < 1) break;
					step = diff;
				} else if (diff !== step) break;
				n++;
			}
			wAnchor(1 | (n > 1 ? 64 : 0) | (fp[2] === 0 ? 32 : 0), entry.after);
			wParts(ctx, fp, true);
			writeVarUint(e, entry.stamp[0]);
			if (n > 1) {
				writeVarUint(e, n);
				writeVarUint(e, step);
			}
			prev = order[i + n - 1]!.id;
			wrote++;
			i += n;
		} else if (isText) {
			const fp = parseNodeId(entry.id)!;
			let n = 1;
			let chars = entry.value as string;
			while (i + n < order.length) {
				const nx = order[i + n]!;
				if (
					nx.deleted ||
					nx.after !== order[i + n - 1]!.id ||
					!sameStamp(nx.stamp, entry.stamp) ||
					!sameMarks(nx.marks, entry.marks)
				)
					break;
				const np = parseNodeId(nx.id)!;
				if (np[0] !== fp[0] || np[1] !== fp[1] || np[2] !== fp[2] + n) break;
				chars += nx.value as string;
				n++;
			}
			wAnchor(2 | (entry.marks.size ? 32 : 0), entry.after);
			wParts(ctx, fp);
			writeVarUint(e, entry.stamp[0]);
			writeVarString(e, chars);
			if (entry.marks.size) wMarks(ctx, entry.marks, undefined);
			prev = order[i + n - 1]!.id;
			wrote++;
			i += n;
		} else {
			const ep = parseNodeId(entry.id)!;
			const diffW = !sameStamp(entry.write, entry.stamp);
			wAnchor(
				(entry.child ? 32 : 0) | (diffW ? 64 : 0) | (ep[2] === 0 ? 128 : 0),
				entry.after,
			);
			wParts(ctx, ep, true);
			writeVarUint(e, entry.stamp[0]);
			if (diffW) wStamp(ctx, entry.write);
			if (entry.child)
				writeNode(ctx, entry.child, el, undefined, [
					entry.write[0],
					ep[0],
					ep[1],
					ep[2],
				]);
			else wLeaf(ctx, entry.value, el);
			prev = entry.id;
			wrote++;
			i++;
		}
	}
	return wrote;
}

function writeNode(
	ctx: WCtx,
	node: CoreNode,
	expected: PulseLayout | undefined,
	since: ClockMap | undefined,
	parentTx?: Tx,
): boolean {
	const start = ctx.e.pos;
	const partial = covered(node.initialStamp, since);
	const p = parseNodeId(node.id)!;
	const nextId =
		!partial &&
		parentTx !== undefined &&
		parentTx[0] === node.initialStamp[0] &&
		parentTx[1] === p[0] &&
		parentTx[2] === p[1] &&
		parentTx[3] + 1 === p[2];
	const k = KINDS.indexOf(node.kind);
	const hasRes = node.layout !== expected;
	const hasWire = node.kind === "object" && node.wireLayout !== node.layout;
	writeUint8(
		ctx.e,
		k |
			(partial ? 4 : 0) |
			(nextId ? 8 : 0) |
			(hasWire ? 16 : 0) |
			(hasRes ? 32 : 0),
	);
	if (!nextId) {
		wParts(ctx, p);
		if (!partial) writeVarUint(ctx.e, node.initialStamp[0]);
	}
	if (hasRes) wLayout(ctx, node.layout);
	if (hasWire) wLayout(ctx, node.wireLayout);
	const tx: Tx = [node.initialStamp[0], p[0], p[1], p[2]];
	const wrote =
		node.kind === "object"
			? writeObjectBody(ctx, node, partial, since, tx)
			: writeSeqBody(ctx, node, partial, since);
	if (partial && !wrote) {
		ctx.e.pos = start;
		return false;
	}
	writeUint8(ctx.e, 0xff);
	return true;
}

export type DecodedStateV7 = {
	docId: string;
	vv: PulseVersionVector;
	baseVV: PulseVersionVector;
	lamport: number;
	root?: CoreNode | undefined;
	rootPartial: boolean;
	rootGeneration: number;
	rootStamp?: Stamp | undefined;
	rootSchemaVersion: number;
	missingHistory: [number, number, number][];
	historyRows: PulsePatchRow[];
	stateBytes: number;
};

type RCtx = {
	d: Decoder;
	model: CoreModel;
	actors: number[];
	budget: StateBudget;
};
function rActor(ctx: RCtx): number {
	const i = uint(ctx.d);
	requireRun(i < ctx.actors.length, "Invalid state actor index");
	return ctx.actors[i]!;
}
function rParts(ctx: RCtx, zero = false): [number, number, number] {
	const sid = rActor(ctx);
	const clock = uint(ctx.d);
	requireRun(clock >= 1, "Invalid state ID clock");
	return [sid, clock, zero ? 0 : uint(ctx.d)];
}
const rId = (ctx: RCtx) => {
	const [s, c, n] = rParts(ctx);
	return `${s}:${c}:${n}`;
};
function rStamp(ctx: RCtx): Stamp {
	const l = uint(ctx.d);
	const s = rActor(ctx);
	const c = uint(ctx.d);
	requireRun(l >= 1 && c >= 1, "Invalid state stamp");
	return [l, s, c];
}
const rLayout = (ctx: RCtx) => {
	const ver = uint(ctx.d);
	return ver === 0 ? undefined : ctx.model.lookupLayout(ver, uint(ctx.d));
};
function rLeaf(ctx: RCtx): unknown {
	const d = ctx.d;
	requireRun(d.pos < d.arr.length, "Truncated state leaf");
	const tag = d.arr[d.pos++]!;
	if (tag >= 128) return tag - 128;
	if (tag >= 16 && tag <= 63) {
		const len = tag - 16;
		requireRun(len <= d.arr.length - d.pos, "Truncated short string");
		charge(ctx.budget, len);
		return utf8.decode(d.arr.subarray(d.pos, (d.pos += len)));
	}
	if (tag <= 3) return tag === 0 ? null : tag === 1 ? undefined : tag === 3;
	if (tag === 4) return uint(d);
	if (tag === 5) {
		requireRun(d.pos + 8 <= d.arr.length, "Truncated float64");
		return readFloat64(d);
	}
	if (tag >= 6 && tag <= 8) {
		const len = uint(d);
		requireRun(len <= d.arr.length - d.pos, "Truncated leaf");
		charge(ctx.budget, len);
		const slice = d.arr.subarray(d.pos, (d.pos += len));
		if (tag === 6) return utf8.decode(slice);
		const val = decodeWhole(unknownCodec, slice);
		return tag === 8 ? freezeConstant(val) : val;
	}
	throw new PulseError("INVALID_MESSAGE", "Invalid state leaf tag");
}
function rMarks(ctx: RCtx): Marks {
	const count = uint(ctx.d);
	requireRun(count <= ctx.d.arr.length - ctx.d.pos, "Invalid mark count");
	const marks: Marks = new Map();
	for (let i = 0; i < count; i++) {
		charge(ctx.budget, 32);
		marks.set(text(ctx.d), { stamp: rStamp(ctx), value: rLeaf(ctx) });
	}
	return marks;
}
function readObjectBody(
	ctx: RCtx,
	node: CoreNode,
	partial: boolean,
	tx: Tx,
	depth: number,
): void {
	const d = ctx.d;
	const l = node.layout;
	while (true) {
		requireRun(d.pos < d.arr.length, "Truncated object fields");
		const tag = d.arr[d.pos++]!;
		if (tag === 0xff) break;
		charge(ctx.budget, 16);
		const fk = tag & 3;
		let key: string;
		if (tag & 16) {
			requireRun(Boolean(l?.counter), "Actor key on non-counter");
			key = String(rActor(ctx));
		} else if (tag & 8) {
			const c = tag >> 5;
			const f =
				l?.kind === "object" ? l.fields[c === 7 ? uint(d) : c] : undefined;
			requireRun(f !== undefined, "Invalid state field slot");
			key = f.key;
		} else key = text(d);
		const fl = fieldLayout(l, key, depth === 0);
		if (fk === 3) {
			node.setChild(key, readNode(ctx, fl, undefined, depth + 1).node);
			continue;
		}
		const st = tag & 4 ? node.initialStamp : rStamp(ctx);
		if (partial || !sameStamp(st, node.initialStamp) || fk === 2)
			node.stamps.set(key, st);
		if (fk === 1) {
			const c = readNode(ctx, fl, partial ? undefined : tx, depth + 1).node;
			node.data[key] = projected(c);
			node.setChild(key, c);
			c.parent = node;
			c.parentKey = key;
		} else if (fk === 0) node.data[key] = rLeaf(ctx);
	}
}
function readSeqBody(
	ctx: RCtx,
	node: CoreNode,
	partial: boolean,
	depth: number,
): void {
	const d = ctx.d;
	const l = node.layout;
	const isText = node.kind === "text";
	const isTuple = l?.kind === "tuple";
	let prev = "";
	let idx = 0;
	const rChild = (el: PulseLayout | undefined, tx?: Tx) =>
		readNode(ctx, el, tx, depth + 1).node;
	const el0 = isTuple ? undefined : l?.element;
	const push = (
		id: string,
		after: string,
		stamp: Stamp,
		extra?: Partial<CoreEntry>,
	) => {
		const e: CoreEntry = {
			id,
			after,
			stamp,
			write: stamp,
			value: undefined,
			child: undefined,
			deleted: false,
			children: [],
			marks: emptyMarks,
			...extra,
		};
		node.order.push(e);
		return e;
	};
	while (true) {
		requireRun(d.pos < d.arr.length, "Truncated sequence entries");
		const tag = d.arr[d.pos++]!;
		if (tag === 0xff) break;
		const ek = tag & 7;
		if (ek >= 4) {
			const eid = rId(ctx);
			if (ek === 4) {
				charge(ctx.budget, 16);
				const e = push(eid, "", ZERO, { deleted: true });
				if (tag & 128) e.deletedBy = [rActor(ctx), uint(d)];
			} else if (ek === 5) {
				charge(ctx.budget, 32);
				const write = rStamp(ctx);
				const child = tag & 32 ? rChild(el0) : undefined;
				const value = child ? projected(child) : rLeaf(ctx);
				push(eid, "", ZERO, { write, child, value });
			} else if (ek === 6) {
				charge(ctx.budget, 16);
				push(eid, "", ZERO, { child: rChild(el0) });
			} else push(eid, "", ZERO, { marks: rMarks(ctx) });
			prev = eid;
			idx++;
			continue;
		}
		const after = tag & 16 ? "" : tag & 8 ? prev : rId(ctx);
		if (ek === 3) {
			requireRun(!isText, "Move token on text");
			charge(ctx.budget, 32);
			const [s, c, n] = rParts(ctx);
			const lam = uint(d);
			const origin = rId(ctx);
			requireRun(lam >= 1, "Invalid move lamport");
			const eid = `${s}:${c}:${n}`;
			push(eid, after, [lam, s, c], { origin });
			prev = eid;
			idx++;
		} else if (ek === 1) {
			const [s, c, first] = rParts(ctx, (tag & 32) !== 0);
			const lam = uint(d);
			requireRun(lam >= 1, "Invalid tombstone lamport");
			const count = tag & 64 ? uint(d) : 1;
			const step = tag & 64 ? uint(d) : 1;
			requireRun(
				count >= 1 && step >= 1 && Number.isSafeInteger(first + count * step),
				"Invalid tomb run",
			);
			charge(ctx.budget, count * 32);
			const st: Stamp = [lam, s, c];
			let cur = after;
			for (let k = 0; k < count; k++) {
				const eid = `${s}:${c}:${first + k * step}`;
				push(eid, cur, st, { deleted: true });
				cur = eid;
				idx++;
			}
			prev = cur;
		} else if (ek === 2) {
			requireRun(isText, "Text run on array");
			const [s, c, first] = rParts(ctx);
			const lam = uint(d);
			const len = uint(d);
			requireRun(lam >= 1 && len <= d.arr.length - d.pos, "Invalid text run");
			const chars = Array.from(
				utf8.decode(d.arr.subarray(d.pos, (d.pos += len))),
			);
			requireRun(
				chars.length >= 1 && Number.isSafeInteger(first + chars.length),
				"Invalid text run",
			);
			charge(ctx.budget, chars.length * 32);
			const marks = tag & 32 ? rMarks(ctx) : undefined;
			const st: Stamp = [lam, s, c];
			let cur = after;
			for (let k = 0; k < chars.length; k++) {
				const eid = `${s}:${c}:${first + k}`;
				const m = marks ? new Map(marks) : emptyMarks;
				push(eid, cur, st, { value: chars[k]!, marks: m });
				cur = eid;
				idx++;
			}
			prev = cur;
		} else {
			charge(ctx.budget, 32);
			const [s, c, n] = rParts(ctx, !isText && (tag & 128) !== 0);
			const lam = uint(d);
			requireRun(lam >= 1, "Invalid entry lamport");
			const eid = `${s}:${c}:${n}`;
			const st: Stamp = [lam, s, c];
			if (isText) {
				requireRun((tag & 128) !== 0, "Expected deleted marked text");
				const value = text(d);
				const m = tag & 32 ? rMarks(ctx) : emptyMarks;
				push(eid, after, st, { value, deleted: true, marks: m });
			} else {
				const write = tag & 64 ? rStamp(ctx) : st;
				const el = isTuple ? l?.elements?.[idx] : l?.element;
				const child = tag & 32 ? rChild(el, [write[0], s, c, n]) : undefined;
				const value = child ? projected(child) : rLeaf(ctx);
				push(eid, after, st, { write, child, value });
			}
			prev = eid;
			idx++;
		}
	}
	if (!partial) finalizeFreshSequence(ctx.model, node);
}

function readNode(
	ctx: RCtx,
	expected: PulseLayout | undefined,
	parentTx?: Tx,
	depth = 0,
): { node: CoreNode; partial: boolean } {
	requireRun(depth <= 64 && ctx.d.pos < ctx.d.arr.length, "Invalid state node");
	charge(ctx.budget, 48);
	const h = ctx.d.arr[ctx.d.pos++]!;
	const kind = KINDS[h & 3];
	requireRun(kind !== undefined, "Invalid node kind");
	const partial = (h & 4) !== 0;
	let s: number, c: number, n: number, lam: number;
	if (h & 8) {
		requireRun(!partial && parentTx !== undefined, "Invalid NODE_NEXT_ID");
		[lam, s, c] = parentTx;
		n = parentTx[3] + 1;
	} else {
		[s, c, n] = rParts(ctx);
		lam = partial ? 1 : uint(ctx.d);
		requireRun(lam >= 1, "Invalid node lamport");
	}
	const layout = h & 32 ? rLayout(ctx) : expected;
	const wire = h & 16 ? rLayout(ctx) : layout;
	if (h & 16)
		requireRun(kind === "object" && validWireLayout(wire), "Invalid wire");
	const init: Stamp = [lam, s, c];
	const node = new CoreNode(
		`${s}:${c}:${n}`,
		kind,
		kind === "object" ? {} : [],
		layout,
		init,
		wire,
	);
	if (kind === "object")
		readObjectBody(ctx, node, partial, [lam, s, c, n], depth);
	else readSeqBody(ctx, node, partial, depth);
	return { node, partial };
}

function syncSeqVisible(model: CoreModel, node: CoreNode): void {
	if (node.kind === "text") {
		node.visible.length = node.data.length = 0;
		for (const e of node.order)
			if (!e.deleted) {
				node.visible.push(e);
				node.data.push(e.value);
			}
	}
	model.syncSequence(node);
}
function finalizeFreshSequence(model: CoreModel, node: CoreNode): void {
	for (const entry of node.order) {
		node.entries.set(entry.id, entry);
		if (entry.after) {
			const parent = node.entries.get(entry.after);
			requireRun(parent !== undefined, "Missing sequence anchor in state");
			parent.children.push(entry);
		} else node.heads.push(entry);
		if (entry.child) {
			entry.child.parent = node;
			entry.child.parentKey = entry.id;
		}
		if (entry.marks !== emptyMarks && entry.marks.has(RT_NODE))
			trackRichTextAnchor(node, entry);
		if (entry.origin) {
			const prior = node.moves.get(entry.origin);
			if (!prior || entryBefore(entry, prior))
				node.setMove(entry.origin, entry);
		}
	}
	syncSeqVisible(model, node);
}

function indexSubtree(model: CoreModel, node: CoreNode): void {
	model.index.set(node.id, node);
	if (node.kind === "object")
		for (const c of node.children.values()) indexSubtree(model, c);
	else if (node.kind === "array")
		for (const e of node.order) if (e.child) indexSubtree(model, e.child);
}
function insertRga(node: CoreNode, entry: CoreEntry): void {
	const sibs = entry.after
		? node.entries.get(entry.after)!.children
		: node.heads;
	let i = 0;
	while (i < sibs.length && entryBefore(sibs[i]!, entry)) i++;
	sibs.splice(i, 0, entry);
	node.entries.set(entry.id, entry);
}
function rebuildSeq(model: CoreModel, node: CoreNode): void {
	node.order.length = 0;
	const stack: { list: CoreEntry[]; idx: number }[] = [
		{ list: node.heads, idx: 0 },
	];
	while (stack.length) {
		const top = stack[stack.length - 1]!;
		if (top.idx >= top.list.length) {
			stack.pop();
			continue;
		}
		const e = top.list[top.idx++]!;
		node.order.push(e);
		if (e.children.length) stack.push({ list: e.children, idx: 0 });
	}
	syncSeqVisible(model, node);
}
function adoptSubtree(model: CoreModel, src: CoreNode): CoreNode {
	const cur = model.index.get(src.id);
	if (cur) {
		joinNode(model, cur, src);
		return cur;
	}
	indexSubtree(model, src);
	return src;
}
function mergeValue(
	model: CoreModel,
	dst: CoreNode,
	e: CoreEntry,
	w: Stamp,
	child: CoreNode | undefined,
	val: unknown,
): boolean {
	if (newer(w, e.write)) {
		e.write = w;
		if (e.deleted) return false;
		if (child) {
			const c = adoptSubtree(model, child);
			e.child = c;
			e.value = projected(c);
			model.adoptNode(dst, e.id, c);
		} else {
			e.child = undefined;
			e.value = val;
		}
		return true;
	}
	if (sameStamp(w, e.write) && !e.deleted && child && e.child?.id === child.id)
		joinNode(model, e.child, child);
	return false;
}
/** `from` is the schema version of the state, for its root. */
function joinObject(
	model: CoreModel,
	dst: CoreNode,
	src: CoreNode,
	from: number,
): void {
	let treeTouched = false;
	for (const [key, child] of src.children) {
		if (src.stamps.has(key) || Object.hasOwn(src.data, key)) continue;
		const cur = dst.child(key);
		if (cur?.id === child.id) joinNode(model, cur, child);
	}
	for (const key of new Set([...Object.keys(src.data), ...src.stamps.keys()])) {
		const st = src.stamps.get(key) ?? src.initialStamp;
		const dstSt = dst.stamps.get(key);
		const hasVal = Object.hasOwn(src.data, key);
		const child = src.child(key);
		const ahead = model.ahead(dst, key, from);
		const wins = ahead
			? ahead > 0
			: dst === model.root && key === "version"
				? hasVal &&
					!child &&
					((src.data[key] as number) > ((dst.data.version as number) ?? 0) ||
						(src.data[key] === dst.data.version &&
							newer(st, dstSt ?? dst.initialStamp)))
				: dstSt === undefined
					? !Object.hasOwn(dst.data, key) || newer(st, dst.initialStamp)
					: newer(st, dstSt);
		if (wins) {
			const old = dst.data[key];
			dst.stamps.set(key, st);
			dst.removeChild(key);
			if (!hasVal) delete dst.data[key];
			else if (child) {
				const c = adoptSubtree(model, child);
				dst.data[key] = projected(c);
				model.adoptNode(dst, key, c);
			} else {
				if (dst.layout?.counter)
					model.addToCounter(dst, (src.data[key] as number) - (old ?? 0));
				dst.data[key] = src.data[key];
			}
			if (dst.layout?.tree || dst.layout?.treeRole === "node")
				treeTouched = true;
		} else if (
			child &&
			sameStamp(st, dstSt ?? dst.initialStamp) &&
			dst.child(key)?.id === child.id
		)
			joinNode(model, dst.child(key)!, child);
	}
	if (treeTouched) (dst.layout?.tree ? dst : dst.parent)?.resetTreeCache();
}
function joinNode(
	model: CoreModel,
	dst: CoreNode,
	src: CoreNode,
	from = 0,
): void {
	if (dst.kind === "object") {
		joinObject(model, dst, src, from);
		return;
	}
	if (!src.order.length) return;
	let dirty = false;
	const pending: CoreEntry[] = [];
	const mergeMarks = (entry: CoreEntry, marks: Marks) => {
		if (entry.marks === emptyMarks) entry.marks = new Map();
		let hasNode = false,
			changed = false;
		for (const [k, m] of marks) {
			const prev = entry.marks.get(k);
			if (!prev || newer(m.stamp, prev.stamp)) {
				entry.marks.set(k, m);
				if (k === RT_NODE) hasNode = true;
				changed = dirty = true;
			}
		}
		// An anchor's marks say which structural nodes are live.
		if (hasNode) trackRichTextAnchor(dst, entry);
		else if (changed && isRichTextNode(entry)) invalidateRichTextStructure(dst);
	};
	for (const item of src.order) {
		const cur = dst.entries.get(item.id);
		if (cur) {
			if (item.deleted) {
				if (item.deletedBy && !cur.deletedBy) cur.deletedBy = item.deletedBy;
				if (!cur.deleted) {
					if (isRichTextNode(cur)) invalidateRichTextStructure(dst);
					cur.deleted = true;
					if (dst.kind !== "text") cur.child = undefined;
					dirty = true;
				}
			} else if (item.write[0] > 0 && !item.origin && !cur.deleted) {
				if (mergeValue(model, dst, cur, item.write, item.child, item.value))
					dirty = true;
			} else if (item.stamp[0] === 0 && item.child && !cur.deleted) {
				if (cur.child?.id === item.child.id)
					joinNode(model, cur.child, item.child);
			}
			if (item.marks !== emptyMarks) mergeMarks(cur, item.marks);
			continue;
		}
		if (item.stamp[0] === 0) continue;
		const child =
			item.child && !item.deleted ? adoptSubtree(model, item.child) : undefined;
		const value = child ? projected(child) : item.value;
		const entry: CoreEntry = { ...item, value, child, children: [] };
		if (child) model.adoptNode(dst, entry.id, child);
		if (entry.marks !== emptyMarks && entry.marks.has(RT_NODE))
			trackRichTextAnchor(dst, entry);
		if (entry.origin) {
			const prior = dst.moves.get(entry.origin);
			if (!prior || entryBefore(entry, prior)) dst.setMove(entry.origin, entry);
		}
		if (!entry.after || dst.entries.has(entry.after)) insertRga(dst, entry);
		else pending.push(entry);
		dirty = true;
	}
	while (pending.length) {
		let progress = false;
		for (let i = 0; i < pending.length;) {
			if (dst.entries.has(pending[i]!.after)) {
				insertRga(dst, pending.splice(i, 1)[0]!);
				progress = true;
			} else i++;
		}
		requireRun(progress, "Missing sequence anchor in state");
	}
	if (dirty) rebuildSeq(model, dst);
}

export function applyDecodedState(model: CoreModel, dec: DecodedStateV7): void {
	model.lamport = Math.max(model.lamport, dec.lamport);
	if (model.chosenActor) {
		const c = clockAt(dec.vv, model.chosenActor);
		if (c) model.nextClock = Math.max(model.nextClock, c);
	}
	for (const [sid, clock] of dec.vv)
		model.stateCoverage.set(
			sid,
			Math.max(model.stateCoverage.get(sid) ?? 0, clock),
		);
	if (!dec.root || !dec.rootStamp) return;
	const cur = model.getRootState();
	const wins =
		!cur.root ||
		dec.rootGeneration > cur.generation ||
		(dec.rootGeneration === cur.generation && newer(dec.rootStamp, cur.stamp));
	if (cur.root?.id === dec.root.id)
		joinNode(model, cur.root, dec.root, dec.rootSchemaVersion);
	else if (wins) {
		if (dec.rootPartial)
			throw new PulseError(
				"HISTORY_UNAVAILABLE",
				"Partial state cannot replace a different root",
			);
		model.setRootState(
			adoptSubtree(model, dec.root),
			dec.rootStamp,
			dec.rootGeneration,
			dec.rootSchemaVersion,
		);
	}
	if (model.maxVersion > 1 && model.root) {
		const ver = model.root.data.version as number;
		if (ver !== model.getRootState().schemaVersion)
			model.retypeRoot(
				ver,
				new Set([...Object.keys(dec.root.data), ...dec.root.stamps.keys()]),
			);
	}
}

function encodeSection(model: CoreModel, since: ClockMap | undefined) {
	const rs = model.getRootState();
	const body = createEncoder(512);
	const ctx: WCtx = { e: body, model, actors: [], idx: new Map() };
	let hasRoot = false;
	if (rs.root && rs.stamp) {
		const exp =
			rs.schemaVersion > 0 && model.maxVersion > 1
				? model.rootLayoutAt(rs.schemaVersion)
				: model.compiled?.root;
		if (writeNode(ctx, rs.root, exp, since)) {
			hasRoot = true;
			actorOf(ctx, rs.stamp[1]);
		}
	}
	const out = createEncoder(body.pos + 64);
	writeVarUint(out, ctx.actors.length);
	for (const sid of ctx.actors) writeVarUint(out, sid);
	if (hasRoot && rs.stamp) {
		writeVarUint(out, rs.generation);
		wStamp({ ...ctx, e: out }, rs.stamp);
		writeVarUint(out, rs.schemaVersion);
		writeUint8Array(out, body.buffer.subarray(0, body.pos));
	}
	return { bytes: toUint8Array(out), hasRoot };
}
function decodeSection(
	slice: Uint8Array,
	hasRoot: boolean,
	model: CoreModel,
	budget: StateBudget,
) {
	let root: CoreNode | undefined;
	let rootPartial = false;
	let rootGeneration = 0;
	let rootStamp: Stamp | undefined;
	let rootSchemaVersion = 0;
	if (slice.length > 0) {
		const sd = createDecoder(slice);
		const n = uint(sd);
		requireRun(
			n <= MAX_VECTOR_ENTRIES && n <= sd.arr.length - sd.pos,
			"Invalid state actor table",
		);
		const actors: number[] = new Array(n);
		for (let i = 0; i < n; i++) {
			const sid = uint(sd);
			requireRun(sid >= 65536, "Invalid state actor");
			actors[i] = sid;
		}
		if (hasRoot) {
			const ctx: RCtx = { d: sd, model, actors, budget };
			rootGeneration = uint(sd);
			rootStamp = rStamp(ctx);
			rootSchemaVersion = uint(sd);
			if (rootSchemaVersion > model.maxVersion)
				throw new PulseError(
					"INCOMPATIBLE_DOCUMENT",
					"Newer migration version",
				);
			const exp =
				rootSchemaVersion > 0 && model.maxVersion > 1
					? model.rootLayoutAt(rootSchemaVersion)
					: model.compiled?.root;
			({ node: root, partial: rootPartial } = readNode(ctx, exp));
			requireRun(root.kind === "object", "State root must be an object");
			if (!rootPartial) model.validateRoot(root.data);
		}
		requireRun(sd.pos === slice.length, "Trailing state section bytes");
	}
	return { root, rootPartial, rootGeneration, rootStamp, rootSchemaVersion };
}
export function cloneModelState(src: CoreModel, dst: CoreModel): void {
	dst.lamport = src.lamport;
	dst.nextClock = src.nextClock;
	dst.restoreSource = src.restoreSource;
	for (const [sid, c] of src.stateCoverage) dst.stateCoverage.set(sid, c);
	for (const tx of src.deadTxs) dst.deadTxs.add(tx);
	if (!src.root) return;
	const { bytes, hasRoot } = encodeSection(src, undefined);
	const sec = decodeSection(bytes, hasRoot, dst, { remaining: Infinity });
	if (sec.root && sec.rootStamp)
		dst.setRootState(
			adoptSubtree(dst, sec.root),
			sec.rootStamp,
			sec.rootGeneration,
			sec.rootSchemaVersion,
		);
}

function wHead(e: Encoder, flags: number, docId: string): void {
	writeVarUint(e, STATE_V7_VERSION);
	writeVarUint(e, OPERATIONS_VERSION);
	writeUint8(e, flags);
	writeVarString(e, docId);
}
export function encodeStateV7Frames(
	model: CoreModel,
	log: PatchLog,
	since: PulseVersionVector = [],
): Uint8Array[] {
	const vv = log.vector;
	const baseVV = since.length ? intersect(vv, since) : [];
	const wU = (x: number) => writeVarUint(e, x);
	const { bytes: stateBytes, hasRoot } = encodeSection(
		model,
		baseVV.length ? new Map(baseVV) : undefined,
	);
	const missing = log.borrowMissingHistory();
	const historyRows = log.borrowHistoryRows(baseVV);
	const flags =
		(baseVV.length ? 1 : 0) |
		(historyRows.length ? 2 : 0) |
		(missing.length ? 4 : 0) |
		(hasRoot ? 8 : 0);
	const e = createEncoder(stateBytes.length + 128);
	wHead(e, flags, log.docId);
	writeVector(e, vv);
	if (flags & 1) writeVector(e, baseVV);
	wU(model.lamport);
	writeVarUint8Array(e, stateBytes);
	if (flags & 4) {
		wU(missing.length);
		for (const m of missing) {
			wU(m[0]);
			wU(m[1]);
			wU(m[2] - m[1]);
		}
	}
	if (flags & 2) writeBatchBody(e, historyRows);
	const full = toUint8Array(e);
	if (full.length <= MAX_FRAME_BYTES) return [full];
	if (full.length > MAX_LOG_BYTES)
		throw new PulseError("LIMIT_EXCEEDED", "State exceeds maximum size");
	const count = Math.ceil(full.length / CHUNK_PAYLOAD);
	if (count > MAX_CHUNKS)
		throw new PulseError("LIMIT_EXCEEDED", "Too many state chunks");
	// Random, so that two senders' transfers never share an ID.
	const tid = crypto.getRandomValues(new Uint32Array(1))[0]! + 1;
	const digest = fingerprintBytes(full);
	const chunks: Uint8Array[] = [];
	for (let i = 0; i < count; i++) {
		const slice = full.subarray(i * CHUNK_PAYLOAD, (i + 1) * CHUNK_PAYLOAD);
		const ce = createEncoder(slice.length + 96);
		wHead(ce, 128, log.docId);
		for (const v of [tid, i, count, full.length]) writeVarUint(ce, v);
		writeVarString(ce, digest);
		writeVarUint8Array(ce, slice);
		chunks.push(toUint8Array(ce));
	}
	return chunks;
}

type ChunkBuf = {
	tid: number;
	total: number;
	digest: string;
	parts: (Uint8Array | undefined)[];
	got: number;
	held: number;
};
export class StateChunkAssembler {
	private active: ChunkBuf | undefined;
	feed(
		bytes: Uint8Array,
		docId: string,
		budget: number,
	): Uint8Array | undefined {
		try {
			if (bytes.length > MAX_FRAME_BYTES)
				throw new PulseError("LIMIT_EXCEEDED", "State chunk exceeds 8 MiB");
			const d = createDecoder(bytes);
			const headOk =
				uint(d) === 7 &&
				uint(d) === OPERATIONS_VERSION &&
				d.pos < bytes.length &&
				d.arr[d.pos++] === 128;
			requireRun(headOk, "Invalid state chunk");
			const fDoc = text(d);
			validateDocId(fDoc);
			requireRun(fDoc === docId, "Wrong document in state chunk");
			const tid = uint(d),
				idx = uint(d),
				count = uint(d),
				total = uint(d),
				digest = text(d);
			const hOk =
				tid >= 1 &&
				count >= 2 &&
				count <= MAX_CHUNKS &&
				idx < count &&
				total > MAX_FRAME_BYTES;
			requireRun(hOk, "Invalid chunk header");
			if (total > MAX_LOG_BYTES || total > budget)
				throw new PulseError("LIMIT_EXCEEDED", "Chunked state exceeds budget");
			const len = uint(d);
			requireRun(
				len >= 1 && d.pos + len === bytes.length,
				"Invalid chunk bytes",
			);
			let a = this.active;
			if (!a || a.tid !== tid) {
				const parts = new Array(count);
				a = this.active = { tid, total, digest, parts, got: 0, held: 0 };
			} else
				requireRun(
					a.parts.length === count && a.total === total && a.digest === digest,
					"Inconsistent chunk",
				);
			if (!a.parts[idx]) {
				requireRun(a.held + len <= a.total, "Chunks exceed their total");
				a.parts[idx] = bytes.slice(d.pos);
				a.held += len;
				a.got++;
			}
			if (a.got < a.parts.length) return undefined;
			this.active = undefined;
			requireRun(a.held === a.total, "Chunk total");
			const out = new Uint8Array(a.total);
			let off = 0;
			for (const p of a.parts) {
				out.set(p!, off);
				off += p!.length;
			}
			requireRun(fingerprintBytes(out) === a.digest, "Chunk digest");
			return out;
		} catch (cause) {
			this.active = undefined;
			if (cause instanceof PulseError) throw cause;
			throw new PulseError("INVALID_MESSAGE", "Invalid state chunk", { cause });
		}
	}
}

export const isStateChunkFrame = (b: Uint8Array) =>
	b.length >= 3 &&
	b[0] === STATE_V7_VERSION &&
	b[1] === OPERATIONS_VERSION &&
	b[2] === 128;

export function decodeStateV7Frame(
	bytes: Uint8Array,
	model: CoreModel,
): DecodedStateV7 {
	try {
		if (bytes.length > MAX_LOG_BYTES)
			throw new PulseError("LIMIT_EXCEEDED", "State exceeds 64 MiB");
		const d = createDecoder(bytes);
		requireRun(
			uint(d) === STATE_V7_VERSION && uint(d) === OPERATIONS_VERSION,
			"Unsupported state version",
		);
		requireRun(d.pos < bytes.length, "Truncated state flags");
		const flags = d.arr[d.pos++]!;
		requireRun((flags & ~15) === 0, "Invalid state flags");
		const docId = text(d);
		validateDocId(docId);
		requireRun(docId === model.docId, "Wrong state document");
		const vv = vector(d);
		const baseVV = flags & 1 ? vector(d) : [];
		const lamport = uint(d);
		const stateLen = uint(d);
		requireRun(stateLen <= d.arr.length - d.pos, "Truncated state section");
		const slice = d.arr.subarray(d.pos, (d.pos += stateLen));
		// An allocation guard only: the log charges the state's bytes.
		const budget: StateBudget = { remaining: 8 * MAX_LOG_BYTES };
		const sec = decodeSection(slice, (flags & 8) !== 0, model, budget);
		const missingHistory: [number, number, number][] = [];
		if (flags & 4) {
			const n = uint(d);
			requireRun(n <= d.arr.length - d.pos, "Invalid missing history");
			for (let i = 0; i < n; i++) {
				const sid = uint(d),
					lo = uint(d),
					len = uint(d);
				requireRun(
					sid >= 65536 && lo >= 1 && len >= 1 && Number.isSafeInteger(lo + len),
					"Invalid missing",
				);
				missingHistory.push([sid, lo, lo + len]);
			}
		}
		const historyRows = flags & 2 ? readBatchBody(d, docId, MAX_LOG_ROWS) : [];
		requireRun(d.pos === bytes.length, "Trailing state frame bytes");
		return {
			docId,
			vv,
			baseVV,
			lamport,
			...sec,
			missingHistory,
			historyRows,
			stateBytes: slice.length,
		};
	} catch (cause) {
		if (cause instanceof PulseError) throw cause;
		throw new PulseError("INVALID_MESSAGE", "Cannot decode state frame", {
			cause,
		});
	}
}
