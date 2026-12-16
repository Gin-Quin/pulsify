import { createSignal, createMemo, For, Match, Show, Switch } from "solid-js";
import { Icon } from "./Icon";
import type { Field, Inspection, Revision } from "./engine";
import { asJSON, inspect, message } from "./client";
export type Tab = "Document" | "Schema" | "History" | "Migrations";
const flatten = (fields: Field[]): Field[] =>
	fields.flatMap((f) => [f, ...flatten(f.children ?? [])]);
const label = (field: Field) => field.path.join(".");
const bytes = (count: number) =>
	count < 1024 ? count + " B" : (count / 1024).toFixed(1) + " KB";
function SchemaArt() {
	return (
		<svg class="art" viewBox="0 0 124 90" fill="none" aria-hidden="true">
			<defs>
				<linearGradient id="glass" x2="0.9" y2="0.6">
					<stop stop-color="#1bceb8" stop-opacity=".85" />
					<stop offset="1" stop-color="#087380" stop-opacity=".26" />
				</linearGradient>
				<pattern id="grid" width="9" height="9" patternUnits="userSpaceOnUse">
					<circle cx="4" cy="4" r=".7" fill="#42ebde" opacity=".38" />
				</pattern>
			</defs>
			<rect width="124" height="90" fill="url(#grid)" />
			<g stroke-linejoin="round" stroke-width="1.2">
				<path d="M66 41 103 58 66 77 29 58Z" stroke="#1b94ad" fill="#0c374a" />
				<path d="M66 29 103 46 66 65 29 46Z" stroke="#22d2c8" fill="#105055" />
				<path
					d="M66 16 103 33 66 52 29 33Z"
					stroke="#60ffdf"
					fill="url(#glass)"
				/>
				<path
					d="m51 33 13-6m4 12 13-6"
					stroke="#c6fff7"
					stroke-width="2.4"
					stroke-linecap="round"
				/>
			</g>
		</svg>
	);
}
function Value(props: { field: Field }) {
	const f = () => props.field;
	return (
		<Show
			when={f().children}
			fallback={
				<span class="literal" data-type={typeof f().value}>
					{asJSON(f().value)}
				</span>
			}
		>
			{(children) => (
				<span class="summary">
					{Array.isArray(f().value)
						? "[ " + children().length + " items ]"
						: "{ " + children().length + " fields }"}
				</span>
			)}
		</Show>
	);
}
export function Document(props: {
	view: Inspection;
	write: boolean;
	edit: (field: Field) => void;
	migrate: () => void;
	import: () => void;
	copyJSON: () => void;
}) {
	const v = props.view;
	const [tab, setTab] = createSignal<Tab>("Document");
	const [json, setJSON] = createSignal(false);
	const [filter, setFilter] = createSignal("");
	const [mode, setMode] = createSignal("All fields");
	const [schema, setSchema] = createSignal(v.version);
	const [folded, setFolded] = createSignal<string[]>([]);
	const [history, setHistory] = createSignal<Revision[]>([]);
	const [total, setTotal] = createSignal(0);
	const [selected, setSelected] = createSignal<string[]>([]);
	const [issue, setIssue] = createSignal("");
	const [loading, setLoading] = createSignal(false);
	const fields = flatten(v.fields ?? []);
	const groups = fields.filter((f) => f.children).map((f) => asJSON(f.path));
	const tracked = fields.filter((f) => f.tracked);
	const pending = v.latest - v.version;
	const match = (f: Field) =>
		!filter() ||
		[label(f), f.type, f.children ? "" : asJSON(f.value)].some((s) =>
			s.toLowerCase().includes(filter().toLowerCase()),
		);
	const visible = createMemo(() =>
		fields.filter((f) => {
			const modeMatches =
				mode() === "All fields" ||
				(mode() === "Versioned" ? f.tracked : !f.tracked);
			if (!modeMatches || !match(f)) return false;
			return (
				!!filter() ||
				mode() !== "All fields" ||
				!f.path.some((_, i) => folded().includes(asJSON(f.path.slice(0, i))))
			);
		}),
	);
	const toggle = (key: string) =>
		setFolded((prev) =>
			prev.includes(key) ? prev.filter((t) => t !== key) : [...prev, key],
		);
	let seq = 0;
	async function versions(path: string[], offset = 0) {
		const n = ++seq;
		setSelected(path);
		setTab("History");
		setIssue("");
		if (!offset) {
			setTotal(0);
			setHistory([]);
		}
		setLoading(true);
		try {
			const page = await inspect<{ items: Revision[]; total: number }>({
				op: "history",
				id: v.id,
				path,
				offset,
			});
			if (n === seq) {
				setHistory((h) => [...h, ...page.items]);
				setTotal(page.total);
			}
		} catch (e) {
			if (n === seq) setIssue(message(e));
		} finally {
			if (n === seq) setLoading(false);
		}
	}
	function choose(t: Tab) {
		if (t === "History" && v.fields) {
			void versions(v.whole ? [] : (tracked[0]?.path ?? []));
			return;
		}
		setTab(t);
	}
	return (
		<>
			<nav class="tabs" aria-label="Document views">
				<For each={["Document", "Schema", "History", "Migrations"] as const}>
					{(t) => (
						<button
							disabled={!v.fields && t !== "Document"}
							aria-pressed={tab() === t}
							onClick={() => choose(t)}
						>
							<Icon
								name={
									t === "Document"
										? "file"
										: t === "Schema"
											? "schema"
											: t === "History"
												? "history"
												: "branch"
								}
							/>
							{t}
							<Show when={t === "Migrations" && pending > 0}>
								<span class="count">{pending}</span>
							</Show>
						</button>
					)}
				</For>
			</nav>
			<div class="workspace">
				<section class="canvas">
					<Show
						when={v.fields}
						fallback={
							<div class="empty">
								<Icon name="schema" size={32} />
								<h2>Connect a definition</h2>
								<p>{v.issue}</p>
								<code>{v.fingerprint || "No schema fingerprint"}</code>
								<button class="primary" onClick={props.import}>
									Import definitions
								</button>
							</div>
						}
					>
						<Switch>
							<Match when={tab() === "Document"}>
								<div class="toolbar">
									<div class="segmented">
										<button
											aria-pressed={!json()}
											onClick={() => setJSON(false)}
										>
											<Icon name="tree" />
											Tree
										</button>
										<button aria-pressed={json()} onClick={() => setJSON(true)}>
											<Icon name="braces" />
											JSON
										</button>
									</div>
									<Show
										when={!json()}
										fallback={
											<button class="quiet" onClick={props.copyJSON}>
												<Icon name="copy" />
												Copy JSON
											</button>
										}
									>
										<label class="search field-search">
											<Icon name="search" />
											<input
												type="search"
												placeholder="Find a field or value"
												value={filter()}
												onInput={(e) => setFilter(e.currentTarget.value)}
											/>
										</label>
										<label class="select">
											<Icon name="filter" size={14} />
											<select
												aria-label="Field history"
												value={mode()}
												onChange={(e) => setMode(e.currentTarget.value)}
											>
												<option>All fields</option>
												<option>Versioned</option>
												<option>Latest only</option>
											</select>
											<Icon name="down" size={13} />
										</label>
										<button
											class="icon"
											title={folded().length ? "Expand all" : "Collapse all"}
											aria-label="Toggle groups"
											onClick={() => setFolded(folded().length ? [] : groups)}
										>
											<Icon name="collapse" size={17} />
										</button>
									</Show>
								</div>
								<Show
									when={!json()}
									fallback={<pre class="code">{asJSON(v.data, true)}</pre>}
								>
									<div class="grid-scroll">
										<div class="grid">
											<div class="row heading">
												<span>Field</span>
												<span>Value</span>
												<span>Type</span>
												<span>History</span>
											</div>
											<For each={visible()}>
												{(f) => {
													const key = asJSON(f.path);
													const grouped = () =>
														mode() === "All fields" && !filter();
													const collapsed = () =>
														grouped() && folded().includes(key);
													return (
														<div
															class="row"
															classList={{
																child: f.path.length > 1 && grouped(),
																editable: props.write && f.editable,
															}}
														>
															<button
																class="key"
																title={label(f)}
																style={{
																	"padding-left":
																		(grouped()
																			? Math.min(7, f.path.length - 1) * 18
																			: 0) + "px",
																}}
																disabled={!f.children || !grouped()}
																onClick={() => toggle(key)}
															>
																<span
																	class="caret"
																	classList={{ open: !collapsed() }}
																>
																	{f.children ? (
																		<Icon name="chevron" size={13} />
																	) : f.path.length > 1 && grouped() ? (
																		<i />
																	) : null}
																</span>
																<span class="clip">
																	{grouped() ? f.path.at(-1) : label(f)}
																</span>
																{f.locked && <Icon name="lock" size={12} />}
															</button>
															<button
																class="value"
																disabled={!props.write || !f.editable}
																onClick={() => props.edit(f)}
																title={
																	props.write && f.editable
																		? "Edit " + label(f)
																		: undefined
																}
															>
																<Value field={f} />
																{props.write && f.editable && (
																	<Icon name="pen" size={14} />
																)}
															</button>
															<span>
																<span class="type" data-type={f.type}>
																	{f.type}
																</span>
															</span>
															<span class="tracking">
																<Show
																	when={f.tracked}
																	fallback={
																		<span class="dash" title="Last value only">
																			–
																		</span>
																	}
																>
																	<button
																		class="history-icon"
																		aria-label={"History of " + label(f)}
																		title="Versioned · view history"
																		onClick={() => void versions(f.path)}
																	>
																		<Icon name="history" size={16} />
																	</button>
																</Show>
															</span>
														</div>
													);
												}}
											</For>
										</div>
										<Show when={!visible().length}>
											<p class="dim">No matching fields.</p>
										</Show>
									</div>
									<div class="table-foot">
										<span>{visible().length} fields shown</span>
										<span>
											<Icon name="history" size={14} /> Versioned
										</span>
										<span>–  Latest only</span>
									</div>
								</Show>
							</Match>
							<Match when={tab() === "Schema"}>
								<div class="toolbar">
									<h3>{v.kind}</h3>
									<label class="select">
										<select
											aria-label="Schema version"
											value={schema()}
											onChange={(e) => setSchema(+e.currentTarget.value)}
										>
											<For each={v.schemas}>
												{(_, i) => (
													<option value={i() + 1}>
														Version {i() + 1}
														{i() + 1 === v.version ? " · stored" : ""}
													</option>
												)}
											</For>
										</select>
										<Icon name="down" />
									</label>
								</div>
								<div class="grid-scroll">
									<div class="grid">
										<div class="row heading schema">
											<span>Path</span>
											<span>Layout</span>
											<span>Retention</span>
										</div>
										<For each={v.schemas?.[schema() - 1]?.fields}>
											{(f) => (
												<div class="row schema">
													<code>{f.path}</code>
													<span>
														{f.type}
														{f.locked ? " · constant" : ""}
													</span>
													<span classList={{ teal: f.tracked }}>
														{f.timed
															? "Timestamped"
															: f.tracked
																? "Versioned"
																: "Latest only"}
													</span>
												</div>
											)}
										</For>
									</div>
									<p class="dim">
										Fingerprint{" "}
										<code>{v.schemas?.[schema() - 1]?.id || "Untyped"}</code>
									</p>
								</div>
							</Match>
							<Match when={tab() === "History"}>
								<div class="toolbar">
									<h3>Version history</h3>
									<label class="select">
										<select
											aria-label="Versioned field"
											value={asJSON(selected())}
											onChange={(e) =>
												void versions(JSON.parse(e.currentTarget.value))
											}
										>
											<Show when={v.whole || !tracked.length}>
												<option value="[]">Document</option>
											</Show>
											<For each={tracked}>
												{(f) => (
													<option value={asJSON(f.path)}>{label(f)}</option>
												)}
											</For>
										</select>
										<Icon name="down" />
									</label>
								</div>
								<div class="scroll detail">
									<Show when={!tracked.length && !v.whole}>
										<p>
											Only retained transactions are available. Latest-only
											fields have no per-value history.
										</p>
									</Show>
									<Show when={issue()}>
										<p class="problem">{issue()}</p>
									</Show>
									<Show when={loading()}>Replaying history…</Show>
									<For each={history()}>
										{(item, index) => (
											<section class="revision">
												<div class="line">
													<strong>
														{item.migration
															? "Migration"
															: index() === 0
																? "Latest revision"
																: "Revision " + (total() - index())}
													</strong>
													<small>
														{item.time
															? new Date(item.time).toLocaleString()
															: "No timestamp"}
													</small>
												</div>
												<Show when={"value" in item}>
													<pre>{asJSON(item.value, true)}</pre>
												</Show>
												<small>
													Actor {item.actor} · Clock {item.clock}
												</small>
											</section>
										)}
									</For>
									<Show when={history().length < total()}>
										<button
											class="link"
											disabled={loading()}
											onClick={() =>
												void versions(selected(), history().length)
											}
										>
											Load older revisions
										</button>
									</Show>
								</div>
							</Match>
							<Match when={tab() === "Migrations"}>
								<div class="toolbar">
									<h3>Migration chain</h3>
									<Show when={pending}>
										<button
											class="primary"
											disabled={!props.write}
											onClick={props.migrate}
										>
											Preview migration
										</button>
									</Show>
								</div>
								<div class="scroll detail">
									<p>
										{pending
											? props.write
												? "Preview the result before saving."
												: "Switch to write mode to preview and apply the pending migrations."
											: "Up to date with the loaded definition."}
									</p>
									<For each={v.schemas}>
										{(s, i) => (
											<section class="revision">
												<div class="line">
													<strong>Version {i() + 1}</strong>
													<span class={i() + 1 > v.version ? "gold" : "teal"}>
														{i() + 1 === v.version
															? "Stored"
															: i() + 1 > v.version
																? "Pending"
																: "Previous"}
													</span>
												</div>
												<p>{s.fields.length} schema paths</p>
												<code>{s.id || "Untyped"}</code>
												<button
													class="link"
													onClick={() => {
														setSchema(i() + 1);
														setTab("Schema");
													}}
												>
													Inspect schema <Icon name="arrow" />
												</button>
											</section>
										)}
									</For>
								</div>
							</Match>
						</Switch>
					</Show>
				</section>
				<aside class="details">
					<h3>Document details</h3>
					<button class="version-card" onClick={() => choose("Schema")}>
						<span>
							Schema version<strong>v{v.version}</strong>
						</span>
						<SchemaArt />
					</button>
					<Show when={pending > 0}>
						<button class="pending" onClick={() => choose("Migrations")}>
							<Icon name="branch" size={14} />v{v.latest} available{" "}
							<Icon name="arrow" size={14} />
						</button>
					</Show>
					<dl>
						<dt>Kind</dt>
						<dd>{v.kind ?? "Unknown"}</dd>
						<dt>Stored data</dt>
						<dd>{bytes(v.size)}</dd>
						<dt>Actors</dt>
						<dd>{v.actors}</dd>
						<dt>Patch rows</dt>
						<dd>{v.rows}</dd>
					</dl>
					<h3>
						Versioned fields <span class="count">{tracked.length}</span>
					</h3>
					<For each={tracked}>
						{(f) => (
							<button class="tracked" onClick={() => void versions(f.path)}>
								<Icon name="history" size={15} />
								<span class="clip">{label(f)}</span>
								<Icon name="chevron" size={13} />
							</button>
						)}
					</For>
					<Show when={!tracked.length}>
						<p class="dim">
							{v.fields
								? "Only the latest values are stored."
								: "Load definitions to see field history."}
						</p>
					</Show>
				</aside>
			</div>
		</>
	);
}
