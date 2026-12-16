import { createSignal, createMemo, For, Match, Show, Switch } from "solid-js";
import { Icon } from "./Icon";
import { Select } from "./Select";
import type { Field, Inspection, Revision } from "./engine";
import { asJSON, inspect, message } from "./client";
export type Tab = "Document" | "Schema" | "History" | "Migrations";
const flatten = (fields: Field[]): Field[] =>
	fields.flatMap((f) => [f, ...flatten(f.children ?? [])]);
const label = (field: Field) => field.path.join(".");
const safeLink = (url: unknown) =>
	typeof url === "string" && /^(https?:|mailto:)/i.test(url) ? url : undefined;
const css = (value: unknown) => (typeof value === "string" ? value : undefined);
/** Rich text as stored: each run keeps its attributes, shown on hover. */
function RichText(props: { delta: NonNullable<Field["delta"]> }) {
	return (
		<div class="rich">
			<For each={props.delta}>
				{(run) => {
					const a = run.attributes ?? {};
					const header = Number(a.header) || 0;
					const style = {
						"font-weight": a.bold || header ? "700" : undefined,
						"font-style": a.italic ? "italic" : undefined,
						"text-decoration":
							[a.underline && "underline", a.strike && "line-through"]
								.filter(Boolean)
								.join(" ") || undefined,
						"font-size": header
							? Math.max(1.05, 1.6 - header * 0.15) + "em"
							: undefined,
						color: css(a.color),
						background: css(a.background),
					};
					const title = run.attributes ? asJSON(run.attributes) : undefined;
					const href = safeLink(a.link);
					return href ? (
						<a
							href={href}
							target="_blank"
							rel="noopener"
							style={style}
							title={title}
						>
							{run.insert}
						</a>
					) : (
						<span classList={{ code: !!a.code }} style={style} title={title}>
							{run.insert}
						</span>
					);
				}}
			</For>
		</div>
	);
}
/** A sub() field stores the child document ID. */
const refOf = (f: Field) =>
	f.ref && typeof f.value === "string" ? f.value : undefined;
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
				<Show
					when={refOf(f())}
					fallback={
						<span class="literal" data-type={typeof f().value}>
							{asJSON(f().value)}
						</span>
					}
				>
					{(docId) => (
						<span class="ref">
							<Icon name="file" size={13} />
							<span class="clip">{docId()}</span>
							<Icon name="arrow" size={13} />
						</span>
					)}
				</Show>
			}
		>
			{(children) => (
				<span class="summary">
					{Array.isArray(f().value)
						? "[ " + children().length + " items ]"
						: f().value instanceof Map
							? "{ " + children().length + " entries }"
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
	copy: (text: string, message: string, at?: Element) => void;
	toast: (message: string, at?: Element) => void;
	open: (docId: string) => void;
}) {
	const v = props.view;
	const [tab, setTab] = createSignal<Tab>("Document");
	const [json, setJSON] = createSignal(false);
	const [filter, setFilter] = createSignal("");
	const [mode, setMode] = createSignal("All fields");
	const [schema, setSchema] = createSignal(v.version);
	const [folded, setFolded] = createSignal<string[]>([]);
	const [preview, setPreview] = createSignal("");
	const [history, setHistory] = createSignal<Revision[]>([]);
	const [total, setTotal] = createSignal(0);
	const [selected, setSelected] = createSignal<string[]>([]);
	const [expanded, setExpanded] = createSignal(-1);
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
		setExpanded(-1);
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
											<button
												class="quiet"
												onClick={() =>
													props.copy(asJSON(v.data, true), "JSON copied")
												}
											>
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
										<Select
											label="Field history"
											icon={<Icon name="filter" size={14} />}
											value={mode()}
											onChange={setMode}
											options={["All fields", "Versioned", "Latest only"].map(
												(value) => ({ value, label: value }),
											)}
										/>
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
													const edits = () => props.write && f.editable;
													const child = refOf(f);
													return (
														<>
															<div
																class="row"
																classList={{
																	child: f.path.length > 1 && grouped(),
																	editable: props.write && f.editable,
																}}
															>
																<span
																	class="key"
																	style={{
																		"padding-left":
																			(grouped()
																				? Math.min(7, f.path.length - 1) * 18
																				: 0) + "px",
																	}}
																>
																	<button
																		class="caret"
																		classList={{ open: !collapsed() }}
																		aria-label={
																			f.children
																				? "Toggle " + label(f)
																				: undefined
																		}
																		disabled={!f.children || !grouped()}
																		onClick={() => toggle(key)}
																	>
																		{f.children ? (
																			<Icon name="chevron" size={13} />
																		) : f.path.length > 1 && grouped() ? (
																			<i />
																		) : null}
																	</button>
																	<button
																		class="name"
																		title={"Copy " + label(f)}
																		onClick={(e) =>
																			props.copy(
																				label(f),
																				"Copied!",
																				e.currentTarget,
																			)
																		}
																	>
																		<span class="clip">
																			{grouped() ? f.path.at(-1) : label(f)}
																		</span>
																	</button>
																	{f.locked && <Icon name="lock" size={12} />}
																</span>
																<button
																	class="value"
																	onClick={(e) => {
																		if (child) return props.open(child);
																		if (edits()) return props.edit(f);
																		if (f.delta)
																			return setPreview((k) =>
																				k === key ? "" : key,
																			);
																		props.copy(
																			typeof f.value === "string"
																				? f.value
																				: asJSON(f.value, true),
																			"Copied!",
																			e.currentTarget,
																		);
																	}}
																	title={
																		child
																			? "Open " + child
																			: f.delta
																				? "Show formatted text"
																				: edits()
																					? "Edit " + label(f)
																					: typeof f.value === "string"
																						? f.value.slice(0, 500)
																						: asJSON(f.value).slice(0, 500)
																	}
																>
																	<Value field={f} />
																	{edits() && <Icon name="pen" size={14} />}
																</button>
																<span>
																	<span
																		class="type"
																		data-type={f.ref ? "ref" : f.type}
																		title={
																			f.ref
																				? "Sub-document of kind " + f.type
																				: f.type
																		}
																	>
																		{f.type}
																	</span>
																</span>
																<span class="tracking">
																	<Show
																		when={f.tracked}
																		fallback={
																			<span
																				class="dash"
																				title="Last value only"
																			>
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
															<Show when={f.delta && preview() === key}>
																<RichText delta={f.delta!} />
															</Show>
														</>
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
									<Select
										label="Schema version"
										value={schema()}
										onChange={setSchema}
										options={(v.schemas ?? []).map((_, i) => ({
											value: i + 1,
											label:
												"Version " +
												(i + 1) +
												(i + 1 === v.version ? " · stored" : ""),
										}))}
									/>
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
									<Select
										label="Versioned field"
										value={asJSON(selected())}
										onChange={(path) => void versions(JSON.parse(path))}
										options={[
											...(v.whole || !tracked.length
												? [{ value: "[]", label: "Document" }]
												: []),
											...tracked.map((f) => ({
												value: asJSON(f.path),
												label: label(f),
											})),
										]}
									/>
								</div>
								<div class="grid-scroll">
									<Show when={!tracked.length && !v.whole}>
										<p class="dim">
											Only retained transactions are available. Latest-only
											fields have no per-value history.
										</p>
									</Show>
									<Show when={issue()}>
										<p class="dim problem">{issue()}</p>
									</Show>
									<div class="grid">
										<div class="row heading revisions">
											<span>Revision</span>
											<span>Value</span>
											<span>Actor</span>
											<span>Clock</span>
											<span>Date</span>
										</div>
										<For each={history()}>
											{(item, index) => {
												const object =
													!!item.value && typeof item.value === "object";
												return (
													<>
														<div class="row revisions">
															<span class="number">
																{item.migration
																	? "Migration"
																	: "#" + (total() - index())}
																<Show when={index() === 0}>
																	<span class="type">latest</span>
																</Show>
															</span>
															<button
																class="value"
																disabled={!("value" in item)}
																title={object ? "Show value" : "Copy value"}
																onClick={(e) =>
																	object
																		? setExpanded((n) =>
																				n === index() ? -1 : index(),
																			)
																		: props.copy(
																				typeof item.value === "string"
																					? item.value
																					: asJSON(item.value),
																				"Copied!",
																				e.currentTarget,
																			)
																}
															>
																<span
																	class="literal"
																	data-type={typeof item.value}
																>
																	{"value" in item ? asJSON(item.value) : "–"}
																</span>
															</button>
															<span>{item.actor}</span>
															<span>{item.clock}</span>
															<span class="clip">
																{item.time
																	? new Date(item.time).toLocaleString()
																	: "–"}
															</span>
														</div>
														<Show when={object && expanded() === index()}>
															<pre class="expanded">
																{asJSON(item.value, true)}
															</pre>
														</Show>
													</>
												);
											}}
										</For>
									</div>
									<Show when={loading()}>
										<p class="dim">Replaying history…</p>
									</Show>
									<Show when={history().length < total()}>
										<p class="dim">
											<button
												class="link"
												disabled={loading()}
												onClick={() =>
													void versions(selected(), history().length)
												}
											>
												Load older revisions
											</button>
										</p>
									</Show>
								</div>
							</Match>
							<Match when={tab() === "Migrations"}>
								<div class="toolbar">
									<h3>Migration chain</h3>
									<Show when={pending}>
										<button
											class="primary"
											aria-disabled={!props.write}
											title={
												props.write
													? undefined
													: "Switch to write mode to run the migration"
											}
											onClick={(e) =>
												props.write
													? props.migrate()
													: props.toast(
															"Switch to write mode to run the migration",
															e.currentTarget,
														)
											}
										>
											Preview migration
										</button>
									</Show>
								</div>
								<div class="grid-scroll">
									<p class="dim">
										{pending
											? props.write
												? "Preview the result before saving."
												: "Switch to write mode to preview and apply the pending migrations."
											: "Up to date with the loaded definition."}
									</p>
									<div class="grid">
										<div class="row heading migrations">
											<span>Version</span>
											<span>Status</span>
											<span>Paths</span>
											<span>Fingerprint</span>
											<span />
										</div>
										<For each={v.schemas}>
											{(s, i) => (
												<div class="row migrations">
													<span class="number">v{i() + 1}</span>
													<span class={i() + 1 > v.version ? "gold" : "teal"}>
														{i() + 1 === v.version
															? "Stored"
															: i() + 1 > v.version
																? "Pending"
																: "Previous"}
													</span>
													<span>{s.fields.length}</span>
													<button
														class="value"
														title="Copy fingerprint"
														onClick={(e) =>
															props.copy(s.id, "Copied!", e.currentTarget)
														}
														disabled={!s.id}
													>
														<span class="literal">{s.id || "Untyped"}</span>
													</button>
													<button
														class="link"
														onClick={() => {
															setSchema(i() + 1);
															setTab("Schema");
														}}
													>
														Schema <Icon name="arrow" />
													</button>
												</div>
											)}
										</For>
									</div>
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
