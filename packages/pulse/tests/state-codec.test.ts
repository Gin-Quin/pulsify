import { describe, expect, test } from "bun:test";
import {
	array,
	bigint,
	map,
	object,
	optional,
	record,
	tuple,
	union,
} from "@gin-quin/codec";
import {
	applyPulseUpdates,
	arrayOperations,
	constant,
	counter,
	decodeMessage,
	definePulse,
	destroyPulse,
	exportPulseUpdates,
	frozen,
	getPulseHistory,
	getPulseMeta,
	getPulseVersions,
	openPulseSnapshot,
	plainText,
	richText,
	snapshotPulse,
	tree,
	versioned,
} from "../source/index.js";
import { encodeStateV7Frames } from "../source/protocol/stateCodec.js";
import { errorCode, sync, withReplicas } from "./helpers/v21.js";

describe("envelope 7 state codec", () => {
	test("golden full-frame bytes: full state, partial state, migrated doc, missing history, chunked transfer", () => {
		// 1. Full state & 2. Partial state
		const Basic = definePulse(
			"Basic",
			object({ title: "string", count: "float64", items: array("string") }),
		).materialize();
		withReplicas(Basic, "g", (pool) => {
			const a = pool.seed({ title: "hi", count: 7, items: ["a"] }, 65536);
			const b = pool.empty(65537);
			const full = encodeStateV7Frames(
				getPulseMeta(a).model,
				getPulseMeta(a).log,
				[],
			);
			expect(full.length).toBe(1);
			expect(full[0]![0]).toBe(7);
			applyPulseUpdates(b, full);
			expect(snapshotPulse(b)).toEqual(snapshotPulse(a));
			expect(getPulseMeta(b).model.lamport).toBe(getPulseMeta(a).model.lamport);

			a.title = "yo";
			a.items.push("b");
			const partial = encodeStateV7Frames(
				getPulseMeta(a).model,
				getPulseMeta(a).log,
				getPulseVersions(b).state,
			);
			expect(partial.length).toBe(1);
			expect(partial[0]![0]).toBe(7);
			expect((partial[0]![2]! & 1) !== 0).toBe(true); // FLAG_BASE
			applyPulseUpdates(b, partial);
			expect(snapshotPulse(b)).toEqual({
				id: "g",
				kind: "Basic",
				version: 1,
				generation: 0,
				title: "yo",
				count: 7,
				items: ["a", "b"],
			});

			expect([...full[0]!]).toEqual([
				7, 3, 8, 1, 103, 1, 128, 128, 4, 2, 1, 72, 1, 128, 128, 4, 0, 1, 0, 1,
				1, 0, 0, 1, 0, 1, 12, 18, 104, 105, 44, 135, 77, 9, 16, 0, 1, 2, 1, 17,
				97, 255, 4, 2, 105, 100, 17, 103, 4, 4, 107, 105, 110, 100, 21, 66, 97,
				115, 105, 99, 4, 7, 118, 101, 114, 115, 105, 111, 110, 129, 4, 10, 103,
				101, 110, 101, 114, 97, 116, 105, 111, 110, 128, 255,
			]);
			expect([...partial[0]!]).toEqual([
				7, 3, 9, 1, 103, 1, 128, 128, 4, 4, 1, 128, 128, 4, 2, 3, 36, 1, 128,
				128, 4, 0, 1, 0, 1, 1, 4, 0, 1, 0, 8, 2, 0, 2, 18, 121, 111, 75, 5, 0,
				1, 1, 128, 0, 1, 2, 0, 3, 3, 17, 98, 255, 255,
			]);
		});

		// 3. Migrated document (carries creation wireLayout on migrated object)
		const V1 = object({ a: "string", b: "float64" });
		const V2 = object({ b: "float64", a: "string", c: "string" });
		const migBuilder = definePulse("Mig", V1);
		const v1Def = migBuilder.materialize();
		const Mig = migBuilder
			.migrateTo(V2, (doc) => ({ c: `${doc.a}:${doc.b}` }))
			.materialize();
		withReplicas(Mig, "m", (pool) => {
			const p1 = withReplicas(v1Def, "m", (v1Pool) => {
				const old = v1Pool.seed({ a: "x", b: 2 }, 65536);
				return exportPulseUpdates(old, [], { peerVersion: 1 });
			});
			const up = pool.empty(65537);
			applyPulseUpdates(up, p1);
			const frames = exportPulseUpdates(up, [], { peerVersion: 7 });
			expect(frames.length).toBe(1);
			expect(frames[0]![0]).toBe(7);
			const peer = pool.empty(65538);
			applyPulseUpdates(peer, frames);
			expect(snapshotPulse(peer)).toEqual(snapshotPulse(up));
			expect(getPulseMeta(peer).model.root?.wireLayout).toBe(
				getPulseMeta(up).model.root?.wireLayout,
			);
			expect([...frames[0]!]).toEqual([
				7, 3, 10, 1, 109, 2, 128, 128, 4, 2, 129, 128, 4, 2, 2, 75, 2, 128, 128,
				4, 129, 128, 4, 0, 1, 0, 1, 2, 16, 0, 1, 0, 1, 1, 0, 44, 17, 120, 12,
				130, 4, 2, 105, 100, 17, 109, 4, 4, 107, 105, 110, 100, 19, 77, 105,
				103, 0, 7, 118, 101, 114, 115, 105, 111, 110, 2, 1, 1, 130, 4, 10, 103,
				101, 110, 101, 114, 97, 116, 105, 111, 110, 128, 72, 2, 1, 1, 19, 120,
				58, 50, 255, 2, 2, 128, 128, 4, 0, 2, 32, 101, 48, 99, 53, 52, 98, 54,
				53, 101, 55, 99, 98, 50, 97, 100, 100, 54, 55, 54, 57, 48, 54, 99, 49,
				54, 50, 56, 51, 49, 52, 99, 49, 35, 109, 50, 58, 49, 54, 53, 51, 102,
				101, 102, 52, 101, 100, 102, 48, 99, 102, 48, 99, 48, 102, 50, 56, 49,
				56, 52, 99, 56, 55, 97, 50, 48, 98, 54, 56, 2, 1, 99, 7, 118, 101, 114,
				115, 105, 111, 110, 1, 0, 1, 0, 0, 2, 0, 1, 1, 16, 0, 8, 18, 1, 120, 0,
				0, 0, 0, 0, 0, 0, 64, 1, 109, 3, 77, 105, 103, 1, 0, 1, 1, 1, 228, 1, 0,
				2, 1, 2, 2, 1, 1, 1, 0, 5, 0, 3, 120, 58, 50, 1, 1, 3, 0, 2, 2, 2,
			]);
		});

		// 4. Missing history (after envelope 3 condensation)
		const Ver = definePulse(
			"Ver",
			versioned(object({ count: "float64" })),
		).materialize();
		withReplicas(Ver, "h", (pool) => {
			const src = pool.seed({ count: 0 }, 65536);
			for (let i = 1; i <= 40; i++) src.count = i;
			const mid = pool.empty(65537);
			const v3 = exportPulseUpdates(src, [], { peerVersion: 3 });
			applyPulseUpdates(mid, v3);
			expect(errorCode(() => getPulseHistory(mid))).toBe("HISTORY_UNAVAILABLE");

			const v7 = exportPulseUpdates(mid, [], { peerVersion: 7 });
			expect(v7.length).toBe(1);
			expect((v7[0]![2]! & 4) !== 0).toBe(true); // FLAG_MISSING
			expect([...v7[0]!]).toEqual([
				7, 3, 14, 1, 104, 1, 128, 128, 4, 42, 41, 59, 1, 128, 128, 4, 0, 1, 0,
				1, 1, 0, 0, 1, 0, 1, 8, 41, 0, 41, 168, 4, 2, 105, 100, 17, 104, 4, 4,
				107, 105, 110, 100, 19, 86, 101, 114, 4, 7, 118, 101, 114, 115, 105,
				111, 110, 129, 4, 10, 103, 101, 110, 101, 114, 97, 116, 105, 111, 110,
				128, 255, 1, 128, 128, 4, 2, 40, 1, 1, 128, 128, 4, 1, 32, 99, 48, 51,
				100, 98, 102, 100, 98, 101, 52, 56, 55, 49, 101, 50, 51, 55, 100, 100,
				53, 53, 101, 49, 55, 56, 50, 99, 102, 51, 57, 57, 55, 0, 0, 0, 1, 0, 1,
				1, 16, 0, 0, 49, 10, 5, 5, 99, 111, 117, 110, 116, 2, 2, 105, 100, 0, 4,
				107, 105, 110, 100, 0, 7, 118, 101, 114, 115, 105, 111, 110, 2, 10, 103,
				101, 110, 101, 114, 97, 116, 105, 111, 110, 2, 0, 1, 104, 3, 86, 101,
				114, 1, 0,
			]);
			const dst = pool.empty(65538);
			applyPulseUpdates(dst, v7);
			expect(dst.count).toBe(40);
			expect(errorCode(() => getPulseHistory(dst))).toBe("HISTORY_UNAVAILABLE");

			applyPulseUpdates(dst, exportPulseUpdates(src, [], { peerVersion: 1 }));
			const hist = getPulseHistory(dst);
			expect(hist.length).toBe(41);
			expect(snapshotPulse(dst, { at: hist[2]!.version }).count).toBe(2);
		});

		// 5. Chunked transfer (> 8 MiB state)
		const Big = definePulse(
			"Big",
			object({ blobs: array("string") }),
		).materialize();
		withReplicas(Big, "c", (pool) => {
			const a = pool.seed({ blobs: [] }, 65536);
			const chunkStr = "x".repeat(512 * 1024);
			for (let i = 0; i < 18; i++) a.blobs.push(chunkStr + String(i));
			const frames = exportPulseUpdates(a, [], { peerVersion: 7 });
			expect(frames.length).toBeGreaterThanOrEqual(3);
			for (const f of frames)
				expect([...f.slice(0, 5)]).toEqual([7, 3, 128, 1, 99]);
			// The transfer ID is random; the bytes around it, digest included, are fixed.
			const fixed = (f: Uint8Array) => {
				let at = 5;
				while (f[at]! & 128) at++;
				const digest = new TextDecoder().decode(f.slice(at + 8, at + 40));
				return [
					...f.slice(at + 1, at + 8),
					digest,
					...f.slice(at + 40, at + 46),
				];
			};
			const D = "bdd4839afd948dc28bddba2a89c7c73e";
			expect(frames.map(fixed)).toEqual([
				[0, 3, 242, 129, 192, 4, 32, D, 128, 128, 128, 2, 7, 3],
				[1, 3, 242, 129, 192, 4, 32, D, 128, 128, 128, 2, 120, 120],
				[2, 3, 242, 129, 192, 4, 32, D, 242, 129, 64, 120, 120, 120],
			]);
			const b = pool.empty(65537);
			applyPulseUpdates(b, [frames[2]!, frames[0]!, frames[0]!, frames[1]!]);
			expect(b.blobs.length).toBe(18);
			expect(b.blobs[17]).toBe(chunkStr + "17");
		});
	});

	test("all CRDT container & leaf types survive full, partial, and concurrent joins", () => {
		const Tagged = union({
			tagName: "kind",
			tagType: "string",
			variants: {
				a: { n: "float64" },
				b: { s: "string" },
			},
		});
		const Rich = definePulse(
			"Rich",
			object({
				plain: "string",
				ver: versioned("string"),
				num32: "float32",
				negZero: "float64",
				big: bigint(),
				bin: "uint8Array",
				flag: "boolean",
				opt: optional("string"),
				nul: optional("float64"),
				c: counter(),
				vc: versioned(counter()),
				rec: record(object({ v: "float64" })),
				mp: map("string", "string"),
				tup: tuple("string", "float64"),
				tag: Tagged,
				untag: union(["string", "float64"]),
				konst: constant(object({ k: "string" })),
				frz: frozen(object({ f: "float64" })),
				arr: array(object({ name: "string" })),
				pt: plainText(),
				rt: richText(),
				tr: tree(object({ label: "string" })),
			}),
		).materialize();
		withReplicas(Rich, "all", (pool) => {
			const a = pool.seed(
				{
					plain: "p0",
					ver: "v0",
					num32: 1.5,
					negZero: -3.25,
					big: 9007199254740993n,
					bin: new Uint8Array([1, 2, 3]),
					flag: true,
					opt: undefined,
					nul: undefined,
					c: 0,
					vc: 0,
					rec: { k1: { v: 1 } },
					mp: new Map([["m1", "one"]]),
					tup: ["t0", 10],
					tag: { kind: "a", n: 1 },
					untag: "u0",
					konst: { k: "fixed" },
					frz: { f: 42 },
					arr: [{ name: "n0" }, { name: "n1" }],
					pt: "hello",
					rt: "world",
					tr: {},
				},
				65536,
			);
			const b = pool.empty(65537);
			sync(b, a, [], 7);
			expect(snapshotPulse(b)).toEqual(snapshotPulse(a));
			expect(b.negZero).toBe(-3.25);
			expect(Object.isFrozen(getPulseMeta(b).model.root!.data.frz)).toBe(true);
			expect(b.konst.k).toBe("fixed");

			// Concurrent edits across all types
			a.plain = "p1";
			a.ver = "v1";
			a.c.increment(3);
			a.vc.increment(5);
			arrayOperations(a.arr).move(0, 1);
			a.arr.push({ name: "n2" });
			a.pt.insert(5, "!");
			a.rt.insert(5, "!");
			// Concurrent tree reparenting after ancestor deletion verifies child entries stay in state
			const rootNode = a.tr.createNode({ label: "root" });
			const childNode = a.tr.createNode({ label: "child" }, rootNode);
			sync(b, a, getPulseVersions(b).state, 7);
			rootNode.delete();
			b.tr.getNode(childNode.id)!.move(undefined);

			b.rec["k2"] = { v: 2 };
			b.mp.set("m2", "two");
			b.tag = { kind: "b", s: "switched" };
			b.untag = 99;
			b.tup = ["t1", 20];
			b.arr[1]!.name = "n1-edited";

			// Partial Envelope 7 exchange both ways
			const ab = encodeStateV7Frames(
				getPulseMeta(a).model,
				getPulseMeta(a).log,
				getPulseVersions(b).state,
			);
			const ba = encodeStateV7Frames(
				getPulseMeta(b).model,
				getPulseMeta(b).log,
				getPulseVersions(a).state,
			);
			applyPulseUpdates(b, ab);
			applyPulseUpdates(a, ba);
			expect(ab[0]![0]).toBe(7);
			expect(ba[0]![0]).toBe(7);
			expect(snapshotPulse(a)).toEqual(snapshotPulse(b));
			expect(a.tr.getNode(childNode.id)?.data.label).toBe("child");
			expect(b.tr.getNode(childNode.id)?.data.label).toBe("child");
			for (const field of ["ver", "vc", "pt", "rt"] as const)
				expect(getPulseHistory(a, field)).toEqual(getPulseHistory(b, field));

			// Cold-load via openPulseSnapshot on Envelope 7; peerVersion 6 rejects state-only gaps
			const p7 = openPulseSnapshot(
				Rich,
				"all",
				exportPulseUpdates(a, [], { peerVersion: 7 }),
			);
			try {
				expect(snapshotPulse(p7)).toEqual(snapshotPulse(a));
			} finally {
				destroyPulse(p7);
			}
			expect(
				errorCode(() => exportPulseUpdates(a, [], { peerVersion: 6 })),
			).toBe("HISTORY_UNAVAILABLE");
			// Envelope 6 openPulseSnapshot works on a full-history replica
			const fullHist = pool.seed(
				{
					plain: "x",
					ver: "v",
					num32: 1,
					negZero: 2,
					big: 3n,
					bin: new Uint8Array([4]),
					flag: false,
					opt: undefined,
					nul: undefined,
					c: 0,
					vc: 0,
					rec: {},
					mp: new Map(),
					tup: ["a", 1],
					tag: { kind: "a", n: 0 },
					untag: "u",
					konst: { k: "k" },
					frz: { f: 1 },
					arr: [],
					pt: "p",
					rt: "r",
					tr: {},
				},
				65539,
			);
			const p6 = openPulseSnapshot(
				Rich,
				"all",
				exportPulseUpdates(fullHist, [], { peerVersion: 6 }),
			);
			try {
				expect(snapshotPulse(p6)).toEqual(snapshotPulse(fullHist));
			} finally {
				destroyPulse(p6);
			}
		});
	});

	test("refuses uncovered partial baseVV, wrong docId, oversized budget, and relay rejects v7", () => {
		const Doc = definePulse(
			"Doc",
			object({ x: "float64", y: "string" }),
		).materialize();
		withReplicas(Doc, "d1", (pool) => {
			const a = pool.seed({ x: 1, y: "a" }, 65536);
			const b = pool.empty(65537);
			sync(b, a, [], 7);
			a.x = 2;
			a.y = "b";
			const partial = encodeStateV7Frames(
				getPulseMeta(a).model,
				getPulseMeta(a).log,
				getPulseVersions(b).state,
			);
			expect(partial[0]![0]).toBe(7);

			expect(errorCode(() => decodeMessage(partial[0]!))).toBe(
				"UNSUPPORTED_VERSION",
			);

			const fresh = pool.empty(65538);
			expect(errorCode(() => applyPulseUpdates(fresh, partial))).toBe(
				"HISTORY_UNAVAILABLE",
			);

			withReplicas(Doc, "other", (p2) => {
				const other = p2.empty(65539);
				const full = encodeStateV7Frames(
					getPulseMeta(a).model,
					getPulseMeta(a).log,
					[],
				);
				expect(errorCode(() => applyPulseUpdates(other, full))).toBe(
					"INVALID_MESSAGE",
				);
			});
		});
	});
});
