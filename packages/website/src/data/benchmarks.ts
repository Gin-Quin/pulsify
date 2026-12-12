import type { JSX } from "solid-js";

export interface TimingResult {
	name: string;
	runtime?: string;
	scenario?: string;
	participant?: string;
	sampleMeanUs: { median: number };
	metrics?: Record<string, number>;
}

export interface TimingRun {
	path: string;
	generatedAt: string;
	/** The runtime shown first; every result also names its own. */
	defaultRuntime: string;
	environment: {
		cpu: string;
		/** Runtime id to its version, such as chrome: "Chrome Headless 156.0.8078.4". */
		runtimes: Record<string, string>;
		jsonJoy: string;
		yjs?: string;
		loro?: string;
	};
	parameters: { samples: number; warmup: number };
	results: TimingResult[];
}

export interface DatabaseSummary {
	errors: number;
	throughput_per_sec: number;
	service: Record<"p50_ms" | "p99_ms", number>;
}

export interface DatabaseRun {
	engine: string;
	/** Cores online on the server: the clients and the database share them. */
	cores: number;
	/** Edits in the history of the document the clients work on. */
	edits: number;
	/** strict: flushed to disk before the acknowledgement. relaxed: acknowledged first. */
	durability: string;
	cells: { scenario: string; clients: number; summary: DatabaseSummary }[];
}

export interface DatabaseCampaign {
	runs: DatabaseRun[];
	/** Per engine: its data directory after the last cell, and the payload it holds. */
	sizes: Record<string, { bytes: number; storedBytes: number }>;
}

export interface ComparisonColumn {
	id: string;
	label: string;
	detail?: string;
	/** Shown in an info bubble next to the label: what biases this column. */
	help?: string;
}

export interface ComparisonValue {
	value?: number;
	detail?: JSX.Element;
	missing?: string;
	/** The cell had errors: shown as a fail icon whose tooltip is this text. */
	failed?: string;
}

export interface ComparisonRow {
	id: string;
	label: string;
	detail?: string;
	/** Shown in an info bubble next to the label. */
	help?: string;
	values: Record<string, ComparisonValue>;
}

/** Rank the original values, before display rounding. Equal scores share a rank. */
export function rankScore(
	value: number | undefined,
	values: (number | undefined)[],
	direction: "lower" | "higher" = "lower",
): "best" | "worst" | undefined {
	const finite = values.filter(
		(v): v is number => v !== undefined && Number.isFinite(v),
	);
	if (value === undefined || !Number.isFinite(value) || finite.length < 2)
		return;
	const min = Math.min(...finite);
	const max = Math.max(...finite);
	if (min === max) return;
	if (value === (direction === "lower" ? min : max)) return "best";
	if (value === (direction === "lower" ? max : min)) return "worst";
}

export function formatScore(value: number): string {
	return value.toLocaleString("en-US", {
		minimumFractionDigits: 2,
		maximumFractionDigits: value !== 0 && Math.abs(value) < 0.1 ? 4 : 2,
	});
}

export const formatCount = (value: number) =>
	value.toLocaleString("en-US", { maximumFractionDigits: 0 });

export const engineNames: Record<string, string> = {
	pulsify: "Pulsify",
	"json-joy": "json-joy",
	"yjs-v2": "Yjs V2",
	loro: "Loro",
	"yjs-v1": "Yjs V1",
	postgres: "PostgreSQL",
	sqlite: "SQLite",
	alloydb: "AlloyDB Omni",
	orioledb: "OrioleDB",
	"pgrust-row": "pgrust row",
	"pgrust-columnar": "pgrust columnar",
	rocksdb: "RocksDB",
	"rocksdb-mutex": "RocksDB · mutex",
	leveldb: "LevelDB",
	lmdb: "LMDB",
};

export const runtimeNames: Record<string, string> = {
	chrome: "Chrome",
	node: "Node",
	bun: "Bun",
};

export const scenarioNames: Record<string, string> = {
	create: "Create document",
	"create+encode": "Create + encode",
	"export-first": "First export",
	"export-repeat": "Repeated export",
	"read-count": "Read cached field",
	mutate: "Commit scalar edit",
	"batch-mutate": "Batched scalar edits",
	"list-append": "Append editable object",
	"batch-append": "Batched appends",
	"edit+encode": "Edit + encode",
	"delta-roundtrip": "Incremental round trip",
	"initial-load": "Load only",
	"initial-load+materialize": "Load + materialize",
	"offline-merge": "Two-peer offline merge",
	"upstream-map-conflict": "Concurrent map conflict",
	"upstream-map-conflict-batch": "Concurrent map conflict, batch import",
	"aged-session": "Long merge-heavy session",
	"aged-encode": "Export an aged document",
	"aged-load+materialize": "Open an aged document",
	"aged-catch-up": "Catch up after an absence",
	"aged-versioned-session": "Long session, full history",
	"aged-versioned-encode": "Export with full history",
	"aged-versioned-load+materialize": "Open with full history",
	"aged-versioned-catch-up": "Catch up, full history",
	"aged-versioned-checkout": "Rebuild a past version",
	write_full: "Write full document",
	read_full: "Read full history",
	write_patch: "Append patch",
	compact: "Lossless compaction",
	read_delta: "Read from version vector",
	mixed: "Mixed workload",
};

/** Plain-language help for the scenarios whose name does not speak for itself. */
export const scenarioHelp: Record<string, string> = {
	"create+encode":
		"Creates the document, then serializes its whole state to bytes, ready to send to another peer.",
	"export-first":
		"Serializes an existing document to bytes for the first time, with nothing cached.",
	"export-repeat":
		"Serializes the same document again without any edit in between. Shows whether an engine reuses its previous encoding.",
	"read-count":
		"Reads one nested number through each library’s API. At a few nanoseconds per read, the differences are mostly noise.",
	mutate:
		"Changes one number and commits it locally, on a document that already carries this many edits in its history. Nothing is encoded or sent.",
	"batch-mutate":
		"100 number changes committed together, with each library’s grouping API (Yjs transact, one Loro commit). Time per change. Pulsify has no transaction API: each write is its own commit.",
	"batch-append":
		"100 editable objects appended and committed together, with each library’s grouping API. Time per append. Pulsify commits each push.",
	"edit+encode":
		"Commits one edit, then encodes only that change as an update to send to other peers.",
	"delta-roundtrip":
		"One edit travels to a second peer: encode the change, import it on the other side and read the new value. In memory, without a network.",
	"initial-load":
		"A new peer imports a full document without reading it back. Compare with load + materialize to see what turning it into JSON costs.",
	"initial-load+materialize":
		"A new peer imports a full document and turns it into a plain JSON value. This is what opening a document costs.",
	"offline-merge":
		"Two peers each make 100 edits while disconnected, then exchange their changes and merge them.",
	"upstream-map-conflict":
		"16 peers change the same key at the same time. One peer imports all 16 updates one by one and resolves the conflict.",
	"upstream-map-conflict-batch":
		"The same conflict, but the 16 updates are imported in one call (Loro importBatch). json-joy has no batch import.",
	"aged-session":
		"8 peers edit a 100-item document offline in 20 rounds of 50 edits each, and merge through a ninth peer after every round: 7,500 edits in total. Times the whole session; bytes are everything exchanged.",
	"aged-encode":
		"Exports the document after that session, history included where the engine keeps it. This is what a new peer downloads. The Loro cell also shows a shallow snapshot, without history.",
	"aged-load+materialize":
		"A new peer imports the aged document and turns it into a plain JSON value.",
	"aged-catch-up":
		"A peer that left halfway through the session comes back: it receives the 3,500 edits it missed in one update, imports them and reads the document.",
	"aged-versioned-session":
		"The same 7,500-edit session, on a document where every engine keeps its whole history and can show any past version: a versioned() Pulsify document, a json-joy patch log, Loro. Yjs cannot rebuild an arbitrary past version and is absent.",
	"aged-versioned-encode":
		"Exports that document with its whole history. This is what a new peer downloads to browse past versions.",
	"aged-versioned-load+materialize":
		"A new peer imports the document with its whole history and turns it into a plain JSON value.",
	"aged-versioned-catch-up":
		"The peer that left halfway comes back and receives the 3,500 edits it missed, with their history.",
	"aged-versioned-checkout":
		"From the loaded document, rebuilds the document as it was halfway through the session.",
	compact:
		"Rewrites a document’s stored history into fewer segments, without losing any edit. On a single document nearly every attempt finds the work already done, so this row mostly times that check.",
	read_delta:
		"Reads only the edits a client is missing, given the versions it already has.",
	mixed:
		"45% patch appends, 25% reads from a version vector, 10% full writes, 10% full reads and 10% compactions.",
};

const sizeDetails: Record<string, string> = {
	"100-per-peer": "100 offline edits per peer",
	"16-peers": "16 concurrent peers",
	"8-peers": "8 peers, 7,500 edits",
};

export function scenarioLabel(scenario: string) {
	const [name, size] = scenario.split("/");
	return {
		label: scenarioNames[name] ?? name,
		detail: size.startsWith("history-")
			? `${formatCount(Number(size.slice(8)))} prior edits`
			: name.startsWith("batch-")
				? `${size} per commit · time per edit`
				: (sizeDetails[size] ?? `${formatCount(Number(size))} editable items`),
		help: scenarioHelp[name],
	};
}
