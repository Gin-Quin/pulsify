import { expect, test } from "bun:test";
import { array, object } from "@gin-quin/codec";
import {
	arrayOperations,
	connectPulse,
	createMemoryConnector,
	createPulse,
	createPulseScope,
	definePresence,
	definePulse,
	joinPresence,
	loadPulse,
	PulseRelay,
} from "pulsify-core";
import {
	createEffect,
	createMemo,
	createRoot,
	mapArray,
	untrack,
} from "solid-js";
import {
	checkFineGrainedPulseViews,
	checkPulseViews,
} from "../../pulse/tests/pulseViewScenario";
import {
	createMutablePulse,
	createPulsePresence,
	createPulseResource,
	createPulseSignal,
} from "../source/index";

// Run with `--conditions browser`: Solid's server build is not reactive.
test("createMutablePulse tracks reads and writes to the pulse", () =>
	checkPulseViews(createMutablePulse, (run) => {
		createRoot(() => createEffect(run));
	}));

test("createMutablePulse provides fine-grained reactivity without unrelated reruns", () =>
	checkFineGrainedPulseViews(
		createMutablePulse,
		(run) =>
			createRoot((dispose) => {
				createEffect(run);
				return dispose;
			}),
		{ lazySubscription: true, coalescesBatch: true },
	));

test("createMutablePulse works with Solid createMemo and untrack", () => {
	const MemoNote = definePulse(
		"SolidMemoNote",
		object({ title: "string", description: "string" }),
	).materialize();
	const pulse = createPulse(
		MemoNote,
		{ title: "A", description: "B" },
		{ scope: createPulseScope() },
	);
	const view = createMutablePulse(pulse);
	let memoRuns = 0;
	let effectRuns = 0;
	let seen = "";
	const dispose = createRoot((dispose) => {
		const upper = createMemo(() => {
			memoRuns++;
			const ignored = untrack(() => view.description);
			return `${view.title.toUpperCase()}:${ignored}`;
		});
		createEffect(() => {
			effectRuns++;
			seen = upper();
		});
		return dispose;
	});
	expect({ memoRuns, effectRuns, seen }).toEqual({
		memoRuns: 1,
		effectRuns: 1,
		seen: "A:B",
	});
	// Untracked description change does not rerun memo or effect.
	pulse.description = "B2";
	expect({ memoRuns, effectRuns }).toEqual({ memoRuns: 1, effectRuns: 1 });
	pulse.title = "c";
	expect({ memoRuns, effectRuns, seen }).toEqual({
		memoRuns: 2,
		effectRuns: 2,
		seen: "C:B2",
	});
	dispose();
});

test("createMutablePulse integrates with Solid mapArray (<For>) on moves, pushes, and item edits", () => {
	const Todo = definePulse(
		"SolidForTodo",
		object({
			title: "string",
			items: array(object({ label: "string", done: "boolean" })),
		}),
	).materialize();
	const pulse = createPulse(
		Todo,
		{
			title: "List",
			items: [
				{ label: "A", done: false },
				{ label: "B", done: false },
			],
		},
		{ scope: createPulseScope() },
	);
	const view = createMutablePulse(pulse);
	let listRuns = 0;
	let order = "";
	const itemCreates: Record<string, number> = {};
	const labelRuns: Record<string, number> = {};
	const doneRuns: Record<string, number> = {};
	const dispose = createRoot((dispose) => {
		const mapped = mapArray(
			() => view.items,
			(item) => {
				const id = item.label;
				itemCreates[id] = (itemCreates[id] ?? 0) + 1;
				createEffect(() => {
					labelRuns[id] = (labelRuns[id] ?? 0) + 1;
					void item.label;
				});
				createEffect(() => {
					doneRuns[id] = (doneRuns[id] ?? 0) + 1;
					void item.done;
				});
				return id;
			},
		);
		createEffect(() => {
			listRuns++;
			order = mapped().join(",");
		});
		return dispose;
	});
	expect({ listRuns, order, itemCreates, labelRuns, doneRuns }).toEqual({
		listRuns: 1,
		order: "A,B",
		itemCreates: { A: 1, B: 1 },
		labelRuns: { A: 1, B: 1 },
		doneRuns: { A: 1, B: 1 },
	});

	// Unrelated title change does not rerun list or any item effect.
	pulse.title = "Renamed";
	expect(listRuns).toBe(1);

	// Editing a nested item property updates only that property's effect; list does not reconcile.
	pulse.items[0]!.done = true;
	expect(listRuns).toBe(1);
	expect(doneRuns).toEqual({ A: 2, B: 1 });
	expect(labelRuns).toEqual({ A: 1, B: 1 });

	// Reordering via move() updates list order via $TRACK while preserving row identity!
	arrayOperations(pulse.items).move(0, 1);
	expect(listRuns).toBe(2);
	expect(order).toBe("B,A");
	expect(itemCreates).toEqual({ A: 1, B: 1 });
	expect(labelRuns).toEqual({ A: 1, B: 1 });
	expect(doneRuns).toEqual({ A: 2, B: 1 });

	// Pushing appends only the new row.
	pulse.items.push({ label: "C", done: false });
	expect(listRuns).toBe(3);
	expect(order).toBe("B,A,C");
	expect(itemCreates).toEqual({ A: 1, B: 1, C: 1 });
	dispose();
});

const Note = definePulse("Note", object({ title: "string" })).materialize();

test("createPulseResource and createPulseSignal hold tracked views", async () => {
	const connector = createMemoryConnector();
	const options = { scope: createPulseScope(), connectors: [connector] };
	const source = createPulse(Note, { title: "Draft" }, options);
	await connectPulse(source).synced;

	const seen: (string | undefined)[] = [];
	const [, setCreated] = createRoot(() => {
		const [loaded] = createPulseResource(Note, source.id, {
			...options,
			scope: createPulseScope(),
			sessionId: 65540,
		});
		const [created, setCreated] = createPulseSignal<typeof source>();
		createEffect(() => seen.push(`${loaded()?.title}/${created()?.title}`));
		return [loaded, setCreated] as const;
	});
	const wait = async (text: string) => {
		for (let i = 0; i < 50 && seen.at(-1) !== text; i++)
			await new Promise((resolve) => setTimeout(resolve, 5));
		expect(seen.at(-1)).toBe(text);
	};
	await wait("Draft/undefined");
	setCreated(
		createPulse(Note, { title: "New" }, { scope: createPulseScope() }),
	);
	await wait("Draft/New");
	source.title = "Remote";
	await wait("Remote/New");
});

const Viewer = definePresence("viewer", object({ name: "string" }), {
	throttleMs: 0,
});

test("createPulsePresence tracks others and mine, and leaves with its owner", async () => {
	const relay = new PulseRelay();
	const options = () => ({
		scope: createPulseScope(),
		connectors: [createMemoryConnector(relay)],
	});
	const mine = createPulse(Note, { title: "Draft" }, options());
	await connectPulse(mine).synced;
	const theirs = await loadPulse(Note, mine.id, {
		...options(),
		waitFor: "all",
	});
	const remote = joinPresence(theirs, Viewer);
	remote.set({ name: "Grace" });

	const seen: string[] = [];
	const [viewers, dispose] = createRoot((dispose) => {
		const viewers = createPulsePresence(createMutablePulse(mine), Viewer);
		createEffect(() =>
			seen.push(
				`${viewers.mine?.name}:${viewers.others.map((other) => other.state.name)}`,
			),
		);
		return [viewers, dispose] as const;
	});
	const wait = async (check: () => void) => {
		for (let i = 0; i < 100; i++) {
			try {
				return check();
			} catch {
				await new Promise((resolve) => setTimeout(resolve, 5));
			}
		}
		check();
	};
	await wait(() => expect(seen.at(-1)).toBe("undefined:Grace"));
	viewers.set({ name: "Ada" });
	await wait(() => expect(seen.at(-1)).toBe("Ada:Grace"));
	await wait(() =>
		expect(remote.others.map((other) => other.state.name)).toEqual(["Ada"]),
	);
	// Leaving by hand, while the effect is alive, shows in what it reads.
	viewers.leave();
	await wait(() => expect(seen.at(-1)).toBe("undefined:"));
	await wait(() => expect(remote.others).toEqual([]));
	dispose();
	expect(viewers.others).toEqual([]);

	// Without a manual leave, the owner does it.
	const disposeOther = createRoot((dispose) => {
		createPulsePresence(mine, Viewer).set({ name: "Again" });
		return dispose;
	});
	await wait(() => expect(remote.others).toHaveLength(1));
	disposeOther();
	await wait(() => expect(remote.others).toEqual([]));
});
