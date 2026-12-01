import { CodeBlock } from "~/components/CodeBlock";
import { Note } from "~/components/DocsLayout";
import blog from "~/components/Blog.module.css";

const plainObjectApi = `import { array, createPulse, definePulse, object } from "pulsify-core";

const Board = definePulse("Board", object({
  title: "string",
  nested: object({ count: "float64" }),
  items: array(object({ value: "float64", label: "string" })),
})).materialize();

const board = createPulse(Board, {
  title: "Sprint 14",
  nested: { count: 0 },
  items: [{ value: 1, label: "Build native engine" }],
});

// Reads and writes look like ordinary TypeScript.
// Behind the scenes: inline LWW register write, zero binary encoding until export.
board.nested.count += 1;
board.items[0]!.label = "Ship native engine";`;

const architectureSummary = `Local write path (0.14 to 0.27 us):
  proxy setter
    -> compiled field-slot validator (@gin-quin/codec)
    -> inline LWW register / RGA update in CoreModel
    -> retain detached native patch in memory (no binary encoding yet)
    -> notify fine-grained subscribers synchronously

Export / sync path (cached after first encode):
  connector or exportPulseUpdates()
    -> encode only requested patches once with compiled numeric slots
    -> cache wire bytes for repeated exports (20.75 us for 1,000 items)`;

export default function BuildingANativeTypescriptCrdtEngine() {
	return (
		<>
			<p>
				Early versions of Pulsify built on top of <code>json-joy</code> for CRDT
				execution. That got us moving quickly, but as we pushed for strict
				compiled schemas, compact wire frames and sub-microsecond local edits,
				wrapping a third-party untyped CRDT engine hit a hard architectural
				ceiling.
			</p>
			<p>
				Every mutation had to cross two worlds: Pulsify’s typed schema layer and
				an external generic JSON CRDT that knew nothing about our field slots,
				value checks or wire format. So we replaced <code>json-joy</code> with
				Pulsify’s own native TypeScript CRDT engine: inline last-write-wins
				(LWW) registers for object fields, a Replicated Growable Array (RGA) for
				lists and text, and zero runtime dependency on <code>json-joy</code> or
				Yjs.
			</p>
			<p>
				Along the way, we isolated a question JavaScript engineers always argue
				about: <strong>how much do JS Proxies actually cost?</strong> The answer
				surprised even us.
			</p>

			<h2>Why wrapping an untyped CRDT hits a wall</h2>
			<p>
				Building a typed sync engine on top of an untyped CRDT forces you to pay
				every cost twice:
			</p>
			<ul>
				<li>
					<strong>Double validation and double copying:</strong> Your wrapper
					checks types on the way in, then converts values into generic CRDT
					nodes that repeat string field names and allocate extra metadata
					objects.
				</li>
				<li>
					<strong>Eager binary overhead:</strong> Generic engines often encode
					wire structures immediately during local edits, even when the user is
					dragging a slider 60 times a second before a network batch ever
					flushes.
				</li>
				<li>
					<strong>Opaque wire formats:</strong> When the underlying library owns
					the operation format, you cannot introduce numeric field slots,
					versioned migrations, or a separate Rust protocol crate cleanly.
				</li>
			</ul>

			<h2>Designing the native engine around compiled schemas</h2>
			<p>
				When we wrote the native engine from scratch, we designed every layer to
				work together with <code>@gin-quin/codec</code>:
			</p>
			<ol>
				<li>
					<strong>Inline LWW registers and RGA sequences:</strong> Object fields
					store their latest value and Lamport timestamp directly by compiled
					numeric slot, while arrays and text use stable RGA node IDs so nested
					object references stay alive across remote edits and moves.
				</li>
				<li>
					<strong>Compiled straight-line codecs and validators:</strong> Instead
					of recursively walking a schema tree on every assignment or decode,{" "}
					<code>definePulse()</code> compiles specialized field checks, copy
					functions and binary codecs once at definition time.
				</li>
				<li>
					<strong>Lazy binary encoding with byte caching:</strong> Local edits
					record lightweight in-memory native patches without serializing a
					single byte. When a connector or snapshot asks for bytes, Pulsify
					encodes each patch once and caches the result.
				</li>
				<li>
					<strong>Direct snapshot copies:</strong> Calling{" "}
					<code>snapshotPulse()</code> without a custom materializer copies the
					engine’s internal view directly using a schema-specialized copier
					instead of traversing public proxies.
				</li>
			</ol>
			<CodeBlock title="native-engine.ts" code={plainObjectApi} />
			<CodeBlock title="pipeline.txt" code={architectureSummary} />

			<h2>Measuring the real cost of JavaScript Proxies: 0.01 to 0.02 us</h2>
			<p>
				A common piece of JavaScript folklore says that <code>new Proxy()</code>{" "}
				is too slow for hot state updates, and that you must force developers to
				write <code>doc.getMap("x").set("k", v)</code> instead of{" "}
				<code>doc.x.k = v</code>.
			</p>
			<p>
				We did not want to guess, so we added an isolated three-layer benchmark
				to our suite. It compares:
			</p>
			<ul>
				<li>
					Native <code>json-joy</code> (no proxy wrapper at all).
				</li>
				<li>
					Pulsify’s internal pipeline bypassing proxies entirely (calling{" "}
					<code>CoreModel.set</code> directly).
				</li>
				<li>
					Pulsify’s public proxy API (including proxy traps, setter conversions
					and compiled runtime type validation).
				</li>
			</ul>
			<p>
				A post-test check exports both Pulsify histories and verifies they
				produce <strong>byte-for-byte identical wire output</strong>. Here are
				the measured medians on an Apple M4 (Bun 1.4.4, 25 samples after
				warm-up, µs/op, lower is better):
			</p>
			<div class={blog.tableWrap}>
				<table>
					<thead>
						<tr>
							<th>Scenario</th>
							<th>json-joy native</th>
							<th>Pulsify without proxy</th>
							<th>Pulsify with proxy</th>
							<th>Proxy + checks delta</th>
						</tr>
					</thead>
					<tbody>
						<tr>
							<td>
								<code>read-count</code>
							</td>
							<td>0.01 µs</td>
							<td>0.01 µs</td>
							<td>0.03 µs</td>
							<td>+0.02 µs</td>
						</tr>
						<tr>
							<td>
								<code>mutate-history-0</code>
							</td>
							<td>0.33 µs</td>
							<td>0.26 µs</td>
							<td>0.28 µs</td>
							<td>+0.02 µs</td>
						</tr>
						<tr>
							<td>
								<code>mutate-history-1000</code>
							</td>
							<td>0.30 µs</td>
							<td>0.21 µs</td>
							<td>0.22 µs</td>
							<td>+0.01 µs</td>
						</tr>
						<tr>
							<td>
								<code>mutate-history-5000</code>
							</td>
							<td>0.27 µs</td>
							<td>0.17 µs</td>
							<td>0.18 µs</td>
							<td>+0.00 µs</td>
						</tr>
					</tbody>
				</table>
			</div>
			<p>
				The entire public proxy trap plus compiled type validation adds{" "}
				<strong>10 to 20 nanoseconds</strong> (0.01 to 0.02 µs) on a cached
				scalar write. Even with the proxy and runtime validation enabled,
				Pulsify completes the mutation faster than untyped native{" "}
				<code>json-joy</code> (0.18 µs vs. 0.27 µs with 5,000 prior edits).
			</p>
			<Note>
				Tiny sub-20-nanosecond deltas include JIT noise and setter validation,
				not just raw Proxy trap instructions. The takeaway is practical: you do
				not need an awkward <code>get()/set()</code> API to get top-tier CRDT
				performance in modern JS engines.
			</Note>

			<h2>Why staying in pure TypeScript beats WASM for everyday UI state</h2>
			<p>
				Running the CRDT engine in pure TypeScript also means it runs natively
				everywhere JavaScript runs: browsers, Bun, Node 22+, Deno 2 and
				Cloudflare Workers, with zero WebAssembly download, zero WASM
				instantiation pause, and zero JS-to-WASM marshaling tax on every object
				property access.
			</p>
			<p>
				Meanwhile, when you do want native Rust on the server or desktop, the
				protocol boundary is completely clean: our dependency-free{" "}
				<code>pulsify-protocol</code> Rust crate implements the binary envelope
				and causal journal independently, powering <code>pulsify-sqlite</code>,{" "}
				<code>pulsify-rocksdb</code> and <code>tauri-plugin-pulsify</code>.
			</p>

			<h2>Dig deeper into the numbers</h2>
			<ul>
				<li>
					See the full four-engine comparison in{" "}
					<a href="/blog/crdt-benchmarks-yjs-loro-json-joy-pulsify">
						Yjs vs. Loro vs. json-joy vs. Pulsify
					</a>
				</li>
				<li>
					Explore the interactive <a href="/benchmarks">benchmarks dashboard</a>
				</li>
				<li>
					Try the plain-object proxy API with React, Vue, Svelte or Solid in the{" "}
					<a href="/docs/getting-started">Getting started guide</a>
				</li>
			</ul>
		</>
	);
}
