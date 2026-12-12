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

			<Note>
				Updated on December 12, 2026 for Pulsify 21, which sends a document as
				its current state by default and keeps exact history only where you ask
				for it. Every table now comes from the Pulsify 21 run, and a new section
				measures a document after a long collaborative session.
			</Note>
			<h2>Test setup and methodology</h2>
			<p>
				Every number below comes from our December 12, 2026 run, archived in the
				repository. The <a href="/benchmarks">live benchmarks page</a> shows the
				same run in Chrome Headless, Node and Bun. This article quotes Bun. The
				setup of this run:
			</p>
			<ul>
				<li>
					<strong>Hardware &amp; runtime:</strong> Apple M4 (10 cores, arm64),
					Bun 1.4.4.
				</li>
				<li>
					<strong>Versions:</strong> Pulsify 21 (<code>@gin-quin/codec</code>{" "}
					3.0.0), <code>json-joy</code> 18.28.0, <code>yjs</code> 13.6.33 (V2
					primary, V1 also timed), <code>loro-crdt</code> 1.17.1 (
					<code>wasm-nodejs</code>).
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
								<strong>246.42</strong>
							</td>
							<td>449.42</td>
							<td>313.55</td>
							<td>3,090.48</td>
							<td>-</td>
						</tr>
						<tr>
							<td>
								<code>create+encode/1000</code>
							</td>
							<td>
								<strong>284.54</strong>
							</td>
							<td>690.89</td>
							<td>462.63</td>
							<td>4,685.22</td>
							<td>486.98</td>
						</tr>
						<tr>
							<td>
								<code>export-first/1000</code>
							</td>
							<td>
								<strong>34.03</strong>
							</td>
							<td>266.52</td>
							<td>167.00</td>
							<td>1,617.69</td>
							<td>186.95</td>
						</tr>
						<tr>
							<td>
								<code>export-repeat/1000</code>
							</td>
							<td>
								<strong>3.46</strong>
							</td>
							<td>242.88</td>
							<td>146.23</td>
							<td>39.28</td>
							<td>182.48</td>
						</tr>
						<tr>
							<td>
								<code>mutate/history-0</code>
							</td>
							<td>0.22</td>
							<td>
								<strong>0.21</strong>
							</td>
							<td>0.77</td>
							<td>1.16</td>
							<td>-</td>
						</tr>
						<tr>
							<td>
								<code>mutate/history-5000</code>
							</td>
							<td>
								<strong>0.19</strong>
							</td>
							<td>0.22</td>
							<td>0.76</td>
							<td>1.19</td>
							<td>-</td>
						</tr>
						<tr>
							<td>
								<code>edit+encode/10</code>
							</td>
							<td>
								<strong>0.80</strong>
							</td>
							<td>1.97</td>
							<td>4.38</td>
							<td>6.74</td>
							<td>1.80</td>
						</tr>
						<tr>
							<td>
								<code>delta-roundtrip/10</code>
							</td>
							<td>
								<strong>2.03</strong>
							</td>
							<td>3.00</td>
							<td>6.31</td>
							<td>13.49</td>
							<td>3.13</td>
						</tr>
						<tr>
							<td>
								<code>delta-roundtrip/1000</code>
							</td>
							<td>
								<strong>3.16</strong>
							</td>
							<td>107.82</td>
							<td>16.01</td>
							<td>23.11</td>
							<td>12.42</td>
						</tr>
						<tr>
							<td>
								<code>initial-load+materialize/1000</code>
							</td>
							<td>
								<strong>327.70</strong>
							</td>
							<td>635.80</td>
							<td>526.81</td>
							<td>1,652.21</td>
							<td>619.96</td>
						</tr>
						<tr>
							<td>
								<code>offline-merge/100-per-peer</code>
							</td>
							<td>17.95</td>
							<td>24.73</td>
							<td>23.72</td>
							<td>138.06</td>
							<td>
								<strong>16.32</strong>
							</td>
						</tr>
						<tr>
							<td>
								<code>upstream-map-conflict/16-peers</code>
							</td>
							<td>34.96</td>
							<td>
								<strong>26.45</strong>
							</td>
							<td>51.79</td>
							<td>302.61</td>
							<td>40.35</td>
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
							<td>
								<strong>24 B</strong>
							</td>
							<td>59 B</td>
							<td>33 B</td>
							<td>87 B</td>
							<td>24 B</td>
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
							<td>
								<strong>66 B</strong>
							</td>
							<td>139 B</td>
							<td>97 B</td>
							<td>1,624 B</td>
							<td>75 B</td>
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

			<h2>After a long session: the aged document</h2>
			<p>
				Small scenarios flatter every engine. Real documents age: they collect
				thousands of edits, peers go offline, and newcomers download whatever
				the document has become. So the suite also replays one long session. 8
				peers edit a 100-item document offline in 20 rounds of 50 edits each and
				merge through a ninth peer after every round: 7,500 edits in total. One
				peer leaves halfway and comes back at the end. Times are in{" "}
				<strong>ms</strong>, sizes in bytes:
			</p>
			<div class={blog.tableWrap}>
				<table>
					<thead>
						<tr>
							<th>Engine</th>
							<th>Bytes exchanged</th>
							<th>Export</th>
							<th>Session</th>
							<th>Open</th>
							<th>Catch up</th>
						</tr>
					</thead>
					<tbody>
						<tr>
							<td>Pulsify</td>
							<td>
								<strong>615,855 B</strong>
							</td>
							<td>
								<strong>18,591 B</strong>
							</td>
							<td>
								<strong>56.7</strong>
							</td>
							<td>
								<strong>0.60</strong>
							</td>
							<td>
								<strong>0.90</strong>
							</td>
						</tr>
						<tr>
							<td>json-joy</td>
							<td>1,837,175 B</td>
							<td>24,551 B</td>
							<td>137.4</td>
							<td>0.96</td>
							<td>2.40</td>
						</tr>
						<tr>
							<td>Yjs V2</td>
							<td>934,403 B</td>
							<td>45,100 B</td>
							<td>105.1</td>
							<td>3.31</td>
							<td>2.90</td>
						</tr>
						<tr>
							<td>Loro WASM</td>
							<td>958,164 B</td>
							<td>120,980 B</td>
							<td>327.7</td>
							<td>1.39</td>
							<td>7.26</td>
						</tr>
					</tbody>
				</table>
			</div>
			<p>
				This is where Pulsify 21 changed the most. A newcomer no longer replays
				every edit: it receives the current state of the document, 18.6 KB here
				against 383 KB with Pulsify 20, and opens it in 0.6 ms instead of 8.2
				ms. Plain fields keep only their winning value, so the size of a
				document follows its content, not its age.
			</p>
			<p>
				History stays available where you ask for it. Wrap a field, or the whole
				document, in <code>versioned()</code> and Pulsify keeps every edit in a
				compact columnar history, so any past version can be rebuilt. On the
				same session with full history in every engine (Yjs cannot rebuild an
				arbitrary past version and is left out):
			</p>
			<div class={blog.tableWrap}>
				<table>
					<thead>
						<tr>
							<th>Engine</th>
							<th>Bytes exchanged</th>
							<th>Export</th>
							<th>Session</th>
							<th>Open</th>
							<th>Catch up</th>
							<th>Past version</th>
						</tr>
					</thead>
					<tbody>
						<tr>
							<td>Pulsify</td>
							<td>
								<strong>853,038 B</strong>
							</td>
							<td>
								<strong>119,432 B</strong>
							</td>
							<td>160.7</td>
							<td>5.09</td>
							<td>9.91</td>
							<td>6.81</td>
						</tr>
						<tr>
							<td>json-joy</td>
							<td>1,571,362 B</td>
							<td>248,394 B</td>
							<td>
								<strong>119.8</strong>
							</td>
							<td>6.75</td>
							<td>
								<strong>5.45</strong>
							</td>
							<td>
								<strong>2.57</strong>
							</td>
						</tr>
						<tr>
							<td>Loro WASM</td>
							<td>958,164 B</td>
							<td>120,980 B</td>
							<td>309.5</td>
							<td>
								<strong>1.39</strong>
							</td>
							<td>7.25</td>
							<td>16.37</td>
						</tr>
					</tbody>
				</table>
			</div>
			<p>
				With full history, Pulsify sends the fewest bytes, but it is not the
				fastest everywhere: json-joy rebuilds a past version and catches up
				faster, and Loro opens its snapshot faster. In Chrome, Pulsify runs the
				whole session fastest (203 ms against 244 ms for json-joy and 344 ms for
				Loro).
			</p>
			<h2>Why a pure TypeScript engine beats WASM on JS workloads</h2>
			<p>
				It surprises many developers to see a pure JavaScript/TypeScript engine
				outperform a Rust-compiled WASM CRDT (Loro) by 5× to 15× on structured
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
					<code>3.46 µs</code> for 1,000 items).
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
					edits merged at once), Yjs V1 (<code>16.32 µs</code>) edges out
					Pulsify (<code>17.95 µs</code>), though Pulsify now sends the fewest
					bytes (66 B against 75 B). Pulsify validates every incoming operation
					against the compiled schema before applying it.
				</li>
				<li>
					<strong>16-peer map conflict:</strong> <code>json-joy</code> beats
					Pulsify on <code>upstream-map-conflict/16-peers</code> (
					<code>26.45 µs</code> vs. <code>34.96 µs</code>), though Pulsify’s
					wire payload is less than half the size (464 B vs. 1,024 B).
				</li>
				<li>
					<strong>Full history:</strong> On a long session where every engine
					keeps its whole history, json-joy catches up and rebuilds past
					versions faster, and Loro opens its snapshot faster. Pulsify keeps the
					smallest payloads.
				</li>
				<li>
					<strong>History retention differs by engine:</strong> Pulsify sends
					the current state by default and keeps exact history for{" "}
					<code>versioned()</code> fields and text; Yjs runs with its default GC
					enabled; Loro retains full time-travel history in its snapshots (which
					makes its payloads larger but gives time-travel out of the box).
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
				Every number in this post is reproducible locally, in about a quarter of
				an hour for all three runtimes:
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
