import type { CoreNode } from "../core/model.js";
import { PulseError } from "../protocol/errors.js";
import type { Pulse } from "./Pulse.js";
import { getPulseMeta } from "./PulseMeta.js";

export type ArrayIndexRange = {
	from: number;
	to: number;
	prevLength: number;
	nextLength: number;
};

export type PulseNodeChange = {
	/** Property keys or array indices whose value changed. */
	props?: Set<string>;
	/** Property keys whose presence (`in`, `Object.hasOwn`, `Map.has`) changed. */
	has?: Set<string>;
	/** Key set (`ownKeys`, `Map.size`, `Map.keys`), array length, or tree structure changed. */
	keys?: boolean;
	/** Whole-node value changed (Counter total, PlainText / RichText content or marks). */
	self?: boolean;
	/** Any descendant under a tree node changed (for `tree.toJSON()` / `tree.snapshot()`). */
	subtree?: boolean;
	/** Half-open range `[from, to)` of array indices touched by a structural edit or move. */
	arrayRange?: ArrayIndexRange;
};

export type PulseChangeBatch = {
	/** Root node was created or replaced (`op.kind === 0` or `10`): invalidate all active slots. */
	reset: boolean;
	/** Granular changes keyed by the mutated `CoreNode`. */
	nodes: Map<CoreNode, PulseNodeChange>;
	/** Sub-pulse IDs whose loaded/deleted/destroyed availability transitioned in scope. */
	refs?: Set<string>;
};

export type PulseChangeListener = (batch: PulseChangeBatch) => void;

export const emptyNodeChanges: Map<CoreNode, PulseNodeChange> = new Map();

export function sameLeafValue(a: unknown, b: unknown): boolean {
	if (Object.is(a, b)) return true;
	if (a instanceof Uint8Array && b instanceof Uint8Array) {
		if (a.length !== b.length) return false;
		for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
		return true;
	}
	return false;
}

/** Collects granular node/key/ref mutations during a single commit or `applyRows` batch. */
export class PulseChangeRecorder {
	readonly batch: PulseChangeBatch = { reset: false, nodes: new Map() };
	dirty = false;

	private entry(node: CoreNode): PulseNodeChange {
		let change = this.batch.nodes.get(node);
		if (!change) {
			change = {};
			this.batch.nodes.set(node, change);
		}
		return change;
	}

	private markTreeAncestors(node: CoreNode): void {
		for (let current = node.parent; current; current = current.parent) {
			if (current.layout?.tree) this.entry(current).subtree = true;
		}
	}

	recordReset(): void {
		this.batch.reset = true;
		this.dirty = true;
	}

	recordProp(node: CoreNode, key: string): void {
		(this.entry(node).props ??= new Set()).add(key);
		this.dirty = true;
		this.markTreeAncestors(node);
	}

	recordHas(node: CoreNode, key: string): void {
		(this.entry(node).has ??= new Set()).add(key);
		this.dirty = true;
	}

	recordKeys(node: CoreNode): void {
		this.entry(node).keys = true;
		this.dirty = true;
	}

	recordSelf(node: CoreNode): void {
		this.entry(node).self = true;
		this.dirty = true;
		this.markTreeAncestors(node);
	}

	recordSubtree(node: CoreNode): void {
		this.entry(node).subtree = true;
		this.dirty = true;
	}

	recordArrayRange(
		node: CoreNode,
		from: number,
		to: number,
		prevLength: number,
		nextLength: number,
	): void {
		if (from >= to && prevLength === nextLength) return;
		const change = this.entry(node);
		const existing = change.arrayRange;
		if (!existing) {
			change.arrayRange = { from, to, prevLength, nextLength };
		} else {
			if (from < existing.from) existing.from = from;
			if (to > existing.to) existing.to = to;
			existing.nextLength = nextLength;
		}
		if (prevLength !== nextLength) change.keys = true;
		this.dirty = true;
		this.markTreeAncestors(node);
	}

	recordRef(id: string): void {
		(this.batch.refs ??= new Set()).add(id);
		this.dirty = true;
	}
}

export function recordFieldSet(
	recorder: PulseChangeRecorder,
	node: CoreNode,
	key: string,
	hadKey: boolean,
	prevValue: unknown,
	prevChild: CoreNode | undefined,
	nextValue: unknown,
	nextChild: CoreNode | undefined,
): void {
	if (node.layout?.counter) {
		const delta =
			(nextValue as number) - ((prevValue as number | undefined) ?? 0);
		if (delta !== 0) recorder.recordSelf(node);
		return;
	}
	if (node.layout?.tree) {
		recorder.recordKeys(node);
		recorder.recordSubtree(node);
		recorder.recordProp(node, key);
		if (!hadKey) recorder.recordHas(node, key);
		return;
	}
	if (node.layout?.treeRole === "node") {
		if (key === "location" || key === "deleted") {
			if (
				!hadKey ||
				prevChild !== nextChild ||
				nextChild !== undefined ||
				!sameLeafValue(prevValue, nextValue)
			) {
				if (node.parent) {
					recorder.recordKeys(node.parent);
					recorder.recordSubtree(node.parent);
				}
			}
			return;
		}
		if (key === "data") {
			if (
				!hadKey ||
				prevChild !== nextChild ||
				nextChild !== undefined ||
				!sameLeafValue(prevValue, nextValue)
			) {
				recorder.recordProp(node, "data");
			}
			return;
		}
	}
	const added = !hadKey;
	if (added) {
		recorder.recordHas(node, key);
		recorder.recordKeys(node);
	}
	if (
		added ||
		prevChild !== nextChild ||
		nextChild !== undefined ||
		!sameLeafValue(prevValue, nextValue)
	) {
		recorder.recordProp(node, key);
	}
}

export function recordFieldDelete(
	recorder: PulseChangeRecorder,
	node: CoreNode,
	key: string,
	hadKey: boolean,
): void {
	if (!hadKey) return;
	if (node.layout?.counter) return;
	if (node.layout?.tree) {
		recorder.recordKeys(node);
		recorder.recordSubtree(node);
	} else if (
		node.layout?.treeRole === "node" &&
		(key === "location" || key === "deleted") &&
		node.parent
	) {
		recorder.recordKeys(node.parent);
		recorder.recordSubtree(node.parent);
	}
	recorder.recordProp(node, key);
	recorder.recordHas(node, key);
	recorder.recordKeys(node);
}

/**
 * Subscribe to granular local and remote change batches on a pulse.
 * Unlike `subscribePulse`, does not call back immediately.
 */
export function subscribePulseChanges(
	pulse: Pulse<any>,
	listener: PulseChangeListener,
): () => void {
	const meta = getPulseMeta(pulse);
	if (meta.destroyed)
		throw new PulseError("CLOSED", "Pulse has been destroyed");
	meta.changeListeners.add(listener);
	return () => {
		meta.changeListeners.delete(listener);
	};
}
