# Loro Mirror

## Quick Start

Define a schema and instantiate a `Mirror` with a `LoroDoc`.

```ts
import { Mirror, schema } from "loro-mirror";
import { LoroDoc } from "loro-crdt";

const doc = new LoroDoc();

const appSchema = schema({
    // LoroMap: structured object
    settings: schema.LoroMap({
        title: schema.String({ defaultValue: "Docs" }),
        darkMode: schema.Boolean({ defaultValue: false }),
    }),
    // LoroList: array of items (use `$cid` from maps)
    todos: schema.LoroList(
        schema.LoroMap({
            text: schema.String(),
        }),
        (t) => t.$cid, // `$cid` reuses Loro container id (explained later)
    ),
    // LoroText: collaborative text (string in state)
    notes: schema.LoroText(),
});

const store = new Mirror({ doc, schema: appSchema });

// Read state
const state = store.getState();

// Update (return a new state) — synchronous; the next line sees the new state.
store.setState({
    ...state,
    settings: { ...state.settings, darkMode: true },
    todos: [...state.todos, { text: "Add milk" }],
    notes: "Hello, team!",
});

// Or mutate a draft (Immer-style)
store.setState((s) => {
    s.todos.push({ text: "Ship" });
    s.settings.title = "Project";
});

// Subscribe
const unsubscribe = store.subscribe((next, { source }) => {
    // source: "LORO" | "MIRROR" | "EPHEMERAL"
});
```

## Installation

```bash
npm install loro-mirror loro-crdt
```

## API Reference

Core structures first:

- LoroMap: Structured object synced to a Loro map. Update fields by setting plain JS values. Nested containers (maps/lists/text) are created automatically from schema.
- LoroList: Array of items. With an `idSelector`, Mirror performs minimal add/update/move/delete; without it, updates are by index.
- LoroText: Collaborative rich text represented as a string in state; Mirror calls `LoroText.update` on changes.

Trees are advanced usage; see Advanced: Trees at the end.

### Mirror

- Constructor: `new Mirror({ doc, schema?, initialState?, validateUpdates?=true, ignoreUnknownProperties?=false, debug?=false, checkStateConsistency?=false, inferOptions? })`
    - doc: LoroDoc to sync with
    - schema: Root schema; enables validation and typed defaults
    - initialState: The shape of roots that the doc lacks, and the values of `Ignore` fields. Nothing is written to the doc, so other content is not used; write it with `setState`.
    - validateUpdates: Validate on `setState`
    - ignoreUnknownProperties: Tolerate doc properties the schema does not declare (e.g. written by newer schema versions): undeclared root keys are mirrored into state and `validateUpdates` no longer fails on `Unknown property`. State stays the source of truth — unknown keys removed from state are deleted from the doc as usual.
    - debug: Verbose logging
    - checkStateConsistency: Extra runtime check that the doc-backed base state still matches `toNormalizedJson(doc)`, plus the [defaults](#default-values) of fields the doc lacks, after non-ephemeral `setState` updates
    - inferOptions: `{ defaultLoroText?: boolean; defaultMovableList?: boolean; mergeableMapChildContainers?: boolean }` for container inference and Map child-container creation
- Methods:
    - getState(): Current state
    - setState(updater | partial, options?): Mutate a draft or return a new object. Runs synchronously so downstream logic can immediately read the latest state. When `ephemeralStore` is configured, eligible changes are automatically routed through EphemeralStore. See [Ephemeral Patches](#ephemeral-patches) below.
        - If the doc has uncommitted operations, they are committed and mirrored first (notifying subscribers with source `LORO`), so the updater always sees the latest doc. Do not edit the doc inside the updater: if that changes the mirrored state, `setState` throws without writing.
        - If `setState` throws, neither the doc nor the state keeps any part of the update. If an error such as a throwing `encode` occurs after writing has started, the operations are undone, which leaves the attempt and its inverse in the doc history.
        - options: `{ tags?: string | string[]; origin?: string; timestamp?: number; message?: string; finalizeTimeout?: number }` — tags surface in subscriber metadata; commit metadata is forwarded to the underlying Loro commit; `finalizeTimeout` controls the debounce delay before ephemeral values auto-commit.
    - finalizeEphemeralPatches(): Immediately commit pending ephemeral patches to LoroDoc (e.g. on `mouseup`).
    - subscribe((state, metadata) => void): Subscribe; returns unsubscribe
        - metadata: `{ source: LORO | MIRROR | EPHEMERAL; tags?: string[] }`
    - dispose(): Remove all subscriptions. The Mirror stops following the doc, and ephemeral values that are not finalized are not written.

Types: `UpdateSource`, `UpdateMetadata`, `SetStateOptions`.

### Schema Builder

- Root: `schema({ ...fields })`
- Primitives: `schema.String`, `schema.Number`, `schema.Boolean`, `schema.Any`, `schema.Ignore`
- Containers (core):
    - `schema.LoroMap({ ...fields })`
    - `schema.LoroList(itemSchema, idSelector?)`
    - `schema.LoroText()`
- Containers (additional):
    - `schema.LoroMovableList(itemSchema, idSelector)` — emits move ops on reorder
    - `schema.LoroTree(nodeMapSchema)` — hierarchical data (advanced)
    - `schema.LoroMapRecord(valueSchema)` — dynamic key map with a single value schema
    - `schema.LoroMap({...}).catchall(valueSchema)` — mix fixed keys with a catchall value schema

Signatures:

- `schema.LoroMap(definition, options?)` — mirrored state always includes a read-only `$cid` field equal to the underlying Loro container id (applies to root/nested maps, list items, and tree node `data` maps).
- `schema.LoroList(itemSchema, idSelector?: (item) => string, options?)`
- `schema.LoroMovableList(itemSchema, idSelector: (item) => string, options?)`
- `schema.LoroText(options?)`
- `schema.LoroTree(nodeMapSchema, options?)`

SchemaOptions for any field: `{ required?: boolean; defaultValue?: unknown; description?: string; validate?: (value) => boolean | string }`.
Map-only option: `{ mergeableMapChildContainers?: boolean }` on `schema.LoroMap` or `schema.LoroMapRecord`.

Any options:

- `schema.Any({ defaultLoroText?: boolean; defaultMovableList?: boolean })`
    - `defaultLoroText` defaults to `false` for Any when omitted (primitive string), overriding the global `inferOptions.defaultLoroText`.
    - `defaultMovableList` inherits from the global inference options unless specified.

Mergeable Map child containers:

By default, child containers are created with `LoroMap.setContainer`. If two peers concurrently create a child container under the _same_ Map key (e.g. both first-write `records.note`), each peer's child gets a **distinct** container ID. Because the Map slot is last-writer-wins, one peer's child — and everything written into it — is silently dropped after sync.

**Mergeable containers** fix this: the child's identity is derived from its _logical position_ (parent container id + key + type) instead of the creating operation, so every peer's `ensureMergeable*` call resolves to the **same** CRDT object and their content merges. See <https://loro.dev/blog/mergeable-containers> for the full model.

Enable it on the parent Map when multiple peers may create the same child for the first time concurrently:

```ts
const appSchema = schema({
    records: schema.LoroMapRecord(
        schema.LoroMap({ entries: schema.LoroList(schema.String()) }),
        { mergeableMapChildContainers: true }, // ← opt in on the parent map
    ),
});

// docA.setState({ records: { note: { entries: ["A"] } } }) and
// docB.setState({ records: { note: { entries: ["B"] } } }) now converge to one
// `note` map whose `entries` contains both "A" and "B" after sync — instead of
// one peer's `note` clobbering the other's.
```

- Prefer configuring the parent Map: `schema.LoroMap(..., { mergeableMapChildContainers: true })` or `schema.LoroMapRecord(..., { mergeableMapChildContainers: true })`.
- `inferOptions.mergeableMapChildContainers` remains the schema-less/global fallback and defaults to `false` for backward-compatible document format and `LoroMap.setContainer` semantics.
- When enabled for a parent Map, new direct child containers under that `LoroMap`'s keys are created with Loro's `ensureMergeableMap/List/MovableList/Text/Tree` APIs, so concurrent first creation at the same parent/key/type shares one logical child container.
- Existing same-type child containers are reused as-is, including regular `setContainer` children from old data.
- All collaborating clients must use `loro-crdt >= 1.13.3` to interpret mergeable child markers. Older clients preserve the data as ordinary binary values but do not expose the mergeable child semantics.
- Concurrent first writes merge CRDT content rather than acting like LWW replacement. If two peers insert the same text or list item while offline, both writes can be visible after sync.
- Avoid very deep chains of mergeable child maps because mergeable container IDs encode the logical path and grow with depth.
- List items and tree nodes keep the existing `insertContainer`/node-data behavior because they are not identified by a stable Map key.

Reserved key `$cid`:

- `$cid` is injected into mirrored state for all `LoroMap` schemas; it is never written back to Loro and is ignored by diffs/updates. It’s useful as a stable identifier (e.g., `schema.LoroList(map, x => x.$cid)`).

### Validators & Helpers

- `validateSchema(schema, value)` — returns `{ valid: boolean; errors?: string[] }`
- `getDefaultValue(schema)` — default value inferred from schema/options
- `toNormalizedJson(doc)` — JSON matching Mirror’s state shape (e.g., Tree `meta` -> `data`)

### Default values

The state shows these defaults for fields that the doc lacks, for example because the doc is empty or was written with an older schema. Fields with `required: false` and no `defaultValue` stay absent.

- Defaults are not written to the doc when it is read or when other fields change, so they cannot overwrite what a peer sets concurrently. `doc.toJSON()` therefore lacks them.
- Assigning a field in a draft writes it, even if the value equals the default that it already shows: `mirror.setState((s) => { s.settings.theme = "light" })`.
- Assigning a new object to a map that is still empty in the doc stores every field you give, including those equal to a default: `mirror.setState({ settings: { theme: "light" } })`. If the map is not empty, fields that equal a default the doc lacks are not written, because they may come from `{ ...state.settings }`.
- A nested map that only exists as a default has no `$cid` until something is written to it.

### What `setState` does with unusual input

- Loro cannot store functions, `Date`, `Map`, `Set`, or `undefined` in a list. `setState` throws and names the place, and nothing is written. `undefined` in a map means that the field is absent. Use a [transform](../../README.md#schema-definition) for dates.
- Roots of a LoroDoc always exist. Removing an optional root, or setting it to `undefined` or `null`, empties it.
- Validation covers what an update changes. A value that a peer wrote and that does not match the schema stays in the state, but does not make other updates fail.
- The state never shares objects with the caller, so you can modify an object after passing it to `setState`.
- An updater must not be `async`. A return value that is not an object is ignored, so `(s) => s.list.push(item)` works.
- `setState` is ignored with a warning when it is called while Mirror announces a change from the doc, that is, in a subscriber that receives `source: "LORO"`. Defer it with `queueMicrotask`.
- If a subscriber throws, the others are still notified, and then `setState` throws that error. The update itself is done.
- Keys named `$cid` or `__proto__` that a peer wrote are left out of the state.

## Ephemeral Patches

When users drag or scale canvas elements, syncing every intermediate position through LoroDoc creates redundant editing history. Ephemeral patches solve this: pass an `EphemeralStore` and `setState` automatically routes temporary changes through it for real-time sync, then commits once to LoroDoc when the operation ends.

> **Key point:** Adding `ephemeralStore` to `MirrorOptions` changes how `setState` behaves. You don't need a separate API — the same `setState` call is used for both persistent and ephemeral updates.

### How `setState` changes with `ephemeralStore`

**Without `ephemeralStore`** (default):

```
setState(updater)  →  all changes  →  LoroDoc
```

**With `ephemeralStore`**:

```
setState(updater)  →  classify each change:
    primitive on existing Map key  →  EphemeralStore (temporary)
    everything else                →  LoroDoc (permanent)
```

A single `setState` call can write to both destinations in one invocation. `getState()` always returns the composed result (`LoroDoc + EphemeralStore overlay`), so callers don't need to know where each value lives.

### Routing rules

| Change type                                                                                               | Destination      | Example               |
| --------------------------------------------------------------------------------------------------------- | ---------------- | --------------------- |
| Primitive value (`string`, `number`, `boolean`, `null`) on an **existing key** of an **existing LoroMap** | `EphemeralStore` | `s.items[0].x = 100`  |
| New Map / new key / container value                                                                       | `LoroDoc`        | `s.items.push({...})` |
| List / Text / Tree operations                                                                             | `LoroDoc`        | `s.items.splice(...)` |

The rule is intentionally conservative: only simple value-swaps on known keys go to EphemeralStore. Anything structural always goes to LoroDoc. A field that the state only shows through its [default](#default-values) is not an existing key: its first value goes to LoroDoc.

### Setup

```ts
import { LoroDoc, EphemeralStore } from "loro-crdt";
import { Mirror, schema } from "loro-mirror";

const doc = new LoroDoc();
const eph = new EphemeralStore();

const mirror = new Mirror({
    doc,
    schema: mySchema,
    ephemeralStore: eph, // ← this changes setState behavior
});

// Network sync for ephemeral state (your responsibility)
eph.subscribeLocalUpdates((bytes) => channel.send(bytes));
channel.on("ephemeral", (bytes) => eph.apply(bytes));
```

### Usage

```ts
// During drag — called on every mousemove (~60fps)
// x/y are primitives on existing keys → routed to EphemeralStore.
// LoroDoc stays clean — no editing history for intermediate positions.
mirror.setState(
    (s) => {
        s.items[i].x = e.clientX;
        s.items[i].y = e.clientY;
    },
    { finalizeTimeout: 1_000 }, // auto-commit after 1s of inactivity
);

// Mixed: push goes to LoroDoc, x/y go to EphemeralStore (same call)
mirror.setState((s) => {
    s.items.push({ x: 0, y: 0, name: "new" }); // → LoroDoc
    s.items[0].x = 999; // → EphemeralStore
});

// On mouseup — commit ephemeral values to LoroDoc immediately
mirror.finalizeEphemeralPatches();
```

### Finalization

Ephemeral values are committed to LoroDoc when:

1. The debounced `finalizeTimeout` expires (default: 50 000 ms). The timer resets on each `setState` call that produces ephemeral changes, so it only fires after the user stops updating.
2. You call `finalizeEphemeralPatches()` manually (e.g. on `mouseup`).

On finalize, only values that still match what **this peer** last wrote are committed. If a remote peer overwrote a value in the EphemeralStore, it is skipped to prevent stale writes. Values for maps that have since been deleted from the doc are dropped.

### Cross-peer compatibility

Because LoroDoc and EphemeralStore are independent, `ephemeralStore` is fully optional:

- Peers **without** `ephemeralStore` sync normally via LoroDoc. They see final values after `finalizeEphemeralPatches()`, but not intermediate ephemeral changes.
- Peers that share an EphemeralStore channel see real-time intermediate updates as well.

### Subscriber source

Subscribers receive `source: "EPHEMERAL"` when state changes due to an EphemeralStore update. Use this to distinguish ephemeral changes from permanent LoroDoc changes:

```ts
mirror.subscribe((state, { source }) => {
    if (source === "EPHEMERAL") {
        // Lightweight update — no LoroDoc history created
    }
});
```

## Advanced: Trees

Trees are for hierarchical data where each node has a `data` map. The state shape is `{ id: string; data: {...}; children: Node[] }`.

```ts
const node = schema.LoroMap({ name: schema.String({ required: true }) });
const s = schema({ tree: schema.LoroTree(node) });
const mirror = new Mirror({ doc: new LoroDoc(), schema: s });

mirror.setState((st) => {
    st.tree.push({ id: "", data: { name: "root" }, children: [] });
});
```

Note: Loro assigns the `id` of a new node, and the state has it as soon as `setState` returns. Pass `""` for it; the types ask for a value, but at runtime you can omit it.

## Tiny React Example

Prefer the React helpers in `loro-mirror-react` for a clean setup.

```tsx
import { useLoroStore } from "loro-mirror-react";
import { schema } from "loro-mirror";
import { LoroDoc } from "loro-crdt";

const todosSchema = schema({
    todos: schema.LoroList(
        schema.LoroMap({ text: schema.String() }),
        (t) => t.$cid, // list selector uses `$cid` (Loro container id)
    ),
});

const doc = new LoroDoc(); // one doc, not a new one on every render

export function App() {
    const { state, setState } = useLoroStore({
        doc,
        schema: todosSchema,
    });
    return (
        <div>
            <button
                onClick={() =>
                    setState((s) => {
                        s.todos.push({ text: "New" });
                    })
                }
            >
                Add
            </button>
            <ul>
                {state.todos.map((t) => (
                    <li key={t.$cid /* stable key from Loro container id */}>
                        {t.text}
                    </li>
                ))}
            </ul>
        </div>
    );
}
```

For more React patterns (selectors, actions, provider), see `packages/react/README.md` or the `useLoroContext` helpers.

## Notes & Tips

- Use an `idSelector` whenever list items have stable IDs to get efficient moves instead of delete+insert.
- `setState` accepts an updater that either mutates a draft or returns a new object — use whichever style you prefer.
- Subscriptions receive `{ source: LORO | MIRROR | EPHEMERAL, tags?: string[] }`.

### Streaming text implementation note

Single-event updates to an existing string leaf copy only its ancestor path,
preserving `$cid`, old snapshots and unchanged branch identities. A batch with a
single list event takes the same path. Missing baselines,
accessor/non-plain paths (including array subclasses), tree paths and structural/multi-event batches retain the
general Immer path. Ordinary dense arrays copy validated data values directly;
holes, extra keys, accessors or unusual descriptors retain descriptor copying.
The check of an array happens once; copies of it are known to be ordinary.
No getters, iterators or species constructors run during this copy. It remains
O(ancestor width), not windowed reading; storage and public APIs do not change.

Run `pnpm --filter loro-mirror bench:single-text-event`. The synthetic benchmark
warms each path and alternates five samples of 30 events, checking output equality.
The general-path control adds an empty text event (its overhead is included).
Set `TEXT_EVENT_BASELINE` to a module URL exporting `applyEventBatchToState` to
compare a previous build on exactly the same single-event batches. Measurements
exclude writes, startup and UI rendering. Tests collect callback results/errors
and assert outside Wasm dispatch; corruption must fail the named test even when
unhandled errors are ignored. Array tests preserve descriptors and sharing without
depending on wall-clock thresholds.

## License

MIT
