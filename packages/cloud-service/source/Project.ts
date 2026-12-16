import type { CloudEnvironment, CloudEnvironmentKeys } from "pulsify-cloud";
import { ROOT_HEADERS } from "pulsify-cloud-server/cloudflare";
import {
	first,
	randomToken,
	serve,
	sha256,
	type DurableNamespace,
	type DurableState,
} from "./durable.js";
import { ingestEvents, type PolarEnv, type PolarEvent } from "./polar.js";

export type Plan = "free" | "pro";
/** Per month for messages; at any time for connections and storage. */
export const PLANS = {
	free: { connections: 100, messages: 1_000_000, bytes: 1_000_000_000 },
	pro: { connections: 1_000, messages: 5_000_000, bytes: 25_000_000_000 },
} as const satisfies Record<Plan, object>;

/** What a root tells its project: messages since its last report, its size and its sockets. */
export type RootReport = {
	root: string;
	messages: number;
	bytes: number;
	connections: number;
};
/** The answer: may the root accept uploads, and one more socket? */
export type RootStatus = { writable: boolean; connectable: boolean };
export type ProjectConfig = { tokenSecret: string; apiKey: string; plan: Plan };
type Environment = Omit<CloudEnvironment, "url">;
type EnvironmentKeys = Omit<CloudEnvironmentKeys, "url">;
const environmentKey = (id: string) => `pe_${id}_${randomToken(32)}`;
export type Dashboard = {
	project: string;
	email: string;
	plan: Plan;
	tokenSecret: string;
	apiKey: string;
	usage: { messages: number; bytes: number; connections: number };
	limits: (typeof PLANS)[Plan];
};

/** A root that has not reported for this long no longer counts its sockets. */
export const LIVE_MS = 60 * 60 * 1000;
/** How often pending messages are sent to Polar. */
const INGEST_EVERY_MS = 5 * 60 * 1000;
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
/**
 * The action a deleted project sends its roots. The gateway sets the action
 * header of everything it forwards, so no client can send this one.
 */
export const PURGE_ACTION = "purge";
/** Roots wiped per alarm: under the 50 subrequests of a free Workers invocation. */
const PURGE_BATCH = 25;
/** Gateways cache a project for a minute and may still wake a root: sweep again after. */
const SWEEP_AFTER_MS = 2 * 60 * 1000;
const PURGE_RETRY_MS = 60 * 1000;

type Row = {
	project: string;
	email: string;
	token_secret: string;
	api_key: string;
	plan: Plan;
	month: string;
	messages: number;
	bytes: number;
	pending: number;
	storage_day: string | null;
};

const SCHEMA = [
	`CREATE TABLE IF NOT EXISTS project (
 id INTEGER PRIMARY KEY CHECK(id = 1), project TEXT NOT NULL, email TEXT NOT NULL,
 token_secret TEXT NOT NULL, api_key TEXT NOT NULL, plan TEXT NOT NULL,
 month TEXT NOT NULL, messages INTEGER NOT NULL, bytes INTEGER NOT NULL,
 pending INTEGER NOT NULL, storage_day TEXT)`,
	`CREATE TABLE IF NOT EXISTS environments (
 id TEXT PRIMARY KEY, name TEXT UNIQUE NOT NULL, api_key TEXT NOT NULL,
 token_secret TEXT NOT NULL, deleted_at INTEGER) WITHOUT ROWID`,
	`CREATE TABLE IF NOT EXISTS roots (
 root TEXT PRIMARY KEY, bytes INTEGER NOT NULL, connections INTEGER NOT NULL,
 seen_at INTEGER NOT NULL) WITHOUT ROWID`,
	"CREATE INDEX IF NOT EXISTS live_roots ON roots(seen_at) WHERE connections > 0",
	"CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL) WITHOUT ROWID",
	// One row once the owner deleted the project: the alarm is wiping it.
	"CREATE TABLE IF NOT EXISTS deletion (id INTEGER PRIMARY KEY CHECK(id = 1), at INTEGER NOT NULL)",
];

const month = (now: number) => new Date(now).toISOString().slice(0, 7);
const day = (now: number) => new Date(now).toISOString().slice(0, 10);
const tokenSecret = () => randomToken(36);
const apiKey = () => `pk_${randomToken(32)}`;

/**
 * One per customer project: its secrets, its plan, its usage. Roots report to
 * it; it answers whether they may write and accept sockets, and sends Pro
 * usage to Polar.
 */
export class PulsifyProject {
	static readonly methods = [
		"create",
		"config",
		"report",
		"listRoots",
		"environments",
		"saveEnvironment",
		"rotateEnvironment",
		"deleteEnvironment",
		"environmentConfig",
		"startSession",
		"checkSession",
		"endSession",
		"dashboard",
		"rotate",
		"setPlan",
		"delete",
	] as const;

	constructor(
		private readonly state: DurableState,
		private readonly env: PolarEnv & { ROOTS: DurableNamespace },
	) {
		for (const statement of SCHEMA) state.storage.sql.exec(statement);
	}

	fetch(request: Request): Promise<Response> {
		return serve(this, PulsifyProject.methods, request);
	}

	private exec(query: string, ...bindings: unknown[]) {
		return this.state.storage.sql.exec(query, ...bindings);
	}

	private row(): Row | undefined {
		const row = first<Row>(this.exec("SELECT * FROM project"));
		if (row && row.month !== month(Date.now())) {
			this.exec(
				"UPDATE project SET month = ?, messages = 0",
				month(Date.now()),
			);
			return { ...row, month: month(Date.now()), messages: 0 };
		}
		return row;
	}

	create(project: string, email: string): void {
		this.exec(
			"INSERT OR IGNORE INTO project VALUES (1, ?, ?, ?, ?, 'free', ?, 0, 0, 0, NULL)",
			project,
			email,
			tokenSecret(),
			apiKey(),
			month(Date.now()),
		);
	}

	/** When the owner deleted the project, if they did. */
	private deletedAt(): number | undefined {
		return first<{ at: number }>(this.exec("SELECT at FROM deletion"))?.at;
	}

	config(): ProjectConfig | null {
		const row = this.deletedAt() === undefined ? this.row() : undefined;
		return row
			? { tokenSecret: row.token_secret, apiKey: row.api_key, plan: row.plan }
			: null;
	}

	environments(): Environment[] {
		const rows = this.exec(
			"SELECT id, name FROM environments WHERE deleted_at IS NULL ORDER BY name",
		).toArray() as Environment[];
		return [{ id: "production", name: "production" }, ...rows];
	}

	environmentConfig(
		id: string,
	): { apiKey: string; tokenSecret: string } | null {
		if (this.deletedAt() !== undefined) return null;
		return (
			first<{ apiKey: string; tokenSecret: string }>(
				this.exec(
					"SELECT api_key AS apiKey, token_secret AS tokenSecret FROM environments WHERE id = ? AND deleted_at IS NULL",
					id,
				),
			) ?? null
		);
	}

	/** Keep the ID independent of the display name and API key. */
	saveEnvironment(
		name: string,
		id?: string,
	): Environment | EnvironmentKeys | null {
		if (
			!this.config() ||
			name === "production" ||
			first(
				this.exec(
					"SELECT 1 FROM environments WHERE name = ? AND id <> ?",
					name,
					id ?? "",
				),
			)
		)
			return null;
		if (id !== undefined) {
			if (!this.environmentConfig(id)) return null;
			this.exec("UPDATE environments SET name = ? WHERE id = ?", name, id);
			return { id, name };
		}
		const created = randomToken(12);
		const credentials = {
			id: created,
			name,
			apiKey: environmentKey(created),
			tokenSecret: tokenSecret(),
		};
		this.exec(
			"INSERT INTO environments (id,name,api_key,token_secret) VALUES (?, ?, ?, ?)",
			created,
			name,
			credentials.apiKey,
			credentials.tokenSecret,
		);
		return credentials;
	}

	rotateEnvironment(id: string): EnvironmentKeys | null {
		if (!this.environmentConfig(id)) return null;
		const { name } = first<{ name: string }>(
			this.exec("SELECT name FROM environments WHERE id = ?", id),
		)!;
		const keys = {
			id,
			name,
			apiKey: environmentKey(id),
			tokenSecret: tokenSecret(),
		};
		this.exec(
			"UPDATE environments SET api_key = ?, token_secret = ? WHERE id = ?",
			keys.apiKey,
			keys.tokenSecret,
			id,
		);
		return keys;
	}

	async deleteEnvironment(id: string): Promise<boolean> {
		if (!this.environmentConfig(id)) return false;
		// Release the name immediately. New environments always have a fresh ID.
		this.exec(
			"UPDATE environments SET deleted_at = ?, name = ?, api_key = '', token_secret = '' WHERE id = ?",
			Date.now(),
			"deleted/" + id,
			id,
		);
		await this.state.storage.setAlarm(Date.now());
		return true;
	}

	/** Production retains its original keys. A root ID can never contain a slash. */
	listRoots(after: string, count: number, environment: string): string[] {
		if (this.deletedAt() !== undefined) return [];
		const prefix = environment ? environment + "/" : "";
		const rows = environment
			? this.exec(
					"SELECT root FROM roots WHERE root > ? AND root < ? ORDER BY root LIMIT ?",
					prefix + after,
					environment + "0",
					count,
				)
			: this.exec(
					"SELECT root FROM roots WHERE root > ? AND instr(root, '/') = 0 ORDER BY root LIMIT ?",
					after,
					count,
				);
		return rows
			.toArray()
			.map((row) => String(row["root"]).slice(prefix.length));
	}

	private liveConnections(now: number): number {
		return Number(
			first<{ live: number }>(
				this.exec(
					"SELECT COALESCE(SUM(connections), 0) AS live FROM roots WHERE connections > 0 AND seen_at > ?",
					now - LIVE_MS,
				),
			)!.live,
		);
	}

	async report(report: RootReport): Promise<RootStatus> {
		const row = this.row();
		if (!row) return { writable: false, connectable: false };
		const now = Date.now();
		if (this.deletedAt() !== undefined) {
			// A root woken during the deletion: list it, the alarm wipes it.
			this.exec(
				"INSERT OR REPLACE INTO roots VALUES (?, 0, 0, ?)",
				report.root,
				now,
			);
			return { writable: false, connectable: false };
		}
		const previous = first<{ bytes: number }>(
			this.exec("SELECT bytes FROM roots WHERE root = ?", report.root),
		);
		const bytes = row.bytes - (previous?.bytes ?? 0) + report.bytes;
		const messages = row.messages + report.messages;
		this.exec(
			"INSERT OR REPLACE INTO roots VALUES (?, ?, ?, ?)",
			report.root,
			report.bytes,
			report.connections,
			now,
		);
		// Only Pro usage is billed; Free stops at its limits instead.
		const pending = row.plan === "pro" ? row.pending + report.messages : 0;
		this.exec(
			"UPDATE project SET messages = ?, bytes = ?, pending = ?",
			messages,
			bytes,
			pending,
		);
		const alarm = await this.state.storage.getAlarm();
		if (pending && (alarm === null || alarm > now + INGEST_EVERY_MS))
			await this.state.storage.setAlarm(now + INGEST_EVERY_MS);
		const limits = PLANS[row.plan];
		return {
			writable:
				row.plan === "pro" ||
				(messages < limits.messages && bytes < limits.bytes),
			connectable: this.liveConnections(now) <= limits.connections,
		};
	}

	async startSession(): Promise<string> {
		const secret = randomToken();
		const now = Date.now();
		this.exec("DELETE FROM sessions WHERE expires_at < ?", now);
		this.exec(
			"INSERT INTO sessions VALUES (?, ?)",
			await sha256(secret),
			now + SESSION_MS,
		);
		return secret;
	}

	async checkSession(secret: string): Promise<boolean> {
		return !!first(
			this.exec(
				"SELECT 1 FROM sessions WHERE hash = ? AND expires_at > ?",
				await sha256(secret),
				Date.now(),
			),
		);
	}

	async endSession(secret: string): Promise<void> {
		this.exec("DELETE FROM sessions WHERE hash = ?", await sha256(secret));
	}

	dashboard(): Dashboard | null {
		const row = this.row();
		if (!row) return null;
		return {
			project: row.project,
			email: row.email,
			plan: row.plan,
			tokenSecret: row.token_secret,
			apiKey: row.api_key,
			usage: {
				messages: row.messages,
				bytes: row.bytes,
				connections: this.liveConnections(Date.now()),
			},
			limits: PLANS[row.plan],
		};
	}

	/** A new secret replaces the old one at once; gateways pick it up within a minute. */
	rotate(secret: "token" | "api"): Dashboard | null {
		if (secret === "token")
			this.exec("UPDATE project SET token_secret = ?", tokenSecret());
		else this.exec("UPDATE project SET api_key = ?", apiKey());
		return this.dashboard();
	}

	async setPlan(plan: Plan): Promise<void> {
		const row = this.row();
		if (!row || row.plan === plan || this.deletedAt() !== undefined) return;
		// Bill what was used on Pro before leaving it.
		if (row.plan === "pro") await this.alarm();
		this.exec(
			"UPDATE project SET plan = ?, pending = 0, storage_day = NULL",
			plan,
		);
		// Pro: send today's storage now, then once a day.
		if (plan === "pro") await this.state.storage.setAlarm(Date.now());
	}

	/**
	 * The owner deletes the project: it stops answering at once, and the alarm
	 * wipes its roots, then itself. Returns the owner's address, or null while
	 * a subscription is active.
	 */
	async delete(): Promise<string | null> {
		const row = this.row();
		// ponytail: a cancelled subscription stays Pro until its period ends; revoke it in Polar to delete sooner.
		if (!row || row.plan === "pro") return null;
		this.exec("INSERT OR IGNORE INTO deletion VALUES (1, ?)", Date.now());
		this.exec("DELETE FROM sessions");
		await this.state.storage.setAlarm(Date.now());
		return row.email;
	}

	/** Remove one bounded batch from a project or a single environment. */
	private async purgeBatch(
		project: string,
		environment?: string,
	): Promise<number | undefined> {
		let failed = false;
		const roots = (
			environment
				? this.exec(
						"SELECT root FROM roots WHERE root > ? AND root < ? LIMIT ?",
						environment + "/",
						environment + "0",
						PURGE_BATCH,
					)
				: this.exec("SELECT root FROM roots LIMIT ?", PURGE_BATCH)
		).toArray();
		for (const { root } of roots) {
			const response = await this.env.ROOTS.get(
				this.env.ROOTS.idFromName(`${project}/${root}`),
			)
				.fetch(
					new Request("https://object/purge", {
						method: "POST",
						headers: { [ROOT_HEADERS.action]: PURGE_ACTION },
					}),
				)
				.catch(() => undefined);
			if (response?.ok) {
				this.exec(
					"UPDATE project SET bytes = bytes - COALESCE((SELECT bytes FROM roots WHERE root = ?), 0)",
					root,
				);
				this.exec("DELETE FROM roots WHERE root = ?", root);
			} else failed = true;
		}
		if (failed) return Date.now() + PURGE_RETRY_MS;
		return roots.length === PURGE_BATCH ? Date.now() : undefined;
	}

	private async purge(project: string, deletedAt: number): Promise<void> {
		const retry = await this.purgeBatch(project);
		const now = Date.now();
		if (retry !== undefined || first(this.exec("SELECT 1 FROM roots LIMIT 1")))
			await this.state.storage.setAlarm(retry ?? now);
		else if (now < deletedAt + SWEEP_AFTER_MS)
			await this.state.storage.setAlarm(deletedAt + SWEEP_AFTER_MS);
		else {
			// Rows, not deleteAll: this object must still answer a late report.
			for (const table of [
				"project",
				"roots",
				"sessions",
				"environments",
				"deletion",
			])
				this.exec(`DELETE FROM ${table}`);
			await this.state.storage.deleteAlarm();
		}
	}

	/** Revoked environments share the project's alarm with billing. */
	private async purgeEnvironment(project: string): Promise<number | undefined> {
		// Do not make a second deletion wait for the first one's final sweep.
		const env = first<{ id: string; at: number }>(
			this
				.exec(`SELECT id, deleted_at AS at FROM environments WHERE deleted_at IS NOT NULL
 ORDER BY EXISTS (SELECT 1 FROM roots WHERE root > id || '/' AND root < id || '0') DESC, deleted_at LIMIT 1`),
		);
		if (!env) return;
		const retry = await this.purgeBatch(project, env.id);
		if (retry !== undefined) return retry;
		// Sweep once more for requests that were in flight when the keys were revoked.
		if (Date.now() < env.at + SWEEP_AFTER_MS) {
			const next = first<{ at: number }>(
				this.exec(
					"SELECT MIN(deleted_at) AS at FROM environments WHERE deleted_at IS NOT NULL",
				),
			)!;
			const more = first(
				this.exec(
					`SELECT 1 FROM environments WHERE deleted_at IS NOT NULL AND EXISTS (SELECT 1 FROM roots WHERE root > id || '/' AND root < id || '0') LIMIT 1`,
				),
			);
			return more ? Date.now() : next.at + SWEEP_AFTER_MS;
		}
		this.exec("DELETE FROM environments WHERE id = ?", env.id);
		return Date.now();
	}

	/** Purge revoked environments and, on Pro, send pending usage to Polar. */
	async alarm(): Promise<void> {
		const project = this.row()?.project;
		if (!project) return;
		const deletedAt = this.deletedAt();
		if (deletedAt !== undefined) return this.purge(project, deletedAt);
		const cleanup = await this.purgeEnvironment(project);
		// Purging a batch may have reduced the billable storage.
		const row = this.row();
		if (!row || this.deletedAt() !== undefined) return;
		if (row.plan !== "pro") {
			if (cleanup !== undefined) await this.state.storage.setAlarm(cleanup);
			return;
		}
		const now = Date.now();
		const events: PolarEvent[] = [];
		if (row.pending)
			events.push({
				name: "cloud.messages",
				external_customer_id: row.project,
				metadata: { count: row.pending },
			});
		if (row.storage_day !== day(now))
			events.push({
				name: "cloud.storage",
				external_customer_id: row.project,
				metadata: { gb_days: row.bytes / 1e9 },
				external_id: `${row.project}:storage:${day(now)}`,
			});
		if (events.length) {
			// ponytail: a lost response re-sends the messages once; external IDs if that matters.
			await ingestEvents(this.env, events); // throws: the runtime retries the alarm
			// Reports may have arrived while Polar answered.
			this.exec(
				"UPDATE project SET pending = pending - ?, storage_day = ?",
				row.pending,
				day(now),
			);
		}
		const midnight = Date.parse(`${day(now)}T00:00:00Z`) + 86_400_000;
		const pending = first<{ pending: number }>(
			this.exec("SELECT pending FROM project"),
		)!.pending;
		await this.state.storage.setAlarm(
			Math.min(
				cleanup ?? midnight,
				pending ? now + INGEST_EVERY_MS : midnight,
				midnight,
			),
		);
	}
}
