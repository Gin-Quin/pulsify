import { createSignal, onMount, Show, type JSX } from "solid-js";
import { asJSON, inspect, message, type Pending } from "./client";
import type { Field, Inspection } from "./engine";
import { Icon } from "./Icon";

function Modal(props: {
	title: string;
	busy: boolean;
	close: () => void;
	children: JSX.Element;
}) {
	let dialog!: HTMLDialogElement;
	onMount(() => dialog.showModal());
	return (
		<dialog
			ref={dialog}
			aria-label={props.title}
			onCancel={(e) => {
				e.preventDefault();
				if (!props.busy) props.close();
			}}
		>
			<div class="line">
				<h2>{props.title}</h2>
				<button
					class="icon"
					aria-label="Close dialog"
					disabled={props.busy}
					onClick={props.close}
				>
					<Icon name="cross" />
				</button>
			</div>
			{props.children}
		</dialog>
	);
}

export function Definitions(props: {
	demo: boolean;
	catalog: string[];
	close: () => void;
	loaded: (kinds: string[]) => void;
}) {
	const [busy, setBusy] = createSignal(false);
	const [error, setError] = createSignal("");
	async function load(file?: File) {
		if (!file) return;
		setBusy(true);
		try {
			props.loaded(
				await inspect<string[]>({ op: "import", source: await file.text() }),
			);
		} catch (e) {
			setError(message(e));
		} finally {
			setBusy(false);
		}
	}
	return (
		<Modal title="Project definitions" busy={busy()} close={props.close}>
			<Show when={props.catalog.length}>
				<p>Loaded in this tab</p>
				<pre>{props.catalog.join("\n")}</pre>
			</Show>
			<Show
				when={!props.demo}
				fallback={
					<p>
						Sample data and definitions are bundled with Studio. Refresh this
						page to reset your sample edits.
					</p>
				}
			>
				<p>
					Export your materialized Pulsify definitions from a single entry point
					and bundle it with Bun.
				</p>
				<pre>
					bun build ./definitions.ts --target browser --format esm --external
					pulsify-core --outfile ./studio.js
				</pre>
				<p>
					Only open code you trust. Studio runs this JavaScript locally in a
					worker to decode data, validate edits and preview migrations. It can
					read the documents you open. The file stays in this tab.
				</p>
				<label class="primary upload">
					<Icon name="upload" />
					{busy() ? "Loading…" : "Choose JavaScript file"}
					<input
						type="file"
						accept=".js,.mjs"
						disabled={busy()}
						onChange={(e) => {
							void load(e.currentTarget.files?.[0]);
							e.currentTarget.value = "";
						}}
					/>
				</label>
				<Show when={error()}>
					<p class="problem" role="alert">
						{error()}
					</p>
				</Show>
			</Show>
		</Modal>
	);
}

// Omit identical top-level values so additions and removals are visible
// without comparing two long snapshots by eye.
function changed(before: unknown, after: unknown) {
	const a = before as Record<string, unknown>,
		b = after as Record<string, unknown>;
	return Object.fromEntries(
		Object.entries(a).filter(
			([key, value]) => asJSON(value) !== asJSON(b[key]),
		),
	);
}

export function Editor(props: {
	view: Inspection;
	environment: string;
	field?: Field;
	close: () => void;
	save: (pending: Pending) => Promise<void>;
}) {
	const f = props.field;
	const [value, setValue] = createSignal(String(f?.value ?? ""));
	const [error, setError] = createSignal("");
	const [busy, setBusy] = createSignal(false);
	const [pending, setPending] = createSignal<Pending>();
	async function submit() {
		if (busy()) return;
		setBusy(true);
		setError("");
		try {
			const preview = pending();
			if (preview) {
				await props.save(preview);
				return;
			}
			const next =
				typeof f?.value === "boolean"
					? value() === "true"
					: typeof f?.value === "number"
						? Number(value())
						: value();
			if (
				typeof next === "number" &&
				(!Number.isFinite(next) || !value().trim())
			)
				throw Error("Enter a finite number.");
			setPending(
				await inspect<Pending>({
					op: "prepare",
					id: props.view.id,
					change: f ? { path: f.path, value: next } : undefined,
				}),
			);
		} catch (e) {
			setError(message(e));
		} finally {
			setBusy(false);
		}
	}
	onMount(() => {
		if (!f) void submit();
	});
	return (
		<Modal
			title={f ? "Edit field" : "Migrate to v" + props.view.latest}
			busy={busy()}
			close={props.close}
		>
			<p class="target">
				{props.environment} / {props.view.id}
			</p>
			<form
				onSubmit={(e) => {
					e.preventDefault();
					void submit();
				}}
			>
				<Show when={f}>
					{(field) => (
						<label class="input-label">
							{field().path.join(".")} <span class="type">{field().type}</span>
							<Show when={!pending()}>
								<Show
									when={typeof field().value === "boolean"}
									fallback={
										<textarea
											aria-label="New value"
											rows={3}
											value={value()}
											onInput={(e) => setValue(e.currentTarget.value)}
											disabled={busy()}
										/>
									}
								>
									<select
										aria-label="New value"
										value={value()}
										disabled={busy()}
										onChange={(e) => setValue(e.currentTarget.value)}
									>
										<option>true</option>
										<option>false</option>
									</select>
								</Show>
							</Show>
						</label>
					)}
				</Show>
				<Show when={pending()}>
					{(p) => (
						<div class="comparison">
							<section>
								<h3>Before</h3>
								<pre>
									{asJSON(
										f ? f.value : changed(props.view.data, p().data),
										true,
									)}
								</pre>
							</section>
							<section>
								<h3>After</h3>
								<pre>
									{asJSON(
										f
											? f.path.reduce<any>((v, k) => v[k], p().data)
											: changed(p().data, props.view.data),
										true,
									)}
								</pre>
							</section>
						</div>
					)}
				</Show>
				<Show when={!f && pending()}>
					<p>
						Only changed fields are shown. This updates the stored document from
						v{props.view.version} to v{props.view.latest}. Older clients may
						need to upgrade.
					</p>
				</Show>
				<Show when={error()}>
					<p class="problem" role="alert">
						{error()}
					</p>
				</Show>
				<footer>
					<button
						type="button"
						class="quiet"
						disabled={busy()}
						onClick={() => {
							if (f && pending()) {
								setPending();
								setError("");
							} else props.close();
						}}
					>
						{f && pending() ? "Back" : "Cancel"}
					</button>
					<button type="submit" class="primary" disabled={busy()}>
						{busy()
							? "Working…"
							: pending()
								? f
									? "Save change"
									: "Apply migration"
								: "Preview change"}
					</button>
				</footer>
			</form>
		</Modal>
	);
}
