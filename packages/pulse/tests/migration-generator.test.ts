/**
 * A generator of schema migrations. It draws a chain of schemas from a grammar,
 * lets actors of every version write, delivers their rows through every path,
 * and judges the result without reading the implementation.
 *
 * `PULSIFY_GEN_SEEDS` sets the seed count. `PULSIFY_GEN_TAPE='[15,3]'` replays
 * one document, `PULSIFY_GEN_TAPE='small [15,3]'` one two-row race.
 */
import { describe, expect, test } from "bun:test";
import legacy from "../../../fixtures/migrations-20.json";
import * as pulsify from "../source/index.js";
import { encodeStateV7Frames } from "../source/protocol/stateCodec.js";
import { defaultPulseOptions } from "../source/pulses/PulseOptions.js";
import { createRuntime } from "../source/pulses/PulseRuntime.js";

/** A library under test: this one, or Pulsify 20 in the comparison table. */
export type Lib = { P: any; createRuntime: any; options: any; states?: any };

/** A schema as data: `[kind, argument, map key]`. A kind names its builder. */
export type T = [kind: string, a?: any, b?: any];
type Fields = [string, T][];
const num: T = ["float64"];
const str: T = ["string"];
const managed = ["id", "kind", "version", "generation"];
const isObject = (v: any) =>
	!!v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Map);
const keysOf = (v: object) =>
	Object.keys(v).filter((k) => !managed.includes(k));
const over = (fs: Fields, f: (t: T) => unknown) =>
	Object.fromEntries(fs.map(([k, t]) => [k, f(t)]));
/** A variant of a tagged union, as the object it is. */
const variant = ([name, fs]: [string, Fields]): T => [
	"object",
	[["type", ["literal", name]], ...fs],
];
/** A recursive object, unrolled twice for everything but its schema. */
function flat(t: T): T {
	if (t[0] !== "knot") return t;
	const leaf: T = ["object", [...t[1], ["kids", ["tuple", []]]]];
	return ["object", [...t[1], ["kids", ["array", leaf]]]];
}

/** The library's schema of `t`. */
function build(P: any, [k, a, b]: T): any {
	const kid = (t: T) => build(P, t);
	if (k === "float64" || k === "string") return k;
	if (k === "literal") return P.literal(a);
	if (k === "object") return P.object(over(a, kid));
	if (k === "map") return P.map(b, kid(a));
	if (k === "tuple") return P.tuple(...a.map(kid));
	if (k === "union") return P.union(a.map(kid));
	if (k === "knot") {
		const self: any = P.object({ ...over(a, kid), kids: P.array(() => self) });
		return self;
	}
	if (k !== "tag") return a ? P[k](kid(a)) : P[k]();
	const variants = over(a, (fs) => over(fs as Fields, kid));
	return P.union({ tagName: "type", tagType: "string", variants });
}

let tick = 0;
/** A value of `t`: a new one each time, or its plainest one. */
function sample(t: T, zero = false): any {
	const [k, a, b] = flat(t);
	const kid = (u: T) => sample(u, zero);
	if (k === "float64" || k === "counter") return zero ? 0 : ++tick;
	if (k === "string" || k.endsWith("Text")) return zero ? "" : `s${++tick}`;
	if (k === "literal") return a;
	if (k === "object") return over(a, kid);
	if (k === "array") return [kid(a)];
	if (k === "record") return { k: kid(a) };
	if (k === "map") return new Map([[b === "string" ? "k" : 1, kid(a)]]);
	if (k === "tree") return {};
	if (k === "tuple") return a.map(kid);
	if (k === "union") return kid(a[zero ? a.length - 1 : ++tick % a.length]);
	if (k === "tag") return kid(variant(a[zero ? 0 : tick++ % a.length]));
	return k === "optional" && zero ? undefined : kid(a);
}

/** Whether a snapshot, or a live value, is one of `t`: the schema, read here. */
function valid(t: T, v: any): boolean {
	const [k, a, b] = flat(t);
	const all = (xs: unknown[]) => xs.every((x) => valid(a, x));
	const keyed = (x: unknown) => typeof x === (b === "string" ? b : "number");
	if (k === "float64" || k === "counter")
		return typeof v === "number" || !!v?.increment;
	if (k === "string" || k.endsWith("Text"))
		return typeof v === "string" || !!v?.insert;
	if (k === "literal") return v === a;
	if (k === "object")
		return isObject(v) && (a as Fields).every(([n, u]) => valid(u, v[n]));
	if (k === "array") return Array.isArray(v) && all(v);
	if (k === "record") return isObject(v) && all(keysOf(v).map((n) => v[n]));
	if (k === "map")
		return (
			v instanceof Map && all([...v.values()]) && [...v.keys()].every(keyed)
		);
	if (k === "tree")
		return (
			!!v?.roots ||
			(isObject(v) &&
				keysOf(v).every((n) => v[n]?.location && valid(a, v[n].data)))
		);
	if (k === "tuple")
		return (
			Array.isArray(v) &&
			v.length === a.length &&
			v.every((x, i) => valid(a[i], x))
		);
	if (k === "union") return a.some((u: T) => valid(u, v));
	if (k === "tag") return a.some((u: [string, Fields]) => valid(variant(u), v));
	return (k === "optional" && v === undefined) || valid(a, v);
}

/** A value without the members its schema retired: what a rebuilt field keeps. */
function declared(t: T | undefined, v: any): any {
	if (!t || v === null || typeof v !== "object") return v;
	const [k, a] = flat(t);
	const kid = (x: unknown) => declared(a, x);
	const each = (f: (x: any, n: string) => unknown) =>
		Object.fromEntries(keysOf(v).map((n) => [n, f(v[n], n)]));
	if (k === "object")
		return Object.fromEntries(
			(a as Fields).flatMap(([n, u]) =>
				n in v ? [[n, declared(u, v[n])]] : [],
			),
		);
	if (k === "union")
		return declared(
			a.find((u: T) => valid(u, v)),
			v,
		);
	if (k === "tag")
		return declared(
			variant(a.find(([n]: [string]) => n === v.type) ?? a[0]),
			v,
		);
	if (k === "tuple") return v.map((x: unknown, i: number) => declared(a[i], x));
	if (k === "tree") return each((x) => ({ ...x, data: kid(x.data) }));
	if (k === "record") return each(kid);
	if (v instanceof Map) return new Map([...v].map(([n, x]) => [n, kid(x)]));
	return Array.isArray(v) && k === "array"
		? v.map(kid)
		: Array.isArray(a)
			? kid(v)
			: v;
}

/** The fields of a document of `t`: an object's, a record's keys, a variant's. */
function fieldsAt(t: T, doc: any): Fields {
	const [k, a] = t;
	if (k === "versioned") return fieldsAt(a, doc);
	if (k === "record") return keysOf(doc).map((key) => [key, a]);
	if (k !== "tag") return k === "object" ? a : [];
	const named = ([name]: [string, Fields]) => name === doc.type;
	return variant(a.find(named) ?? a[0])[1];
}
/** The type of a root field. A tagged union is read as its variant A. */
function typeAt(t: T, key: string): T | undefined {
	if (t[0] === "versioned") return typeAt(t[1], key);
	if (t[0] === "record") return t[1];
	return fieldsAt(t, { type: "A" }).find(([k]) => k === key)?.[1];
}

type Edit = [label: string, run: () => unknown];
type Set = ((v: unknown) => void) | undefined;
type Place = [get: () => any, set?: Set];
/** A place that keeps the value it was created with. */
const fixed = ([k, a]: T): boolean =>
	k === "constant" ||
	k === "literal" ||
	((k === "optional" || k === "versioned" || k === "frozen") && fixed(a));
/**
 * Every typed edit the schema allows under a value, the deepest first.
 * A `?` marks a variant that the value alone does not tell.
 */
function edits(P: any, t: T, [get, set]: Place, at = "", out: Edit[] = []) {
	const [k, a, b] = flat(t);
	const v = get();
	const add = (name: string, run: () => unknown) => out.push([at + name, run]);
	type Write = (c: any, x: unknown) => void;
	const sub = (u: T, name: string, read: (c: any) => any, write?: Write) => {
		const inner: Place = [() => read(get())];
		if (write) inner[1] = (x) => write(get(), x);
		edits(P, u, inner, at + name, out);
	};
	const member = (u: T, key: string | number, name = `.${key}`) =>
		sub(
			u,
			name,
			(c) => c[key],
			(c, x) => (c[key] = x),
		);
	const whole = () => (set && add(" =", () => set(sample(t))), out);
	if (fixed(t)) return out;
	if (k === "versioned" || k === "optional") {
		if (k === "versioned" || v !== undefined) edits(P, a, [get, set], at, out);
		else add(" =", () => set!(sample(a)));
		if (k === "optional") add(" unset", () => set!(undefined));
		return out;
	}
	if (v === undefined) return whole(); // A required value is missing.
	if (k === "object" || k === "tag" || k === "record")
		for (const [key, u] of fieldsAt([k, a], v)) member(u, key);
	if (k === "tuple") (a as T[]).forEach((u, i) => member(u, i, `[${i}]`));
	if (k === "union") {
		const fits = (a as T[]).filter((u) => valid(u, v));
		for (const u of fits) sub(u, fits.length > 1 ? "?" : "", (c) => c);
	}
	if (k === "array") {
		const move = () => P.arrayOperations(get()).move(0, get().length - 1);
		if (v.length) member(a, 0, "[0]");
		add(" push", () => get().push(sample(a)));
		add(" move", () => get().length > 1 && move());
		add(" delete", () => get().length && get().splice(0, 1));
	}
	if (k === "record" && !fixed(a)) {
		const first = () => keysOf(get())[0];
		add(" add", () => (get()[`k${++tick}`] = sample(a)));
		add(" drop", () => first() && delete get()[first()!]);
	}
	if (k === "map") {
		const fresh = () => (b === "string" ? `k${++tick}` : ++tick);
		for (const key of v.keys())
			sub(
				a,
				`{${key}}`,
				(c) => c.get(key),
				(c, x) => c.set(key, x),
			);
		if (!fixed(a)) add(" add", () => get().set(fresh(), sample(a)));
		if (!fixed(a)) add(" drop", () => get().delete([...get().keys()][0]));
	}
	if (k === "tree") {
		const top = (c: any) => c.roots()[0];
		if (top(v))
			sub(
				a,
				"^",
				(c) => top(c).data,
				(c, x) => (top(c).data = x),
			);
		add(" grow", () => get().createNode(sample(a), top(get())));
		add(" prune", () => top(get())?.delete());
	}
	if (k === "counter") add(" +", () => get().increment(1));
	if (k.endsWith("Text")) {
		const bold = () => get().format(0, get().length, { bold: true });
		add(" insert", () => get().insert(0, "x"));
		if (k === "richText") add(" bold", () => get().length && bold());
		add(" cut", () => get().length && get().delete(0, 1));
	}
	return whole();
}

type Copy = [from: string, to: string] | undefined;
export type Step = [label: string, to: T, copy?: Copy];
const swaps: Record<string, string[]> = {
	float64: ["string", "counter"],
	string: ["float64", "plainText"],
	counter: ["float64"],
	plainText: ["richText", "string"],
	richText: ["plainText"],
};
const wrappers = ["optional", "frozen", "versioned", "constant"];
/** What a lock cannot hold. */
const collaborative = (t: T) =>
	/"(counter|\w+Text|tree|map)"/.test(JSON.stringify(t));
/**
 * Every one-step change of a schema: its name, the new schema, and the root
 * field a callback copies. A change below a root field is `nested`.
 */
function steps(t: T, depth = 0): Step[] {
	const [k, a, b] = t;
	const out: Step[] = [];
	const to = (label: string, u: T, copy?: [string, string]) => {
		const name = depth ? label : label.replace("member", "field");
		out.push([name + (depth > 1 ? ", nested" : ""), u, copy]);
	};
	// What is frozen is locked all the way down: a lock inside changes nothing.
	const lift = (u: T, wrap: (x: T) => T, d = depth + 1) =>
		out.push(
			...steps(u, d)
				.filter(([l]) => k !== "frozen" || !/^\+(frozen|constant)/.test(l))
				.map(([l, x, c]): Step => [l, wrap(x), c]),
		);
	const wrapped = wrappers.includes(k);
	if (!wrapped && depth < 2) to("+versioned", ["versioned", t]);
	if (!wrapped && depth) {
		to("+optional", ["optional", t]);
		to("+array", ["array", t]);
		if (!collaborative(t) && !(k in swaps)) to("+frozen", ["frozen", t]);
		if (!collaborative(t)) to("+constant", ["constant", t]);
	}
	if (wrapped && k !== "constant") {
		to(`-${k}`, a);
		if (k === "frozen") to("frozen>constant", ["constant", a]);
		lift(a, (u) => [k, u], depth);
	}
	for (const other of swaps[k] ?? []) to(`${k}>${other}`, [other]);
	if (k === "object" || k === "knot") {
		const [first, ...rest] = a as Fields;
		const name = [..."opqrs"].find((n) => !a.some(([m]: [string]) => m === n))!;
		to("+optional member", [k, [...a, [name, ["optional", num]]]]);
		for (const u of [num, ["array", num]])
			to("+required member", [k, [...a, [name, u]]]);
		if (rest.length || (first && !depth)) to("-member", [k, rest]);
		if (rest.length) to("reorder members", [k, [...a].reverse()]);
		if (first && !depth) {
			const copy: [string, string] = [first[0], name];
			to("copy field", [k, [...a, [name, first[1]]]], copy);
			to("rename field", [k, [...rest, [name, first[1]]]], copy);
		}
		(a as Fields).forEach(([key, u], i) =>
			lift(u, (x) => [k, a.with(i, [key, x])]),
		);
	}
	if (k === "array") to("array>tuple", ["tuple", [a]]);
	if (k === "record" && depth) {
		to("record>map", ["map", a, "string"]);
		to("record>tree", ["tree", a]);
	}
	if (k === "map") to("map keys", [k, a, b === "string" ? "uint32" : "string"]);
	if (k === "tuple" && a.length) {
		to("tuple arity+", [k, [...a, a[0]]]);
		if (a.length > 1) to("tuple arity-", [k, a.slice(0, -1)]);
		to("tuple>array", ["array", a[0]]);
		lift(a[0], (x) => [k, a.with(0, x)]);
	}
	if (["array", "record", "map", "tree"].includes(k)) lift(a, (x) => [k, x, b]);
	if (k === "union") {
		const list: T = ["array", ["array", num]];
		const like: T = a[0][0] === "object" ? ["object", [["z", num]]] : list;
		to("+variant", [k, [...a, like]]);
		to("+variant first", [k, [like, ...a]]);
		to("+variant of another kind first", [k, [num, ...a]]);
		if (a.length > 1) to("-variant", [k, a.slice(1)]);
		to("reorder variants", [k, [...a].reverse()]);
	}
	if (k === "tag") {
		// A document that is a tagged union is its variant A for life.
		const at = a.findIndex(([n]: [string]) => n === "A");
		const others = a.filter((_: unknown, i: number) => i !== at);
		to("+tag", [k, [...a, [`C${a.length}`, [["z", num]]]]]);
		if (others.length) to("-tag", [k, [a[at], ...others.slice(1)]]);
		to("reorder tags", [k, [...a].reverse()]);
		to("union>object", variant(a[at]));
		for (const [l, x, c] of steps(["object", a[at][1]], depth || 1))
			if (x[0] === "object") out.push([l, [k, a.with(at, ["A", x[1]])], c]);
	}
	return out;
}
/** The root fields a step changes. */
function touched(from: T, to: T) {
	const [x, y] = [from, to].map((t) => {
		const fields = over(fieldsAt(t, { type: "A" }), JSON.stringify);
		return new Map(Object.entries(fields));
	});
	const keys = new Set([...x!.keys(), ...y!.keys()]);
	return [...keys].filter((key) => x!.get(key) !== y!.get(key));
}

/**
 * A migration callback: it copies a field, and replaces what is not a value of
 * the new schema by a plain one.
 */
const migrator = (from: T, t: T, copy: Copy) => (doc: any) => {
	const out: Record<string, unknown> = copy ? { [copy[1]]: doc[copy[0]] } : {};
	const before = fieldsAt(from, doc).map(([key]) => key);
	for (const [key, u] of fieldsAt(t, doc))
		if (!(key in out) && (!before.includes(key) || !valid(u, doc[key])))
			out[key] = sample(u, true);
	return out;
};
/**
 * The rule of Pulsify 21: a field is retyped in place only when its new schema
 * accepts every value the old one accepted. Otherwise the migration rebuilds it.
 */
function widens(from: T, to: T): boolean {
	const [k, a, b] = from;
	const z = to[1];
	if (k === "versioned") return widens(a, to);
	if (to[0] === "versioned") return widens(from, z);
	if (to[0] === "optional") return widens(k === "optional" ? a : from, z);
	if (k !== to[0]) return false;
	type Named = [string, Fields][];
	const fields = (x: Fields, y: Fields) =>
		x.every(([n, t]) => y.some(([m, u]) => m === n && widens(t, u))) &&
		y.every(([m, u]) => u[0] === "optional" || x.some(([n]) => n === m));
	if (k === "object" || k === "knot") return fields(a, z);
	if (k === "tag")
		return (a as Named).every(([n, fs]) =>
			(z as Named).some(([m, gs]) => m === n && fields(fs, gs)),
		);
	if (k === "union" || k === "tuple") {
		const sized = k === "union" ? a.length <= z.length : a.length === z.length;
		return sized && a.every((t: T, i: number) => widens(t, z[i]));
	}
	return Array.isArray(a) ? widens(a as T, z) && b === to[2] : a === z;
}

const leaves = Object.keys(swaps);
const structures = "object array tuple union record map tree tag knot".split(
	" ",
);
const unions: T[] = [
	[
		"union",
		[
			["array", str],
			["array", num],
		],
	],
	[
		"union",
		[
			["object", [["s", str]]],
			["object", [["n", num]]],
		],
	],
	["union", [str, ["array", num]]],
];
/**
 * A schema drawn from the grammar. A `plain` one holds numbers, but for its
 * object: a formatted text beside a list.
 */
function type(R: Chooser, depth: number, plain = false): T {
	const kid = (or: T = num) => (plain ? or : type(R, depth - 1));
	const kinds = [...leaves, ...structures, "optional", "frozen", "constant"];
	const k = R.pick(depth ? kinds : leaves);
	if (k === "object") {
		const fields: Fields = [["a", kid(["richText"])]];
		return [k, [...fields, ["b", kid(["array", num])]]];
	}
	if (k === "knot") return [k, [["n", kid()]]];
	if (k === "tuple") return [k, [kid(), kid()]];
	if (k === "union") return R.pick(unions);
	if (k === "tag")
		return [
			k,
			[
				["A", [["n", kid()]]],
				["B", [["s", str]]],
			],
		];
	if (k === "map") return [k, kid(), R.pick(["string", "uint32"])];
	if (k === "frozen") return [k, ["object", [["n", num]]]];
	if (k === "constant") return [k, num];
	return leaves.includes(k) ? [k] : [k, kid()];
}

export type Chooser = ReturnType<typeof chooser>;
/** Choices replayed from a tape, then drawn from a seed, or zero without one. */
export function chooser(tape: readonly number[], seed?: number) {
	let s = seed === undefined ? 0 : (seed * 2654435761) >>> 0 || 1;
	const log: [drawn: number, bound: number][] = [];
	const draw = (n: number) => {
		s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
		return seed === undefined ? 0 : Math.floor((s / 2 ** 32) * n);
	};
	const int = (n: number) => {
		const at = log.length;
		log.push([at < tape.length ? tape[at]! % n : draw(n), n]);
		return log[at]![0];
	};
	return { int, pick: <X>(xs: readonly X[]): X => xs[int(xs.length)]!, log };
}
/** The next tape of a walk over every choice, or undefined after the last. */
export function nextTape(log: readonly [number, number][]) {
	const i = log.findLastIndex(([drawn, bound]) => drawn + 1 < bound);
	if (i < 0) return undefined;
	return [...log.slice(0, i).map(([drawn]) => drawn), log[i]![0] + 1];
}
/**
 * A smaller tape with the same failure: a shorter one, then smaller choices.
 * Past its end every choice is 0, which is the plainest one.
 */
export function shrink(
	tape: readonly number[],
	failing: (tape: number[]) => boolean,
	budget = 400,
) {
	let best = [...tape];
	const keep = (next: number[]) =>
		budget-- > 0 && failing(next) && ((best = next), true);
	for (let size = best.length >> 1; size; size >>= 1)
		while (best.length > size && keep(best.slice(0, -size)));
	for (let pass = 0; pass < 2; pass++)
		for (let i = 0; i < best.length; i++) {
			const at = best[i]!;
			if (at)
				keep(best.with(i, 0)) ||
					keep(best.with(i, at >> 1)) ||
					keep(best.with(i, at - 1));
		}
	while (best.length && !best.at(-1)) best.pop();
	return best;
}

const attempt = (go: () => unknown): any => {
	try {
		return go();
	} catch (error: any) {
		return `refused: ${error.message}`;
	}
};
const canon = (v: unknown) =>
	JSON.stringify(v, (_, x) => {
		if (x instanceof Map) return ["Map", ...[...x].sort()];
		return isObject(x) ? over(Object.entries(x).sort() as any, (y) => y) : x;
	});
/** The formatting of every rich text under a live value, by path. */
function marks(v: any, at = "", out: Record<string, unknown> = {}) {
	if (typeof v?.toDelta === "function") out[at] = v.toDelta();
	else if (v && typeof v === "object")
		for (const [k, x] of v instanceof Map ? v : Object.entries(v))
			marks(x, `${at}/${k}`, out);
	return out;
}
/** The layout of every node of a model, by place. */
const layouts = (node: any): unknown =>
	node && [
		node.layout?.id,
		[...node.children].sort().map(([k, child]) => [k, layouts(child)]),
		node.visible.map((entry: any) => layouts(entry.child)),
	];
const copyRow = (r: any) => ({
	...{ docId: r.docId, sid: r.sid, clock: r.clock, span: r.span },
	dependencies: r.dependencies.map((d: number[]) => [...d]),
	operations: new Uint8Array(r.operations),
});

/** A row, as its author wrote it: at which version, and having seen what. */
export type Row = {
	row: any;
	v: number;
	actor: number;
	label: string;
	seen: [number, number][];
};
type Version = { t: T; label: string; cb?: (doc: any) => any };
export type Outcome = {
	kinds: string[];
	ran: string[];
	fails: Map<string, string>;
	chain: Version[];
	ledger: Row[];
};
type Options = { small?: boolean; author?: Lib; ledger?: Row[] };

/**
 * One generated document: its schema chain, its authors, then every delivery
 * path and the oracle. `small` is a two-row race: a migration and one edit.
 * Undefined when the library refuses the chain, or a race has no edit.
 */
export function run(
	lib: Lib,
	R: Chooser,
	o: Options = {},
): Outcome | undefined {
	const A = o.author ?? lib;
	const id = "doc";
	tick = 0;
	const n = o.small ? 2 : 2 + R.int(3);
	const field = () => type(R, o.small ? 1 : 2, o.small);
	const two = (): Fields => [
		["o", field()],
		["p", field()],
	];
	const roots: (() => T)[] = [
		() => ["object", two()],
		() => ["record", field()],
		() => [
			"tag",
			[
				["A", two()],
				["B", [["s", str]]],
			],
		],
		() => ["versioned", ["object", two()]],
	];
	let root: T = o.small ? ["object", [["o", field()]]] : R.pick(roots)();
	const chain: Version[] = [{ t: root, label: "" }];
	// Three steps are always drawn, and the last `n - 1` taken: a tape keeps its
	// meaning when a version goes. Half of them act where the last one did.
	for (let slot = o.small ? 3 : 1, last: string[] = []; slot < 4; slot++) {
		const all: Step[] = [["unchanged", root], ...steps(root)];
		const near = all.filter(([, to]) =>
			touched(root, to).some((key) => last.includes(key)),
		);
		const pool = !o.small && R.int(2) && near.length ? near : all;
		const label = R.pick([...new Set(pool.map(([name]) => name))]);
		const [, t, copy] = R.pick(pool.filter(([name]) => name === label));
		if (slot + n < 5) continue;
		last = touched(root, t);
		chain.push({ t, label, cb: migrator(root, t, copy) });
		root = t;
	}
	const cutAt = o.small ? 0 : R.int(16);
	const define = (L: Lib) => {
		let b: any;
		return chain.map(({ t, cb }) => {
			const schema = build(L.P, t);
			b = b ? b.migrateTo(schema, cb) : L.P.definePulse(id, schema);
			return b.materialize();
		});
	};
	const made: (() => void)[] = [];
	const open = (L: Lib, def: any, sessionId: number, data?: object) => {
		const options = { ...L.options, sessionId, scope: L.P.createPulseScope() };
		const p = data
			? L.P.createPulse(def, { id, ...data }, options)
			: L.createRuntime(def, id, options);
		made.push(() => L.P.destroyPulse(p));
		return p;
	};
	const tools = ({ P }: Lib) => ({
		rows: (p: any): any[] =>
			P.getPulseMeta(p).log.borrowMissing([], true).map(copyRow),
		vector: (p: any): [number, number][] => P.getPulseVersions(p).state,
		load: (p: any, frames: Uint8Array[]) => (P.applyPulseUpdates(p, frames), p),
		feed(p: any, ...batches: any[][]) {
			for (const rows of batches) {
				const frame = { kind: 4, docId: id, requestId: 0, vv: [], rows };
				if (rows.length) P.applyPulseUpdates(p, [P.encodeMessage(frame)]);
			}
			return p;
		},
	});
	const fails = new Map<string, string>();
	const ran = new Set<string>();
	const ledger: Row[] = o.ledger ?? [];
	const top = chain[n - 1]!.t;

	/** Authorship: every row is copied the moment its author writes it. */
	function write(defs: any[]) {
		const a = tools(A);
		const versions = [1, 0, 0, 0, 0].map(
			(v) => v || (o.small ? n : 1 + R.int(n)),
		);
		const actors = versions.slice(0, o.small ? 2 : 3 + R.int(3)).map((v, i) => {
			const data = i ? undefined : sample(chain[0]!.t);
			const sid = 65536 + i;
			return { i, v, sid, at: -1, p: open(A, defs[v - 1], sid, data) };
		});
		type Actor = (typeof actors)[number];
		const capture = (actor: Actor, label: string) => {
			for (const row of a.rows(actor.p)) {
				if (row.sid !== actor.sid || row.clock <= actor.at) continue;
				actor.at = row.clock;
				const seen = a.vector(actor.p);
				// A 20 migration sometimes wrote a widening field explicitly
				// (notably Maps). That is a competing write in the register.
				let action = label;
				if (!A.states && label === "migration") {
					const root = A.P.getPulseMeta(actor.p).model.root;
					for (const [key, [, sid, clock]] of root.stamps)
						if (
							sid === row.sid &&
							clock === row.clock &&
							!managed.includes(key)
						)
							action += " &." + key + " =";
				}
				ledger.push({ row, v: actor.v, actor: actor.i, label: action, seen });
			}
		};
		capture(actors[0]!, "seed");
		/** What an author does to its own document: a failure is its library's. */
		const live = (go: () => unknown, otherwise?: unknown) => {
			const got = attempt(go);
			if (typeof got !== "string") return got;
			if (A === lib) fails.set("live", got);
			return otherwise;
		};
		if (A === lib) ran.add("live");
		const pull = (actor: Actor, from: Actor) => {
			if (from === actor || from.v > actor.v) return;
			live(() => a.feed(actor.p, a.rows(from.p)));
			capture(actor, "migration");
		};
		const loaded = ({ p }: Actor) => A.P.getPulseMeta(p).loaded;
		const options = (actor: Actor): Edit[] =>
			live(() => {
				// A failed migration can leave the old document loaded. The
				// failure counts on live, but it is not an author of version v.
				if (!loaded(actor) || actor.p.version !== actor.v) return [];
				return edits(A.P, chain[actor.v - 1]!.t, [() => actor.p]);
			}, []);
		const act = (actor: Actor, picked: Edit[]) => {
			// Several edits make one transaction: their operations, committed
			// together. A scalar write does not wait for them.
			const { model, mutate } = A.P.getPulseMeta(actor.p);
			const { commit } = model;
			const ops: unknown[] = [];
			if (picked.length > 1)
				model.commit = (more: unknown[]) => ops.push(...more);
			attempt(() => picked.forEach(([, go]) => go()));
			model.commit = commit;
			if (ops.length) attempt(() => mutate(ops));
			capture(actor, picked.map(([label]) => label).join(" &"));
		};
		if (o.small) {
			pull(actors[1]!, actors[0]!);
			const count = options(actors[0]!).length;
			const at = count && R.int(count);
			for (let again = count && 1 + R.int(2); again; again--) {
				const edit = options(actors[0]!)[at];
				if (edit) act(actors[0]!, [edit]);
			}
			return count > 0;
		}
		for (let step = R.int(13); step >= 0; step--) {
			const [actor, from] = [R.pick(actors), R.pick(actors)];
			// An actor enters with the first document: at its turn, or when it pulls.
			if (!loaded(actor)) pull(actor, actors[0]!);
			if (R.int(2)) pull(actor, from);
			const list = options(actor);
			const picks = [R.int(64), R.int(64)].slice(R.int(3) ? 1 : 0);
			if (!list.length) continue;
			const picked = picks.map((i) => list[i % list.length]!);
			// A tree node is named after its transaction, which it has alone.
			const alone = picked.some(([label]) => label.endsWith(" grow"));
			act(actor, alone ? picked.slice(0, 1) : picked);
		}
		return true;
	}

	/** Delivery: every path ends on the document that the exact rows make. */
	function deliver(defs: any[]) {
		const { P } = lib;
		const b = tools(lib);
		const all = ledger.map((r) => r.row);
		const cut = all.length - 1 - (cutAt % Math.max(1, all.length - 1));
		let sid = 70000;
		const fresh = (v = n) => open(lib, defs[v - 1], sid++);
		const shot = (p: any) => P.snapshotPulse(p);
		/** A check of the oracle: what it returns, or throws, is its failure. */
		const check = (name: string, go: () => unknown) => {
			ran.add(name);
			const why = attempt(go);
			if (why && !fails.has(name)) fails.set(name, String(why));
			return !why;
		};
		const everVersioned = chain.every(({ t }) => t[0] === "versioned");
		const versioned = (t: T, key: string) =>
			t[0] === "versioned" || typeAt(t, key)?.[0] === "versioned";
		/** The writes a state must keep: those made to a field while versioned. */
		const kept = (key: string) => (h: any) =>
			ledger.some(
				({ row, v }) =>
					versioned(chain[v - 1]!.t, key) &&
					row.sid === h.actor &&
					row.clock === h.clock,
			);
		const values = (p: any, key: string) =>
			P.getPulseHistory(p, key)
				.filter(kept(key))
				.map((h: any) => h.value);
		const history = (p: any) => [
			// By key: a record lists its keys in the order they came.
			...fieldsAt(top, shot(p))
				.toSorted()
				.map(([key]) => versioned(top, key) && attempt(() => values(p, key))),
			everVersioned && attempt(() => P.snapshotPulse(p, { at: b.vector(p) })),
		];
		const parts = ["value", "layout", "vector", "history"];
		const sig = (p: any) => {
			const layout = layouts(P.getPulseMeta(p).model.root);
			return [[shot(p), marks(p)], layout, b.vector(p), history(p)].map(canon);
		};
		/** The rows a replica of this phase wrote itself: its migrations. */
		const own = (p: any) => b.rows(p).filter((r) => r.sid >= 70000);
		/**
		 * A path, compared with `ref` once each holds the other's own rows.
		 * `upTo` leaves the history out, for what condenses it.
		 */
		const differs = (p: any, q: any, upTo: number) => {
			const [got, want] = [sig(p), sig(q)];
			const i = got.findIndex((s, j) => j < upTo && s !== want[j]);
			const show = (s: string[]) => s[i]!.slice(0, 300);
			return i >= 0 && `${parts[i]} differs: ${show(got)} | ${show(want)}`;
		};
		const path = (name: string, ref: any, make: () => any, upTo = 4) =>
			check(name, () => {
				const p = b.feed(make(), own(ref));
				const theirs = own(ref).map((r) => r.sid);
				const mine = own(p).filter((r) => !theirs.includes(r.sid));
				const other = mine.length ? b.feed(fresh(), b.rows(ref), mine) : ref;
				return differs(p, other, upTo);
			});
		const x = fresh();
		const full = (p: any) => P.exportPulseUpdates(p, [], { peerVersion: 7 });
		let stateAt: Uint8Array[] = [];
		const exact = check("exact", () =>
			all.forEach((row, i) => {
				if (i === cut && lib.states) stateAt = full(x);
				b.feed(x, [row]);
			}),
		);
		if (!exact) return;
		const since = (p: any, peerVersion: number) =>
			b.load(p, P.exportPulseUpdates(x, b.vector(p), { peerVersion }));
		const each = (rows: any[]) => rows.map((row) => [row]);
		const byActor = [...ledger].sort((p, q) => p.actor - q.actor);
		const head = () => b.feed(fresh(), all.slice(0, cut));
		path("order", x, () => b.feed(fresh(), ...each(byActor.map((r) => r.row))));
		path("reload", x, () => b.feed(fresh(), b.rows(x)));
		path("duplicates", x, () => b.feed(fresh(), all, all));
		path("pending", x, () => b.feed(fresh(), ...each(all.toReversed())));
		path("rows, then envelope 3", x, () => since(head(), 3), 3);
		if (lib.states) {
			const tail = each(all.slice(cut));
			path("state", x, () => b.load(fresh(), full(x)));
			path("state, then rows", x, () =>
				b.feed(b.load(fresh(), stateAt), ...tail),
			);
			path("rows, then envelope 6", x, () => since(head(), 6));
			path("rows, then partial state", x, () => {
				const p = head();
				const { model, log } = P.getPulseMeta(x);
				return b.load(p, lib.states(model, log, b.vector(p)));
			});
		}

		// The document itself: valid, writable through every node, restorable.
		let doc: any = {};
		check("valid", () => {
			doc = shot(x);
			return !valid(top, doc) && `not of the schema: ${canon(doc)}`;
		});
		const typed = (name: string, from: any, load: (p: any) => unknown) => {
			const w = fresh();
			let at = "its load";
			const wrote = check(name, () => {
				try {
					load(w);
					for (const [label, go] of edits(P, top, [() => w]))
						if (!(at = label).includes("?")) go();
					return "";
				} catch (error: any) {
					return `${at}: ${error.message}`;
				}
			});
			// The rows it was made of, and its own, make the same document again.
			const again = () => b.feed(fresh(), b.rows(from ?? w), own(w));
			if (wrote) check(name, () => differs(w, again(), 3));
		};
		typed("typed write", undefined, (w) => b.feed(w, all));
		if (lib.states && !fails.has("reload") && !fails.has("state"))
			typed("typed write, state", x, (w) => b.load(w, full(x)));
		if (everVersioned) {
			const r = fresh();
			const restored = check("restore", () => {
				const versions = P.getPulseHistory(b.feed(r, b.rows(x)));
				const { version } = versions[Math.min(cut, versions.length - 1)];
				P.restorePulse(r, version);
			});
			if (restored) path("restore", r, () => b.feed(fresh(), b.rows(r)));
			if (restored && lib.states)
				path("restore, state", r, () => b.load(fresh(), full(r)));
		}

		// Migration alone, on the rows of the first schema: what the callbacks
		// compute, and the formatting of what they leave alone.
		const old = ledger.filter((r) => r.v === 1).map((r) => r.row);
		const before = fresh(1);
		const direct = fresh();
		const returned: string[] = [];
		check("migration", () => {
			let want = shot(b.feed(before, old));
			const got = shot(b.feed(direct, old));
			for (const { cb } of chain.slice(1)) {
				const out = cb!(want);
				returned.push(...Object.keys(out));
				want = { ...want, ...out };
			}
			for (const [key, t] of fieldsAt(top, want)) {
				const [here, there] = [canon(got[key]), canon(declared(t, want[key]))];
				if (here !== there)
					return `${key} is ${here}, the callbacks give ${there}`;
			}
			const was = marks(before);
			for (const [at, delta] of Object.entries(marks(direct))) {
				const [here, there] = [canon(delta), canon(was[at])];
				if (
					at in was &&
					here !== there &&
					!returned.includes(at.split("/")[1]!)
				)
					return `the formatting of ${at} is ${here}, was ${there}`;
			}
			return "";
		});
		const refused = fails.get("migration")?.startsWith("refused");

		// The rule, field by field. A rebuilt field: rows of an older schema that
		// no newer author saw change nothing. A field retyped in place: what only
		// authors of the first schema wrote shows as they see it.
		for (const [key] of fieldsAt(top, doc)) {
			// A retired field keeps its last type, for when it returns.
			let last: T | undefined;
			const s = chain.findIndex(({ t }) => {
				const [was, now] = [last, typeAt(t, key)];
				last = now ?? last;
				return was && now && !widens(was, now);
			});
			const value = (p: any) => canon(shot(p)[key]);
			const sawLater = ({ row }: Row) =>
				ledger.some(
					(q) =>
						q.v > s &&
						q.seen.some(([a, to]) => a === row.sid && to > row.clock),
				);
			const unseen = ledger.filter((r) => r.v <= s && !sawLater(r));
			const touches = (l: string) =>
				l[0] === "." ? l.split(/[^a-z0-9]/)[1] === key : l !== "migration";
			const later = ledger.filter((r) => r.v > Math.max(s, 1));
			if (s > 0 && unseen.length && later.length)
				check("rule: rebuilt", () => {
					const rest = ledger
						.filter((r) => !unseen.includes(r))
						.map((r) => r.row);
					// Row by row, as `x` got them: it then migrates where `x` did.
					const y = b.feed(fresh(), ...each(rest), own(x));
					const [got, without] = [x, y].map(value);
					return (
						got !== without &&
						`${key}: ${got}, ${without} without the unseen rows`
					);
				});
			if (
				s < 0 &&
				!refused &&
				!returned.includes(key) &&
				!later.some((r) => r.label.split(" &").some(touches))
			)
				check("rule: in place", () => {
					const [got, theirs] = [x, before].map(value);
					return got !== theirs && `${key}: ${got}, its authors see ${theirs}`;
				});
		}
		if (refused) return;
		path("migration, reload", direct, () => b.feed(fresh(), b.rows(direct)));
		let staged: any;
		const upgraded =
			n > 2 &&
			check("staged", () => {
				for (let v = 2, rows = old; v <= n; v++, rows = b.rows(staged))
					staged = b.feed(fresh(v), rows);
				// What the schema declares: a replica that skips the version that
				// rebuilt a field, retired since, never held that value.
				const [got, want] = [staged, direct].map((p) =>
					canon(declared(top, shot(p))),
				);
				return got !== want && `${got}, directly ${want}`;
			});
		if (upgraded) path("staged", direct, () => staged);
	}

	try {
		const defs = attempt(() => [define(A), A === lib ? [] : define(lib)]);
		if (typeof defs === "string" || (!o.ledger && !write(defs[0])))
			return undefined;
		deliver(defs[A === lib ? 0 : 1]);
	} finally {
		for (const close of made) close();
	}
	const kinds = [...new Set(chain.slice(1).map((c) => c.label))];
	return { kinds, ran: [...ran], fails, chain, ledger };
}

/** Only rows of 20 authored after a 20-side migration can be a known limit.
 * Keep the original failure visible. Both the prefix and all V1 writes
 * must independently pass the same reader and delivery checks. */
export function legacyLimit(
	lib: Lib,
	tape: number[],
	out: Outcome,
	small = false,
) {
	const { ledger, fails } = out;
	const first = ledger.findIndex(
		(r) => r.v > 1 && !r.label.startsWith("migration"),
	);
	if (
		!fails.size ||
		first < 1 ||
		!ledger.slice(0, first).some((r) => r.label.startsWith("migration"))
	)
		return false;
	return [ledger.slice(0, first), ledger.filter((r) => r.v === 1)].every(
		(rows) =>
			run(lib, chooser(tape), { small, ledger: rows })?.fails.size === 0,
	);
}

if (import.meta.main) {
	const P = pulsify;
	const states = encodeStateV7Frames;
	const here: Lib = { P, createRuntime, options: defaultPulseOptions, states };
	const seeds = Number(process.env["PULSIFY_GEN_SEEDS"] ?? 400);
	const replay = process.env["PULSIFY_GEN_TAPE"];
	const failures = new Map<string, [tape: number[], small: boolean]>();
	const play = (tape: readonly number[], small: boolean, seed?: number) => {
		const R = chooser(tape, seed);
		return { out: run(here, R, { small }), log: R.log };
	};
	/** One document: its failures, by transition and path. */
	const note = (tape: readonly number[], small: boolean, seed?: number) => {
		const { out, log } = play(tape, small, seed);
		for (const [path] of out?.fails ?? [])
			for (const kind of out!.kinds) {
				const cell = `${kind} × ${path}`;
				if (!failures.has(cell))
					failures.set(cell, [log.map(([d]) => d), small]);
			}
		return log;
	};
	/** The failing cells, the first few with their shrunk tape and reason. */
	const report = () => {
		const cells = [...failures].map(([cell, [tape, small]], i) => {
			if (i > 2) return cell;
			const path = cell.split(" × ")[1]!;
			const fails = (next: number[]) =>
				!!play(next, small).out?.fails.has(path);
			const best = shrink(tape, fails, 40);
			const why = play(best, small).out!.fails.get(path)!.slice(0, 200);
			return `${cell}: ${small ? "small " : ""}${JSON.stringify(best)}: ${why}`;
		});
		failures.clear();
		expect(cells).toEqual([]);
	};
	describe("migration generator", () => {
		const race = () => {
			let tape: number[] | undefined = [];
			while (tape) tape = nextTape(note(tape, true));
			report();
		};
		test.if(!replay)("every two-row race", race, 120_000);
		const random = () => {
			for (let seed = 1; seed <= seeds; seed++) note([], false, seed);
			report();
		};
		test.if(!replay)(`${seeds} seeds`, random, 120_000 + seeds * 100);
		// Keep the rare histories that found regressions in the longer run.
		test.if(!replay)("migration regression tapes", () => {
			for (const seed of [
				420, 1627, 1662, 2069, 2116, 2891, 3329, 4248, 4290, 4806, 4843, 4924,
				5160, 5238, 5432,
			])
				expect([...play([], false, seed).out!.fails], `seed ${seed}`).toEqual(
					[],
				);
			for (const tape of [
				[2, 0, 0, 8, 0, 0, 10],
				[0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 5],
			])
				expect([...play(tape, false).out!.fails], JSON.stringify(tape)).toEqual(
					[],
				);
		});
		// Exact operation bytes captured at authorship by Pulsify 20.
		for (const fixture of legacy)
			test.if(!replay)(
				`Pulsify 20 seed ${fixture.seed ?? fixture.tape}`,
				() => {
					const ledger = fixture.ledger.map(({ row, ...r }) => ({
						...r,
						row: { ...row, operations: Uint8Array.fromBase64(row.operations) },
					})) as Row[];
					const R = chooser(fixture.tape ?? [], fixture.seed);
					const out = run(here, R, { small: !!fixture.tape, ledger })!;
					expect(out).toBeDefined();
					// The two untyped transaction tails lack allocation counts.
					if (
						(fixture.seed === 1999 || fixture.seed === 4649) &&
						legacyLimit(
							here,
							R.log.map(([i]) => i),
							out,
						)
					) {
						console.warn(
							"Known limit, rows of 20 authored after a 20-side migration",
							fixture.seed,
							[...out.fails.keys()],
						);
						expect([...out.fails.keys()]).toEqual(["state, then rows"]);
					} else expect([...out.fails]).toEqual([]);
				},
			);
		test.if(!!replay)("replay", () => {
			const small = replay!.startsWith("small");
			const { out } = play(JSON.parse(replay!.replace("small", "")), small);
			const rows = out?.ledger.map((r) => `${r.actor}@v${r.v}${r.label}`);
			console.log(JSON.stringify(out?.chain), rows, out?.fails);
			const failed = [...(out?.fails.keys() ?? [])];
			expect(failed).toEqual([]);
		});
	});
}
