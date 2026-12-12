import type { CoreModel } from "../core/model.js";
import type { CoreOperation } from "../core/operations.js";
import type { Connection } from "../connection/Connection.js";
import type { ConnectPulseResolvers } from "../connection/connectPulse.js";
import type { PulsePatchRow } from "../connection/PulsePatch.js";
import type { PulseVersionVector } from "../connection/PulseVersionVector.js";
import type { SynchronizationStatus } from "../connection/SynchronizationStatus.js";
import type { PatchLog } from "../protocol/PatchLog.js";
import type { PresenceHub } from "../presence/presence.js";
import type { Pulse } from "./Pulse.js";
import type { PulseChangeListener } from "./pulseChanges.js";
import type { AnyPulseDefinition } from "./PulseDefinition.js";
import type { PulseOptions } from "./PulseOptions.js";
import type { SubPulseTracker } from "./subPulses.js";

export const PulseMetaSymbol: unique symbol = Symbol("PulseMeta");
export type PulseMeta = {
	readonly id: string;
	readonly definition: AnyPulseDefinition;
	readonly model: CoreModel;
	readonly log: PatchLog;
	readonly options: PulseOptions;
	pulse: Pulse<any>;
	status: SynchronizationStatus;
	statusListeners: Set<(status: SynchronizationStatus) => void>;
	destroyed: boolean;
	deleted?: boolean;
	deletion?: Promise<void>;
	loaded: boolean;
	lastError: Error | undefined;
	connections: Connection[];
	connecting: ConnectPulseResolvers<Pulse<any>> | undefined;
	cancelConnection: ((error: Error) => void) | undefined;
	listeners: Set<() => void>;
	changeListeners: Set<PulseChangeListener>;
	rowListeners: Set<() => void>;
	/** The presence channels of this pulse, once `joinPresence` was called. */
	presence: PresenceHub | undefined;
	/** Tracks referenced sub-pulses for live loading and `ref.pulse` reactivity. */
	subPulses?: SubPulseTracker;
	mutate(ops: CoreOperation[]): void;
	/** Bring the document to the definition's latest version, if it is behind. */
	migrate(): void;
	/** Drop what was computed for a restore that is not written after all. */
	forgetRestore(version: PulseVersionVector): void;
	applyRows(rows: PulsePatchRow[], owned?: boolean): void;
	applyState(bytes: Uint8Array): void;
	/**
	 * An endpoint said these actors belong to another account: stop writing
	 * under the pulse's actor if it is one of them.
	 */
	disownActors(actors: readonly number[]): void;
	report(error: Error): void;
};
export function getPulseMeta(pulse: Pulse<any>): PulseMeta {
	return pulse[PulseMetaSymbol];
}
