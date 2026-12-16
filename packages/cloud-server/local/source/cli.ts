#!/usr/bin/env bun
import { spawn } from "node:child_process";
import { parseArgs } from "node:util";
import { startLocalCloud } from "./index.js";
import { startStudio } from "./studio.js";

const USAGE = `Usage: pulsify <command> [options]

  dev                    Serve a local Pulsify Cloud
  studio [project]       Browse local data in Pulsify Studio

Run pulsify <command> --help for options.`;
const DEV = `Usage: pulsify dev [--port 3345] [--host 127.0.0.1] [--dir .pulsify]

Serves Pulsify Cloud on this machine, with one SQLite file per root.
PULSIFY_TOKEN_SECRET and PULSIFY_API_KEY replace the development secrets.
Run pulsify studio in a second terminal to explore this server.`;
const STUDIO = `Usage: pulsify studio [project] [options]

Open the project in PULSIFY_URL, or dev on http://127.0.0.1:3345.
With no configured URL and no server running, open .pulsify locally.

  --url <url>              Local Cloud URL, with or without a project
  --dir <path>             Open a stopped server's data directory instead
  --project <name>         Initial local project (alias --environment)
  --definitions <file>     Bundle a trusted TS or JS definitions module
  --read-only              Disable edits and migrations on the Studio server
  --host <host>            Studio loopback address (default 127.0.0.1)
  -p, --port <port>        Studio port (default 3346, 0 picks a free port)
  --open, --no-open        Open a browser (default in interactive terminals)
  -h, --help               Show this help

Set PULSIFY_API_KEY if pulsify dev uses a custom key.

Examples:
  pulsify studio
  pulsify studio dev --definitions ./src/definitions.ts
  pulsify studio staging --url http://localhost:4000 --port 4100
  pulsify studio --dir ./backup --read-only --no-open`;

function openBrowser(url: string) {
	const [app, ...args] =
		process.platform === "darwin"
			? (["open", url] as const)
			: process.platform === "win32"
				? (["explorer.exe", url] as const)
				: (["xdg-open", url] as const);
	const child = spawn(app, args, { stdio: "ignore", detached: true });
	child.on("error", () => console.warn("Open " + url + " in your browser."));
	child.unref();
}
const common = {
	port: { type: "string", short: "p" },
	host: { type: "string", default: "127.0.0.1" },
	dir: { type: "string" },
	help: { type: "boolean", short: "h" },
} as const;

function port(value: string) {
	if (!/^\d+$/.test(value) || Number(value) > 65535)
		throw Error("Expected a port between 0 and 65535.");
	return Number(value);
}
async function run() {
	const [command, ...args] = process.argv.slice(2);
	if (!command || command === "--help" || command === "-h") {
		console.log(USAGE);
		return;
	}
	const apiKey =
		process.env["PULSIFY_API_KEY"] ||
		"pk_pulsify-dev-api-key-not-for-production";
	if (command === "dev") {
		const { values } = parseArgs({ args, options: common });
		if (values.help) {
			console.log(DEV);
			return;
		}
		const directory = values.dir ?? ".pulsify";
		const tokenSecret =
			process.env["PULSIFY_TOKEN_SECRET"] ||
			"pulsify-dev-token-secret-not-for-production";
		const server = startLocalCloud({
			directory,
			port: port(values.port ?? "3345"),
			hostname: values.host,
			secrets: { apiKey, tokenSecret },
		});
		console.log(`Pulsify Cloud runs on this machine. Each root is one SQLite file in ${directory}/dev.

PULSIFY_URL=${server.url}/dev
PULSIFY_TOKEN_SECRET=${tokenSecret}
PULSIFY_API_KEY=${apiKey}

Run pulsify studio in another terminal to explore these documents.`);
		return server;
	}
	if (command !== "studio") throw Error(USAGE);
	const { values, positionals } = parseArgs({
		args,
		allowPositionals: true,
		options: {
			...common,
			url: { type: "string" },
			project: { type: "string" },
			environment: { type: "string" },
			definitions: { type: "string" },
			"read-only": { type: "boolean" },
			open: { type: "boolean" },
			"no-open": { type: "boolean" },
		},
	});
	if (values.help) {
		console.log(STUDIO);
		return;
	}
	const projects = [...positionals, values.project, values.environment].filter(
		(p) => p !== undefined,
	);
	if (projects.length > 1)
		throw Error("Specify a single local project. See pulsify studio --help.");
	if (values.open && values["no-open"])
		throw Error("Choose either --open or --no-open.");
	if (values.dir === "" || values.definitions === "")
		throw Error("Expected a non-empty path.");
	const server = await startStudio({
		host: values.host,
		port: port(values.port ?? "3346"),
		project: projects[0],
		url: values.url ?? (values.dir ? undefined : process.env["PULSIFY_URL"]),
		directory: values.dir,
		definitions: values.definitions,
		apiKey,
		readOnly: !!values["read-only"],
	});
	console.log(`Pulsify Studio  ${server.url}
Local Cloud     ${server.source}
Project         ${server.project}${values["read-only"] ? " (read only)" : ""}
`);
	if (values.open || (!values["no-open"] && process.stdout.isTTY))
		openBrowser(server.url);
	return server;
}
try {
	const server = await run();
	if (server)
		for (const signal of ["SIGINT", "SIGTERM"] as const)
			process.on(signal, () => {
				server.stop();
				process.exit(0);
			});
} catch (error) {
	console.error(error instanceof Error ? error.message : String(error));
	process.exitCode = 1;
}
