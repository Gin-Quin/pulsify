import { expect } from "bun:test";
import { array, map, object, optional, record } from "@gin-quin/codec";
import {
	applyPulseUpdates,
	arrayOperations,
	connectPulse,
	counter,
	createMemoryConnector,
	createPulse,
	createPulseScope,
	definePulse,
	destroyPulse,
	exportPulseUpdates,
	getPulseHistory,
	getPulseMeta,
	loadPulse,
	plainText,
	PulseRelay,
	pulseRef,
	restorePulse,
	richText,
	sub,
	subscribePulse,
	tree,
	versioned,
	type Pulse,
	type PulseProperties,
} from "pulsify-core";

const Task = definePulse("Task", object({ label: "string" })).materialize();
const Note = definePulse(
	"Note",
	object({
		title: "string",
		author: object({ name: "string" }),
		tags: array("string"),
		items: array(object({ label: "string" })),
		tasks: array(sub(Task)),
	}),
).materialize();

/**
 * What every framework wrapper built on `createPulseViews` must do. `effect`
 * runs a function now and again whenever what it read changed; `flush` waits
 * for the framework to have done so.
 */
export async function checkPulseViews(
	wrap: <P extends Pulse<any>>(pulse: P) => P,
	effect: (run: () => void) => void,
	flush: () => void = () => {},
): Promise<void> {
	const connector = createMemoryConnector(new PulseRelay());
	const options = { scope: createPulseScope(), connectors: [connector] };
	const pulse = createPulse(
		Note,
		{
			id: crypto.randomUUID(),
			title: "Draft",
			author: { name: "Ada" },
			tags: ["a"],
			items: [{ label: "A" }],
			tasks: [],
		},
		options,
	);
	const task = createPulse(Task, { label: "First" }, { parent: pulse });
	pulse.tasks.push(pulseRef(task));
	await Promise.all([connectPulse(pulse).synced, connectPulse(task).synced]);

	const note = wrap(pulse);
	expect(wrap(pulse)).toBe(note);
	expect(wrap(note)).toBe(note);
	expect(note.tasks[0]).toBe(note.tasks[0]);

	// A nested object handed to another reader keeps tracking.
	const author = note.author;
	const seen: string[] = [];
	effect(() => {
		seen.push(
			[
				note.title,
				author.name,
				note.tags.join(),
				note.items.map((item) => item.label).join(),
				note.tasks.map((handle) => handle.pulse?.label).join(),
			].join("|"),
		);
	});
	flush();
	expect(seen).toEqual(["Draft|Ada|a|A|First"]);

	// Writes through the view reach the pulse and re-run its readers.
	note.title = "Ready";
	flush();
	expect(pulse.title).toBe("Ready");
	expect(seen.at(-1)).toBe("Ready|Ada|a|A|First");
	author.name = "Grace";
	note.tags.push("b");
	note.items[0]!.label = "B";
	flush();
	expect(pulse.tags).toEqual(["a", "b"]);
	expect(seen.at(-1)).toBe("Ready|Grace|a,b|B|First");

	// A sub-pulse reached through the view is tracked on its own.
	note.tasks[0]!.pulse!.label = "Done";
	flush();
	expect(task.label).toBe("Done");
	expect(seen.at(-1)).toBe("Ready|Grace|a,b|B|Done");

	// So are changes made by another client.
	const other = await loadPulse(Note, pulse.id, {
		scope: createPulseScope(),
		connectors: [connector],
		waitFor: "all",
	});
	other.title = "Remote";
	await new Promise((resolve) => setTimeout(resolve, 20));
	flush();
	expect(seen.at(-1)).toBe("Remote|Grace|a,b|B|Done");

	// A sub-pulse created live on another client loads and re-runs readers.
	const second = createPulse(Task, { label: "Second" }, { parent: other });
	await connectPulse(second).synced;
	other.tasks.push(pulseRef(second));
	for (
		let i = 0;
		i < 50 && seen.at(-1) !== "Remote|Grace|a,b|B|Done,Second";
		i++
	) {
		await new Promise((resolve) => setTimeout(resolve, 10));
		flush();
	}
	expect(seen.at(-1)).toBe("Remote|Grace|a,b|B|Done,Second");

	// A lazy handle's `.pulse` turning from undefined to loaded also re-runs readers.
	const lazy = await loadPulse(Note, pulse.id, {
		scope: createPulseScope(),
		connectors: [connector],
		waitFor: "all",
		subPulses: false,
	});
	const lazyView = wrap(lazy);
	const lazySeen: string[] = [];
	effect(() => {
		lazySeen.push(
			lazyView.tasks.map((handle) => handle.pulse?.label ?? "...").join(),
		);
	});
	flush();
	expect(lazySeen.at(-1)).toBe("...,...");
	await lazyView.tasks[0]!.load({ waitFor: "all" });
	flush();
	expect(lazySeen.at(-1)).toBe("Done,...");
}

const RichDoc = definePulse(
	"FineGrainedDoc",
	versioned(
		object({
			title: "string",
			description: "string",
			show: "boolean",
			first: "string",
			last: "string",
			author: object({ name: "string", role: "string" }),
			tags: array("string"),
			items: array(object({ label: "string", done: "boolean" })),
			flags: record(optional("string")),
			scores: map("string", object({ score: "int", label: "string" })),
			likes: counter(),
			views: counter(),
			summary: plainText(),
			body: richText(),
			outline: tree(object({ label: "string", count: "int" })),
			tasks: array(sub(Task)),
		}),
	),
).materialize();

const MaterializedDoc = definePulse(
	"FineGrainedMaterialized",
	object({
		heading: "string",
		subtitle: optional("string"),
		first: "string",
		last: "string",
		other: "string",
	}),
).materialize<
	PulseProperties<"FineGrainedMaterialized"> & {
		title: string;
		subTitle?: string;
		fullName: string;
		first: string;
		last: string;
		other: string;
	}
>(({ bind }) => ({
	title: bind("heading"),
	subTitle: bind("subtitle"),
	fullName: {
		get: (data) => `${data.first} ${data.last}`,
		set: () => {
			throw new TypeError("fullName is derived");
		},
	},
}));

export type FineGrainedOptions = {
	flush?: () => void | Promise<void>;
	/** True when disposing all effects detaches `meta.changeListeners` automatically. */
	lazySubscription?: boolean;
	/** True when multiple updates in one commit/applyRows coalesce into 1 effect run. */
	coalescesBatch?: boolean;
};

/**
 * Verifies true fine-grained reactivity by counting exact effect executions
 * across unaffected siblings, nested objects, arrays/moves, keys/presence,
 * maps, counters, plain/rich text, trees, conditional deps, materialized
 * bindings, remote edits, batching, sub-pulse ref loading, restore, and teardown.
 */
export async function checkFineGrainedPulseViews(
	wrap: <P extends Pulse<any>>(pulse: P) => P,
	effect: (run: () => void) => () => void,
	options: FineGrainedOptions = {},
): Promise<void> {
	const flush = async () => {
		await options.flush?.();
	};
	const connector = createMemoryConnector(new PulseRelay());
	const pulse = createPulse(
		RichDoc,
		{
			id: crypto.randomUUID(),
			title: "Draft",
			description: "Initial",
			show: true,
			first: "Ada",
			last: "Byron",
			author: { name: "Ada", role: "Dev" },
			tags: ["a", "b"],
			items: [
				{ label: "A", done: false },
				{ label: "B", done: false },
				{ label: "C", done: false },
			],
			flags: { a: undefined, b: "1" },
			scores: new Map([
				["a", { score: 1, label: "Alpha" }],
				["b", { score: 2, label: "Beta" }],
			]),
			likes: counter(0),
			views: counter(10),
			summary: plainText("Hello"),
			body: richText("World"),
			outline: {},
			tasks: [],
		},
		{ scope: createPulseScope(), connectors: [connector] },
	);

	const taskA = createPulse(Task, { label: "TaskA" }, { parent: pulse });
	const taskB = createPulse(Task, { label: "TaskB" }, { parent: pulse });
	pulse.tasks.push(pulseRef(taskA), pulseRef(taskB));
	const nodeA = pulse.outline.createNode({ label: "RootA", count: 1 });
	const nodeB = pulse.outline.createNode({ label: "RootB", count: 2 });
	await Promise.all([
		connectPulse(pulse).synced,
		connectPulse(taskA).synced,
		connectPulse(taskB).synced,
	]);

	const view = wrap(pulse);
	if (options.lazySubscription)
		expect(getPulseMeta(pulse).changeListeners.size).toBe(0);

	// 1. Sibling fields + same-value write no-op + subscribePulse compatibility
	let coarseCalls = 0;
	const stopCoarse = subscribePulse(pulse, () => coarseCalls++);
	let titleRuns = 0,
		titleVal = "";
	let descRuns = 0,
		descVal = "";
	const stopTitle = effect(() => {
		titleRuns++;
		titleVal = view.title;
	});
	const stopDesc = effect(() => {
		descRuns++;
		descVal = view.description;
	});
	await flush();
	expect({ titleRuns, descRuns, titleVal, descVal }).toEqual({
		titleRuns: 1,
		descRuns: 1,
		titleVal: "Draft",
		descVal: "Initial",
	});

	view.description = "Updated";
	await flush();
	expect(titleRuns).toBe(1);
	expect(descRuns).toBe(2);
	expect(descVal).toBe("Updated");
	expect(coarseCalls).toBe(2);

	// Same-value assignment does not re-run the effect.
	view.title = "Draft";
	await flush();
	expect(titleRuns).toBe(1);
	expect(coarseCalls).toBe(3);

	view.title = "Published";
	await flush();
	expect(titleRuns).toBe(2);
	expect(titleVal).toBe("Published");
	expect(descRuns).toBe(2);
	stopTitle();
	stopDesc();
	stopCoarse();

	// 2. Nested objects + sibling fields + replacement + held view
	let authorNameRuns = 0,
		authorNameVal = "";
	let authorRoleRuns = 0,
		authorRoleVal = "";
	let heldNameRuns = 0,
		heldNameVal = "";
	const heldAuthor = view.author;
	const stopAuthorName = effect(() => {
		authorNameRuns++;
		authorNameVal = view.author.name;
	});
	const stopAuthorRole = effect(() => {
		authorRoleRuns++;
		authorRoleVal = view.author.role;
	});
	const stopHeldName = effect(() => {
		heldNameRuns++;
		heldNameVal = heldAuthor.name;
	});
	await flush();
	expect({ authorNameRuns, authorRoleRuns, heldNameRuns }).toEqual({
		authorNameRuns: 1,
		authorRoleRuns: 1,
		heldNameRuns: 1,
	});

	view.author.role = "Lead";
	await flush();
	expect(authorNameRuns).toBe(1);
	expect(heldNameRuns).toBe(1);
	expect(authorRoleRuns).toBe(2);
	expect(authorRoleVal).toBe("Lead");

	view.title = "Unrelated";
	await flush();
	expect(authorNameRuns).toBe(1);
	expect(authorRoleRuns).toBe(2);
	expect(heldNameRuns).toBe(1);

	heldAuthor.name = "Grace";
	await flush();
	expect(authorNameRuns).toBe(2);
	expect(heldNameRuns).toBe(2);
	expect(authorNameVal).toBe("Grace");
	expect(heldNameVal).toBe("Grace");
	expect(authorRoleRuns).toBe(2);
	stopHeldName();

	// Whole object replacement re-runs readers and tracks the new object.
	view.author = { name: "Grace", role: "Lead" };
	await flush();
	expect(authorNameRuns).toBe(3);
	expect(authorRoleRuns).toBe(3);
	view.author.name = "Linus";
	await flush();
	expect(authorNameRuns).toBe(4);
	expect(authorNameVal).toBe("Linus");
	expect(authorRoleRuns).toBe(3);
	stopAuthorName();
	stopAuthorRole();

	// 3. Arrays: sibling item properties, structural push/pop/splice, move, held item, primitive replace
	const firstItem = view.items[0]!;
	expect(view.items[0]).toBe(firstItem);
	let item0LabelRuns = 0,
		item0LabelVal = "";
	let item0DoneRuns = 0,
		item0DoneVal = false;
	let item1LabelRuns = 0,
		item1LabelVal = "";
	let listLabelsRuns = 0,
		listLabelsVal = "";
	let listLenRuns = 0,
		listLenVal = 0;
	let heldFirstRuns = 0,
		heldFirstVal = "";
	let tag0Runs = 0,
		tag0Val = "";
	let tag1Runs = 0;
	const stopsArray = [
		effect(() => {
			item0LabelRuns++;
			item0LabelVal = view.items[0]!.label;
		}),
		effect(() => {
			item0DoneRuns++;
			item0DoneVal = view.items[0]!.done;
		}),
		effect(() => {
			item1LabelRuns++;
			item1LabelVal = view.items[1]!.label;
		}),
		effect(() => {
			listLabelsRuns++;
			listLabelsVal = view.items.map((x) => x.label).join(",");
		}),
		effect(() => {
			listLenRuns++;
			listLenVal = view.items.length;
		}),
		effect(() => {
			heldFirstRuns++;
			heldFirstVal = firstItem.label;
		}),
		effect(() => {
			tag0Runs++;
			tag0Val = view.tags[0]!;
		}),
		effect(() => {
			tag1Runs++;
			void view.tags[1];
		}),
	];
	await flush();

	// Mutating sibling property `done` on item 0 must NOT re-run label, listLabels, length, or item 1.
	view.items[0]!.done = true;
	await flush();
	expect(item0DoneRuns).toBe(2);
	expect(item0DoneVal).toBe(true);
	expect(item0LabelRuns).toBe(1);
	expect(item1LabelRuns).toBe(1);
	expect(listLabelsRuns).toBe(1);
	expect(listLenRuns).toBe(1);
	expect(heldFirstRuns).toBe(1);

	// Push appends at index 3: length & map re-run, indices 0 and 1 do NOT.
	view.items.push({ label: "D", done: false });
	await flush();
	expect(listLenRuns).toBe(2);
	expect(listLenVal).toBe(4);
	expect(listLabelsRuns).toBe(2);
	expect(listLabelsVal).toBe("A,B,C,D");
	expect(item0LabelRuns).toBe(1);
	expect(item0DoneRuns).toBe(2);
	expect(item1LabelRuns).toBe(1);
	expect(heldFirstRuns).toBe(1);

	// Move(1, 2): swaps B and C; index 0 and length do NOT re-run!
	arrayOperations(view.items).move(1, 2);
	await flush();
	expect(listLabelsVal).toBe("A,C,B,D");
	expect(item0LabelRuns).toBe(1);
	expect(item0DoneRuns).toBe(2);
	expect(listLenRuns).toBe(2);
	expect(item1LabelRuns).toBe(2);
	expect(item1LabelVal).toBe("C");
	expect(heldFirstRuns).toBe(1);

	// Move(0, 1): swaps A and C; heldFirst still points to A and does NOT re-run; identity preserved!
	arrayOperations(view.items).move(0, 1);
	await flush();
	expect(view.items[1]).toBe(firstItem);
	expect(item0LabelRuns).toBe(2);
	expect(item0LabelVal).toBe("C");
	expect(item1LabelRuns).toBe(3);
	expect(item1LabelVal).toBe("A");
	expect(listLenRuns).toBe(2);
	expect(heldFirstRuns).toBe(1);

	// In-place primitive replacement touches only index 0.
	view.tags[0] = "z";
	await flush();
	expect(tag0Runs).toBe(2);
	expect(tag0Val).toBe("z");
	expect(tag1Runs).toBe(1);

	// Structural removal at head shifts indices and changes length.
	view.items.splice(0, 1);
	await flush();
	expect(listLenRuns).toBe(3);
	expect(listLenVal).toBe(3);
	expect(item0LabelVal).toBe("A");
	expect(heldFirstVal).toBe("A");
	for (const stop of stopsArray) stop();

	// 4. Enumeration (Object.keys) & presence (in / Object.hasOwn)
	let keysRuns = 0,
		keysVal = "";
	let hasARuns = 0,
		hasAVal = false;
	let ownBRuns = 0,
		ownBVal = false;
	let valARuns = 0,
		valAVal: string | undefined;
	const stopsFlags = [
		effect(() => {
			keysRuns++;
			keysVal = Object.keys(view.flags).sort().join(",");
		}),
		effect(() => {
			hasARuns++;
			hasAVal = "a" in view.flags;
		}),
		effect(() => {
			ownBRuns++;
			ownBVal = Object.hasOwn(view.flags, "b");
		}),
		effect(() => {
			valARuns++;
			valAVal = view.flags["a"];
		}),
	];
	await flush();
	expect({ keysVal, hasAVal, ownBVal, valAVal }).toEqual({
		keysVal: "a,b",
		hasAVal: true,
		ownBVal: true,
		valAVal: undefined,
	});

	// Updating existing key "b" does not re-run keys, hasA, ownB, or valA.
	view.flags["b"] = "2";
	await flush();
	expect({ keysRuns, hasARuns, ownBRuns, valARuns }).toEqual({
		keysRuns: 1,
		hasARuns: 1,
		ownBRuns: 1,
		valARuns: 1,
	});

	// Updating existing key "a" from undefined -> "x" re-runs ONLY valA (presence unchanged!).
	view.flags["a"] = "x";
	await flush();
	expect(valARuns).toBe(2);
	expect(valAVal).toBe("x");
	expect({ keysRuns, hasARuns, ownBRuns }).toEqual({
		keysRuns: 1,
		hasARuns: 1,
		ownBRuns: 1,
	});

	// Adding new key "c" re-runs ONLY keys.
	view.flags["c"] = "3";
	await flush();
	expect(keysRuns).toBe(2);
	expect(keysVal).toBe("a,b,c");
	expect({ hasARuns, ownBRuns, valARuns }).toEqual({
		hasARuns: 1,
		ownBRuns: 1,
		valARuns: 2,
	});

	// Deleting "a" re-runs keys, hasA, and valA, NOT ownB.
	delete view.flags["a"];
	await flush();
	expect(keysRuns).toBe(3);
	expect(keysVal).toBe("b,c");
	expect(hasARuns).toBe(2);
	expect(hasAVal).toBe(false);
	expect(valARuns).toBe(3);
	expect(valAVal).toBeUndefined();
	expect(ownBRuns).toBe(1);
	for (const stop of stopsFlags) stop();

	// 5. Maps (get, has, size, keys, nested values, instanceof Map)
	expect(view.scores instanceof Map).toBe(true);
	let mapARuns = 0,
		mapAVal: number | undefined;
	let mapBRuns = 0,
		mapBVal: number | undefined;
	let mapHasARuns = 0,
		mapHasAVal = false;
	let mapSizeRuns = 0,
		mapSizeVal = 0;
	let mapKeysRuns = 0,
		mapKeysVal = "";
	const stopsMap = [
		effect(() => {
			mapARuns++;
			mapAVal = view.scores.get("a")?.score;
		}),
		effect(() => {
			mapBRuns++;
			mapBVal = view.scores.get("b")?.score;
		}),
		effect(() => {
			mapHasARuns++;
			mapHasAVal = view.scores.has("a");
		}),
		effect(() => {
			mapSizeRuns++;
			mapSizeVal = view.scores.size;
		}),
		effect(() => {
			mapKeysRuns++;
			mapKeysVal = [...view.scores.keys()].join(",");
		}),
	];
	await flush();

	// Edit nested property inside map entry "a" -> ONLY mapARuns re-runs!
	view.scores.get("a")!.score = 10;
	await flush();
	expect(mapARuns).toBe(2);
	expect(mapAVal).toBe(10);
	expect({ mapBRuns, mapHasARuns, mapSizeRuns, mapKeysRuns }).toEqual({
		mapBRuns: 1,
		mapHasARuns: 1,
		mapSizeRuns: 1,
		mapKeysRuns: 1,
	});

	// Edit sibling nested property "label" inside entry "a" -> NOTHING re-runs!
	view.scores.get("a")!.label = "Alpha2";
	await flush();
	expect({ mapARuns, mapBRuns, mapHasARuns, mapSizeRuns, mapKeysRuns }).toEqual(
		{
			mapARuns: 2,
			mapBRuns: 1,
			mapHasARuns: 1,
			mapSizeRuns: 1,
			mapKeysRuns: 1,
		},
	);

	// Replace existing map entry "b" -> ONLY mapBRuns re-runs!
	view.scores.set("b", { score: 20, label: "Beta2" });
	await flush();
	expect(mapBRuns).toBe(2);
	expect(mapBVal).toBe(20);
	expect({ mapARuns, mapHasARuns, mapSizeRuns, mapKeysRuns }).toEqual({
		mapARuns: 2,
		mapHasARuns: 1,
		mapSizeRuns: 1,
		mapKeysRuns: 1,
	});

	// Add new key "c" -> ONLY size and keys re-run!
	view.scores.set("c", { score: 30, label: "Gamma" });
	await flush();
	expect(mapSizeRuns).toBe(2);
	expect(mapSizeVal).toBe(3);
	expect(mapKeysRuns).toBe(2);
	expect(mapKeysVal).toBe("a,b,c");
	expect({ mapARuns, mapBRuns, mapHasARuns }).toEqual({
		mapARuns: 2,
		mapBRuns: 2,
		mapHasARuns: 1,
	});

	// Delete "a" -> mapA, hasA, size, keys re-run; mapB does NOT!
	view.scores.delete("a");
	await flush();
	expect(mapARuns).toBe(3);
	expect(mapAVal).toBeUndefined();
	expect(mapHasARuns).toBe(2);
	expect(mapHasAVal).toBe(false);
	expect(mapSizeRuns).toBe(3);
	expect(mapKeysRuns).toBe(3);
	expect(mapBRuns).toBe(2);
	for (const stop of stopsMap) stop();

	// 6. Counters + PlainText + RichText
	let likesRuns = 0,
		likesVal = 0;
	let viewsRuns = 0;
	let summaryRuns = 0,
		summaryVal = "";
	let bodyRuns = 0,
		bodyVal = "";
	const stopsLeaves = [
		effect(() => {
			likesRuns++;
			likesVal = view.likes.value;
		}),
		effect(() => {
			viewsRuns++;
			void view.views.value;
		}),
		effect(() => {
			summaryRuns++;
			summaryVal = view.summary.text;
		}),
		effect(() => {
			bodyRuns++;
			bodyVal = view.body.text;
		}),
	];
	await flush();

	view.likes.increment(2);
	await flush();
	expect(likesRuns).toBe(2);
	expect(likesVal).toBe(2);
	expect({ viewsRuns, summaryRuns, bodyRuns }).toEqual({
		viewsRuns: 1,
		summaryRuns: 1,
		bodyRuns: 1,
	});

	// Same-total counter.set is a no-op.
	view.likes.set(2);
	await flush();
	expect(likesRuns).toBe(2);

	view.summary.insert(5, "!");
	await flush();
	expect(summaryRuns).toBe(2);
	expect(summaryVal).toBe("Hello!");
	expect({ likesRuns, viewsRuns, bodyRuns }).toEqual({
		likesRuns: 2,
		viewsRuns: 1,
		bodyRuns: 1,
	});

	view.body.insert(5, "!");
	await flush();
	expect(bodyRuns).toBe(2);
	expect(bodyVal).toBe("World!");
	expect({ likesRuns, viewsRuns, summaryRuns }).toEqual({
		likesRuns: 2,
		viewsRuns: 1,
		summaryRuns: 2,
	});
	for (const stop of stopsLeaves) stop();

	// 6b. Captured Counter + PlainText + RichText read methods track on invocation,
	// keep stable method identities, and mutator access does not track.
	expect(view.likes.toJSON).toBe(view.likes.toJSON);
	expect(view.summary.toString).toBe(view.summary.toString);
	expect(view.body.toDelta).toBe(view.body.toDelta);
	expect(view.body[Symbol.iterator]).toBe(view.body[Symbol.iterator]);

	const { toJSON: likesToJSON } = view.likes;
	const {
		toString: summaryToString,
		anchorAt: summaryAnchorAt,
		indexOf: summaryIndexOf,
	} = view.summary;
	const summaryIter = view.summary[Symbol.iterator];
	const { toString: bodyToString, toDelta: bodyToDelta } = view.body;
	const anchor = summaryAnchorAt(2);

	let capLikesRuns = 0,
		capLikesVal = 0;
	let capSummaryRuns = 0,
		capSummaryVal = "",
		capAnchorPos: number | undefined,
		capChars = "";
	let capBodyRuns = 0,
		capBodyVal = "",
		capDeltaLen = 0;
	let mutatorRefRuns = 0;
	const stopsCap = [
		effect(() => {
			capLikesRuns++;
			capLikesVal = likesToJSON();
		}),
		effect(() => {
			capSummaryRuns++;
			capSummaryVal = summaryToString();
			capAnchorPos = summaryIndexOf(anchor);
			capChars = Array.from({ [Symbol.iterator]: summaryIter }).join("");
		}),
		effect(() => {
			capBodyRuns++;
			capBodyVal = bodyToString();
			capDeltaLen = bodyToDelta().length;
		}),
		effect(() => {
			mutatorRefRuns++;
			void view.likes.increment;
			void view.summary.insert;
			void view.body.format;
		}),
	];
	await flush();
	expect({
		capLikesRuns,
		capLikesVal,
		capSummaryRuns,
		capSummaryVal,
		capAnchorPos,
		capChars,
		capBodyRuns,
		capBodyVal,
		capDeltaLen,
		mutatorRefRuns,
	}).toEqual({
		capLikesRuns: 1,
		capLikesVal: 2,
		capSummaryRuns: 1,
		capSummaryVal: "Hello!",
		capAnchorPos: 2,
		capChars: "Hello!",
		capBodyRuns: 1,
		capBodyVal: "World!",
		capDeltaLen: 1,
		mutatorRefRuns: 1,
	});

	pulse.likes.increment(3);
	await flush();
	expect({ capLikesRuns, capLikesVal, capSummaryRuns, capBodyRuns }).toEqual({
		capLikesRuns: 2,
		capLikesVal: 5,
		capSummaryRuns: 1,
		capBodyRuns: 1,
	});
	expect(mutatorRefRuns).toBe(1);

	pulse.summary.insert(0, "X");
	await flush();
	expect({
		capSummaryRuns,
		capSummaryVal,
		capAnchorPos,
		capChars,
		capLikesRuns,
		capBodyRuns,
	}).toEqual({
		capSummaryRuns: 2,
		capSummaryVal: "XHello!",
		capAnchorPos: 3,
		capChars: "XHello!",
		capLikesRuns: 2,
		capBodyRuns: 1,
	});
	expect(mutatorRefRuns).toBe(1);

	pulse.body.format(0, 2, { bold: true });
	await flush();
	expect({
		capBodyRuns,
		capBodyVal,
		capDeltaLen,
		capLikesRuns,
		capSummaryRuns,
	}).toEqual({
		capBodyRuns: 2,
		capBodyVal: "World!",
		capDeltaLen: 2,
		capLikesRuns: 2,
		capSummaryRuns: 2,
	});
	expect(mutatorRefRuns).toBe(1);
	for (const stop of stopsCap) stop();

	// 6c. Leaf shell proxies reject mutation/extensibility operations without poisoning reads.
	for (const [leaf, prop] of [
		[view.likes, "value"],
		[view.likes, "increment"],
		[view.summary, "text"],
		[view.body, "toDelta"],
	] as const) {
		expect(Reflect.deleteProperty(leaf, prop)).toBe(false);
		expect(Reflect.defineProperty(leaf, prop, { value: 99 })).toBe(false);
		expect(Reflect.set(leaf, prop, 99)).toBe(false);
		expect(Reflect.preventExtensions(leaf)).toBe(false);
		expect(Reflect.setPrototypeOf(leaf, null)).toBe(false);
		expect(Reflect.setPrototypeOf(leaf, Object.prototype)).toBe(true);
		expect(Reflect.ownKeys(leaf).length).toBeGreaterThan(0);
	}
	expect(view.likes.value).toBe(5);
	expect(view.summary.text).toBe("XHello!");
	expect(view.body.text).toBe("World!");

	// 7. Tree & TreeNode fine-grained data vs structure
	const viewNodeA = view.outline.getNode(nodeA.id)!;
	const viewNodeB = view.outline.getNode(nodeB.id)!;
	expect(view.outline.getNode(nodeA.id)).toBe(viewNodeA);
	let treeRootsRuns = 0,
		treeRootsVal = "";
	let nodeALabelRuns = 0,
		nodeALabelVal = "";
	let nodeACountRuns = 0;
	let nodeBLabelRuns = 0;
	let treeJsonRuns = 0;
	const stopsTree = [
		effect(() => {
			treeRootsRuns++;
			treeRootsVal = view.outline
				.roots()
				.map((n) => n.id)
				.join(",");
		}),
		effect(() => {
			nodeALabelRuns++;
			nodeALabelVal = viewNodeA.data.label;
		}),
		effect(() => {
			nodeACountRuns++;
			void viewNodeA.data.count;
		}),
		effect(() => {
			nodeBLabelRuns++;
			void viewNodeB.data.label;
		}),
		effect(() => {
			treeJsonRuns++;
			void view.outline.toJSON();
		}),
	];
	await flush();

	// Mutating nodeA.data.label re-runs ONLY labelA and toJSON, NOT roots/countA/labelB!
	viewNodeA.data.label = "RootA2";
	await flush();
	expect(nodeALabelRuns).toBe(2);
	expect(nodeALabelVal).toBe("RootA2");
	expect(treeJsonRuns).toBe(2);
	expect({ treeRootsRuns, nodeACountRuns, nodeBLabelRuns }).toEqual({
		treeRootsRuns: 1,
		nodeACountRuns: 1,
		nodeBLabelRuns: 1,
	});

	// Reparenting viewNodeB under viewNodeA (passing wrapped TreeNode!) re-runs roots + toJSON, NOT data readers!
	viewNodeB.move(viewNodeA);
	await flush();
	expect(treeRootsRuns).toBe(2);
	expect(treeRootsVal).toBe(nodeA.id);
	expect(treeJsonRuns).toBe(3);
	expect({ nodeALabelRuns, nodeACountRuns, nodeBLabelRuns }).toEqual({
		nodeALabelRuns: 2,
		nodeACountRuns: 1,
		nodeBLabelRuns: 1,
	});
	// Creating a child using wrapped parent TreeNode works seamlessly.
	const viewNodeC = view.outline.createNode(
		{ label: "ChildC", count: 3 },
		viewNodeA,
	);
	expect(viewNodeC.parent()).toBe(viewNodeA);

	// Tree and TreeNode shell proxies reject mutation/extensibility operations without poisoning reads.
	for (const [target, prop] of [
		[view.outline, "roots"],
		[viewNodeA, "id"],
	] as const) {
		expect(Reflect.deleteProperty(target, prop)).toBe(false);
		expect(Reflect.defineProperty(target, prop, { value: "poison" })).toBe(
			false,
		);
		expect(Reflect.set(target, prop, "poison")).toBe(false);
		expect(Reflect.preventExtensions(target)).toBe(false);
		expect(Reflect.setPrototypeOf(target, null)).toBe(false);
		expect(Reflect.setPrototypeOf(target, Object.prototype)).toBe(true);
		expect(Reflect.ownKeys(target).length).toBeGreaterThan(0);
	}
	expect(view.outline.roots().length).toBe(1);
	expect(viewNodeA.data.label).toBe("RootA2");
	for (const stop of stopsTree) stop();

	// 8. Conditional dependencies
	let condRuns = 0,
		condVal = "";
	const stopCond = effect(() => {
		condRuns++;
		condVal = view.show ? view.first : view.last;
	});
	await flush();
	expect({ condRuns, condVal }).toEqual({ condRuns: 1, condVal: "Ada" });

	// Untracked branch (`last`) does not re-run.
	view.last = "Lovelace";
	await flush();
	expect(condRuns).toBe(1);

	// Switch branch: `first` is dropped, `last` is tracked.
	view.show = false;
	await flush();
	expect({ condRuns, condVal }).toEqual({ condRuns: 2, condVal: "Lovelace" });

	// Old branch (`first`) no longer triggers!
	view.first = "Augusta";
	await flush();
	expect(condRuns).toBe(2);

	// Active branch (`last`) triggers!
	view.last = "King";
	await flush();
	expect({ condRuns, condVal }).toEqual({ condRuns: 3, condVal: "King" });
	stopCond();

	// 9. Materialized bindings (aliases + optional aliases + derived getters + enumeration/hasOwn)
	const matPulse = createPulse(
		MaterializedDoc,
		{
			heading: "H1",
			subtitle: "S1",
			first: "Ada",
			last: "Lovelace",
			other: "x",
		},
		{ scope: createPulseScope() },
	);
	const matView = wrap(matPulse);
	let matTitleRuns = 0,
		matTitleVal = "";
	let matSubRuns = 0,
		matSubVal: string | undefined;
	let matFullRuns = 0,
		matFullVal = "";
	let matKeysRuns = 0,
		matKeysVal: string[] = [];
	let matHasTitleRuns = 0,
		matHasTitleVal = false;
	let matHasSubRuns = 0,
		matHasSubVal = false;
	let matInSubRuns = 0,
		matInSubVal = false;
	let matHasFullRuns = 0,
		matHasFullVal = false;
	let matSpreadTitleRuns = 0,
		matSpreadTitleVal = "";
	const stopsMat = [
		effect(() => {
			matTitleRuns++;
			matTitleVal = matView.title;
		}),
		effect(() => {
			matSubRuns++;
			matSubVal = matView.subTitle;
		}),
		effect(() => {
			matFullRuns++;
			matFullVal = matView.fullName;
		}),
		effect(() => {
			matKeysRuns++;
			matKeysVal = Object.keys(matView).sort();
		}),
		effect(() => {
			matHasTitleRuns++;
			matHasTitleVal = Object.hasOwn(matView, "title");
		}),
		effect(() => {
			matHasSubRuns++;
			matHasSubVal = Object.hasOwn(matView, "subTitle");
		}),
		effect(() => {
			matInSubRuns++;
			matInSubVal = "subTitle" in matView;
		}),
		effect(() => {
			matHasFullRuns++;
			matHasFullVal = Object.hasOwn(matView, "fullName");
		}),
		effect(() => {
			matSpreadTitleRuns++;
			matSpreadTitleVal = { ...matView }.title;
		}),
	];
	await flush();
	expect({
		matTitleVal,
		matSubVal,
		matFullVal,
		matHasTitleVal,
		matHasSubVal,
		matInSubVal,
		matHasFullVal,
		matSpreadTitleVal,
	}).toEqual({
		matTitleVal: "H1",
		matSubVal: "S1",
		matFullVal: "Ada Lovelace",
		matHasTitleVal: true,
		matHasSubVal: true,
		matInSubVal: true,
		matHasFullVal: true,
		matSpreadTitleVal: "H1",
	});
	expect(matKeysVal).toContain("title");
	expect(matKeysVal).toContain("subTitle");
	expect(matKeysVal).toContain("fullName");
	expect(matKeysVal).not.toContain("heading");
	expect(matKeysVal).not.toContain("subtitle");

	// Unrelated sibling field does not trigger alias/derived/keys/presence effects.
	matPulse.other = "y";
	await flush();
	expect({
		matTitleRuns,
		matSubRuns,
		matFullRuns,
		matKeysRuns,
		matHasTitleRuns,
		matHasSubRuns,
		matInSubRuns,
		matHasFullRuns,
	}).toEqual({
		matTitleRuns: 1,
		matSubRuns: 1,
		matFullRuns: 1,
		matKeysRuns: 1,
		matHasTitleRuns: 1,
		matHasSubRuns: 1,
		matInSubRuns: 1,
		matHasFullRuns: 1,
	});

	// Updating alias value re-runs value/spread readers, NOT Object.keys or Object.hasOwn!
	matView.title = "H2";
	await flush();
	expect({
		matTitleRuns,
		matTitleVal,
		matSpreadTitleVal,
		matFullRuns,
		matKeysRuns,
		matHasTitleRuns,
		matHasSubRuns,
		matInSubRuns,
		matHasFullRuns,
	}).toEqual({
		matTitleRuns: 2,
		matTitleVal: "H2",
		matSpreadTitleVal: "H2",
		matFullRuns: 1,
		matKeysRuns: 1,
		matHasTitleRuns: 1,
		matHasSubRuns: 1,
		matInSubRuns: 1,
		matHasFullRuns: 1,
	});
	expect(matSpreadTitleRuns).toBeGreaterThanOrEqual(2);

	// Updating derived binding input re-runs fullName, NOT Object.keys or Object.hasOwn!
	matPulse.first = "Grace";
	await flush();
	expect({
		matTitleRuns,
		matFullRuns,
		matFullVal,
		matKeysRuns,
		matHasTitleRuns,
		matHasSubRuns,
		matInSubRuns,
		matHasFullRuns,
	}).toEqual({
		matTitleRuns: 2,
		matFullRuns: 2,
		matFullVal: "Grace Lovelace",
		matKeysRuns: 1,
		matHasTitleRuns: 1,
		matHasSubRuns: 1,
		matInSubRuns: 1,
		matHasFullRuns: 1,
	});

	// Updating optional alias value while present re-runs ONLY subTitle value reader!
	matPulse.subTitle = "S2";
	await flush();
	expect({
		matSubRuns,
		matSubVal,
		matKeysRuns,
		matHasTitleRuns,
		matHasSubRuns,
		matInSubRuns,
		matHasFullRuns,
	}).toEqual({
		matSubRuns: 2,
		matSubVal: "S2",
		matKeysRuns: 1,
		matHasTitleRuns: 1,
		matHasSubRuns: 1,
		matInSubRuns: 1,
		matHasFullRuns: 1,
	});

	// Deleting optional alias removes it from Object.keys, Object.hasOwn, and `in` (both raw & view)!
	delete matPulse.subTitle;
	await flush();
	expect(Object.hasOwn(matPulse, "subTitle")).toBe(false);
	expect(Object.keys(matPulse)).not.toContain("subTitle");
	expect({
		matSubRuns,
		matSubVal,
		matKeysRuns,
		matHasSubRuns,
		matHasSubVal,
		matInSubRuns,
		matInSubVal,
		matHasTitleRuns,
		matHasFullRuns,
		matTitleRuns,
		matFullRuns,
	}).toEqual({
		matSubRuns: 3,
		matSubVal: undefined,
		matKeysRuns: 2,
		matHasSubRuns: 2,
		matHasSubVal: false,
		matInSubRuns: 2,
		matInSubVal: false,
		matHasTitleRuns: 1,
		matHasFullRuns: 1,
		matTitleRuns: 2,
		matFullRuns: 2,
	});
	expect(matKeysVal).not.toContain("subTitle");

	// Re-adding optional alias restores presence and enumeration!
	matView.subTitle = "S3";
	await flush();
	expect(Object.hasOwn(matPulse, "subTitle")).toBe(true);
	expect(Object.keys(matPulse)).toContain("subTitle");
	expect({
		matSubRuns,
		matSubVal,
		matKeysRuns,
		matHasSubRuns,
		matHasSubVal,
		matInSubRuns,
		matInSubVal,
		matHasTitleRuns,
		matHasFullRuns,
		matTitleRuns,
		matFullRuns,
	}).toEqual({
		matSubRuns: 4,
		matSubVal: "S3",
		matKeysRuns: 3,
		matHasSubRuns: 3,
		matHasSubVal: true,
		matInSubRuns: 3,
		matInSubVal: true,
		matHasTitleRuns: 1,
		matHasFullRuns: 1,
		matTitleRuns: 2,
		matFullRuns: 2,
	});
	expect(matKeysVal).toContain("subTitle");

	// Optional alias on an untyped pulse where its source key is absent from creation has no own descriptor.
	const UntypedAliased = definePulse<
		PulseProperties<"UntypedAliased"> & { heading: string; subtitle?: string }
	>("UntypedAliased").materialize<
		PulseProperties<"UntypedAliased"> & { title: string; subTitle?: string }
	>(({ bind }) => ({
		title: bind("heading"),
		subTitle: bind("subtitle"),
	}));
	const absentMat = createPulse(
		UntypedAliased,
		{ heading: "H0" },
		{ scope: createPulseScope() },
	);
	const absentView = wrap(absentMat);
	expect(Object.hasOwn(absentMat, "subTitle")).toBe(false);
	expect("subTitle" in absentMat).toBe(false);
	expect(Object.keys(absentMat)).not.toContain("subTitle");
	expect(Object.hasOwn(absentView, "subTitle")).toBe(false);
	expect("subTitle" in absentView).toBe(false);
	expect(Object.keys(absentView)).not.toContain("subTitle");
	destroyPulse(absentMat);

	for (const stop of stopsMat) stop();
	destroyPulse(matPulse);

	// 10. Remote edits + atomic batching consistency + restorePulse
	await connectPulse(pulse).synced;
	const peer = await loadPulse(RichDoc, pulse.id, {
		scope: createPulseScope(),
		connectors: [connector],
		connect: false,
		waitFor: "all",
	});
	let remoteTitleRuns = 0;
	let remoteFullRuns = 0;
	const remoteFullSeen: string[] = [];
	const stopRemTitle = effect(() => {
		remoteTitleRuns++;
		void view.title;
	});
	const stopRemFull = effect(() => {
		remoteFullRuns++;
		remoteFullSeen.push(`${view.first} ${view.last}`);
	});
	await flush();
	expect(remoteTitleRuns).toBe(1);
	expect(remoteFullRuns).toBe(1);

	const vBefore = getPulseMeta(pulse).log.vector;
	peer.first = "Grace";
	peer.last = "Hopper";
	applyPulseUpdates(pulse, exportPulseUpdates(peer, vBefore));
	await flush();
	// Title was NOT touched by the remote batch!
	expect(remoteTitleRuns).toBe(1);
	expect(remoteFullSeen.at(-1)).toBe("Grace Hopper");
	if (options.coalescesBatch) expect(remoteFullRuns).toBe(2);

	// restorePulse replaces root -> effects re-run with restored values and stay live.
	const initialVersion = getPulseHistory(pulse)[0]!.version;
	restorePulse(pulse, initialVersion);
	await flush();
	expect(remoteTitleRuns).toBe(2);
	expect(remoteFullSeen.at(-1)).toBe("Ada Byron");
	view.first = "Restored";
	await flush();
	expect(remoteFullSeen.at(-1)).toBe("Restored Byron");
	stopRemTitle();
	stopRemFull();
	destroyPulse(peer);

	// 11. Sub-pulse reference loading & teardown isolation
	const lazyScope = createPulseScope();
	const lazyParent = await loadPulse(RichDoc, pulse.id, {
		scope: lazyScope,
		connectors: [connector],
		waitFor: "all",
		subPulses: false,
	});
	// Ensure pulse.tasks has taskA & taskB again (restorePulse reset to empty tasks)
	const parent2 = createPulse(
		RichDoc,
		{
			id: crypto.randomUUID(),
			title: "Board",
			description: "D",
			show: true,
			first: "A",
			last: "B",
			author: { name: "Ada", role: "Dev" },
			tags: [],
			items: [],
			flags: {},
			scores: new Map(),
			likes: counter(0),
			views: counter(0),
			summary: plainText(""),
			body: richText(""),
			outline: {},
			tasks: [],
		},
		{ scope: createPulseScope(), connectors: [connector] },
	);
	const childA = createPulse(Task, { label: "ChildA" }, { parent: parent2 });
	const childB = createPulse(Task, { label: "ChildB" }, { parent: parent2 });
	parent2.tasks.push(pulseRef(childA), pulseRef(childB));
	await Promise.all([
		connectPulse(parent2).synced,
		connectPulse(childA).synced,
		connectPulse(childB).synced,
	]);

	const lazyBoard = await loadPulse(RichDoc, parent2.id, {
		scope: createPulseScope(),
		connectors: [connector],
		waitFor: "all",
		subPulses: false,
	});
	const lazyBoardView = wrap(lazyBoard);
	let boardTitleRuns = 0;
	let refARuns = 0,
		refAVal = "";
	let refBRuns = 0,
		refBVal = "";
	const stopBoardTitle = effect(() => {
		boardTitleRuns++;
		void lazyBoardView.title;
	});
	const stopRefA = effect(() => {
		refARuns++;
		refAVal = lazyBoardView.tasks[0]!.pulse?.label ?? "loading";
	});
	const stopRefB = effect(() => {
		refBRuns++;
		refBVal = lazyBoardView.tasks[1]!.pulse?.label ?? "loading";
	});
	await flush();
	expect({ boardTitleRuns, refARuns, refBRuns, refAVal, refBVal }).toEqual({
		boardTitleRuns: 1,
		refARuns: 1,
		refBRuns: 1,
		refAVal: "loading",
		refBVal: "loading",
	});

	// Loading ONLY childA re-runs ONLY refA, NOT boardTitle or refB!
	const loadedChildA = await lazyBoardView.tasks[0]!.load({ waitFor: "all" });
	await flush();
	expect(refARuns).toBe(2);
	expect(refAVal).toBe("ChildA");
	expect(boardTitleRuns).toBe(1);
	expect(refBRuns).toBe(1);

	// Editing loadedChildA re-runs ONLY refA!
	loadedChildA.label = "ChildA2";
	await flush();
	expect(refARuns).toBe(3);
	expect(refAVal).toBe("ChildA2");
	expect(boardTitleRuns).toBe(1);
	expect(refBRuns).toBe(1);

	// Destroying loadedChildA re-runs ONLY refA (returns to "loading")!
	destroyPulse(loadedChildA);
	await flush();
	expect(refARuns).toBe(4);
	expect(refAVal).toBe("loading");
	expect(boardTitleRuns).toBe(1);
	expect(refBRuns).toBe(1);

	stopBoardTitle();
	stopRefA();
	stopRefB();
	await flush();

	// 12. Disposal & lazy subscription cleanup
	if (options.lazySubscription) {
		expect(getPulseMeta(lazyBoard).changeListeners.size).toBe(0);
		expect(getPulseMeta(pulse).changeListeners.size).toBe(0);
	}
	// Disposed effect never runs again on subsequent edits.
	const titleBefore = boardTitleRuns;
	lazyBoard.title = "AfterDispose";
	await flush();
	expect(boardTitleRuns).toBe(titleBefore);

	destroyPulse(lazyParent);
	destroyPulse(lazyBoard);
	expect(getPulseMeta(lazyBoard).changeListeners.size).toBe(0);
	destroyPulse(childA);
	destroyPulse(childB);
	destroyPulse(parent2);
	destroyPulse(taskA);
	destroyPulse(taskB);
	destroyPulse(pulse);
}
