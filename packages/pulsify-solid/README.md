# pulsify-solid

Solid reactivity for Pulsify documents, with no dependency besides Solid and
`pulsify-core`.

```tsx
import { For, Show } from "solid-js";
import { createPulseResource } from "pulsify-solid";
import { Note } from "./note";

export function NotePage(props: { id: string }) {
  const [note] = createPulseResource(Note, () => props.id);
  return (
    <Show when={note()} fallback={<p>Loading…</p>}>
      {(note) => (
        <>
          <input value={note().title} onInput={(e) => (note().title = e.currentTarget.value)} />
          <ul>
            <For each={note().tags}>{(tag) => <li>{tag}</li>}</For>
          </ul>
          <button onClick={() => note().tags.push("new")}>Add tag</button>
        </>
      )}
    </Show>
  );
}
```

`createPulseResource(definition, id, options?)` is `createResource` for a
pulse: it loads the pulse of an ID, and again when the ID changes.
`createPulseSignal()` is a signal for a pulse you create. Both hold the view
that `createMutablePulse(pulse)` returns: a view of the live pulse whose reads
Solid tracks with fine-grained dependencies, as `createMutable` does for a
plain object. JSX, memos and effects re-run only when a value, key, structure
or sub-pulse reference they read changes, after a local or remote edit. Writes
go straight to the pulse.

- Nested objects, arrays, maps, counters, plain/rich text, trees and tree nodes
  are views too, so a component that receives `note.author`, an array item or a
  tree node stays up to date without re-running on unrelated sibling edits.
  They keep their identity, so `<For>` keeps its rows (and reorders via
  `arrayOperations(arr).move` update `<For>` without recreating rows).
- Key enumeration (`Object.keys`, `map.size`, `map.keys()`) and key presence
  (`"k" in obj`, `Object.hasOwn`, `map.has`) re-run only when keys are added or
  removed, not when an existing key's value changes.
- Intentional boundaries: `PlainText` and `RichText` track per text field (bind
  editors with `pulsify-prosemirror`, `pulsify-lexical` or `pulsify-codemirror`
  for incremental edits), `Counter` tracks per counter, `Tree` structure methods
  (`roots`, `nodes`, `getNode`, `parent`, `children`, `index`) track per tree
  while `node.data` fields track individually, and `restorePulse` invalidates
  all active readers of the pulse.
- A sub-pulse read through a view, `handle.pulse`, is tracked by its own ID and
  returns a view of the child tracked on its own. Loading or destroying one
  child only notifies readers of that `handle.pulse`.
- Multi-field updates from one commit or remote sync batch are flushed inside
  Solid's `batch`, so effects run once with consistent state.
- There is one view per pulse and `createMutablePulse` can be called anywhere:
  in a component, a module or an event handler. Subscriptions attach lazily
  while effects or memos read the view and detach when those owners dispose or
  when `destroyPulse` is called.
- Pulses live on the client: never create or load one during server
  rendering. `createPulseResource` fails on the server.

## Presence

```tsx
import { createPulsePresence } from "pulsify-solid";

function Cursors(props: { project: ProjectPulse }) {
  const cursors = createPulsePresence(props.project, Cursor); // a definePresence channel
  return (
    <div onPointerMove={(e) => cursors.set({ x: e.clientX, y: e.clientY })}>
      <For each={cursors.others}>
        {({ state }) => <i style={{ left: `${state.x}px`, top: `${state.y}px` }} />}
      </For>
    </div>
  );
}
```

`createPulsePresence(pulse, channel)` joins the channel and returns an object
whose `others` and `mine` are tracked, with `set(state)` and `leave()`.

- Created under an owner (a component, a root), it leaves the channel when
  the owner is disposed. Created elsewhere, call `leave()` yourself.
- A peer whose state did not change keeps the same object, so `<For>` keeps
  its row.
- Joins are counted: several components can use the same channel.
