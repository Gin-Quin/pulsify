import {
	applyPulseUpdates,
	createPulse,
	createPulseScope,
	destroyPulse,
	encodeMessage,
	exportPulseUpdates,
	getPulseMeta,
	getPulseVersions,
	type Pulse,
	type PulseExchangeOptions,
} from "../../source/index.js";
import type { PulsePatchRow } from "../../source/connection/PulsePatch.js";
import type { PulseVersionVector } from "../../source/connection/PulseVersionVector.js";
import {
	CorePatch,
	decodeCorePatch,
	encodeCorePatch,
	type CoreOperation,
} from "../../source/core/operations.js";
import * as rt from "../../source/core/richTextBinding.js";
import { isGapRow } from "../../source/protocol/PatchLog.js";
import type {
	AnyPulseDefinition,
	ModelFromDefinition,
} from "../../source/pulses/PulseDefinition.js";
import { defaultPulseOptions } from "../../source/pulses/PulseOptions.js";
import { createRuntime } from "../../source/pulses/PulseRuntime.js";

export const opts = (sessionId: number) => ({
	...defaultPulseOptions,
	sessionId,
	scope: createPulseScope(),
});

export function errorCode(run: () => unknown): string | undefined {
	try {
		run();
		return undefined;
	} catch (error) {
		return (error as { code?: string }).code ?? String(error);
	}
}

export function replicas<D extends AnyPulseDefinition>(def: D, docId = "doc") {
	const created: Pulse<any>[] = [];
	let nextSid = 65536;
	type P = Pulse<ModelFromDefinition<D>>;
	return {
		seed(data: Record<string, unknown>, sid = nextSid++): P {
			const p = createPulse(def, { id: docId, ...data } as any, opts(sid)) as P;
			created.push(p);
			return p;
		},
		empty(sid = nextSid++): P {
			const p = createRuntime(def, docId, opts(sid)) as P;
			created.push(p);
			return p;
		},
		dispose() {
			for (const p of created.splice(0)) destroyPulse(p);
		},
	};
}

export function withReplicas<D extends AnyPulseDefinition, T>(
	def: D,
	docId: string,
	fn: (pool: ReturnType<typeof replicas<D>>) => T,
): T {
	const pool = replicas(def, docId);
	try {
		return fn(pool);
	} finally {
		pool.dispose();
	}
}

export function sync(
	dst: Pulse<any>,
	src: Pulse<any>,
	since: PulseVersionVector = getPulseVersions(dst).state,
	peerVersion: PulseExchangeOptions["peerVersion"] = 7,
	mode?: PulseExchangeOptions["mode"],
): Uint8Array[] {
	const frames = exportPulseUpdates(src, since, {
		peerVersion,
		...(mode ? { mode } : {}),
	});
	applyPulseUpdates(dst, frames);
	return frames;
}

export function rowsFrame(
	docId: string,
	vv: PulseVersionVector,
	rows: PulsePatchRow[],
): Uint8Array {
	return encodeMessage({ kind: 4, docId, requestId: 0, vv, rows });
}

export function forgedRow(
	pulse: Pulse<any>,
	sid: number,
	clock: number,
	lamport: number,
	dependencies: PulseVersionVector,
	ops: CoreOperation[],
	span = 1,
): PulsePatchRow {
	const meta = getPulseMeta(pulse);
	return {
		docId: meta.id,
		sid,
		clock,
		span,
		dependencies,
		operations: encodeCorePatch(
			new CorePatch(sid, clock, lamport, meta.model.schemaId, ops),
			meta.model.encoding,
		),
	};
}

/** Attached nodes typed by a layout that is not one of the replica's schema. */
export function foreignLayouts(pulse: Pulse<any>): number {
	const { root, compiled } = getPulseMeta(pulse).model;
	let count = 0;
	const visit = (node: typeof root): void => {
		if (!node) return;
		const { layout } = node;
		if (layout && compiled?.layouts[layout.id] !== layout) count++;
		for (const child of node.children.values()) visit(child);
		for (const entry of node.order) visit(entry.child);
	};
	visit(root);
	return count;
}

/** Operations as an author writes them, for rows the API would not make. */
const val = (value: unknown) => ({ value, constants: [], texts: [] });
export const writeOp = (target: string, field: string | number, v: unknown) =>
	({ kind: 1, target, field, value: val(v) }) as CoreOperation;
export const insertOp = (target: string, v: unknown): CoreOperation => ({
	...{ kind: 3, target, after: "", deletes: [], values: [val(v)] },
});
/** Remove a rich-text anchor: mark it removed, or delete it. */
const removed = { [rt.RT_REMOVED]: true };
export const removedOp = (target: string, id: string, deleted: boolean) =>
	(deleted
		? { kind: 3, target, after: "", deletes: [id], values: [] }
		: { kind: 5, target, entries: [id], attributes: removed }) as CoreOperation;
/** A structural rich-text anchor for `node`, then text under it. */
export function blockOps(on: string, at: string, anchor: string, node: string) {
	const op = (after: string, text: string, attributes: object) =>
		({ kind: 12, target: on, after, text, attributes }) as CoreOperation;
	const block = { [rt.RT_NODE]: node, [rt.RT_PARENT]: "" };
	return [op(at, "¶", block), op(anchor, "xy", { [rt.RT_PARENT]: node })];
}

/**
 * Root registers `peer` may show older than exact replay: the author's
 * winning write among the rows the peer applied reached it compacted, in a
 * gap or in the span of an earlier row, and a write that supersedes it is
 * still pending there.
 */
export function supersededFields(
	peer: Pulse<any>,
	author: ReadonlyMap<string, PulsePatchRow>,
): Set<string> {
	const { log, model } = getPulseMeta(peer);
	type Stamp = [number, number, number];
	const written = (row: PulsePatchRow): [string, Stamp][] => {
		const patch = decodeCorePatch(row, (s) => model.decodeEncoding(s));
		return patch.ops
			.filter((op) => op.kind === 1 && op.last && op.target === model.root?.id)
			.map((op) => [
				model.fieldKey(model.root!, (op as { field: number }).field),
				[patch.lamport, patch.sid, patch.clock],
			]);
	};
	const newer = (a: Stamp, b: Stamp) => (a[0] - b[0] || a[1] - b[1]) > 0;
	const pending = [...(log as any).pending.values()].flatMap(written);
	const winners = new Map<string, Stamp>();
	if (pending.length)
		for (const row of author.values())
			if (log.isBelowFrontier(row.sid, row.clock))
				for (const [key, stamp] of written(row))
					if (!winners.has(key) || newer(stamp, winners.get(key)!))
						winners.set(key, stamp);
	const compacted = ([, sid, clock]: Stamp) =>
		((log as any).byActor.get(sid) ?? []).some(
			(row: PulsePatchRow) =>
				row.clock <= clock &&
				clock < row.clock + row.span &&
				(isGapRow(row) || row.clock < clock),
		);
	const keys = new Set<string>();
	for (const [key, stamp] of pending) {
		const winner = winners.get(key);
		if (winner && newer(stamp, winner) && compacted(winner)) keys.add(key);
	}
	return keys;
}
