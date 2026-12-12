import { describe, expect, test } from "bun:test";
import * as codec from "@gin-quin/codec";
import { array, map, object, record, tuple, union } from "@gin-quin/codec";
import {
	applyPulseUpdates,
	arrayOperations,
	constant,
	counter,
	definePulse,
	exportPulseUpdates,
	frozen,
	getPulseHistory,
	getPulseMeta,
	getPulseVersions,
	plainText,
	restorePulse,
	richText,
	snapshotPulse,
	tree,
	versioned,
} from "../source/index.js";
import {
	CorePatch,
	decodeCorePatch,
	encodeCorePatch,
} from "../source/core/operations.js";
import {
	decodeBatchMessage,
	encodeBatchMessage,
} from "../source/protocol/batchCodec.js";
import {
	decodeCompactSet,
	encodeCompactSet,
} from "../source/protocol/compactSet.js";
import {
	encodeStateV7Frames,
	StateChunkAssembler,
} from "../source/protocol/stateCodec.js";
import * as v21 from "./helpers/v21.js";
import {
	errorCode,
	forgedRow,
	rowsFrame,
	sync,
	withReplicas,
} from "./helpers/v21.js";

describe("pulsify 21 regressions (first-attempt reviews & reproductions)", () => {
	test("R1: forged envelope 7 history rows (garbage bytes & uncovered target) are refused at replay", () => {
		for (const variant of ["garbage", "uncovered-target"] as const) {
			const Doc = definePulse(
				"R1" + variant,
				object({ title: "string", v: versioned("string") }),
			).materialize();
			withReplicas(Doc, "r1", (pool) => {
				const a = pool.seed({ title: "t", v: "v0" }, 65536);
				const b = pool.empty(65537);
				a.v = "v1";
				a.v = "v2";
				const ma = getPulseMeta(a);
				const rows = (ma.log as any).byActor.get(65536) as any[];
				const at = rows.findIndex((r) => r.clock === 2);
				const forgedOps =
					variant === "garbage"
						? new Uint8Array([0xff, 0xfe, 1, 2, 3])
						: encodeCorePatch(
								new CorePatch(65536, 2, 2, ma.model.schemaId, [
									{
										kind: 1,
										target: "99999:1:0",
										field: 0,
										value: { value: "bad", constants: [], texts: [] },
									},
								]),
								ma.model.encoding,
							);
				rows[at] = { ...rows[at], operations: forgedOps };
				ma.log.markHistory(rows[at]);
				const frames = encodeStateV7Frames(ma.model, ma.log, []);
				// Checked when replayed, as relays forward rows they never read.
				expect(errorCode(() => applyPulseUpdates(b, frames))).toBeUndefined();
				expect(errorCode(() => getPulseHistory(b, "v"))).toBe(
					"INVALID_MESSAGE",
				);
			});
		}
	});

	test("R2a/R2b/R2c: tree creation, constant-capture migration, and array splice backfill validate below state coverage", () => {
		const checkBackfill = (
			def: any,
			docId: string,
			setup: (pool: any) => any,
		) =>
			withReplicas(def, docId, (pool) => {
				const src = setup(pool);
				const b = pool.empty(65600);
				sync(b, src, [], 7);
				const exact = exportPulseUpdates(src, [], { peerVersion: 1 });
				expect(errorCode(() => applyPulseUpdates(b, exact))).toBeUndefined();
				expect(getPulseVersions(b).history).toEqual(
					getPulseVersions(src).history,
				);
			});

		// R2a: tree node creation
		const TreeDoc = definePulse(
			"R2Tree",
			object({ outline: tree(object({ name: "string" })) }),
		).materialize();
		checkBackfill(TreeDoc, "r2a", (pool) => {
			const a = pool.seed({ outline: {} }, 65536);
			const n1 = a.outline.createNode({ name: "n1" });
			a.outline.createNode({ name: "n2" }, n1);
			return a;
		});

		// R2b: constant-capture migration
		const schema = object({
			name: "string",
			origin: object({ source: "string" }),
		});
		const bld = definePulse("R2Const", schema);
		const oldDef = bld.materialize();
		const latest = bld
			.migrate(() => ({}))
			.schema(schema, { constantPaths: [["origin"]] })
			.materialize();
		checkBackfill(latest, "r2b", (pool) => {
			const p1 = withReplicas(oldDef, "r2b", (vp) =>
				exportPulseUpdates(
					vp.seed({ name: "Ada", origin: { source: "import" } }, 65536),
					[],
					{ peerVersion: 1 },
				),
			);
			const author = pool.empty(65537);
			applyPulseUpdates(author, p1);
			return author;
		});

		// R2c: array splice/delete
		const ArrDoc = definePulse(
			"R2Arr",
			object({ items: array(object({ label: "string" })) }),
		).materialize();
		checkBackfill(ArrDoc, "r2c", (pool) => {
			const a = pool.seed({ items: [{ label: "x" }, { label: "y" }] }, 65536);
			a.items[0]!.label = "x2";
			a.items.splice(0, 1);
			a.items.push({ label: "z" });
			return a;
		});
	});

	test("R3a/R3b: state bytes charge log budget permanently and 9.9 MB docs chunk cleanly", () => {
		const Doc = definePulse(
			"R3",
			object({ items: array("string") }),
		).materialize();
		withReplicas(Doc, "r3", (pool) => {
			const a = pool.seed({ items: [] }, 65536);
			for (let i = 0; i < 6; i++) a.items.push("x".repeat(900_000) + i);
			const b = pool.empty(65537);
			sync(b, a, [], 7);
			expect(getPulseMeta(b).log.usedBytes).toBeGreaterThan(5_000_000);
			// Grow to ~9.9 MB (> 8 MiB frame limit)
			for (let i = 6; i < 11; i++) a.items.push("y".repeat(900_000) + i);
			const frames = exportPulseUpdates(a, [], { peerVersion: 7 });
			expect(frames.length).toBeGreaterThanOrEqual(3);
			const c = pool.empty(65538);
			applyPulseUpdates(c, frames);
			expect(c.items.length).toBe(11);
			expect(c.items[10]!.endsWith("10")).toBe(true);
		});
	});

	test("R4: large legitimate documents (120k text chars, 120k array objects) export and load under envelope 7", () => {
		const T = definePulse("R4t", object({ body: plainText() })).materialize();
		withReplicas(T, "r4t", (pool) => {
			const a = pool.seed({ body: "" }, 65536);
			for (let i = 0; i < 3; i++)
				a.body.insert(a.body.length, "abcdefghij".repeat(4_000));
			const b = pool.empty(65537);
			sync(b, a, [], 7);
			expect(b.body.toString().length).toBe(120_000);
		});
		const N = definePulse(
			"R4n",
			object({ items: array(object({ n: "uint" })) }),
		).materialize();
		withReplicas(N, "r4n", (pool) => {
			const a = pool.seed({ items: [] }, 65536);
			for (let k = 0; k < 3; k++)
				a.items.push(
					...Array.from({ length: 40_000 }, (_, i) => ({ n: k * 40_000 + i })),
				);
			const b = pool.empty(65537);
			sync(b, a, [], 7);
			expect(b.items.length).toBe(120_000);
			expect(b.items[119_999]!.n).toBe(119_999);
		});
	});

	test("R5: uncovered partial state is refused immediately with zero budget leak and never disrupts later writes", () => {
		const Doc = definePulse(
			"R5",
			object({ title: "string", n: "float64", m: "float64" }),
		).materialize();
		withReplicas(Doc, "r5", (pool) => {
			const a = pool.seed({ title: "t", n: 0, m: 0 }, 65536);
			const b = pool.empty(65537);
			sync(b, a, [], 7);
			a.n = 1;
			const midVV = getPulseVersions(a).state;
			a.m = 2;
			const partial = encodeStateV7Frames(
				getPulseMeta(a).model,
				getPulseMeta(a).log,
				midVV,
			);
			const before = getPulseMeta(b).log.usedBytes;
			expect(errorCode(() => applyPulseUpdates(b, partial))).toBe(
				"HISTORY_UNAVAILABLE",
			);
			expect(getPulseMeta(b).log.usedBytes).toBe(before);
			b.title = "local";
			expect(b.title).toBe("local");
		});
	});

	test("R6: pending tree-creation row received before envelope 7 does not block envelope 7", () => {
		const Doc = definePulse(
			"R6",
			object({ title: "string", outline: tree(object({ name: "string" })) }),
		).materialize();
		withReplicas(Doc, "r6", (pool) => {
			const a = pool.seed({ title: "t", outline: {} }, 65536);
			a.title = "t2";
			a.outline.createNode({ name: "n" });
			const b = pool.empty(65537);
			const row3 = getPulseMeta(a).log.find(65536, 3)!;
			applyPulseUpdates(b, [
				rowsFrame("r6", getPulseVersions(a).state, [
					{ ...row3, operations: new Uint8Array(row3.operations) },
				]),
			]);
			expect(getPulseMeta(b).log.pendingCount).toBe(1);
			sync(b, a, [], 7);
			expect(getPulseMeta(b).loaded).toBe(true);
			expect(getPulseMeta(b).log.pendingCount).toBe(0);
			expect(snapshotPulse(b)).toEqual(snapshotPulse(a));
		});
	});

	test("R7: forged covered rows (lastObject, deleteUnknownEntry) are rejected on covered backfill", () => {
		const Doc = definePulse(
			"R7",
			object({
				title: "string",
				meta: object({ n: "float64" }),
				items: array("string"),
			}),
		).materialize();
		withReplicas(Doc, "r7", (pool) => {
			const a = pool.seed({ title: "t", meta: { n: 0 }, items: ["x"] }, 65536);
			a.title = "t1";
			a.title = "t2";
			const arrId = [...getPulseMeta(a).model.index.entries()].find(
				([, n]) => n.kind === "array",
			)![0];
			const cases = [
				[
					{
						kind: 1 as const,
						target: "65536:1:0",
						field: 1,
						value: { value: { n: 1 }, constants: [], texts: [] },
						last: true as const,
					},
				],
				[
					{
						kind: 3 as const,
						target: arrId,
						after: "",
						deletes: ["65536:1:77"],
						values: [],
					},
				],
			];
			for (const ops of cases) {
				const b = pool.empty();
				sync(b, a, [], 7);
				const row = forgedRow(a, 65536, 2, 2, [[65536, 2]], ops);
				expect(
					errorCode(() =>
						applyPulseUpdates(b, [rowsFrame("r7", [[65536, 3]], [row])]),
					),
				).toBeDefined();
				expect(getPulseMeta(b).log.find(65536, 2)).toBeUndefined();
			}
		});
	});

	test("S1-1: v5 dead-target LAST write preserves Lamport advancement without fabricating a row", () => {
		const Doc = definePulse(
			"S11",
			object({ title: "string", items: array(object({ n: "float64" })) }),
		).materialize();
		withReplicas(Doc, "s11", (pool) => {
			const a = pool.seed({ title: "init", items: [{ n: 0 }] }, 65536);
			const off = pool.empty(65537);
			sync(off, a, [], 1);
			a.items.splice(0, 1);
			const stateB = pool.empty(65538);
			const replayB = pool.empty(65539);
			sync(stateB, a, [], 7);
			sync(replayB, a, [], 1);

			// Offline peer writes 3 times to deleted item -> v5 frame with GAP+LAST
			off.items[0]!.n = 1;
			off.items[0]!.n = 2;
			off.items[0]!.n = 3;
			const v5 = exportPulseUpdates(off, getPulseVersions(stateB).state, {
				peerVersion: 5,
			});
			expect(v5[0]![0]).toBe(5);
			applyPulseUpdates(stateB, v5);
			applyPulseUpdates(replayB, v5);
			expect(getPulseMeta(stateB).model.lamport).toBe(
				getPulseMeta(replayB).model.lamport,
			);
			// No fabricated row at (65537, 3)
			expect(getPulseMeta(stateB).log.find(65537, 3)).toBeUndefined();
			// Subsequent concurrent title conflict resolves identically
			stateB.title = "local";
			replayB.title = "local";
			const remote = pool.empty(65540);
			sync(remote, a, [], 1);
			remote.title = "remote";
			const rFrames = exportPulseUpdates(remote, getPulseVersions(a).state, {
				peerVersion: 1,
			});
			applyPulseUpdates(stateB, rFrames);
			applyPulseUpdates(replayB, rFrames);
			expect(stateB.title).toBe(replayB.title);
		});
	});

	test("S1-2: history classification survives item deletion, migration toggling versioned(), and forwarding", () => {
		// Deletion inside versioned array
		const ListDoc = definePulse(
			"S12a",
			object({ items: versioned(array(object({ name: "string" }))) }),
		).materialize();
		withReplicas(ListDoc, "s12a", (pool) => {
			const a = pool.seed({ items: [{ name: "one" }] }, 65536);
			a.items[0]!.name = "two";
			a.items.splice(0, 1);
			const b = pool.empty(65537);
			const c = pool.empty(65538);
			sync(b, a, [], 7);
			sync(c, b, [], 7);
			expect(getPulseHistory(b, "items")).toEqual(getPulseHistory(a, "items"));
			expect(getPulseHistory(c, "items")).toEqual(getPulseHistory(a, "items"));
		});

		// Migration turning versioned field into plain field
		const V1 = object({ n: versioned("float64") });
		const V2 = object({ n: "float64" });
		const bld = definePulse("S12b", V1);
		const v1Def = bld.materialize();
		const v2Def = bld.migrateTo(V2, () => ({})).materialize();
		withReplicas(v2Def, "s12b", (pool) => {
			const v1Frames = withReplicas(v1Def, "s12b", (vp) => {
				const old = vp.seed({ n: 1 }, 65536);
				old.n = 2;
				old.n = 3;
				return exportPulseUpdates(old, [], { peerVersion: 1 });
			});
			const up = pool.empty(65537);
			applyPulseUpdates(up, v1Frames);
			const peer = pool.empty(65538);
			sync(peer, up, [], 7);
			expect(getPulseMeta(peer).log.find(65536, 2)).toBeDefined();
			expect(getPulseMeta(peer).log.find(65536, 3)).toBeDefined();
		});
	});

	test("S1-4/S1-5/S2-3: discarded subtrees, losing generation, dead nested counter & dead tuple slot accept late writes", () => {
		// Discarded array replacement + dead nested counter
		const D1 = definePulse(
			"S14",
			object({
				items: array(
					object({ likes: counter(), sub: object({ n: "float64" }) }),
				),
			}),
		).materialize();
		withReplicas(D1, "s14", (pool) => {
			const a = pool.seed({ items: [{ likes: 0, sub: { n: 0 } }] }, 65536);
			const c = pool.empty(65537);
			sync(c, a, [], 1);
			a.items.splice(0, 1);
			c.items[0] = { likes: counter(2), sub: { n: 1 } } as any;
			// A joins C's state (deletion wins, C's replacement is discarded)
			sync(a, c, [], 7);
			c.items[0]!.sub.n = 9;
			// Late write into discarded replacement must succeed cleanly
			expect(
				errorCode(() => sync(a, c, getPulseVersions(a).state, 1)),
			).toBeUndefined();
			expect(a.items.length).toBe(0);
		});

		// Losing generation after restore
		const D2 = definePulse(
			"S14g",
			versioned(object({ box: object({ n: "float64" }) })),
		).materialize();
		withReplicas(D2, "s14g", (pool) => {
			const a = pool.seed({ box: { n: 1 } }, 65536);
			const oldV = getPulseVersions(a).state;
			a.box.n = 2;
			const oldPeer = pool.empty(65537);
			sync(oldPeer, a, [], 1);
			restorePulse(a, oldV);
			oldPeer.box = { n: 5 };
			sync(a, oldPeer, getPulseVersions(a).state, 7);
			oldPeer.box.n = 6;
			expect(
				errorCode(() => sync(a, oldPeer, getPulseVersions(a).state, 1)),
			).toBeUndefined();
			expect(a.box.n).toBe(1);
		});

		// Dead tuple slot 0 replacement containing counter + nested sub
		const D3 = definePulse(
			"S23",
			object({
				items: array(
					tuple(
						object({ likes: counter(), sub: object({ n: "float64" }) }),
						"string",
					),
				),
			}),
		).materialize();
		withReplicas(D3, "s23", (pool) => {
			const a = pool.seed(
				{ items: [[{ likes: 0, sub: { n: 0 } }, "k"]] },
				65536,
			);
			const c = pool.empty(65537);
			sync(c, a, [], 1);
			a.items.splice(0, 1);
			const stateB = pool.empty(65538);
			sync(stateB, a, [], 7);
			c.items[0]![0] = { likes: counter(2), sub: { n: 1 } } as any;
			expect(
				errorCode(() => sync(stateB, c, getPulseVersions(stateB).state, 1)),
			).toBeUndefined();
			c.items[0]![0].sub.n = 7;
			expect(
				errorCode(() => sync(stateB, c, getPulseVersions(stateB).state, 1)),
			).toBeUndefined();
			expect(stateB.items.length).toBe(0);
		});
	});

	test("S1-7: tagged union with nested typed object and tuple slot replacement decode cleanly", () => {
		const Doc = definePulse(
			"S17",
			object({
				u: union({
					tagName: "kind",
					tagType: "string",
					variants: {
						a: { inner: object({ x: "float64" }) },
						b: { y: "string" },
					},
				}),
				t: tuple(object({ x: "float64" }), "string"),
			}),
		).materialize();
		withReplicas(Doc, "s17", (pool) => {
			const a = pool.seed(
				{ u: { kind: "a", inner: { x: 1 } }, t: [{ x: 2 }, "hi"] },
				65536,
			);
			const b = pool.empty(65537);
			sync(b, a, [], 7);
			expect(snapshotPulse(b)).toEqual(snapshotPulse(a));
			a.t[0] = { x: 99 };
			a.u = { kind: "a", inner: { x: 42 } };
			applyPulseUpdates(
				b,
				encodeStateV7Frames(
					getPulseMeta(a).model,
					getPulseMeta(a).log,
					getPulseVersions(b).state,
				),
			);
			expect(snapshotPulse(b)).toEqual(snapshotPulse(a));
		});
	});

	test("S2-2 & S3-3: pending versioned history survives envelope 7 while 200 pending plain rows are dropped", () => {
		const Doc = definePulse(
			"S22",
			object({ plain: "float64", ver: versioned("float64") }),
		).materialize();
		withReplicas(Doc, "s22", (pool) => {
			const a = pool.seed({ plain: 0, ver: 0 }, 65536);
			a.ver = 1; // clock 2 (versioned)
			const b = pool.empty(65537);
			const row2 = getPulseMeta(a).log.find(65536, 2)!;
			applyPulseUpdates(b, [
				rowsFrame(
					"s22",
					[[65536, 3]],
					[{ ...row2, operations: new Uint8Array(row2.operations) }],
				),
			]);
			sync(b, a, [], 7);
			expect(getPulseHistory(b, "ver").map((h) => h.value)).toEqual([0, 1]);

			// 200 pending plain rows before root, then full envelope 7 -> dropped, not leaked
			const p = pool.seed({ plain: 0, ver: 0 }, 65540);
			const pendingFrames: Uint8Array[] = [];
			for (let i = 1; i <= 200; i++) {
				const before = getPulseVersions(p).state;
				p.plain = i;
				pendingFrames.push(
					...exportPulseUpdates(p, before, { peerVersion: 1 }),
				);
			}
			const q = pool.empty(65541);
			applyPulseUpdates(q, pendingFrames);
			expect(getPulseMeta(q).log.pendingCount).toBe(200);
			sync(q, p, [], 7);
			expect(getPulseMeta(q).log.pendingCount).toBe(0);
			// Plain rows were dropped; only history row (clock 1, since schema has versioned field) remains
			expect(getPulseMeta(q).log.borrowMissing([], true).length).toBeLessThan(
				10,
			);
		});
	});

	test("S3-1: growing encoder buffer preserves 300 fractional float64 values", () => {
		const Doc = definePulse(
			"S31",
			object({ items: array(object({ n: "float64", s: "string" })) }),
		).materialize();
		withReplicas(Doc, "s31", (pool) => {
			const a = pool.seed(
				{
					items: Array.from({ length: 300 }, (_, i) => ({
						n: i + 0.5,
						s: `item-${i}`,
					})),
				},
				65536,
			);
			const b = pool.empty(65537);
			sync(b, a, [], 7);
			expect(b.items.length).toBe(300);
			for (let i = 0; i < 300; i++) expect(b.items[i]!.n).toBe(i + 0.5);
		});
	});

	test("S2-6 & S3-4: mutating caller-owned buffers after v5/v6 encode or decode cannot poison state", () => {
		const Doc = definePulse(
			"S26",
			object({ a: "float64", b: "float64" }),
		).materialize();
		withReplicas(Doc, "s26", (pool) => {
			const p = pool.seed({ a: 0, b: 0 }, 65536);
			const v0 = getPulseVersions(p).state;
			p.a = 10;
			const rowA = getPulseMeta(p).log.find(65536, 2)!;
			const v1 = getPulseVersions(p).state;
			p.b = 20;
			const rowB = getPulseMeta(p).log.find(65536, 3)!;

			// Envelope 6 reused buffer
			const buf = new Uint8Array(rowA.operations);
			const msg = {
				kind: 4 as const,
				docId: "s26",
				requestId: 0,
				vv: v1,
				rows: [{ ...rowA, operations: buf }],
			};
			const f1 = encodeBatchMessage(msg);
			expect(decodeBatchMessage(f1).rows[0]!.operations).toEqual(
				rowA.operations,
			);
			buf.set(rowB.operations);
			const f2 = encodeBatchMessage(msg);
			expect(decodeBatchMessage(f2).rows[0]!.operations).toEqual(
				rowB.operations,
			);

			// Envelope 5 decoded buffer isolation
			const f5 = encodeCompactSet(
				{ kind: 4, docId: "s26", requestId: 0, vv: v1, rows: [] },
				[rowA],
				v0,
				getPulseMeta(p).model,
				true,
			)!;
			expect(f5[0]).toBe(5);
			const r = pool.empty(65537);
			sync(r, p, [], 1);
			const dec = decodeCompactSet(f5, getPulseMeta(r).model);
			const snap = new Uint8Array(dec.rows[0]!.operations);
			expect([...snap]).toEqual([...rowA.operations]);
		});
	});
});

describe("pulsify 21 fix round 1", () => {
	const Doc = definePulse(
		"F",
		object({
			box: object({ sub: object({ n: "float64" }) }),
			live: object({ n: "float64" }),
			xs: array("string"),
			body: richText(),
			f: "string",
		}),
	).materialize();
	const init = {
		...{ box: { sub: { n: 0 } }, live: { n: 0 } },
		...{ xs: [], body: "", f: "" },
	};
	/** A seeded replica, then three empty ones. */
	const peers = (pool: any, data = init): any[] =>
		[0, 1, 2, 3].map((i) =>
			i ? pool.empty(65536 + i) : pool.seed(data, 65536),
		);
	const used = (p: any) => getPulseMeta(p).log.usedBytes;
	const partial = (dst: any, src: any) => {
		const { model, log } = getPulseMeta(src);
		const since = getPulseVersions(dst).state;
		applyPulseUpdates(dst, encodeStateV7Frames(model, log, since));
	};

	test("F1: a suppressed dead operation keeps its serials for later operations", () => {
		withReplicas(Doc, "f1", (pool) => {
			const [a, off, s, r] = peers(pool);
			sync(off, a, [], 1);
			a.box = { sub: { n: 9 } };
			sync(s, a, [], 7);
			sync(r, a, [], 1);
			const { model: m, mutate } = getPulseMeta(off);
			const [root, box] = [m.root!, m.root!.child("box")!];
			mutate([
				v21.writeOp(box.id, m.field(box, "sub"), { n: 1 }),
				v21.writeOp(root.id, m.field(root, "live"), { n: 2 }),
			]);
			off.live.n = 3;
			for (const x of [s, r]) sync(x, off, getPulseVersions(x).state, 1);
			expect(s.live.n).toBe(3);
			expect(snapshotPulse(s)).toEqual(snapshotPulse(r));
		});
	});

	test("F2: history is classified by the author's schema across three versions", () => {
		const b = definePulse("F2", object({ box: object({ n: "float64" }) }));
		const box = object({ n: versioned("float64") });
		const b2 = b.migrateTo(object({ box }), () => ({}));
		const v3 = b2.migrateTo(object({ box, x: "string" }), () => ({ x: "" }));
		const v1 = { peerVersion: 1 } as const;
		const seed = withReplicas(b.materialize(), "f2", (p) =>
			exportPulseUpdates(p.seed({ box: { n: 0 } }, 65536), [], v1),
		);
		const edits = withReplicas(b2.materialize(), "f2", (p) => {
			const e = p.empty(65537);
			applyPulseUpdates(e, seed);
			e.box.n = 1;
			e.box.n = 2;
			return exportPulseUpdates(e, [], v1);
		});
		withReplicas(v3.materialize(), "f2", (pool) => {
			const up = pool.empty(65538);
			applyPulseUpdates(up, [...seed, ...edits]);
			const peer = pool.empty(65539);
			sync(peer, up, [], 7);
			const history = (p: any) => getPulseHistory(p, ["box", "n"]);
			for (const p of [up, peer])
				expect(history(p).map((h) => h.value)).toEqual([0, 1, 2]);
		});
	});

	test("F3: same-transaction siblings keep replay order when a state is joined", () => {
		withReplicas(Doc, "f3", (pool) => {
			const [a, joined, cold] = peers(pool);
			sync(joined, a, [], 1);
			const { model, mutate } = getPulseMeta(a);
			const xs = model.root!.child("xs")!.id;
			mutate([v21.insertOp(xs, "one"), v21.insertOp(xs, "two")]);
			const full = exportPulseUpdates(a, [], { peerVersion: 7 });
			for (const p of [cold, joined]) applyPulseUpdates(p, full);
			for (const p of [a, cold, joined]) expect(p.xs).toEqual(["two", "one"]);
		});
	});

	test("F4: a joined structural removal hides its rich text at once", () => {
		withReplicas(Doc, "f4", (pool) => {
			const [a, s, r] = peers(pool);
			const { model: m, mutate } = getPulseMeta(a);
			const body = m.root!.child("body")!.id;
			const anchor = `65536:${m.nextClock}:0`;
			mutate(v21.blockOps(body, "", anchor, "p"));
			for (const p of [s, r]) sync(p, a, [], 1);
			expect(String(s.body)).toBe("xy");
			mutate([v21.removedOp(body, anchor, false)]);
			partial(s, a);
			sync(r, a, getPulseVersions(r).state, 1);
			for (const p of [a, r, s]) expect(String(p.body)).toBe("");
		});
	});

	test("F5: a full state holding deleted formatted characters decodes", () => {
		withReplicas(Doc, "f5", (pool) => {
			const [a, b] = peers(pool, { ...init, body: "hello world" });
			a.body.format(0, 5, { bold: true });
			a.body.insert(5, "!!");
			a.body.format(2, 6, { italic: true });
			a.body.delete(0, 2);
			expect(errorCode(() => sync(b, a, [], 7))).toBeUndefined();
			expect(snapshotPulse(b)).toEqual(snapshotPulse(a));
		});
	});

	test("F6: a state's charge is replaced, and a covered state is skipped", () => {
		withReplicas(Doc, "f6", (pool) => {
			const [a, b] = peers(pool);
			sync(b, a, [], 7);
			const sizes: number[] = [];
			for (let round = 0; round < 6; round++) {
				a.f = "z".repeat(128_000) + round;
				partial(b, a);
				sizes.push(used(b));
			}
			expect(sizes.at(-1)).toBe(sizes[0]!);
			const full = exportPulseUpdates(a, [], { peerVersion: 7 });
			for (let i = 0; i < 2; i++) applyPulseUpdates(b, full);
			expect(used(b)).toBe(sizes[0]!);
		});
		const Ver = definePulse("F6v", versioned(object({ n: "float64" })));
		withReplicas(Ver.materialize(), "f6v", (pool) => {
			const src = pool.seed({ n: 0 }, 65536);
			for (let i = 1; i <= 40; i++) src.n = i;
			const mid = pool.empty(65537);
			applyPulseUpdates(mid, exportPulseUpdates(src, [], { peerVersion: 3 }));
			const state = exportPulseUpdates(mid, [], { peerVersion: 7 });
			const dst = pool.empty(65538);
			for (let i = 0; i < 3; i++) applyPulseUpdates(dst, state);
			const missing = (getPulseMeta(dst).log as any).missingHistory;
			expect(missing.get(65536)).toHaveLength(1);
		});
	});

	test("F7: the permanent charge is the state's bytes, not the decoder's estimate", () => {
		withReplicas(Doc, "f7", (pool) => {
			const [a, b] = peers(pool);
			a.xs.push(...Array.from({ length: 20_000 }, (_, n) => `${n}`));
			const [frame] = sync(b, a, [], 7);
			expect(b.xs.length).toBe(20_000);
			expect(used(b)).toBeLessThan(frame!.length + 1_000);
		});
	});

	test("F8: chunk reassembly is bounded, checked whole, and dropped on error", () => {
		const MiB = 1024 * 1024;
		const asm = new StateChunkAssembler();
		const feed = (idx: number) => {
			const e = codec.createEncoder(4 * MiB + 64);
			for (const x of [7, 3]) codec.writeVarUint(e, x);
			codec.writeUint8(e, 128);
			codec.writeVarString(e, "f8");
			for (const x of [1, idx, 4, 9 * MiB]) codec.writeVarUint(e, x);
			codec.writeVarString(e, "");
			codec.writeVarUint8Array(e, new Uint8Array(4 * MiB));
			return errorCode(() => asm.feed(codec.toUint8Array(e), "f8", 64 * MiB));
		};
		expect(feed(0) ?? feed(1)).toBeUndefined();
		expect(feed(2)).toBe("INVALID_MESSAGE");
		expect((asm as any).active).toBeUndefined();
		withReplicas(Doc, "f8", (pool) => {
			const [a, b] = peers(pool);
			for (let i = 0; i < 11; i++) a.xs.push("y".repeat(900_000) + i);
			// After 7, 3, 128 and the document ID "f8".
			const tid = (f: Uint8Array) =>
				codec.readVarUint(codec.createDecoder(f.subarray(6)));
			const frames = exportPulseUpdates(a, [], { peerVersion: 7 });
			const again = exportPulseUpdates(a, [], { peerVersion: 7 });
			// Random, not a counter that two processes would share.
			expect(Math.abs(tid(frames[0]!) - tid(again[0]!))).toBeGreaterThan(1);
			// A chunk of another transfer, here one changed byte, fails the digest.
			const bad = frames.map((f) => f.slice());
			bad[1]![bad[1]!.length >> 1]! ^= 1;
			expect(errorCode(() => applyPulseUpdates(b, bad))).toBe(
				"INVALID_MESSAGE",
			);
			expect(getPulseMeta(b).loaded).toBe(false);
		});
	});

	test("F9: the oracle exempts a register only when its predecessor was superseded", () => {
		withReplicas(Doc, "f9", (pool) => {
			const [a, t, gapped, exact] = peers(pool, { ...init, f: "0" });
			sync(t, a, [], 1);
			t.live.n = 1;
			a.f = "1";
			sync(exact, a, [], 1);
			const author = new Map([
				["65536:2", getPulseMeta(a).log.find(65536, 2)!],
			]);
			sync(a, t, getPulseVersions(a).state, 1);
			a.f = "2";
			const rows = getPulseMeta(a)
				.log.borrowMissing([], true)
				.filter((row) => row.sid === 65536);
			// The second row is compacted into the first; the third waits for t's.
			expect(rows.map((row) => row.span)).toEqual([2, 1]);
			applyPulseUpdates(gapped, [rowsFrame("f9", [[65536, 4]], rows)]);
			applyPulseUpdates(exact, [rowsFrame("f9", [[65536, 4]], [rows[1]!])]);
			for (const p of [gapped, exact])
				expect(getPulseMeta(p).log.pendingCount).toBe(1);
			expect([...v21.supersededFields(gapped, author)]).toEqual(["f"]);
			expect([...v21.supersededFields(exact, author)]).toEqual([]);
		});
	});
});

describe("pulsify 21 fix round 2", () => {
	test("G1: a dead operation keeps the serials its typed layout allocated", () => {
		const cases = [
			["counter", counter(), 0, 1],
			["frozen", frozen(object({ n: "float64" })), { n: 0 }, { n: 1 }],
		] as const;
		for (const [name, c, before, after] of cases) {
			const D = definePulse(
				`G1${name}`,
				object({
					dead: object({ sub: object({ c }) }),
					live: object({ n: "float64" }),
				}),
			).materialize();
			withReplicas(D, `g1${name}`, (pool) => {
				const sub = { c: before } as any;
				const a = pool.seed({ dead: { sub }, live: { n: 0 } });
				const [off, s, r] = [pool.empty(), pool.empty(), pool.empty()];
				sync(off, a, [], 1);
				a.dead = { sub };
				sync(s, a, [], 7);
				sync(r, a, [], 1);
				// Offline, `off` replaces `dead.sub`, dead on `s`, then the live `live`.
				const { model: m, mutate } = getPulseMeta(off);
				const [root, dead] = [m.root!, m.root!.child("dead")!];
				mutate([
					v21.writeOp(dead.id, m.field(dead, "sub"), { c: after }),
					v21.writeOp(root.id, m.field(root, "live"), { n: 2 }),
				]);
				// A typed reader can reconstruct the count even without kind 14.
				// Check the writer's declaration independently of that fallback.
				const row = getPulseMeta(off).log.missing([]).at(-1)!;
				const patch = decodeCorePatch(row, (id) => m.decodeEncoding(id));
				expect(patch.ops[0]).toMatchObject({
					serials: name === "counter" ? 2 : 1,
				});
				off.live.n = 3;
				for (const x of [s, r]) sync(x, off, getPulseVersions(x).state, 1);
				expect(s.live.n).toBe(3);
				expect(snapshotPulse(s)).toEqual(snapshotPulse(r));
				// A declaration is checked where the target lives.
				const vv = getPulseVersions(r).state;
				const live = getPulseMeta(r).model.root!.child("live")!;
				const forged = (serials: number) =>
					forgedRow(r, 70000, 1, 99, vv, [
						{ ...v21.writeOp(live.id, m.field(live, "n"), 4), serials },
						v21.writeOp(root.id, m.field(root, "live"), { n: 5 }),
					]);
				const frame = (row: any) => [rowsFrame(`g1${name}`, vv, [row])];
				expect(errorCode(() => applyPulseUpdates(r, frame(forged(1))))).toBe(
					"INVALID_MESSAGE",
				);
				applyPulseUpdates(r, frame(forged(0)));
				expect(r.live.n).toBe(5);
			});
		}
	});

	test("G2: a covered state still brings the history rows a replica lacks", () => {
		const V = definePulse("G2", versioned(object({ n: "float64" })));
		const all = Array.from({ length: 41 }, (_, i) => i);
		for (const completeFirst of [false, true])
			withReplicas(V.materialize(), "g2", (pool) => {
				const a = pool.seed({ n: 0 });
				for (let i = 1; i <= 40; i++) a.n = i;
				const [mid, b, c] = [pool.empty(), pool.empty(), pool.empty()];
				sync(mid, a, [], 3);
				const complete = exportPulseUpdates(a, [], { peerVersion: 7 });
				const condensed = exportPulseUpdates(mid, [], { peerVersion: 7 });
				for (const frames of completeFirst
					? [complete, condensed]
					: [condensed, complete])
					applyPulseUpdates(b, frames);
				sync(c, b, [], 7);
				for (const p of [b, c])
					expect(getPulseHistory(p, "n").map((h) => h.value)).toEqual(all);
			});
	});

	test("G3: the oracle exempts a register only when its applied winner was compacted", () => {
		const D = definePulse(
			"G3",
			object({ f: "string", n: "float64" }),
		).materialize();
		withReplicas(D, "g3", (pool) => {
			const a = pool.seed({ f: "0", n: 0 });
			const [t, u, b] = [pool.empty(), pool.empty(), pool.empty()];
			a.f = "1";
			const author = new Map([
				["65536:2", getPulseMeta(a).log.find(65536, 2)!],
			]);
			a.f = "2";
			for (const p of [t, u]) sync(p, a, [], 1);
			t.n = 1;
			sync(u, t, getPulseVersions(u).state, 1);
			u.f = "3";
			// `b` holds "1" compacted and "2" exact; "3" waits for `t`'s row.
			sync(b, a, [], 1);
			expect(getPulseMeta(b).log.find(65536, 1)!.span).toBe(2);
			const own = (p: any, sid: number) =>
				getPulseMeta(p)
					.log.borrowMissing([], true)
					.filter((row) => row.sid === sid);
			for (const p of [a, u])
				for (const row of own(p, getPulseMeta(p).model.sid))
					if (row.span === 1) author.set(`${row.sid}:${row.clock}`, row);
			applyPulseUpdates(b, [
				rowsFrame("g3", getPulseVersions(u).state, own(u, 65538)),
			]);
			expect(getPulseMeta(b).log.pendingCount).toBe(1);
			expect(b.f).toBe("2");
			expect([...v21.supersededFields(b, author)]).toEqual([]);
		});
	});

	test("G1 bytes: rows whose dead count needs no layout keep their bytes", () => {
		const B = definePulse(
			"G1b",
			object({
				dead: object({
					sub: object({ c: counter(), f: frozen(object({ n: "float64" })) }),
				}),
				live: object({ n: "float64" }),
				k: counter(),
				xs: array(object({ n: "float64" })),
				body: richText(),
				t: tree(object({ label: "string" })),
			}),
		).materialize();
		const sub = (n: number) => ({ c: n, f: { n } });
		withReplicas(B, "g1b", (pool) => {
			const a = pool.seed(
				{
					dead: { sub: sub(0) },
					live: { n: 0 },
					k: 0,
					xs: [],
					body: "",
					t: {},
				},
				65536,
			);
			const { model: m, mutate } = getPulseMeta(a);
			const [root, dead] = [m.root!, m.root!.child("dead")!];
			const xs = () => m.root!.child("xs")!.id;
			const at = (key: string) => m.field(root, key);
			// Typed and untyped counts agree: a counter and a frozen object.
			mutate([
				v21.writeOp(dead.id, m.field(dead, "sub"), sub(1)),
				v21.writeOp(root.id, at("live"), { n: 2 }),
			]);
			// They differ, but no later operation allocates.
			mutate([v21.insertOp(xs(), { n: 1 }), v21.writeOp(root.id, at("k"), 5)]);
			a.body.insert(0, "hello");
			a.body.format(0, 3, { bold: true });
			const body = m.root!.child("body")!.id;
			const anchor = `65536:${m.nextClock}:0`;
			mutate(v21.blockOps(body, "", anchor, "p"));
			mutate([
				v21.writeOp(root.id, at("k"), 6),
				v21.removedOp(body, anchor, false),
			]);
			const clock = m.nextClock;
			const n = m.root!.child("xs")!.layout!.element!.fieldsByKey.get("n")!.id;
			mutate([
				v21.insertOp(xs(), { n: 3 }),
				v21.insertOp(xs(), { n: 4 }),
				v21.writeOp(`65536:${clock}:1`, n, 5),
			]);
			a.xs.push({ n: 6 }, { n: 7 });
			a.xs.splice(0, 1, { n: 8 });
			arrayOperations(a.xs).move(0, 2);
			a.t.createNode({ label: "r" });
			a.live = { n: 9 };
			const hash = new Bun.CryptoHasher("sha256");
			for (const row of getPulseMeta(a).log.borrowMissing([], true))
				hash.update(row.operations);
			expect(hash.digest("hex")).toBe(
				"49fe4c413153aa19a4f3abcc4423322015739cfef4a978e7ba835023c029bc42",
			);
		});
	});
});

describe("pulsify 21 fix round 3", () => {
	const n = () => object({ n: "float64" });
	const ab = (...keys: string[]) =>
		object(Object.fromEntries(keys.map((key) => [key, n()])));
	const sub = (fields: any) => ({ box: object({ sub: object(fields) }) });
	const extra = codec.optional(n());
	const counted = { ...sub({ c: counter() }), live: n() };
	const widened = { ...sub({ c: counter(), extra }), live: n() };
	const plain = sub({ c: "float64" });
	const extended = sub({ c: "float64", extra });
	const shapes = (...keys: string[]) => ({
		...sub({ o: ab(...keys) }),
		list: array(ab(...keys)),
		rec: record(ab(...keys)),
		mp: map("string", ab(...keys)),
	});
	const either = (x: any) => ({
		u: union([object({ x: "string" }), object({ x })]),
	});
	const pair = () => ({ a: { n: 1 }, b: { n: 2 } });
	const zero = { box: { sub: { c: 0 } }, live: { n: 0 } };
	const rows = (p: any, since: any = []) =>
		exportPulseUpdates(p, since, { peerVersion: 1 });
	/** Replicas of one document, on each version of its schema. */
	const chain = (id: string, all: any[], run: (...pools: any[]) => void) => {
		let b: any;
		const pools = all.map((schema) => {
			b = b?.migrateTo(schema, () => ({})) ?? definePulse(id, schema as never);
			return v21.replicas(b.materialize(), id);
		});
		try {
			run(...pools);
		} finally {
			for (const pool of pools) pool.dispose();
		}
	};
	/** Sol's row: a write builds nodes under `box`, then one more is addressed. */
	const sol = (a: any) => {
		const { model: m, mutate } = getPulseMeta(a);
		const [root, box] = [m.root!, m.root!.child("box")!];
		mutate([
			v21.writeOp(box.id, m.field(box, "sub"), { c: 5, extra: { n: 1 } }),
			v21.writeOp(root.id, m.field(root, "live"), { n: 2 }),
		]);
		a.live.n = 3;
	};
	// `schemas` are V1, V2, and V3 when it is not V2 with one more field. `first`
	// runs on the V1 replica before the author loads it, `elsewhere` once it has,
	// `migrated` on the V2 replica the others load. With `late`, the V1 replica is
	// the author. `later` is a second write of it, `then` one of each receiver;
	// `shows`, what a version shows when it is not what the author shows.
	type Hooks = "first" | "elsewhere" | "migrated" | "act" | "later" | "then";
	type Case = { [hook in Hooks | "shows"]?: (on: any, seeded?: any) => any } & {
		name: string;
		schemas: any[];
		seed: object;
		versioned?: boolean;
		late?: boolean;
		legacy?: boolean;
	};
	/** A V2 replica migrated as Pulsify 20 did: its row only writes `version`. */
	const legacy = (pool: any, hub: any, sid: number) => {
		const [r, { id, log, model }] = [pool.empty(sid), getPulseMeta(hub)];
		const bump = [v21.writeOp(model.root!.id, "version", 2)];
		const row = forgedRow(r, 70000, 1, 99, log.vector, bump);
		const all = [...log.borrowMissing([], true), row];
		applyPulseUpdates(r, [rowsFrame(id, [], all)]);
		return r;
	};
	const cases: Case[] = [
		{
			name: "Sol's row, with its history",
			...{ schemas: [counted, widened], seed: zero, versioned: true },
			act: sol,
		},
		{
			name: "nested fields reordered in an object, an array, a record, a map",
			schemas: [shapes("a", "b"), shapes("b", "a")],
			seed: { box: { sub: { o: pair() } }, list: [], rec: {}, mp: new Map() },
			act(a) {
				a.box.sub = { o: pair() };
				a.box.sub.o.a.n = 10;
				a.list.push(pair());
				a.list[0] = pair();
				a.list[0].a.n = 11;
				a.rec.k = pair();
				a.rec.k.a.n = 12;
				a.mp.set("k", pair());
				a.mp.get("k").a.n = 13;
			},
		},
		{
			name: "the target replaced before the receiver's migration",
			...{ schemas: [counted, widened], seed: zero },
			elsewhere: (hub) => (hub.box = { sub: { c: 1 } }),
			act: sol,
			shows: () => [{ sub: { c: 1 } }, { n: 3 }],
		},
		{
			name: "one batch: a V1 row makes a node, a V2 row writes its V2 field",
			...{ schemas: [plain, extended], seed: { box: { sub: { c: 0 } } } },
			first: (hub) => (hub.box.sub = { c: 1 }),
			act: (a) => (a.box.sub.extra = { n: 7 }),
		},
		{
			name: "a late V1 node, then a V2 write into it",
			...{ schemas: [plain, extended], seed: { box: { sub: { c: 0 } } } },
			late: true,
			act: (a) => (a.box.sub = { c: 1 }),
			then: (r) => (r.box.sub.extra = { n: 7 }),
			shows: () => [{ sub: { c: 1, extra: { n: 7 } } }],
		},
		{
			name: "a restore, then Sol's row",
			...{ schemas: [counted, widened], seed: zero, versioned: true },
			migrated(a, seeded) {
				a.live.n = 1;
				restorePulse(a, seeded);
			},
			act: sol,
		},
		{
			name: "a tuple made an array, a map made a record",
			schemas: [
				{ list: tuple(n(), n()), mp: map("float64", n()) },
				{ list: array(n()), mp: record(n()) },
			],
			seed: { list: [{ n: 1 }, { n: 2 }], mp: new Map() },
			act(a) {
				const { model: m, mutate } = getPulseMeta(a);
				const list = m.root!.child("list")!;
				a.list.push({ n: 3 });
				arrayOperations(a.list).move(0, 2);
				const first = list.order[1]!.id;
				mutate([{ kind: 13, target: list.id, first, count: 1 }]);
				a.mp["01"] = { n: 4 };
			},
		},
		{
			name: "an untagged union whose value drifted since its V1 author saw it",
			schemas: [either("float64"), either(union(["float64", "string"]))],
			...{ seed: { u: { x: 1 } }, late: true },
			migrated: (m2) => (m2.u.x = "s"),
			act: (a) => (a.u.x = 2),
			shows: () => [{ x: "s" }],
		},
	];
	// The same nodes retyped in place: sequence checks follow the author's layout.
	const flipped = cases.find((c) =>
		c.name.startsWith("a tuple made an array"),
	)!;
	cases.push({
		...flipped,
		name: `${flipped.name}, by Pulsify 20`,
		legacy: true,
	});
	for (const [index, c] of cases.entries())
		test(`H: ${c.name}`, () => {
			const [v1, v2, v3 = v2] = c.schemas;
			const wrap = (fields: any) =>
				c.versioned ? versioned(object(fields)) : object(fields);
			const last = { ...v3, x: codec.optional("string") };
			chain(`h${index}`, [v1, v2, last].map(wrap), (...pools) => {
				let sid = 65536;
				const load = (version: number, from?: any) => {
					const replica = pools[version - 1].empty(sid++);
					if (from) applyPulseUpdates(replica, rows(from));
					return replica;
				};
				// One replica migrates per version; the others load its rows.
				const hub = pools[0].seed(c.seed, sid++);
				const seeded = getPulseVersions(hub).state;
				c.first?.(hub);
				const migrate = c.legacy ? legacy(pools[1], hub, sid++) : load(2, hub);
				const a = c.late ? hub : migrate;
				c.elsewhere?.(hub);
				const m2 = c.late || c.elsewhere ? load(2, hub) : a;
				c.migrated?.(m2, seeded);
				const m3 = load(3, m2);
				const pull = (r: any) => sync(r, a, undefined, 1);
				const delta = (r: any) => {
					const [{ model, log }, since] = [
						getPulseMeta(a),
						getPulseVersions(r),
					];
					const frames = encodeStateV7Frames(model, log, since.state);
					applyPulseUpdates(r, frames);
					return frames;
				};
				// A reload is every row of a replica that holds them, in one frame.
				const paths: [string, any, (r: any) => Uint8Array[]][] = [
					["V2 incremental", load(2, m2), pull],
					["V3 incremental", load(3, m3), pull],
					["V3 cold", load(3), pull],
					["V2 reload", load(2), (r) => sync(r, paths[0]![1], [], 1)],
					["V3 reload", load(3), (r) => sync(r, paths[1]![1], [], 1)],
					["V3 state", load(3), (r) => sync(r, paths[4]![1], [])],
					["V3 delta", load(3, m3), delta],
				];
				sync(paths[2]![1], paths[1]![1], []);
				c.act?.(a);
				const got: Record<string, unknown> = {};
				const each = (run: (r: any, deliver?: any) => unknown) => {
					for (const [path, r, deliver] of paths)
						got[path] ??= errorCode(() => run(r, deliver));
				};
				each((r, deliver) => expect(deliver(r)).toHaveLength(1));
				c.later?.(a);
				each(pull);
				if (c.then) each(c.then);
				const shown = (p: any) => [
					Object.keys(c.seed).map((key) => (snapshotPulse(p) as any)[key]),
					c.versioned && getPulseHistory(p, "box").map((entry) => entry.value),
				];
				const want: Record<string, unknown> = {};
				for (const [path, r] of paths) {
					got[path] ??= [...shown(r), v21.foreignLayouts(r)];
					want[path] = [c.shows?.(+path[1]!) ?? shown(a)[0], shown(a)[1], 0];
				}
				expect(got).toEqual(want);
			});
		});

	// A generator state comes from the reader's version. Here a V3 reader
	// adopts a V2 subtree, then writes a V3-only field inside it.
	test("H: a partial state from an older writer carries nested field history", () => {
		const value = versioned("float64");
		const doc = (sub: Record<string, codec.Schema>) =>
			object({ box: object(sub) });
		const docs = [
			doc({ n: "float64", p: n() }),
			doc({ p: n(), n: value }),
			doc({ n: value, q: extra, p: n() }),
		];
		chain("partial", docs, (v1, v2, v3) => {
			const source = v1.seed({ box: { n: 0, p: { n: 0 } } }, 65536);
			const a = v2.empty(65537),
				b = v3.empty(65538),
				exact = v3.empty(65539);
			applyPulseUpdates(a, rows(source));
			applyPulseUpdates(b, rows(a));
			const base = rows(b);
			const since = getPulseVersions(b).state;
			a.box = { n: 1, p: { n: 2 } };
			a.box.n = 3;
			const { model, log } = getPulseMeta(a);
			applyPulseUpdates(b, encodeStateV7Frames(model, log, since));
			const before = getPulseVersions(b).state;
			b.box.q = { n: 4 };
			applyPulseUpdates(exact, [
				...base,
				...rows(a, since),
				...rows(b, before),
			]);
			expect(snapshotPulse(b)).toEqual(snapshotPulse(exact));
			expect(getPulseMeta(b).model.lamport).toBe(
				getPulseMeta(exact).model.lamport,
			);
			expect(v21.foreignLayouts(b)).toBe(0);
			expect(getPulseHistory(b, ["box", "n"])).toEqual(
				getPulseHistory(exact, ["box", "n"]),
			);
		});
	});

	test("H: a waiting row that a state makes ready, and that loses, keeps its place", () => {
		const live = (s: object) => object({ ...s, live: n() });
		chain("hw", [live(plain), live(extended)], (old, pool) => {
			const [hub, w] = [old.seed(zero, 65536), old.empty(65540)];
			const [z, x] = [pool.empty(65541), pool.empty(65542)];
			for (const p of [w, x]) applyPulseUpdates(p, rows(hub));
			// `w` writes twice, so that it beats the write `hub` makes last.
			w.box.sub = { c: 8 };
			w.box.sub = { c: 9 };
			hub.live = { n: 1 };
			sync(w, hub, undefined, 1);
			const before = getPulseVersions(hub).state;
			hub.box.sub = { c: 1 };
			// `x` gets that write before the row it follows, then a state: it loses.
			applyPulseUpdates(x, rows(hub, before));
			sync(x, w, []);
			// `z` saw it win, and writes a V2 field into what it built.
			applyPulseUpdates(z, rows(hub));
			z.box.sub.extra = { n: 7 };
			sync(x, z, undefined, 1);
			expect([getPulseMeta(x).log.pendingCount, x.box.sub.c]).toEqual([0, 9]);
		});
	});

	test("H: a newly versioned list retains the rows its edits address", () => {
		chain(
			"listHistory",
			[object({ xs: array(n()) }), object({ xs: versioned(array(n())) })],
			(v1, v2) => {
				const a = v1.seed({ xs: [] }, 65536);
				a.xs.push({ n: 1 });
				const b = v2.empty(65537),
					cold = v2.empty(65538);
				applyPulseUpdates(b, rows(a));
				b.xs[0].n = 2;
				sync(cold, b, [], 7);
				expect(getPulseHistory(cold, "xs").at(-1)?.value).toEqual([{ n: 2 }]);
			},
		);
	});
	test("H: history projects each version with its own map key type", () => {
		chain(
			"mapHistory",
			[
				object({ xs: versioned(map("float64", n())) }),
				object({ xs: versioned(record(n())) }),
			],
			(v1, v2) => {
				const a = v1.seed({ xs: new Map([[1, { n: 1 }]]) }, 65536);
				const b = v2.empty(65537);
				applyPulseUpdates(b, rows(a));
				expect(getPulseHistory(b, "xs").map((entry) => entry.value)).toEqual([
					new Map([[1, { n: 1 }]]),
					{ "1": { n: 1 } },
				]);
			},
		);
	});
	test("I4: a legacy object made a union selects a concrete layout", () => {
		chain(
			"wrapped",
			[object({ u: n() }), object({ u: union([n(), "string"]) })],
			(v1, v2) => {
				const a = v1.seed({ u: { n: 1 } }, 65536);
				const b = legacy(v2, a, 65537);
				expect(getPulseMeta(b).model.root!.child("u")!.layout?.kind).toBe(
					"object",
				);
				b.u.n = 2;
				expect(b.u.n).toBe(2);
			},
		);
	});
	test("I4: a union keeps the variant its node was built with", () => {
		const of = (item: any) => object({ list: array(item) });
		const lists: any[] = [of("string"), of("float64"), "float64"];
		// V2 appends a variant, and makes `w` optional: its
		// place in V2 is not a layout a node can have.
		const us = [2, 3].map((end) => codec.optional(union(lists.slice(0, end))));
		const ws = [n(), codec.optional(n())];
		const doc = (v: number) => object({ u: us[v]!, w: ws[v]! });
		chain(
			"hu",
			[doc(0), doc(1), object({ u: us[1]!, w: ws[1]!, x: extra })],
			(old, pool, latest) => {
				const a = old.seed({ u: { list: [1] }, w: { n: 0 } }, 65536);
				const [early, late, cold] = [65537, 65538, 65539].map<any>(pool.empty);
				// `early` migrates while the list holds a number, `late` once it is empty.
				applyPulseUpdates(early, rows(a));
				a.u.list.splice(0, 1);
				applyPulseUpdates(late, rows(a));
				sync(early, a, undefined, 1);
				sync(cold, early, []);
				// V2 is neither the creation nor the receiving schema.
				const third = latest.empty(65540);
				applyPulseUpdates(third, rows(early));
				// A V1 insert into the empty list of a cold copy, then a V2 one.
				a.u.list.push(6);
				early.u.list.push(5);
				early.w.n = 1;
				expect(errorCode(() => (early.w.n = "one"))).toMatch("TypeError");
				for (const p of [cold, late, early])
					for (const from of [a, early])
						if (p !== from) sync(p, from, undefined, 1);
				sync(third, early, undefined, 1);
				expect(third.u.list.length).toBe(2);
				const want = [2, snapshotPulse(early)];
				for (const p of [cold, late])
					expect([p.u.list.length, snapshotPulse(p)]).toEqual(want);
			},
		);
	});

	// Schemas, seed, key, what every path shows, then what V2 and V1 do.
	type Race = [any[], object, string, unknown, ...any[]];
	/**
	 * What V3 replicas show for `key`, by delivery path. The V2 author acts
	 * after the migrations to V3, with newer stamps, and V1 may act meanwhile.
	 */
	const race = (id: string, ...[fields, seed, key, , ...acts]: Race) => {
		const shown: Record<string, unknown> = {};
		const more = [{}, { x: extra }, { x: extra, y: extra }];
		const schema = (f: object, v: number) =>
			object({ ...f, t: "float64", ...more[v] });
		chain(id, fields.map(schema), (p1, p2, p3) => {
			const hub = p1.seed({ ...seed, t: 0 }, 65536);
			const [a, m3, n3] = [p2.empty(65537), p3.empty(65538), p3.empty(65539)];
			applyPulseUpdates(a, rows(hub));
			for (const p of [m3, n3]) applyPulseUpdates(p, rows(a));
			const [base, twice] = [rows(m3), rows(n3)];
			const since = [a, hub].map((p) => getPulseVersions(p).state);
			for (const [i, p] of [a, hub].entries()) {
				for (let k = 1; k < 9; k++) p.t = k;
				acts[i]?.(p);
			}
			const [late2, late1] = [rows(a, since[0]), rows(hub, since[1])];
			let sid = 65540;
			const path = (name: string, ...frames: Uint8Array[][]) => {
				const r = p3.empty(sid++);
				const run = () => frames.forEach((f) => applyPulseUpdates(r, f));
				shown[name] = errorCode(run) ?? (snapshotPulse(r) as any)[key];
				return r;
			};
			const full = (p: any) => exportPulseUpdates(p, [], { peerVersion: 7 });
			const after = path("after", base, late2, late1);
			path("V1 first", base, late1, late2);
			// The rows of V1 and V2 before the migration row to V3, in one frame.
			const logged = getPulseMeta(after).log.borrowMissing([], true);
			const last = (row: { sid: number }) => Number(row.sid === 65538);
			logged.sort((p, q) => last(p) - last(q));
			path("before", [rowsFrame(id, [], logged)]);
			path("cold", full(after));
			path("reload", rows(after));
			path("V2 state", base, full(a), late1);
			path("two migrations", twice, base, late2, late1);
			path("two migrations, other order", base, twice, late2, late1);
			const { model, log } = getPulseMeta(a);
			const delta = encodeStateV7Frames(model, log, getPulseVersions(m3).state);
			path("V2 delta", base, delta, late1);
		});
		return shown;
	};
	const locked = (lock: any, wrap: any = (schema: any) => schema) =>
		[1, 2, 3].map((v) => ({ o: wrap(v < 3 ? n() : lock(n())) }));
	const el = (...keys: string[]) => object({ sub: ab(...keys) });
	const duo = { list: tuple(el("a", "b"), el("b", "a")) };
	const item = (k: number) => ({ sub: { a: { n: k }, b: { n: k + 1 } } });
	const tens = [{ sub: { a: { n: 10 }, b: { n: 2 } } }, item(3)];

	const five = (a: any) => ((a.o = { n: 5 }), (a.o.n = 6));
	const ten = (a: any) => (a.list[0].sub.a.n = 10);
	const resub = (a: any) => ((a.list[0].sub = pair()), ten(a));
	const move = (hub: any) => arrayOperations(hub.list).move(1, 0);
	const maybe = locked(frozen, codec.optional);
	const tuples = [{ list: array(el("a", "b")) }, duo, duo];
	const list = [tuples, { list: [item(1), item(3)] }, "list", tens] as const;
	const races: Record<string, Race> = {
		"I1: a field made constant by V3": [
			locked(constant),
			{ o: { n: 0 } },
			"o",
			{ n: 0 },
			five,
		],
		"I1: an absent field frozen by V3": [maybe, {}, "o", undefined, five],
		"I2: an array made a tuple, an item moved by V1": [...list, resub, move],
	};
	for (const name in races)
		test(name, () => {
			const got = race(name, ...races[name]!);
			for (const path in got)
				expect([path, got[path]]).toEqual([path, races[name]![3]]);
		});

	test("J1: a partial state of an edit inside an item of a tuple", () => {
		chain("j1", [object({ ...duo, t: "float64", u: "float64" })], (pool) => {
			const a = pool.seed({ list: [item(1), item(3)], t: 0, u: 0 }, 65536);
			const b = pool.empty(65537);
			applyPulseUpdates(b, rows(a));
			// More than three rows since `b`: the export is a partial state.
			ten(a);
			a.list[1].sub.b.n = 11;
			a.t = 1;
			a.u = 2;
			expect(sync(b, a)[0]![0]).toBe(7);
			expect(snapshotPulse(b)).toEqual(snapshotPulse(a));
		});
	});

	test("I3: a migration of the root that a restore replaced", () => {
		const doc = (v: number) =>
			object({
				...{
					live: versioned(n()),
					t: "float64",
					k: v < 3 ? n() : constant(n()),
				},
				...(v > 1 ? { x: extra } : {}),
			});
		chain("i3", [1, 2, 3].map(doc), (p1, p2, p3) => {
			const hub = p1.seed({ live: { n: 0 }, t: 0, k: { n: 1 } }, 65536);
			const [a, late, m3] = [p2.empty(65537), p2.empty(65539), p3.empty(65538)];
			applyPulseUpdates(a, rows(hub));
			const before = getPulseVersions(a).state;
			const first = getPulseMeta(a).model.root!.id;
			a.live.n = 1;
			// `m3` migrates the first root and captures `k`; `a` restores: a new root.
			applyPulseUpdates(m3, rows(a));
			restorePulse(a, before);
			a.live.n = 7;
			// A second migration of the first root to V2, newer than the one to V3.
			for (let k = 1; k < 9; k++) hub.t = k;
			applyPulseUpdates(late, rows(hub));
			const [exact, cold] = [p3.empty(65540), p3.empty(65541)];
			const [other, reload] = [p3.empty(65542), p3.empty(65543)];
			applyPulseUpdates(exact, rows(a));
			sync(cold, exact, []);
			for (const p of [exact, cold])
				for (const from of [m3, late]) sync(p, from, undefined, 1);
			for (const from of [m3, late, a, exact])
				applyPulseUpdates(other, rows(from));
			for (const p of [exact, cold]) sync(p, other, undefined, 1);
			applyPulseUpdates(reload, rows(exact));
			const full = (p: any) => exportPulseUpdates(p, [], { peerVersion: 7 });
			for (const p of [exact, cold, other, reload]) {
				expect([p.live.n, getPulseHistory(p, "live").length]).toEqual([7, 4]);
				// Where the first root is held, it is the same, as the rows kept are.
				if (p === cold) continue;
				expect(getPulseMeta(p).model.index.get(first)!.data.version).toBe(3);
				expect(full(p)).toEqual(full(exact));
			}
		});
	});

	test("F2: a row whose author has no layout for its target is kept", () => {
		const docs = [object({ box: n() }), object({}), object({ x: extra })];
		chain("f2k", docs, (p1, p2, p3) => {
			const hub = p1.seed({ box: { n: 0 } }, 65536);
			const [a, r, cold] = [p2.empty(65537), p3.empty(65538), p3.empty(65539)];
			applyPulseUpdates(a, rows(hub));
			applyPulseUpdates(r, rows(a));
			// V2 retired `box` and kept its data: a V2 row writes into it.
			const { model, mutate } = getPulseMeta(a);
			const box = model.root!.child("box")!;
			mutate([v21.writeOp(box.id, model.field(box, "n"), 5)]);
			sync(r, a, undefined, 1);
			// A state copy holds the rows that are history: both of the author's.
			sync(cold, r, [], 7);
			const kept = getPulseMeta(cold).log.borrowMissing([], true);
			expect(kept.filter((row) => row.sid === 65537).length).toBe(2);
		});
	});
});
