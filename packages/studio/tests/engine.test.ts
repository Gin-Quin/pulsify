import { expect, test } from "bun:test";
import {
	createPulse,
	createPulseScope,
	destroyPulse,
	constant,
	decodeMessage,
	definePulse,
	getPulseMeta,
	plainText,
	richText,
	counter,
	object,
	type AnyPulseDefinition,
} from "pulsify-core";
import { Inspector, type Stored, parseDocument } from "../src/engine";
import { makeSample, samples } from "../src/sample";

function saved(def: AnyPulseDefinition, fields: object) {
	const pulse = createPulse(def, { id: "test", ...fields } as any, {
		scope: createPulseScope(),
		connectors: [],
	});
	const log = getPulseMeta(pulse).log;
	const stored = { id: pulse.id, rows: log.borrowMissing([]), vv: log.vector };
	destroyPulse(pulse);
	return stored;
}
function apply(stored: Stored, preview: ReturnType<Inspector["prepare"]>) {
	const update = decodeMessage(preview.frame);
	if (update.kind !== 4) throw Error("Expected an update");
	expect(update.docId).toBe(stored.id);
	expect(update.vv).toEqual(stored.vv);
	return {
		id: stored.id,
		vv: preview.vv,
		rows: [...stored.rows, ...update.rows],
	};
}
test("a read and an edit keep the stored schema until a separate migration is confirmed", () => {
	const stored = makeSample().get("members/maya-chen")!;
	const first = new Inspector(stored, samples);
	expect(first.view).toMatchObject({ kind: "Member", version: 1, latest: 2 });
	expect(first.view.data).not.toHaveProperty("notifications");
	expect(first.history(["role"]).items.map((r) => r.value)).toEqual([
		"Admin",
		"Editor",
		"Viewer",
	]);
	expect(() => first.prepare({ path: ["visits"], value: -1 })).toThrow();
	expect(() => first.prepare({ path: ["version"], value: 3 })).toThrow();
	expect(() => first.prepare({ path: ["active"], value: 1 })).toThrow();
	const change = first.prepare({ path: ["location", "city"], value: "Lyon" });
	expect(first.view.data).toMatchObject({
		location: { city: "San Francisco" },
	});
	first.close();
	const edited = apply(stored, change);
	const second = new Inspector(edited, samples);
	expect(second.view.version).toBe(1);
	expect(second.view.data).toMatchObject({ location: { city: "Lyon" } });
	const preview = second.prepare();
	expect(preview.data).toMatchObject({ notifications: true });
	expect(second.view.data).not.toHaveProperty("notifications");
	second.close();
	const last = new Inspector(apply(edited, preview), samples);
	expect(last.view.version).toBe(2);
	expect(last.view.data).toMatchObject({
		notifications: true,
		location: { city: "Lyon" },
	});
	expect(() => last.prepare()).toThrow("Already up to date");
	last.close();
});
test("whole-document history and latest-only fields have different retention", () => {
	const store = makeSample();
	const project = new Inspector(store.get("projects/aurora")!, samples);
	expect(
		project
			.history([])
			.items.map((r) => (r.value as { published: boolean }).published),
	).toEqual([true, false, false]);
	expect(project.history([], 2).items).toHaveLength(1);
	project.close();
	const prefs = new Inspector(store.get("settings")!, samples);
	expect(prefs.view.fields?.every((f) => !f.tracked)).toBe(true);
	expect(() => prefs.history(["theme"])).toThrow();
	prefs.close();
});
test("untyped data can be inspected without application code and constants are locked", () => {
	const generic = new Inspector(
		saved(definePulse("Loose").materialize(), { note: "hi" }),
		[],
	);
	expect(generic.view.data).toMatchObject({ note: "hi" });
	expect(() => generic.prepare({ path: ["note"], value: "other" })).toThrow();
	generic.close();
	const def = definePulse(
		"Locked",
		object({ info: constant(object({ status: "string" })) }),
	).materialize();
	const data = saved(def, { info: { status: "final" } });
	const locked = new Inspector(data, [def]);
	expect(locked.view.fields?.[0]?.children?.[0]?.editable).toBe(false);
	expect(() =>
		locked.prepare({ path: ["info", "status"], value: "other" }),
	).toThrow();
	locked.close();
	const unknown = new Inspector(data, samples);
	expect(unknown.view.issue).toBeDefined();
	expect(unknown.view.fields).toBeUndefined();
	expect(() => unknown.prepare()).toThrow();
	expect(() => parseDocument("test", new ArrayBuffer(0))).toThrow();
});

test("plain text and counters use Pulsify operations while formatted content stays locked", () => {
	const def = definePulse(
		"Article",
		object({ heading: plainText(), body: richText(), likes: counter() }),
	).materialize();
	const data = saved(def, { heading: "Draft", body: "Formatted", likes: 1 });
	const doc = new Inspector(data, [def]);
	const edited = apply(
		data,
		doc.prepare({ path: ["heading"], value: "Approved" }),
	);
	expect(() => doc.prepare({ path: ["body"], value: "Overwrite" })).toThrow();
	doc.close();
	const next = new Inspector(edited, [def]);
	expect(next.prepare({ path: ["likes"], value: 5 }).data).toMatchObject({
		heading: "Approved",
		body: "Formatted",
		likes: 5,
	});
	next.close();
});

test("sub() fields expose child IDs that open as their own documents", () => {
	const store = makeSample();
	const project = new Inspector(store.get("projects/aurora")!, samples);
	const pages = project.view.fields?.find((f) => f.path[0] === "pages");
	expect(
		pages?.children?.map((f) => [f.value, f.type, f.ref, f.editable]),
	).toEqual([
		["projects/aurora/brief", "Page", true, false],
		["projects/aurora/roadmap", "Page", true, false],
	]);
	project.close();
	const page = new Inspector(store.get("projects/aurora/brief")!, samples);
	expect(page.view.data).toMatchObject({ kind: "Page", title: "Brief" });
	page.close();
});

test("the sample board is edited by several actors", () => {
	const board = new Inspector(makeSample().get("boards/launch")!, samples);
	expect(board.view.actors).toBe(4);
	expect(board.view.data).toMatchObject({
		likes: 5,
		notes: "Agenda: scope, risks, owners",
		description: "Ship the beta in March",
	});
	expect(board.history(["likes"]).items.map((r) => r.value)).toEqual([
		5, 6, 5, 2,
	]);
	board.close();
});

test("rich text fields carry their formatting", () => {
	const article = new Inspector(
		makeSample().get("articles/handbook")!,
		samples,
	);
	const body = article.view.fields?.find((f) => f.path[0] === "body");
	expect((body?.value as string).length).toBeGreaterThan(70_000);
	expect(body?.delta?.map((run) => run.insert).join("")).toBe(
		body?.value as string,
	);
	expect(body?.delta).toContainEqual({
		insert: "Pulsify",
		attributes: { link: "https://pulsify.cloud", bold: true },
	});
	article.close();
});
