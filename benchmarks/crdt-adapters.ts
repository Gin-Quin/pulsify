import * as Y from "yjs";
import { array, object } from "@gin-quin/codec";
import { LoroDoc, LoroList, LoroMap, type VersionVector } from "loro-crdt";
import { Model, s } from "json-joy/lib/json-crdt/index.js";
import { Delta } from "json-joy/lib/json-crdt/delta/Delta.js";
import { Log } from "json-joy/lib/json-crdt/log/Log.js";
import { LogEncoder } from "json-joy/lib/json-crdt/log/codec/LogEncoder.js";
import { LogDecoder } from "json-joy/lib/json-crdt/log/codec/LogDecoder.js";
import { logEncoderOpts } from "json-joy/lib/json-crdt/log/codec/logEncoderOpts.js";
import { logDecoderOpts } from "json-joy/lib/json-crdt/log/codec/logDecoderOpts.js";
import { Patch } from "json-joy/lib/json-crdt-patch/index.js";
import {
	ts,
	type IClockVector,
} from "json-joy/lib/json-crdt-patch/clock/index.js";
import {
	createPulse,
	createPulseScope,
	definePulse,
	destroyPulse,
	getPulseMeta,
	snapshotPulse,
	exportPulseUpdates,
	applyPulseUpdates,
	SUPPORTED_PROTOCOL_VERSIONS,
	versioned,
	type Pulse,
	type PulseProperties,
} from "../packages/pulse/source/index.js";
import { createRuntime } from "../packages/pulse/source/pulses/PulseRuntime.js";
import { defaultPulseOptions } from "../packages/pulse/source/pulses/PulseOptions.js";
import type { PulseVersionVector } from "../packages/pulse/source/connection/PulseVersionVector.js";
import { toNodeBuilder } from "./json-joy-builder.js";
import type { CoreNode } from "../packages/pulse/source/core/model.js";

export type Engine = "pulsify" | "json-joy" | "yjs" | "loro";
export type Item = { value: number; label: string };
export type Data = PulseProperties<"Comparison"> & {
	title: string;
	nested: { count: number };
	items: Item[];
};
// Compile once outside sample timing, as the legacy Definition was. The data
// shape and editable containers are unchanged; only Pulsify's schema knowledge
// is now supplied explicitly, as required by its native engine API.
const shape = object({
	title: "string",
	nested: object({ count: "float64" }),
	items: array(object({ value: "float64", label: "string" })),
});
const Definition = definePulse("Comparison", shape).materialize();
/** The same document keeping every write in its history. */
const VersionedDefinition = definePulse(
	"VersionedComparison",
	versioned(shape),
).materialize();
export const fixture = (size: number): Data => ({
	id: "comparison",
	kind: "Comparison",
	version: 1,
	generation: 0,
	title: "Performance é🌍",
	nested: { count: 0 },
	items: Array.from({ length: size }, (_, value) => ({
		value,
		label: `item-${value}`,
	})),
});
export type Checkpoint = { engine: Engine; value: unknown; dispose(): void };
export type Packet = { frames: Uint8Array[]; bytes: number };
const packet = (frames: Uint8Array[]): Packet => ({
	frames,
	bytes: frames.reduce((sum, frame) => sum + frame.length, 0),
});
const checkpoint = (
	engine: Engine,
	value: unknown,
	dispose = () => {},
): Checkpoint => ({ engine, value, dispose });
function from<T>(engine: Engine, version: Checkpoint): T {
	if (version.engine !== engine) throw new Error("Cross-engine version vector");
	return version.value as T;
}
export interface Replica {
	readonly engine: Engine;
	readCount(): number;
	setCount(value: number): void;
	setTitle(value: string): void;
	setItemValue(index: number, value: number): void;
	append(item: Item): void;
	remove(index: number): void;
	itemCount(): number;
	/** Run several edits as one commit, with the library's own grouping API. */
	transaction(edits: () => void): void;
	snapshot(): Data;
	/** The document as it was at a checkpoint, rebuilt from the history the replica holds. */
	snapshotAt(version: Checkpoint): Data;
	checkpoint(): Checkpoint;
	exportSince(version: Checkpoint): Packet;
	exportFull(): Packet;
	importDelta(bytes: Packet): void;
	/** Import several updates at once, with the library's batch import where it has one. */
	importDeltas(updates: Packet[]): void;
	importFull(bytes: Packet): void;
	dispose(): void;
}
/**
 * direct: Pulsify bypassing its proxies. v1: Yjs V1 encoding.
 * shallow: Loro full exports as shallow snapshots, without history.
 * versioned: Pulsify with a `versioned()` document, json-joy with a patch `Log`
 * synced by patches; both keep their whole history, as Loro always does.
 */
export type Variant = "direct" | "v1" | "shallow" | "versioned";
const noHistory = (): never => {
	throw new Error("This replica keeps no history");
};

export function createReplica(
	engine: Engine,
	data?: Data,
	actor = 65536,
	variant?: Variant,
): Replica {
	switch (engine) {
		case "pulsify":
			return pulseReplica(
				data,
				actor,
				variant === "direct",
				variant === "versioned",
			);
		case "json-joy":
			return nativeReplica(data, actor, variant === "versioned");
		case "yjs":
			return yReplica(data, actor, variant === "v1");
		case "loro":
			return loroReplica(data, actor, variant === "shallow");
	}
}
function pulseReplica(
	data: Data | undefined,
	actor: number,
	direct: boolean,
	history: boolean,
): Replica {
	const definition = history ? VersionedDefinition : Definition;
	const options = {
		...defaultPulseOptions,
		scope: createPulseScope(),
		sessionId: actor,
	};
	const pulse = (
		data
			? createPulse(
					definition,
					{
						id: data.id,
						title: data.title,
						nested: data.nested,
						items: data.items,
					},
					options,
				)
			: createRuntime(definition, "comparison", options)
	) as Pulse<Data>;
	const meta = getPulseMeta(pulse);
	// These caches are resolved outside timed loops by the benchmark runner.
	let nested: Pulse<Data>["nested"] | undefined;
	let nativeNested: CoreNode | undefined;
	const liveNested = () => (nested ??= pulse.nested);
	const rawNested = () =>
		(nativeNested ??= meta.model.root!.children.get("nested")!);
	const encode = (vv: PulseVersionVector) =>
		packet(
			exportPulseUpdates(pulse, vv, {
				peerVersion: SUPPORTED_PROTOCOL_VERSIONS.at(-1)!,
			}),
		);
	const apply = (bytes: Packet) => applyPulseUpdates(pulse, bytes.frames);
	return {
		engine: "pulsify",
		readCount() {
			return direct ? Number(rawNested().data.count) : liveNested().count;
		},
		setCount(value) {
			if (direct) meta.model.set(rawNested(), "count", value);
			else liveNested().count = value;
		},
		setTitle(value) {
			pulse.title = value;
		},
		setItemValue(index, value) {
			pulse.items[index]!.value = value;
		},
		append(value) {
			pulse.items.push(value);
		},
		remove(index) {
			pulse.items.splice(index, 1);
		},
		itemCount() {
			return pulse.items.length;
		},
		transaction(edits) {
			// ponytail: Pulsify has no transaction API; each write commits on its own.
			edits();
		},
		snapshot() {
			return snapshotPulse(pulse) as Data;
		},
		snapshotAt(version) {
			return snapshotPulse(pulse, {
				at: from<PulseVersionVector>("pulsify", version),
			}) as Data;
		},
		checkpoint() {
			return checkpoint("pulsify", meta.log.vector);
		},
		exportSince(version) {
			return encode(from<PulseVersionVector>("pulsify", version));
		},
		exportFull() {
			return encode([]);
		},
		importDelta: apply,
		importDeltas(updates) {
			applyPulseUpdates(
				pulse,
				updates.flatMap((update) => update.frames),
			);
		},
		importFull: apply,
		dispose() {
			destroyPulse(pulse);
		},
	};
}
const logEncoder = new LogEncoder(logEncoderOpts);
const logDecoder = new LogDecoder(logDecoderOpts);
/** Whether a vector has seen every operation of a patch. */
const covers = (vector: IClockVector, patch: Patch) => {
	const id = patch.getId()!;
	return vector.has(ts(id.sid, id.time + patch.span() - 1));
};
/**
 * json-joy, either syncing by state deltas without history or, with `history`,
 * keeping a patch `Log` and syncing by patches so that remote edits enter it.
 */
function nativeReplica(
	data: Data | undefined,
	actor: number,
	history: boolean,
): Replica {
	const created = data
		? Model.create(toNodeBuilder(data), actor)
		: Model.create(undefined, actor);
	let log = history ? Log.fromNewModel(created) : undefined;
	let model: Model = log?.end ?? created;
	model.api.flush();
	let nested: ReturnType<typeof model.api.obj> | undefined;
	const getNested = () => (nested ??= model.api.obj(["nested"]));
	let batching = false;
	const flush = () => {
		if (!batching) model.api.flush();
	};
	return {
		engine: "json-joy",
		readCount() {
			return Number((getNested().view() as Record<string, unknown>)["count"]);
		},
		setCount(value) {
			getNested().set({ count: s.con(value) });
			flush();
		},
		setTitle(value) {
			model.api.obj().set({ title: toNodeBuilder(value) });
			flush();
		},
		setItemValue(index, value) {
			model.api.obj(["items", index]).set({ value: s.con(value) });
			flush();
		},
		append(value) {
			model.api.arr(["items"]).push(toNodeBuilder(value));
			flush();
		},
		remove(index) {
			model.api.arr(["items"]).del(index, 1);
			flush();
		},
		itemCount() {
			return model.api.arr(["items"]).length();
		},
		transaction(edits) {
			batching = true;
			try {
				edits();
			} finally {
				batching = false;
			}
			flush();
		},
		snapshot() {
			return structuredClone(model.view()) as Data;
		},
		snapshotAt(version) {
			if (!log) return noHistory();
			const vector = from<IClockVector>("json-joy", version);
			const past = log.start().clone();
			log.patches.forEach(({ v }) => {
				if (covers(vector, v)) past.applyPatch(v);
			});
			return past.view() as Data;
		},
		checkpoint() {
			return checkpoint("json-joy", model.clock.clone());
		},
		exportSince(version) {
			const vector = from<IClockVector>("json-joy", version);
			if (!log) return packet([model.delta(vector).toBinary()]);
			const frames: Uint8Array[] = [];
			log.patches.forEach(({ v }) => {
				if (!covers(vector, v)) frames.push(v.toBinary());
			});
			return packet(frames);
		},
		exportFull() {
			return packet([
				log
					? logEncoder.encode(log, {
							format: "seq.cbor",
							model: "binary",
							history: "binary",
							noView: true,
						})
					: model.toBinary(),
			]);
		},
		importDelta(bytes) {
			for (const frame of bytes.frames)
				if (log) model.applyPatch(Patch.fromBinary(frame));
				else model.applyDelta(Delta.from(frame));
		},
		importDeltas(updates) {
			// json-joy has no batch import.
			for (const update of updates) this.importDelta(update);
		},
		importFull(bytes) {
			if (bytes.frames.length !== 1) throw new Error("Expected one snapshot");
			if (log) {
				log.destroy();
				log = logDecoder.decode(bytes.frames[0]!, {
					format: "seq.cbor",
					history: true,
				}).history!;
				model = log.end;
				model.setSid(actor);
			} else model = Model.load(bytes.frames[0]!, actor);
			nested = undefined;
		},
		dispose() {
			log?.destroy();
		},
	};
}
function yReplica(data: Data | undefined, actor: number, v1: boolean): Replica {
	const doc = new Y.Doc();
	const encode = v1 ? Y.encodeStateAsUpdate : Y.encodeStateAsUpdateV2;
	const apply = v1 ? Y.applyUpdate : Y.applyUpdateV2;
	// Deterministic, distinct actors within isolated benchmark documents only.
	doc.clientID = actor;
	const root = doc.getMap<unknown>("root");
	if (data)
		doc.transact(() => {
			for (const [key, value] of Object.entries(data))
				if (key !== "nested" && key !== "items") root.set(key, value);
			const nested = new Y.Map<number>();
			nested.set("count", data.nested.count);
			root.set("nested", nested);
			const items = new Y.Array<Y.Map<unknown>>();
			items.insert(
				0,
				data.items.map((item) => new Y.Map<unknown>(Object.entries(item))),
			);
			root.set("items", items);
		});
	let nested: Y.Map<number> | undefined;
	const getNested = () => (nested ??= root.get("nested") as Y.Map<number>);
	const list = () => root.get("items") as Y.Array<Y.Map<unknown>>;
	return {
		engine: "yjs",
		readCount() {
			return getNested().get("count")!;
		},
		setCount(value) {
			getNested().set("count", value);
		},
		setTitle(value) {
			root.set("title", value);
		},
		setItemValue(index, value) {
			list().get(index).set("value", value);
		},
		append(value) {
			list().push([new Y.Map<unknown>(Object.entries(value))]);
		},
		remove(index) {
			list().delete(index, 1);
		},
		itemCount() {
			return list().length;
		},
		transaction(edits) {
			doc.transact(edits);
		},
		snapshot() {
			return root.toJSON() as Data;
		},
		snapshotAt: noHistory,
		checkpoint() {
			return checkpoint("yjs", Y.encodeStateVector(doc));
		},
		exportSince(version) {
			return packet([encode(doc, from<Uint8Array>("yjs", version))]);
		},
		exportFull() {
			return packet([encode(doc)]);
		},
		importDelta(bytes) {
			for (const frame of bytes.frames) apply(doc, frame);
		},
		importDeltas(updates) {
			// Yjs has no batch import; one transaction groups the updates.
			doc.transact(() => {
				for (const update of updates) this.importDelta(update);
			});
		},
		importFull(bytes) {
			for (const frame of bytes.frames) apply(doc, frame);
			nested = undefined;
		},
		dispose() {
			doc.destroy();
		},
	};
}
function loroReplica(
	data: Data | undefined,
	actor: number,
	shallow: boolean,
): Replica {
	const doc = new LoroDoc();
	doc.setPeerId(actor);
	const root = doc.getMap("root");
	let nested: LoroMap | undefined;
	let items: LoroList | undefined;
	if (data) {
		for (const [key, value] of Object.entries(data))
			if (key !== "nested" && key !== "items") root.set(key, value);
		const detachedMap = new LoroMap();
		nested = root.setContainer("nested", detachedMap);
		detachedMap.free();
		nested.set("count", data.nested.count);
		const detachedList = new LoroList();
		items = root.setContainer("items", detachedList);
		detachedList.free();
		for (const item of data.items) append(item);
		doc.commit();
	}
	function getNested(): LoroMap {
		return (nested ??= root.get("nested") as LoroMap);
	}
	function getItems(): LoroList {
		return (items ??= root.get("items") as LoroList);
	}
	function append(value: Item): void {
		const detached = new LoroMap();
		const item = getItems().pushContainer(detached);
		detached.free();
		item.set("value", value.value);
		item.set("label", value.label);
		item.free();
	}
	let batching = false;
	const commit = () => {
		if (!batching) doc.commit();
	};
	return {
		engine: "loro",
		readCount() {
			return Number(getNested().get("count"));
		},
		setCount(value) {
			getNested().set("count", value);
			commit();
		},
		setTitle(value) {
			root.set("title", value);
			commit();
		},
		setItemValue(index, value) {
			const item = getItems().get(index) as LoroMap;
			item.set("value", value);
			item.free();
			commit();
		},
		append(value) {
			append(value);
			commit();
		},
		remove(index) {
			getItems().delete(index, 1);
			commit();
		},
		itemCount() {
			return getItems().length;
		},
		transaction(edits) {
			batching = true;
			try {
				edits();
			} finally {
				batching = false;
			}
			commit();
		},
		snapshot() {
			return root.toJSON() as Data;
		},
		snapshotAt(version) {
			if (shallow) return noHistory();
			doc.checkout(doc.vvToFrontiers(from<VersionVector>("loro", version)));
			try {
				return root.toJSON() as Data;
			} finally {
				doc.checkoutToLatest();
			}
		},
		checkpoint() {
			const vv = doc.oplogVersion();
			return checkpoint("loro", vv, () => vv.free());
		},
		exportSince(version) {
			return packet([
				doc.export({
					mode: "update",
					from: from<VersionVector>("loro", version),
				}),
			]);
		},
		exportFull() {
			return packet([
				doc.export(
					shallow
						? { mode: "shallow-snapshot", frontiers: doc.oplogFrontiers() }
						: { mode: "snapshot" },
				),
			]);
		},
		importDelta(bytes) {
			for (const frame of bytes.frames) doc.import(frame);
		},
		importDeltas(updates) {
			doc.importBatch(updates.flatMap((update) => update.frames));
		},
		importFull(bytes) {
			for (const frame of bytes.frames) doc.import(frame);
		},
		dispose() {
			nested?.free();
			items?.free();
			root.free();
			doc.free();
		},
	};
}
