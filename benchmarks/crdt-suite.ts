// The CRDT comparison scenarios, free of runtime-specific APIs: crdt-comparison.ts
// runs this same code in Chrome, Node and Bun.
import {
	createReplica,
	fixture,
	type Checkpoint,
	type Data,
	type Engine,
	type Packet,
	type Replica,
	type Variant,
} from "./crdt-adapters";

export type SuiteOptions = { quick: boolean; filter: string };
export type Result = {
	scenario: string;
	participant: string;
	/** Runs of each state per sample. */
	iterations: number;
	/** Independent states timed together in each sample, so that a sample lasts long enough for a 5 µs browser timer. */
	states: number;
	samples: number;
	sampleMeanUs: { median: number; p95: number; min: number; max: number };
	opsPerSecond: number;
	metrics?: Record<string, number>;
};
type Participant = { label: string; engine: Engine; variant?: Variant };
type State = {
	run(): void;
	verify(): void;
	dispose(): void;
	metrics?: Record<string, number>;
};
/** As in Result; per divides the time when one run does several operations. */
type Shape = {
	iterations?: number;
	states?: number;
	per?: number;
	samples?: number;
	warmup?: number;
};

const engines: Participant[] = [
	{ label: "pulsify", engine: "pulsify" },
	{ label: "json-joy", engine: "json-joy" },
	{ label: "yjs-v2", engine: "yjs" },
	{ label: "loro", engine: "loro" },
];
const formats: Participant[] = [
	...engines,
	{ label: "yjs-v1", engine: "yjs", variant: "v1" },
];
/** Engines that keep a document's whole history; Yjs cannot rebuild a past version, so it is left out. */
const historians: Participant[] = [
	{ label: "pulsify", engine: "pulsify", variant: "versioned" },
	{ label: "json-joy", engine: "json-joy", variant: "versioned" },
	{ label: "loro", engine: "loro" },
];
const layers: Participant[] = [
	{ label: "native-json-joy", engine: "json-joy" },
	{ label: "pulsify-direct", engine: "pulsify", variant: "direct" },
	{ label: "pulsify-proxy", engine: "pulsify" },
];
/** The aged document: 8 replicas editing offline in rounds, merged through a ninth one after each round. */
export const aged = { peers: 8, rounds: 20, edits: 50, items: 100 };
export const seed = 0x51f15e;

const create = (participant: Participant, data?: Data, actor = 65536) =>
	createReplica(participant.engine, data, actor, participant.variant);
const assert = (condition: boolean, message: string) => {
	if (!condition) throw new Error(message);
};
/** Deep equality of JSON values, whatever the key order. */
const equal = (a: unknown, b: unknown): boolean => {
	if (a === b) return true;
	if (
		typeof a !== "object" ||
		typeof b !== "object" ||
		!a ||
		!b ||
		Array.isArray(a) !== Array.isArray(b)
	)
		return false;
	const keys = Object.keys(a);
	return (
		keys.length === Object.keys(b).length &&
		keys.every((key) =>
			equal(
				(a as Record<string, unknown>)[key],
				(b as Record<string, unknown>)[key],
			),
		)
	);
};
const same = (a: unknown, b: unknown) =>
	assert(
		equal(a, b),
		"Benchmark replicas did not converge to the expected data",
	);
const runtime = globalThis as {
	Bun?: { gc(force: boolean): void };
	gc?: () => void;
};
function collectGarbage() {
	if (runtime.Bun) runtime.Bun.gc(true);
	else if (runtime.gc) runtime.gc();
	else
		throw new Error(
			"Expose the garbage collector: node --expose-gc, or Chrome with --js-flags=--expose-gc",
		);
}
/** Run one delta from a replica to another, as a peer pulling what it misses. */
function exchange(from: Replica, to: Replica): number {
	const version = to.checkpoint();
	try {
		const delta = from.exportSince(version);
		to.importDelta(delta);
		return delta.bytes;
	} finally {
		version.dispose();
	}
}
type Session = {
	hub: Replica;
	peers: Replica[];
	/** The last peer leaves halfway through the session and comes back only after it. */
	late: Replica;
	dispose(): void;
};
function agedStart(participant: Participant): Session {
	const hub = create(participant, fixture(aged.items));
	const full = hub.exportFull();
	const peers = Array.from({ length: aged.peers }, (_, i) => {
		const peer = create(participant, undefined, 65537 + i);
		peer.importFull(full);
		return peer;
	});
	return {
		hub,
		peers,
		late: peers.at(-1)!,
		dispose() {
			hub.dispose();
			for (const peer of peers) peer.dispose();
		},
	};
}
/**
 * Play the aged session: every engine receives the same seeded edit script.
 * Returns the bytes exchanged; `halfway` sees the hub when the late replica leaves.
 */
function agedRun(
	{ hub, peers, late }: Session,
	halfway?: (hub: Replica) => void,
): number {
	let random = seed;
	const next = (n: number) => {
		random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
		return random % n;
	};
	let bytes = 0;
	let edit = 0;
	for (let round = 0; round < aged.rounds; round++) {
		if (round === aged.rounds / 2) halfway?.(hub);
		const active =
			round < aged.rounds / 2 ? peers : peers.filter((p) => p !== late);
		active.forEach((peer, actor) => {
			for (let i = 0; i < aged.edits; i++) {
				const roll = next(100);
				const length = peer.itemCount();
				edit++;
				if (roll < 40 && length) peer.setItemValue(next(length), edit);
				else if (roll < 65) peer.setCount(edit);
				else if (roll < 75) peer.setTitle(`title-${actor}-${edit}`);
				else if (roll < 90 || !length)
					peer.append({ value: edit, label: `item-${actor}-${edit}` });
				else peer.remove(next(length));
			}
		});
		for (const peer of active) bytes += exchange(peer, hub);
		for (const peer of active) bytes += exchange(hub, peer);
	}
	return bytes;
}

export function runSuite({ quick, filter }: SuiteOptions, log = console.error) {
	const sampleCount = quick ? 8 : 25;
	const warmupCount = quick ? 2 : 5;
	let randomState = seed;
	function shuffled<T>(values: readonly T[]): T[] {
		const result = [...values];
		for (let i = result.length - 1; i > 0; i--) {
			randomState = (Math.imul(randomState, 1664525) + 1013904223) >>> 0;
			const j = randomState % (i + 1);
			[result[i], result[j]] = [result[j]!, result[i]!];
		}
		return result;
	}
	const results: Result[] = [];
	const descriptions: Record<string, string> = {};
	function benchmark(
		scenario: string,
		description: string,
		participants: Participant[],
		{
			iterations = 1,
			states = 1,
			per = 1,
			samples = sampleCount,
			warmup = warmupCount,
		}: Shape,
		prepare: (participant: Participant) => State,
	): void {
		if (filter && !scenario.includes(filter)) return;
		descriptions[scenario] = description;
		const collected = new Map(
			participants.map((participant) => [
				participant.label,
				{ times: [] as number[], metrics: {} as Record<string, number[]> },
			]),
		);
		for (let sample = -warmup; sample < samples; sample++)
			for (const participant of shuffled(participants)) {
				collectGarbage();
				const prepared: State[] = [];
				try {
					for (let i = 0; i < states; i++) prepared.push(prepare(participant));
					collectGarbage();
					const start = performance.now();
					for (const state of prepared)
						for (let i = 0; i < iterations; i++) state.run();
					const time =
						((performance.now() - start) * 1000) / (states * iterations * per);
					for (const state of prepared) state.verify();
					if (sample >= 0) {
						const data = collected.get(participant.label)!;
						data.times.push(time);
						for (const state of prepared)
							for (const [key, value] of Object.entries(state.metrics ?? {}))
								(data.metrics[key] ??= []).push(value);
					}
				} finally {
					for (const state of prepared) state.dispose();
				}
			}
		for (const participant of participants) {
			const data = collected.get(participant.label)!;
			data.times.sort((a, b) => a - b);
			const percentile = (p: number) =>
				data.times[
					Math.min(data.times.length - 1, Math.floor(data.times.length * p))
				]!;
			const median = percentile(0.5);
			const metrics = Object.fromEntries(
				Object.entries(data.metrics).map(([key, values]) => [
					key,
					values.reduce((a, b) => a + b, 0) / values.length,
				]),
			);
			results.push({
				scenario,
				participant: participant.label,
				iterations,
				states,
				samples,
				sampleMeanUs: {
					median,
					p95: percentile(0.95),
					min: data.times[0]!,
					max: data.times.at(-1)!,
				},
				opsPerSecond: 1_000_000 / median,
				...(Object.keys(metrics).length ? { metrics } : {}),
			});
			log(`${scenario}/${participant.label}: ${median.toFixed(2)} µs/op`);
		}
	}

	for (const size of [10, 1000])
		for (const encoded of [false, true]) {
			const input = fixture(size);
			benchmark(
				`${encoded ? "create+encode" : "create"}/${size}`,
				`Create an editable ${size}-item graph${encoded ? " and export a transferable initial state" : ""}; cleanup is outside timing.`,
				encoded ? formats : engines,
				size === 1000
					? { iterations: 2, states: 2 }
					: { iterations: 20, states: 5 },
				(participant) => {
					const replicas: Replica[] = [];
					const metrics = { bytes: 0 };
					let totalBytes = 0;
					return {
						run() {
							const replica = create(participant, input);
							replicas.push(replica);
							if (encoded) totalBytes += replica.exportFull().bytes;
						},
						verify() {
							same(replicas.at(-1)!.snapshot(), input);
							if (encoded) metrics.bytes = totalBytes / replicas.length;
						},
						dispose() {
							for (const replica of replicas) replica.dispose();
						},
						...(encoded ? { metrics } : {}),
					};
				},
			);
		}
	for (const repeated of [false, true])
		benchmark(
			`export-${repeated ? "repeat" : "first"}/1000`,
			`Export a prepared 1000-item document ${repeated ? "after one untimed export, without any edit" : "for the first time"}; construction, import verification and cleanup are outside timing.`,
			formats,
			{ states: repeated ? 40 : 16 },
			(participant) => {
				const input = fixture(1000);
				const replica = create(participant, input);
				if (repeated) replica.exportFull();
				let exported: Packet;
				const metrics = { bytes: 0 };
				return {
					run() {
						exported = replica.exportFull();
						metrics.bytes = exported.bytes;
					},
					verify() {
						const receiver = create(participant, undefined, 65537);
						try {
							receiver.importFull(exported);
							same(receiver.snapshot(), input);
							same(replica.snapshot(), input);
						} finally {
							receiver.dispose();
						}
					},
					metrics,
					dispose() {
						replica.dispose();
					},
				};
			},
		);

	function read(participant: Participant): State {
		const replica = create(participant, fixture(10));
		replica.readCount();
		let sum = 0;
		return {
			run() {
				sum += replica.readCount();
			},
			verify() {
				assert(sum === 0, "Read checksum");
			},
			dispose() {
				replica.dispose();
			},
		};
	}
	benchmark(
		"read-count/10",
		"Read a cached editable nested count; initial container lookup is outside timing.",
		engines,
		{ iterations: 100_000 },
		read,
	);
	function mutate(participant: Participant, history: number): State {
		const replica = create(participant, fixture(10));
		for (let i = 1; i <= history; i++) replica.setCount(i);
		replica.readCount();
		let value = history;
		return {
			run() {
				replica.setCount(++value);
			},
			verify() {
				assert(replica.readCount() === value, "Mutation checksum");
			},
			dispose() {
				replica.dispose();
			},
		};
	}
	const mutations = { iterations: quick ? 50 : 200, states: 40 };
	for (const history of [0, 1000, 5000])
		benchmark(
			`mutate/history-${history}`,
			"One committed count update through each library's default local API; Pulsify retains its native patch without encoding. Encoding is measured separately in edit+encode.",
			engines,
			mutations,
			(participant) => mutate(participant, history),
		);
	benchmark(
		"batch-mutate/100",
		"100 count updates committed together through each library's grouping API (Yjs transact, one Loro commit, one json-joy flush); time per update. Pulsify has no transaction API and commits each write.",
		engines,
		{ iterations: 10, states: 8, per: 100 },
		(participant) => {
			const replica = create(participant, fixture(10));
			replica.readCount();
			let value = 0;
			return {
				run() {
					replica.transaction(() => {
						for (let i = 0; i < 100; i++) replica.setCount(++value);
					});
				},
				verify() {
					assert(replica.readCount() === value, "Batch checksum");
				},
				dispose() {
					replica.dispose();
				},
			};
		},
	);
	for (const batch of [1, 100])
		benchmark(
			batch === 1 ? "list-append/10" : "batch-append/100",
			batch === 1
				? "Append a new editable two-field object to the list and commit once per append (adapted from B1.8; objects replace upstream's numbers)."
				: "Append 100 editable two-field objects committed together through each library's grouping API; time per append. Pulsify commits each push.",
			engines,
			batch === 1
				? { iterations: quick ? 20 : 100, states: 10 }
				: { iterations: 5, states: 4, per: 100 },
			(participant) => {
				const replica = create(participant, fixture(10));
				let value = 10;
				const append = () =>
					replica.append({ value, label: `item-${value++}` });
				return {
					run() {
						if (batch === 1) append();
						else
							replica.transaction(() => {
								for (let i = 0; i < batch; i++) append();
							});
					},
					verify() {
						const data = replica.snapshot();
						assert(
							data.items.length === value &&
								data.items.at(-1)!.value === value - 1,
							"Append checksum",
						);
					},
					dispose() {
						replica.dispose();
					},
				};
			},
		);
	benchmark(
		"edit+encode/10",
		"Capture a version, commit one count edit, encode its incremental update; verify all encoded packets on a peer outside timing.",
		formats,
		{ iterations: quick ? 20 : 100, states: 8 },
		(participant) => {
			const a = create(participant, fixture(10));
			const b = create(participant, undefined, 65537);
			b.importFull(a.exportFull());
			const updates: Packet[] = [];
			const metrics = { bytes: 0 };
			let value = 0;
			let totalBytes = 0;
			return {
				run() {
					const version = a.checkpoint();
					try {
						a.setCount(++value);
						const update = a.exportSince(version);
						totalBytes += update.bytes;
						updates.push(update);
					} finally {
						version.dispose();
					}
				},
				verify() {
					for (const update of updates) b.importDelta(update);
					same(a.snapshot(), b.snapshot());
					metrics.bytes = totalBytes / updates.length;
				},
				metrics,
				dispose() {
					a.dispose();
					b.dispose();
				},
			};
		},
	);
	for (const size of [10, 1000])
		benchmark(
			`delta-roundtrip/${size}`,
			"Version-vector capture + edit + delta encoding + peer import + peer count read; synchronous CPU-only, without transport or acknowledgement.",
			formats,
			size === 1000
				? { iterations: quick ? 2 : 5, states: 16 }
				: { iterations: quick ? 10 : 50, states: 8 },
			(participant) => {
				const a = create(participant, fixture(size));
				const b = create(participant, undefined, 65537);
				b.importFull(a.exportFull());
				a.readCount();
				b.readCount();
				let value = 0;
				let count = 0;
				let totalBytes = 0;
				const metrics = { bytes: 0 };
				return {
					run() {
						const version = b.checkpoint();
						try {
							a.setCount(++value);
							const update = a.exportSince(version);
							totalBytes += update.bytes;
							b.importDelta(update);
							assert(b.readCount() === value, "Delta not applied");
							count++;
						} finally {
							version.dispose();
						}
					},
					verify() {
						same(a.snapshot(), b.snapshot());
						metrics.bytes = totalBytes / count;
					},
					metrics,
					dispose() {
						a.dispose();
						b.dispose();
					},
				};
			},
		);
	for (const [size, materialize] of [
		[10, true],
		[1000, false],
		[1000, true],
	] as const)
		benchmark(
			`initial-load${materialize ? "+materialize" : ""}/${size}`,
			materialize
				? "Construct an empty replica, import an initial state and materialize a detached JSON view. Export is prepared outside timing; cleanup is outside timing."
				: "Construct an empty replica and import an initial state, without reading it back: the import half of initial-load+materialize. Export, verification and cleanup are outside timing.",
			formats,
			size === 1000
				? { iterations: 2, states: 2 }
				: { iterations: 10, states: 8 },
			(participant) => {
				const input = fixture(size);
				const seed = create(participant, input);
				const full = seed.exportFull();
				const loaded: Replica[] = [];
				let last: Data | undefined;
				return {
					run() {
						const replica = create(participant, undefined, 65537);
						loaded.push(replica);
						replica.importFull(full);
						if (materialize) last = replica.snapshot();
					},
					verify() {
						same(last ?? loaded.at(-1)!.snapshot(), input);
					},
					metrics: { bytes: full.bytes },
					dispose() {
						seed.dispose();
						for (const replica of loaded) replica.dispose();
					},
				};
			},
		);
	benchmark(
		"offline-merge/100-per-peer",
		"Two initialized peers make 100 committed offline edits each; time vector capture, two-way delta encode/import and materialization. Edits are outside timing.",
		formats,
		{ states: 16 },
		(participant) => {
			const a = create(participant, fixture(10));
			const b = create(participant, undefined, 65537);
			b.importFull(a.exportFull());
			for (let i = 1; i <= 100; i++) {
				a.setCount(i);
				b.setTitle(`offline-${i}`);
			}
			let sa: Data | undefined;
			let sb: Data | undefined;
			const metrics = { bytes: 0 };
			return {
				run() {
					const va = a.checkpoint();
					const vb = b.checkpoint();
					try {
						const toA = b.exportSince(va);
						const toB = a.exportSince(vb);
						metrics.bytes = toA.bytes + toB.bytes;
						a.importDelta(toA);
						b.importDelta(toB);
						sa = a.snapshot();
						sb = b.snapshot();
					} finally {
						va.dispose();
						vb.dispose();
					}
				},
				verify() {
					same(sa, sb);
					assert(
						sa!.nested.count === 100 && sa!.title === "offline-100",
						"Offline edits lost",
					);
				},
				metrics,
				dispose() {
					a.dispose();
					b.dispose();
				},
			};
		},
	);
	for (const batched of [false, true])
		benchmark(
			`upstream-map-conflict${batched ? "-batch" : ""}/16-peers`,
			batched
				? "Same 16-peer conflict, but the receiver imports the 16 deltas in one call (Loro importBatch, one Pulsify apply, one Yjs transaction; json-joy has no batch import)."
				: "Adapted B3.1: 16 peers sharing a baseline concurrently update one map key; time importing all deltas one by one and materializing one peer. Setup/encoding and a reference merge are outside timing.",
			formats,
			{ states: 16 },
			(participant) => {
				const seed = create(participant, fixture(10));
				const full = seed.exportFull();
				const peers = Array.from({ length: 16 }, (_, i) =>
					create(participant, undefined, 65537 + i),
				);
				for (const peer of peers) peer.importFull(full);
				const base = peers[0]!.checkpoint();
				const updates: Packet[] = [];
				try {
					for (let i = 0; i < peers.length; i++) {
						peers[i]!.setCount(i + 1);
						updates.push(peers[i]!.exportSince(base));
					}
				} finally {
					base.dispose();
				}
				const reference = create(participant, undefined, 65600);
				reference.importFull(full);
				for (const update of [...updates].reverse())
					reference.importDelta(update);
				const expected = reference.snapshot();
				let observed: Data | undefined;
				return {
					run() {
						if (batched) peers[0]!.importDeltas(updates);
						else for (const update of updates) peers[0]!.importDelta(update);
						observed = peers[0]!.snapshot();
					},
					verify() {
						same(observed, expected);
						assert(
							observed!.nested.count >= 1 && observed!.nested.count <= 16,
							"Conflict resolution failed",
						);
					},
					metrics: {
						bytes: updates.reduce((sum, update) => sum + update.bytes, 0),
					},
					dispose() {
						seed.dispose();
						reference.dispose();
						for (const peer of peers) peer.dispose();
					},
				};
			},
		);

	const session = `${aged.peers}-peers`;
	// Each sample replays a whole session: fewer samples, and the suite has warmed most paths already.
	const long = { samples: quick ? 3 : 10, warmup: 1 };
	const edits = aged.peers * aged.edits * aged.rounds;
	const story = `${aged.peers} replicas of a ${aged.items}-item document edit offline in ${aged.rounds} rounds of ${aged.edits} edits each (40% item field, 25% count, 10% title, 15% append, 10% delete, from one seeded script), then merge through a ninth always-online replica after every round; the last replica leaves after round ${aged.rounds / 2}`;
	const shallow: Participant = {
		label: "loro-shallow",
		engine: "loro",
		variant: "shallow",
	};
	// The same session twice: as is, then on a document whose whole history every engine keeps.
	for (const history of [false, true]) {
		const name = history ? "aged-versioned" : "aged";
		const syncing = history ? historians : formats;
		const exporting = history ? historians : [...formats, shallow];
		const kept = history
			? " The whole history is kept: Pulsify's document is `versioned()`, json-joy keeps a patch log and syncs by patches, Loro as always; a replica loaded from the export must rebuild the document as it was halfway."
			: "";
		/** Play the session; with history, also capture the hub halfway, as a checkpoint and a view. */
		const play = (state: Session) => {
			let halfway: { version: Checkpoint; view: Data } | undefined;
			agedRun(
				state,
				history
					? (hub) =>
							(halfway = { version: hub.checkpoint(), view: hub.snapshot() })
					: undefined,
			);
			return halfway;
		};
		/** With history, check that a replica rebuilds the halfway view. */
		const rebuilds = (
			replica: Replica,
			halfway: { version: Checkpoint; view: Data } | undefined,
		) => {
			if (halfway) same(replica.snapshotAt(halfway.version), halfway.view);
		};
		benchmark(
			`${name}-session/${session}`,
			`${story}. Times the whole session, ${edits - (aged.rounds / 2) * aged.edits} edits and their merges; bytes are every delta exchanged.${kept}`,
			syncing,
			long,
			(participant) => {
				const state = agedStart(participant);
				const metrics = { bytes: 0 };
				return {
					run() {
						metrics.bytes = agedRun(state);
					},
					verify() {
						const expected = state.hub.snapshot();
						for (const peer of state.peers)
							if (peer !== state.late) same(peer.snapshot(), expected);
					},
					metrics,
					dispose: state.dispose,
				};
			},
		);
		benchmark(
			`${name}-encode/${session}`,
			`The aged document's first full export from its always-online replica, history included where the engine keeps it${history ? "" : "; loro-shallow drops Loro's history"}. The session is outside timing.${kept}`,
			exporting,
			long,
			(participant) => {
				const state = agedStart(participant);
				const halfway = play(state);
				let exported: Packet;
				const metrics = { bytes: 0, items: state.hub.itemCount() };
				return {
					run() {
						exported = state.hub.exportFull();
						metrics.bytes = exported.bytes;
					},
					verify() {
						const receiver = create(participant, undefined, 70000);
						try {
							receiver.importFull(exported);
							same(receiver.snapshot(), state.hub.snapshot());
							rebuilds(receiver, halfway);
						} finally {
							receiver.dispose();
						}
					},
					metrics,
					dispose() {
						halfway?.version.dispose();
						state.dispose();
					},
				};
			},
		);
		benchmark(
			`${name}-load+materialize/${session}`,
			`A new replica imports the aged document's full export and materializes a detached JSON view. The session and the export are outside timing.${kept}`,
			exporting,
			long,
			(participant) => {
				const state = agedStart(participant);
				const halfway = play(state);
				const full = state.hub.exportFull();
				const expected = state.hub.snapshot();
				state.dispose();
				let receiver: Replica | undefined;
				let last: Data | undefined;
				return {
					run() {
						receiver = create(participant, undefined, 70000);
						receiver.importFull(full);
						last = receiver.snapshot();
					},
					verify() {
						same(last, expected);
						rebuilds(receiver!, halfway);
					},
					metrics: { bytes: full.bytes },
					dispose() {
						halfway?.version.dispose();
						receiver?.dispose();
					},
				};
			},
		);
		benchmark(
			`${name}-catch-up/${session}`,
			`The replica that left halfway catches up: vector capture, one delta of the ${(aged.rounds / 2) * (aged.peers - 1) * aged.edits} edits it missed, import and materialization. The session is outside timing.${kept}`,
			syncing,
			long,
			(participant) => {
				const state = agedStart(participant);
				agedRun(state);
				let last: Data | undefined;
				const metrics = { bytes: 0 };
				return {
					run() {
						metrics.bytes = exchange(state.hub, state.late);
						last = state.late.snapshot();
					},
					verify() {
						same(last, state.hub.snapshot());
					},
					metrics,
					dispose: state.dispose,
				};
			},
		);
	}
	benchmark(
		`aged-versioned-checkout/${session}`,
		"A replica loaded from the full export of the aged document, whose whole history is kept, rebuilds the document as it was halfway through the session and materializes it. The session, the export and the load are outside timing.",
		historians,
		long,
		(participant) => {
			const state = agedStart(participant);
			let version: Checkpoint | undefined;
			let view: Data | undefined;
			agedRun(state, (hub) => {
				version = hub.checkpoint();
				view = hub.snapshot();
			});
			const receiver = create(participant, undefined, 70000);
			receiver.importFull(state.hub.exportFull());
			state.dispose();
			let last: Data | undefined;
			return {
				run() {
					last = receiver.snapshotAt(version!);
				},
				verify() {
					same(last, view);
				},
				dispose() {
					version!.dispose();
					receiver.dispose();
				},
			};
		},
	);
	benchmark(
		"proxy-overhead/read-count",
		"Same cached nested field, native API versus the Pulsify pipeline bypassing proxies versus the public proxy.",
		layers,
		{ iterations: 100_000 },
		read,
	);
	for (const history of [0, 1000, 5000])
		benchmark(
			`proxy-overhead/mutate-history-${history}`,
			"Native json-joy versus identical Pulsify commit/native-journal pipeline with and without proxy traps; no encoding during local writes, encoded rows are verified identical after export.",
			layers,
			mutations,
			(participant) => mutate(participant, history),
		);
	return {
		samples: sampleCount,
		warmup: warmupCount,
		descriptions,
		results,
	};
}
