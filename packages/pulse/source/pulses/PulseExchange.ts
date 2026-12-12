import { vectorCovers } from "../connection/PulseVersionVector.js";
import { encodeStateUpdates } from "../protocol/stateExchange.js";
import {
	createEncoder,
	writeFloat64,
	writeVarUint,
	writeVarString,
	toUint8Array,
} from "@gin-quin/codec";
import type { Pulse } from "./Pulse.js";
import { getPulseMeta, type PulseMeta } from "./PulseMeta.js";
import type { PulsePatchRow } from "../connection/PulsePatch.js";
import type { PulseVersionVector } from "../connection/PulseVersionVector.js";
import {
	encodeMessage,
	decodeMessage,
	type PulseMessage,
} from "../connection/PulseMessage.js";
import { MAX_LOG_BYTES, nativePatchOf } from "../protocol/PatchLog.js";
import {
	encodeOwnedRun,
	writeRunHeader,
	sameRunDependencies,
	runOperationSize,
	uintSize,
	utf8Length,
	type ScalarColumn,
} from "../protocol/scalarRuns.js";
import { chunkRows } from "../protocol/chunkRows.js";
import {
	MAX_FRAME_BYTES,
	MAX_MESSAGE_ROWS,
	MAX_SCHEMA_NODES,
	MAX_VECTOR_ENTRIES,
	MAX_PATCH_BYTES,
} from "../protocol/limits.js";
import { PulseError } from "../protocol/errors.js";
import {
	BATCH_VERSION,
	decodeBatchMessage,
	encodeBatchFrames,
	encodeBatchMessage,
} from "../protocol/batchCodec.js";
import {
	COMPACT_VERSION,
	COMPACT_V5_VERSION,
	decodeCompactSet,
	encodeCompactSet,
} from "../protocol/compactSet.js";
import {
	encodeStateV7Frames,
	STATE_V7_VERSION,
} from "../protocol/stateCodec.js";
import { OPERATIONS_VERSION } from "../protocol/versions.js";
export const SUPPORTED_PROTOCOL_VERSIONS = [1, 2, 3, 4, 5, 6, 7] as const;
export type PulseExchangeOptions = {
	/** 4 to 7 are for a peer pulse of the same document; relays and stores stop at 3. */
	peerVersion?: 1 | 2 | 3 | 4 | 5 | 6 | 7;
	/** Exact operations for durable storage or history backfill. */
	mode?: "auto" | "history";
	kind?: 3 | 4;
	requestId?: number;
};
/** Explicit peer capability selects exact, grouped, state or compact transport. */
export function exportPulseUpdates(
	pulse: Pulse<any>,
	vv: PulseVersionVector,
	options: PulseExchangeOptions = {},
): Uint8Array[] {
	return encodePulseUpdates(getPulseMeta(pulse), vv, options);
}
export function applyPulseUpdates(
	pulse: Pulse<any>,
	frames: readonly Uint8Array[],
): void {
	const meta = getPulseMeta(pulse);
	if (meta.destroyed)
		throw new PulseError("CLOSED", "Pulse has been destroyed");
	for (const bytes of frames) {
		if (bytes[0] === STATE_V7_VERSION && bytes[1] === OPERATIONS_VERSION) {
			meta.applyState(bytes);
			continue;
		}
		const batch = bytes[0] === BATCH_VERSION && bytes[1] === OPERATIONS_VERSION;
		const message =
			(bytes[0] === COMPACT_VERSION || bytes[0] === COMPACT_V5_VERSION) &&
			bytes[1] === OPERATIONS_VERSION
				? decodeCompactSet(bytes, meta.model)
				: batch
					? decodeBatchMessage(bytes)
					: decodeMessage(bytes);
		if (message.docId !== meta.id || !("rows" in message))
			throw new PulseError("INVALID_MESSAGE", "Expected document update");
		meta.applyRows(message.rows, batch);
	}
}
export function encodePulseUpdates(
	meta: PulseMeta,
	vv: PulseVersionVector,
	options: PulseExchangeOptions = {},
): Uint8Array[] {
	if (meta.destroyed)
		throw new PulseError("CLOSED", "Pulse has been destroyed");
	if (options.kind !== undefined && options.kind !== 3 && options.kind !== 4)
		throw new TypeError("Invalid update kind");
	if (
		options.requestId !== undefined &&
		(!Number.isSafeInteger(options.requestId) || options.requestId < 0)
	)
		throw new TypeError("Invalid request ID");
	if (
		options.peerVersion !== undefined &&
		!SUPPORTED_PROTOCOL_VERSIONS.includes(options.peerVersion)
	)
		throw new TypeError("Invalid peer protocol version");
	if (
		options.mode !== undefined &&
		options.mode !== "auto" &&
		options.mode !== "history"
	)
		throw new TypeError("Invalid exchange mode");
	// Envelope 7: full state on vv = [], smart selection (5 / 6 / 7 / 3) on incremental.
	if (
		options.peerVersion === STATE_V7_VERSION &&
		options.mode !== "history" &&
		(options.kind ?? 4) === 4
	) {
		const updateMsg = {
			kind: 4 as const,
			docId: meta.id,
			requestId: options.requestId ?? 0,
			vv: meta.log.vector,
			rows: [] as PulsePatchRow[],
		};
		if (vectorCovers(vv, updateMsg.vv)) return [encodeBatchMessage(updateMsg)];
		if (!vv.length) {
			if (!meta.model.root) return [encodeBatchMessage(updateMsg)];
			if (!meta.log.hasStateCoverage && !meta.log.borrowStates().length) {
				const rows = meta.log.borrowMissing([], true);
				if (rows.length === 1)
					return [encodeMessage({ ...updateMsg, rows }, { peerVersion: 2 })];
			}
			return encodeStateV7Frames(meta.model, meta.log, []);
		}
		if (meta.log.needsStateSince(vv))
			return encodeStateV7Frames(meta.model, meta.log, vv);
		const available = meta.log.borrowMissing(vv, true);
		if (
			!meta.log.borrowStates().length &&
			(available.length === 1 || available.length === 2)
		) {
			const compact = encodeCompactSet(
				updateMsg,
				available,
				vv,
				meta.model,
				true,
			);
			if (compact) return [compact];
		}
		if (meta.model.compiled?.root.versioned)
			return encodeStateUpdates(meta.log, vv, updateMsg, meta, 6);
		if (!meta.log.borrowStates().length && available.length <= 3)
			return encodeBatchFrames({ ...updateMsg, rows: available });
		return encodeStateV7Frames(meta.model, meta.log, vv);
	}
	// Exact rows only exist in envelopes 1, 2, and 6.
	const exact = Math.min(options.peerVersion ?? 1, 2) as 1 | 2;
	if (
		(options.peerVersion ?? 1) >= 3 &&
		options.mode !== "history" &&
		(options.kind ?? 4) === 4
	)
		return encodeStateUpdates(
			meta.log,
			vv,
			{
				kind: 4,
				docId: meta.id,
				requestId: options.requestId ?? 0,
				vv: meta.log.vector,
				rows: [],
			},
			meta,
			(options.peerVersion ?? 1) >= 6
				? 6
				: options.peerVersion === COMPACT_V5_VERSION
					? 5
					: options.peerVersion === COMPACT_VERSION
						? 4
						: 0,
		);
	const rows = meta.log.borrowMissing(vv),
		message = {
			kind: options.kind ?? 4,
			docId: meta.id,
			requestId: options.requestId ?? 0,
			vv: meta.log.vector,
			rows,
		} as Extract<PulseMessage, { kind: 3 | 4 }>;
	if ((options.peerVersion ?? 1) >= 6) return encodeBatchFrames(message);
	if (exact === 2) {
		const grouped = encodeNativeRun(meta, message) ?? encodeOwnedRun(message);
		if (grouped) return [grouped];
	}
	return chunkRows(rows).map((chunk, i) =>
		encodeMessage(
			{ ...message, requestId: message.requestId + i, rows: chunk },
			{ peerVersion: exact },
		),
	);
}
function encodeNativeRun(
	meta: PulseMeta,
	message: Extract<PulseMessage, { kind: 3 | 4 }>,
): Uint8Array<ArrayBuffer> | undefined {
	const rows = message.rows;
	if (rows.length < 2 || rows.length > MAX_MESSAGE_ROWS) return;
	const first = nativePatchOf(rows[0]!);
	if (!first) return;
	const column = meta.model.scalarColumn(first.target, first.field);
	if (!column || first.schema !== meta.model.schemaId) return;
	const run: ScalarColumn = {
		sid: first.sid,
		clock: first.clock,
		count: rows.length,
		lamport: first.lamport,
		schema: first.schema,
		target: first.target,
		field: first.field,
		layout: column.id + 2,
		external: rows[0]!.dependencies.filter(([sid]) => sid !== first.sid),
	};
	if (
		run.external.length + 1 > MAX_VECTOR_ENTRIES ||
		16 +
			message.vv.length * 3 +
			rows.length * (7 + 3 * (run.external.length + 1)) >
			MAX_SCHEMA_NODES
	)
		return;
	const e = createEncoder(Math.min(MAX_FRAME_BYTES, 256 + rows.length * 16));
	writeRunHeader(e, message, run);
	let expandedBytes = 0;
	const fixedOpBytes = runOperationSize(run, 0, 0) - uintSize(run.lamport) - 1;
	for (let i = 0; i < rows.length; i++) {
		const row = rows[i]!,
			patch = nativePatchOf(row);
		if (
			!patch ||
			row.span !== 1 ||
			patch.sid !== run.sid ||
			patch.clock !== run.clock + i ||
			patch.lamport !== run.lamport + i ||
			patch.schema !== run.schema ||
			patch.target !== run.target ||
			patch.field !== run.field ||
			!sameRunDependencies(row, run, i)
		)
			return;
		const textBytes =
			column.kind === "string" ? utf8Length(patch.value as string) : 0;
		const dataLength =
			column.kind === "float64" ? 8 : uintSize(textBytes) + textBytes;
		const opBytes =
			fixedOpBytes +
			uintSize(run.lamport + i) +
			uintSize(dataLength) +
			dataLength;
		if (opBytes > MAX_PATCH_BYTES)
			throw new PulseError("LIMIT_EXCEEDED", "Patch payload exceeds 1 MiB");
		expandedBytes +=
			opBytes +
			(run.external.length + (run.clock + i > 1 ? 1 : 0)) * 16 +
			message.docId.length * 2 +
			40;
		if (expandedBytes + e.pos > MAX_LOG_BYTES)
			throw new PulseError("LIMIT_EXCEEDED", "Expanded history limit exceeded");
		if (column.kind === "float64") {
			writeVarUint(e, 8);
			writeFloat64(e, patch.value as number);
		} else {
			writeVarUint(e, dataLength);
			writeVarString(e, patch.value as string);
		}
		if (e.pos > MAX_FRAME_BYTES) return;
	}
	if (expandedBytes + e.pos > MAX_LOG_BYTES)
		throw new PulseError("LIMIT_EXCEEDED", "Expanded history limit exceeded");
	const bytes = toUint8Array(e);
	// Run decoder also checks expanded envelope/history bounds. The sender uses
	// the same structural limits without reading or materializing a document.
	return bytes;
}

/** State coverage and the independently retained exact operation prefixes. */
export function getPulseVersions(pulse: Pulse<any>): {
	state: PulseVersionVector;
	history: PulseVersionVector;
} {
	const log = getPulseMeta(pulse).log;
	return { state: log.vector, history: log.historyVector };
}
/** Recover omitted operations from connected full-history peers. */
export async function recoverPulseHistory(pulse: Pulse<any>): Promise<void> {
	const meta = getPulseMeta(pulse),
		target = meta.log.vector;
	if (meta.destroyed)
		throw new PulseError("CLOSED", "Pulse has been destroyed");
	let cause: unknown;
	for (const connection of meta.connections) {
		if (vectorCovers(meta.log.historyVector, target)) return;
		try {
			await connection.fetchHistory();
		} catch (error) {
			cause = error;
		}
	}
	if (!vectorCovers(meta.log.historyVector, target))
		throw new PulseError(
			"HISTORY_UNAVAILABLE",
			"Connected peers did not provide the requested exact history",
			{ cause },
		);
}
