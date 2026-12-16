import {
	createPulse,
	createPulseScope,
	definePulse,
	object,
	versioned,
	array,
	getPulseMeta,
	destroyPulse,
	type AnyPulseDefinition,
} from "pulsify-core";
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
const Project = definePulse(
	"Project",
	versioned(
		object({
			title: "string",
			summary: "string",
			published: "boolean",
			contributors: array("string"),
		}),
		{ timestamps: true },
	),
).materialize();
const Settings = definePulse(
	"Preferences",
	object({ theme: "string", locale: "string", weeklyDigest: "boolean" }),
).materialize();
export const samples = [Member, Project, Settings];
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
	function seed(
		def: AnyPulseDefinition,
		id: string,
		data: object,
		edit?: (p: any) => void,
	) {
		const p = createPulse(def, { id, ...data } as any, {
			scope: createPulseScope(),
			connectors: [],
		});
		edit?.(p);
		const log = getPulseMeta(p).log;
		store.set(id, { id, vv: log.vector, rows: log.borrowMissing([]) });
		destroyPulse(p);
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
	for (const name of ["Aurora", "Horizon", "Solstice"])
		seed(
			Project,
			"projects/" + name.toLowerCase(),
			{
				title: name,
				summary: "Product launch",
				published: false,
				contributors: people.slice(0, 3),
			},
			(p) => {
				p.summary = "Research and design for the next release";
				p.published = true;
			},
		);
	seed(Settings, "settings", {
		theme: "Midnight",
		locale: "en",
		weeklyDigest: true,
	});
	return store;
}
