# pulsify-vue

Vue reactivity for Pulsify documents, with no dependency besides Vue 3 and
`pulsify-core`.

```vue
<script setup lang="ts">
import { loadReactivePulse } from "pulsify-vue";
import { Note } from "./note";

const props = defineProps<{ id: string }>();
// Top-level await: render this component under <Suspense>.
const note = await loadReactivePulse(Note, props.id);
</script>

<template>
  <input v-model="note.title" />
  <ul>
    <li v-for="(tag, i) in note.tags" :key="i">{{ tag }}</li>
  </ul>
  <button @click="note.tags.push('new')">Add tag</button>
</template>
```

`reactivePulse(pulse)` returns a view of the live pulse whose reads Vue tracks
with fine-grained dependencies, as `reactive` does for a plain object.
Templates, `computed` and watchers re-run only when a value, key, structure or
sub-pulse reference they read changes, after a local or remote edit. Writes go
straight to the pulse.

- `await loadReactivePulse(definition, id, options?)` is
  `reactivePulse(await loadPulse(…))`.
- `createReactivePulse(definition, input, options?)` is
  `reactivePulse(createPulse(…))`.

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
- There is one view per pulse and `reactivePulse` can be called anywhere: in
  `setup`, a module or an event handler. It follows the pulse until
  `destroyPulse`. Vue's default scheduler batches multi-field updates from one
  commit or remote sync; `flush: "sync"` watchers run synchronously per changed
  dependency against the already-committed state.
- Do not use `reactive(pulse)` or `ref(pulse)`: Vue does not proxy pulse
  objects, so nothing re-renders. A view can be kept in a `ref` or a
  `shallowRef`.
- Pulses live on the client: never create or load one during server
  rendering.

## Presence

```vue
<script setup lang="ts">
import { usePulsePresence } from "pulsify-vue";

const props = defineProps<{ project: ProjectPulse }>();
const cursors = usePulsePresence(props.project, Cursor); // a definePresence channel
</script>

<template>
  <div @pointermove="cursors.set({ x: $event.clientX, y: $event.clientY })">
    <i v-for="{ peer, state } in cursors.others" :key="peer"
       :style="{ left: state.x + 'px', top: state.y + 'px' }" />
  </div>
</template>
```

`usePulsePresence(pulse, channel)` joins the channel and returns an object
whose `others` and `mine` are tracked, with `set(state)` and `leave()`.

- Read `cursors.others` where you need it rather than destructuring it, as
  with `reactive`.
- Called in `setup` or any effect scope, it leaves the channel when the scope
  is disposed. Called elsewhere, call `leave()` yourself.
- Joins are counted: several components can use the same channel.
