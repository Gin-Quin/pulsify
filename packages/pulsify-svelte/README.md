# pulsify-svelte

Svelte reactivity for Pulsify documents, with no dependency besides Svelte 5
and `pulsify-core`.

```svelte
<script lang="ts">
  import { loadSveltePulse } from "pulsify-svelte";
  import { Note } from "./note";

  let { id }: { id: string } = $props();
  // Top-level await needs `compilerOptions.experimental.async` in Svelte 5.
  const note = $derived(await loadSveltePulse(Note, id));
</script>

<input bind:value={note.title} />
<ul>
  {#each note.tags as tag}<li>{tag}</li>{/each}
</ul>
<button onclick={() => note.tags.push("new")}>Add tag</button>
```

`new SveltePulse(pulse)` returns a view of the live pulse whose reads Svelte
tracks with fine-grained dependencies, as `SvelteMap` does for a `Map`.
Templates, `$derived` and `$effect` re-run only when a value, key, structure or
sub-pulse reference they read changes, after a local or remote edit. Writes go
straight to the pulse.

- `await loadSveltePulse(definition, id, options?)` is
  `new SveltePulse(await loadPulse(…))`.
- `createSveltePulse(definition, input, options?)` is
  `new SveltePulse(createPulse(…))`.

- Nested objects, arrays, maps, counters, plain/rich text, trees and tree nodes
  are views too, so a component that receives `note.author`, an array item or a
  tree node stays up to date without re-running on unrelated sibling edits.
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
- There is one view per pulse, so `new SveltePulse(pulse)` returns the same
  object every time, and it can be called anywhere: in a component, a module
  or an event handler. The pulse and each individual read slot are subscribed
  to only while a template, `$derived` or `$effect` reads them, and detach
  automatically on teardown or conditional branch drops.
- Do not use `$state(pulse)`, and keep a view in `$state.raw`, not `$state`:
  Svelte copies what `$state` holds into its own state, so remote changes never
  show and writes never reach the pulse.
- Pulses live on the client: never create or load one during server
  rendering.

## Presence

```svelte
<script lang="ts">
  import { SveltePresence } from "pulsify-svelte";

  let { project } = $props();
  const cursors = new SveltePresence(project, Cursor); // a definePresence channel
</script>

<div onpointermove={(e) => cursors.set({ x: e.clientX, y: e.clientY })}>
  {#each cursors.others as { peer, state } (peer)}
    <i style:left="{state.x}px" style:top="{state.y}px"></i>
  {/each}
</div>
```

`new SveltePresence(pulse, channel)` joins the channel. Its `others` and
`mine` are tracked by templates, `$derived` and `$effect`; `set(state)`
publishes this session's state.

- Created while a component initializes, it leaves the channel when the
  component is destroyed. Created anywhere else, call `leave()` yourself.
- Joins are counted: several components can use the same channel.
