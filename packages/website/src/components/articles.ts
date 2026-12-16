export interface Article {
	path: `/blog/${string}`;
	title: string;
	description: string;
	/** YYYY-MM-DD */
	date: string;
	readingTime: string;
	image: `/images/blog/${string}`;
	imageAlt: string;
}

/**
 * The blog, newest first. To publish an article, add it here and write its
 * body in src/routes/blog/<slug>.tsx: the layout gives it its title, date,
 * cover image and Seo from this entry.
 */
export const articles: Article[] = [
	{
		path: "/blog/introducing-pulsify-studio",
		title:
			"Introducing Pulsify Studio: browse, edit and migrate your local-first documents",
		description:
			"Pulsify Studio is a data browser for Pulsify Cloud and local projects. Explore documents by environment, read schemas and retained history, and preview edits and migrations before saving.",
		date: "2026-12-16",
		readingTime: "5 min read",
		image: "/images/blog/pulsify-studio.png",
		imageAlt:
			"Pulsify Studio interface shown as a floating glass panel tilted in perspective, with a thin orbital ring behind it, a cyan light beam and two faceted crystals in cyan and violet",
	},
	{
		path: "/blog/full-stack-nextjs-without-crud-local-first",
		title:
			"Building a full-stack Next.js app without CRUD: how local-first replaces your API layer",
		description:
			"In a classic React and Next.js stack, changing one field takes API routes, async mutations, optimistic state and rollbacks. With Pulsify and Pulsify Cloud, it is task.done = true.",
		date: "2026-12-13",
		readingTime: "5 min read",
		image: "/images/blog/full-stack-nextjs-without-crud.png",
		imageAlt:
			"Abstract razor-straight cyan and mint light beam passing cleanly through four fading violet glass layers into a glowing faceted crystal diamond encircled by an orbital ring",
	},
	{
		path: "/blog/the-first-typed-crdt-engine",
		title: "A typed CRDT engine: why schemas belong inside the CRDT",
		description:
			"TypeScript wrappers over untyped CRDTs vanish at runtime. Pulsify compiles one schema into static types, wire validation, compact numeric slots and lazy migrations.",
		date: "2026-11-30",
		readingTime: "8 min read",
		image: "/images/blog/typed-crdt-engine.png",
		imageAlt:
			"Abstract translucent hexagonal neon crystal gate passing three aligned cyan, sky and mint light beams while deflecting two jagged magenta and violet filaments",
	},
	{
		path: "/blog/one-database-per-user-scalability",
		title:
			"One database per user: a new scalability model for collaborative apps",
		description:
			"Instead of packing every tenant into one monolithic database, Pulsify gives each user or workspace its own isolated actor and SQLite database at the edge.",
		date: "2026-11-30",
		readingTime: "7 min read",
		image: "/images/blog/one-database-per-user.png",
		imageAlt:
			"Abstract constellation of seven isolated glowing translucent crystal polyhedra in cyan, mint, sky, violet and magenta, each encircled by its own delicate orbital ring",
	},
	{
		path: "/blog/crdt-benchmarks-yjs-loro-json-joy-pulsify",
		title:
			"Yjs vs. Loro vs. json-joy vs. Pulsify: transparent CRDT benchmarks in TypeScript",
		description:
			"Measured operation times, payload sizes, proxy overhead and where each engine wins. Reproducible benchmarks comparing Pulsify, json-joy, Yjs and Loro.",
		date: "2026-11-30",
		readingTime: "11 min read",
		image: "/images/blog/crdt-benchmarks.png",
		imageAlt:
			"Abstract race of four translucent glowing crystal darts along parallel neon tracks, with a bright cyan and mint spearhead streaking far ahead",
	},
	{
		path: "/blog/local-first-crdt-schema-migrations",
		title:
			"Schema migrations for local-first apps: evolving CRDT documents without downtime",
		description:
			"How Pulsify migrates offline CRDT documents lazily per pulse, catches incompatible schemas with chained fingerprints, and retires legacy fields safely.",
		date: "2026-11-30",
		readingTime: "7 min read",
		image: "/images/blog/local-first-crdt-schema-migrations.png",
		imageAlt:
			"Abstract three-stage evolution of translucent neon crystals progressing from a violet tetrahedron to a sky-blue cube to a cyan and mint icosahedron along one glowing thread",
	},
	{
		path: "/blog/store-crdts-in-postgres-and-sqlite",
		title:
			"How to store CRDTs in PostgreSQL, SQLite or RocksDB without loading the document",
		description:
			"Stop hydrating full CRDT blobs in server RAM. Pulsify stores immutable patch rows and answers version-vector sync queries straight from database indexes.",
		date: "2026-11-30",
		readingTime: "7 min read",
		image: "/images/blog/store-crdts-in-postgres-and-sqlite.png",
		imageAlt:
			"Abstract row of ten thin upright translucent crystal slices where a single cyan light beam illuminates only the final three slices in cyan, mint and magenta",
	},
	{
		path: "/blog/building-a-native-typescript-crdt-engine",
		title:
			"Why we replaced json-joy with our own native TypeScript CRDT engine (and measured 0.02 us proxies)",
		description:
			"Moving off json-joy let us compile field slots, defer binary encoding, and prove that plain-object JS proxies add just 10 to 20 nanoseconds.",
		date: "2026-11-30",
		readingTime: "7 min read",
		image: "/images/blog/building-a-native-typescript-crdt-engine.png",
		imageAlt:
			"Abstract razor-straight cyan light beam piercing cleanly through a wafer-thin translucent violet glass proxy pane and a sleek faceted cyan and mint crystal wedge core",
	},
	{
		path: "/blog/collaborative-array-moves-and-movable-trees",
		title:
			"Moving items in collaborative lists and trees: Kanban boards and outliners without broken references",
		description:
			"Delete-plus-insert breaks concurrent edits and creates duplicates. Learn how Pulsify handles identity-preserving array moves and cycle-free movable trees.",
		date: "2026-11-30",
		readingTime: "7 min read",
		image: "/images/blog/collaborative-array-moves-and-movable-trees.png",
		imageAlt:
			"Abstract formation of four staggered translucent crystal shards where one radiant magenta and cyan shard glides smoothly forward along a sweeping neon arc",
	},
	{
		path: "/blog/collaborative-rich-text-lexical-prosemirror-offline",
		title:
			"Offline-first collaborative rich text with Lexical and ProseMirror (with proper undo/redo)",
		description:
			"Bind ProseMirror, Lexical or CodeMirror directly to typed Pulsify documents with per-user collaborative undo/redo, live cursors and edit-proof comment anchors.",
		date: "2026-11-30",
		readingTime: "7 min read",
		image:
			"/images/blog/collaborative-rich-text-lexical-prosemirror-offline.png",
		imageAlt:
			"Abstract cyan and magenta translucent crystal cursor prisms weaving light ribbons into interleaved horizontal neon crystal bars with a faint backward undo arc",
	},
	{
		path: "/blog/local-first-desktop-app-tauri-electron-sqlite",
		title:
			"Building a local-first desktop app with Tauri or Electron, SQLite and background sync",
		description:
			"Compose native SQLite local connectors in Tauri (rusqlite) or Electron (better-sqlite3) with remote sync for instant offline startup and multi-window updates.",
		date: "2026-11-30",
		readingTime: "6 min read",
		image: "/images/blog/local-first-desktop-app-tauri-electron-sqlite.png",
		imageAlt:
			"Abstract glowing mint diamond core enclosed inside a translucent crystal shell with sweeping cyan and magenta neon light arcs grazing its outer edge",
	},
	{
		path: "/blog/bounding-crdt-history-and-storage-size",
		title:
			"Why your CRDT database keeps growing (and how to keep document size bounded)",
		description:
			"How Pulsify avoids CRDT history bloat with bounded fields by default, opt-in versioned() trails, per-actor counters, scalar condensation and packed SQLite segments.",
		date: "2026-11-30",
		readingTime: "7 min read",
		image: "/images/blog/bounding-crdt-history-and-storage-size.png",
		imageAlt:
			"Abstract glowing diamond prism lens compressing violet and magenta ribbons into a single bounded cyan-mint beam",
	},
];

export const formatDate = (date: string) =>
	new Date(date).toLocaleDateString("en", {
		dateStyle: "long",
		timeZone: "UTC",
	});
