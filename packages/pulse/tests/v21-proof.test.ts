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
import type { PulsePatchRow } from "../source/connection/PulsePatch.js";
import type { PulseVersionVector } from "../source/connection/PulseVersionVector.js";
import { decodeCorePatch } from "../source/core/operations.js";
import { isRichTextNode } from "../source/core/richTextBinding.js";
import { isGapRow } from "../source/protocol/PatchLog.js";
import { encodeStateV7Frames } from "../source/protocol/stateCodec.js";
import * as v21 from "./helpers/v21.js";
import { replicas, rowsFrame, sync, withReplicas } from "./helpers/v21.js";

function rng(seed: number) {
	let s = (seed * 2654435761) >>> 0 || 1;
	return {
		next: () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 0x100000000,
		int: (n: number) =>
			Math.floor(
				((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 0x100000000) * n,
			),
		pick<T>(xs: readonly T[]): T {
			return xs[
				Math.floor(
					((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 0x100000000) *
						xs.length,
				)
			]!;
		},
	};
}

describe("pulsify 21 correctness proofs", () => {
	test("Proof 1: behavioural equivalence across document shapes, later edits, and late concurrent rows", () => {
		const assertEquivalent = (
			label: string,
			def: any,
			docId: string,
			run: (pool: any, statePeer: any, replayPeer: any, src: any) => void,
			setup: (pool: any) => any,
		) =>
			withReplicas(def, docId, (pool) => {
				const src = setup(pool);
				const statePeer = pool.empty(65600);
				const replayPeer = pool.empty(65601);
				sync(statePeer, src, [], 7);
				sync(replayPeer, src, [], 1);
				expect(snapshotPulse(statePeer), label).toEqual(
					snapshotPulse(replayPeer),
				);
				expect(getPulseMeta(statePeer).model.lamport, label).toBe(
					getPulseMeta(replayPeer).model.lamport,
				);
				run(pool, statePeer, replayPeer, src);
				expect(snapshotPulse(statePeer), label + " after").toEqual(
					snapshotPulse(replayPeer),
				);
				expect(getPulseMeta(statePeer).model.lamport, label + " lamport").toBe(
					getPulseMeta(replayPeer).model.lamport,
				);
				// Exports from both peers produce identical cold-loaded snapshots
				const c1 = pool.empty(65610);
				const c2 = pool.empty(65611);
				sync(c1, statePeer, [], 7);
				sync(c2, replayPeer, [], 7);
				expect(snapshotPulse(c1), label + " export").toEqual(snapshotPulse(c2));
				expect(getPulseMeta(c1).model.lamport).toBe(
					getPulseMeta(c2).model.lamport,
				);
			});

		// 1. Plain object + array + record: late concurrent writes to deleted items, anchoring on tombstones, replaced values
		const Board = definePulse(
			"EqBoard",
			object({
				title: "string",
				box: object({ v: "float64" }),
				items: array(object({ name: "string", n: "float64" })),
				meta: record("string"),
			}),
		).materialize();
		assertEquivalent(
			"board",
			Board,
			"eq-board",
			(pool, s, r, src) => {
				// Concurrent peer branched before deletions & replacements
				const late = pool.empty(65540);
				sync(late, src, [], 1);
				// Delete item 0 & replace box on src -> sync to both s and r
				src.items.splice(0, 1);
				src.box = { v: 99 };
				sync(s, src, getPulseVersions(s).state, 7);
				sync(r, src, getPulseVersions(r).state, 1);
				// Late peer edits deleted item 0, inserts right after deleted item 0 (anchors on tombstone!), and edits replaced box
				const v0 = getPulseVersions(late).state;
				late.items[0]!.name = "ghost";
				late.items.splice(1, 0, { name: "anchored-on-tomb", n: 7 });
				late.box.v = 42;
				const lateFrames = exportPulseUpdates(late, v0, { peerVersion: 1 });
				applyPulseUpdates(s, lateFrames);
				applyPulseUpdates(r, lateFrames);
				// Same local edits on both peers
				s.title = "local";
				r.title = "local";
				s.items.push({ name: "tail", n: 3 });
				r.items.push({ name: "tail", n: 3 });
				s.meta["k"] = "v";
				r.meta["k"] = "v";
			},
			(pool) => {
				const a = pool.seed(
					{
						title: "init",
						box: { v: 1 },
						items: [
							{ name: "i0", n: 0 },
							{ name: "i1", n: 1 },
						],
						meta: { a: "1" },
					},
					65536,
				);
				a.items[1]!.n = 2;
				return a;
			},
		);

		// 2. Versioned + timestamps + richText + plainText
		const Notes = definePulse(
			"EqNotes",
			versioned(
				object({
					title: "string",
					pt: plainText(),
					rt: richText(),
				}),
				{ timestamps: true },
			),
		).materialize();
		assertEquivalent(
			"notes",
			Notes,
			"eq-notes",
			(_pool, s, r) => {
				s.title = "updated";
				r.title = "updated";
				s.pt.insert(5, "!!");
				r.pt.insert(5, "!!");
				s.rt.insert(5, "?");
				r.rt.insert(5, "?");
				expect(getPulseHistory(s, "title").map((h) => h.value)).toEqual(
					getPulseHistory(r, "title").map((h) => h.value),
				);
				expect(getPulseHistory(s, "pt").map((h) => h.value)).toEqual(
					getPulseHistory(r, "pt").map((h) => h.value),
				);
			},
			(pool) => {
				const a = pool.seed({ title: "t0", pt: "hello", rt: "world" }, 65536);
				a.title = "t1";
				a.pt.insert(5, "!");
				return a;
			},
		);

		// 3. Counters, maps, tuples, unions, constants, frozen, trees
		const Mixed = definePulse(
			"EqMixed",
			object({
				c: counter(),
				mp: map("string", "float64"),
				tup: tuple("string", "float64"),
				u: union({
					tagName: "k",
					tagType: "string",
					variants: { a: { n: "float64" }, b: { s: "string" } },
				}),
				konst: constant(object({ id: "string" })),
				frz: frozen(object({ x: "float64" })),
				tr: tree(object({ label: "string" })),
			}),
		).materialize();
		assertEquivalent(
			"mixed",
			Mixed,
			"eq-mixed",
			(_pool, s, r) => {
				s.c.increment(4);
				r.c.increment(4);
				s.mp.set("b", 2);
				r.mp.set("b", 2);
				s.tup = ["next", 9];
				r.tup = ["next", 9];
				s.u = { k: "b", s: "done" };
				r.u = { k: "b", s: "done" };
				s.frz = { x: 7 };
				r.frz = { x: 7 };
				const nS = s.tr.roots()[0]!;
				const nR = r.tr.roots()[0]!;
				nS.data.label = "edited";
				nR.data.label = "edited";
			},
			(pool) => {
				const a = pool.seed(
					{
						c: 0,
						mp: new Map([["a", 1]]),
						tup: ["t", 1],
						u: { k: "a", n: 5 },
						konst: { id: "c1" },
						frz: { x: 1 },
						tr: {},
					},
					65536,
				);
				a.c.increment(2);
				const r0 = a.tr.createNode({ label: "root" });
				a.tr.createNode({ label: "leaf" }, r0);
				return a;
			},
		);

		// 4. Migration (reordered fields) + late pre-migration v1 row
		const M1 = object({ first: "string", second: "float64" });
		const M2 = object({ second: "float64", first: "string", added: "string" });
		const mb = definePulse("EqMig", M1);
		const m1Def = mb.materialize();
		const m2Def = mb
			.migrateTo(M2, (d) => ({ added: d.first + "!" }))
			.materialize();
		withReplicas(m2Def, "eq-mig", (pool) => {
			const { init, lateV1 } = withReplicas(m1Def, "eq-mig", (vp) => {
				const old = vp.seed({ first: "a", second: 1 }, 65536);
				const init = exportPulseUpdates(old, [], { peerVersion: 1 });
				const v = getPulseVersions(old).state;
				old.first = "late-a";
				return { init, lateV1: exportPulseUpdates(old, v, { peerVersion: 1 }) };
			});
			const up = pool.empty(65537);
			applyPulseUpdates(up, init);
			const s = pool.empty(65538);
			const r = pool.empty(65539);
			sync(s, up, [], 7);
			sync(r, up, [], 1);
			applyPulseUpdates(s, lateV1);
			applyPulseUpdates(r, lateV1);
			expect(snapshotPulse(s)).toEqual(snapshotPulse(r));
			expect(s.first).toBe("late-a");
			expect(getPulseMeta(s).model.lamport).toBe(getPulseMeta(r).model.lamport);
		});

		// 5. Restored document (generation > 0)
		const Res = definePulse(
			"EqRes",
			versioned(object({ x: "float64" })),
		).materialize();
		assertEquivalent(
			"restored",
			Res,
			"eq-res",
			(_pool, s, r) => {
				s.x = 100;
				r.x = 100;
			},
			(pool) => {
				const a = pool.seed({ x: 1 }, 65536);
				const v1 = getPulseVersions(a).state;
				a.x = 2;
				restorePulse(a, v1);
				return a;
			},
		);
	});

	test("Proof 2: 220-seed property test + long/large runs against v1 exact-row oracle after every delivery", () => {
		const Doc = definePulse(
			"PropDoc",
			object({
				plain: "string",
				num: "float64",
				ver: versioned("string"),
				cnt: counter(),
				text: plainText(),
				tup: tuple("string", "float64"),
				u: union({
					tagName: "tag",
					tagType: "string",
					variants: {
						x: { n: "float64" },
						y: { label: "string" },
					},
				}),
				items: array(object({ label: "string", n: "float64" })),
				box: object({ sub: object({ n: "float64" }) }),
				rich: richText(),
				// Values that allocate what only their layout says.
				cage: object({
					c: counter(),
					f: frozen(object({ p: object({ x: "float64" }) })),
				}),
			}),
		).materialize();

		const totalEnvCounts = new Map<string, number>();
		const totalOpCounts = new Map<string, number>();
		const bump = (m: Map<string, number>, k: string) =>
			m.set(k, (m.get(k) ?? 0) + 1);

		const runSeed = (seed: number, steps: number, large: boolean) => {
			const R = rng(seed);
			const seedEnvs = new Map<string, number>();
			const seedOps = new Map<string, number>();
			const countOp = (k: string) => {
				bump(seedOps, k);
				bump(totalOpCounts, k);
			};
			const countEnv = (k: string) => {
				bump(seedEnvs, k);
				bump(totalEnvCounts, k);
			};
			const docId = `p${seed}`;
			// Authoritative exact-row ledger: every authored row captured at creation time
			const authorRows = new Map<string, PulsePatchRow>();
			const captureAuthor = (peer: any) => {
				const meta = getPulseMeta(peer);
				const sid = meta.model.chosenActor;
				for (const row of meta.log.borrowMissing([], true)) {
					if (row.sid !== sid) continue;
					const k = `${row.sid}:${row.clock}`;
					if (!authorRows.has(k) && row.span === 1 && row.operations.length > 4)
						authorRows.set(k, {
							docId: row.docId,
							sid: row.sid,
							clock: row.clock,
							span: 1,
							dependencies: row.dependencies.map(([a, c]) => [a, c]),
							operations: new Uint8Array(row.operations),
						});
				}
			};

			// Compare `peer` against an independent v1-only oracle fed ONLY exact author rows in peer's vector
			const checkOracle = (peer: any, pool: any) => {
				const meta = getPulseMeta(peer);
				const vv: PulseVersionVector = getPulseVersions(peer).state;
				if (!vv.length) return;
				const oracle = pool.empty(70000 + R.int(50000));
				const rows: PulsePatchRow[] = [];
				for (const [sid, limit] of vv) {
					for (let c = 1; c < limit; c++) {
						const row = authorRows.get(`${sid}:${c}`);
						if (row) rows.push(row);
					}
				}
				if (rows.length)
					applyPulseUpdates(oracle, [rowsFrame(docId, vv, rows)]);
				const snapP: any = snapshotPulse(peer);
				const snapO: any = snapshotPulse(oracle);
				// The known exception: a register whose superseding row is pending
				// while its predecessor reached the peer compacted.
				const allowed = v21.supersededFields(peer, authorRows);
				for (const k of allowed) {
					delete snapP[k];
					delete snapO[k];
				}
				expect(snapP, `seed ${seed} snapshot`).toEqual(snapO);
				// Lamport parity; with the exception, from the rows held exact.
				const lamport = getPulseMeta(oracle).model.lamport;
				const exact = (row: PulsePatchRow) => {
					const held = meta.log.find(row.sid, row.clock);
					return held !== undefined && !isGapRow(held);
				};
				const of = (row: PulsePatchRow) =>
					decodeCorePatch(row, (s) => meta.model.decodeEncoding(s)).lamport;
				const floor = allowed.size
					? Math.max(...rows.filter(exact).map(of))
					: lamport;
				expect(meta.model.lamport, `seed ${seed} lamport`).toBeWithin(
					floor,
					lamport + 1,
				);
				// Exact versioned & text field history parity (unless missing history from env 3)
				if (!meta.log.hasMissingVersionedHistory) {
					expect(
						getPulseHistory(peer, "ver").map((h) => h.value),
						`seed ${seed} ver history`,
					).toEqual(getPulseHistory(oracle, "ver").map((h) => h.value));
					expect(
						getPulseHistory(peer, "text").map((h) => h.value),
						`seed ${seed} text history`,
					).toEqual(getPulseHistory(oracle, "text").map((h) => h.value));
				}
			};

			withReplicas(Doc, docId, (pool) => {
				const initItems = large
					? Array.from({ length: 120 }, (_, i) => ({
							label: "L".repeat(250) + i,
							n: i + 0.5,
						}))
					: [{ label: "a", n: 1 }];
				const p0 = pool.seed(
					{
						plain: "s0",
						num: 0,
						ver: "v0",
						cnt: 0,
						text: "hi",
						tup: ["t0", 1],
						u: { tag: "x", n: 1 },
						items: initItems,
						box: { sub: { n: 0 } },
						rich: "",
						cage: { c: 0, f: { p: { x: 0 } } },
					},
					65536,
				);
				captureAuthor(p0);
				const peers = [p0, pool.empty(65537), pool.empty(65538)];
				// Seed peer 1 with v7 full, peer 2 with v1 or v7
				const initEnv = seed % 2 === 0 ? 7 : 1;
				// Arranged seeds: peer 2 goes offline, peer 0 replaces the cage, and
				// peer 1 cold-loads after that.
				const arranged = seed % 3 === 0;
				sync(peers[2]!, p0, [], initEnv as 1 | 7);
				countEnv(initEnv === 7 ? "7-full" : "1");
				checkOracle(peers[2]!, pool);
				if (arranged) {
					p0.cage = { c: 1, f: { p: { x: 1 } } } as any;
					captureAuthor(p0);
				}
				sync(peers[1]!, p0, [], 7);
				countEnv("7-full");
				checkOracle(peers[1]!, pool);
				if (arranged) {
					// One transaction: the cage, dead at peer 1, then a live list.
					// The next one edits the item by the ID its author gave it.
					const off = peers[2]!;
					const { model: m, mutate } = getPulseMeta(off);
					const cage = m.root!.child("cage")!;
					const [key, value] = seed % 4 < 2 ? ["c", 5] : ["f", { p: { x: 5 } }];
					mutate([
						v21.writeOp(cage.id, m.field(cage, key), value),
						v21.insertOp(m.root!.child("items")!.id, { label: "a", n: 0 }),
					]);
					off.items[0]!.label = "b";
					captureAuthor(off);
					const since = getPulseVersions(peers[1]!).state;
					const env = seed % 2 ? 1 : 6;
					sync(peers[1]!, off, since, env);
					countEnv(String(env));
					countOp("dead-live");
					checkOracle(peers[1]!, pool);
				}

				const inFlight: { dst: number; frames: Uint8Array[]; kind: string }[] =
					[];

				// The boxes each peer has seen: targets a transaction may still name.
				const seen: string[][] = peers.map(() => []);
				for (let step = 0; step < steps; step++) {
					peers.forEach((p, i) => {
						const id = getPulseMeta(p).model.root?.child("box")?.id;
						if (id && !seen[i]!.includes(id)) seen[i]!.push(id);
					});
					// Perform 1-2 random edits on a loaded peer
					const loaded = peers.filter((p) => getPulseMeta(p).loaded);
					const actor = R.pick(loaded);
					const meta = getPulseMeta(actor);
					const m = meta.model;
					const op = R.int(13);
					if (op === 0) {
						actor.plain = `p${step}`;
						countOp("plain");
					} else if (op === 1) {
						actor.num = step % 2 === 0 ? step : step + 0.25;
						countOp("num");
					} else if (op === 2) {
						actor.ver = `v${step}`;
						countOp("ver");
					} else if (op === 3) {
						if (step % 2) actor.cnt.increment(R.int(3) + 1);
						else actor.cnt.decrement(1);
						countOp("counter");
					} else if (op === 4) {
						const pos = R.int(actor.text.length + 1);
						actor.text.insert(pos, String.fromCharCode(97 + (step % 26)));
						countOp("text");
					} else if (op === 5) {
						actor.tup = [`t${step}`, step];
						countOp("tuple");
					} else if (op === 6) {
						actor.u =
							step % 2 === 0
								? { tag: "x", n: step }
								: { tag: "y", label: `u${step}` };
						countOp("union");
					} else if (op === 10) {
						actor.box = { sub: { n: step } };
						countOp("box");
					} else if (op === 11) {
						// A box that may be dead elsewhere, then two same-stamp siblings and
						// an edit of the first one, which names it by its authored serial.
						const items = m.root!.child("items")!;
						const label = items.layout!.element!.fieldsByKey.get("label")!.id;
						meta.mutate([
							v21.writeOp(
								R.pick(seen[peers.indexOf(actor)]!),
								m.field(m.root!.child("box")!, "sub"),
								{ n: step },
							),
							v21.insertOp(items.id, { label: `m${step}`, n: step }),
							v21.insertOp(items.id, { label: `s${step}`, n: step }),
							v21.writeOp(`${m.sid}:${m.nextClock}:2`, label, `e${step}`),
						]);
						countOp("mixed");
					} else if (op === 12) {
						// Structural rich text: an anchor and its text, then removals.
						const rich = m.root!.child("rich")!;
						const anchors = rich.visible.filter(isRichTextNode);
						const after = R.pick(["", ...rich.visible.map((e) => e.id)]);
						const anchor = `${m.sid}:${m.nextClock}:0`;
						const removed = R.pick(anchors)?.id ?? "";
						meta.mutate(
							!anchors.length || R.next() < 0.5
								? v21.blockOps(rich.id, after, anchor, `n${step}`)
								: [v21.removedOp(rich.id, removed, R.next() < 0.5)],
						);
						countOp("rich");
					} else if (op === 7 || actor.items.length === 0) {
						actor.items.push({ label: `i${step}`, n: step });
						countOp("arr-push");
					} else if (op === 8) {
						const idx = R.int(actor.items.length);
						if (R.next() < 0.5) {
							actor.items[idx]!.label = `e${step}`;
							countOp("arr-edit");
						} else if (actor.items.length > 1) {
							arrayOperations(actor.items).move(idx, R.int(actor.items.length));
							countOp("arr-move");
						} else {
							actor.items[idx]!.n = step;
							countOp("arr-edit");
						}
					} else {
						actor.items.splice(R.int(actor.items.length), 1);
						countOp("arr-del");
					}
					captureAuthor(actor);

					// Enqueue an exchange using a random envelope (1, 3, 5, 6, 7-full, 7-partial)
					if (R.next() < 0.65) {
						const srcIdx = R.int(peers.length);
						let dstIdx = R.int(peers.length);
						if (dstIdx === srcIdx) dstIdx = (srcIdx + 1) % peers.length;
						const src = peers[srcIdx]!;
						const dst = peers[dstIdx]!;
						if (getPulseMeta(src).loaded) {
							const since = getPulseVersions(dst).state;
							const mode = R.int(6);
							let frames: Uint8Array[] | undefined;
							let kind = "";
							try {
								if (mode === 0) {
									frames = exportPulseUpdates(src, since, { peerVersion: 1 });
									kind = "1";
								} else if (mode === 1) {
									frames = exportPulseUpdates(src, since, { peerVersion: 3 });
									kind = "3";
								} else if (mode === 2) {
									frames = exportPulseUpdates(src, since, { peerVersion: 5 });
									kind = frames[0]?.[0] === 5 ? "5" : "5-fallback";
								} else if (mode === 3) {
									frames = exportPulseUpdates(src, since, { peerVersion: 6 });
									kind = "6";
								} else if (mode === 4) {
									frames = encodeStateV7Frames(
										getPulseMeta(src).model,
										getPulseMeta(src).log,
										since,
									);
									kind = since.length ? "7-partial" : "7-full";
								} else {
									frames = exportPulseUpdates(src, [], { peerVersion: 7 });
									kind = "7-full";
								}
							} catch (e: any) {
								// State-only replica refusing peerVersion < 7 is expected -> fall back to v7
								if (e?.code !== "HISTORY_UNAVAILABLE") throw e;
								frames = exportPulseUpdates(src, since, { peerVersion: 7 });
								kind =
									frames[0]?.[0] === 7 ? "7-partial" : String(frames[0]?.[0]);
							}
							if (frames?.length) {
								inFlight.push({ dst: dstIdx, frames, kind });
								// Occasionally enqueue a duplicate
								if (R.next() < 0.25)
									inFlight.push({ dst: dstIdx, frames, kind });
							}
						}
					}

					// Deliver a random in-flight packet and compare with v1 oracle immediately
					if (inFlight.length) {
						const pick = R.int(inFlight.length);
						const pkt = inFlight.splice(pick, 1)[0]!;
						const target = peers[pkt.dst]!;
						try {
							applyPulseUpdates(target, pkt.frames);
							countEnv(pkt.kind);
						} catch (e: any) {
							// Rule 6: partial state with uncovered baseVV is legitimately refused
							if (e?.code !== "HISTORY_UNAVAILABLE") throw e;
						}
						checkOracle(target, pool);
					}
				}

				// Drain remaining in-flight packets (still random order, no repair wave!)
				while (inFlight.length) {
					const pkt = inFlight.splice(R.int(inFlight.length), 1)[0]!;
					const target = peers[pkt.dst]!;
					try {
						applyPulseUpdates(target, pkt.frames);
						countEnv(pkt.kind);
					} catch (e: any) {
						if (e?.code !== "HISTORY_UNAVAILABLE") throw e;
					}
					checkOracle(target, pool);
				}
				expect(seedOps.size, `seed ${seed} ops`).toBeGreaterThan(0);
				expect(seedEnvs.size, `seed ${seed} envs`).toBeGreaterThan(0);
			});
		};

		// 220 seeds + 4 long/large runs
		for (let seed = 1; seed <= 220; seed++) runSeed(seed, 14, false);
		for (let seed = 1001; seed <= 1004; seed++) runSeed(seed, 45, seed >= 1003);

		// 20 migration seeds: concurrent v1 + v2 edits with reordered fields & mixed v1/v6/v7 exchanges,
		// received by v3, where `box.n`, plain in v1, is versioned since v2.
		// Each version reorders the fields of a nested node, and adds one.
		const v = versioned("float64");
		const box = object({ n: "float64" });
		const [pq, more] = [{ p: box, q: box }, codec.optional(box)];
		const nest = (sub: any) => object({ sub: object(sub) });
		const MV1 = object({ a: "float64", b: "string", v, box, nest: nest(pq) });
		const MV2 = object({
			b: "string",
			a: "float64",
			v,
			c: "string",
			box: object({ n: v }),
			nest: nest({ q: box, r: more, p: box }),
		});
		const mb = definePulse("PropMig", MV1);
		const m1Def = mb.materialize();
		const mb2 = mb.migrateTo(MV2, (d) => ({ c: `${d.b}:${d.a}` }));
		const m2Def = mb2.materialize();
		const nest3 = nest({ t: more, r: more, ...pq });
		const m3 = object({ ...MV2.fields, nest: nest3, d: "string" });
		// An author replaces the nested node, then writes into what it built.
		const sub = { p: { n: 0 }, q: { n: 0 } };
		const nested = (p: any, s: number, added: object = {}) => {
			p.nest.sub = { ...sub, ...added };
			p.nest.sub.q.n = s + 1;
		};
		const m3Def = mb2.migrateTo(m3, () => ({ d: "" })).materialize();
		for (let seed = 1; seed <= 20; seed++) {
			const R = rng(2000 + seed);
			const p3 = replicas(m3Def, `pm${seed}`);
			const docId = `pm${seed}`;
			const mRows = new Map<string, PulsePatchRow>();
			const snapRows = (p: any) => {
				for (const r of getPulseMeta(p).log.borrowMissing([], true)) {
					const k = `${r.sid}:${r.clock}`;
					if (!mRows.has(k) && r.span === 1 && r.operations.length > 4)
						mRows.set(k, {
							...r,
							dependencies: r.dependencies.map(([x, y]) => [x, y]),
							operations: new Uint8Array(r.operations),
						});
				}
			};
			withReplicas(m1Def, docId, (p1Pool) =>
				withReplicas(m2Def, docId, (p2Pool) => {
					const v1Peer = p1Pool.seed(
						{ a: 1, b: "x", v: 0, box: { n: 0 }, nest: { sub } },
						65536,
					);
					snapRows(v1Peer);
					const v2a = p2Pool.empty(65537);
					const v2b = p3.empty(65538);
					applyPulseUpdates(
						v2a,
						exportPulseUpdates(v1Peer, [], { peerVersion: 1 }),
					);
					snapRows(v2a);
					sync(v2b, v2a, [], 1);
					snapRows(v2b);
					for (let s = 0; s < 8; s++) {
						if (R.next() < 0.4) {
							v1Peer.a = s + 10;
							v1Peer.v = s + 1;
							nested(v1Peer, s);
							snapRows(v1Peer);
							const f = exportPulseUpdates(
								v1Peer,
								getPulseVersions(v2b).state,
								{ peerVersion: 1 },
							);
							applyPulseUpdates(v2b, f);
						} else {
							v2a.a = s + 100;
							v2a.c = `c${s}`;
							v2a.v = s + 50;
							v2a.box.n = s + 70;
							nested(v2a, s, { r: { n: s } });
							snapRows(v2a);
							const f =
								R.next() < 0.5
									? encodeStateV7Frames(
											getPulseMeta(v2a).model,
											getPulseMeta(v2a).log,
											getPulseVersions(v2b).state,
										)
									: exportPulseUpdates(v2a, getPulseVersions(v2b).state, {
											peerVersion: 6,
										});
							applyPulseUpdates(v2b, f);
						}
						// The V3 replica writes its own field into what the others built.
						(v2b as any).nest.sub.t = { n: s };
						snapRows(v2b);
						const vv = getPulseVersions(v2b).state;
						const oracle = p3.empty(80000 + seed * 10 + s);
						const list: PulsePatchRow[] = [];
						for (const [sid, lim] of vv)
							for (let c = 1; c < lim; c++) {
								const r = mRows.get(`${sid}:${c}`);
								if (r) list.push(r);
							}
						applyPulseUpdates(oracle, [rowsFrame(docId, vv, list)]);
						expect(snapshotPulse(v2b), `mig seed ${seed} step ${s}`).toEqual(
							snapshotPulse(oracle),
						);
						expect(getPulseMeta(v2b).model.lamport).toBe(
							getPulseMeta(oracle).model.lamport,
						);
						// The history v2b classified, also as a state carries it.
						const copy = p3.empty(90000 + seed * 10 + s);
						sync(copy, v2b, [], 7);
						for (const p of [v2b, copy])
							for (const key of [["v"], ["box", "n"]])
								expect(getPulseHistory(p, key).map((h) => h.value)).toEqual(
									getPulseHistory(oracle, key).map((h) => h.value),
								);
						// Each attached node's layout belongs to the replica's schema.
						for (const p of [v2b, oracle, copy])
							expect(v21.foreignLayouts(p), `mig seed ${seed}`).toBe(0);
					}
				}),
			);
			p3.dispose();
		}

		// Verify coverage of all operations and envelope kinds
		for (const op of [
			"plain",
			"num",
			"ver",
			"counter",
			"text",
			"tuple",
			"union",
			"arr-push",
			"arr-edit",
			"arr-move",
			"arr-del",
			"box",
			"mixed",
			"rich",
			"dead-live",
		])
			expect(totalOpCounts.get(op) ?? 0, `op ${op}`).toBeGreaterThan(20);
		for (const env of ["1", "3", "5", "6", "7-full", "7-partial"])
			expect(totalEnvCounts.get(env) ?? 0, `env ${env}`).toBeGreaterThan(10);
	});
});
