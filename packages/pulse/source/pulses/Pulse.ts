import type { SynchronizationStatus } from "../connection/SynchronizationStatus.js";
import { PulseError } from "../protocol/errors.js";
import { RichTextSymbol, PulseRefSymbol } from "../core/values.js";
import type { PulseRef } from "./PulseRef.js";
import type { RichText } from "../core/richText.js";
import type { PlainText } from "../core/plainText.js";
import type { Counter } from "../core/counter.js";
import type { Tree } from "../core/tree.js";
import { TreeSymbol, type TreeData } from "../core/treeSchema.js";
import { containsMap, type PulseLayout } from "../core/schema.js";
import type { Pulsify } from "../utilities/pulsify.js";
import { type PulseMeta, PulseMetaSymbol } from "./PulseMeta.js";
import { defaultPulseScope } from "./PulseOptions.js";
import type { PulseProperties } from "./PulseProperties.js";
import type { PulseVersionVector } from "../connection/PulseVersionVector.js";
import { pulseAt } from "./PulseHistory.js";
import { notifyScope } from "./scopeEvents.js";

export const pulses = defaultPulseScope.pulses;
export type Pulse<
	Properties extends PulseProperties<string> = PulseProperties<string>,
> = { [Key in keyof Properties]: Pulsify<Properties[Key]> } & {
	readonly id: Properties["id"];
	readonly kind: Properties["kind"];
	readonly version: number;
	readonly [PulseMetaSymbol]: PulseMeta;
};

export function disconnectPulse(pulse: Pulse<any>): void {
	const meta = pulse[PulseMetaSymbol];
	meta.cancelConnection?.(new PulseError("CLOSED", "Pulse disconnected"));
	for (const connection of meta.connections) connection.close();
	meta.connecting = undefined;
	meta.status = "idle";
}
export function destroyPulse(pulse: Pulse<any>): void {
	const meta = pulse[PulseMetaSymbol];
	if (meta.destroyed) return;
	meta.destroyed = true;
	meta.subPulses?.dispose();
	meta.presence?.dispose();
	disconnectPulse(pulse);
	for (const connection of meta.connections) connection.dispose();
	meta.listeners.clear();
	meta.changeListeners.clear();
	meta.rowListeners.clear();
	meta.statusListeners.clear();
	meta.options.scope.pulses.delete(meta.id);
	if (meta.loaded && !meta.deleted) notifyScope(meta.options.scope, meta.id);
}
/**
 * Follow the synchronization status (`syncing`, `ready`, `synced`, `offline`,
 * `error`, `idle`): called on every change, starting with the current one.
 */
export function subscribePulseStatus<P extends Pulse<any>>(
	pulse: P,
	listener: (status: SynchronizationStatus, pulse: P) => void,
): () => void {
	const meta = pulse[PulseMetaSymbol];
	if (meta.destroyed)
		throw new PulseError("CLOSED", "Pulse has been destroyed");
	const wrapped = (status: SynchronizationStatus) => listener(status, pulse);
	meta.statusListeners.add(wrapped);
	try {
		wrapped(meta.status);
	} catch (error) {
		meta.statusListeners.delete(wrapped);
		throw error;
	}
	return () => meta.statusListeners.delete(wrapped);
}
/** Subscribe synchronously to local and remote changes; first call is immediate. */
export function subscribePulse<P extends Pulse<any>>(
	pulse: P,
	listener: (pulse: P) => void,
): () => void {
	const meta = pulse[PulseMetaSymbol];
	if (meta.destroyed)
		throw new PulseError("CLOSED", "Pulse has been destroyed");
	const wrapped = () => listener(pulse);
	meta.listeners.add(wrapped);
	try {
		wrapped();
	} catch (error) {
		meta.listeners.delete(wrapped);
		throw error;
	}
	return () => meta.listeners.delete(wrapped);
}
type SnapshotTuple<Values extends readonly unknown[]> = {
	-readonly [Key in keyof Values]: PulseSnapshot<Values[Key]>;
};

/** A detached snapshot of the public, materialized model. */
export type PulseSnapshot<Value> = unknown extends Value
	? Value
	: Value extends PulseRef<any>
		? string
		: Value extends RichText | PlainText
			? string
			: Value extends Counter
				? number
				: Value extends Tree<infer Item>
					? TreeData<PulseSnapshot<Item>>
					: Value extends Uint8Array
						? Uint8Array
						: Value extends readonly (infer Item)[]
							? number extends Value["length"]
								? PulseSnapshot<Item>[]
								: SnapshotTuple<Value>
							: Value extends Map<infer Key, infer Item>
								? Map<Key, PulseSnapshot<Item>>
								: Value extends object
									? {
											[
												Key in keyof Value as Key extends string | number
													? Key
													: never
											]: PulseSnapshot<Value[Key]>;
										}
									: Value;
const snapshotFieldCounts = new WeakMap<PulseLayout, number>();
function snapshotFieldCount(layout: PulseLayout): number {
	let count = snapshotFieldCounts.get(layout);
	if (count === undefined) {
		count = layout.fields.length;
		for (const key of ["id", "kind", "version", "generation"])
			if (!layout.fieldsByKey.has(key)) count++;
		snapshotFieldCounts.set(layout, count);
	}
	return count;
}
/**
 * A detached plain copy of the pulse. With `at`, the copy is the document at a
 * version of its history (see `getPulseHistory`) or at a date, with the
 * migrations added since applied to it; the document's schema must then be
 * `versioned()`, with `timestamps` for a date.
 */
export function snapshotPulse<P extends Pulse<any>>(
	pulse: P,
	options: { at?: Date | PulseVersionVector } = {},
): PulseSnapshot<P> {
	if (options.at !== undefined) {
		const past = pulseAt(pulse[PulseMetaSymbol], options.at) as P;
		try {
			return snapshotPulse(past);
		} finally {
			destroyPulse(past);
		}
	}
	const meta = pulse[PulseMetaSymbol];
	if (!meta.definition.materializer) {
		const data = meta.loaded ? meta.model.view() : {};
		const compiled = meta.definition.compiledSchema;
		const layout = meta.model.root?.layout;
		if (
			compiled &&
			layout?.kind === "object" &&
			compiled.layouts[layout.id] === layout &&
			// A map is only a Map through its layout, whatever fields are stored.
			(containsMap(layout) ||
				(data.version === meta.definition.migrations.length + 1 &&
					Object.keys(data).length === snapshotFieldCount(layout)))
		) {
			return layout.snapshot(data, true) as PulseSnapshot<P>;
		}
		// A record root holds its keys beside its metadata, and a map among
		// their values is only a Map through its layout too.
		const element = layout?.kind === "record" ? layout.element : undefined;
		if (element && containsMap(element))
			return Object.fromEntries(
				Object.entries(data).map(([key, value]) => [
					key,
					["id", "kind", "version", "generation"].includes(key)
						? value
						: element.snapshot(value),
				]),
			) as PulseSnapshot<P>;
		return structuredClone(data) as PulseSnapshot<P>;
	}
	const clone = (value: any): any => {
		if (value && typeof value === "object" && value[TreeSymbol])
			return value.snapshot();
		if (value && typeof value === "object" && value[RichTextSymbol])
			return value.toString();
		if (value && typeof value === "object" && value[PulseRefSymbol])
			return value.id;
		if (value instanceof Uint8Array) return new Uint8Array(value);
		if (value instanceof Map)
			return new Map(Array.from(value, ([key, item]) => [key, clone(item)]));
		return value && typeof value === "object"
			? Array.isArray(value)
				? Array.from(value, clone)
				: Object.fromEntries(
						Object.entries(value).map(([key, item]) => [key, clone(item)]),
					)
			: value;
	};
	return clone(pulse);
}
