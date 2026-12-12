import { Buffer } from "node:buffer";
import { expect, test } from "bun:test";
import { array, object, record } from "@gin-quin/codec";
import {
	applyPulseUpdates,
	arrayOperations,
	decodeMessage,
	definePulse,
	exportPulseUpdates,
	getPulseMeta,
	plainText,
	richText,
	snapshotPulse,
	versioned,
} from "../source/index.js";
import type { PulsePatchRow } from "../source/connection/PulsePatch.js";
import {
	CorePatch,
	encodeCorePatch,
	GAP_OPERATIONS,
} from "../source/core/operations.js";
import {
	BATCH_VERSION,
	decodeBatchMessage,
	encodeBatchFrames,
	encodeBatchMessage,
} from "../source/protocol/batchCodec.js";
import { PulseRelay } from "../source/protocol/PulseRelay.js";
import { errorCode, withReplicas } from "./helpers/v21.js";

test("envelope 6 round-trips every row byte-for-byte across all operation kinds, non-ASCII, gaps, spans and raw fallback", () => {
	const Doc = definePulse(
		"BatchAll",
		versioned(
			object({
				title: "string",
				count: "float64",
				items: array(object({ label: "string", n: "float64" })),
				body: richText(),
				plain: plainText(),
				bag: record("string"),
			}),
			{ timestamps: true },
		),
	).materialize();

	withReplicas(Doc, "b6", (pool) => {
		const a = pool.seed({
			title: "init",
			count: 0,
			items: [{ label: "a", n: 1 }],
			body: "hello",
			plain: "world",
			bag: { "日本語-key": "値🌍" },
		});
		const b = pool.empty();
		applyPulseUpdates(b, exportPulseUpdates(a, [], { peerVersion: 6 }));

		a.title = "café ☕";
		a.count = 42;
		a.count = 3.5;
		a.items.push({ label: "b", n: 2 }, { label: "c", n: 3 });
		a.items[0] = { label: "replaced", n: 9 };
		arrayOperations(a.items).move(0, 2);
		a.items.splice(1, 1);
		a.body.insert(5, " world", { bold: true });
		a.body.format(0, 5, { italic: true });
		a.body.delete(0, 2);
		a.plain.insert(5, "!");
		a.bag["émoji🎉"] = "ok";
		delete a.bag["日本語-key"];

		b.title = "from-b";
		b.count = 7;

		// Full exact rows from a and b merged
		const rowsA = getPulseMeta(a).log.missing([]);
		const rowsB = getPulseMeta(b).log.missing([[65536, 2]]);
		const allRows: PulsePatchRow[] = [
			...rowsA,
			// Gap row with span > 1 and irregular dependency
			{
				docId: "b6",
				sid: 65540,
				clock: 5,
				span: 3,
				dependencies: [[65536, 1]],
				operations: GAP_OPERATIONS,
			},
			// Non-ASCII raw row (not valid v3 -> MODE_RAW fallback)
			{
				docId: "b6",
				sid: 65540,
				clock: 8,
				span: 1,
				dependencies: [
					[65536, 1],
					[65540, 8],
				],
				operations: new Uint8Array([0xff, 0x01, 0x02, 0x03]),
			},
			// Overlong lamport varint in v3 payload -> MODE_RAW fallback preserves exact bytes
			{
				...rowsB[0]!,
				sid: 65541,
				clock: 1,
				dependencies: [],
				operations: new Uint8Array([
					3,
					rowsB[0]!.operations[1]! | 0x80,
					0x00,
					...rowsB[0]!.operations.subarray(2),
				]),
			},
			...rowsB,
		];

		const msg = {
			kind: 4 as const,
			docId: "b6",
			requestId: 7,
			vv: getPulseMeta(a).log.vector,
			rows: allRows,
		};
		const frame = encodeBatchMessage(msg);
		expect(frame[0]).toBe(BATCH_VERSION);
		const decoded = decodeBatchMessage(frame);
		expect(decoded).toEqual(msg);

		// Relay and decodeMessage reject byte 6 with UNSUPPORTED_VERSION
		expect(errorCode(() => decodeMessage(frame))).toBe("UNSUPPORTED_VERSION");
		const relayPeer = new PulseRelay().open(() => {}, { protocolVersion: 3 });
		expect(errorCode(() => relayPeer.receive(frame))).toBe(
			"UNSUPPORTED_VERSION",
		);

		// Reapplying to fresh replica via peerVersion: 6 matches snapshot & exact rows
		const c = pool.empty();
		const framesA = exportPulseUpdates(a, [], { peerVersion: 6 });
		expect(framesA[0]![0]).toBe(BATCH_VERSION);
		applyPulseUpdates(c, framesA);
		expect(snapshotPulse(c)).toEqual(snapshotPulse(a));
		expect(getPulseMeta(c).log.missing([])).toEqual(rowsA);
	});
});

test("envelope 6 golden full-frame bytes for GAP, STRUCT_SINGLE, STRUCT_MULTI and RAW", () => {
	const Doc = definePulse(
		"BatchGolden",
		object({ title: "string", count: "float64" }),
	).materialize();

	withReplicas(Doc, "g6", (pool) => {
		const a = pool.seed({ title: "hi", count: 1 });
		a.count = 2; // single op (kind 7, STRUCT_SINGLE)
		const rows = getPulseMeta(a).log.missing([]);
		const singleRow = rows[1]!;

		// 1. GAP mode
		const gapMsg = {
			kind: 4 as const,
			docId: "g6",
			requestId: 0,
			vv: [[65536, 4]] as [number, number][],
			rows: [
				{
					docId: "g6",
					sid: 65536,
					clock: 2,
					span: 2,
					dependencies: [[65536, 2]] as [number, number][],
					operations: GAP_OPERATIONS,
				},
			],
		};
		const gapFrame = encodeBatchMessage(gapMsg);
		expect([...gapFrame]).toEqual([
			6, 3, 4, 2, 103, 54, 0, 1, 128, 128, 4, 4, 1, 1, 128, 128, 4, 0, 0, 0, 0,
			1, 0, 1, 2, 2, 2,
		]);
		expect(decodeBatchMessage(gapFrame)).toEqual(gapMsg);

		// 2. STRUCT_SINGLE mode (exact full-frame golden bytes)
		const singleMsg = {
			kind: 4 as const,
			docId: "g6",
			requestId: 0,
			vv: [[65536, 3]] as [number, number][],
			rows: [singleRow],
		};
		const singleFrame = encodeBatchMessage(singleMsg);
		expect(decodeBatchMessage(singleFrame)).toEqual(singleMsg);
		expect([...singleFrame]).toEqual([
			6,
			3,
			4,
			2,
			103,
			54,
			0,
			1,
			128,
			128,
			4,
			3,
			1,
			1,
			128,
			128,
			4,
			1,
			32,
			...new TextEncoder().encode(getPulseMeta(a).model.schemaId),
			0,
			1,
			0,
			1,
			0,
			0,
			1,
			0,
			1,
			2,
			144,
			2,
			7,
			1,
			2,
			36,
			2,
		]);

		// 3. RAW mode (exact full-frame golden bytes)
		const rawMsg = {
			kind: 4 as const,
			docId: "g6",
			requestId: 0,
			vv: [[65536, 2]] as [number, number][],
			rows: [
				{
					docId: "g6",
					sid: 65536,
					clock: 1,
					span: 1,
					dependencies: [],
					operations: new Uint8Array([9, 8, 7]),
				},
			],
		};
		const rawFrame = encodeBatchMessage(rawMsg);
		expect([...rawFrame]).toEqual([
			6, 3, 4, 2, 103, 54, 0, 1, 128, 128, 4, 2, 1, 1, 128, 128, 4, 0, 0, 0, 0,
			1, 0, 1, 1, 48, 3, 9, 8, 7,
		]);
		expect(decodeBatchMessage(rawFrame)).toEqual(rawMsg);

		// 4. STRUCT_MULTI mode (exact full-frame golden bytes: kind 7 + kind 9 with fixed time)
		const multiOps = new Uint8Array([
			3, 2, 0, 2, 7, 9, 54, 53, 53, 51, 54, 58, 49, 58, 48, 1, 0, 4, 8, 0, 0, 0,
			0, 0, 0, 20, 64, 0, 0, 9, 100,
		]);
		const multiMsg = {
			kind: 4 as const,
			docId: "g6",
			requestId: 0,
			vv: [[65536, 3]] as [number, number][],
			rows: [
				{
					docId: "g6",
					sid: 65536,
					clock: 2,
					span: 1,
					dependencies: [[65536, 2]] as [number, number][],
					operations: multiOps,
				},
			],
		};
		const multiFrame = encodeBatchMessage(multiMsg);
		expect([...multiFrame]).toEqual([
			6, 3, 4, 2, 103, 54, 0, 1, 128, 128, 4, 3, 1, 1, 128, 128, 4, 1, 0, 0, 1,
			0, 1, 0, 0, 1, 0, 1, 2, 160, 2, 2, 7, 1, 0, 36, 5, 9, 100,
		]);
		expect(decodeBatchMessage(multiFrame)).toEqual(multiMsg);
	});
});

test("envelope 6 enforces pre-allocation row and byte limits and chunks large batches", () => {
	// Forged frame claiming 5000 rows (> MAX_MESSAGE_ROWS = 4096) in 20 bytes
	const forgedRows = new Uint8Array([6, 3, 4, 2, 103, 54, 0, 0, 136, 39]);
	expect(errorCode(() => decodeBatchMessage(forgedRows))).toBe(
		"LIMIT_EXCEEDED",
	);

	// Forged frame claiming a 2 MiB raw row (> MAX_PATCH_BYTES = 1 MiB)
	const forgedBig = new Uint8Array([
		6, 3, 4, 2, 103, 54, 0, 0, 1, 1, 128, 128, 4, 0, 0, 0, 0, 1, 0, 1, 1, 48,
		128, 128, 128, 1,
	]);
	expect(errorCode(() => decodeBatchMessage(forgedBig))).toBe("LIMIT_EXCEEDED");

	// encodeBatchFrames splits > 4096 rows into multiple valid frames
	const many: PulsePatchRow[] = Array.from({ length: 4100 }, (_, i) => ({
		docId: "many",
		sid: 65536,
		clock: i + 1,
		span: 1,
		dependencies: i > 0 ? ([[65536, i + 1]] as [number, number][]) : [],
		operations: GAP_OPERATIONS,
	}));
	const frames = encodeBatchFrames({
		kind: 4,
		docId: "many",
		requestId: 1,
		vv: [[65536, 4101]],
		rows: many,
	});
	expect(frames.length).toBe(2);
	const rebuilt = frames.flatMap((f) => decodeBatchMessage(f).rows);
	expect(rebuilt).toEqual(many);
});

test("batch dependencies stay sorted and independent across repeated and changed vectors", () => {
	const sid = 65538;
	const rows = Array.from({ length: 4096 }, (_, i): PulsePatchRow => {
		const clock = i + 1;
		// Decreasing clocks force full replacements. Irregular rows do not
		// change the external vector that the following regular row inherits.
		const low = 1 + (Math.floor(i / 16) % 4);
		const dependencies: PulsePatchRow["dependencies"] = [[65536, low]];
		if (clock > 1 && i % 13) dependencies.push([sid, clock]);
		if (i % 32 < 16) dependencies.push([65539, 3]);
		return {
			docId: "deps",
			sid,
			clock,
			span: 1,
			dependencies,
			operations: GAP_OPERATIONS,
		};
	});
	const frame = encodeBatchMessage({
		kind: 4,
		docId: "deps",
		requestId: 0,
		vv: [],
		rows,
	});
	const decoded = decodeBatchMessage(frame);
	expect(decoded.rows).toEqual(rows);
	expect(encodeBatchMessage(decoded)).toEqual(frame);
	decoded.rows[1]!.dependencies[0]![1]++;
	expect(decoded.rows[2]!.dependencies).toEqual(rows[2]!.dependencies);
});

test("batch dictionaries preserve first-use order across collisions, moves and raw fallback", () => {
	const sid = 65536;
	const rows = Array.from({ length: 4096 }, (_, i): PulsePatchRow => {
		const clock = i + 1;
		// Shared suffixes exercise collisions. Trailing bytes force RAW after
		// parsing a previously unseen schema, field and pair of move references.
		const raw = i % 17 === 0;
		const name = raw
			? "partial" + i
			: i % 5 === 0
				? "été"
				: String(100 + (i % 31));
		const target = i % 3 === 0 ? "065536:1:0" : "65536:" + name + ":12345";
		const patch = new CorePatch(sid, clock, clock, name + "-schema", [
			{ kind: 2, target, field: name + "-field" },
			{ kind: 6, target, entries: ["moved-" + name], after: "anchor-" + name },
		]);
		const bytes = encodeCorePatch(patch);
		return {
			docId: "dict",
			sid,
			clock,
			span: 1,
			dependencies: i ? [[sid, clock]] : [],
			operations: raw ? new Uint8Array([...bytes, 255]) : bytes,
		};
	});
	const message = {
		kind: 4 as const,
		docId: "dict",
		requestId: 0,
		vv: [],
		rows,
	};
	const frame = encodeBatchMessage(message);

	// The full envelope emitted by 9429c3a, including its table order.
	expect(new Bun.CryptoHasher("sha256").update(frame).digest("hex")).toBe(
		"6aa9194b02140a02777c1945f4d7b51ca6333b78cdfd7367adbd63f0462bc5aa",
	);
	const input = Buffer.from(frame);
	const decoded = decodeBatchMessage(input);
	input.fill(0);
	expect(decoded).toEqual(message);
	expect(encodeBatchMessage(decoded)).toEqual(frame);
});

test("imported exact rows and state history outlive the sender's frame", () => {
	const Doc = definePulse(
		"Owned",
		versioned(object({ count: "float64" })),
	).materialize();
	withReplicas(Doc, "owned", (pool) => {
		const a = pool.seed({ count: 0 });
		for (let i = 1; i <= 128; i++) a.count = i;
		for (const peerVersion of [6, 7] as const) {
			const b = pool.empty();
			const frames = exportPulseUpdates(a, [], { peerVersion }).map((f) =>
				Buffer.from(f),
			);
			expect(frames[0]![0]).toBe(peerVersion);
			applyPulseUpdates(b, frames);
			const retained = exportPulseUpdates(b, [], { peerVersion: 7 });
			for (const frame of frames) frame.fill(0);
			expect(snapshotPulse(b)).toEqual(snapshotPulse(a));
			expect(exportPulseUpdates(b, [], { peerVersion: 7 })).toEqual(retained);
		}
	});
});
