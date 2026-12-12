import { createCodec, object, type Codec } from "@gin-quin/codec";
import {
	RT_NODE,
	RT_PARENT,
	RT_REDIRECT,
	RT_REMOVED,
	invalidateRichTextStructure,
	isRichTextNode,
	richTextContent,
	trackRichTextAnchor,
} from "./richTextBinding.js";
import { recordTextChange } from "../pulses/nodeRevisions.js";
import {
	recordFieldDelete,
	recordFieldSet,
	sameLeafValue,
	type PulseChangeRecorder,
} from "../pulses/pulseChanges.js";
import {
	validateVector,
	type PulseVersionVector,
} from "../connection/PulseVersionVector.js";
import { MAX_RANGE_MARKS } from "../protocol/limits.js";
import { clockAt } from "../protocol/PatchLog.js";
import { parseNodeId } from "../protocol/compactSet.js";
import { MigrationDriftError, PulseError } from "../protocol/errors.js";
import {
	migrationVersion,
	type MigrationChain,
} from "../migration/MigrationChain.js";
import {
	compilePulseSchema,
	containsMap,
	isKeyed,
	schemaFingerprint,
	widens,
	type CompiledPulseSchema,
	type PulseField,
	type PulseLayout,
} from "./schema.js";
import {
	attributeEntries,
	CorePatch,
	expandEntryRange,
	type CoreField,
	type CoreOperation,
	type CoreScalar,
	type ValueEncoding,
} from "./operations.js";
import {
	assertKey,
	CounterSymbol,
	freezeConstant,
	RichTextSymbol,
	prepareValue,
	validatePrepared,
	type PreparedValue,
} from "./values.js";

export type Stamp = readonly [lamport: number, sid: number, clock: number];
export type CoreEntry = {
	id: string;
	/** Relocation tokens reference an original entry without copying its value. */
	origin?: string;
	after: string;
	stamp: Stamp;
	write: Stamp;
	value: unknown;
	child: CoreNode | undefined;
	deleted: boolean;
	/** Transaction `[sid, clock]` that deleted this entry, for partial state deltas. */
	deletedBy?: readonly [number, number];
	children: CoreEntry[];
	marks: Map<string, { stamp: Stamp; value: unknown }>;
};
/**
 * What a root is built from when a document is restored: the stored value of
 * a past root, and the attributes of the characters of its texts, which the
 * value does not hold.
 */
export type RestoreSource = {
	/** Keys in one order on every replica: the IDs of the nodes follow from it. */
	value: Record<string, unknown>;
	texts: {
		path: string[];
		runs: {
			start: number;
			count: number;
			attributes: Record<string, unknown>;
		}[];
		/**
		 * Characters to delete once they are built: anchors of an editor
		 * binding that were deleted, and still redirect or remove their node.
		 */
		deleted: number[];
	}[];
};
const emptyNodeMap = new Map<string, CoreNode>();
const emptyEntryMap = new Map<string, CoreEntry>();
const emptyEntryArray: CoreEntry[] = [];
/** Unformatted characters share one empty map until `mark` writes to them. */
export const emptyMarks = new Map<string, { stamp: Stamp; value: unknown }>();
const emptyPathSet: ReadonlySet<string> = new Set();
const emptyBumps: readonly [CoreNode, number][] = [];
export class CoreNode {
	private moveMap: Map<string, CoreEntry> | undefined;
	get moves(): ReadonlyMap<string, CoreEntry> {
		return this.moveMap ?? emptyEntryMap;
	}
	setMove(id: string, position: CoreEntry): void {
		(this.moveMap ??= new Map()).set(id, position);
	}
	private childMap: Map<string, CoreNode> | undefined;
	private stampMap: Map<string, Stamp> | undefined;
	get stamps(): Map<string, Stamp> {
		return (this.stampMap ??= new Map());
	}
	readonly entries: Map<string, CoreEntry>;
	readonly heads: CoreEntry[];
	readonly order: CoreEntry[];
	readonly visible: CoreEntry[];
	parent: CoreNode | undefined;
	parentKey: string | undefined;
	proxy: unknown;
	directRevision = 0;
	subtreeRevision = 0;
	treeVersion = 0;
	private treePositionSet: Set<string> | undefined;
	constructor(
		public readonly id: string,
		public readonly kind: "object" | "array" | "text",
		public readonly data: any,
		public layout: PulseLayout | undefined,
		public readonly initialStamp: Stamp,
		wireLayout?: PulseLayout,
	) {
		this.wireLayout = wireLayout ?? layout;
		const object = kind === "object";
		this.entries = object ? emptyEntryMap : new Map();
		this.heads = object ? emptyEntryArray : [];
		this.order = object ? emptyEntryArray : [];
		this.visible = object ? emptyEntryArray : [];
	}
	get children(): ReadonlyMap<string, CoreNode> {
		return this.childMap ?? emptyNodeMap;
	}
	child(key: string): CoreNode | undefined {
		return this.childMap?.get(key);
	}
	setChild(key: string, node: CoreNode): void {
		(this.childMap ??= new Map()).set(key, node);
		if (this.layout?.tree) {
			const position = node.data?.location?.position;
			if (typeof position === "string") this.treePositionSet?.add(position);
		} else if (this.layout?.treeRole === "node" && key === "location") {
			const position = node.data?.position;
			if (typeof position === "string")
				this.parent?.treePositionSet?.add(position);
		}
	}
	removeChild(key: string): void {
		this.childMap?.delete(key);
		if (this.layout?.tree) {
			this.treeVersion++;
			const position = this.data[key]?.location?.position;
			if (typeof position === "string") this.treePositionSet?.delete(position);
		} else if (
			this.layout?.treeRole === "node" &&
			(key === "location" || key === "deleted")
		) {
			const tree = this.parent;
			if (tree) {
				tree.treeVersion++;
				if (key === "location") {
					const position = this.data.location?.position;
					if (typeof position === "string")
						tree.treePositionSet?.delete(position);
				}
			}
		}
	}
	hasTreePosition(position: string): boolean {
		let set = this.treePositionSet;
		if (!set) {
			set = new Set();
			for (const value of Object.values(
				this.data as Record<string, { location: { position: string } }>,
			))
				set.add(value.location.position);
			this.treePositionSet = set;
		}
		return set.has(position);
	}
	resetTreeCache(): void {
		this.treeVersion++;
		this.treePositionSet = undefined;
	}
	readonly wireLayout: PulseLayout | undefined;
}
export const managedFields = new Set(["id", "kind", "version", "generation"]);
export const newer = (a: Stamp, b?: Stamp): boolean =>
	!b ||
	a[0] > b[0] ||
	(a[0] === b[0] && (a[1] > b[1] || (a[1] === b[1] && a[2] > b[2])));
/** Sibling order, newest first: in one transaction, the later operation first. */
export const entryBefore = (a: CoreEntry, b: CoreEntry): boolean =>
	newer(a.stamp, b.stamp) ||
	(a.stamp[0] === b.stamp[0] &&
		a.stamp[1] === b.stamp[1] &&
		a.stamp[2] === b.stamp[2] &&
		parseNodeId(a.id)![2] > parseNodeId(b.id)![2]);
const keyPath = (path: readonly string[]) => JSON.stringify(path);
const generationOf = (root: unknown): number =>
	((root as Record<string, unknown>)["generation"] as number | undefined) ?? 0;
/**
 * A counter node holds one count per actor. Its value is their sum, which its
 * parent's data holds: reading it does not depend on the number of actors.
 */
export function counterValue(node: CoreNode): number {
	const parent = node.parent!;
	return parent.kind === "object"
		? parent.data[node.parentKey!]
		: (parent.entries.get(node.parentKey!)!.value as number);
}

/** ID-addressed LWW object registers and an RGA sequence. Scalars live inline. */
export class CoreModel {
	readonly index: Map<string, CoreNode> = new Map();
	/** Exclusive per-actor clocks covered by state snapshots (Rule 1). */
	readonly stateCoverage: Map<number, number> = new Map();
	/** Transactions whose operations hit a dead target; their absent creations are dead. */
	readonly deadTxs: Set<string> = new Set();
	root: CoreNode | undefined;
	lamport = 0;
	/** The local actor; 0 until `chooseActor` picks it, at the first local write. */
	private actor: number;
	private localClock = 1;
	/** Set by a runtime that decides its actor late; it also sets `nextClock`. */
	chooseActor: (() => number) | undefined;
	readonly schemaId: string;
	readonly encoding: ValueEncoding;
	private readonly rootCodec: Codec<unknown> | undefined;
	/**
	 * The document at a version of its history, which a model does not hold:
	 * its runtime replays the journal. `undefined` when there was none yet.
	 */
	restoreSource:
		((version: PulseVersionVector) => RestoreSource | undefined) | undefined;
	/** Active granular change recorder during a commit/applyRows batch, if observed. */
	changeRecorder: PulseChangeRecorder | undefined;
	/** `time` is the writer's clock, for registers that record it. */
	commit!: (ops: CoreOperation[], hint?: number, time?: number) => void;
	/** `last` makes it a last-value write, which replaces the previous one. */
	commitScalar!: (
		node: CoreNode,
		key: string,
		field: CoreField,
		value: CoreScalar,
		last?: true,
	) => void;
	constructor(
		sid: number,
		public readonly docId: string,
		public readonly kind: string,
		public readonly maxVersion: number,
		public readonly compiled?: CompiledPulseSchema,
		public readonly schemas: readonly (CompiledPulseSchema | undefined)[] = [],
		public readonly migrationChain?: MigrationChain,
	) {
		this.actor = sid;
		const cached = compiled ? prepareCoreSchema(compiled) : undefined;
		this.schemaId =
			migrationChain?.schemaIds[maxVersion - 1] ?? cached?.id ?? "";
		this.rootCodec = cached?.codec;
		this.encoding = {
			encode: (value, op) => {
				if (op.kind === 0)
					return this.rootCodec
						? { layout: 1, data: this.rootCodec.encode(value.value) }
						: { layout: 0, data: unknownCodec.encode(value.value) };
				if (this.maxVersion > 1)
					return { layout: 0, data: unknownCodec.encode(value.value) };
				const layout = this.valueLayout(op, value.value);
				return layout && compiled
					? {
							layout: layout.id + 2,
							data: compiled.encode(layout.id, value.value),
						}
					: { layout: 0, data: unknownCodec.encode(value.value) };
			},
			decode: (layout, data) => {
				if (!layout) return decodeWhole(unknownCodec, data);
				if (layout === 1 && this.rootCodec)
					return ownDecoded(compiled?.root, decodeWhole(this.rootCodec, data));
				if (!compiled)
					throw new PulseError(
						"INCOMPATIBLE_DOCUMENT",
						"Patch requires a schema",
					);
				return ownDecoded(
					compiled.layouts[layout - 2],
					compiled.decode(layout - 2, data),
				);
			},
		};
	}
	schemaFor(id: string): CompiledPulseSchema | undefined {
		if (id === this.schemaId) return this.compiled;
		if (this.migrationChain) {
			const known = this.migrationChain.versions.get(id);
			if (known !== undefined) return this.schemaAtVersion(known);
			const version = migrationVersion(id);
			if (version !== undefined && version > this.maxVersion)
				throw new PulseError(
					"INCOMPATIBLE_DOCUMENT",
					"Document requires a newer migration version",
				);
			if (version !== undefined || this.maxVersion > 1)
				throw this.migrationDrift(
					id,
					version,
					"Migration chain does not match the published history",
				);
			throw new PulseError(
				"INCOMPATIBLE_DOCUMENT",
				"Patch schema does not match the pulse definition",
			);
		}
		for (const schema of this.schemas)
			if ((schema ? schemaFingerprint(schema) : "") === id) return schema;
		throw new PulseError(
			"INCOMPATIBLE_DOCUMENT",
			"Patch schema does not match a supported migration version",
		);
	}
	private migrationDrift(
		received: string,
		version: number | undefined,
		reason: string,
		incomingSnapshot?: unknown,
	): MigrationDriftError {
		return new MigrationDriftError(
			{
				docId: this.docId,
				kind: this.kind,
				version,
				expected:
					version === undefined
						? undefined
						: this.migrationChain?.schemaIds[version - 1],
				received,
				reason,
			},
			incomingSnapshot,
		);
	}
	/** A retired field keeps its last layout and its epoch until it returns. */
	fieldChain(key: string, version: number, root = this.root) {
		let layout: PulseLayout | undefined;
		let epoch = 0;
		for (let v = 1; v <= version; v++) {
			let parent = this.schemaAtVersion(v)?.root;
			if (parent?.variants) {
				// A tagged root has a fixed variant. Its discriminant is a
				// literal in the creation layout, independent of mutable data.
				const tag = root?.wireLayout?.fieldsByKey.get(parent.tagName!)?.layout
					.schema;
				parent =
					typeof tag === "object" && tag._type === "literal"
						? parent.variants.get(String(tag.value))
						: undefined;
			}
			const next = isKeyed(parent)
				? parent.element
				: parent?.fieldsByKey.get(key)?.layout;
			if (!next) continue;
			if (layout && !widens(layout, next)) epoch++;
			layout = next;
		}
		return { layout, epoch };
	}
	/** A journal compares last-value writes by stamp alone, never by epoch. */
	epoch(key: string, version: number, root = this.root): number {
		return root?.parent || version <= 1
			? 0
			: this.fieldChain(key, version, root).epoch;
	}
	/**
	 * How far a write of a root field, made in a schema version, is ahead of
	 * this replica: a root field is won by its epoch, then by its stamp.
	 */
	ahead(
		node: CoreNode,
		key: string,
		version: number,
		prior = this.rootSchemaVersion,
	): number {
		// A write of the replica's own version, the common one, is level with it.
		return version !== prior &&
			node === this.root &&
			this.maxVersion > 1 &&
			!managedFields.has(key)
			? this.epoch(key, version) - this.epoch(key, prior)
			: 0;
	}
	private schemaAtVersion(version: number): CompiledPulseSchema | undefined {
		return version === this.maxVersion &&
			!Object.hasOwn(this.schemas, version - 1)
			? this.compiled
			: this.schemas[version - 1];
	}
	/** Rule 1: a node ID is dead iff it is absent from `index` and its tx is covered. */
	isDead(id: string, extraDeadTxs?: ReadonlySet<string>): boolean {
		if (this.index.has(id)) return false;
		const parts = parseNodeId(id);
		if (!parts) return false;
		if ((this.stateCoverage.get(parts[0]) ?? 0) > parts[1]) return true;
		const tx = `${parts[0]}:${parts[1]}`;
		return this.deadTxs.has(tx) || Boolean(extraDeadTxs?.has(tx));
	}
	private layoutRefs: Map<PulseLayout, [number, number]> | undefined;
	layoutRef(layout: PulseLayout | undefined): [number, number] {
		if (!layout) return [0, 0];
		if (!this.layoutRefs) {
			this.layoutRefs = new Map();
			for (let v = this.maxVersion; v >= 1; v--) {
				const compiled = this.schemaAtVersion(v);
				if (!compiled) continue;
				for (const item of compiled.layouts)
					if (!this.layoutRefs.has(item))
						this.layoutRefs.set(item, [v, item.id]);
			}
		}
		const ref = this.layoutRefs.get(layout);
		if (!ref) throw new PulseError("INCOMPATIBLE_DOCUMENT", "Unknown layout");
		return ref;
	}
	lookupLayout(
		schemaVersion: number,
		layoutId: number,
	): PulseLayout | undefined {
		if (schemaVersion === 0) {
			if (layoutId !== 0)
				throw new PulseError("INVALID_MESSAGE", "Invalid generic layout ID");
			return undefined;
		}
		if (schemaVersion < 1 || schemaVersion > this.maxVersion)
			throw new PulseError(
				"INCOMPATIBLE_DOCUMENT",
				"State requires an unknown schema version",
			);
		const compiled = this.schemaAtVersion(schemaVersion);
		const layout = compiled?.layouts[layoutId];
		if (!layout)
			throw new PulseError("INVALID_MESSAGE", "Unknown layout ID in state");
		return layout;
	}
	rootLayoutAt(version: number): PulseLayout | undefined {
		return version > 0 ? this.schemaAtVersion(version)?.root : undefined;
	}
	getRootState() {
		return {
			root: this.root,
			stamp: this.rootStamp,
			generation: this.rootGeneration,
			schemaVersion: this.rootSchemaVersion,
		};
	}
	setRootState(
		root: CoreNode,
		stamp: Stamp,
		generation: number,
		schemaVersion: number,
	): void {
		this.root = root;
		this.rootStamp = stamp;
		this.rootGeneration = generation;
		this.rootSchemaVersion = schemaVersion;
	}
	retypeRoot(version: number, writes: ReadonlySet<string>): void {
		const { root } = this;
		if (!root) return;
		const creation = this.layoutRef(root.wireLayout)[0];
		const from = this.schemaAtVersion(this.rootSchemaVersion)?.root;
		const to = this.schemaAtVersion(version)?.root;
		// A new epoch replaces the entire key set of a record. In a fixed
		// schema every declared slot (even an unset optional) is captured.
		// An omitted declared slot is a Pulsify 20 in-place migration.
		const fields = resolveLayout(to, root.data)?.fieldsByKey;
		for (const key of new Set([
			...Object.keys(root.data),
			...root.stamps.keys(),
		])) {
			if (writes.has(key)) continue;
			// An unstamped value belongs to the creation row, even if a
			// version-only bump kept it visible until this step retired it.
			const prior = root.stamps.has(key) ? this.rootSchemaVersion : creation;
			if (this.ahead(root, key, version, prior) <= 0) continue;
			// A 20 bump retained this slot, but no write of the new epoch
			// owns it. A real capture must win even over a later old stamp.
			root.stamps.delete(key);
			if (fields?.has(key)) continue;
			root.removeChild(key);
			delete root.data[key];
			this.changeRecorder?.recordProp(root, key);
		}
		this.rootSchemaVersion = version;
		if (to) this.retype(root, to, from);
	}
	syncSequence(node: CoreNode): void {
		if (node.kind === "text") this.syncText(node);
		else this.syncArray(node);
	}
	adoptNode(parent: CoreNode, key: string, child: CoreNode | undefined): void {
		this.adopt(parent, key, child);
		// What a state of another schema brings is typed like what a row builds.
		const layout = child?.layout;
		if (layout && this.compiled?.layouts[layout.id] !== layout)
			this.carry(
				parent,
				key,
				child!,
				this.authorLayout(
					parent,
					this.schemaAtVersion(this.layoutRef(layout)[0]),
				),
			);
	}
	decodeEncoding(id: string): ValueEncoding {
		const compiled = this.schemaFor(id);
		if (compiled === this.compiled) return this.encoding;
		return {
			encode: this.encoding.encode,
			decode: (layout, bytes) => {
				if (!layout) return decodeWhole(unknownCodec, bytes);
				if (!compiled)
					throw new PulseError(
						"INCOMPATIBLE_DOCUMENT",
						"Patch requires a schema",
					);
				if (layout === 1) {
					const cache = prepareCoreSchema(compiled);
					if (!cache.codec)
						throw new PulseError(
							"INCOMPATIBLE_DOCUMENT",
							"Invalid document schema",
						);
					return ownDecoded(compiled.root, decodeWhole(cache.codec, bytes));
				}
				return ownDecoded(
					compiled.layouts[layout - 2],
					compiled.decode(layout - 2, bytes),
				);
			},
		};
	}
	view(): any {
		return this.root?.data;
	}
	/** Reading the actor or its next clock announces a local write: both choose it. */
	get sid(): number {
		if (!this.actor && this.chooseActor) this.actor = this.chooseActor();
		return this.actor;
	}
	get nextClock(): number {
		if (!this.actor) void this.sid;
		return this.localClock;
	}
	set nextClock(value: number) {
		this.localClock = value;
	}
	/** The local actor if one was chosen, without choosing one. */
	get chosenActor(): number {
		return this.actor;
	}
	/** Stop writing under the local actor: the next write chooses another. */
	retireActor(): void {
		this.actor = 0;
		this.localClock = 1;
	}
	get clock(): { sid: number; time: number } {
		return { sid: this.sid, time: this.nextClock };
	}
	isAttached(node: CoreNode): boolean {
		let current = node;
		while (current.parent) {
			const parent = current.parent;
			const key = current.parentKey!;
			if (parent.kind === "object") {
				if (parent.children.get(key) !== current) return false;
			} else {
				const entry = parent.entries.get(key);
				if (!entry || entry.deleted || entry.child !== current) return false;
			}
			current = parent;
		}
		return current === this.root;
	}
	field(node: CoreNode, key: string): CoreField {
		return this.maxVersion > 1
			? key
			: (node.layout?.fieldsByKey.get(key)?.id ?? key);
	}
	fieldKey(node: CoreNode, field: CoreField, layout = node.layout): string {
		// A counter's field is the actor that owns the count.
		const key =
			typeof field === "number"
				? (node.wireLayout?.fields[field]?.key ??
					(node.wireLayout?.counter ? String(field) : undefined))
				: field;
		if (key === undefined)
			throw new PulseError("INVALID_MESSAGE", "Unknown schema field");
		if (typeof field === "string") {
			assertKey(key);
			// A map key has one spelling, so "01" can never shadow 1.
			layout?.key?.decode(key);
		}
		return key;
	}
	set(node: CoreNode, key: string, input: unknown): void {
		const field = this.writableField(node, key);
		this.assertTreeMutation(node, key, false, input);
		const layout =
			field?.layout ?? (isKeyed(node.layout) ? node.layout.element : undefined);
		const child = node.child(key);
		const text = plainTextEdit(layout, child, input);
		if (text !== undefined) return this.setText(child!, text);
		const total = counterEdit(layout, child, input);
		if (total !== undefined)
			return this.addCount(child!, total - (node.data[key] as number));
		if (
			this.maxVersion === 1 &&
			!field?.richText &&
			!layout?.richText &&
			!layout?.constant &&
			!layout?.counter &&
			(input === null ||
				input === undefined ||
				typeof input === "boolean" ||
				typeof input === "number" ||
				typeof input === "string")
		) {
			if (typeof input === "number" && !Number.isFinite(input))
				throw new TypeError("Numbers must be finite");
			if (typeof input === "string" && !input.isWellFormed())
				throw new TypeError("Strings must be valid Unicode");
			const scalar = typeof input === "number" && input === 0 ? 0 : input;
			layout?.assert(scalar);
			this.writeScalar(
				node,
				key,
				field?.id ?? key,
				layout ? (layout.clone(scalar) as CoreScalar) : scalar,
				layout,
			);
			return;
		}
		const value = this.fieldPrepared(
			layout ? layout.prepare(input) : prepareValue(input),
			field ?? layout,
		);
		const op: CoreOperation = {
			kind: 1,
			target: node.id,
			field: this.maxVersion > 1 ? key : (field?.id ?? key),
			value,
		};
		if (this.plain(layout, value) && !this.epoch(key, this.maxVersion, node))
			op.last = true;
		this.commit([op], undefined, layout?.timestamps ? Date.now() : undefined);
	}
	delete(node: CoreNode, key: string): void {
		this.assertWritable(node, key);
		this.assertTreeMutation(node, key, true);
		if (Object.hasOwn(node.data, key)) {
			const layout = this.layoutField(node, key);
			if (!isKeyed(node.layout)) this.validateValue(layout, undefined);
			this.commit(
				[
					{
						kind: 2,
						target: node.id,
						field: this.field(node, key),
						...(layout?.versioned || this.epoch(key, this.maxVersion, node)
							? {}
							: { last: true as const }),
					},
				],
				undefined,
				layout?.timestamps ? Date.now() : undefined,
			);
		}
	}
	/**
	 * Whether a write keeps the last value only: its register has no history
	 * and its value creates no node that another operation could address.
	 */
	private plain(
		layout: PulseLayout | undefined,
		value: PreparedValue,
	): boolean {
		if (
			layout?.versioned ||
			layout?.counter ||
			value.texts.length ||
			value.constants.length
		)
			return false;
		const data = value.value;
		return (
			data === null ||
			typeof data !== "object" ||
			data instanceof Uint8Array ||
			!!layout?.frozen ||
			!!resolveLayout(layout, data)?.frozen
		);
	}
	/** One scalar write: kept when its layout is versioned, the last value otherwise. */
	private writeScalar(
		node: CoreNode,
		key: string,
		field: CoreField,
		value: CoreScalar,
		layout: PulseLayout | undefined,
	): void {
		if (layout?.timestamps)
			this.commit(
				[
					{
						kind: 1,
						target: node.id,
						field,
						value: { value, constants: [], texts: [] },
					},
				],
				undefined,
				Date.now(),
			);
		else
			this.commitScalar(
				node,
				key,
				field,
				value,
				layout?.versioned ? undefined : true,
			);
	}
	splice(
		node: CoreNode,
		start: number,
		count: number,
		input: readonly unknown[],
	): unknown[] {
		if (node.kind !== "array") throw new TypeError("Expected a pulse array");
		if (!this.isAttached(node))
			throw new TypeError("This pulse array has been replaced or removed");
		const tuple = node.layout?.kind === "tuple";
		if (tuple && count !== input.length)
			throw new TypeError("Tuple cardinality is fixed");
		if (count === 1 && input.length === 1) {
			const entry = node.visible[start];
			const layout = tuple
				? node.layout?.elements?.[start]
				: node.layout?.element;
			const text = plainTextEdit(layout, entry?.child, input[0]);
			const total = counterEdit(layout, entry?.child, input[0]);
			if (text !== undefined || total !== undefined) {
				const removed = [entry!.value];
				if (text !== undefined) this.setText(entry!.child!, text);
				else this.addCount(entry!.child!, total! - (entry!.value as number));
				return removed;
			}
		}
		const values = input.map((value, i) => {
			const layout = tuple
				? node.layout?.elements?.[start + i]
				: node.layout?.element;
			return layout ? layout.prepare(value) : prepareValue(value);
		});
		// A stored map is a record of key strings; hand back the Map it stands for.
		const element = node.layout?.element;
		const removed: unknown[] = [],
			deletes: string[] = [];
		for (let i = start; i < start + count; i++) {
			const entry = node.visible[i]!;
			deletes.push(entry.id);
			removed.push(
				element && containsMap(element)
					? element.snapshot(entry.value)
					: structuredClone(entry.value),
			);
		}
		if (tuple && values.length) {
			this.commit(
				values.map((value, i) => ({
					kind: 4,
					target: node.id,
					entry: node.visible[start + i]!.id,
					value,
				})),
			);
		} else if (count === 1 && values.length === 1) {
			this.commit([
				{
					kind: 4,
					target: node.id,
					entry: node.visible[start]!.id,
					value: values[0]!,
				},
			]);
		} else if (count || values.length) {
			this.commit(
				[
					{
						kind: 3,
						target: node.id,
						after: start
							? this.position(node, node.visible[start - 1]!).id
							: "",
						deletes,
						values,
					},
				],
				start,
			);
		}
		return removed;
	}
	/** Add to the local actor's count of a counter: an actor writes only its own. */
	addCount(node: CoreNode, delta: number): void {
		if (!delta) return;
		const sid = this.sid,
			key = String(sid);
		const count = (node.data[key] ?? 0) + delta;
		if (!Number.isSafeInteger(count))
			throw new RangeError("A counter count must stay a safe integer");
		this.writeScalar(node, key, sid, count, node.layout);
	}
	/** A counter's value lives in its parent's data: add what a count changed by. */
	addToCounter(node: CoreNode, delta: number): void {
		this.project(node, counterValue(node) + delta);
	}
	/** Replace the characters `[start, end)` of a plain text in one operation. */
	spliceText(
		node: CoreNode,
		start: number,
		end: number,
		chars: readonly string[],
	): void {
		if (start === end && !chars.length) return;
		this.commit(
			[
				{
					kind: 3,
					target: node.id,
					after: start ? node.visible[start - 1]!.id : "",
					deletes: node.visible.slice(start, end).map((entry) => entry.id),
					values: chars.map((value) => ({ value, constants: [], texts: [] })),
				},
			],
			start,
		);
	}
	/** Edit only the differing middle, so concurrent edits elsewhere survive. */
	setText(node: CoreNode, text: string): void {
		const next = Array.from(text),
			current: readonly string[] = node.data;
		const limit = Math.min(next.length, current.length);
		let start = 0;
		while (start < limit && next[start] === current[start]) start++;
		let tail = 0;
		while (
			tail < limit - start &&
			next[next.length - 1 - tail] === current[current.length - 1 - tail]
		)
			tail++;
		this.spliceText(
			node,
			start,
			current.length - tail,
			next.slice(start, next.length - tail),
		);
	}
	private position(node: CoreNode, entry: CoreEntry): CoreEntry {
		return node.moves.get(entry.id) ?? entry;
	}
	/** `to` is the block's first index in the final array. */
	move(node: CoreNode, from: number, to: number, count = 1): void {
		if (node.kind !== "array" || node.layout?.kind === "tuple")
			throw new TypeError("Moves require a variable-length pulse array");
		if (!this.isAttached(node))
			throw new TypeError("This pulse array has been replaced or removed");
		const size = node.visible.length;
		if (
			![from, to, count].every(Number.isSafeInteger) ||
			from < 0 ||
			count < 0 ||
			from + count > size ||
			to < 0 ||
			to > size - count
		)
			throw new RangeError("Invalid array move range");
		if (!count || from === to) return;
		const entries = node.visible.slice(from, from + count);
		const remaining = node.visible.filter(
			(_, i) => i < from || i >= from + count,
		);
		this.commit([
			{
				kind: 6,
				target: node.id,
				entries: entries.map((entry) => entry.id),
				after: to ? this.position(node, remaining[to - 1]!).id : "",
			},
		]);
	}
	assertWritable(node: CoreNode, key: string): void {
		this.writableField(node, key);
	}
	private assertTreeMutation(
		node: CoreNode,
		key: string,
		remove: boolean,
		value?: unknown,
		covered = false,
	): void {
		const role = node.layout?.treeRole;
		if (
			role === "location" ||
			(role === "tree" &&
				(remove || !key || (!covered && Object.hasOwn(node.data, key)))) ||
			(role === "node" && (remove || (key === "deleted" && value !== true)))
		)
			throw new PulseError(
				"INVALID_MESSAGE",
				"Tree locations are atomic and tree deletion is permanent",
			);
	}
	private writableField(node: CoreNode, key: string) {
		if (node.kind !== "object") throw new TypeError("Expected a pulse object");
		const field = node.layout?.fieldsByKey.get(key);
		if (!field) assertKey(key);
		if (!this.isAttached(node))
			throw new TypeError("This pulse object has been replaced or removed");
		if (node === this.root && managedFields.has(key))
			throw new TypeError(`${key} is managed by Pulsify`);
		if (
			field?.constant ||
			node.layout?.constant ||
			(isKeyed(node.layout) && node.layout.element?.constant)
		)
			throw new TypeError(`${key} is constant`);
		if (node.layout?.kind === "object" && !field)
			throw new TypeError(`Unknown schema property ${key}`);
		return field;
	}
	private fieldPrepared(
		value: PreparedValue,
		field: { constant: boolean; richText: boolean } | undefined,
	): PreparedValue {
		// An optional field that is unset holds nothing to mark.
		if ((!field?.constant && !field?.richText) || value.value === undefined)
			return value;
		return {
			...value,
			constants: field.constant ? [...value.constants, []] : value.constants,
			texts: field.richText ? [...value.texts, []] : value.texts,
		};
	}
	private layoutField(node: CoreNode, key: string): PulseLayout | undefined {
		if (node === this.root && managedFields.has(key)) return undefined;
		return (
			node.layout?.fieldsByKey.get(key)?.layout ??
			(isKeyed(node.layout) ? node.layout.element : undefined)
		);
	}
	private valueLayout(
		op: CoreOperation,
		value: unknown,
	): PulseLayout | undefined {
		if (op.kind === 0) return this.compiled?.root;
		if (op.kind === 10) return;
		const target = this.index.get(op.target);
		if (!target) return;
		if (op.kind === 1)
			return target.layout?.counter
				? target.layout
				: this.layoutField(target, this.fieldKey(target, op.field));
		if (op.kind === 3 || op.kind === 4) return target.layout?.element;
		void value;
		return undefined;
	}
	private validateValue(layout: PulseLayout | undefined, value: unknown): void {
		layout?.assert(value);
	}
	normalize(
		prepared: PreparedValue,
		layout: PulseLayout | undefined,
	): PreparedValue {
		if (!layout) return prepared;
		const next = layout.prepare(prepared.value);
		const result = {
			value: next.value,
			constants: mergePreparedPaths(prepared.constants, next.constants),
			texts: mergePreparedPaths(prepared.texts, next.texts),
		};
		if (result.constants.length || result.texts.length)
			validatePrepared(result);
		return result;
	}
	prepareRoot(
		prepared: PreparedValue,
		compiled = this.compiled,
	): PreparedValue {
		if (!compiled) return prepared;
		const data = prepared.value as Record<string, unknown>;
		const application =
			compiled.root.kind === "literal" || isKeyed(compiled.root)
				? withoutMetadata(data)
				: data;
		const normalized = this.normalize(
			{ ...prepared, value: application },
			compiled.root,
		);
		return {
			...normalized,
			value: {
				...(normalized.value as object),
				id: data["id"],
				kind: data["kind"],
				version: data["version"],
				generation: data["generation"],
			},
		};
	}
	prepareRootInput(data: Record<string, unknown>): PreparedValue {
		if (!this.compiled) return prepareValue(data);
		const application =
			this.compiled.root.kind === "literal" || isKeyed(this.compiled.root)
				? withoutMetadata(data)
				: data;
		const prepared = this.compiled.prepare(application);
		return {
			...prepared,
			value: {
				...(prepared.value as object),
				id: data["id"],
				kind: data["kind"],
				version: data["version"],
				generation: data["generation"],
			},
		};
	}
	/** Preflight all remote changes before the journal advances. No document clone. */
	validate(
		patches: readonly CorePatch[],
		rows: readonly { dependencies: PulseVersionVector }[],
		covered = false,
	): void {
		if (
			!covered &&
			this.maxVersion === 1 &&
			this.validateScalarWrites(patches, rows)
		)
			return;
		let known: Map<string, CoreNode> | undefined;
		let sequences: Map<string, Set<string>> | undefined;
		let treeKeys: Map<string, Set<string>> | undefined;
		let positions: Set<string> | undefined;
		let deadBatchTxs: Set<string> | undefined;
		let versions: Map<string, { value: number; stamp: Stamp }> | undefined;
		let root = this.root;
		let rootStamp = this.rootStamp;
		let rootGeneration = this.rootGeneration;
		for (let i = 0; i < patches.length; i++) {
			const patch = patches[i]!;
			const patchSchema = this.schemaFor(patch.schema);
			// A later operation can refer to nodes and entries created here.
			const track = patches.length > 1 || patch.ops.length > 1;
			// The journal already checked that the vector is sorted by actor.
			const deps = rows[i]!.dependencies;
			const stamp: Stamp = [patch.lamport, patch.sid, patch.clock];
			let treePositions: Set<string> | undefined;
			// The roots whose version this patch writes: any root, current or not.
			let bumps: [CoreNode, number][] | undefined;
			for (const [, clock] of deps) {
				if (clock < 1)
					throw new PulseError("INVALID_MESSAGE", "Invalid dependency");
			}
			let serial = 0;
			let ranged = 0;
			const builds: BuiltValue[] = [];
			const build = (
				value: PreparedValue,
				layout: PulseLayout | undefined,
				documentRoot = false,
				parent?: CoreNode,
				place?: string,
			) => {
				const nodes: CoreNode[] = [];
				const built = this.build(
					value,
					id,
					stamp,
					layout,
					nodes,
					true,
					documentRoot,
					true,
				);
				// Its place, which a later row of another schema is typed from.
				if (built.child && parent) {
					built.child.parent = parent;
					built.child.parentKey = place;
				}
				if (track)
					for (const node of nodes)
						if (!covered || !this.index.has(node.id))
							(known ??= new Map()).set(node.id, node);
				if (!covered)
					builds.push({
						value: built.value,
						child: built.child,
						nodes,
						serialEnd: serial,
					});
				return built;
			};
			const id = () => `${patch.sid}:${patch.clock}:${serial++}`;
			const reference = (ref: string) => {
				const parts = parseNodeId(ref, false);
				if (
					!parts ||
					!(
						(parts[0] === patch.sid && parts[1] === patch.clock) ||
						clockAt(deps, parts[0]) > parts[1]
					)
				)
					throw new PulseError(
						"INVALID_MESSAGE",
						"Operation reference is not causally covered",
					);
			};
			// What an operation declares it allocates is what it allocates.
			let from = 0,
				declared: number | undefined;
			const allocated = () => {
				if (declared !== undefined && serial - from !== declared)
					throw new PulseError("INVALID_MESSAGE", "Wrong declared serials");
			};
			for (const op of patch.ops) {
				allocated();
				from = serial;
				declared = op.serials;
				if (op.kind === 0) {
					this.validateRoot(op.value.value, patch.schema);
					for (const paths of [op.value.constants, op.value.texts])
						for (const path of paths)
							if (path.length && managedFields.has(path[0]!))
								throw new PulseError(
									"INCOMPATIBLE_DOCUMENT",
									"Document metadata cannot carry value markers",
								);
					const created = build(op.value, patchSchema?.root, true);
					if (!created.child || created.child.kind !== "object")
						throw new PulseError(
							"INCOMPATIBLE_DOCUMENT",
							"Document root must be an object",
						);
					const generation = generationOf(op.value.value);
					if (
						generation > rootGeneration ||
						(generation === rootGeneration && newer(stamp, rootStamp))
					) {
						root = created.child;
						rootStamp = stamp;
						rootGeneration = generation;
						(versions ??= new Map()).set(root.id, {
							value: root.data.version as number,
							stamp,
						});
					}
					continue;
				}
				if (op.kind === 10) {
					if (patch.ops.length !== 1)
						throw new PulseError(
							"INVALID_MESSAGE",
							"A restore is alone in its transaction",
						);
					validateVector(op.version);
					if (
						!Number.isSafeInteger(op.generation) ||
						op.generation < 1 ||
						op.version.some(([sid, clock]) => clockAt(deps, sid) < clock)
					)
						throw new PulseError(
							"INVALID_MESSAGE",
							"A restore names a version its writer had",
						);
					let restored: ReturnType<CoreModel["restored"]>;
					try {
						restored = this.restored(op);
					} catch (error) {
						if (
							covered &&
							error instanceof PulseError &&
							error.code === "HISTORY_UNAVAILABLE"
						)
							continue;
						throw error;
					}
					if (!restored) {
						if (covered) continue;
						throw new PulseError(
							"INVALID_MESSAGE",
							"There is no document at the restored version",
						);
					}
					this.validateRoot(restored.value.value);
					const created = build(restored.value, restored.layout, true);
					if (!created.child || created.child.kind !== "object")
						throw new PulseError(
							"INCOMPATIBLE_DOCUMENT",
							"Document root must be an object",
						);
					if (
						op.generation > rootGeneration ||
						(op.generation === rootGeneration && newer(stamp, rootStamp))
					) {
						root = created.child;
						rootStamp = stamp;
						rootGeneration = op.generation;
						(versions ??= new Map()).set(root.id, {
							value: root.data.version as number,
							stamp,
						});
					}
					continue;
				}
				reference(op.target);
				const target = known?.get(op.target) ?? this.index.get(op.target);
				if (!target) {
					if (!this.isDead(op.target, deadBatchTxs))
						throw new PulseError("INVALID_MESSAGE", "Unknown operation target");
					if (
						op.kind === 1 &&
						op.last &&
						(op.value.constants.length || op.value.texts.length)
					)
						throw new PulseError(
							"INVALID_MESSAGE",
							"A last-value write holds a plain value",
						);
					if (op.kind === 3) {
						if (op.after) reference(op.after);
						for (const entry of op.deletes) reference(entry);
					} else if (op.kind === 4) reference(op.entry);
					else if (op.kind === 6) {
						for (const entry of op.entries) reference(entry);
						if (op.after) reference(op.after);
					} else if (op.kind === 12) {
						if (op.after) reference(op.after);
						if (
							typeof op.text !== "string" ||
							!op.text.length ||
							!op.text.isWellFormed()
						)
							throw new PulseError("INVALID_MESSAGE", "Invalid text insertion");
					} else if (op.kind === 13) {
						ranged += op.count;
						if (!(ranged <= MAX_RANGE_MARKS))
							throw new PulseError("INVALID_MESSAGE", "Invalid entry range");
						for (const entry of expandEntryRange(op.first, op.count))
							reference(entry);
					} else if (op.kind === 5) {
						if (op.count !== undefined) {
							ranged +=
								op.count * Math.max(1, Object.keys(op.attributes).length);
							if (!(ranged <= MAX_RANGE_MARKS))
								throw new PulseError("INVALID_MESSAGE", "Invalid entry range");
						}
						for (const entry of attributeEntries(op)) reference(entry);
					}
					serial += op.serials ?? this.deadSerials(op, stamp, patchSchema);
					(deadBatchTxs ??= new Set()).add(`${patch.sid}:${patch.clock}`);
					continue;
				}
				const operationLayout = this.authorLayout(target, patchSchema);
				if (op.kind === 1 || op.kind === 2) {
					if (target.kind !== "object")
						throw new PulseError("INVALID_MESSAGE", "Expected object target");
					const key = this.fieldKey(target, op.field, operationLayout);
					if (target.layout?.counter)
						this.assertCount(
							op.field,
							patch.sid,
							op.kind === 1 ? op.value : undefined,
						);
					this.assertTreeMutation(
						target,
						key,
						op.kind === 2,
						op.kind === 1 ? op.value.value : undefined,
						covered,
					);
					if (target.layout?.tree) {
						let keys = treeKeys?.get(target.id);
						if (!keys)
							(treeKeys ??= new Map()).set(target.id, (keys = new Set()));
						if (keys.has(key) || (!covered && Object.hasOwn(target.data, key)))
							throw new PulseError(
								"INVALID_MESSAGE",
								"Tree node IDs cannot be replaced",
							);
						const prefix = `n${patch.sid}:${patch.clock}`;
						if (
							key !== prefix &&
							(!key.startsWith(`${prefix}:`) ||
								!/^[1-9][0-9]*$/.test(key.slice(prefix.length + 1)))
						)
							throw new PulseError(
								"INVALID_MESSAGE",
								"Tree node IDs must identify their creating transaction",
							);
						keys.add(key);
					}
					if (
						op.kind === 1 &&
						(target.layout?.tree ||
							(target.layout?.treeRole === "node" && key === "location"))
					) {
						const record = op.value.value as {
							location?: { position: string };
							position?: string;
						};
						const position = target.layout?.tree
							? record?.location?.position
							: record?.position;
						const suffix =
							patch.sid.toString(16).padStart(14, "0") +
							patch.clock.toString(16).padStart(14, "0") +
							"0001";
						const tree = target.layout?.tree ? target : target.parent;
						if (
							typeof position !== "string" ||
							!position.endsWith(suffix) ||
							treePositions?.has(position) ||
							(!covered && tree?.hasTreePosition(position))
						)
							throw new PulseError(
								"INVALID_MESSAGE",
								"Tree positions must identify their creating transaction",
							);
						(treePositions ??= new Set()).add(position);
					}
					// Any root carries the managed fields, current or not.
					const metadata = !target.parent && managedFields.has(key);
					if (metadata) {
						if (
							key !== "version" ||
							op.kind !== 1 ||
							!Number.isSafeInteger(op.value.value) ||
							(op.value.value as number) < 1 ||
							(op.value.value as number) > this.maxVersion
						)
							throw new PulseError(
								"INCOMPATIBLE_DOCUMENT",
								"Document metadata is managed by Pulsify",
							);
						if (
							op.kind === 1 &&
							this.migrationChain &&
							patch.schema !==
								this.migrationChain.schemaIds[(op.value.value as number) - 1]
						)
							throw this.migrationDrift(
								patch.schema,
								op.value.value as number,
								"Migration patch identity does not match its target version",
							);
						(bumps ??= []).push([target, op.value.value as number]);
					}
					// What is constant is what the author's schema says is.
					if (
						!managedFields.has(key) &&
						(operationLayout?.constant ||
							operationLayout?.fieldsByKey.get(key)?.constant ||
							(isKeyed(operationLayout) && operationLayout.element?.constant))
					) {
						const version = patch.ops.find(
							(change) =>
								change.kind === 1 &&
								change.target === target.id &&
								this.fieldKey(target, change.field) === "version",
						);
						const next =
							version?.kind === 1 ? (version.value.value as number) : 0;
						const prior = versions?.get(target.id) ?? {
							value: target.data.version as number,
							stamp: target.stamps.get("version") ?? target.initialStamp,
						};
						const concurrent =
							covered ||
							next > prior.value ||
							clockAt(deps, prior.stamp[1]) <= prior.stamp[2];
						// A migration rebuilds what its chain rebuilt, constant or not.
						const captured =
							!target.parent &&
							op.kind === 1 &&
							next >= 2 &&
							next <= this.maxVersion &&
							(this.epoch(key, next, target) > 0 ||
								!this.fieldChain(key, 1, target).layout) &&
							concurrent;
						if (!captured)
							throw new PulseError(
								"INCOMPATIBLE_DOCUMENT",
								"Cannot mutate a constant field",
							);
					}
					if (
						operationLayout?.kind === "object" &&
						!operationLayout.fieldsByKey.has(key) &&
						!metadata
					)
						throw new PulseError("INVALID_MESSAGE", "Unknown schema property");
					const fieldLayout = metadata
						? undefined
						: (operationLayout?.fieldsByKey.get(key)?.layout ??
							(isKeyed(operationLayout) ? operationLayout.element : undefined));
					if (op.kind === 2 && !isKeyed(operationLayout))
						this.validateValue(fieldLayout, undefined);
					if (op.kind === 1) {
						const built = build(
							metadata
								? op.value
								: this.fieldPrepared(
										op.value,
										operationLayout?.fieldsByKey.get(key) ?? fieldLayout,
									),
							fieldLayout,
							false,
							target,
							key,
						);
						// Its row is deleted once replaced: nothing may address into it.
						if (
							op.last &&
							(built.child ||
								op.value.constants.length ||
								op.value.texts.length)
						)
							throw new PulseError(
								"INVALID_MESSAGE",
								"A last-value write holds a plain value",
							);
					}
				} else {
					if (target.kind === "object")
						throw new PulseError("INVALID_MESSAGE", "Expected sequence target");
					let added = sequences?.get(target.id);
					const checkEntry = (entry: string) => {
						reference(entry);
						if (!target.entries.has(entry) && !added?.has(entry))
							throw new PulseError("INVALID_MESSAGE", "Unknown sequence entry");
					};
					const isPosition = (entry: string) =>
						Boolean(target.entries.get(entry)?.origin) || positions?.has(entry);
					if (op.kind === 3) {
						if (op.after) checkEntry(op.after);
						for (const entry of op.deletes) checkEntry(entry);
					} else if (op.kind === 4) {
						checkEntry(op.entry);
					} else if (op.kind === 6) {
						for (const entry of op.entries) checkEntry(entry);
						if (op.after) checkEntry(op.after);
					} else if (op.kind === 12) {
						if (target.kind !== "text")
							throw new PulseError("INVALID_MESSAGE", "Expected text target");
						if (op.after) checkEntry(op.after);
						if (
							typeof op.text !== "string" ||
							!op.text.length ||
							!op.text.isWellFormed()
						)
							throw new PulseError("INVALID_MESSAGE", "Invalid text insertion");
					} else if (op.kind === 13) {
						if (operationLayout?.kind === "tuple")
							throw new PulseError(
								"INVALID_MESSAGE",
								"Tuple cardinality is fixed",
							);
						ranged += op.count;
						if (!(ranged <= MAX_RANGE_MARKS))
							throw new PulseError("INVALID_MESSAGE", "Invalid entry range");
						for (const entry of expandEntryRange(op.first, op.count)) {
							checkEntry(entry);
							if (isPosition(entry))
								throw new PulseError(
									"INVALID_MESSAGE",
									"Cannot mutate a relocation token",
								);
						}
					} else {
						if (op.count !== undefined) {
							// A range is a few bytes: bound the marks it writes instead.
							ranged +=
								op.count * Math.max(1, Object.keys(op.attributes).length);
							if (!(ranged <= MAX_RANGE_MARKS))
								throw new PulseError("INVALID_MESSAGE", "Invalid entry range");
						}
						for (const entry of attributeEntries(op)) checkEntry(entry);
					}
					if (op.kind === 3 && operationLayout?.kind === "tuple")
						throw new PulseError(
							"INVALID_MESSAGE",
							"Tuple cardinality is fixed",
						);
					if (op.kind === 6) {
						if (
							target.kind !== "array" ||
							operationLayout?.kind === "tuple" ||
							!op.entries.length ||
							new Set(op.entries).size !== op.entries.length ||
							op.entries.some(isPosition)
						)
							throw new PulseError("INVALID_MESSAGE", "Invalid array move");
						if (!added)
							(sequences ??= new Map()).set(target.id, (added = new Set()));
						for (const _entry of op.entries) {
							const position = id();
							added.add(position);
							(positions ??= new Set()).add(position);
						}
					} else if (
						(op.kind === 4 && isPosition(op.entry)) ||
						(op.kind === 3 && op.deletes.some(isPosition))
					)
						throw new PulseError(
							"INVALID_MESSAGE",
							"Cannot mutate a relocation token",
						);
					if (op.kind === 3 && op.values.length) {
						if (track && !added)
							(sequences ??= new Map()).set(target.id, (added = new Set()));
						for (const value of op.values) {
							if (
								target.kind === "text" &&
								(typeof value.value !== "string" ||
									Array.from(value.value).length !== 1)
							)
								throw new PulseError(
									"INVALID_MESSAGE",
									"Text entries must be single Unicode characters",
								);
							const entry = id();
							added?.add(entry);
							build(
								value,
								target.kind === "text" ? undefined : operationLayout?.element,
								false,
								target,
								entry,
							);
						}
					}
					if (op.kind === 12) {
						const chars = Array.from(op.text);
						if (!added)
							(sequences ??= new Map()).set(target.id, (added = new Set()));
						for (let i = 0; i < chars.length; i++) added.add(id());
						if (op.attributes !== undefined) {
							if (operationLayout?.plainText)
								throw new PulseError(
									"INVALID_MESSAGE",
									"Formatting requires rich text",
								);
							if (
								!op.attributes ||
								typeof op.attributes !== "object" ||
								Array.isArray(op.attributes)
							)
								throw new PulseError(
									"INVALID_MESSAGE",
									"Invalid text attributes",
								);
							prepareValue(op.attributes);
							ranged +=
								chars.length * Math.max(1, Object.keys(op.attributes).length);
							if (!(ranged <= MAX_RANGE_MARKS))
								throw new PulseError("INVALID_MESSAGE", "Invalid entry range");
						}
					}
					if (op.kind === 4) {
						if (target.kind === "text")
							throw new PulseError(
								"INVALID_MESSAGE",
								"Use text insert and delete",
							);
						build(
							op.value,
							childLayout(target, op.entry, operationLayout),
							false,
							target,
							op.entry,
						);
					}
					if (op.kind === 5) {
						if (target.kind !== "text" || operationLayout?.plainText)
							throw new PulseError(
								"INVALID_MESSAGE",
								"Formatting requires rich text",
							);
						if (
							!op.attributes ||
							typeof op.attributes !== "object" ||
							Array.isArray(op.attributes)
						)
							throw new PulseError(
								"INVALID_MESSAGE",
								"Invalid text attributes",
							);
						prepareValue(op.attributes);
					}
				}
			}
			allocated();
			for (const [root, value] of bumps ?? emptyBumps) {
				const previous = versions?.get(root.id) ?? {
					value: root.data.version as number,
					stamp: root.stamps.get("version") ?? root.initialStamp,
				};
				if (
					value > previous.value ||
					(value === previous.value && newer(stamp, previous.stamp))
				)
					(versions ??= new Map()).set(root.id, { value, stamp });
			}
			if (!covered) this.planned.set(patch, builds);
		}
	}
	/** Narrow run eligibility: scalar object fields with an unchanged v1 schema. */
	scalarColumn(target: string, field: CoreField): PulseLayout | undefined {
		if (this.maxVersion !== 1) return;
		const node = this.index.get(target);
		if (!node || node.kind !== "object") return;
		if (node.layout?.treeRole) return;
		// A count is a float64 register like any other, named by its actor.
		if (node.layout?.counter)
			return typeof field === "number" ? node.layout : undefined;
		const key = this.fieldKey(node, field);
		if (managedFields.has(key)) return;
		const entry = node.layout?.fieldsByKey.get(key),
			layout = entry?.layout;
		if (
			node.layout?.constant ||
			!entry ||
			entry.constant ||
			entry.richText ||
			!layout ||
			layout.constant ||
			layout.richText
		)
			return;
		if (layout.kind !== "float64" && layout.kind !== "string") return;
		return layout;
	}
	/** Same checks as homogeneous validateScalarWrites, shared context once. */
	validateScalarRun(
		run: {
			sid: number;
			clock: number;
			schema: string;
			target: string;
			field: CoreField;
			layout: number;
			external: PulseVersionVector;
		},
		values: readonly CoreScalar[],
	): void {
		const layout = this.scalarColumn(run.target, run.field);
		if (
			!layout ||
			run.schema !== this.schemaId ||
			run.layout !== layout.id + 2
		) {
			if (run.schema !== this.schemaId) this.schemaFor(run.schema);
			throw new PulseError(
				"INCOMPATIBLE_DOCUMENT",
				"Invalid scalar run layout",
			);
		}
		const node = this.index.get(run.target)!;
		const actor = node.initialStamp[1],
			created = node.initialStamp[2];
		const have =
			actor === run.sid
				? run.clock > 1
					? run.clock
					: 0
				: (run.external.find(([sid]) => sid === actor)?.[1] ?? 0);
		if (have <= created)
			throw new PulseError(
				"INVALID_MESSAGE",
				"Operation reference is not causally covered",
			);
		if (node.layout?.counter && run.field !== run.sid)
			throw new PulseError(
				"INVALID_MESSAGE",
				"A counter count is an integer written by its actor",
			);
		for (const value of values) layout.assert(value);
	}

	validateSingle(patch: CorePatch, dependencies: PulseVersionVector): void {
		this.validate([patch], [{ dependencies }]);
	}
	private validateScalarWrites(
		patches: readonly CorePatch[],
		rows: readonly { dependencies: PulseVersionVector }[],
	): boolean {
		for (let i = 0; i < patches.length; i++)
			if (!this.validateScalarWrite(patches[i]!, rows[i]!.dependencies))
				return false;
		return true;
	}
	private validateScalarWrite(
		patch: CorePatch,
		dependencies: PulseVersionVector,
	): boolean {
		const op = patch.ops.length === 1 ? patch.ops[0] : undefined;
		if (
			op?.kind !== 1 ||
			op.value.constants.length ||
			op.value.texts.length ||
			(op.value.value !== null && typeof op.value.value === "object")
		)
			return false;
		if (patch.schema !== this.schemaId) return false;
		const node = this.index.get(op.target);
		if (!node) return false;
		if (node.kind !== "object")
			throw new PulseError("INVALID_MESSAGE", "Expected object target");
		const actor = node.initialStamp[1],
			clock = node.initialStamp[2];
		let covered = false;
		for (const [sid, time] of dependencies)
			if (sid === actor && time > clock) {
				covered = true;
				break;
			}
		if (!covered)
			throw new PulseError(
				"INVALID_MESSAGE",
				"Operation reference is not causally covered",
			);
		const key = this.fieldKey(node, op.field);
		if (node.layout?.counter) this.assertCount(op.field, patch.sid, op.value);
		this.assertTreeMutation(node, key, false, op.value.value);
		const field = node.layout?.fieldsByKey.get(key);
		if (
			node === this.root &&
			managedFields.has(key) &&
			(key !== "version" || op.value.value !== 1)
		)
			throw new PulseError(
				"INCOMPATIBLE_DOCUMENT",
				"Document metadata is managed by Pulsify",
			);
		const layout = this.layoutField(node, key);
		if (
			(!managedFields.has(key) && node.layout?.constant) ||
			field?.constant ||
			layout?.constant
		)
			throw new PulseError(
				"INCOMPATIBLE_DOCUMENT",
				"Cannot mutate a constant field",
			);
		if (field?.richText || layout?.richText || layout?.counter) return false;
		if (
			node.layout?.kind === "object" &&
			!field &&
			!(node === this.root && managedFields.has(key))
		)
			throw new PulseError("INVALID_MESSAGE", "Unknown schema property");
		this.validateValue(layout, op.value.value);
		return true;
	}
	/** A counter holds one count per actor, and each actor writes only its own. */
	private assertCount(
		field: CoreField,
		sid: number,
		value: PreparedValue | undefined,
	): void {
		if (
			field !== sid ||
			!value ||
			value.constants.length ||
			value.texts.length ||
			!Number.isSafeInteger(value.value)
		)
			throw new PulseError(
				"INVALID_MESSAGE",
				"A counter count is an integer written by its actor",
			);
	}
	private readonly planned = new WeakMap<CorePatch, BuiltValue[]>();
	private rootStamp: Stamp | undefined;
	/**
	 * A restore writes a root of the next generation, which replaces the root
	 * it was made from whatever their stamps: edits addressed to an older
	 * generation never reach the document again.
	 */
	private rootGeneration = 0;
	private rootSchemaVersion = 0;
	validateRoot(value: unknown, schema?: string): void {
		const data = value as Record<string, unknown>;
		if (
			!data ||
			typeof data !== "object" ||
			Array.isArray(data) ||
			data["id"] !== this.docId ||
			data["kind"] !== this.kind ||
			!Number.isSafeInteger(data["version"]) ||
			(data["version"] as number) < 1 ||
			(data["version"] as number) > this.maxVersion ||
			!Number.isSafeInteger(data["generation"]) ||
			(data["generation"] as number) < 0
		)
			throw new PulseError(
				"INCOMPATIBLE_DOCUMENT",
				"Document identity, kind or migration version is incompatible",
			);
		if (schema !== undefined) {
			const expected = this.schemaAtVersion(data["version"] as number);
			const identity =
				this.migrationChain?.schemaIds[(data["version"] as number) - 1] ??
				(expected ? schemaFingerprint(expected) : "");
			if (schema !== identity) {
				if (this.migrationChain)
					throw this.migrationDrift(
						schema,
						data["version"] as number,
						"Root schema does not match its stored version",
						value,
					);
				throw new PulseError(
					"INCOMPATIBLE_DOCUMENT",
					"Root schema does not match its stored version",
				);
			}
		}
	}
	apply(patch: CorePatch, hint?: number): void {
		const patchSchema = this.schemaFor(patch.schema);
		const patchVersion =
			this.maxVersion > 1
				? this.schemas.indexOf(patchSchema) + 1 || this.maxVersion
				: 1;
		this.lamport = Math.max(this.lamport, patch.lamport);
		// The raw fields: applying remote rows must not choose the actor.
		if (patch.sid === this.actor)
			this.localClock = Math.max(this.localClock, patch.clock + 1);
		const recorder = this.changeRecorder;
		const stamp: Stamp = [patch.lamport, patch.sid, patch.clock];
		const single = patch.ops.length === 1 ? patch.ops[0] : undefined;
		if (
			this.maxVersion === 1 &&
			single?.kind === 1 &&
			!this.planned.get(patch)?.[0]?.child &&
			!single.value.constants.length &&
			!single.value.texts.length &&
			(single.value.value === null || typeof single.value.value !== "object")
		) {
			const node = this.index.get(single.target);
			if (!node) {
				if (this.isDead(single.target)) {
					this.deadTxs.add(`${patch.sid}:${patch.clock}`);
					this.planned.delete(patch);
					return;
				}
				throw new PulseError("INVALID_MESSAGE", "Unknown operation target");
			}
			const key = this.fieldKey(node, single.field);
			const layout = this.layoutField(node, key);
			// A number assigned to a counter field builds its node below.
			if (!layout?.counter) {
				if (newer(stamp, node.stamps.get(key) ?? node.initialStamp)) {
					const hadKey = recorder ? Object.hasOwn(node.data, key) : false;
					const prevValue = recorder ? node.data[key] : undefined;
					const prevChild = recorder ? node.child(key) : undefined;
					node.stamps.set(key, stamp);
					node.removeChild(key);
					const value =
						layout?.kind === "float32"
							? Math.fround(single.value.value as number)
							: single.value.value;
					if (node.layout?.counter)
						this.addToCounter(node, (value as number) - (node.data[key] ?? 0));
					node.data[key] = value;
					if (recorder)
						recordFieldSet(
							recorder,
							node,
							key,
							hadKey,
							prevValue,
							prevChild,
							value,
							undefined,
						);
				}
				this.planned.delete(patch);
				return;
			}
		}
		let serial = 0;
		const id = () => `${patch.sid}:${patch.clock}:${serial++}`;
		const planned = this.planned.get(patch);
		let builtIndex = 0;
		const build = (
			value: PreparedValue,
			layout: PulseLayout | undefined,
			documentRoot = false,
			parent?: CoreNode,
			place?: string,
		) => {
			const staged = planned?.[builtIndex++];
			if (staged) {
				serial = staged.serialEnd;
				for (const node of staged.nodes) this.index.set(node.id, node);
				return staged;
			}
			const built = this.build(
				value,
				id,
				stamp,
				layout,
				this.index,
				false,
				documentRoot,
			);
			if (built.child && parent) {
				built.child.parent = parent;
				built.child.parentKey = place;
			}
			return built;
		};
		let dirtyText: CoreNode | undefined;
		let dirtyTexts: Set<CoreNode> | undefined;
		let dirtyArray: CoreNode | undefined;
		let dirtyArrays: Set<CoreNode> | undefined;
		const markDirtyText = (target: CoreNode) => {
			if (dirtyTexts) dirtyTexts.add(target);
			else if (!dirtyText) dirtyText = target;
			else if (dirtyText !== target) dirtyTexts = new Set([dirtyText, target]);
		};
		const markDirtyArray = (target: CoreNode) => {
			if (dirtyArrays) dirtyArrays.add(target);
			else if (!dirtyArray) dirtyArray = target;
			else if (dirtyArray !== target)
				dirtyArrays = new Set([dirtyArray, target]);
		};
		const flushDirtyArray = (target: CoreNode) => {
			if (dirtyArrays) {
				if (dirtyArrays.delete(target)) this.syncArray(target);
			} else if (dirtyArray === target) {
				dirtyArray = undefined;
				this.syncArray(target);
			}
		};
		// The author's own allocations, which it may have to declare.
		const starts =
			patch.sid === this.actor && patch.ops.length > 1
				? ([] as number[])
				: undefined;
		for (const op of patch.ops) {
			starts?.push(serial);
			if (op.kind === 0) {
				const built = build(op.value, patchSchema?.root, true);
				const generation = generationOf(built.value);
				if (
					generation > this.rootGeneration ||
					(generation === this.rootGeneration && newer(stamp, this.rootStamp))
				) {
					this.root = built.child;
					this.rootStamp = stamp;
					this.rootGeneration = generation;
					this.rootSchemaVersion = (built.value as Record<string, unknown>)[
						"version"
					] as number;
					recorder?.recordReset();
				}
				continue;
			}
			if (op.kind === 10) {
				const restored = this.restored(op);
				if (!restored) continue;
				const built = build(restored.value, restored.layout, true);
				if (
					op.generation > this.rootGeneration ||
					(op.generation === this.rootGeneration &&
						newer(stamp, this.rootStamp))
				) {
					this.root = built.child;
					this.rootStamp = stamp;
					this.rootGeneration = op.generation;
					this.rootSchemaVersion = (built.value as Record<string, unknown>)[
						"version"
					] as number;
					recorder?.recordReset();
				}
				for (const { path, runs, deleted } of restored.texts) {
					let text = built.child;
					for (const key of path)
						text =
							text?.kind === "object"
								? text.child(key)
								: text?.visible[Number(key)]?.child;
					if (text?.kind !== "text") continue;
					const entries = [...text.visible];
					for (const { start, count, attributes } of runs)
						this.mark(
							text,
							entries.slice(start, start + count),
							attributes,
							stamp,
						);
					this.remove(
						text,
						deleted.map((index) => entries[index]!.id),
						stamp,
					);
					this.syncText(text);
				}
				continue;
			}
			const node = this.index.get(op.target);
			if (!node) {
				if (this.isDead(op.target)) {
					this.deadTxs.add(`${patch.sid}:${patch.clock}`);
					serial += op.serials ?? this.deadSerials(op, stamp, patchSchema);
					continue;
				}
				throw new PulseError("INVALID_MESSAGE", "Unknown operation target");
			}
			// A 20 bump could keep the very same nodes under a rebuilt
			// field. They are still addressable, but older edits no longer
			// affect the field. Consume any builds staged by validation.
			if (patchVersion < this.rootSchemaVersion && node.parent) {
				let field = node;
				while (field.parent?.parent) field = field.parent;
				const key = field.parentKey!;
				if (
					field.parent === this.root &&
					this.root?.child(key) === field &&
					this.ahead(this.root, key, patchVersion) < 0
				) {
					const count =
						op.kind === 3
							? op.values.length
							: Number(op.kind === 1 || op.kind === 4);
					builtIndex += count;
					const last = count ? planned?.[builtIndex - 1] : undefined;
					serial =
						last?.serialEnd ??
						serial + (op.serials ?? this.deadSerials(op, stamp, patchSchema));
					this.deadTxs.add(`${patch.sid}:${patch.clock}`);
					continue;
				}
			}
			if (op.kind === 1 || op.kind === 2) {
				const operationLayout = this.authorLayout(node, patchSchema);
				const key = this.fieldKey(node, op.field, operationLayout);
				const metadata = !node.parent && managedFields.has(key);
				const field = metadata
					? undefined
					: operationLayout?.fieldsByKey.get(key);
				const fieldLayout = metadata
					? undefined
					: (field?.layout ??
						(isKeyed(operationLayout) ? operationLayout.element : undefined));
				const built =
					op.kind === 1
						? build(
								metadata
									? op.value
									: this.fieldPrepared(op.value, field ?? fieldLayout),
								fieldLayout,
								false,
								node,
								key,
							)
						: { value: undefined, child: undefined };
				const ahead = this.ahead(node, key, patchVersion);
				const write =
					metadata && key === "version"
						? op.kind === 1 &&
							((op.value.value as number) > (node.data.version as number) ||
								(op.value.value === node.data.version &&
									newer(stamp, node.stamps.get(key) ?? node.initialStamp)))
						: ahead > 0 ||
							(!ahead &&
								newer(stamp, node.stamps.get(key) ?? node.initialStamp));
				// A version-only 20 row can only relabel a value that still
				// fits. If a concurrent edit broke that assumption, leave the
				// old version for the ordinary local migration to capture.
				if (
					write &&
					single &&
					node === this.root &&
					key === "version" &&
					patchVersion > this.rootSchemaVersion
				) {
					try {
						if (
							operationLayout?.fields.some(
								({ key, layout }) =>
									this.ahead(node, key, patchVersion) > 0 &&
									!canRelabel(
										node.child(key),
										layout.assert(node.data[key]),
										layout,
									),
							)
						)
							continue;
					} catch (error) {
						if (error instanceof TypeError) continue;
						throw error;
					}
				}
				if (write) {
					const hadKey = recorder ? Object.hasOwn(node.data, key) : false;
					const prevValue = recorder ? node.data[key] : undefined;
					const prevChild = recorder ? node.child(key) : undefined;
					node.stamps.set(key, stamp);
					node.removeChild(key);
					if (op.kind === 1 && node.layout?.counter) {
						if (node.parent) flushDirtyArray(node.parent);
						this.addToCounter(
							node,
							(built.value as number) - (node.data[key] ?? 0),
						);
					}
					if (op.kind === 2) {
						delete node.data[key];
						if (recorder) recordFieldDelete(recorder, node, key, hadKey);
					} else {
						node.data[key] = built.value;
						this.adopt(node, key, built.child);
						if (recorder)
							recordFieldSet(
								recorder,
								node,
								key,
								hadKey,
								prevValue,
								prevChild,
								built.value,
								built.child,
							);
						// What a migration builds is of the schema its row moves to.
						if (
							built.child &&
							operationLayout !== node.layout &&
							patchVersion <= this.rootSchemaVersion
						)
							this.carry(node, key, built.child, operationLayout);
					}
				}
			} else if (op.kind === 3) {
				flushDirtyArray(node);
				const isText = node.kind === "text";
				let structural = false;
				const deletedEntries: CoreEntry[] = [];
				if (isText && op.deletes.length) {
					for (let i = 0; i < op.deletes.length; i++) {
						const entry = node.entries.get(op.deletes[i]!);
						if (entry && !entry.deleted) {
							if (isRichTextNode(entry)) {
								structural = true;
								invalidateRichTextStructure(node);
							}
							if (!structural) deletedEntries.push(entry);
						}
					}
				}
				const prevLength = !isText && recorder ? node.visible.length : 0;
				const minDeleted = this.remove(node, op.deletes, stamp);
				if (!isText && recorder && minDeleted >= 0)
					recorder.recordArrayRange(
						node,
						minDeleted,
						prevLength,
						prevLength,
						node.visible.length,
					);
				const count = op.values.length;
				let insertedEntries: CoreEntry[] = emptyEntryArray;
				if (count) {
					const operationLayout = isText
						? undefined
						: this.authorLayout(node, patchSchema);
					const elementLayout = operationLayout?.element;
					const entries: CoreEntry[] = new Array(count);
					let after = op.after;
					for (let i = 0; i < count; i++) {
						const entryId = id();
						const built = build(
							op.values[i]!,
							elementLayout,
							false,
							node,
							entryId,
						);
						if (built.child && operationLayout !== node.layout)
							this.carry(node, entryId, built.child, operationLayout);
						entries[i] = {
							id: entryId,
							after,
							stamp,
							write: stamp,
							value: built.value,
							child: built.child,
							deleted: false,
							children: [],
							marks: emptyMarks,
						};
						after = entryId;
					}
					this.insertRun(node, entries, hint);
					insertedEntries = entries;
				}
				if (isText) {
					if (recorder && (minDeleted >= 0 || insertedEntries.length > 0))
						recorder.recordSelf(node);
					recordTextChange(
						node,
						structural,
						insertedEntries,
						deletedEntries,
						emptyEntryArray,
					);
				}
			} else if (op.kind === 12) {
				const chars = Array.from(op.text);
				const count = chars.length;
				const entries: CoreEntry[] = new Array(count);
				let after = op.after;
				for (let i = 0; i < count; i++) {
					const entryId = id();
					entries[i] = {
						id: entryId,
						after,
						stamp,
						write: stamp,
						value: chars[i]!,
						child: undefined,
						deleted: false,
						children: [],
						marks: emptyMarks,
					};
					after = entryId;
				}
				this.insertRun(node, entries, hint);
				const attrs = op.attributes;
				if (attrs) this.mark(node, entries, attrs, stamp);
				const structural =
					attrs !== undefined &&
					(Object.hasOwn(attrs, RT_NODE) ||
						Object.hasOwn(attrs, RT_REDIRECT) ||
						Object.hasOwn(attrs, RT_REMOVED));
				if (structural) invalidateRichTextStructure(node);
				if (recorder && count) recorder.recordSelf(node);
				recordTextChange(
					node,
					structural,
					entries,
					emptyEntryArray,
					emptyEntryArray,
				);
			} else if (op.kind === 13) {
				flushDirtyArray(node);
				const ids: string[] = [];
				const isText = node.kind === "text";
				let structural = false;
				const deletedEntries: CoreEntry[] = [];
				for (const entryId of expandEntryRange(op.first, op.count)) {
					ids.push(entryId);
					if (isText) {
						const entry = node.entries.get(entryId);
						if (entry && !entry.deleted) {
							if (isRichTextNode(entry)) {
								structural = true;
								invalidateRichTextStructure(node);
							}
							if (!structural && deletedEntries.length <= 256)
								deletedEntries.push(entry);
						}
					}
				}
				const prevLength = !isText && recorder ? node.visible.length : 0;
				const minDeleted = this.remove(node, ids, stamp);
				if (!isText && recorder && minDeleted >= 0)
					recorder.recordArrayRange(
						node,
						minDeleted,
						prevLength,
						prevLength,
						node.visible.length,
					);
				if (isText) {
					if (recorder && minDeleted >= 0) recorder.recordSelf(node);
					recordTextChange(
						node,
						structural,
						emptyEntryArray,
						deletedEntries,
						emptyEntryArray,
					);
				}
			} else if (op.kind === 4) {
				flushDirtyArray(node);
				const entry = node.entries.get(op.entry)!;
				const operationLayout = this.authorLayout(node, patchSchema);
				const built = build(
					op.value,
					childLayout(node, op.entry, operationLayout),
					false,
					node,
					op.entry,
				);
				if (newer(stamp, entry.write)) {
					const prevValue = recorder ? entry.value : undefined;
					const prevChild = recorder ? entry.child : undefined;
					entry.write = stamp;
					entry.value = built.value;
					entry.child = built.child;
					this.adopt(node, entry.id, built.child);
					if (built.child && operationLayout !== node.layout)
						this.carry(node, entry.id, built.child, operationLayout);
					if (!entry.deleted) {
						const idx = node.visible.indexOf(entry);
						node.data[idx] = built.value;
						if (
							recorder &&
							(prevChild !== built.child ||
								built.child !== undefined ||
								!sameLeafValue(prevValue, built.value))
						)
							recorder.recordProp(node, String(idx));
					}
				}
			} else if (op.kind === 6) {
				const count = op.entries.length;
				if (count) {
					const positions: CoreEntry[] = new Array(count);
					let after = op.after;
					for (let i = 0; i < count; i++) {
						const entryId = op.entries[i]!;
						const position: CoreEntry = {
							id: id(),
							origin: entryId,
							after,
							stamp,
							write: stamp,
							value: undefined,
							child: undefined,
							deleted: false,
							children: [],
							marks: emptyMarks,
						};
						const prior = node.moves.get(entryId);
						if (!prior || newer(stamp, prior.stamp) || stamp === prior.stamp)
							node.setMove(entryId, position);
						positions[i] = position;
						after = position.id;
					}
					this.insertRun(node, positions, undefined, true);
					markDirtyArray(node);
				}
			} else {
				const entries: CoreEntry[] = [];
				let structural =
					Object.hasOwn(op.attributes, RT_NODE) ||
					Object.hasOwn(op.attributes, RT_PARENT) ||
					Object.hasOwn(op.attributes, RT_REDIRECT) ||
					Object.hasOwn(op.attributes, RT_REMOVED);
				for (const entryId of attributeEntries(op)) {
					const entry = node.entries.get(entryId)!;
					if (!structural && isRichTextNode(entry)) structural = true;
					entries.push(entry);
				}
				if (structural) invalidateRichTextStructure(node);
				const marked = this.mark(node, entries, op.attributes, stamp);
				if (recorder && marked) recorder.recordSelf(node);
				recordTextChange(
					node,
					structural,
					emptyEntryArray,
					emptyEntryArray,
					entries,
				);
			}
			if (node.kind === "text") markDirtyText(node);
		}
		if (starts) this.declare(patch, [...starts, serial], stamp);
		if (dirtyArrays) {
			for (const array of dirtyArrays) this.syncArray(array);
		} else if (dirtyArray) {
			this.syncArray(dirtyArray);
		}
		if (dirtyTexts) {
			for (const text of dirtyTexts) this.syncText(text);
		} else if (dirtyText) {
			this.syncText(dirtyText);
		}
		this.planned.delete(patch);
		if (this.maxVersion > 1 && this.root) {
			const version = this.root.data.version as number;
			if (version !== this.rootSchemaVersion) {
				const writes = new Set<string>();
				for (const op of patch.ops)
					if ((op.kind === 1 || op.kind === 2) && op.target === this.root.id)
						writes.add(this.fieldKey(this.root, op.field));
				this.retypeRoot(version, writes);
			}
		}
	}
	private syncArray(node: CoreNode): void {
		const recorder = this.changeRecorder;
		const prevVisible = recorder ? node.visible.slice() : undefined;
		node.visible.length = 0;
		node.data.length = 0;
		for (const position of node.order) {
			const entry = node.entries.get(position.origin ?? position.id)!;
			if (!entry.deleted && this.position(node, entry) === position) {
				node.visible.push(entry);
				node.data.push(entry.value);
			}
		}
		if (recorder && prevVisible) {
			const prevLength = prevVisible.length;
			const nextLength = node.visible.length;
			const maxLen = Math.max(prevLength, nextLength);
			let firstDiff = maxLen;
			let lastDiff = -1;
			for (let i = 0; i < maxLen; i++) {
				if (prevVisible[i] !== node.visible[i]) {
					if (i < firstDiff) firstDiff = i;
					lastDiff = i;
				}
			}
			if (firstDiff <= lastDiff || prevLength !== nextLength)
				recorder.recordArrayRange(
					node,
					firstDiff <= lastDiff ? firstDiff : Math.min(prevLength, nextLength),
					firstDiff <= lastDiff
						? lastDiff + 1
						: Math.min(prevLength, nextLength),
					prevLength,
					nextLength,
				);
		}
	}
	/**
	 * Declare the serials of each operation that a later one follows with
	 * serials of its own, where they differ from what a replica without its
	 * target would count. `starts` holds each operation's first serial, then
	 * the end.
	 */
	private declare(patch: CorePatch, starts: number[], stamp: Stamp): void {
		let last = patch.ops.length - 1;
		while (last > 0 && starts[last] === starts[last + 1]) last--;
		for (let i = 0; i < last; i++) {
			const op = patch.ops[i]!,
				count = starts[i + 1]! - starts[i]!;
			if ("target" in op && count !== this.deadSerials(op, stamp))
				op.serials = count;
		}
	}
	/**
	 * The serials an operation on a dead target allocates, which later
	 * operations of its transaction keep. Its layout went with the target: a
	 * value whose nodes only a typed layout makes counts as untyped, unless
	 * its author declared them. A last-value write makes no node.
	 */
	private deadSerials(
		op: CoreOperation,
		stamp: Stamp,
		schema?: CompiledPulseSchema,
	): number {
		let n = 0;
		const id = () => String(n++);
		// Before kind 14, typed values already named their layout on the
		// wire. Use it for replay only. Authors still declare the difference
		// from an untyped count, so their row bytes stay unchanged.
		const count = (value: PreparedValue) => {
			const layout =
				value.layoutId === undefined
					? undefined
					: schema?.layouts[value.layoutId];
			this.build(value, id, stamp, layout, []);
		};
		if (op.kind === 1 && op.last) return 0;
		if (op.kind === 1 || op.kind === 4) count(op.value);
		else if (op.kind === 3)
			for (const value of op.values) {
				n++;
				count(value);
			}
		else if (op.kind === 6) n = op.entries.length;
		else if (op.kind === 12) n = Array.from(op.text).length;
		return n;
	}
	/**
	 * The layout a row's author had for a node: the author's schema, walked
	 * from the root down to the node. A node never changes place, so every
	 * replica finds the same layout, whatever its own version, whenever the
	 * row arrives, and whether or not the node is still attached.
	 */
	authorLayout(
		node: CoreNode,
		schema: CompiledPulseSchema | undefined,
	): PulseLayout | undefined {
		if (!schema) return undefined;
		const { layout, wireLayout } = node;
		if (layout && schema.layouts[layout.id] === layout) return layout;
		// A 20 bump may have reinterpreted an empty union value. Its
		// creation schema still knows the author's original variant.
		if (wireLayout && schema.layouts[wireLayout.id] === wireLayout)
			return wireLayout;
		// The variant it has in the schema of its layout, in the author's schema.
		const own = layout && this.schemaAtVersion(this.layoutRef(layout)[0]);
		return sameVariant(
			own && this.place(node, own),
			layout,
			this.place(node, schema),
			node,
		);
	}
	/** The layout of a node's place in a schema, before any variant is picked. */
	private place(
		node: CoreNode,
		schema: CompiledPulseSchema,
	): PulseLayout | undefined {
		return node.parent
			? childLayout(
					node.parent,
					node.parentKey!,
					this.authorLayout(node.parent, schema),
				)
			: schema.root;
	}
	/** `from` is the layout of the node's place in the schema of its layout. */
	private retype(
		node: CoreNode,
		layout: PulseLayout | undefined,
		from: PulseLayout | undefined,
	) {
		const was = node.layout;
		node.layout = sameVariant(from, was, layout, node);
		if (node.kind === "object")
			for (const [key, child] of node.children)
				this.carry(node, key, child, was);
		else
			for (const entry of node.order)
				if (entry.child) this.carry(node, entry.id, entry.child, was);
	}
	/**
	 * Type a child as its parent is now typed. A migration does it to every
	 * node, and a row of another schema to what it built: the row arrives
	 * after the migration as if it had arrived before.
	 */
	private carry(
		parent: CoreNode,
		key: string,
		child: CoreNode,
		was: PulseLayout | undefined,
	): void {
		const field = parent.layout?.fieldsByKey.get(key);
		// A retired field keeps the layout of the last version that declares it.
		const layout =
			childLayout(parent, key, parent.layout) ??
			(parent === this.root
				? this.fieldChain(key, this.rootSchemaVersion).layout
				: undefined);
		const own = child.layout && this.layoutRef(child.layout)[0];
		if (field?.constant || field?.layout.frozen) {
			parent.data[key] = freezeConstant(structuredClone(parent.data[key]));
			parent.removeChild(key);
			this.changeRecorder?.recordProp(parent, key);
		} else if (layout || !parent.layout)
			this.retype(
				child,
				layout,
				childLayout(parent, key, was) ??
					(own ? this.place(child, this.schemaAtVersion(own)!) : undefined),
			);
	}
	/** Give entries of a text their attributes, where this write is the newest. */
	private mark(
		node: CoreNode,
		entries: readonly CoreEntry[],
		attributes: Record<string, unknown>,
		stamp: Stamp,
	): boolean {
		const pairs = Object.entries(attributes);
		if (!pairs.length) return false;
		const hasNode = Object.hasOwn(attributes, RT_NODE);
		let changed = false;
		for (const entry of entries) {
			if (entry.marks === emptyMarks) entry.marks = new Map();
			for (const [key, value] of pairs) {
				const existing = entry.marks.get(key);
				if (newer(stamp, existing?.stamp)) {
					if (!existing || !sameLeafValue(existing.value, value))
						changed = true;
					entry.marks.set(key, { stamp, value });
				}
			}
			if (hasNode) trackRichTextAnchor(node, entry);
		}
		return changed;
	}
	/**
	 * The root a restore builds: the one its version had, at the schema
	 * version it had, so that the document's migrations then run as on any
	 * old document. The value is a copy: a build may keep what it is given.
	 */
	private restored(op: Extract<CoreOperation, { kind: 10 }>):
		| {
				value: PreparedValue;
				layout: PulseLayout | undefined;
				texts: RestoreSource["texts"];
		  }
		| undefined {
		const source = this.restoreSource?.(op.version);
		if (!source) return;
		const layout = this.schemaAtVersion(
			source.value["version"] as number,
		)?.root;
		const value = this.declared(
			structuredClone(source.value),
			layout,
			true,
		) as Record<string, unknown>;
		value["generation"] = op.generation;
		// A text of a field the schema no longer declares went with the field.
		const texts = source.texts.filter(({ path }) => {
			let current: unknown = value;
			for (const key of path)
				current =
					current && typeof current === "object" && Object.hasOwn(current, key)
						? (current as Record<string, unknown>)[key]
						: undefined;
			return typeof current === "string";
		});
		return {
			value: { value, constants: [], texts: texts.map(({ path }) => path) },
			layout,
			texts,
		};
	}
	/**
	 * A stored value without what a build leaves out: a stored object keeps
	 * the fields its schema has retired, and a build only visits those it
	 * declares. Leaving them in would make a checked build and a plain one
	 * disagree.
	 */
	private declared(
		value: unknown,
		layout: PulseLayout | undefined,
		root = false,
	): unknown {
		const current = resolveLayout(layout, value);
		if (
			!current ||
			current.constant ||
			current.frozen ||
			current.kind === "literal" ||
			!value ||
			typeof value !== "object" ||
			value instanceof Uint8Array
		)
			return value;
		if (Array.isArray(value))
			return value.map((item, index) =>
				this.declared(item, current.element ?? current.elements?.[index]),
			);
		const stored = value as Record<string, unknown>;
		if (current.kind === "object") {
			const result: Record<string, unknown> = {};
			for (const field of current.fields)
				if (Object.hasOwn(stored, field.key))
					result[field.key] = field.constant
						? stored[field.key]
						: this.declared(stored[field.key], field.layout);
			if (root)
				for (const key of managedFields)
					if (Object.hasOwn(stored, key)) result[key] = stored[key];
			return result;
		}
		if (isKeyed(current))
			for (const key of Object.keys(stored))
				stored[key] = this.declared(stored[key], current.element);
		return stored;
	}
	private syncText(node: CoreNode) {
		this.project(node, richTextContent(node));
	}
	/** A text or counter node reads as a plain value in its parent's data. */
	private project(node: CoreNode, text: unknown) {
		const parent = node.parent,
			key = node.parentKey;
		if (!parent || key === undefined) return;
		if (parent.kind === "object") {
			if (parent.children.get(key) === node) parent.data[key] = text;
		} else {
			const entry = parent.entries.get(key);
			if (entry?.child === node) {
				entry.value = text;
				if (!entry.deleted) parent.data[parent.visible.indexOf(entry)] = text;
			}
		}
	}
	private adopt(parent: CoreNode, key: string, child: CoreNode | undefined) {
		if (child) {
			if (parent.kind === "object") parent.setChild(key, child);
			child.parent = parent;
			child.parentKey = key;
		}
	}
	private receivedConstant(
		value: unknown,
		layout: PulseLayout | undefined,
		depth: number,
	): unknown {
		const checked = (layout ?? unknownLayout).prepare(value, depth);
		// Received float32 values are already rounded. Reinterpreting -0 as raw
		// user input would lose the sign produced by a negative underflow.
		return freezeConstant(layout ? layout.clone(value) : checked.value);
	}

	private build(
		prepared: PreparedValue,
		id: () => string,
		stamp: Stamp,
		layout: PulseLayout | undefined,
		index: Map<string, CoreNode> | CoreNode[],
		reuse = false,
		documentRoot = false,
		validate = false,
	): { value: unknown; child: CoreNode | undefined } {
		if (
			!validate &&
			!layout?.constant &&
			!layout?.richText &&
			!layout?.counter &&
			!prepared.constants.length &&
			!prepared.texts.length &&
			(prepared.value === null || typeof prepared.value !== "object")
		)
			return {
				value:
					layout?.kind === "float32"
						? Math.fround(prepared.value as number)
						: prepared.value,
				child: undefined,
			};
		const constantPaths = prepared.constants.length
			? new Set(prepared.constants.map(keyPath))
			: emptyPathSet;
		const textPaths = prepared.texts.length
			? new Set(prepared.texts.map(keyPath))
			: emptyPathSet;
		const trackPaths = constantPaths.size > 0 || textPaths.size > 0;
		const walk = (
			value: any,
			path: string[],
			current: PulseLayout | undefined,
			constant = false,
			text = false,
			depth = 0,
			grammarChecked = false,
			column = false,
		): { value: any; child: CoreNode | undefined } => {
			// The generic codec aligns object keys in an array by columns. A
			// missing key can therefore arrive as undefined. Only discard it
			// where the keyed layout cannot store an explicit undefined.
			if (validate && column && current && value && typeof value === "object") {
				const keyed = resolveLayout(current, value);
				if (isKeyed(keyed))
					for (const key of Object.keys(value)) {
						if (value[key] !== undefined) continue;
						try {
							keyed.key?.decode(key);
							keyed.element.assert(undefined);
						} catch {
							delete value[key];
						}
					}
			}
			const captured =
				validate &&
				!(documentRoot && depth === 0) &&
				(constant ||
					current?.constant ||
					current?.frozen ||
					current?.kind === "literal" ||
					(constantPaths.size && constantPaths.has(keyPath(path))));
			if (captured)
				return {
					value: this.receivedConstant(value, current, depth),
					child: undefined,
				};
			if (validate) {
				if (depth > 32)
					throw new TypeError("Pulse values may nest at most 32 levels");
				const application =
					documentRoot &&
					depth === 0 &&
					(isKeyed(current) || current?.kind === "literal")
						? withoutMetadata(value)
						: value;
				current?.assertShallow(application);
			}
			current = resolveLayout(current, value);
			if (
				validate &&
				(!current || current.kind === "unknown" || current.kind === "schema") &&
				!grammarChecked
			) {
				value = (current ?? unknownLayout).prepare(value, depth).value;
				grammarChecked = true;
			}
			if (
				!(documentRoot && depth === 0) &&
				(constant ||
					current?.constant ||
					current?.frozen ||
					current?.kind === "literal" ||
					(constantPaths.size && constantPaths.has(keyPath(path))))
			) {
				const owned = validate
					? this.receivedConstant(value, current, depth)
					: structuredClone(value);
				return { value: freezeConstant(owned), child: undefined };
			}
			// A counter is a number in its parent, and one count per actor below.
			if (current?.counter && typeof value === "number") {
				const node = new CoreNode(
					id(),
					"object",
					value ? { [stamp[1]]: value } : {},
					current,
					stamp,
				);
				if (Array.isArray(index)) index.push(node);
				else index.set(node.id, node);
				return { value, child: node };
			}
			const isText =
				typeof value === "string" &&
				(text ||
					current?.richText ||
					(textPaths.size > 0 && textPaths.has(keyPath(path))));
			if (
				!isText &&
				(value === null ||
					typeof value !== "object" ||
					value instanceof Uint8Array)
			)
				return {
					value:
						value instanceof Uint8Array
							? new Uint8Array(value)
							: current?.kind === "float32"
								? Math.fround(value)
								: value,
					child: undefined,
				};
			const array = isText || Array.isArray(value);
			const root = documentRoot && depth === 0;
			// Object fields are already in wire order. Only the root may
			// need extra keys for metadata outside the application schema.
			const fields = current?.kind === "object" ? current.fields : undefined;
			let keys: readonly (string | PulseField)[] | undefined = fields;
			if (root && current && fields) {
				keys = rootKeyCache.get(current);
				if (!keys) {
					const declared: (string | PulseField)[] = [...fields];
					for (const key of managedFields)
						if (!current.fieldsByKey.has(key)) declared.push(key);
					rootKeyCache.set(current, declared);
					keys = declared;
				}
			}
			let useInput = reuse && !isText;
			let actual: string[] | undefined;
			if (useInput && keys) {
				actual = Object.keys(value);
				if (actual.length !== keys.length) useInput = false;
				else
					for (let i = 0; i < keys.length; i++)
						if (actual[i] !== (fields?.[i]?.key ?? keys[i])) {
							useInput = false;
							break;
						}
			}
			if (validate && current?.kind === "object" && !useInput) {
				actual ??= Object.keys(value);
				for (const key of actual) {
					if (current.fieldsByKey.has(key) || (root && managedFields.has(key)))
						continue;
					assertKey(key);
					unknownLayout.prepare(value[key], depth + 1);
				}
			}
			const node = new CoreNode(
				id(),
				isText ? "text" : array ? "array" : "object",
				useInput ? value : array ? [] : {},
				current,
				stamp,
			);
			if (Array.isArray(index)) index.push(node);
			else index.set(node.id, node);
			if (array) {
				const values = (
					isText ? Array.from(value as string) : value
				) as unknown[];
				let after = "";
				for (let i = 0; i < values.length; i++) {
					if (validate && !isText && !(i in values))
						throw new TypeError("Pulse arrays cannot contain holes");
					const entryId = id();
					const built = walk(
						values[i],
						trackPaths ? [...path, String(i)] : path,
						current?.element ?? current?.elements?.[i],
						false,
						false,
						depth + (isText ? 0 : 1),
						grammarChecked,
						values.length > 1,
					);
					const entry: CoreEntry = {
						id: entryId,
						after,
						stamp,
						write: stamp,
						value: built.value,
						child: built.child,
						deleted: false,
						children: [],
						marks: emptyMarks,
					};
					node.entries.set(entryId, entry);
					if (after) node.entries.get(after)!.children.push(entry);
					else node.heads.push(entry);
					node.order.push(entry);
					node.visible.push(entry);
					if (useInput) node.data[i] = built.value;
					else node.data.push(built.value);
					this.adopt(node, entryId, built.child);
					after = entryId;
				}
			} else {
				keys ??= Object.keys(value);
				for (const entry of keys) {
					const field = typeof entry === "string" ? undefined : entry;
					const key = typeof entry === "string" ? entry : entry.key;
					if (!Object.hasOwn(value, key)) {
						if (validate) field?.layout.assertShallow(undefined);
						continue;
					}
					if (current?.kind !== "object") assertKey(key);
					if (validate) current?.key?.decode(key);
					const metadata =
						documentRoot && depth === 0 && managedFields.has(key);
					if (validate && metadata) field?.layout.assertShallow(value[key]);
					const built = walk(
						value[key],
						trackPaths ? [...path, key] : path,
						metadata
							? undefined
							: (field?.layout ??
									(isKeyed(current) ? current.element : undefined)),
						!metadata &&
							(field?.constant ||
								(documentRoot && depth === 0 && !!current?.constant)),
						!metadata && field?.richText,
						depth + 1,
						grammarChecked || metadata,
						column,
					);
					node.data[key] = built.value;
					this.adopt(node, key, built.child);
				}
			}
			return { value: isText ? node.data.join("") : node.data, child: node };
		};
		const built = walk(prepared.value, [], layout);
		if (validate && trackPaths)
			validatePrepared({
				value: built.value,
				constants: prepared.constants,
				texts: prepared.texts,
			});
		return built;
	}
	private isActivePosition(node: CoreNode, pos: CoreEntry): boolean {
		if (pos.origin) {
			const origin = node.entries.get(pos.origin)!;
			return !origin.deleted && node.moves.get(pos.origin) === pos;
		}
		return !pos.deleted && !node.moves.has(pos.id);
	}
	private insertRun(
		node: CoreNode,
		entries: readonly CoreEntry[],
		hint?: number,
		deferView = false,
	): void {
		const count = entries.length;
		if (!count) return;
		const first = entries[0]!;
		const parent = first.after ? node.entries.get(first.after)! : undefined;
		const siblings = parent?.children ?? node.heads;
		let sibling = 0;
		while (sibling < siblings.length && entryBefore(siblings[sibling]!, first))
			sibling++;
		const fromEnd = hint !== undefined && hint * 2 >= node.visible.length;
		let orderIndex: number;
		if (sibling === 0)
			orderIndex = parent ? findOrderIndex(node.order, parent, fromEnd) + 1 : 0;
		else {
			let tail = siblings[sibling - 1]!;
			while (tail.children.length)
				tail = tail.children[tail.children.length - 1]!;
			orderIndex = findOrderIndex(node.order, tail, fromEnd) + 1;
		}
		siblings.splice(sibling, 0, first);
		node.entries.set(first.id, first);
		for (let i = 1; i < count; i++) {
			const entry = entries[i]!;
			entries[i - 1]!.children.push(entry);
			node.entries.set(entry.id, entry);
		}
		const oldOrderLength = node.order.length;
		insertSlice(node.order, orderIndex, entries);
		if (deferView) {
			for (let i = 0; i < count; i++) {
				const entry = entries[i]!;
				if (!entry.origin) this.adopt(node, entry.id, entry.child);
			}
			return;
		}
		const hasMoves = node.kind === "array" && node.moves.size > 0;
		let visibleIndex: number;
		if (
			hint !== undefined &&
			sibling === 0 &&
			(hint === 0
				? !parent
				: hint <= node.visible.length &&
					parent !== undefined &&
					this.position(node, node.visible[hint - 1]!) === parent)
		) {
			visibleIndex = hint;
		} else if (orderIndex === oldOrderLength) {
			visibleIndex = node.visible.length;
		} else if (!hasMoves && node.visible.length === oldOrderLength) {
			visibleIndex = orderIndex;
		} else if (!hasMoves) {
			if (orderIndex * 2 <= oldOrderLength) {
				visibleIndex = 0;
				for (let i = 0; i < orderIndex; i++)
					if (!node.order[i]!.deleted) visibleIndex++;
			} else {
				visibleIndex = node.visible.length;
				for (let i = orderIndex + count; i < node.order.length; i++)
					if (!node.order[i]!.deleted) visibleIndex--;
			}
		} else if (orderIndex * 2 <= oldOrderLength) {
			visibleIndex = 0;
			for (let i = 0; i < orderIndex; i++)
				if (this.isActivePosition(node, node.order[i]!)) visibleIndex++;
		} else {
			visibleIndex = node.visible.length;
			for (let i = orderIndex + count; i < node.order.length; i++)
				if (this.isActivePosition(node, node.order[i]!)) visibleIndex--;
		}
		const prevVisibleLength = node.visible.length;
		insertSlice(node.visible, visibleIndex, entries);
		if (count === 1) {
			const value = first.value;
			if (visibleIndex === node.data.length) node.data.push(value);
			else node.data.splice(visibleIndex, 0, value);
			this.adopt(node, first.id, first.child);
		} else {
			const values = new Array<unknown>(count);
			for (let i = 0; i < count; i++) {
				const entry = entries[i]!;
				values[i] = entry.value;
				this.adopt(node, entry.id, entry.child);
			}
			insertSlice(node.data, visibleIndex, values);
		}
		if (this.changeRecorder && node.kind === "array")
			this.changeRecorder.recordArrayRange(
				node,
				visibleIndex,
				node.visible.length,
				prevVisibleLength,
				node.visible.length,
			);
	}
	private remove(node: CoreNode, ids: readonly string[], stamp: Stamp): number {
		const count = ids.length;
		if (!count) return -1;
		const delBy: readonly [number, number] = [stamp[1], stamp[2]];
		if (count === 1) {
			const entry = node.entries.get(ids[0]!)!;
			if (entry.deleted) return -1;
			entry.deleted = true;
			entry.deletedBy = delBy;
			const position = node.visible.indexOf(entry);
			node.visible.splice(position, 1);
			node.data.splice(position, 1);
			return position;
		}
		let removed = 0;
		for (let i = 0; i < count; i++) {
			const entry = node.entries.get(ids[i]!)!;
			if (!entry.deleted) {
				entry.deleted = true;
				entry.deletedBy = delBy;
				removed++;
			}
		}
		if (!removed) return -1;
		const visible = node.visible;
		const data = node.data;
		let write = 0;
		let minDeleted = -1;
		for (let read = 0; read < visible.length; read++) {
			const entry = visible[read]!;
			if (!entry.deleted) {
				if (write !== read) {
					visible[write] = entry;
					data[write] = data[read];
				}
				write++;
			} else if (minDeleted < 0) {
				minDeleted = read;
			}
		}
		visible.length = write;
		data.length = write;
		return minDeleted;
	}
}
function findOrderIndex(
	order: readonly CoreEntry[],
	entry: CoreEntry,
	fromEnd: boolean,
): number {
	const last = order.length - 1;
	if (last >= 0 && order[last] === entry) return last;
	return fromEnd ? order.lastIndexOf(entry) : order.indexOf(entry);
}
function insertSlice<T>(target: T[], index: number, items: readonly T[]): void {
	const count = items.length;
	if (!count) return;
	const length = target.length;
	if (index === length) {
		for (let i = 0; i < count; i++) target.push(items[i]!);
		return;
	}
	if (count === 1) {
		target.splice(index, 0, items[0]!);
		return;
	}
	target.length = length + count;
	target.copyWithin(index + count, index, length);
	for (let i = 0; i < count; i++) target[index + i] = items[i]!;
}
/** The string assigned over an existing plain text: an edit, not a replacement. */
function plainTextEdit(
	layout: PulseLayout | undefined,
	child: CoreNode | undefined,
	input: unknown,
): string | undefined {
	if (!layout?.plainText || child?.kind !== "text") return;
	const text =
		typeof input === "string"
			? input
			: input !== null &&
				  typeof input === "object" &&
				  Reflect.get(input, RichTextSymbol)
				? String(input)
				: undefined;
	if (text !== undefined && !text.isWellFormed())
		throw new TypeError("Strings must be valid Unicode");
	return text;
}
/** The number assigned over an existing counter: a `set`, not a replacement. */
function counterEdit(
	layout: PulseLayout | undefined,
	child: CoreNode | undefined,
	input: unknown,
): number | undefined {
	if (!layout?.counter || !child?.layout?.counter) return;
	const total =
		typeof input === "number"
			? input
			: input !== null &&
				  typeof input === "object" &&
				  Reflect.get(input, CounterSymbol)
				? Number(input)
				: undefined;
	if (total !== undefined) child.layout.assert(total);
	return total;
}
type BuiltValue = {
	value: unknown;
	child: CoreNode | undefined;
	nodes: CoreNode[];
	serialEnd: number;
};
/** A 20 bump has no operation to create missing text or counter nodes. */
function canRelabel(
	node: CoreNode | undefined,
	value: any,
	layout: PulseLayout | undefined,
): boolean {
	const to = resolveLayout(layout, value);
	if (!to || value === undefined || to.frozen || to.constant) return true;
	if (to.counter) return !!node?.layout?.counter;
	if (to.richText) return node?.kind === "text";
	if (!node) return true;
	if (node.kind === "text" || node.layout?.counter) return false;
	if (node.kind === "object")
		return Object.keys(value).every((key) =>
			canRelabel(node.child(key), value[key], childLayout(node, key, to)),
		);
	return node.visible.every((entry, i) =>
		canRelabel(entry.child, entry.value, to.elements?.[i] ?? to.element),
	);
}
/** The layout of a node's child, in a layout of that node. */
function childLayout(
	node: CoreNode,
	key: string,
	layout: PulseLayout | undefined,
): PulseLayout | undefined {
	return node.kind === "object"
		? (layout?.fieldsByKey.get(key)?.layout ??
				(isKeyed(layout) ? layout.element : undefined))
		: layout?.kind === "tuple"
			? layout.elements?.[node.order.findIndex((entry) => entry.id === key)]
			: layout?.element;
}
/**
 * The layout of a node in `to`, its place in another schema than the one where
 * it has `layout` at `from`. A union keeps the variant the node was built
 * with, by its position: its tag, or its index. The data may fit another
 * variant by now.
 */
function sameVariant(
	from: PulseLayout | undefined,
	layout: PulseLayout | undefined,
	to: PulseLayout | undefined,
	node: CoreNode,
): PulseLayout | undefined {
	const walk = (
		from: PulseLayout | undefined,
		to: PulseLayout | undefined,
	): PulseLayout | undefined => {
		// A value may have become optional, or be read by who had it required.
		if (from?.kind === "optional") from = from.value;
		if (to?.kind === "optional") to = to.value;
		if (!from || !to || from.kind !== to.kind) return;
		if (from === layout) return to;
		// Only a widening preserves indices, in either reading direction.
		// A 20 migration could leave a node in an incompatible union.
		if (from.kind === "untaggedUnion" && !widens(from, to) && !widens(to, from))
			return;
		const pairs =
			from.kind === "union"
				? [...from.variants!].map(([tag, v]) => [v, to.variants?.get(tag)])
				: from.kind === "untaggedUnion"
					? from.elements!.map((v, i) => [v, to.elements?.[i]])
					: [];
		for (const [inner, other] of pairs) {
			const found = walk(inner, other);
			if (found) return found;
		}
		return;
	};
	return (
		// What already has a layout of the place keeps it.
		walk(to, to) ??
		walk(from, to) ??
		resolveLayout(to, node.kind === "text" ? node.data.join("") : node.data)
	);
}
export function resolveLayout(
	layout: PulseLayout | undefined,
	value: unknown,
): PulseLayout | undefined {
	if (!layout) return;
	if (layout.kind === "optional" && value !== undefined)
		return resolveLayout(layout.value, value);
	if (layout.kind === "union" && value && typeof value === "object")
		return resolveLayout(
			layout.variants?.get(
				String((value as Record<string, unknown>)[layout.tagName!]),
			),
			value,
		);
	if (layout.kind === "untaggedUnion")
		for (const candidate of layout.elements ?? []) {
			try {
				candidate.assert(value);
				return resolveLayout(candidate, value);
			} catch {
				/* Try the next union variant. */
			}
		}
	return layout;
}
const rootKeyCache = new WeakMap<PulseLayout, (string | PulseField)[]>();
const unknownLayout = compilePulseSchema("unknown").root;
const schemaCache = new WeakMap<
	CompiledPulseSchema,
	{ id: string; codec?: Codec<unknown> }
>();
/** Compile the metadata-bearing root codec while definitions are materialized. */
export function prepareCoreSchema(compiled: CompiledPulseSchema): {
	id: string;
	codec?: Codec<unknown>;
} {
	let cached = schemaCache.get(compiled);
	if (cached) return cached;
	// The root is the pulse object, which carries `id` and the other metadata.
	if (compiled.root.kind === "map")
		throw new TypeError(
			"A pulse cannot be a map; use a record, or put the map in a field",
		);
	const schema = compiled.codecSchema ?? compiled.schema;
	cached = { id: schemaFingerprint(compiled) };
	if (typeof schema === "object" && schema._type === "object")
		cached.codec = createCodec(
			object({
				...schema.fields,
				id: "string",
				kind: "string",
				version: "uint",
				generation: "uint",
			}),
		) as Codec<unknown>;
	schemaCache.set(compiled, cached);
	return cached;
}
export const unknownCodec = createCodec("unknown");
import { createDecoder } from "@gin-quin/codec";
export function decodeWhole(codec: Codec<unknown>, bytes: Uint8Array): unknown {
	const decoder = createDecoder(bytes),
		value = codec.decode(decoder);
	if (decoder.pos !== bytes.length)
		throw new PulseError("INVALID_MESSAGE", "Trailing value bytes");
	return value;
}

const binaryLayouts = new WeakMap<PulseLayout, boolean>();
function ownDecoded(layout: PulseLayout | undefined, value: unknown): unknown {
	if (!layout) return value;
	let binary = binaryLayouts.get(layout);
	if (binary === undefined) {
		binary = false;
		const seen = new Set<PulseLayout>(),
			pending = [layout];
		while (pending.length) {
			const current = pending.pop()!;
			if (seen.has(current)) continue;
			seen.add(current);
			if (current.kind === "uint8Array" || current.kind === "unknown") {
				binary = true;
				break;
			}
			for (const field of current.fields) pending.push(field.layout);
			if (current.element) pending.push(current.element);
			if (current.value) pending.push(current.value);
			pending.push(
				...(current.elements ?? []),
				...(current.variants?.values() ?? []),
			);
		}
		binaryLayouts.set(layout, binary);
	}
	return binary ? prepareValue(value).value : value;
}

export function withoutMetadata(
	value: Record<string, unknown>,
): Record<string, unknown> {
	const data = { ...value };
	for (const key of managedFields) delete data[key];
	return data;
}

function mergePreparedPaths(left: string[][], right: string[][]): string[][] {
	if (!left.length) return right;
	if (!right.length) return left;
	return [
		...new Map(
			[...left, ...right].map((path) => [keyPath(path), path]),
		).values(),
	];
}
