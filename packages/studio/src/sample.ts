import {
	createPulse,
	createPulseScope,
	definePulse,
	object,
	versioned,
	array,
	sub,
	map,
	counter,
	plainText,
	richText,
	getPulseMeta,
	destroyPulse,
	type AnyPulseDefinition,
	type PulseVersionVector,
} from "pulsify-core";
import type { PulsePatchRow } from "pulsify-core/protocol";
import { createRuntime } from "../../pulse/source/pulses/PulseRuntime";
import { defaultPulseOptions } from "../../pulse/source/pulses/PulseOptions";
import type { Stored } from "./engine";

const identity = object({
	name: versioned("string", { timestamps: true }),
	email: "string",
	role: versioned("string", { timestamps: true }),
	active: "boolean",
	visits: "uint",
	location: object({ city: "string", country: "string" }),
	tags: array("string"),
});
const member = definePulse("Member", identity);
export const Member = member
	.migrateTo(object({ ...identity.fields, notifications: "boolean" }), () => ({
		notifications: true,
	}))
	.materialize();
const Page = definePulse(
	"Page",
	object({ title: "string", body: "string", done: "boolean" }),
).materialize();
const Project = definePulse(
	"Project",
	versioned(
		object({
			title: "string",
			summary: "string",
			published: "boolean",
			contributors: array("string"),
			pages: array(sub(Page)),
		}),
		{ timestamps: true },
	),
).materialize();
const Settings = definePulse(
	"Preferences",
	object({ theme: "string", locale: "string", weeklyDigest: "boolean" }),
).materialize();
const Board = definePulse(
	"Board",
	object({
		title: "string",
		likes: versioned(counter()),
		votes: map("string", counter()),
		owners: map("uint", "string"),
		notes: plainText(),
		description: richText(),
	}),
).materialize();
const Article = definePulse(
	"Article",
	object({ title: "string", body: richText() }),
).materialize();
export const samples = [Member, Project, Page, Board, Article, Settings];

const sections = [
	"Welcome to the team",
	"How we plan a release",
	"Writing a design document",
	"Reviews and approvals",
	"Working offline",
	"Shipping to production",
	"Incidents and on-call",
	"Measuring what matters",
	"Accessibility checklist",
	"Security basics",
	"Documentation style",
	"Glossary",
];
const sentences = [
	"Pulsify keeps every document in sync across devices without a CRUD API.",
	"Each change is a small patch that merges with the edits of other people.",
	"Write the problem first, then the constraints, then the smallest solution.",
	"A reviewer reads the whole change before leaving a single comment.",
	"Run `pulsify dev` to start a local Cloud server on port 3345.",
	"Offline edits are kept in the journal and sent when the network returns.",
	"Ask for help early: a question costs minutes, a wrong guess costs days.",
	"Les accents, les emojis 🎉 et les écritures 日本語 doivent rester intacts.",
	"Every release note links to the issues and the people who closed them.",
	"Prefer boring technology, measured improvements and reversible decisions.",
];
const sentence = (i: number) => sentences[i % sentences.length]!;

/** A long handbook: one paragraph per line, about 70,000 characters. */
function handbook(p: any) {
	const body = p.body;
	sections.forEach((title, s) => {
		body.insert(body.length, title + "\n", { header: 2 });
		for (let n = 0; n < 12; n++) {
			const words = Array.from({ length: 7 }, (_, k) => sentence(s + n + k));
			body.insert(body.length, words.join(" ") + "\n");
		}
	});
}
/** Rich text indices count code points, `indexOf` counts UTF-16 units. */
const points = (text: string) => [...text].length;
const find = (body: any, word: string) => {
	const at = body.text.indexOf(word);
	return at < 0 ? at : points(body.text.slice(0, at));
};
/** Formats every occurrence of `word` with `attributes`. */
function mark(body: any, word: string, attributes: object, every = 1) {
	const text: string = body.text;
	for (let at = text.indexOf(word), n = 0; at >= 0; n++) {
		if (n % every === 0)
			body.format(points(text.slice(0, at)), points(word), attributes);
		at = text.indexOf(word, at + word.length);
	}
}
const people = [
	"Maya Chen",
	"Julian Ross",
	"Amara Okafor",
	"Leo Martin",
	"Sofia Silva",
	"Noah Park",
	"Clara James",
];
export function makeSample(staging = false) {
	const store = new Map<string, Stored>();
	/** Creates the document, then runs each edit as another person (actor). */
	function seed(
		def: AnyPulseDefinition,
		id: string,
		data: object,
		...edits: ((p: any) => void)[]
	) {
		let rows: PulsePatchRow[] = [];
		let vv: PulseVersionVector = [];
		[() => {}, ...edits].forEach((edit, actor) => {
			const options = {
				...defaultPulseOptions,
				scope: createPulseScope(),
				connectors: [],
				subPulses: false,
				sessionId: 65536 + actor,
			};
			const p = actor
				? createRuntime(def, id, options)
				: createPulse(def, { id, ...data } as any, options);
			const meta = getPulseMeta(p);
			if (actor) meta.applyRows(rows);
			edit(p);
			rows = rows.concat(meta.log.borrowMissing(vv));
			vv = meta.log.vector;
			destroyPulse(p);
		});
		store.set(id, { id, vv, rows });
	}
	people.forEach((name, i) => {
		const latest = staging || i % 3 !== 0;
		const [first, last] = name.toLowerCase().split(" ");
		seed(
			latest ? Member : member.materialize(),
			"members/" + first + "-" + last,
			{
				name: first,
				email: first + "@example.com",
				role: "Viewer",
				active: i !== 2,
				visits: staging ? 0 : 128 - i * 7,
				location: {
					city: [
						"San Francisco",
						"London",
						"Lagos",
						"Paris",
						"Porto",
						"Seoul",
						"Leeds",
					][i],
					country: [
						"United States",
						"United Kingdom",
						"Nigeria",
						"France",
						"Portugal",
						"South Korea",
						"United Kingdom",
					][i],
				},
				tags: ["design", "research", "product"],
				...(latest ? { notifications: !staging } : {}),
			},
			(p) => {
				p.name = name;
				p.role = "Editor";
				if (i % 2 === 0) p.role = "Admin";
			},
		);
	});
	for (const name of ["Aurora", "Horizon", "Solstice"]) {
		const id = "projects/" + name.toLowerCase();
		const pages = ["Brief", "Roadmap"];
		seed(
			Project,
			id,
			{
				title: name,
				summary: "Product launch",
				published: false,
				contributors: people.slice(0, 3),
				pages: pages.map((page) => id + "/" + page.toLowerCase()),
			},
			(p) => {
				p.summary = "Research and design for the next release";
				p.published = true;
			},
		);
		pages.forEach((title, i) =>
			seed(Page, id + "/" + title.toLowerCase(), {
				title,
				body: name + " " + title,
				done: i === 0,
			}),
		);
	}
	for (const [name, title] of [
		["launch", "Launch plan"],
		["retro", "Sprint retro"],
	])
		seed(
			Board,
			"boards/" + name,
			{
				title,
				likes: 2,
				votes: new Map([
					["design", 1],
					["research", 0],
				]),
				owners: new Map([[1, people[0]]]),
				notes: "Agenda",
				description: "Ship the beta",
			},
			(p) => {
				p.likes.increment(3);
				p.votes.get("design").increment(2);
				p.owners.set(2, people[1]);
				p.notes.insert(p.notes.length, ": scope");
				p.description.format(0, 4, { bold: true });
			},
			(p) => {
				p.likes.increment();
				p.votes.get("research").increment();
				p.votes.set("product", counter(4));
				p.notes.insert(p.notes.length, ", risks");
				p.description.insert(p.description.length, " in March");
			},
			(p) => {
				p.likes.decrement();
				p.votes.get("design").decrement();
				p.owners.set(3, people[2]);
				p.notes.insert(p.notes.length, ", owners");
				p.description.format(14, 8, { italic: true });
			},
		);
	seed(
		Article,
		"articles/handbook",
		{ title: "Team handbook", body: "" },
		handbook,
		(p) => {
			mark(p.body, "Pulsify", { link: "https://pulsify.cloud", bold: true });
			mark(p.body, "`pulsify dev`", { code: true });
			mark(p.body, "smallest solution", { italic: true, underline: true });
		},
		(p) => {
			mark(p.body, "wrong guess", { background: "#fff3a0", color: "#5a4300" });
			mark(p.body, "boring technology", { bold: true, italic: true }, 3);
			mark(p.body, "costs days", { strike: true }, 2);
			p.body.insert(0, "Draft · reviewed by Amara\n", { color: "#8da5b3" });
		},
		(p) => {
			mark(p.body, "🎉", { size: "large" });
			mark(p.body, "Glossary", { header: 1 });
			const at = find(p.body, "Security basics");
			p.body.delete(at, 9);
			p.body.insert(at, "Privacy and", { italic: true, color: "#c1a8ff" });
		},
	);
	seed(Settings, "settings", {
		theme: "Midnight",
		locale: "en",
		weeklyDigest: true,
	});
	return store;
}
