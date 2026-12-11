// Runs crdt-suite.ts in Chrome Headless, Node and Bun, one runtime after the other,
// and writes one report. The first runtime of --runtime is the report's default.
import { chromium } from "@playwright/test";
import { cpus, arch, platform, release } from "node:os";
import { mkdir } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { aged, seed, type Result } from "./crdt-suite";
import { renderComparison, type ComparisonReport } from "./crdt-report";

const args = process.argv.slice(2);
const argument = (key: string, fallback: string) => {
	const i = args.indexOf(key);
	return i < 0 ? fallback : (args[i + 1] ?? fallback);
};
const quick = args.includes("--quick");
const filter = argument("--filter", "");
const runtimes = argument("--runtime", "chrome,node,bun").split(",") as (
	"chrome" | "node" | "bun"
)[];
for (const runtime of runtimes)
	if (!["chrome", "node", "bun"].includes(runtime))
		throw new Error(`Unknown runtime ${runtime}: use chrome, node or bun`);
const output = resolve(
	argument("--output", "benchmarks/results/crdt-comparison.json"),
);
const markdown = resolve(
	argument("--markdown", "benchmarks/CRDT-COMPARISON.md"),
);
const here = dirname(new URL(import.meta.url).pathname);
const options = JSON.stringify({ quick, filter });

type Run = {
	version: string;
	samples: number;
	warmup: number;
	descriptions: Record<string, string>;
	results: Result[];
};
/** Bundle once per target. loro-crdt stays external: each runtime loads its own published build. */
async function bundle(entry: string, target: "node" | "browser") {
	const built = await Bun.build({
		entrypoints: [resolve(here, entry)],
		target,
		external: ["loro-crdt"],
		// Inside benchmarks/, so that Node and Bun resolve loro-crdt from its node_modules.
		outdir: resolve(here, "results/.crdt-build", target),
	});
	if (!built.success) throw new AggregateError(built.logs, "Bundle failed");
	return built.outputs[0]!.path;
}
async function server(runtime: "node" | "bun"): Promise<Run> {
	const script = await bundle("crdt-entry.ts", "node");
	const child = Bun.spawn(
		runtime === "node"
			? ["node", "--expose-gc", script, options]
			: [process.execPath, script, options],
		{ stdout: "pipe", stderr: "inherit" },
	);
	const [text, code] = await Promise.all([
		new Response(child.stdout).text(),
		child.exited,
	]);
	if (code) throw new Error(`${runtime} exited with code ${code}`);
	return JSON.parse(text);
}
async function chrome(): Promise<Run> {
	const script = await bundle("crdt-suite.ts", "browser");
	const loro = resolve(here, "node_modules/loro-crdt/browser");
	// Cross-origin isolation gives performance.now() a 5 µs resolution instead of 100 µs.
	const headers = {
		"cross-origin-opener-policy": "same-origin",
		"cross-origin-embedder-policy": "require-corp",
	};
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch(request) {
			const path = new URL(request.url).pathname;
			if (path === "/")
				return new Response(
					'<!doctype html><script type="importmap">{"imports":{"loro-crdt":"/loro/index.js"}}</script>',
					{ headers: { ...headers, "content-type": "text/html" } },
				);
			const file =
				path === "/suite.js"
					? script
					: path.startsWith("/loro/")
						? // The build imports "./loro_wasm" without an extension, for bundlers.
							resolve(
								loro,
								`.${path.slice(5)}${/\.\w+$/.test(path) ? "" : ".js"}`,
							)
						: undefined;
			if (!file || (file !== script && !file.startsWith(loro + sep)))
				return new Response("Not found", { status: 404 });
			return new Response(Bun.file(file), { headers });
		},
	});
	const browser = await chromium.launch({
		headless: true,
		args: ["--js-flags=--expose-gc"],
	});
	try {
		const page = await browser.newPage();
		page.on("console", (message) => console.error(message.text()));
		await page.goto(`http://127.0.0.1:${server.port}/`);
		const run = await page.evaluate(async (options) => {
			if (!crossOriginIsolated)
				throw new Error("The page must be cross-origin isolated");
			const url = "/suite.js";
			const { runSuite } = await import(url);
			return runSuite(JSON.parse(options));
		}, options);
		return { version: `Chrome Headless ${browser.version()}`, ...run };
	} finally {
		await browser.close();
		server.stop(true);
	}
}

const runs: Record<string, Run> = {};
for (const runtime of runtimes) {
	console.error(`# ${runtime}`);
	runs[runtime] = runtime === "chrome" ? await chrome() : await server(runtime);
}
const first = runs[runtimes[0]!]!;
const version = async (name: string) =>
	(
		await Bun.file(
			new URL(`./node_modules/${name}/package.json`, import.meta.url),
		).json()
	).version as string;
const git = (arguments_: string[]) =>
	Bun.spawnSync(["git", ...arguments_])
		.stdout.toString()
		.trim();
const report: ComparisonReport = {
	schemaVersion: 3,
	suite: "crdt-comparison",
	generatedAt: new Date().toISOString(),
	commit: git(["rev-parse", "HEAD"]),
	dirty: !!git(["status", "--porcelain"]),
	defaultRuntime: runtimes[0]!,
	environment: {
		runtimes: Object.fromEntries(
			runtimes.map((runtime) => [runtime, runs[runtime]!.version]),
		),
		loroBackends: Object.fromEntries(
			runtimes.map((runtime) => [
				runtime,
				runtime === "chrome" ? "wasm-browser" : "wasm-nodejs",
			]),
		),
		codec: await version("@gin-quin/codec"),
		jsonJoy: await version("json-joy"),
		yjs: await version("yjs"),
		loro: await version("loro-crdt"),
		platform: platform(),
		release: release(),
		arch: arch(),
		cpu: cpus()[0]?.model,
		cores: cpus().length,
	},
	parameters: {
		samples: first.samples,
		warmup: first.warmup,
		quick,
		filter,
		seed,
		fixtureVersion: 1,
		defaultYjsFormat: "V2",
		gcBeforeSamples: true,
		ordering: "seeded shuffled engine blocks",
		timer:
			"performance.now(); Chrome pages are cross-origin isolated (5 µs resolution)",
		aged,
		pulsifyEngine: "native-core-v4-hybrid-compact",
		pulsifySchema:
			"codec object: title string, nested count float64, items editable array of { value float64, label string }",
	},
	descriptions: first.descriptions,
	results: runtimes.flatMap((runtime) =>
		runs[runtime]!.results.map((result) => ({
			name: `crdt/${runtime}/${result.scenario}/${result.participant}`,
			runtime,
			...result,
		})),
	),
	memory: {},
};
await mkdir(dirname(output), { recursive: true });
await Bun.write(output, JSON.stringify(report, null, 2) + "\n");
await mkdir(dirname(markdown), { recursive: true });
await Bun.write(markdown, renderComparison(report));
console.log(
	JSON.stringify({ report: output, markdown, cases: report.results.length }),
);
