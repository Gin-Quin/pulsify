import { CodeBlock } from "~/components/CodeBlock";
import { Note } from "~/components/DocsLayout";

const naiveBug = `// The classic CRDT drag-and-drop trap:
const [card] = column.cards.splice(oldIndex, 1); // deletes the card node
column.cards.splice(newIndex, 0, card);          // inserts a brand-new clone

// Meanwhile, an offline teammate renamed that card.
// On sync, their edit targeted the deleted node and vanishes silently.`;

const arrayMoveCode = `import { array, arrayOperations, createPulse, definePulse, object } from "pulsify-core";

const Column = definePulse("Column", object({
  cards: array(object({ title: "string", done: "boolean" })),
})).materialize();

const column = createPulse(Column, {
  cards: [
    { title: "Design schema", done: true },
    { title: "Add drag and drop", done: false },
    { title: "Ship release", done: false },
  ],
});

const cardRef = column.cards[1]!;

// Move index 1 to index 0 while preserving CRDT node identity.
arrayOperations(column.cards).move(1, 0);

// Move a contiguous block of 2 items starting at index 0 to final index 1.
arrayOperations(column.cards).move(0, 1, 2);

// cardRef is still valid, and concurrent edits to cardRef.title merge cleanly.
cardRef.done = true;`;

const movableTreeCode = `import { createPulse, definePulse, object, richText, tree } from "pulsify-core";

const Outline = definePulse("Outline", object({
  nodes: tree(object({
    title: "string",
    body: richText(),
  })),
})).materialize();

const doc = createPulse(Outline, { nodes: {} });

const chapter = doc.nodes.createNode({ title: "Chapter 1", body: "Intro" });
const section = chapter.createNode({ title: "Section A", body: "Draft" });
const appendix = doc.nodes.createNode({ title: "Appendix", body: "" });

// Reparent section under appendix at index 0. Its subtree and proxies stay alive.
section.move(appendix, 0);
section.data.body.insert(5, " updated");

// Or reorder relative to siblings (adopting the sibling's parent automatically).
section.moveBefore(chapter);
section.moveAfter(appendix);

// Read the projected ordered hierarchy anytime.
const roots = doc.nodes.roots();
const children = appendix.children();
const hierarchy = doc.nodes.toJSON();`;

export default function CollaborativeArrayMovesAndMovableTrees() {
	return (
		<>
			<p>
				Reorderable lists and nested hierarchies are everywhere in collaborative
				software: Kanban boards, playlists, sidebar folders, document outliners
				and design-tool layer trees. They are also where basic CRDTs break down
				fastest.
			</p>
			<p>
				Most list CRDTs only support insert and delete. When a developer builds
				drag-and-drop on top of them, they remove an item at index{" "}
				<code>from</code> and insert a copy at index <code>to</code>. That looks
				fine in single-player testing, and silently destroys data in
				multiplayer.
			</p>
			<p>
				Pulsify ships both <strong>identity-preserving array moves</strong> and{" "}
				<strong>generic ordered movable trees</strong> as first-class CRDT
				primitives.
			</p>

			<h2>Why delete-plus-insert breaks collaborative boards</h2>
			<CodeBlock title="naive-move.ts" code={naiveBug} />
			<p>
				When you fake a move with <code>splice</code> delete and insert, two
				things go wrong as soon as two people work concurrently:
			</p>
			<ol>
				<li>
					<strong>Lost concurrent edits:</strong> Alice moves a card to the top
					of the column while Bob is offline editing its description. Because
					Alice deleted the original CRDT node and inserted a fresh copy, Bob’s
					edit lands on a dead tombstone.
				</li>
				<li>
					<strong>Ghost duplicates:</strong> Alice and Bob both drag the same
					card to different positions while offline. Each deletes the original
					and inserts a copy, so when they reconnect the card appears twice.
				</li>
			</ol>

			<h2>Identity-preserving array moves in Pulsify</h2>
			<p>
				Pulsify’s <code>arrayOperations(list).move(from, to, count?)</code>{" "}
				records a native move operation using RGA position tokens that point
				back to the original element node. Objects, nested arrays and{" "}
				<code>richText()</code> fields inside the moved item keep their exact
				CRDT identity and live JavaScript proxy references.
			</p>
			<CodeBlock title="kanban-move.ts" code={arrayMoveCode} />
			<p>Every concurrent edge case resolves deterministically on all peers:</p>
			<ul>
				<li>
					<strong>Concurrent moves of the same item:</strong> Resolve to a
					single position by LWW order (Lamport timestamp, actor ID, then actor
					clock). The item never duplicates.
				</li>
				<li>
					<strong>Concurrent move + nested edit:</strong> Both survive. The
					edited fields remain attached to the moved item in its winning slot.
				</li>
				<li>
					<strong>Concurrent move + delete:</strong> Deletion wins over every
					move of that element, preventing zombie resurrections.
				</li>
				<li>
					<strong>Block moves:</strong> Moving a range of items commits as a
					single operation while resolving overlapping concurrent moves per
					element cleanly regardless of message arrival order.
				</li>
			</ul>

			<h2>Generic ordered movable trees</h2>
			<p>
				Sidebar folders, Notion-style page hierarchies and Figma layer trees add
				a harder problem on top of ordering: <strong>reparenting</strong>. If
				Alice drags folder A into folder B while Bob is offline dragging folder
				B into folder A, both moves were completely valid locally, yet merging
				them naively creates an infinite cycle (<code>A -&gt; B -&gt; A</code>)
				that disconnects both subtrees from the root.
			</p>
			<p>
				Pulsify’s <code>tree(elementSchema)</code> is a generic, typed,
				codec-compatible CRDT schema that works with any payload: primitives,
				objects, arrays, rich text, or even nested trees.
			</p>
			<CodeBlock title="outline.ts" code={movableTreeCode} />

			<h2>How Pulsify keeps movable trees fast and cycle-free</h2>
			<p>
				Under the hood, a Pulsify <code>tree()</code> stores nodes in a flat
				ID-keyed map. Each node holds three things: its typed collaborative{" "}
				<code>data</code>, an atomic <code>location</code> register pairing{" "}
				<code>(parent, position)</code>, and a permanent <code>deleted</code>{" "}
				flag.
			</p>
			<ul>
				<li>
					<strong>Subtrees stay intact on reparenting:</strong> Moving a folder
					only updates one atomic <code>location</code> register. Every child
					node and every nested <code>data</code> proxy survives untouched.
				</li>
				<li>
					<strong>Dense fractional sibling keys:</strong> Sibling ordering uses
					dense fractional position keys with actor and clock suffixes, so
					concurrent insertions at the same index stay uniquely ordered and
					always leave room for future insertions between them.
				</li>
				<li>
					<strong>Deterministic cycle breaking:</strong> Local moves into a
					node’s own subtree throw immediately before committing. When two
					concurrent remote moves form a cycle, the projected view
					deterministically cuts the parent edge of the lexicographically
					smallest node ID in each cycle, keeping every node reachable and
					guaranteeing identical trees on every replica.
				</li>
			</ul>
			<Note>
				Want to test concurrent drag-and-drop yourself? Open the live{" "}
				<a href="/demos/board">Pulsify Kanban Board demo</a> in two browser
				windows, disconnect one tab, reorder and edit the same cards, then
				reconnect.
			</Note>

			<h2>Build multiplayer lists and outliners with confidence</h2>
			<ul>
				<li>
					See the full array and tree API in{" "}
					<a href="/docs/values">Value types</a>
				</li>
				<li>
					Try the interactive <a href="/demos/board">Kanban board demo</a>
				</li>
				<li>
					Learn how Pulsify validates every move and payload in{" "}
					<a href="/blog/the-first-typed-crdt-engine">
						The first typed CRDT engine
					</a>
				</li>
			</ul>
		</>
	);
}
