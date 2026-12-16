import { For, Show, createSignal, onMount } from "solid-js";
import { Icon } from "./Icon";
import { message } from "./client";

type Page = { ids: string[]; next?: string };
export function Explorer(props: {
	rootPage: (after?: string) => Promise<Page>;
	documentPage: (root: string, after?: string) => Promise<Page>;
	selected: string;
	select: (id: string) => void;
	catalog: string[];
	import: () => void;
	demo: boolean;
	failed: (err: unknown) => void;
}) {
	const [roots, setRoots] = createSignal<string[]>([]);
	const [next, setNext] = createSignal<string>();
	const [filter, setFilter] = createSignal("");
	const [loading, setLoading] = createSignal(false);
	const [error, setError] = createSignal("");
	const [open, setOpen] = createSignal<string[]>([]);
	const [pages, setPages] = createSignal<Record<string, Page>>({});
	const [pending, setPending] = createSignal<string[]>([]);
	const match = (s: string) =>
		s.toLowerCase().includes(filter().trim().toLowerCase());
	async function docs(root: string, after?: string, first = false) {
		if (pending().includes(root)) return;
		setError("");
		setPending((p) => [...p, root]);
		try {
			const page = await props.documentPage(root, after);
			setPages((p) => ({
				...p,
				[root]: {
					...page,
					ids: after ? [...p[root].ids, ...page.ids] : page.ids,
				},
			}));
			if (first && !props.selected && page.ids.length)
				props.select(page.ids[0]);
		} catch (e) {
			setError(message(e));
			props.failed(e);
		} finally {
			setPending((p) => p.filter((t) => t !== root));
		}
	}
	async function load(after?: string) {
		setLoading(true);
		setError("");
		try {
			const page = await props.rootPage(after);
			setRoots((prev) => (after ? [...prev, ...page.ids] : page.ids));
			setNext(page.next);
			if (!after && page.ids.length) {
				const root = page.ids.includes(props.selected.split("/")[0])
					? props.selected.split("/")[0]
					: page.ids[0];
				setOpen([root]);
				await docs(root, undefined, true);
			}
		} catch (e) {
			setError(message(e));
			props.failed(e);
		} finally {
			setLoading(false);
		}
	}
	onMount(() => void load());
	function toggle(root: string) {
		if (open().includes(root)) setOpen((o) => o.filter((r) => r !== root));
		else {
			setOpen((o) => [...o, root]);
			if (!Object.hasOwn(pages(), root)) void docs(root);
		}
	}
	const filtered = () =>
		roots().filter(
			(root) =>
				match(root) ||
				(Object.hasOwn(pages(), root) && pages()[root].ids.some(match)),
		);
	return (
		<aside class="explorer">
			<div class="explorer-head">
				<h2>Explorer</h2>
				<button
					class="icon"
					title="Refresh roots"
					aria-label="Refresh roots"
					disabled={loading()}
					onClick={() => {
						setPages({});
						void load();
					}}
				>
					<Icon name="sync" size={15} />
				</button>
			</div>
			<label class="search">
				<Icon name="search" />
				<input
					type="search"
					placeholder="Filter loaded IDs"
					value={filter()}
					onInput={(e) => setFilter(e.currentTarget.value)}
				/>
			</label>
			<div class="roots">
				<div class="caption">
					Roots{" "}
					<span>
						{roots().length}
						{next() ? "+" : ""}
					</span>
				</div>
				<Show when={error()}>
					<p class="problem" role="alert">
						{error()}
					</p>
				</Show>
				<For each={filtered()}>
					{(root) => {
						const opened = () => open().includes(root);
						const page = () =>
							Object.hasOwn(pages(), root) ? pages()[root] : undefined;
						return (
							<div class="root-block">
								<button
									class="root"
									aria-expanded={opened()}
									onClick={() => toggle(root)}
								>
									<span class="caret" classList={{ open: opened() }}>
										<Icon name="chevron" size={13} />
									</span>
									<Icon name="database" size={16} />
									<span class="clip" title={root}>
										{root}
									</span>
									<Show when={page()}>
										{(data) => (
											<small>
												{data().ids.length}
												{data().next ? "+" : ""}
											</small>
										)}
									</Show>
								</button>
								<Show when={opened()}>
									<div class="leaves">
										<For
											each={page()?.ids.filter(
												(id) => match(root) || match(id),
											)}
										>
											{(id) => (
												<button
													class="leaf"
													aria-current={
														props.selected === id ? "page" : undefined
													}
													onClick={() => props.select(id)}
													title={id}
												>
													<Icon name="file" size={15} />
													<span class="clip">
														{id === root ? id : id.slice(root.length + 1)}
													</span>
												</button>
											)}
										</For>
										<Show when={page()?.ids.length === 0}>
											<p class="dim">No stored documents</p>
										</Show>
										<Show when={pending().includes(root)}>
											<p class="dim">Loading…</p>
										</Show>
										<Show when={page()?.next}>
											<button
												class="link"
												onClick={() => void docs(root, page()?.next)}
											>
												Load more documents
											</button>
										</Show>
									</div>
								</Show>
							</div>
						);
					}}
				</For>
				<Show when={!filtered().length && !loading() && !error()}>
					<p class="dim">
						{filter() ? "No matches in loaded IDs." : "No roots yet."}
					</p>
				</Show>
				<Show when={next()}>
					<button
						class="link"
						disabled={loading()}
						onClick={() => void load(next())}
					>
						Load more roots
					</button>
				</Show>
			</div>
			<button class="catalog" onClick={props.import}>
				<span class="box-icon">
					<Icon name="schema" size={18} />
				</span>
				<span class="clip">
					Definitions
					<small>
						{props.demo
							? "Sample schemas"
							: props.catalog.length
								? props.catalog.length + " loaded"
								: "Import from file"}
					</small>
				</span>
				<Icon name={props.demo ? "chevron" : "upload"} />
			</button>
		</aside>
	);
}
