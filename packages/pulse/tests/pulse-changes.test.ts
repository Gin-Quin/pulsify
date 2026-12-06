import { describe, expect, test } from "bun:test";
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
} from "../source/index.js";
import {
	proxyNode,
	subscribePulseChanges,
	type PulseChangeBatch,
} from "../source/bindings.js";

const Child = definePulse(
	"ChangeChild",
	object({ name: "string" }),
).materialize();

const Doc = definePulse(
	"ChangeDoc",
	versioned(
		object({
			title: "string",
			description: "string",
			author: object({ name: "string", role: "string" }),
			tags: array("string"),
			items: array(object({ label: "string", done: "boolean" })),
			flags: record(optional("string")),
			scores: map("string", "int"),
			likes: counter(),
			summary: plainText(),
			body: richText(),
			outline: tree(object({ label: "string" })),
			child: optional(sub(Child)),
		}),
	),
).materialize();

function createDoc(options = {}) {
	return createPulse(
		Doc,
		{
			title: "Draft",
			description: "Initial",
			author: { name: "Ada", role: "Dev" },
			tags: ["a", "b"],
			items: [
				{ label: "One", done: false },
				{ label: "Two", done: false },
				{ label: "Three", done: false },
			],
			flags: { x: undefined, y: "1" },
			scores: new Map([["a", 1]]),
			likes: counter(0),
			summary: plainText("Hello"),
			body: richText("World"),
			outline: {},
		},
		{ scope: createPulseScope(), ...options },
	);
}

describe("subscribePulseChanges granular notifications", () => {
	test("reports only the mutated node and key, skips no-op writes, and preserves subscribePulse", () => {
		const doc = createDoc();
		const root = getPulseMeta(doc).model.root!;
		const batches: PulseChangeBatch[] = [];
		let coarse = 0;
		const stopGranular = subscribePulseChanges(doc, (b) => batches.push(b));
		const stopCoarse = subscribePulse(doc, () => coarse++);
		try {
			expect(coarse).toBe(1);
			expect(batches.length).toBe(0);

			doc.title = "Ready";
			expect(coarse).toBe(2);
			expect(batches.length).toBe(1);
			expect(batches[0]!.reset).toBe(false);
			expect([...batches[0]!.nodes.keys()]).toEqual([root]);
			expect([...batches[0]!.nodes.get(root)!.props!]).toEqual(["title"]);
			expect(batches[0]!.nodes.get(root)!.has).toBeUndefined();
			expect(batches[0]!.nodes.get(root)!.keys).toBeUndefined();

			// Same-value scalar write still notifies subscribePulse (commit occurred),
			// but produces no granular change batch.
			doc.title = "Ready";
			expect(coarse).toBe(3);
			expect(batches.length).toBe(1);

			// Nested object write touches only the child node.
			const authorNode = proxyNode(doc.author)!;
			doc.author.role = "Lead";
			expect(batches.length).toBe(2);
			expect([...batches[1]!.nodes.keys()]).toEqual([authorNode]);
			expect([...batches[1]!.nodes.get(authorNode)!.props!]).toEqual(["role"]);
		} finally {
			stopGranular();
			stopCoarse();
			destroyPulse(doc);
		}
	});

	test("reports exact array index ranges for push, pop, move, splice, and in-place replacement", () => {
		const doc = createDoc();
		const itemsNode = proxyNode(doc.items)!;
		const tagsNode = proxyNode(doc.tags)!;
		const batches: PulseChangeBatch[] = [];
		const stop = subscribePulseChanges(doc, (b) => batches.push(b));
		try {
			// Push at end: range is [3, 4), prevLength 3 -> nextLength 4.
			doc.items.push({ label: "Four", done: false });
			expect(batches.at(-1)!.nodes.get(itemsNode)?.arrayRange).toEqual({
				from: 3,
				to: 4,
				prevLength: 3,
				nextLength: 4,
			});

			// Move(1, 2): only indices [1, 3) changed; length unchanged.
			arrayOperations(doc.items).move(1, 2);
			expect(batches.at(-1)!.nodes.get(itemsNode)?.arrayRange).toEqual({
				from: 1,
				to: 3,
				prevLength: 4,
				nextLength: 4,
			});
			expect(batches.at(-1)!.nodes.get(itemsNode)?.keys).toBeUndefined();

			// In-place primitive assignment: only props {"0"}, no arrayRange or keys.
			doc.tags[0] = "z";
			const tagChange = batches.at(-1)!.nodes.get(tagsNode)!;
			expect([...tagChange.props!]).toEqual(["0"]);
			expect(tagChange.arrayRange).toBeUndefined();
			expect(tagChange.keys).toBeUndefined();

			// Pop at end: range is [3, 4), prevLength 4 -> nextLength 3.
			doc.items.pop();
			expect(batches.at(-1)!.nodes.get(itemsNode)?.arrayRange).toEqual({
				from: 3,
				to: 4,
				prevLength: 4,
				nextLength: 3,
			});
		} finally {
			stop();
			destroyPulse(doc);
		}
	});

	test("reports presence/keys, map, counter, text, tree, restore reset, and sub-pulse refs", async () => {
		const connector = createMemoryConnector(new PulseRelay());
		const doc = createDoc({ connectors: [connector] });
		const flagsNode = proxyNode(doc.flags)!;
		const scoresNode = proxyNode(doc.scores)!;
		const likesNode = proxyNode(doc.likes)!;
		const summaryNode = proxyNode(doc.summary)!;
		const bodyNode = proxyNode(doc.body)!;
		const outlineNode = proxyNode(doc.outline)!;
		const batches: PulseChangeBatch[] = [];
		const stop = subscribePulseChanges(doc, (b) => batches.push(b));
		try {
			// Record existing key update vs add vs delete
			doc.flags["x"] = "filled";
			expect(batches.at(-1)!.nodes.get(flagsNode)?.has).toBeUndefined();
			expect(batches.at(-1)!.nodes.get(flagsNode)?.keys).toBeUndefined();
			expect([...batches.at(-1)!.nodes.get(flagsNode)!.props!]).toEqual(["x"]);

			doc.flags["z"] = "new";
			expect([...batches.at(-1)!.nodes.get(flagsNode)!.has!]).toEqual(["z"]);
			expect(batches.at(-1)!.nodes.get(flagsNode)!.keys).toBe(true);

			delete doc.flags["x"];
			expect([...batches.at(-1)!.nodes.get(flagsNode)!.has!]).toEqual(["x"]);
			expect(batches.at(-1)!.nodes.get(flagsNode)!.keys).toBe(true);

			// Map update vs add
			doc.scores.set("a", 2);
			expect(batches.at(-1)!.nodes.get(scoresNode)?.keys).toBeUndefined();
			expect([...batches.at(-1)!.nodes.get(scoresNode)!.props!]).toEqual(["a"]);

			doc.scores.set("b", 5);
			expect(batches.at(-1)!.nodes.get(scoresNode)!.keys).toBe(true);
			expect([...batches.at(-1)!.nodes.get(scoresNode)!.has!]).toEqual(["b"]);

			// Counter
			doc.likes.increment(3);
			expect(batches.at(-1)!.nodes.get(likesNode)?.self).toBe(true);

			// PlainText and RichText
			doc.summary.insert(5, "!");
			expect(batches.at(-1)!.nodes.get(summaryNode)?.self).toBe(true);
			doc.body.format(0, 5, { bold: true });
			expect(batches.at(-1)!.nodes.get(bodyNode)?.self).toBe(true);

			// Tree node data vs structure
			const nodeA = doc.outline.createNode({ label: "A" });
			expect(batches.at(-1)!.nodes.get(outlineNode)?.keys).toBe(true);
			expect(batches.at(-1)!.nodes.get(outlineNode)?.subtree).toBe(true);

			nodeA.data.label = "A2";
			expect(batches.at(-1)!.nodes.get(outlineNode)?.keys).toBeUndefined();
			expect(batches.at(-1)!.nodes.get(outlineNode)?.subtree).toBe(true);

			// Remote batch merges multiple field updates into one batch.
			await connectPulse(doc).synced;
			const other = await loadPulse(Doc, doc.id, {
				scope: createPulseScope(),
				connectors: [connector],
				waitFor: "all",
			});
			const vBefore = getPulseMeta(doc).log.vector;
			const offlineDoc = createDoc({ sessionId: 70001 });
			const peerDoc = await loadPulse(Doc, doc.id, {
				scope: createPulseScope(),
				connectors: [connector],
				connect: false,
				waitFor: "all",
			});
			peerDoc.title = "BatchTitle";
			peerDoc.description = "BatchDesc";
			const frames = exportPulseUpdates(peerDoc, vBefore);
			const beforeCount = batches.length;
			applyPulseUpdates(doc, frames);
			expect(batches.length).toBe(beforeCount + 1);
			const rootNode = getPulseMeta(doc).model.root!;
			expect(batches.at(-1)!.nodes.get(rootNode)?.props?.has("title")).toBe(
				true,
			);
			expect(
				batches.at(-1)!.nodes.get(rootNode)?.props?.has("description"),
			).toBe(true);

			// Restore emits reset: true
			const firstVersion = getPulseHistory(doc)[0]!.version;
			restorePulse(doc, firstVersion);
			expect(batches.at(-1)!.reset).toBe(true);

			// Sub-pulse ref scope transition emits refs: Set { child.id }
			const child = createPulse(Child, { name: "C1" }, { parent: doc });
			const childId = child.id;
			await connectPulse(child).synced;
			doc.child = pulseRef(child);
			const beforeDestroy = batches.length;
			destroyPulse(child);
			expect(batches.length).toBe(beforeDestroy + 1);
			expect(batches.at(-1)!.refs?.has(childId)).toBe(true);
			expect(batches.at(-1)!.nodes.size).toBe(0);

			destroyPulse(other);
			destroyPulse(offlineDoc);
			destroyPulse(peerDoc);
		} finally {
			stop();
			destroyPulse(doc);
		}
	});
});
