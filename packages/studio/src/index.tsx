import {
	createSignal,
	onMount,
	onCleanup,
	For,
	Match,
	Show,
	Switch,
} from "solid-js";
import { render } from "solid-js/web";
import { Icon } from "./Icon";
import { Select } from "./Select";
import { SignIn } from "./SignIn";
import { Explorer } from "./Explorer";
import { Document } from "./Document";
import { Definitions, Editor } from "./Dialogs";
import {
	cloud,
	asJSON,
	dashboard,
	local,
	dispose,
	inspect,
	message,
	SignedOut,
	type Environment,
	type Session,
	type Pending,
} from "./client";
import type { Inspection, Field } from "./engine";
import logo from "../../website/public/logo-84.png";
import "../../website/src/styles/tokens.css";
import "./studio.css";

const query = new URLSearchParams(location.search);
const demo = !local && query.has("demo");
// The emailed link of a sign-in started in Studio comes back here.
const expired = query.get("login") === "expired";
if (query.has("login")) history.replaceState(null, "", "/");

function App() {
	const [session, setSession] = createSignal<Session>();
	const [environment, setEnvironment] = createSignal<Environment>();
	const [write, setWrite] = createSignal(false);
	const [drawer, setDrawer] = createSignal(false);
	const [id, setId] = createSignal("");
	const [view, setView] = createSignal<Inspection>();
	const [catalog, setCatalog] = createSignal<string[]>([]);
	const [notice, setNotice] = createSignal("");
	const [anchor, setAnchor] = createSignal<{ x: number; y: number }>();
	const [failure, setFailure] = createSignal("");
	const [signedOut, setSignedOut] = createSignal(false);
	const [modal, setModal] = createSignal<"definitions" | "migrate" | Field>();
	let sample: Promise<string[]>;
	let request = 0;
	let timeout: number;
	const close = () => setModal(undefined);
	const definitions = () => {
		setDrawer(false);
		setModal("definitions");
	};
	/** Shows a message, centered above `at` when given. */
	function toast(info: string, at?: Element) {
		window.clearTimeout(timeout);
		const box = at?.getBoundingClientRect();
		setAnchor(box && { x: box.left + box.width / 2, y: box.top });
		setNotice(info);
		timeout = window.setTimeout(() => setNotice(""), 2600);
	}
	async function copy(text: string, info: string, at?: Element) {
		try {
			await navigator.clipboard.writeText(text);
			toast(info, at);
		} catch {
			toast("Clipboard unavailable", at);
		}
	}
	function failed(e: unknown) {
		if (e instanceof SignedOut) {
			++request;
			close();
			setView();
			setEnvironment();
			setSession();
			setWrite(false);
			setCatalog([]);
			setId("");
			dispose();
			setSignedOut(true);
		}
		setFailure(message(e));
	}
	function change(env: Environment) {
		++request;
		setDrawer(false);
		setWrite(false);
		setId("");
		setView();
		close();
		setFailure("");
		setNotice("");
		void inspect({ op: "reset" }).catch(failed);
		if (demo) sample = inspect<string[]>({ op: "sample", environment: env.id });
		setEnvironment(env);
		if (!demo)
			history.replaceState(
				null,
				"",
				"/?" +
					new URLSearchParams({
						project: session()!.project,
						environment: env.id,
					}),
			);
	}
	async function start() {
		try {
			if (demo) {
				setCatalog([
					"Member",
					"Project",
					"Page",
					"Board",
					"Article",
					"Preferences",
				]);
				setSession({
					project: "Sample project",
					environments: [
						{ id: "sample", name: "Demo · production" },
						{ id: "staging", name: "Demo · staging" },
					],
				});
			} else {
				const data = await cloud<Session>("");
				if (query.has("project") && query.get("project") !== data.project)
					throw Error(
						"This project belongs to a different account. Open Studio from your dashboard.",
					);
				if (local && data.definitions) {
					const { source } = await cloud<{ source: string }>("/definitions");
					setCatalog(await inspect<string[]>({ op: "import", source }));
				}
				setSession(data);
			}
			const env = session()!.environments.find(
				(e) =>
					e.id ===
					(demo
						? "sample"
						: (query.get("environment") ??
							session()?.defaultEnvironment ??
							"production")),
			);
			if (!env)
				throw Error(
					local
						? "Unknown local project. Reopen Studio at its default URL."
						: "This environment is unavailable. Reopen Studio from the dashboard.",
				);
			change(env);
		} catch (e) {
			failed(e);
		}
	}
	onMount(() => void start());
	onCleanup(() => {
		window.clearTimeout(timeout);
		dispose();
	});
	const scope = (env: Environment) => ({
		project: session()!.project,
		environment: env.id,
	});
	const doc = (env: Environment, docId: string) => ({
		...scope(env),
		root: docId.split("/")[0],
		docId,
	});
	async function open(env: Environment, docId: string) {
		if (env !== environment()) return;
		const n = ++request;
		setId(docId);
		setFailure("");
		setDrawer(false);
		setView();
		try {
			const data = demo
				? undefined
				: await cloud<ArrayBuffer>("/document", doc(env, docId));
			if (n !== request) return;
			const loaded = await inspect<Inspection>({ op: "open", id: docId, data });
			if (n === request) setView(loaded);
		} catch (e) {
			if (n === request) failed(e);
		}
	}
	async function save(p: Pending) {
		const env = environment()!;
		const docId = id();
		if (
			session()?.readOnly ||
			!write() ||
			!env ||
			!docId ||
			docId !== view()?.id
		)
			throw Error("Reopen in write mode.");
		try {
			if (demo) await inspect({ op: "commitSample", id: docId });
			else await cloud("/document", doc(env, docId), p.frame);
		} catch (e) {
			if (e instanceof SignedOut) failed(e);
			else throw e;
			return;
		}
		close();
		toast(demo ? "Sample updated in this tab" : "Document saved");
		await open(env, docId);
	}
	const loadCatalog = (names: string[]) => {
		close();
		setWrite(false);
		setCatalog(names);
		if (id()) void open(environment()!, id());
		toast("Definitions loaded");
	};
	return (
		<div class="shell" classList={{ drawer: drawer() }}>
			<header>
				<button
					class="mobile icon"
					aria-label="Toggle explorer"
					aria-expanded={drawer()}
					onClick={() => setDrawer(!drawer())}
				>
					<Icon name="panel" size={19} />
				</button>
				<div class="brand">
					<img src={logo} alt="" width="31" height="31" />
					<span>
						Pulsify <b>Studio</b>
					</span>
				</div>
				<Show when={session()}>
					{(s) => (
						<>
							<span class="project clip" title={s().project}>
								<Icon name={local ? "server" : "cube"} />
								{local ? "Local Cloud" : s().project}
							</span>
							<Select
								class="environment"
								label={local ? "Local project" : "Environment"}
								icon={<i />}
								value={environment()!}
								onChange={change}
								options={s().environments.map((env) => ({
									value: env,
									label: env.name,
								}))}
							/>
						</>
					)}
				</Show>
				<div class="spacer" />
				<Show when={environment()}>
					<button
						class="access"
						disabled={session()?.readOnly}
						aria-pressed={write()}
						title={
							session()?.readOnly
								? "Studio was started with --read-only"
								: write()
									? "Return to read only"
									: "Switch to write mode"
						}
						onClick={() => setWrite(!write())}
					>
						<Icon name={write() ? "unlock" : "lock"} size={14} />
						{write() ? "Write mode" : "Read only"}
						<Show when={!session()?.readOnly}>
							<span class="toggle" />
						</Show>
					</button>
				</Show>
				<Show when={!local}>
					<a href={dashboard} class="dashboard" title="Pulsify Cloud dashboard">
						<span>Dashboard</span>
						<Icon name="external" />
					</a>
				</Show>
			</header>
			<Show
				when={environment()}
				keyed
				fallback={
					<div class="empty landing">
						<Icon name="layers" size={45} />
						<h1>Pulsify Studio</h1>
						<Show when={failure()} fallback={<p>Connecting…</p>}>
							<Show when={!signedOut() || local}>
								<p>{failure()}</p>
							</Show>
							<Show
								when={!signedOut() || local}
								fallback={
									<>
										<SignIn
											expired={expired}
											signedIn={() => {
												setSignedOut(false);
												setFailure("");
												void start();
											}}
										/>
										<a class="link" href="/?demo=1">
											Explore sample data <Icon name="arrow" />
										</a>
									</>
								}
							>
								<Show
									when={!local}
									fallback={
										<a class="primary" href="/">
											Reopen Studio
										</a>
									}
								>
									<a class="primary" href={dashboard}>
										Open dashboard <Icon name="external" />
									</a>
									<a class="link" href="/?demo=1">
										Explore sample data <Icon name="arrow" />
									</a>
								</Show>
							</Show>
						</Show>
					</div>
				}
			>
				{(env) => (
					<div class="body">
						<button
							class="shade"
							aria-label="Close explorer"
							onClick={() => setDrawer(false)}
						/>
						<Explorer
							selected={id()}
							select={(docId) => void open(env, docId)}
							catalog={catalog()}
							import={definitions}
							demo={demo}
							failed={(e) => {
								if (env === environment() && e instanceof SignedOut) failed(e);
							}}
							rootPage={async (after) => {
								if (demo)
									return {
										ids: [
											...new Set((await sample).map((s) => s.split("/")[0])),
										],
									};
								const result = await cloud<{ roots: string[]; next?: string }>(
									"/roots",
									{ ...scope(env), ...(after ? { after } : {}) },
								);
								return { ids: result.roots, next: result.next };
							}}
							documentPage={async (root, after) => {
								if (demo)
									return {
										ids: (await sample).filter((s) => s.split("/")[0] === root),
									};
								const result = await cloud<{
									documents: string[];
									next?: string;
								}>("/documents", {
									...scope(env),
									root,
									...(after ? { after } : {}),
								});
								return { ids: result.documents, next: result.next };
							}}
						/>
						<main>
							<Show
								when={id()}
								fallback={
									<div class="empty">
										<Icon name="database" size={34} />
										<h2>Explore {env.name}</h2>
										<p>
											Select a document from a root in the explorer. New
											documents appear here once they sync to Pulsify Cloud.
										</p>
										<button
											class="mobile quiet"
											onClick={() => setDrawer(true)}
										>
											Open explorer
										</button>
									</div>
								}
							>
								<div class="doc-head">
									<Show when={id().includes("/")}>
										<span class="crumb clip">
											<Icon name="database" size={17} />
											{id().split("/")[0]}
										</span>
										<Icon name="chevron" size={15} />
									</Show>
									<h1 class="clip" title={id()}>
										{id().slice(id().indexOf("/") + 1)}
									</h1>
									<button
										class="icon"
										aria-label="Copy document ID"
										title="Copy document ID"
										onClick={() => void copy(id(), "Document ID copied")}
									>
										<Icon name="copy" />
									</button>
									<Show when={view()}>
										{(v) => (
											<span class="compact-version count">v{v().version}</span>
										)}
									</Show>
									<div class="spacer" />
									<button
										class="quiet"
										title="Refresh document"
										onClick={() => void open(env, id())}
									>
										<Icon name="sync" size={15} />
										<span>Refresh</span>
									</button>
								</div>
								<Show
									when={view()}
									keyed
									fallback={
										<div class="empty">
											<p>{failure() || "Opening document…"}</p>
										</div>
									}
								>
									{(v) => (
										<Document
											view={v}
											copy={(text, info, at) => void copy(text, info, at)}
											toast={toast}
											open={(docId) => void open(env, docId)}
											write={write()}
											edit={(f) => setModal(f)}
											migrate={() => setModal("migrate")}
											import={definitions}
										/>
									)}
								</Show>
							</Show>
						</main>
					</div>
				)}
			</Show>
			<Switch>
				<Match when={modal() === "definitions"}>
					<Definitions
						demo={demo}
						catalog={catalog()}
						close={close}
						loaded={loadCatalog}
					/>
				</Match>
				<Match when={modal() && view() && write()}>
					<Editor
						view={view()!}
						environment={environment()!.name}
						field={modal() === "migrate" ? undefined : (modal() as Field)}
						close={close}
						save={save}
					/>
				</Match>
			</Switch>
			<Show when={notice()}>
				<div
					role="status"
					class="toast"
					classList={{ anchored: !!anchor() }}
					style={
						anchor() && {
							left: anchor()!.x + "px",
							top: anchor()!.y + "px",
						}
					}
				>
					{notice()}
				</div>
			</Show>
		</div>
	);
}
render(() => <App />, document.getElementById("app")!);
