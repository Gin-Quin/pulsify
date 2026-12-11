// Child process of crdt-comparison.ts under Node or Bun: runs the suite, prints its results as JSON.
import { runSuite } from "./crdt-suite";

const { Bun } = globalThis as { Bun?: { version: string } };
console.log(
	JSON.stringify({
		version: Bun ? `Bun ${Bun.version}` : `Node ${process.versions.node}`,
		...runSuite(JSON.parse(process.argv[2]!)),
	}),
);
