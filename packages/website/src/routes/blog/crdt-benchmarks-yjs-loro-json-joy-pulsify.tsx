import { CodeBlock } from "~/components/CodeBlock";
import { Note } from "~/components/DocsLayout";
import blog from "~/components/Blog.module.css";

const reproduce = `git clone https://github.com/Gin-Quin/pulsify.git
cd pulsify
bun install --frozen-lockfile
bun run bench:crdt`;

const benchmarkShape = `// Same structured collaborative document across all four engines:
//   title: atomic string
//   nested: { count: float64 }        (CRDT map)
//   items:  Array<{ value, label }>   (CRDT list of CRDT maps)
//
// Pulsify compiles this schema once; Yjs, json-joy and Loro build
// the equivalent nested CRDT containers (never opaque JSON blobs).`;

export default function CrdtBenchmarksComparison() {
	return (
		<>
			<p>
				CRDT benchmarks are notoriously easy to game. Pick a synthetic
				micro-test that flatters your own encoding, skip garbage collection,
				compare a cached path against an uncached one, and declare victory.
			</p>
			<p>
				When we replaced <code>json-joy</code> with Pulsify’s own native LWW
				register and RGA engine, we wanted numbers we could actually trust and
				reproduce on any machine. So we built an open benchmark suite comparing{" "}
				<strong>Pulsify</strong>, <strong>json-joy</strong>,{" "}
				<strong>Yjs (V2 &amp; V1)</strong> and <strong>Loro (WASM)</strong> on
				the same structured collaborative document, had the methodology
				independently audited, and published the raw results, including the
				scenarios where Pulsify loses.
			</p>

			<h2>Test setup and methodology</h2>
			<p>
				Every number below comes from our November 11, 2026 run, archived in the
				repository. Since then, the{" "}
				<a href="/benchmarks">live benchmarks page</a> has added Chrome Headless
				and Node runs and new scenarios. The setup of this run:
			</p>
			<ul>
				<li>
					<strong>Hardware &amp; runtime:</strong> Apple M4 (10 cores, arm64),
					Bun 1.4.4.
				</li>
				<li>
					<strong>Versions:</strong> Pulsify native core (
					<code>@gin-quin/codec</code> 2.1.1), <code>json-joy</code> 18.28.0,{" "}
					<code>yjs</code> 13.6.33 (V2 primary, V1 also timed),{" "}
					<code>loro-crdt</code> 1.17.1 (<code>wasm-nodejs</code>).
				</li>
				<li>
					<strong>Protocol:</strong> 5 warm-up samples followed by 25 measured
					samples per scenario; engine execution order shuffled per block with a
					fixed seed; forced GC outside timed sections; fresh replicas per
					sample.
				</li>
				<li>
					<strong>Fairness rule:</strong> Nested objects and list items are real
					CRDT containers in all four engines, never opaque JSON blobs. Timings
					are medians of per-sample means in microseconds per operation (µs/op);
					lower is better.
				</li>
			</ul>
			<CodeBlock title="workload.ts" code={benchmarkShape} />

			<h2>Operation speed: Pulsify vs. json-joy vs. Yjs vs. Loro</h2>
			<p>
				Here are the headline scenarios across document creation, local writes,
				incremental delta sync, full load/materialization and conflict
				resolution (all times in <strong>µs/op</strong>, lower is better):
			</p>
			<div class={blog.tableWrap}>
				<table>
					<thead>
						<tr>
							<th>Scenario</th>
							<th>Pulsify</th>
							<th>json-joy</th>
							<th>Yjs V2</th>
							<th>Loro WASM</th>
							<th>Yjs V1</th>
						</tr>
					</thead>
					<tbody>
						<tr>
							<td>
								<code>create/1000</code> (1,000 items)
							</td>
							<td>
								<strong>271.56</strong>
							</td>
							<td>452.42</td>
							<td>322.79</td>
							<td>3,075.77</td>
							<td>-</td>
						</tr>
						<tr>
							<td>
								<code>create+encode/1000</code>
							</td>
							<td>
								<strong>320.35</strong>
							</td>
							<td>717.69</td>
							<td>495.75</td>
							<td>4,761.21</td>
							<td>551.92</td>
						</tr>
						<tr>
							<td>
								<code>export-first/1000</code>
							</td>
							<td>
								<strong>69.63</strong>
							</td>
							<td>289.50</td>
							<td>193.33</td>
							<td>1,714.42</td>
							<td>254.54</td>
						</tr>
						<tr>
							<td>
								<code>export-repeat/1000</code>
							</td>
							<td>
								<strong>20.75</strong>
							</td>
							<td>274.33</td>
							<td>177.08</td>
							<td>74.67</td>
							<td>236.67</td>
						</tr>
						<tr>
							<td>
								<code>mutate/history-0</code>
							</td>
							<td>
								<strong>0.27</strong>
							</td>
							<td>0.38</td>
							<td>1.12</td>
							<td>1.31</td>
							<td>-</td>
						</tr>
						<tr>
							<td>
								<code>mutate/history-5000</code>
							</td>
							<td>
								<strong>0.14</strong>
							</td>
							<td>0.27</td>
							<td>0.88</td>
							<td>1.25</td>
							<td>-</td>
						</tr>
						<tr>
							<td>
								<code>edit+encode/10</code>
							</td>
							<td>
								<strong>1.33</strong>
							</td>
							<td>2.68</td>
							<td>5.12</td>
							<td>8.49</td>
							<td>2.34</td>
						</tr>
						<tr>
							<td>
								<code>delta-roundtrip/10</code>
							</td>
							<td>
								<strong>2.90</strong>
							</td>
							<td>4.36</td>
							<td>7.90</td>
							<td>15.61</td>
							<td>4.07</td>
						</tr>
						<tr>
							<td>
								<code>delta-roundtrip/1000</code>
							</td>
							<td>
								<strong>11.75</strong>
							</td>
							<td>154.09</td>
							<td>28.80</td>
							<td>46.76</td>
							<td>21.84</td>
						</tr>
						<tr>
							<td>
								<code>initial-load+materialize/1000</code>
							</td>
							<td>
								<strong>394.29</strong>
							</td>
							<td>671.81</td>
							<td>520.94</td>
							<td>1,653.40</td>
							<td>622.81</td>
						</tr>
						<tr>
							<td>
								<code>offline-merge/100-per-peer</code>
							</td>
							<td>131.54</td>
							<td>82.13</td>
							<td>79.04</td>
							<td>234.50</td>
							<td>
								<strong>65.17</strong>
							</td>
						</tr>
						<tr>
							<td>
								<code>upstream-map-conflict/16-peers</code>
							</td>
							<td>70.71</td>
							<td>
								<strong>60.00</strong>
							</td>
							<td>96.67</td>
							<td>394.92</td>
							<td>83.58</td>
						</tr>
					</tbody>
				</table>
			</div>

			<h2>Wire payload sizes: why compiled schemas shrink every frame</h2>
			<p>
				CPU speed is only half the story in a sync engine; bytes on the wire
				determine mobile latency, WebSocket throughput and database storage
				cost. Here are the average payload bytes per operation (excluding
				TCP/WebSocket/TLS framing):
			</p>
			<div class={blog.tableWrap}>
				<table>
					<thead>
						<tr>
							<th>Scenario</th>
							<th>Pulsify</th>
							<th>json-joy</th>
							<th>Yjs V2</th>
							<th>Loro WASM</th>
							<th>Yjs V1</th>
						</tr>
					</thead>
					<tbody>
						<tr>
							<td>
								<code>create+encode/10</code>
							</td>
							<td>
								<strong>284 B</strong>
							</td>
							<td>439 B</td>
							<td>449 B</td>
							<td>1,030 B</td>
							<td>593 B</td>
						</tr>
						<tr>
							<td>
								<code>create+encode/1000</code>
							</td>
							<td>
								<strong>17,027 B</strong>
							</td>
							<td>36,766 B</td>
							<td>30,012 B</td>
							<td>49,733 B</td>
							<td>47,879 B</td>
						</tr>
						<tr>
							<td>
								<code>edit+encode/10</code>
							</td>
							<td>24 B</td>
							<td>59 B</td>
							<td>33 B</td>
							<td>87 B</td>
							<td>
								<strong>24 B</strong>
							</td>
						</tr>
						<tr>
							<td>
								<code>delta-roundtrip/1000</code>
							</td>
							<td>
								<strong>24 B</strong>
							</td>
							<td>71 B</td>
							<td>34 B</td>
							<td>88 B</td>
							<td>25 B</td>
						</tr>
						<tr>
							<td>
								<code>offline-merge/100-per-peer</code>
							</td>
							<td>176 B</td>
							<td>139 B</td>
							<td>97 B</td>
							<td>1,624 B</td>
							<td>
								<strong>75 B</strong>
							</td>
						</tr>
						<tr>
							<td>
								<code>upstream-map-conflict/16-peers</code>
							</td>
							<td>464 B</td>
							<td>1,024 B</td>
							<td>512 B</td>
							<td>1,536 B</td>
							<td>
								<strong>336 B</strong>
							</td>
						</tr>
					</tbody>
				</table>
			</div>
			<p>
				On a 1,000-item structured document, Pulsify’s encoded snapshot is{" "}
				<strong>17.0 KB</strong>: 43% smaller than Yjs V2 (30.0 KB), 54% smaller
				than json-joy (36.8 KB), and 66% smaller than Loro (49.7 KB). Because
				every replica already shares the compiled schema, Pulsify encodes
				numeric field slots rather than repeating string keys on every item.
			</p>

			<h2>Why a pure TypeScript engine beats WASM on JS workloads</h2>
			<p>
				It surprises many developers to see a pure JavaScript/TypeScript engine
				outperform a Rust-compiled WASM CRDT (Loro) by 5×–15× on structured
				object mutations and document creation.
			</p>
			<p>
				That does not mean JavaScript is faster than native Rust. It means{" "}
				<strong>
					crossing the JavaScript ↔ WebAssembly boundary on every small object
					read, write and string conversion is expensive
				</strong>
				. When an application edits a nested field, appends an object, or
				materializes a 1,000-item view back into JS objects for React or Solid,
				a native JS engine stays entirely inside the JIT’s hot path with zero
				FFI marshaling and zero WASM startup cost.
			</p>
			<p>Three Pulsify-specific design choices amplify that advantage:</p>
			<ol>
				<li>
					<strong>Lazy binary encoding:</strong> Local edits retain compact
					in-memory patches without serializing bytes until a connector or
					export requests them. Repeated exports reuse cached patch bytes (
					<code>20.75 µs</code> for 1,000 items).
				</li>
				<li>
					<strong>Compiled schemas and specialized copies:</strong>{" "}
					<code>@gin-quin/codec</code> generates straight-line encoders,
					decoders and value checks, skipping recursive schema walks on every
					operation.
				</li>
				<li>
					<strong>Zero-overhead plain-object DX:</strong> What about JavaScript{" "}
					<code>Proxy</code> traps? We benchmarked Pulsify’s public proxy API
					against calling the internal <code>CoreModel.set</code> pipeline
					directly, verifying byte-for-byte identical output. On a cached scalar
					mutation, proxy + runtime setter checks add just{" "}
					<strong>0.01–0.02 µs</strong> (10–20 nanoseconds).
				</li>
			</ol>

			<h2>Where other engines still win (and important caveats)</h2>
			<p>
				No single CRDT benchmark represents every workload. Being upfront about
				the nuances makes the data actually useful when choosing a stack:
			</p>
			<ul>
				<li>
					<strong>Two-peer offline merge:</strong> On{" "}
					<code>offline-merge/100-per-peer</code> (200 total offline scalar
					edits merged at once), Yjs V1 (<code>65.17 µs</code>, 75 B) and Yjs V2
					(<code>79.04 µs</code>, 97 B) beat Pulsify (<code>131.54 µs</code>,
					176 B). Yjs’s run-length compressed struct store is exceptionally
					compact for contiguous single-actor edit bursts, and Pulsify validates
					every incoming operation against the compiled schema before applying
					it.
				</li>
				<li>
					<strong>16-peer map conflict:</strong> <code>json-joy</code> edges out
					Pulsify on <code>upstream-map-conflict/16-peers</code> (
					<code>60.00 µs</code> vs. <code>70.71 µs</code>), though Pulsify’s
					wire payload is less than half the size (464 B vs. 1,024 B).
				</li>
				<li>
					<strong>History retention differs by engine:</strong> Pulsify keeps
					exact causal journals at the producer and can send condensed scalar
					state while retaining separate state/history vectors; Yjs runs with
					its default GC enabled; Loro retains full time-travel history in its
					snapshots (which makes its payloads larger but gives time-travel out
					of the box).
				</li>
				<li>
					<strong>Not measured in this suite:</strong> Character-by-character
					text editing traces, native Rust (non-WASM) Loro performance, and
					6,000-actor stress tests are outside this structured-document suite.
				</li>
			</ul>
			<Note>
				The complete methodology, independent audit notes and database load
				benchmarks (PostgreSQL, SQLite, RocksDB, LMDB and more) are published on
				the <a href="/benchmarks">benchmarks page</a> and in the repository’s{" "}
				<code>benchmarks/</code> directory.
			</Note>

			<h2>Run the benchmarks yourself</h2>
			<p>
				Every number in this post is reproducible locally in under a minute:
			</p>
			<CodeBlock title="terminal" code={reproduce} />
			<p>
				Want to see what makes Pulsify both fast and safe? Read{" "}
				<a href="/blog/the-first-typed-crdt-engine">A typed CRDT engine</a> or
				see how Pulsify scales sync storage in{" "}
				<a href="/blog/one-database-per-user-scalability">
					One database per user
				</a>
				.
			</p>
		</>
	);
}
