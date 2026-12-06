import type { CoreNode } from "../core/model.js";
import {
	CounterSymbol,
	PulseRefSymbol,
	RichTextSymbol,
} from "../core/values.js";
import { TreeSymbol } from "../core/treeSchema.js";
import {
	MaterializedSymbol,
	type MaterializedInfo,
} from "../pulses/Bindings.js";
import { proxyNode, treeNodeInfo } from "../pulses/nodeRevisions.js";
import type { Pulse } from "../pulses/Pulse.js";
import {
	subscribePulseChanges,
	type PulseChangeBatch,
} from "../pulses/pulseChanges.js";
import { getPulseMeta, PulseMetaSymbol } from "../pulses/PulseMeta.js";

const Raw = Symbol("Raw");
const noop = () => {};

/**
 * Adapter connecting a signal-based reactive framework (Solid, Vue, Svelte, …)
 * to Pulsify's fine-grained reactive views.
 */
export type PulseViewAdapter = {
	/**
	 * Build one tracked dependency slot. Call `subscribe(notify)` when the slot
	 * gains its first live observer (or immediately for eager frameworks like
	 * Vue), and call the returned cleanup once no observer remains. Return the
	 * function `createPulseViews` calls on every tracked read of that slot.
	 */
	createSlot(subscribe: (notify: () => void) => () => void): () => void;
	/** Optional fast check: return `false` outside a tracking scope to skip slot work. */
	isTracking?: () => boolean;
	/** Optional batch wrapper used when triggering multiple slots from one commit. */
	batch?: (run: () => void) => void;
	/**
	 * Optional framework shallow-container tracking symbol (such as Solid's
	 * `$TRACK`), used by list reconcilers like `<For>` to observe direct
	 * container changes without tracking edits to nested child nodes.
	 */
	trackSymbol?: symbol;
};

type SlotEntry = {
	track: () => void;
	notify: (() => void) | undefined;
};

type NodeSlots = {
	props?: Map<string, SlotEntry>;
	has?: Map<string, SlotEntry>;
	keys?: SlotEntry;
	self?: SlotEntry;
	subtree?: SlotEntry;
	shallow?: SlotEntry;
};

const TEXT_READ_GETTERS = new Set<PropertyKey>(["text", "length"]);

const TEXT_READ_METHODS = new Set<PropertyKey>([
	"toString",
	"toJSON",
	"toDelta",
	"anchorAt",
	"indexOf",
	Symbol.toPrimitive,
	Symbol.iterator,
]);

const COUNTER_READ_GETTERS = new Set<PropertyKey>(["value"]);

const COUNTER_READ_METHODS = new Set<PropertyKey>([
	"toJSON",
	Symbol.toPrimitive,
]);

function arrayIndex(key: PropertyKey): number | undefined {
	if (typeof key !== "string") return undefined;
	const n = Number(key);
	return Number.isInteger(n) && n >= 0 && n < 2 ** 32 - 1 && String(n) === key
		? n
		: undefined;
}

function unwrap<T>(value: T): T {
	if (typeof value !== "object" || value === null) return value;
	return (Reflect.get(value, Raw) as T | undefined) ?? value;
}

function encodeMapKey(node: CoreNode, key: unknown): string | undefined {
	const keyCodec = node.layout?.key;
	if (!keyCodec) return undefined;
	try {
		return keyCodec.encode(key);
	} catch {
		return undefined;
	}
}

/**
 * Build the reactive wrapper of a framework whose reactivity follows reads
 * (signals): pass a {@link PulseViewAdapter} for fine-grained per-field,
 * per-index, per-map-key, structural, text, counter, tree, and sub-pulse
 * tracking, or a legacy `tracker(pulse)` callback for coarse per-pulse
 * tracking.
 *
 * The wrapper returns a view of the live pulse, one per pulse: reads are
 * tracked at any depth, and writes go straight to the pulse. A sub-pulse
 * reached through a view is a view too, tracked on its own.
 */
export function createPulseViews(
	adapter: PulseViewAdapter,
): <P extends Pulse<any>>(pulse: P) => P;
export function createPulseViews(
	tracker: (pulse: Pulse<any>) => () => void,
): <P extends Pulse<any>>(pulse: P) => P;
export function createPulseViews(
	input: PulseViewAdapter | ((pulse: Pulse<any>) => () => void),
): <P extends Pulse<any>>(pulse: P) => P {
	if (typeof input === "function") return createCoarsePulseViews(input);
	return createFinePulseViews(input);
}

function createFinePulseViews(
	adapter: PulseViewAdapter,
): <P extends Pulse<any>>(pulse: P) => P {
	const roots = new WeakMap<object, object>();

	const wrap = <P extends Pulse<any>>(input: P): P => {
		const pulse: P = unwrap(input);
		const existingRoot = roots.get(pulse);
		if (existingRoot) return existingRoot as P;

		const meta = getPulseMeta(pulse);
		const nodeSlots = new WeakMap<CoreNode, NodeSlots>();
		const refSlots = new Map<string, SlotEntry>();
		const views = new WeakMap<object, object>();
		const handles = new WeakMap<object, object>();

		let resetNotify: (() => void) | undefined;
		let stopPulse: (() => void) | undefined;

		const onBatch = (batch: PulseChangeBatch): void => {
			const triggers = new Set<() => void>();
			if (batch.reset) {
				if (resetNotify) triggers.add(resetNotify);
			} else {
				for (const [node, change] of batch.nodes) {
					const slots = nodeSlots.get(node);
					if (!slots) continue;
					if (change.self && slots.self?.notify)
						triggers.add(slots.self.notify);
					if (change.keys && slots.keys?.notify)
						triggers.add(slots.keys.notify);
					if (change.subtree && slots.subtree?.notify)
						triggers.add(slots.subtree.notify);
					if (
						slots.shallow?.notify &&
						(change.props ||
							change.has ||
							change.keys ||
							change.arrayRange ||
							change.self)
					)
						triggers.add(slots.shallow.notify);
					if (change.props && slots.props) {
						for (const key of change.props) {
							const slot = slots.props.get(key);
							if (slot?.notify) triggers.add(slot.notify);
						}
					}
					if (change.has && slots.has) {
						for (const key of change.has) {
							const slot = slots.has.get(key);
							if (slot?.notify) triggers.add(slot.notify);
						}
					}
					if (change.arrayRange) {
						const { from, to, prevLength, nextLength } = change.arrayRange;
						if (prevLength !== nextLength) {
							const lenSlot = slots.props?.get("length");
							if (lenSlot?.notify) triggers.add(lenSlot.notify);
							if (slots.keys?.notify) triggers.add(slots.keys.notify);
							if (slots.has && slots.has.size) {
								const minLen = Math.min(prevLength, nextLength);
								const maxLen = Math.max(prevLength, nextLength);
								if (maxLen - minLen < slots.has.size) {
									for (let i = minLen; i < maxLen; i++) {
										const slot = slots.has.get(String(i));
										if (slot?.notify) triggers.add(slot.notify);
									}
								} else {
									for (const [key, slot] of slots.has) {
										const i = arrayIndex(key);
										if (i !== undefined && i >= minLen && i < maxLen) {
											if (slot.notify) triggers.add(slot.notify);
										}
									}
								}
							}
						}
						if (slots.props && slots.props.size && from < to) {
							if (to - from < slots.props.size) {
								for (let i = from; i < to; i++) {
									const slot = slots.props.get(String(i));
									if (slot?.notify) triggers.add(slot.notify);
								}
							} else {
								for (const [key, slot] of slots.props) {
									const i = arrayIndex(key);
									if (i !== undefined && i >= from && i < to) {
										if (slot.notify) triggers.add(slot.notify);
									}
								}
							}
						}
					}
				}
				if (batch.refs && refSlots.size) {
					for (const id of batch.refs) {
						const slot = refSlots.get(id);
						if (slot?.notify) triggers.add(slot.notify);
					}
				}
			}
			if (!triggers.size) return;
			const fire = () => {
				for (const trigger of triggers) trigger();
			};
			if (adapter.batch) adapter.batch(fire);
			else fire();
		};

		const trackReset = adapter.createSlot((notify) => {
			resetNotify = notify;
			if (!meta.destroyed) stopPulse = subscribePulseChanges(pulse, onBatch);
			return () => {
				resetNotify = undefined;
				const stop = stopPulse;
				stopPulse = undefined;
				stop?.();
			};
		});

		const shouldTrack = (): boolean =>
			!adapter.isTracking || adapter.isTracking();

		const slotsOf = (node: CoreNode): NodeSlots => {
			let slots = nodeSlots.get(node);
			if (!slots) {
				slots = {};
				nodeSlots.set(node, slots);
			}
			return slots;
		};

		const trackMapSlot = (map: Map<string, SlotEntry>, key: string): void => {
			const existing = map.get(key);
			if (existing) {
				existing.track();
				return;
			}
			const entry: SlotEntry = { track: noop, notify: undefined };
			entry.track = adapter.createSlot((notify) => {
				entry.notify = notify;
				map.set(key, entry);
				return () => {
					entry.notify = undefined;
					if (map.get(key) === entry) map.delete(key);
				};
			});
			entry.track();
		};

		const trackSingleSlot = (
			slots: NodeSlots,
			field: "keys" | "self" | "subtree" | "shallow",
		): void => {
			const existing = slots[field];
			if (existing) {
				existing.track();
				return;
			}
			const entry: SlotEntry = { track: noop, notify: undefined };
			entry.track = adapter.createSlot((notify) => {
				entry.notify = notify;
				slots[field] = entry;
				return () => {
					entry.notify = undefined;
					if (slots[field] === entry) delete slots[field];
				};
			});
			entry.track();
		};

		const trackProp = (node: CoreNode | undefined, key: string): void => {
			if (!shouldTrack()) return;
			trackReset();
			if (!node) return;
			const slots = slotsOf(node);
			trackMapSlot((slots.props ??= new Map()), key);
		};

		const trackHas = (node: CoreNode | undefined, key: string): void => {
			if (!shouldTrack()) return;
			trackReset();
			if (!node) return;
			const slots = slotsOf(node);
			trackMapSlot((slots.has ??= new Map()), key);
		};

		const trackKeys = (node: CoreNode | undefined): void => {
			if (!shouldTrack()) return;
			trackReset();
			if (!node) return;
			trackSingleSlot(slotsOf(node), "keys");
		};

		const trackSelf = (node: CoreNode): void => {
			if (!shouldTrack()) return;
			trackReset();
			trackSingleSlot(slotsOf(node), "self");
		};

		const trackSubtree = (node: CoreNode): void => {
			if (!shouldTrack()) return;
			trackReset();
			trackSingleSlot(slotsOf(node), "subtree");
		};

		const trackShallow = (node: CoreNode | undefined): void => {
			if (!shouldTrack()) return;
			trackReset();
			if (!node) return;
			trackSingleSlot(slotsOf(node), "shallow");
		};

		const trackRef = (id: string): void => {
			if (!shouldTrack()) return;
			trackReset();
			trackMapSlot(refSlots, id);
		};

		const viewObject = (
			value: object,
			getNode: () => CoreNode | undefined,
			isRoot: boolean,
		): object => {
			const existing = views.get(value);
			if (existing) return existing;
			const proxy = new Proxy(value, {
				get(target, key) {
					if (key === Raw) return target;
					if (key === "__v_skip") return true;
					if (adapter.trackSymbol && key === adapter.trackSymbol) {
						trackShallow(getNode());
						return undefined;
					}
					if (key === PulseMetaSymbol || key === Symbol.toStringTag)
						return Reflect.get(target, key);
					if (key === "then" && isRoot) return undefined;
					const result: unknown = Reflect.get(target, key);
					if (typeof key === "string" && typeof result !== "function")
						trackProp(getNode(), key);
					return read(result);
				},
				has(target, key) {
					const result = Reflect.has(target, key);
					if (typeof key === "string") trackHas(getNode(), key);
					return result;
				},
				ownKeys(target) {
					const keys = Reflect.ownKeys(target);
					trackKeys(getNode());
					return keys;
				},
				getOwnPropertyDescriptor(target, key) {
					const descriptor = Reflect.getOwnPropertyDescriptor(target, key);
					if (typeof key === "string") trackHas(getNode(), key);
					if (!descriptor) return undefined;
					return { ...descriptor, value: read(descriptor.value) };
				},
				set(target, key, next) {
					return Reflect.set(target, key, unwrap(next));
				},
				deleteProperty(target, key) {
					return Reflect.deleteProperty(target, key);
				},
			});
			views.set(value, proxy);
			return proxy;
		};

		const viewArray = (value: unknown[], node: CoreNode): object => {
			const existing = views.get(value);
			if (existing) return existing;
			let proxy: object;
			const mutators: Record<string, (...args: any[]) => unknown> = {
				push: (...items: unknown[]) =>
					(value as any).push(...items.map(unwrap)),
				unshift: (...items: unknown[]) =>
					(value as any).unshift(...items.map(unwrap)),
				pop: () => (value as any).pop(),
				shift: () => (value as any).shift(),
				splice: (start?: number, deleteCount?: number, ...items: unknown[]) =>
					items.length
						? (value as any).splice(start, deleteCount, ...items.map(unwrap))
						: deleteCount !== undefined
							? (value as any).splice(start, deleteCount)
							: start !== undefined
								? (value as any).splice(start)
								: (value as any).splice(),
				reverse: () => {
					(value as any).reverse();
					return proxy;
				},
				sort: (compare?: (a: unknown, b: unknown) => number) => {
					(value as any).sort(compare);
					return proxy;
				},
				fill: (fillValue: unknown, start?: number, end?: number) => {
					(value as any).fill(unwrap(fillValue), start, end);
					return proxy;
				},
				copyWithin: (targetIdx: number, start: number, end?: number) => {
					(value as any).copyWithin(targetIdx, start, end);
					return proxy;
				},
				insert: (start: number, items: unknown[]) =>
					(value as any).insert(start, items.map(unwrap)),
				delete: (start: number, count?: number) =>
					(value as any).delete(start, count),
				move: (from: number, to: number, count?: number) =>
					(value as any).move(from, to, count),
				replaceAll: (items: unknown[]) =>
					(value as any).replaceAll(items.map(unwrap)),
			};
			proxy = new Proxy(value, {
				get(target, key, receiver) {
					if (key === Raw) return target;
					if (key === "__v_skip") return true;
					if (adapter.trackSymbol && key === adapter.trackSymbol) {
						trackShallow(node);
						return undefined;
					}
					if (key === "length") {
						const len = Reflect.get(target, "length");
						trackProp(node, "length");
						return len;
					}
					if (typeof key === "string") {
						if (Object.hasOwn(mutators, key)) return mutators[key];
						const idx = arrayIndex(key);
						if (idx !== undefined) {
							const item = Reflect.get(target, key);
							trackProp(node, key);
							return read(item);
						}
					}
					return Reflect.get(target, key, receiver);
				},
				has(target, key) {
					const result = Reflect.has(target, key);
					if (arrayIndex(key) !== undefined) trackHas(node, key as string);
					return result;
				},
				ownKeys(target) {
					const keys = Reflect.ownKeys(target);
					trackKeys(node);
					return keys;
				},
				getOwnPropertyDescriptor(target, key) {
					const descriptor = Reflect.getOwnPropertyDescriptor(target, key);
					if (key === "length") {
						trackProp(node, "length");
						return descriptor;
					}
					if (arrayIndex(key) !== undefined) trackHas(node, key as string);
					if (!descriptor) return undefined;
					return { ...descriptor, value: read(descriptor.value) };
				},
				set(target, key, next) {
					return Reflect.set(target, key, unwrap(next));
				},
				deleteProperty(target, key) {
					return Reflect.deleteProperty(target, key);
				},
			});
			views.set(value, proxy);
			return proxy;
		};

		const viewMap = (value: Map<unknown, unknown>, node: CoreNode): object => {
			const existing = views.get(value);
			if (existing) return existing;
			let proxy: Map<unknown, unknown>;
			const trackEntry = (key: unknown) => {
				const encoded = encodeMapKey(node, key);
				if (encoded !== undefined) trackProp(node, encoded);
			};
			const entries = function* (): MapIterator<[unknown, unknown]> {
				const iter = value.entries();
				trackKeys(node);
				for (const [k, v] of iter) {
					trackEntry(k);
					yield [k, read(v)];
				}
			};
			const values = function* (): MapIterator<unknown> {
				const iter = value.entries();
				trackKeys(node);
				for (const [k, v] of iter) {
					trackEntry(k);
					yield read(v);
				}
			};
			const methods: Record<PropertyKey, unknown> = {
				has: (key: unknown) => {
					const result = value.has(key);
					const encoded = encodeMapKey(node, key);
					if (encoded !== undefined) trackHas(node, encoded);
					return result;
				},
				get: (key: unknown) => {
					const result = value.get(key);
					const encoded = encodeMapKey(node, key);
					if (encoded !== undefined) trackProp(node, encoded);
					return read(result);
				},
				set: (key: unknown, item: unknown) => {
					value.set(key, unwrap(item));
					return proxy;
				},
				delete: (key: unknown) => value.delete(key),
				clear: () => value.clear(),
				keys: () => {
					const iter = value.keys();
					trackKeys(node);
					return iter;
				},
				entries,
				values,
				[Symbol.iterator]: entries,
				forEach: (
					callback: (
						item: unknown,
						key: unknown,
						map: Map<unknown, unknown>,
					) => void,
					thisArg?: unknown,
				) => {
					const iter = value.entries();
					trackKeys(node);
					for (const [k, v] of iter) {
						trackEntry(k);
						callback.call(thisArg, read(v), k, proxy);
					}
				},
				toJSON: () => {
					const iter = value.entries();
					trackKeys(node);
					const out: [unknown, unknown][] = [];
					for (const [k, v] of iter) {
						trackEntry(k);
						out.push([k, read(v)]);
					}
					return out;
				},
			};
			proxy = new Proxy(value, {
				get(target, key) {
					if (key === Raw) return target;
					if (key === "__v_skip") return true;
					if (adapter.trackSymbol && key === adapter.trackSymbol) {
						trackShallow(node);
						return undefined;
					}
					if (key === "size") {
						const size = target.size;
						trackKeys(node);
						return size;
					}
					if (Object.hasOwn(methods, key)) return methods[key];
					const result: unknown = Reflect.get(target, key, target);
					return typeof result === "function" ? result.bind(target) : result;
				},
			});
			views.set(value, proxy);
			return proxy;
		};

		const viewLeaf = (
			value: object,
			node: CoreNode,
			readGetters: ReadonlySet<PropertyKey>,
			readMethods: ReadonlySet<PropertyKey>,
		): object => {
			const existing = views.get(value);
			if (existing) return existing;
			const methods: Record<PropertyKey, (...args: unknown[]) => unknown> = {};
			for (const key of readMethods) {
				const fn: unknown = Reflect.get(value, key);
				if (typeof fn === "function") {
					methods[key] = (...args: unknown[]) => {
						const result: unknown = fn.apply(value, args);
						trackSelf(node);
						return result;
					};
				}
			}
			// Wrap a mutable shell rather than the frozen leaf so method wrappers keep
			// stable identity without violating non-configurable proxy invariants.
			const proxy = new Proxy(
				{},
				{
					get(_shell, key) {
						if (key === Raw) return value;
						if (key === "__v_skip") return true;
						if (Object.hasOwn(methods, key)) return methods[key];
						const result: unknown = Reflect.get(value, key);
						if (readGetters.has(key)) trackSelf(node);
						return result;
					},
					has(_shell, key) {
						return Reflect.has(value, key);
					},
					ownKeys() {
						return Reflect.ownKeys(value);
					},
					getOwnPropertyDescriptor(_shell, key) {
						const descriptor = Reflect.getOwnPropertyDescriptor(value, key);
						if (!descriptor) return undefined;
						if (Object.hasOwn(methods, key))
							return { ...descriptor, configurable: true, value: methods[key] };
						return { ...descriptor, configurable: true };
					},
					set: () => false,
					deleteProperty: () => false,
					defineProperty: () => false,
					setPrototypeOf: (_shell, proto) =>
						proto === Object.getPrototypeOf(value),
					preventExtensions: () => false,
				},
			);
			views.set(value, proxy);
			return proxy;
		};

		const viewTreeNode = (rawNode: any): object => {
			const existing = views.get(rawNode);
			if (existing) return existing;
			const info = treeNodeInfo(rawNode);
			if (!info) return rawNode;
			const methods: Record<PropertyKey, unknown> = {
				parent: () => {
					const parent = rawNode.parent();
					trackKeys(info.tree);
					return parent && viewTreeNode(parent);
				},
				children: () => {
					const children = rawNode.children();
					trackKeys(info.tree);
					return children.map(viewTreeNode);
				},
				index: () => {
					const idx = rawNode.index();
					trackKeys(info.tree);
					return idx;
				},
				createNode: (data: unknown, index?: number) =>
					viewTreeNode(rawNode.createNode(unwrap(data), index)),
				move: (parent?: unknown, index?: number) =>
					rawNode.move(unwrap(parent), index),
				moveBefore: (sibling: unknown) => rawNode.moveBefore(unwrap(sibling)),
				moveAfter: (sibling: unknown) => rawNode.moveAfter(unwrap(sibling)),
				delete: () => rawNode.delete(),
			};
			const proxy = new Proxy(
				{},
				{
					get(_shell, key) {
						if (key === Raw) return rawNode;
						if (key === "__v_skip") return true;
						if (key === "id") return rawNode.id;
						if (key === "data") {
							const data = rawNode.data;
							const record = info.tree.child(info.id);
							if (record) trackProp(record, "data");
							else trackKeys(info.tree);
							return read(data);
						}
						if (Object.hasOwn(methods, key)) return methods[key];
						return Reflect.get(rawNode, key);
					},
					has(_shell, key) {
						return Reflect.has(rawNode, key);
					},
					ownKeys() {
						return Reflect.ownKeys(rawNode);
					},
					getOwnPropertyDescriptor(_shell, key) {
						const descriptor = Reflect.getOwnPropertyDescriptor(rawNode, key);
						if (!descriptor) return undefined;
						if (Object.hasOwn(methods, key))
							return { ...descriptor, configurable: true, value: methods[key] };
						return { ...descriptor, configurable: true };
					},
					set(_shell, key, next) {
						if (key === "data") {
							rawNode.data = unwrap(next);
							return true;
						}
						return false;
					},
					deleteProperty: () => false,
					defineProperty: () => false,
					setPrototypeOf: (_shell, proto) =>
						proto === Object.getPrototypeOf(rawNode),
					preventExtensions: () => false,
				},
			);
			views.set(rawNode, proxy);
			return proxy;
		};

		const viewTree = (rawTree: any, node: CoreNode): object => {
			const existing = views.get(rawTree);
			if (existing) return existing;
			const methods: Record<PropertyKey, unknown> = {
				roots: () => {
					const list = rawTree.roots();
					trackKeys(node);
					return list.map(viewTreeNode);
				},
				nodes: () => {
					const list = rawTree.nodes();
					trackKeys(node);
					return list.map(viewTreeNode);
				},
				getNode: (id: string) => {
					const found = rawTree.getNode(id);
					trackKeys(node);
					return found && viewTreeNode(found);
				},
				toJSON: () => {
					const json = rawTree.toJSON();
					trackSubtree(node);
					return json;
				},
				snapshot: () => {
					const snap = rawTree.snapshot();
					trackSubtree(node);
					return snap;
				},
				createNode: (data: unknown, parent?: unknown, index?: number) =>
					viewTreeNode(rawTree.createNode(unwrap(data), unwrap(parent), index)),
			};
			const proxy = new Proxy(
				{},
				{
					get(_shell, key) {
						if (key === Raw) return rawTree;
						if (key === "__v_skip") return true;
						if (key === TreeSymbol) return true;
						if (Object.hasOwn(methods, key)) return methods[key];
						return Reflect.get(rawTree, key);
					},
					has(_shell, key) {
						return Reflect.has(rawTree, key);
					},
					ownKeys() {
						return Reflect.ownKeys(rawTree);
					},
					getOwnPropertyDescriptor(_shell, key) {
						const descriptor = Reflect.getOwnPropertyDescriptor(rawTree, key);
						if (!descriptor) return undefined;
						if (Object.hasOwn(methods, key))
							return { ...descriptor, configurable: true, value: methods[key] };
						return { ...descriptor, configurable: true };
					},
					set: () => false,
					deleteProperty: () => false,
					defineProperty: () => false,
					setPrototypeOf: (_shell, proto) =>
						proto === Object.getPrototypeOf(rawTree),
					preventExtensions: () => false,
				},
			);
			views.set(rawTree, proxy);
			return proxy;
		};

		const viewMaterialized = (
			rawPulse: object,
			info: MaterializedInfo,
		): object => {
			const inner = viewObject(info.target, () => meta.model.root, true);
			const { bindings, hidden } = info;
			return new Proxy(rawPulse, {
				get(target, key) {
					if (key === Raw) return target;
					if (key === "__v_skip") return true;
					if (adapter.trackSymbol && key === adapter.trackSymbol) {
						trackShallow(meta.model.root);
						return undefined;
					}
					if (key === PulseMetaSymbol || key === Symbol.toStringTag)
						return Reflect.get(target, key);
					if (key === "then") return undefined;
					if (Object.hasOwn(bindings, key)) {
						const binding = bindings[key];
						if (binding) return read(binding.get(inner));
					}
					return Reflect.get(inner, key);
				},
				has(_target, key) {
					if (Object.hasOwn(bindings, key)) {
						const binding = bindings[key];
						if (binding)
							return (
								binding.sourceKey === undefined ||
								Reflect.has(inner, binding.sourceKey)
							);
					}
					return !hidden.has(key) && Reflect.has(inner, key);
				},
				ownKeys() {
					return [
						...new Set([
							...Reflect.ownKeys(inner).filter((key) => !hidden.has(key)),
							...Reflect.ownKeys(bindings).filter((key) => {
								const binding = bindings[key];
								return (
									binding !== undefined &&
									(binding.sourceKey === undefined ||
										Reflect.has(inner, binding.sourceKey))
								);
							}),
						]),
					];
				},
				getOwnPropertyDescriptor(_target, key) {
					if (Object.hasOwn(bindings, key)) {
						const binding = bindings[key];
						if (binding) {
							if (
								binding.sourceKey !== undefined &&
								!Reflect.has(inner, binding.sourceKey)
							)
								return undefined;
							return {
								configurable: true,
								enumerable: true,
								writable: true,
								value: read(binding.get(info.target)),
							};
						}
					}
					return hidden.has(key)
						? undefined
						: Reflect.getOwnPropertyDescriptor(inner, key);
				},
				set(target, key, next) {
					return Reflect.set(target, key, unwrap(next));
				},
				deleteProperty(target, key) {
					return Reflect.deleteProperty(target, key);
				},
			});
		};

		// Keyed by the cached PulseRef, so lists keyed by identity keep their rows without leaking.
		const handle = (value: any): object => {
			const existing = handles.get(value);
			if (existing) return existing;
			const proxy = new Proxy(value, {
				get(target, key) {
					if (key === Raw) return target;
					if (key === "__v_skip") return true;
					if (key === "pulse") {
						const child = target.pulse;
						trackRef(target.id);
						return child && wrap(child);
					}
					if (key === "load")
						return (options?: unknown) => target.load(options).then(wrap);
					return Reflect.get(target, key);
				},
			});
			handles.set(value, proxy);
			return proxy;
		};

		const read = (value: any): unknown => {
			if (typeof value !== "object" || value === null) return value;
			if (value[PulseRefSymbol]) return handle(value);
			const node = proxyNode(value);
			if (!node) return value;
			if (Array.isArray(value)) return viewArray(value, node);
			if (value instanceof Map) return viewMap(value, node);
			if (value[CounterSymbol])
				return viewLeaf(
					value,
					node,
					COUNTER_READ_GETTERS,
					COUNTER_READ_METHODS,
				);
			if (value[RichTextSymbol])
				return viewLeaf(value, node, TEXT_READ_GETTERS, TEXT_READ_METHODS);
			if (value[TreeSymbol]) return viewTree(value, node);
			if (value[Symbol.toStringTag] === "PulseObject")
				return viewObject(value, () => node, false);
			return value;
		};

		const materialized = Reflect.get(pulse, MaterializedSymbol) as
			MaterializedInfo | undefined;
		const root = materialized
			? viewMaterialized(pulse, materialized)
			: viewObject(pulse, () => meta.model.root, true);
		roots.set(pulse, root);
		return root as P;
	};

	return wrap;
}

function createCoarsePulseViews(
	tracker: (pulse: Pulse<any>) => () => void,
): <P extends Pulse<any>>(pulse: P) => P {
	const roots = new WeakMap<object, object>();
	const wrap = <P extends Pulse<any>>(input: P): P => {
		const pulse: P = unwrap(input);
		const existing = roots.get(pulse);
		if (existing) return existing as P;
		const track = tracker(pulse);
		const views = new WeakMap<object, object>();
		const view = (value: object): object => {
			const existing = views.get(value);
			if (existing) return existing;
			const proxy = new Proxy(value, {
				get(target, key) {
					if (key === Raw) return target;
					if (key === "__v_skip") return true; // Vue must not wrap a view.
					track();
					return read(Reflect.get(target, key));
				},
			});
			views.set(value, proxy);
			return proxy;
		};
		const handles = new WeakMap<object, object>();
		const handle = (value: any): object => {
			const existing = handles.get(value);
			if (existing) return existing;
			const proxy = new Proxy(value, {
				get(target, key) {
					if (key === Raw) return target;
					if (key === "__v_skip") return true;
					if (key === "pulse") {
						track();
						return target.pulse && wrap(target.pulse);
					}
					if (key === "load")
						return (options?: unknown) => target.load(options).then(wrap);
					return Reflect.get(target, key);
				},
			});
			handles.set(value, proxy);
			return proxy;
		};
		const read = (value: any): unknown => {
			if (typeof value !== "object" || value === null) return value;
			if (value[PulseRefSymbol]) return handle(value);
			return Array.isArray(value) ||
				value[Symbol.toStringTag] === "PulseObject" ||
				value[RichTextSymbol] ||
				value[TreeSymbol]
				? view(value)
				: value;
		};
		const root = view(pulse);
		roots.set(pulse, root);
		return root as P;
	};
	return wrap;
}
