import {
	clipState,
	sameStateHeader,
	stateLastRow,
	type StateDelta,
} from "./stateDeltas.js";
import {
	decodeCorePatch,
	GAP_OPERATIONS,
	isGap,
	lastValueOf,
	lastValueOfPatch,
	type LastValue,
} from "../core/operations.js";
import {
	rowOperations,
	rowDependencies,
	runOperationSize,
	scalarEntryOf,
	scalarRunOf,
	sameRunDependencies,
} from "./scalarRuns.js";
import type { PulsePatchRow } from "../connection/PulsePatch.js";
import { ScalarPatch, type CorePatch as Patch } from "../core/operations.js";
import {
	MAX_VECTOR_ENTRIES,
	mergeVectors,
	validateVector,
	type PulseVersionVector,
} from "../connection/PulseVersionVector.js";
import { PulseError } from "./errors.js";
import { MAX_PATCH_BYTES } from "./chunkRows.js";

export const MAX_LOG_ROWS = 100_000;
export const MAX_LOG_BYTES = 64 * 1024 * 1024;
const key = (row: PulsePatchRow) => `${row.sid}:${row.clock}`;
const end = (row: PulsePatchRow) => row.clock + row.span;
function same(a: PulsePatchRow, b: PulsePatchRow): boolean {
	if (a.span !== b.span || a.dependencies.length !== b.dependencies.length)
		return false;
	for (let i = 0; i < a.dependencies.length; i++) {
		const left = a.dependencies[i]!,
			right = b.dependencies[i]!;
		if (left[0] !== right[0] || left[1] !== right[1]) return false;
	}
	const left = a.operations,
		right = b.operations;
	if (left.length !== right.length) return false;
	for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) return false;
	return true;
}
type ToWire = (
	docId: string,
	patch: Patch,
	dependencies: PulseVersionVector,
) => PulsePatchRow;
type ByteBudget = { metadata: number; encoded: number };

/** One shared accessor, rather than a getter closure allocated for every edit. */
class LocalPatchRow implements PulsePatchRow {
	private cached: Uint8Array | undefined;
	readonly nativePatch: ScalarPatch | undefined;
	readonly scalarPatch: ScalarPatch | undefined;
	/** Set when the row is one last-value write, which a later one replaces. */
	readonly last: LastValue | undefined;
	/** Decided once at ingest (Rule 2): kept in envelope 7 history section. */
	readonly history: boolean;
	private patch: Patch | undefined;
	private encode: ToWire | undefined;
	encodedBytes = 0;
	committed = false;
	constructor(
		public docId: string,
		public sid: number,
		public clock: number,
		public span: number,
		public dependencies: PulseVersionVector,
		patch: Patch,
		encode: ToWire,
		private readonly budget: ByteBudget,
		history = false,
	) {
		this.patch = patch;
		this.last = lastValueOfPatch(patch);
		this.history = history;
		this.scalarPatch = patch instanceof ScalarPatch ? patch : undefined;
		// The scalar transports rebuild history rows: a last-value write is not one.
		this.nativePatch =
			patch instanceof ScalarPatch && !this.last ? patch : undefined;
		this.encode = encode;
	}
	get operations(): Uint8Array {
		if (this.cached) return this.cached;
		const bytes = new Uint8Array(
			this.encode!(this.docId, this.patch!, this.dependencies).operations,
		);
		if (!bytes.length || bytes.length > MAX_PATCH_BYTES)
			throw new PulseError("LIMIT_EXCEEDED", "Invalid encoded patch size");
		if (
			this.budget.metadata + this.budget.encoded + bytes.length >
			MAX_LOG_BYTES
		)
			throw new PulseError("LIMIT_EXCEEDED", "Document history limit exceeded");
		this.encodedBytes = bytes.length;
		if (this.committed) this.budget.encoded += bytes.length;
		this.cached = bytes;
		this.patch = undefined;
		this.encode = undefined;
		return bytes;
	}
}

/** A row without operations, covering sequence numbers of replaced writes. */
export function isGapRow(row: PulsePatchRow): boolean {
	return (
		!(row instanceof LocalPatchRow) &&
		!scalarEntryOf(row) &&
		isGap(row.operations)
	);
}
export function gapRow(
	docId: string,
	sid: number,
	clock: number,
	span: number,
): PulsePatchRow {
	return {
		docId,
		sid,
		clock,
		span,
		dependencies: clock > 1 ? [[sid, clock]] : [],
		operations: GAP_OPERATIONS,
	};
}
const lastOf = (row: PulsePatchRow): LastValue | undefined => {
	if (row instanceof LocalPatchRow) return row.last;
	const entry = scalarEntryOf(row);
	if (entry)
		return entry.run.last
			? {
					schema: entry.run.schema,
					lamport: entry.run.lamport + entry.offset,
					target: entry.run.target,
					field: entry.run.field,
				}
			: undefined;
	return lastValueOf(row.operations);
};
const opBytes = (row: PulsePatchRow): number => {
	if (row instanceof LocalPatchRow) return 0;
	const e = scalarEntryOf(row);
	return e
		? runOperationSize(
				e.run,
				e.offset,
				e.run.spans[e.offset * 2 + 1]! - e.run.spans[e.offset * 2]!,
			)
		: row.operations.length;
};
/** Journal bytes charged for a row, besides the bytes a local row encodes later. */
const cost = (row: PulsePatchRow): number =>
	opBytes(row) + row.dependencies.length * 16 + row.docId.length * 2 + 40;
function sameOperations(a: PulsePatchRow, b: PulsePatchRow): boolean {
	const left = a.operations,
		right = b.operations;
	if (left.length !== right.length) return false;
	for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) return false;
	return true;
}
export function clockAt(vector: PulseVersionVector, sid: number): number {
	let lo = 0,
		hi = vector.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (vector[mid]![0] < sid) lo = mid + 1;
		else hi = mid;
	}
	return vector[lo]?.[0] === sid ? vector[lo]![1] : 0;
}
/** Existing snapshots are never mutated: locally retained patches can share them. */
function advance(
	vector: PulseVersionVector,
	sid: number,
	clock: number,
): PulseVersionVector {
	let lo = 0,
		hi = vector.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (vector[mid]![0] < sid) lo = mid + 1;
		else hi = mid;
	}
	const next = vector.slice();
	if (vector[lo]?.[0] === sid) next[lo] = [sid, Math.max(clock, next[lo]![1])];
	else {
		if (vector.length >= MAX_VECTOR_ENTRIES)
			throw new PulseError("INVALID_MESSAGE", "Invalid version vector");
		next.splice(lo, 0, [sid, clock]);
	}
	return next;
}
function covers(
	clocks: ReadonlyMap<number, number>,
	required: PulseVersionVector,
): boolean {
	for (const [sid, clock] of required)
		if ((clocks.get(sid) ?? 0) < clock) return false;
	return true;
}
function copyRow(
	row: PulsePatchRow,
	lazy = false,
	owned = false,
): PulsePatchRow {
	if (owned && scalarEntryOf(row)) return row;
	const dependencies = row.dependencies.map(
		([sid, clock]): [number, number] => [sid, clock],
	);
	return lazy
		? {
				docId: row.docId,
				sid: row.sid,
				clock: row.clock,
				span: row.span,
				dependencies,
				get operations() {
					return new Uint8Array(row.operations);
				},
			}
		: {
				docId: row.docId,
				sid: row.sid,
				clock: row.clock,
				span: row.span,
				dependencies,
				operations: new Uint8Array(row.operations),
			};
}
function lowerBound(rows: PulsePatchRow[], clock: number): number {
	if (rows.length && rows[rows.length - 1]!.clock < clock) return rows.length;
	let lo = 0;
	let hi = rows.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (rows[mid]!.clock < clock) lo = mid + 1;
		else hi = mid;
	}
	return lo;
}

function rowAt(rows: PulsePatchRow[] | undefined, clock: number) {
	if (!rows) return;
	const row = rows[lowerBound(rows, clock)];
	return row?.clock === clock ? row : undefined;
}
function insertRow(actors: Map<number, PulsePatchRow[]>, row: PulsePatchRow) {
	const actor = actors.get(row.sid);
	if (!actor) actors.set(row.sid, [row]);
	else if (!actor.length || actor[actor.length - 1]!.clock < row.clock)
		actor.push(row);
	else actor.splice(lowerBound(actor, row.clock), 0, row);
}

/** Immutable actor sequences with causal dependencies and contiguous frontiers. */
export class PatchLog {
	private rowCount = 0;
	private readonly byActor = new Map<number, PulsePatchRow[]>();
	private readonly pending = new Map<string, PulsePatchRow>();
	/** The row that holds each register without history: target, then field. */
	private readonly registers = new Map<
		string,
		Map<string | number, { sid: number; clock: number; lamport: number }>
	>();
	private frontier: PulseVersionVector = [];
	private readonly summaries: StateDelta[] = [];
	private readonly statesByActor = new Map<number, StateDelta[]>();
	/** Exclusive clocks covered by envelope 7 state snapshots (without requiring rows). */
	private readonly stateCoverage = new Map<number, number>();
	/** Uncovered versioned-history intervals propagated from envelope 3 / 7. */
	private readonly missingHistory = new Map<number, [number, number][]>();
	/** Remote rows classified as versioned/text history at ingest (Rule 2). */
	private readonly historyRows = new WeakSet<PulsePatchRow>();
	/** Bytes charged for the model a state brought: replaced, never added up. */
	private stateCharge = 0;
	private readonly nativeTails = new Map<
		number,
		{ first: LocalPatchRow; last: LocalPatchRow; external: PulseVersionVector }
	>();
	private historyCache: { count: number; vv: PulseVersionVector } | undefined;
	private readonly budget: ByteBudget = { metadata: 0, encoded: 0 };
	constructor(public readonly docId: string) {}
	get vector(): PulseVersionVector {
		return this.frontier.map(([sid, time]) => [sid, time]);
	}
	get size(): number {
		return this.rowCount;
	}
	get pendingCount(): number {
		return this.pending.size;
	}
	get usedBytes(): number {
		return this.budget.metadata + this.budget.encoded;
	}
	get hasStateCoverage(): boolean {
		return this.stateCoverage.size > 0;
	}
	isBelowFrontier(sid: number, clock: number): boolean {
		return clock < clockAt(this.frontier, sid);
	}
	markHistory(row: PulsePatchRow): void {
		if (!(row instanceof LocalPatchRow)) this.historyRows.add(row);
	}
	isHistoryRow(row: PulsePatchRow): boolean {
		return row instanceof LocalPatchRow
			? row.history
			: this.historyRows.has(row);
	}

	/** Returns only newly causally available rows, in application order. */
	append(
		incoming: readonly PulsePatchRow[],
		beforeCommit?: (ready: PulsePatchRow[]) => void,
	): PulsePatchRow[] {
		return this.insert(incoming, beforeCommit, false);
	}

	/** Takes ownership of an internal patch; wire output remains isolated. */
	appendPatch(
		patch: Patch,
		toWire: ToWire,
		beforeCommit?: (ready: PulsePatchRow[]) => void,
	): PulsePatchRow[] {
		return this.appendNative(patch, toWire, beforeCommit, false);
	}

	/**
	 * Internal runtime path. Returned rows and dependency snapshots are borrowed
	 * from the journal and must not be mutated or exposed to application code.
	 * The public appendPatch API continues returning independent metadata/bytes.
	 */
	appendLocalPatch(
		patch: Patch,
		toWire: ToWire,
		beforeCommit?: (ready: PulsePatchRow[]) => void,
		history = false,
	): PulsePatchRow[] {
		return this.appendNative(patch, toWire, beforeCommit, true, history);
	}

	/** Only the decoder may transfer owned rows. Returned rows are borrowed. */
	appendRemoteRows(
		incoming: readonly PulsePatchRow[],
		beforeCommit?: (ready: PulsePatchRow[]) => void,
		owned = false,
	): PulsePatchRow[] {
		for (const row of incoming) this.assertStateHistory(row);
		incoming = this.known(incoming);
		if (!this.pending.size) {
			const ready =
				incoming.length === 1
					? this.appendSingleRemote(incoming[0]!, beforeCommit, owned)
					: incoming.length > 1
						? this.appendActorBatch(incoming, beforeCommit, owned)
						: undefined;
			if (ready !== undefined) return ready;
		}
		return this.insert(incoming, beforeCommit, false, undefined, {
			borrowed: true,
			owned,
		});
	}

	/** Ascending actor history can be checked once without building a work queue. */
	private appendActorBatch(
		incoming: readonly PulsePatchRow[],
		beforeCommit: ((ready: PulsePatchRow[]) => void) | undefined,
		owned: boolean,
	): PulsePatchRow[] | undefined {
		const sid = incoming[0]!.sid;
		for (let i = 1; i < incoming.length; i++) {
			const row = incoming[i]!;
			if (row.sid !== sid || row.clock <= incoming[i - 1]!.clock)
				return undefined;
		}
		const actor = this.byActor.get(sid),
			previous = actor?.[actor.length - 1];
		let nextClock = clockAt(this.frontier, sid) || 1;
		let bytes = this.budget.metadata;
		const ready: PulsePatchRow[] = [];
		for (const row of incoming) {
			const length = rowOperations(row).length;
			const deps = rowDependencies(row);
			if (length > MAX_PATCH_BYTES)
				throw new PulseError("LIMIT_EXCEEDED", "Patch payload exceeds 1 MiB");
			validateVector(deps);
			if (
				row.docId !== this.docId ||
				row.sid < 65536 ||
				!Number.isSafeInteger(row.sid) ||
				row.clock < 1 ||
				!Number.isSafeInteger(row.clock) ||
				row.span < 1 ||
				!Number.isSafeInteger(end(row)) ||
				!length
			)
				throw new PulseError("INVALID_MESSAGE", "Invalid patch segment");
			const predecessor = clockAt(deps, sid);
			if (predecessor > row.clock)
				throw new PulseError("INVALID_MESSAGE", "Invalid predecessor");
			const existing = this.find(row.sid, row.clock);
			if (existing) {
				if (!same(existing, row))
					throw new PulseError(
						"CONFLICT",
						"Conflicting segment for the same operation ID",
					);
				continue;
			}
			if (row.clock !== nextClock) return undefined;
			if (nextClock > 1 && predecessor < nextClock)
				throw new PulseError("CONFLICT", "Actor history fork");
			for (const [actorId, clock] of deps) {
				const have =
					actorId === sid && (previous || ready.length)
						? nextClock
						: clockAt(this.frontier, actorId);
				if (have < clock) return undefined;
			}
			const copy = owned ? row : copyRow(row, false, true);
			ready.push(copy);
			bytes +=
				rowOperations(copy).length +
				rowDependencies(copy).length * 16 +
				copy.docId.length * 2 +
				40;
			nextClock = end(copy);
		}
		if (
			this.rowCount + ready.length > MAX_LOG_ROWS ||
			bytes + this.budget.encoded > MAX_LOG_BYTES
		)
			throw new PulseError("LIMIT_EXCEEDED", "Document history limit exceeded");
		const next = ready.length
			? advance(this.frontier, sid, nextClock)
			: this.frontier;
		if (beforeCommit) beforeCommit(ready);
		if (ready.length) {
			const history = actor ?? [];
			for (let i = 0; i < ready.length; i++) {
				this.rowCount++;
				history.push(ready[i]!);
			}
			if (!actor) this.byActor.set(sid, history);
		}
		this.frontier = next;
		this.budget.metadata = bytes;
		for (const row of ready) this.settle(row);
		return ready;
	}

	/** A contiguous delivery needs no staging maps or causal work queue. */
	private appendSingleRemote(
		row: PulsePatchRow,
		beforeCommit: ((ready: PulsePatchRow[]) => void) | undefined,
		owned: boolean,
	): PulsePatchRow[] | undefined {
		if (row.operations.length > MAX_PATCH_BYTES)
			throw new PulseError("LIMIT_EXCEEDED", "Patch payload exceeds 1 MiB");
		validateVector(row.dependencies);
		if (
			row.docId !== this.docId ||
			row.sid < 65536 ||
			!Number.isSafeInteger(row.sid) ||
			row.clock < 1 ||
			!Number.isSafeInteger(row.clock) ||
			row.span < 1 ||
			!Number.isSafeInteger(end(row)) ||
			!row.operations.length
		)
			throw new PulseError("INVALID_MESSAGE", "Invalid patch segment");
		const predecessor = clockAt(row.dependencies, row.sid);
		if (predecessor > row.clock)
			throw new PulseError("INVALID_MESSAGE", "Invalid predecessor");
		const existing = this.find(row.sid, row.clock);
		if (existing) {
			if (!same(existing, row))
				throw new PulseError(
					"CONFLICT",
					"Conflicting segment for the same operation ID",
				);
			if (beforeCommit) beforeCommit([]);
			return [];
		}
		const actor = this.byActor.get(row.sid);
		if (row.clock !== (clockAt(this.frontier, row.sid) || 1)) return undefined;
		if (row.clock > 1 && predecessor < row.clock)
			throw new PulseError("CONFLICT", "Actor history fork");
		for (const [sid, clock] of row.dependencies)
			if (clockAt(this.frontier, sid) < clock) return undefined;
		const bytes =
			this.budget.metadata +
			row.operations.length +
			row.dependencies.length * 16 +
			row.docId.length * 2 +
			40;
		if (
			this.rowCount + 1 > MAX_LOG_ROWS ||
			bytes + this.budget.encoded > MAX_LOG_BYTES
		)
			throw new PulseError("LIMIT_EXCEEDED", "Document history limit exceeded");
		const next = advance(this.frontier, row.sid, end(row));
		const copy = owned ? row : copyRow(row, false, true),
			ready = [copy];
		if (beforeCommit) beforeCommit(ready);
		this.rowCount++;
		if (actor) actor.push(copy);
		else this.byActor.set(row.sid, [copy]);
		this.frontier = next;
		this.budget.metadata = bytes;
		this.settle(copy);
		return ready;
	}

	private appendNative(
		patch: Patch,
		toWire: ToWire,
		beforeCommit: ((ready: PulsePatchRow[]) => void) | undefined,
		borrowed: boolean,
		history = false,
	): PulsePatchRow[] {
		const id = patch.getId();
		if (!id) return [];
		const row = new LocalPatchRow(
			this.docId,
			id.sid,
			id.time,
			patch.span(),
			borrowed ? this.frontier : this.vector,
			patch,
			toWire,
			this.budget,
			history,
		);
		let ready: PulsePatchRow[];
		// The general path settles the rows it makes applicable itself.
		const settle = !this.pending.size;
		if (settle) {
			const actor = this.byActor.get(row.sid);
			const previous = actor?.[actor.length - 1];
			if (
				row.sid < 65536 ||
				!Number.isSafeInteger(row.sid) ||
				row.clock < 1 ||
				!Number.isSafeInteger(row.clock) ||
				!Number.isSafeInteger(row.span) ||
				!Number.isSafeInteger(end(row)) ||
				row.span < 1
			)
				throw new PulseError("INVALID_MESSAGE", "Invalid patch segment");
			if (
				this.find(row.sid, row.clock) ||
				(previous && row.clock < end(previous))
			)
				throw new PulseError("CONFLICT", "Local patch ID already exists");
			if (row.clock !== (clockAt(this.frontier, row.sid) || 1))
				throw new PulseError(
					"INVALID_MESSAGE",
					"Local actor sequence must be contiguous",
				);
			const bytes =
				this.budget.metadata +
				row.dependencies.length * 16 +
				row.docId.length * 2 +
				40;
			if (
				this.rowCount + 1 > MAX_LOG_ROWS ||
				bytes + this.budget.encoded > MAX_LOG_BYTES
			)
				throw new PulseError(
					"LIMIT_EXCEEDED",
					"Document history limit exceeded",
				);
			const next = advance(this.frontier, row.sid, end(row));
			const available = [row];
			if (beforeCommit)
				beforeCommit(borrowed ? available : [copyRow(row, true)]);
			if (bytes + this.budget.encoded + row.encodedBytes > MAX_LOG_BYTES)
				throw new PulseError(
					"LIMIT_EXCEEDED",
					"Document history limit exceeded",
				);
			this.rowCount++;
			if (actor) actor.push(row);
			else this.byActor.set(row.sid, [row]);
			this.frontier = next;
			this.budget.metadata = bytes;
			ready = borrowed ? available : [copyRow(row, true)];
		} else
			ready = this.insert([row], beforeCommit, true, () => row.encodedBytes, {
				borrowed,
			});
		this.recordNativeTail(row);
		row.committed = true;
		this.budget.encoded += row.encodedBytes;
		if (settle) this.settle(row);
		return ready;
	}

	private insert(
		incoming: readonly PulsePatchRow[],
		beforeCommit: ((ready: PulsePatchRow[]) => void) | undefined,
		local: boolean,
		pendingBytes?: () => number,
		{
			borrowed = false,
			owned = false,
		}: { borrowed?: boolean; owned?: boolean } = {},
	): PulsePatchRow[] {
		const fresh: PulsePatchRow[] = [];
		const staged = new Map<string, PulsePatchRow>();
		const stagedActors = new Map<number, PulsePatchRow[]>();
		// Rows still waiting whose sequence numbers a new row declares replaced.
		const replaced = new Set<PulsePatchRow>();
		let bytes = this.budget.metadata;
		if (!local) incoming = this.known(incoming);
		for (const row of incoming) {
			this.assertStateHistory(row);
			if (!local && row.operations.length > MAX_PATCH_BYTES)
				throw new PulseError("LIMIT_EXCEEDED", "Patch payload exceeds 1 MiB");
			validateVector(row.dependencies);
			if (
				row.docId !== this.docId ||
				row.sid < 65536 ||
				!Number.isSafeInteger(row.sid) ||
				row.clock < 1 ||
				!Number.isSafeInteger(row.clock) ||
				row.span < 1 ||
				!Number.isSafeInteger(end(row)) ||
				(!local && !row.operations.length)
			)
				throw new PulseError("INVALID_MESSAGE", "Invalid patch segment");
			if (clockAt(row.dependencies, row.sid) > row.clock)
				throw new PulseError("INVALID_MESSAGE", "Invalid predecessor");
			const id = key(row);
			const existing = staged.get(id) ?? this.find(row.sid, row.clock);
			if (existing) {
				if (local)
					throw new PulseError("CONFLICT", "Local patch ID already exists");
				// A span is how much a peer has replaced since: only contents conflict.
				if (
					!isGapRow(existing) &&
					!isGapRow(row) &&
					!sameOperations(existing, row)
				)
					throw new PulseError(
						"CONFLICT",
						"Conflicting segment for the same operation ID",
					);
				// The longer span knows of more replaced writes: it takes the place.
				if (end(row) <= end(existing)) continue;
				replaced.add(existing);
			}
			let covered = false;
			for (const actorRows of [
				this.byActor.get(row.sid),
				stagedActors.get(row.sid),
			]) {
				if (!actorRows) continue;
				let i = lowerBound(actorRows, row.clock);
				const before = actorRows[i - 1];
				if (before && !replaced.has(before)) {
					// It starts among the writes that a waiting row has replaced.
					if (end(before) > row.clock) {
						covered = true;
						break;
					}
					if (clockAt(row.dependencies, row.sid) < end(before))
						throw new PulseError("CONFLICT", "Actor history fork");
				}
				let after = actorRows[i];
				while (after && after.clock < end(row)) {
					replaced.add(after);
					after = actorRows[++i];
				}
				if (after && clockAt(after.dependencies, row.sid) < end(row))
					throw new PulseError("CONFLICT", "Actor history fork");
			}
			if (covered) continue;
			const copy = local || owned ? row : copyRow(row, false, true);
			staged.set(id, copy);
			insertRow(stagedActors, copy);
			bytes +=
				(local ? 0 : copy.operations.length) +
				copy.dependencies.length * 16 +
				copy.docId.length * 2 +
				40;
		}
		if (
			this.rowCount + staged.size > MAX_LOG_ROWS ||
			bytes + this.budget.encoded > MAX_LOG_BYTES
		)
			throw new PulseError("LIMIT_EXCEEDED", "Document history limit exceeded");
		const clocks = new Map(this.frontier);
		for (const row of replaced) {
			const id = key(row),
				actor = stagedActors.get(row.sid),
				at = actor ? actor.indexOf(row) : -1;
			if (at >= 0) {
				actor!.splice(at, 1);
				bytes -= cost(row);
				if (staged.get(id) === row) staged.delete(id);
			}
		}
		const candidates: PulsePatchRow[] = [];
		for (const row of this.pending.values())
			if (!replaced.has(row)) candidates.push(row);
		for (const row of staged.values()) candidates.push(row);
		// Sorting is unnecessary on the normal ascending batch path. For reverse
		// arrival it prevents a separate full scan for every same-actor row.
		let ordered = true;
		for (let i = 1; i < candidates.length; i++) {
			const left = candidates[i - 1]!,
				right = candidates[i]!;
			if (
				left.sid > right.sid ||
				(left.sid === right.sid && left.clock > right.clock)
			) {
				ordered = false;
				break;
			}
		}
		if (!ordered) candidates.sort((a, b) => a.sid - b.sid || a.clock - b.clock);
		// Keep only blocked rows for the next pass.
		let prior: number;
		do {
			prior = candidates.length;
			let waiting = 0;
			for (const row of candidates) {
				if (
					row.clock > (clocks.get(row.sid) ?? 1) ||
					!covers(clocks, row.dependencies)
				) {
					candidates[waiting++] = row;
					continue;
				}
				if (!clocks.has(row.sid) && clocks.size >= MAX_VECTOR_ENTRIES)
					throw new PulseError("INVALID_MESSAGE", "Invalid version vector");
				clocks.set(row.sid, Math.max(end(row), clocks.get(row.sid) ?? 0));
				fresh.push(row);
			}
			candidates.length = waiting;
		} while (candidates.length && candidates.length < prior);
		const frontier = fresh.length
			? [...clocks].sort((a, b) => a[0] - b[0])
			: this.frontier;
		if (beforeCommit)
			beforeCommit(borrowed ? fresh : fresh.map((row) => copyRow(row, local)));
		if (bytes + this.budget.encoded + (pendingBytes?.() ?? 0) > MAX_LOG_BYTES)
			throw new PulseError("LIMIT_EXCEEDED", "Document history limit exceeded");
		for (const row of replaced) {
			const actor = this.byActor.get(row.sid),
				at = actor ? lowerBound(actor, row.clock) : -1;
			if (actor?.[at] !== row) continue;
			actor.splice(at, 1);
			this.rowCount--;
			bytes -= cost(row);
		}
		for (const row of staged.values()) {
			this.rowCount++;
			insertRow(this.byActor, row);
		}
		// Preserve arrival order for the rows that are still pending.
		if (!candidates.length) this.pending.clear();
		else {
			const waiting = new Set(candidates);
			for (const [id, row] of this.pending)
				if (!waiting.has(row)) this.pending.delete(id);
			for (const [id, row] of staged)
				if (waiting.has(row)) this.pending.set(id, row);
		}
		this.frontier = frontier;
		this.budget.metadata = bytes;
		const result = borrowed ? fresh : fresh.map((row) => copyRow(row, local));
		for (const row of fresh) this.settle(row);
		return result;
	}

	/**
	 * A row that starts below its actor's frontier is already known, or was
	 * replaced here: only the sequence numbers its span covers beyond the
	 * frontier are news, and they come back as a gap row to append.
	 */
	private known(incoming: readonly PulsePatchRow[]): readonly PulsePatchRow[] {
		let result: PulsePatchRow[] | undefined;
		let gaps: Map<number, PulsePatchRow> | undefined;
		for (let i = 0; i < incoming.length; i++) {
			const row = incoming[i]!;
			const frontier = clockAt(this.frontier, row.sid) || 1;
			// A sequence number that only a state delta covers holds no row yet:
			// its exact history is still welcome.
			if (
				!(row.clock < frontier) ||
				!this.physicalCovers(row.sid, row.clock, row.clock + 1)
			) {
				result?.push(row);
				continue;
			}
			result ??= incoming.slice(0, i);
			if (
				row.docId !== this.docId ||
				!Number.isSafeInteger(row.clock) ||
				row.clock < 1 ||
				!Number.isSafeInteger(row.span) ||
				row.span < 1 ||
				!Number.isSafeInteger(end(row))
			)
				throw new PulseError("INVALID_MESSAGE", "Invalid patch segment");
			const held = this.find(row.sid, row.clock);
			if (
				held &&
				!isGapRow(held) &&
				!isGapRow(row) &&
				!sameOperations(held, row)
			)
				throw new PulseError(
					"CONFLICT",
					"Conflicting segment for the same operation ID",
				);
			if (end(row) <= frontier) continue;
			const gap = gaps?.get(row.sid);
			if (gap) gap.span = Math.max(gap.span, end(row) - frontier);
			else {
				const covered = gapRow(
					this.docId,
					row.sid,
					frontier,
					end(row) - frontier,
				);
				(gaps ??= new Map()).set(row.sid, covered);
				result.push(covered);
			}
		}
		return result ?? incoming;
	}
	/**
	 * Once a row is applicable: a register without history holds one row, the
	 * newest write, and a gap folds into the row before it.
	 */
	private settle(row: PulsePatchRow): void {
		if (isGapRow(row)) return this.kill(row);
		if (this.isHistoryRow(row)) return;
		const last = lastOf(row);
		if (!last) return;
		// A Pulsify 20 writer could mark a rebuilt register as last-value.
		// Only within one schema does stamp order alone decide its winner.
		const target = last.schema.startsWith("m")
			? last.schema + last.target
			: last.target;
		let fields = this.registers.get(target);
		if (!fields) this.registers.set(target, (fields = new Map()));
		const held = fields.get(last.field);
		if (held?.sid === row.sid && held.clock === row.clock) return;
		// Last writer wins, by Lamport time then actor: the same order as the
		// register itself, so the row that stays is the value every replica shows.
		if (
			held &&
			(held.lamport > last.lamport ||
				(held.lamport === last.lamport && held.sid > row.sid))
		)
			return this.kill(row);
		fields.set(last.field, {
			sid: row.sid,
			clock: row.clock,
			lamport: last.lamport,
		});
		const replaced = held && this.find(held.sid, held.clock);
		if (replaced) this.kill(replaced);
	}
	/** Remove a row; the row before it covers its sequence numbers, or a gap does. */
	private kill(row: PulsePatchRow): void {
		const actor = this.byActor.get(row.sid);
		if (!actor) return;
		const at = lowerBound(actor, row.clock);
		if (actor[at] !== row) return;
		const previous = actor[at - 1];
		const adjacent =
			previous &&
			end(previous) === row.clock &&
			!this.pending.has(key(previous));
		if (!adjacent && isGapRow(row)) return;
		this.budget.metadata -= cost(row);
		if (row instanceof LocalPatchRow && row.committed) {
			this.budget.encoded -= row.encodedBytes;
			row.committed = false;
		}
		this.historyCache = undefined;
		if (adjacent) {
			// Journal rows are its own copies, except the rows of a decoded run.
			if (!scalarEntryOf(previous)) previous.span += row.span;
			else {
				const cloned: PulsePatchRow = {
					docId: previous.docId,
					sid: previous.sid,
					clock: previous.clock,
					span: previous.span + row.span,
					dependencies: previous.dependencies,
					operations: previous.operations,
				};
				if (this.historyRows.has(previous)) this.historyRows.add(cloned);
				actor[at - 1] = cloned;
			}
			actor.splice(at, 1);
			this.rowCount--;
		} else {
			const gap = gapRow(this.docId, row.sid, row.clock, row.span);
			actor[at] = gap;
			this.budget.metadata += cost(gap);
		}
	}

	private recordNativeTail(row: LocalPatchRow): void {
		const patch = row.nativePatch;
		if (!patch) {
			this.nativeTails.delete(row.sid);
			return;
		}
		const tail = this.nativeTails.get(row.sid),
			previous = tail?.last.nativePatch;
		if (
			tail &&
			previous &&
			row.clock === tail.last.clock + 1 &&
			patch.lamport === previous.lamport + 1 &&
			patch.schema === previous.schema &&
			patch.target === previous.target &&
			patch.field === previous.field &&
			sameRunDependencies(
				row,
				{ sid: row.sid, clock: row.clock, external: tail.external },
				0,
			)
		)
			tail.last = row;
		else
			this.nativeTails.set(row.sid, {
				first: row,
				last: row,
				external: row.dependencies.filter(([sid]) => sid !== row.sid),
			});
	}
	/** O(actors) transport view of the current local homogeneous scalar tail. */
	borrowNativeTail(
		vv: PulseVersionVector,
	): { first: PulsePatchRow; last: PulsePatchRow; count: number } | undefined {
		validateVector(vv);
		let selected: ReturnType<PatchLog["borrowNativeTail"]>;
		for (const [sid, rows] of this.byActor) {
			const last = rows[rows.length - 1]!;
			const start = Math.max(1, clockAt(vv, sid));
			if (end(last) <= start) continue;
			if (selected) return undefined;
			const tail = this.nativeTails.get(sid);
			// A span above one also covers replaced writes, which a run cannot carry.
			if (
				!tail ||
				tail.last !== last ||
				last.span !== 1 ||
				start < tail.first.clock
			)
				return undefined;
			const first = rows[lowerBound(rows, start)];
			if (!first || first.clock !== start) return undefined;
			selected = { first, last, count: last.clock - start + 1 };
		}
		if (
			selected &&
			clockAt(this.frontier, selected.last.sid) < end(selected.last)
		)
			return undefined;
		return selected;
	}

	/** Exact per-actor physical prefixes; unlike vector, these never claim state-only operations. */
	get historyVector(): PulseVersionVector {
		if (this.historyCache?.count !== this.rowCount) {
			const vv: PulseVersionVector = [];
			for (const [sid, rows] of this.byActor) {
				let clock = 1;
				for (const row of rows) {
					if (row.clock > clock) break;
					clock = Math.max(clock, end(row));
				}
				if (clock > 1) vv.push([sid, clock]);
			}
			vv.sort((a, b) => a[0] - b[0]);
			this.historyCache = { count: this.rowCount, vv };
		}
		return this.historyCache.vv.map(([sid, clock]) => [sid, clock]);
	}
	/** Internal read-only state coverage; not an operation journal. */
	borrowStates(): readonly StateDelta[] {
		return this.summaries;
	}
	private physicalCovers(sid: number, start: number, finish: number): boolean {
		if (start >= finish) return true;
		const rows = this.byActor.get(sid);
		if (!rows) return false;
		let at = lowerBound(rows, start);
		if (at && end(rows[at - 1]!) > start) at--;
		let clock = start;
		for (; at < rows.length && clock < finish; at++) {
			const row = rows[at]!;
			if (row.clock > clock) return false;
			clock = Math.max(clock, end(row));
		}
		return clock >= finish;
	}
	private assertHistoryAvailable(vv: PulseVersionVector): void {
		validateVector(vv);
		for (const delta of this.summaries) {
			const start = Math.max(delta.clock, clockAt(vv, delta.sid));
			const finish = delta.clock + delta.count;
			if (start < finish && !this.physicalCovers(delta.sid, start, finish))
				throw new PulseError(
					"HISTORY_UNAVAILABLE",
					"Requested operation history is state-only; fetch it from a full-history peer or store",
				);
		}
		for (const [sid, limit] of this.stateCoverage) {
			const start = Math.max(1, clockAt(vv, sid));
			if (start < limit && !this.physicalCovers(sid, start, limit))
				throw new PulseError(
					"HISTORY_UNAVAILABLE",
					"Requested operation history is state-only; fetch it from a full-history peer or store",
				);
		}
		for (const [sid, ranges] of this.missingHistory)
			for (const [lo, hi] of ranges) {
				const start = Math.max(lo, clockAt(vv, sid));
				if (start < hi && !this.physicalCovers(sid, start, hi))
					throw new PulseError(
						"HISTORY_UNAVAILABLE",
						"Requested operation history is state-only; fetch it from a full-history peer or store",
					);
			}
	}
	/** Uncovered versioned-history intervals [sid, start, end) to carry in envelope 7. */
	borrowMissingHistory(): [number, number, number][] {
		const raw = new Map<number, [number, number][]>();
		const add = (sid: number, start: number, finish: number) => {
			if (start >= finish || this.physicalCovers(sid, start, finish)) return;
			const list = raw.get(sid) ?? [];
			list.push([start, finish]);
			raw.set(sid, list);
		};
		for (const d of this.summaries) add(d.sid, d.clock, d.clock + d.count);
		for (const [sid, ranges] of this.missingHistory)
			for (const [lo, hi] of ranges) add(sid, lo, hi);
		const result: [number, number, number][] = [];
		for (const sid of [...raw.keys()].sort((a, b) => a - b)) {
			const list = raw.get(sid)!.sort((a, b) => a[0] - b[0]);
			let [lo, hi] = list[0]!;
			for (let i = 1; i < list.length; i++) {
				const [a, b] = list[i]!;
				if (a <= hi) hi = Math.max(hi, b);
				else {
					result.push([sid, lo, hi]);
					lo = a;
					hi = b;
				}
			}
			result.push([sid, lo, hi]);
		}
		return result;
	}
	get hasMissingVersionedHistory(): boolean {
		return this.borrowMissingHistory().length > 0;
	}
	/** Applied rows classified as versioned/text history at or above `since`. */
	borrowHistoryRows(since: PulseVersionVector = []): PulsePatchRow[] {
		const result: PulsePatchRow[] = [];
		for (const [sid, limit] of this.frontier) {
			const minClock = Math.max(1, clockAt(since, sid));
			if (minClock >= limit) continue;
			const rows = this.byActor.get(sid);
			if (!rows) continue;
			for (let i = lowerBound(rows, minClock); i < rows.length; i++) {
				const row = rows[i]!;
				if (row.clock >= limit) break;
				if (!isGapRow(row) && this.isHistoryRow(row)) result.push(row);
			}
		}
		return result;
	}
	/** Whether `vv` does not cover some state-only coverage held by this log. */
	needsStateSince(vv: PulseVersionVector): boolean {
		for (const [sid, limit] of this.stateCoverage) {
			const start = Math.max(1, clockAt(vv, sid));
			if (start < limit && !this.physicalCovers(sid, start, limit)) return true;
		}
		return false;
	}
	/** Atomically accept envelope-7 state coverage, history rows, and pending reconciliation. */
	acceptStateSnapshot(
		input: {
			vv: PulseVersionVector;
			baseVV: PulseVersionVector;
			stateBytes: number;
			historyRows: readonly PulsePatchRow[];
			missingHistory: readonly [number, number, number][];
		},
		beforeCommit: (
			freshHistory: PulsePatchRow[],
			coveredPending: PulsePatchRow[],
			newlyReady: PulsePatchRow[],
		) => void,
		{
			covered = false,
			owned = false,
		}: { covered?: boolean; owned?: boolean } = {},
	): { newlyReady: PulsePatchRow[] } {
		validateVector(input.vv);
		const nextFrontier = mergeVectors(this.frontier, input.vv);
		if (nextFrontier.length > MAX_VECTOR_ENTRIES)
			throw new PulseError("LIMIT_EXCEEDED", "Actor limit exceeded");
		const freshHistory: PulsePatchRow[] = [];
		const existingHistory = new Set<PulsePatchRow>();
		const staged = new Map<number, PulsePatchRow[]>();
		// A full state measures the model; a partial one adds to it.
		const measured = covered
			? this.stateCharge
			: input.baseVV.length || !input.stateBytes
				? Math.max(this.stateCharge, input.stateBytes)
				: input.stateBytes;
		let addedBytes = measured - this.stateCharge;
		for (const row of input.historyRows) {
			this.assertStateHistory(row);
			if (row.operations.length > MAX_PATCH_BYTES)
				throw new PulseError("LIMIT_EXCEEDED", "Patch payload exceeds 1 MiB");
			validateVector(row.dependencies);
			if (
				row.docId !== this.docId ||
				row.sid < 65536 ||
				!Number.isSafeInteger(row.sid) ||
				row.clock < 1 ||
				!Number.isSafeInteger(row.clock) ||
				row.span < 1 ||
				!Number.isSafeInteger(end(row)) ||
				!row.operations.length ||
				clockAt(row.dependencies, row.sid) > row.clock ||
				row.clock >= clockAt(input.vv, row.sid)
			)
				throw new PulseError("INVALID_MESSAGE", "Invalid state history row");
			const prev =
				rowAt(staged.get(row.sid), row.clock) ?? this.find(row.sid, row.clock);
			if (prev) {
				if (!isGapRow(prev) && !isGapRow(row) && !sameOperations(prev, row))
					throw new PulseError(
						"CONFLICT",
						"Conflicting segment for the same operation ID",
					);
				existingHistory.add(prev);
				continue;
			}
			const copy = owned ? row : copyRow(row, false, true);
			insertRow(staged, copy);
			freshHistory.push(copy);
			addedBytes += cost(copy);
		}
		const coveredPending: PulsePatchRow[] = [];
		const pending = new Map<string, PulsePatchRow>();
		for (const [id, row] of this.pending) {
			if (row.clock < clockAt(nextFrontier, row.sid)) coveredPending.push(row);
			else pending.set(id, row);
		}
		const clocks = new Map(nextFrontier);
		const newlyReady: PulsePatchRow[] = [];
		let changed: boolean;
		do {
			changed = false;
			for (const [id, row] of pending) {
				if (
					row.clock <= (clocks.get(row.sid) ?? 1) &&
					covers(clocks, row.dependencies)
				) {
					if (!clocks.has(row.sid) && clocks.size >= MAX_VECTOR_ENTRIES)
						throw new PulseError("LIMIT_EXCEEDED", "Actor limit exceeded");
					clocks.set(row.sid, Math.max(end(row), clocks.get(row.sid) ?? 0));
					pending.delete(id);
					newlyReady.push(row);
					changed = true;
				}
			}
		} while (changed);
		if (
			this.rowCount + freshHistory.length > MAX_LOG_ROWS ||
			this.budget.metadata + this.budget.encoded + addedBytes > MAX_LOG_BYTES
		)
			throw new PulseError("LIMIT_EXCEEDED", "State budget limit exceeded");
		beforeCommit(freshHistory, coveredPending, newlyReady);
		// Commit: reconcile covered pending rows (keep history, drop plain).
		for (const row of coveredPending) {
			if (this.isHistoryRow(row) || existingHistory.has(row)) {
				this.markHistory(row);
				continue;
			}
			const actor = this.byActor.get(row.sid);
			const at = actor ? lowerBound(actor, row.clock) : -1;
			if (actor?.[at] === row) {
				actor.splice(at, 1);
				this.rowCount--;
				this.budget.metadata -= cost(row);
				if (row instanceof LocalPatchRow && row.committed) {
					this.budget.encoded -= row.encodedBytes;
					row.committed = false;
				}
			}
		}
		for (const row of existingHistory) this.markHistory(row);
		for (const row of freshHistory) {
			this.rowCount++;
			insertRow(this.byActor, row);
			this.markHistory(row);
		}
		this.budget.metadata += addedBytes;
		this.stateCharge = measured;
		// A covered state's coverage and missing ranges are the log's already.
		for (const [sid, clock] of covered ? [] : input.vv) {
			this.stateCoverage.set(
				sid,
				Math.max(this.stateCoverage.get(sid) ?? 0, clock),
			);
			this.nativeTails.delete(sid);
		}
		for (const [sid, lo, hi] of covered ? [] : input.missingHistory) {
			const list = this.missingHistory.get(sid) ?? [];
			list.push([lo, hi]);
			this.missingHistory.set(sid, list);
		}
		this.frontier = [...clocks].sort((a, b) => a[0] - b[0]);
		this.pending.clear();
		for (const [id, row] of pending) this.pending.set(id, row);
		this.historyCache = undefined;
		for (const row of newlyReady) this.settle(row);
		return { newlyReady };
	}
	private assertRowMatches(row: PulsePatchRow, delta: StateDelta): void {
		let layout = -1;
		const patch = decodeCorePatch(row, {
			encode: () => {
				throw Error("unused");
			},
			decode: (id, bytes) => {
				layout = id;
				return bytes;
			},
		});
		const op = patch.ops.length === 1 ? patch.ops[0] : undefined;
		const expectedDeps = delta.external.map(([sid, c]): [number, number] => [
			sid,
			c,
		]);
		if (row.clock > 1) {
			const at = expectedDeps.findIndex(([sid]) => sid > row.sid);
			expectedDeps.splice(at < 0 ? expectedDeps.length : at, 0, [
				row.sid,
				row.clock,
			]);
		}
		if (
			row.docId !== this.docId ||
			patch.schema !== delta.schema ||
			patch.lamport !== delta.lamport + row.clock - delta.clock ||
			op?.kind !== 1 ||
			op.target !== delta.target ||
			op.field !== delta.field ||
			layout !== delta.layout ||
			op.value.constants.length ||
			op.value.texts.length ||
			JSON.stringify(row.dependencies) !== JSON.stringify(expectedDeps)
		)
			throw new PulseError(
				"CONFLICT",
				"Operation history contradicts received state coverage",
			);
		if (
			row.clock === delta.clock + delta.count - 1 &&
			!sameOperations(row, stateLastRow(delta))
		)
			throw new PulseError(
				"CONFLICT",
				"State winner conflicts with exact history",
			);
	}
	private assertStateHistory(row: PulsePatchRow): void {
		const states = this.statesByActor.get(row.sid);
		if (!states) return;
		let lo = 0,
			hi = states.length;
		while (lo < hi) {
			const mid = (lo + hi) >>> 1,
				d = states[mid]!;
			if (d.clock + d.count <= row.clock) lo = mid + 1;
			else hi = mid;
		}
		for (let i = lo; i < states.length && states[i]!.clock < end(row); i++)
			this.assertRowMatches(row, states[i]!);
	}

	/** Atomically advance state coverage and release exact pending operations. */
	acceptState(
		delta: StateDelta,
		beforeCommit: (ready: PulsePatchRow[]) => void,
	): { changed: boolean; ready: PulsePatchRow[] } {
		if (delta.docId !== this.docId)
			throw new PulseError("INVALID_MESSAGE", "Wrong state document");
		const finish = delta.clock + delta.count,
			current = clockAt(this.frontier, delta.sid) || 1;
		if (
			delta.clock > current ||
			!covers(new Map(this.frontier), delta.external)
		)
			throw new PulseError(
				"HISTORY_UNAVAILABLE",
				"State delta needs an earlier causal base",
			);
		for (const old of this.statesByActor.get(delta.sid) ?? [])
			if (
				old.sid === delta.sid &&
				old.clock < finish &&
				old.clock + old.count > delta.clock
			) {
				if (!sameStateHeader(old, delta))
					throw new PulseError(
						"CONFLICT",
						"Overlapping state coverage conflicts",
					);
				if (
					old.clock + old.count === finish &&
					!same(stateLastRow(old), stateLastRow(delta))
				)
					throw new PulseError("CONFLICT", "State winner conflicts");
			}
		const history = this.byActor.get(delta.sid) ?? [];
		let at = lowerBound(history, delta.clock);
		if (at && end(history[at - 1]!) > delta.clock) at--;
		for (; at < history.length && history[at]!.clock < finish; at++)
			this.assertRowMatches(history[at]!, delta);
		if (history[at] && clockAt(history[at]!.dependencies, delta.sid) < finish)
			throw new PulseError("CONFLICT", "Actor history fork after state range");
		if (finish <= current) {
			beforeCommit([]);
			return { changed: false, ready: [] };
		}
		const last = stateLastRow(delta),
			existingLast = this.find(delta.sid, finish - 1);
		const rowBytes = existingLast
			? 0
			: last.operations.length +
				last.dependencies.length * 16 +
				last.docId.length * 2 +
				40;
		const needsRecord = !this.physicalCovers(delta.sid, current, finish - 1),
			stateBytes = needsRecord ? delta.bytes : 0;
		if (
			(needsRecord && this.summaries.length >= MAX_LOG_ROWS) ||
			this.rowCount + (existingLast ? 0 : 1) > MAX_LOG_ROWS ||
			this.budget.metadata + this.budget.encoded + stateBytes + rowBytes >
				MAX_LOG_BYTES
		)
			throw new PulseError("LIMIT_EXCEEDED", "State coverage limit exceeded");
		const frontier = advance(this.frontier, delta.sid, finish),
			clocks = new Map(frontier),
			pending = new Map(this.pending),
			ready: PulsePatchRow[] = [];
		let changed: boolean;
		do {
			changed = false;
			for (const [id, row] of pending) {
				if (
					row.clock <= (clocks.get(row.sid) ?? 1) &&
					covers(clocks, row.dependencies)
				) {
					if (!clocks.has(row.sid) && clocks.size >= MAX_VECTOR_ENTRIES)
						throw new PulseError("LIMIT_EXCEEDED", "Actor limit exceeded");
					clocks.set(row.sid, Math.max(end(row), clocks.get(row.sid) ?? 0));
					pending.delete(id);
					ready.push(row);
					changed = true;
				}
			}
		} while (changed);
		beforeCommit(ready);
		if (needsRecord) {
			const record = clipState(delta, current);
			this.summaries.push(record);
			const states = this.statesByActor.get(delta.sid) ?? [];
			states.push(record);
			this.statesByActor.set(delta.sid, states);
		}
		this.budget.metadata += stateBytes + rowBytes;
		if (!existingLast) {
			const actor = this.byActor.get(delta.sid) ?? [];
			actor.splice(lowerBound(actor, last.clock), 0, last);
			if (!this.byActor.has(delta.sid)) this.byActor.set(delta.sid, actor);
			this.rowCount++;
		}
		this.frontier = [...clocks].sort((a, b) => a[0] - b[0]);
		this.pending.clear();
		for (const [id, row] of pending) this.pending.set(id, row);
		for (const row of ready) this.settle(row);
		return { changed: true, ready };
	}

	/** Internal borrowed row; callers must neither mutate nor expose it. */
	find(sid: number, clock: number): PulsePatchRow | undefined {
		return rowAt(this.byActor.get(sid), clock);
	}
	/** Internal borrowed rows; callers must neither mutate nor expose them. */
	borrowMissing(
		vv: PulseVersionVector,
		availableOnly = false,
	): PulsePatchRow[] {
		if (!availableOnly) this.assertHistoryAvailable(vv);
		validateVector(vv);
		const clocks = new Map(vv),
			result: PulsePatchRow[] = [];
		for (const [sid, limit] of this.frontier) {
			const clock = clocks.get(sid) ?? 0;
			if (clock >= limit) continue;
			const history = this.byActor.get(sid);
			if (!history) continue;
			let i = lowerBound(history, clock);
			if (i && end(history[i - 1]!) > clock) i--;
			for (; i < history.length && history[i]!.clock < limit; i++)
				result.push(history[i]!);
		}
		return result;
	}
	/** Internal atomic contiguous run append; all rows are codec-owned. */
	appendContiguousRun(
		rows: PulsePatchRow[],
		beforeCommit: () => void,
	): boolean {
		const run = scalarRunOf(rows);
		const hasGap = rows.length === 2 && isGapRow(rows[0]!) && run?.count === 1;
		if (
			!run ||
			(!hasGap && run.count !== rows.length) ||
			this.pending.size ||
			this.summaries.length
		)
			return false;
		const { external, expandedBytes } = run;
		const first = rows[0]!;
		if (first.docId !== this.docId)
			throw new PulseError("INVALID_MESSAGE", "Wrong run document");
		const actor = this.byActor.get(first.sid),
			previous = actor?.[actor.length - 1],
			expected = previous
				? end(previous)
				: Math.max(clockAt(this.frontier, first.sid), 1);
		if (
			first.clock !== expected ||
			(hasGap &&
				(end(first) !== run.clock ||
					first.clock !== (clockAt(this.frontier, first.sid) || 1)))
		)
			return false;
		for (const [sid, clock] of external)
			if (clockAt(this.frontier, sid) < clock) return false;
		if (
			this.rowCount + rows.length > MAX_LOG_ROWS ||
			this.budget.metadata + this.budget.encoded + expandedBytes > MAX_LOG_BYTES
		)
			throw new PulseError("LIMIT_EXCEEDED", "Document history limit exceeded");
		const next = advance(this.frontier, first.sid, run.clock + run.count);
		beforeCommit();
		const history = actor ?? [];
		// The codec bounds runs to 4096 rows. Native bulk append also avoids
		// the slow iterator path of frozen public frame arrays.
		Array.prototype.push.apply(history, rows);
		if (!actor) this.byActor.set(first.sid, history);
		this.rowCount += rows.length;
		this.frontier = next;
		this.budget.metadata += expandedBytes;
		if (hasGap) this.settle(rows[0]!);
		if (run.last) this.settle(rows[rows.length - 1]!);
		return true;
	}
	missing(vv: PulseVersionVector): PulsePatchRow[] {
		this.assertHistoryAvailable(vv);
		validateVector(vv);
		const clocks = new Map(vv);
		const result: PulsePatchRow[] = [];
		for (const [sid, limit] of this.frontier) {
			const clock = clocks.get(sid) ?? 0;
			if (clock >= limit) continue;
			const rows = this.byActor.get(sid);
			if (!rows) continue;
			let i = lowerBound(rows, clock);
			if (i && end(rows[i - 1]!) > clock) i--;
			for (; i < rows.length && rows[i]!.clock < limit; i++)
				result.push(copyRow(rows[i]!));
		}
		return result;
	}
}

/** Only runtime-native rows carry this descriptor; public copies do not. */
export function nativePatchOf(row: PulsePatchRow): ScalarPatch | undefined {
	return row instanceof LocalPatchRow ? row.nativePatch : undefined;
}
/** Local scalar writes, including last-value writes, for envelope 5. */
export function scalarPatchOf(row: PulsePatchRow): ScalarPatch | undefined {
	return row instanceof LocalPatchRow ? row.scalarPatch : undefined;
}
