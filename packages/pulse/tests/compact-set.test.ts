import { expect, test } from "bun:test";
import { object, array } from "@gin-quin/codec";
import {
	createPulse,
	definePulse,
	createPulseScope,
	getPulseMeta,
	destroyPulse,
	snapshotPulse,
	exportPulseUpdates,
	applyPulseUpdates,
	decodeMessage,
	encodeMessage,
	counter,
	SUPPORTED_PROTOCOL_VERSIONS,
	type Pulse,
	versioned,
} from "../source/index.js";
import { createRuntime } from "../source/pulses/PulseRuntime.js";
import { defaultPulseOptions } from "../source/pulses/PulseOptions.js";
import { PulseRelay } from "../source/protocol/PulseRelay.js";

const D = definePulse(
	"Compact",
	versioned(
		object({
			title: "string",
			nested: object({ count: "float64" }),
			items: array("string"),
		}),
	),
).materialize();
const opts = (sessionId: number) => ({
	...defaultPulseOptions,
	sessionId,
	scope: createPulseScope(),
});
const seed = () =>
	createPulse(
		D,
		{ id: "compact", title: "start", nested: { count: 0 }, items: [] },
		opts(65536),
	);
function join(source: Pulse<any>, sessionId: number) {
	const peer = createRuntime(D, "compact", opts(sessionId)) as ReturnType<
		typeof seed
	>;
	applyPulseUpdates(peer, exportPulseUpdates(source, []));
	return peer;
}
const vector = (pulse: Pulse<any>) => getPulseMeta(pulse).log.vector;
const rows = (pulse: Pulse<any>, base = vector(pulse)) =>
	getPulseMeta(pulse).log.missing(base);
const compact = (pulse: Pulse<any>, base: ReturnType<typeof vector>) =>
	exportPulseUpdates(pulse, base, { peerVersion: 4 });
const code = (run: () => unknown): string | undefined => {
	try {
		run();
	} catch (error) {
		return (error as { code?: string }).code;
	}
	return undefined;
};

test("a lone scalar write travels as envelope 4 and rebuilds its exact row", () => {
	const a = seed(),
		b = join(a, 65537);
	try {
		expect(SUPPORTED_PROTOCOL_VERSIONS.at(-1)).toBe(7);
		const sizes: number[] = [];
		const edits: (() => unknown)[] = [
			() => (a.nested.count = 100),
			() => (a.nested.count = -1),
			() => (a.nested.count = 0.5),
			() => (a.title = "offline é🌍"),
			// Eight value bytes that also read as an integer float64 (near 2^52).
			() => (a.title = "abcde0C"),
		];
		for (const edit of edits) {
			const base = vector(a);
			edit();
			const frames = compact(a, base);
			expect(frames.map((frame) => frame[0])).toEqual([4]);
			sizes.push(frames[0]!.length);
			applyPulseUpdates(b, frames);
			// The receiver's journal holds the same bytes as the author's.
			expect(rows(b, base)).toEqual(rows(a, base));
			expect(vector(b)).toEqual(vector(a));
		}
		expect(snapshotPulse(b)).toEqual(snapshotPulse(a));
		expect(sizes).toEqual([21, 28, 28, 35, 28]);
		// A third peer receives the forwarded row from the receiver, not the author.
		const c = join(a, 65538);
		const before = vector(c);
		a.nested.count = 7;
		const forwarded = compact(a, before);
		applyPulseUpdates(b, forwarded);
		expect(compact(b, before)).toEqual(forwarded);
		destroyPulse(c);
	} finally {
		destroyPulse(a);
		destroyPulse(b);
	}
});

test("stable compact bytes", () => {
	const a = seed();
	try {
		const base = vector(a);
		a.nested.count = 100;
		// 4, 3, flags, docId, sid, clock, lamport - clock, target, field, value
		expect([...compact(a, base)[0]!]).toEqual([
			4, 3, 16, 7, 99, 111, 109, 112, 97, 99, 116, 128, 128, 4, 2, 0, 0, 1, 1,
			0, 100,
		]);
	} finally {
		destroyPulse(a);
	}
});

test("concurrent compact writes converge in any order, duplicates included", () => {
	const a = seed(),
		peers = [65537, 65538, 65539].map((sid) => join(a, sid)),
		reference = join(a, 65600);
	try {
		const base = vector(peers[0]!);
		const updates = peers.map((peer, i) => {
			peer.nested.count = i + 1;
			return compact(peer, base);
		});
		// One external dependency names the creator of the target.
		expect(updates.map((frames) => frames[0]!.length)).toEqual([26, 26, 26]);
		for (const frames of updates) applyPulseUpdates(peers[0]!, frames);
		for (const frames of [...updates].reverse())
			applyPulseUpdates(reference, frames);
		expect(snapshotPulse(peers[0]!).nested).toEqual(
			snapshotPulse(reference).nested,
		);
		expect(rows(peers[0]!, base).length).toBe(3);
	} finally {
		for (const pulse of [a, reference, ...peers]) destroyPulse(pulse);
	}
});

test("anything but a lone scalar write keeps the earlier envelopes", () => {
	const a = seed();
	try {
		let base = vector(a);
		a.nested.count = 1;
		expect(exportPulseUpdates(a, base, { peerVersion: 3 })[0]![0]).toBe(1);
		expect(
			exportPulseUpdates(a, base, { peerVersion: 4, mode: "history" })[0]![0],
		).toBe(1);
		a.nested.count = 2;
		expect(compact(a, base)[0]![0]).toBe(1);
		base = vector(a);
		a.items.push("structural");
		expect(compact(a, base)[0]![0]).toBe(1);
		expect(compact(a, vector(a))[0]![0]).toBe(1);
		for (let i = 0; i < 40; i++) a.nested.count = i;
		expect(compact(a, [])[0]![0]).toBe(1);
	} finally {
		destroyPulse(a);
	}
});

test("compact frames are rejected without their pulse, target or canonical form", () => {
	const a = seed(),
		b = join(a, 65537),
		stranger = createRuntime(D, "compact", opts(65538)) as typeof a;
	try {
		const base = vector(a);
		a.nested.count = 100;
		const frame = compact(a, base)[0]!;
		const state = snapshotPulse(b);
		// Relays and stores never see envelope 4.
		expect(code(() => decodeMessage(frame))).toBe("UNSUPPORTED_VERSION");
		const peer = new PulseRelay().open(() => {}, { protocolVersion: 3 });
		expect(code(() => peer.receive(frame))).toBe("UNSUPPORTED_VERSION");
		expect(code(() => applyPulseUpdates(stranger, [frame]))).toBe(
			"HISTORY_UNAVAILABLE",
		);
		const edit = (change: (bytes: number[]) => number[]) =>
			code(() => applyPulseUpdates(b, [new Uint8Array(change([...frame]))]));
		const float = [0, 0, 0, 0, 0, 0, 89, 64];
		expect(edit((bytes) => [...bytes, 0])).toBe("INVALID_MESSAGE");
		expect(edit((bytes) => bytes.slice(0, -1))).toBe("INVALID_MESSAGE");
		expect(edit((bytes) => bytes.with(2, 32))).toBe("INVALID_MESSAGE");
		// The same integer as raw float64 bytes has a shorter canonical form.
		expect(edit((bytes) => [...bytes.with(2, 0).slice(0, -1), ...float])).toBe(
			"INVALID_MESSAGE",
		);
		// A value that does not fit the field's layout never reaches the journal.
		expect(edit((bytes) => [...bytes.with(2, 0).slice(0, -1), 1, 2, 3])).toBe(
			"INVALID_MESSAGE",
		);
		expect(snapshotPulse(b)).toEqual(state);
		expect(rows(b, base)).toEqual([]);
		applyPulseUpdates(b, [frame]);
		expect(b.nested.count).toBe(100);
		// The same frame again changes nothing; another value at its identity is a fork.
		applyPulseUpdates(b, [frame]);
		applyPulseUpdates(a, [frame]);
		expect(rows(b, base)).toEqual(rows(a, base));
		expect(edit((bytes) => bytes.with(-1, 99))).toBe("CONFLICT");
		expect(b.nested.count).toBe(100);
	} finally {
		for (const pulse of [a, b, stranger]) destroyPulse(pulse);
	}
});

test("envelope 5 goldens: lone plain write 24 B, offline-merge 66 B, 16-peer conflict 464 B, counter 26 B", () => {
	const Plain = definePulse(
		"Comparison",
		object({
			title: "string",
			nested: object({ count: "float64" }),
			items: array(object({ value: "float64", label: "string" })),
		}),
	).materialize();
	const a = createPulse(
		Plain,
		{ id: "comparison", title: "start", nested: { count: 0 }, items: [] },
		opts(65536),
	);
	const b = createRuntime(Plain, "comparison", opts(65537)) as typeof a;
	const c = createRuntime(Plain, "comparison", opts(65538)) as typeof a;
	try {
		applyPulseUpdates(b, exportPulseUpdates(a, []));
		applyPulseUpdates(c, exportPulseUpdates(a, []));
		const base = vector(a);
		a.nested.count = 1;
		const lone = exportPulseUpdates(a, base, { peerVersion: 5 });
		expect(lone.length).toBe(1);
		expect(lone[0]!.length).toBe(24);
		expect([...lone[0]!]).toEqual([
			5, 3, 48, 10, 99, 111, 109, 112, 97, 114, 105, 115, 111, 110, 128, 128, 4,
			2, 0, 0, 1, 1, 0, 1,
		]);
		// Applying rebuilds exact bytes and forwarding stays 24 B.
		applyPulseUpdates(b, lone);
		expect(rows(b, base)).toEqual(rows(a, base));
		expect(exportPulseUpdates(b, base, { peerVersion: 5 })).toEqual(lone);
		// peerVersion: 4 leaves plain writes as exact rows.
		expect(exportPulseUpdates(a, base, { peerVersion: 4 })[0]![0]).toBe(1);

		// offline-merge/100-per-peer: 25 B + 41 B = 66 B
		const m1 = createPulse(
			Plain,
			{ id: "comparison", title: "start", nested: { count: 0 }, items: [] },
			opts(65536),
		);
		const m2 = createRuntime(Plain, "comparison", opts(65537)) as typeof m1;
		applyPulseUpdates(m2, exportPulseUpdates(m1, []));
		for (let i = 1; i <= 100; i++) {
			m1.nested.count = i;
			m2.title = `offline-${i}`;
		}
		const toM2 = exportPulseUpdates(m1, vector(m2), { peerVersion: 5 });
		const toM1 = exportPulseUpdates(m2, vector(m1), { peerVersion: 5 });
		expect(toM2[0]!.length).toBe(25);
		expect(toM1[0]!.length).toBe(41);
		expect(toM2[0]!.length + toM1[0]!.length).toBe(66);
		applyPulseUpdates(m2, toM2);
		applyPulseUpdates(m1, toM1);
		expect(snapshotPulse(m1)).toEqual(snapshotPulse(m2));
		expect(m1.nested.count).toBe(100);
		expect(m1.title).toBe("offline-100");
		destroyPulse(m1);
		destroyPulse(m2);

		// upstream-map-conflict/16-peers: 16 * 29 B = 464 B
		const seedDoc = createPulse(
			Plain,
			{ id: "comparison", title: "start", nested: { count: 0 }, items: [] },
			opts(65536),
		);
		const full = exportPulseUpdates(seedDoc, []);
		const peers = Array.from({ length: 16 }, (_, i) => {
			const p = createRuntime(Plain, "comparison", opts(65537 + i)) as typeof a;
			applyPulseUpdates(p, full);
			return p;
		});
		const base16 = vector(peers[0]!);
		const updates = peers.map((p, i) => {
			p.nested.count = i + 1;
			return exportPulseUpdates(p, base16, { peerVersion: 5 });
		});
		expect(updates.every((u) => u.length === 1 && u[0]!.length === 29)).toBe(
			true,
		);
		expect(updates.reduce((s, u) => s + u[0]!.length, 0)).toBe(464);
		const ref = createRuntime(Plain, "comparison", opts(65600)) as typeof a;
		applyPulseUpdates(ref, full);
		for (const u of updates) applyPulseUpdates(peers[0]!, u);
		for (const u of [...updates].reverse()) applyPulseUpdates(ref, u);
		expect(snapshotPulse(peers[0]!)).toEqual(snapshotPulse(ref));
		for (const p of [seedDoc, ref, ...peers]) destroyPulse(p);

		// Plain counter: 26 B (with docId "comparison")
		const CounterDoc = definePulse(
			"PlainCounter",
			object({ likes: counter() }),
		).materialize();
		const ca = createPulse(
			CounterDoc,
			{ id: "comparison", likes: 0 },
			opts(65536),
		);
		const cb = createRuntime(
			CounterDoc,
			"comparison",
			opts(65537),
		) as typeof ca;
		applyPulseUpdates(cb, exportPulseUpdates(ca, []));
		const cBase = vector(ca);
		ca.likes.increment(1);
		const cFrame = exportPulseUpdates(ca, cBase, { peerVersion: 5 });
		expect(cFrame[0]![0]).toBe(5);
		expect(cFrame[0]!.length).toBe(26);
		applyPulseUpdates(cb, cFrame);
		expect(cb.likes.value).toBe(1);
		expect(rows(cb, cBase)).toEqual(rows(ca, cBase));
		destroyPulse(ca);
		destroyPulse(cb);
	} finally {
		for (const p of [a, b, c]) destroyPulse(p);
	}
});

test("envelope 5 rejections, GAP without LAST, overlong varint fallback, relay rejection", () => {
	const Mixed = definePulse(
		"MixedV5",
		object({ title: "string", count: versioned("float64") }),
	).materialize();
	const a = createPulse(
		Mixed,
		{ id: "mix", title: "a", count: 0 },
		opts(65536),
	);
	const b = createRuntime(Mixed, "mix", opts(65537)) as typeof a;
	const c = createRuntime(Mixed, "mix", opts(65538)) as typeof a;
	try {
		applyPulseUpdates(b, exportPulseUpdates(a, []));
		applyPulseUpdates(c, exportPulseUpdates(a, []));
		const base = vector(a);
		// GAP without LAST: plain write replaced by later plain write? No, create
		// a gap row via 2 plain writes, then a versioned write at clock 4.
		a.title = "x";
		a.title = "y";
		const afterTitle = vector(a);
		applyPulseUpdates(b, exportPulseUpdates(a, base, { peerVersion: 5 }));
		a.count = 42;
		// From `base`, a has [root(span 2), title(clock 3), count(clock 4)] -> 3 rows, exact.
		// From `afterTitle`, a has [count(clock 4)] -> v4 (no LAST, no GAP).
		const v4Frame = exportPulseUpdates(a, afterTitle, { peerVersion: 5 });
		expect(v4Frame[0]![0]).toBe(4);
		applyPulseUpdates(b, v4Frame);
		expect(b.count).toBe(42);

		// Build a GAP-without-LAST case: c already has root(1), a settles clock 2
		// into root(span 2), then writes versioned count at clock 3.
		const d1 = createPulse(
			Mixed,
			{ id: "mix2", title: "a", count: 0 },
			opts(65536),
		);
		const d2 = createRuntime(Mixed, "mix2", opts(65537)) as typeof d1;
		applyPulseUpdates(d2, exportPulseUpdates(d1, []));
		const vStart = vector(d2);
		d1.title = "t1"; // clock 2 (plain)
		d1.title = "t2"; // clock 3 (replaces clock 2 -> root span 2, clock 3 is t2)
		const d3 = createRuntime(Mixed, "mix2", opts(65538)) as typeof d1;
		// On d3: receives root (1), then d2 writes title (clock 1, lamport 10) that
		// beats d1's clock 2 and 3, so d1 kills clock 3 too -> root span 3, then writes count at clock 4!
		d2.title = "override1";
		d2.title = "override2";
		d2.title = "override3";
		d2.title = "override4";
		applyPulseUpdates(d1, exportPulseUpdates(d2, vStart, { peerVersion: 1 }));
		const beforeCount = vector(d2);
		d1.count = 9; // clock 4, preceded by root(1, span 3) which straddles beforeCount[65536]=2!
		const gapKind1 = exportPulseUpdates(d1, beforeCount, { peerVersion: 5 });
		expect(gapKind1[0]![0]).toBe(5);
		expect(gapKind1[0]![2]! & 96).toBe(64); // GAP only, no LAST
		applyPulseUpdates(d2, gapKind1);
		expect(d2.count).toBe(9);
		expect(rows(d2, beforeCount)).toEqual(
			[
				{
					docId: "mix2",
					sid: 65536,
					clock: 1,
					span: 3,
					dependencies: [],
					operations: rows(d2, [])[0]!.operations,
				},
				...rows(d1, [[65536, 4]]),
			].slice(0, 2),
		);

		// Rejections on v5 frame
		const plainFrame = exportPulseUpdates(a, base, { peerVersion: 5 })[0]!;
		expect(plainFrame[0]).toBe(1); // 3 rows from base -> exact
		const freshBase = vector(a);
		a.title = "check";
		const f5 = exportPulseUpdates(a, freshBase, { peerVersion: 5 })[0]!;
		expect(f5[0]).toBe(5);
		expect(code(() => decodeMessage(f5))).toBe("UNSUPPORTED_VERSION");
		const relayPeer = new PulseRelay().open(() => {}, { protocolVersion: 3 });
		expect(code(() => relayPeer.receive(f5))).toBe("UNSUPPORTED_VERSION");
		const mut = (fn: (b: number[]) => number[]) =>
			code(() => applyPulseUpdates(b, [new Uint8Array(fn([...f5]))]));
		// Byte 5 without LAST or GAP
		expect(mut((arr) => arr.with(2, 0))).toBe("INVALID_MESSAGE");
		// flags >= 128
		expect(mut((arr) => arr.with(2, 128 | 32))).toBe("INVALID_MESSAGE");
		// LAST on versioned field (field 1 = count)
		const vBase = vector(a);
		a.count = 5;
		const v4 = exportPulseUpdates(a, vBase, { peerVersion: 5 })[0]!;
		expect(v4[0]).toBe(4);
		const forgedLastOnVersioned = new Uint8Array([...v4]);
		forgedLastOnVersioned[0] = 5;
		forgedLastOnVersioned[2] = v4[2]! | 32;
		expect(code(() => applyPulseUpdates(b, [forgedLastOnVersioned]))).toBe(
			"INCOMPATIBLE_DOCUMENT",
		);
		// Overlong lamport varint in exact row falls back to exact on peerVersion: 5
		const origRow = rows(a, freshBase)[0]!;
		const overlong = new Uint8Array(origRow.operations.length + 1);
		overlong[0] = origRow.operations[0]!;
		overlong[1] = origRow.operations[1]! | 0x80;
		overlong[2] = 0x00;
		overlong.set(origRow.operations.subarray(2), 3);
		const oPeer = createRuntime(Mixed, "mix", opts(65539)) as typeof a;
		applyPulseUpdates(oPeer, exportPulseUpdates(b, [], { peerVersion: 1 }));
		const oBase = vector(oPeer);
		applyPulseUpdates(oPeer, [
			encodeMessage({
				kind: 4,
				docId: "mix",
				requestId: 0,
				vv: vector(a),
				rows: [{ ...origRow, operations: overlong }],
			}),
		]);
		const forwardedOverlong = exportPulseUpdates(oPeer, oBase, {
			peerVersion: 5,
		});
		expect(forwardedOverlong[0]![0]).toBe(1);
		expect(rows(oPeer, oBase)[0]!.operations).toEqual(overlong);
		destroyPulse(oPeer);
		destroyPulse(d1);
		destroyPulse(d2);
		destroyPulse(d3);
	} finally {
		for (const p of [a, b, c]) destroyPulse(p);
	}
});
