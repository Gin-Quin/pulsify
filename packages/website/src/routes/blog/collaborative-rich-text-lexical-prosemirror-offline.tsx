import { CodeBlock } from "~/components/CodeBlock";
import { Note } from "~/components/DocsLayout";

const noteSchema = `import { array, definePulse, object, richText } from "pulsify-core";

export const Note = definePulse("Note", object({
  title: "string",       // atomic register for the document title
  body: richText(),      // collaborative formatted Unicode rich text
  comments: array(object({
    from: "string",      // persistent CRDT anchor
    to: "string",        // persistent CRDT anchor
    text: "string",
  })),
})).materialize();`;

const prosemirrorBinding = `import { bindProseMirror, undo, redo } from "pulsify-prosemirror";
import { EditorState } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { schema } from "prosemirror-schema-basic";
import { keymap } from "prosemirror-keymap";

const view = new EditorView(document.querySelector("#editor")!, {
  state: EditorState.create({
    schema,
    plugins: [
      keymap({
        "Mod-z": undo,
        "Mod-Shift-z": redo,
        "Mod-y": redo,
      }),
    ],
  }),
});

// Bind the ProseMirror view to the richText() field with live remote cursors.
const binding = bindProseMirror(view, note.body, {
  selection: { name: "Ada", color: "#3df5e0" },
  onError: (error) => console.error(error),
});`;

const lexicalBinding = `import { bindLexical } from "pulsify-lexical";
import { createEditor } from "lexical";
import { registerRichText } from "@lexical/rich-text";

const editor = createEditor({ namespace: "Notes", onError: console.error });
editor.setRootElement(document.querySelector("#editor"));
const unregister = registerRichText(editor);

const binding = bindLexical(editor, note.body, {
  schemaId: "notes:v1",
  undoDelay: 300,
  selection: { name: "Grace", color: "#e879f9" },
  onError: (error) => console.error(error),
});

// Collaborative undo and redo revert only local changes.
binding.undo();
binding.redo();`;

const historyFactory = `import { createPulsifyHistory } from "pulsify-prosemirror"; // or "pulsify-lexical"

const history = createPulsifyHistory({ undoDelay: 300, maxUndo: 100 });
const binding = bindProseMirror(view, note.body, { history });

history.subscribe(() => {
  undoButton.disabled = !history.canUndo;
  redoButton.disabled = !history.canRedo;
});`;

const anchorsCode = `// Capture a ProseMirror selection as stable anchors that survive any edit.
const { from, to } = view.state.selection;
note.comments.push({
  from: binding.anchorAt(from),
  to: binding.anchorAt(to),
  text: "Clarify this paragraph?",
});

// Later, on any peer, even after paragraphs above are edited or inserted:
const startPos = binding.positionOf(comment.from);
const endPos = binding.positionOf(comment.to);`;

const codemirrorCode = `import { definePulse, object, plainText } from "pulsify-core";
import { bindCodeMirror } from "pulsify-codemirror";
import { EditorView, basicSetup } from "codemirror";

const SourceFile = definePulse("SourceFile", object({
  code: plainText(),
})).materialize();

const view = new EditorView({ extensions: [basicSetup], parent });
const binding = bindCodeMirror(view, file.code);`;

export default function CollaborativeRichTextLexicalProsemirrorOffline() {
	return (
		<>
			<p>
				Collaborative rich text is the feature that introduces most teams to
				CRDTs, and it is also the feature with the most hidden edge cases.
				Syncing characters is only step one. Real editors also need bold and
				italic formatting, nested blocks, offline merging, live remote cursors,
				inline comment anchors and collaborative undo/redo that never erases a
				teammate’s work.
			</p>
			<p>
				Most guides immediately pull in Yjs plus three community plugins and
				custom WebSocket glue. Pulsify ships dedicated bindings for{" "}
				<strong>ProseMirror</strong>, <strong>Lexical</strong> and{" "}
				<strong>CodeMirror</strong> directly over its native{" "}
				<code>richText()</code> and <code>plainText()</code> CRDT fields, while
				keeping <code>pulsify-core</code> free of any editor dependency.
			</p>

			<h2>One typed document holding both rich text and structured metadata</h2>
			<p>
				Real collaborative documents are rarely just text. A Notion page or
				Google Doc carries a title, tags, permissions, inline comments and rich
				body content together. In Pulsify, <code>richText()</code> is simply a
				field inside your typed schema:
			</p>
			<CodeBlock title="note.ts" code={noteSchema} />
			<p>
				Under the hood, <code>richText()</code> uses native character operations
				(counting Unicode code points), attribute registers for formatting marks
				and hidden structural anchors for blocks. Your title remains a simple
				atomic register, while your comments array lives in the same
				synchronized pulse.
			</p>

			<h2>Binding ProseMirror or Lexical in a few lines</h2>
			<p>
				With <code>pulsify-prosemirror</code>, normal ProseMirror transactions
				flow straight into <code>note.body</code> and out to every connected
				peer (or into local IndexedDB/SQLite while offline):
			</p>
			<CodeBlock title="prosemirror.ts" code={prosemirrorBinding} />
			<p>
				Prefer Meta’s Lexical? <code>pulsify-lexical</code> binds directly to a
				vanilla Lexical editor with the exact same underlying{" "}
				<code>richText()</code> field and collaborative features:
			</p>
			<CodeBlock title="lexical.ts" code={lexicalBinding} />

			<h2>Why collaborative undo/redo is hard (and how Pulsify handles it)</h2>
			<p>
				In a single-player editor, pressing <code>Cmd+Z</code> simply pops the
				last snapshot off a local stack. In a multiplayer editor, that breaks
				immediately: if Alice writes paragraph 1, Bob writes paragraph 2, and
				Alice presses <code>Cmd+Z</code>, reverting to an earlier document
				snapshot would wipe out Bob’s paragraph.
			</p>
			<p>
				Both <code>pulsify-prosemirror</code> and <code>pulsify-lexical</code>{" "}
				ship the same <code>createPulsifyHistory()</code> plugin. It maintains a
				per-user local undo/redo stack grouped by typing cadence (
				<code>undoDelay</code>) and translates each undo into synchronized
				inverse CRDT operations. Alice undoes only her own edits, Bob’s
				concurrent text stays untouched, and every peer converges cleanly.
			</p>
			<CodeBlock title="history.ts" code={historyFactory} />

			<h2>Live remote cursors and edit-proof comment anchors</h2>
			<p>
				Passing <code>{"selection: { name, color }"}</code> to{" "}
				<code>bindProseMirror()</code> or <code>bindLexical()</code> broadcasts
				your cursor and selection over Pulsify’s ephemeral{" "}
				<a href="/docs/presence">presence channel</a> and draws remote carets
				automatically, without polluting document history or billing storage.
			</p>
			<p>
				For persistent highlights like inline comments or suggestions, raw
				integer character offsets break the second someone types above the
				comment. Instead, Pulsify exposes stable CRDT anchors as plain strings
				you can store right inside your pulse:
			</p>
			<CodeBlock title="anchors.ts" code={anchorsCode} />
			<p>
				No matter how many paragraphs are inserted or deleted above the comment,
				even while offline, <code>binding.positionOf()</code> (or{" "}
				<code>binding.pointOf()</code> in Lexical) resolves the anchor back to
				its exact live position on every peer.
			</p>

			<h2>Need a collaborative code editor instead?</h2>
			<p>
				When you want plain code or Markdown without rich formatting marks, use{" "}
				<code>plainText()</code> (UTF-16 code units, matching JavaScript strings
				and CodeMirror offsets) with <code>pulsify-codemirror</code>:
			</p>
			<CodeBlock title="codemirror.ts" code={codemirrorCode} />
			<Note>
				Try Pulsify’s ProseMirror binding right now in the{" "}
				<a href="/demos/docs">live Docs demo</a>: open it in two tabs, turn off
				your network, edit the same paragraph on both sides, press undo on one
				tab, and reconnect to watch everything merge.
			</Note>

			<h2>Next steps</h2>
			<ul>
				<li>
					Explore the full <a href="/docs/editors">Rich text editors docs</a>
				</li>
				<li>
					Add offline browser or desktop storage with{" "}
					<a href="/docs/local-persistence">Local persistence</a>
				</li>
				<li>
					Build nested document outlines with{" "}
					<a href="/blog/collaborative-array-moves-and-movable-trees">
						Collaborative array moves and movable trees
					</a>
				</li>
			</ul>
		</>
	);
}
