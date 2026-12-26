# Repository Guidelines

## Project Structure & Module Organization

- packages/core: TypeScript core logic (state, diff, schema). Entry at `src/index.ts`; implementation in `src/core/*` and `src/schema/*`. Tests under `packages/core/tests/**` with snapshots in `__snapshots__/`.
- packages/react: React bindings and hooks (`src/index.ts`, `src/hooks.tsx`). Tests (when present) live under `packages/react/tests/**`.
- Root: Workspace config (`pnpm-workspace.yaml`), TypeScript config (`tsconfig.json`), linting (`.eslintrc.js`), formatting (`.prettierrc`), and monorepo scripts in root `package.json`.

## Build, Test, and Development Commands

- Install: `pnpm install` (at repo root).
- Build all: `pnpm build` (runs `tsc -p .` in each package).
- Test all: `pnpm test` (Vitest across packages).
- Lint all: `pnpm lint` (ESLint on `src` in each package).
- Type check: `pnpm typecheck` (TS `--noEmit`).

## Coding Style & Naming Conventions

- Language: TypeScript (strict). React files use `.tsx`.
- Formatting: Prettier (tabWidth 4). Keep imports ordered logically and avoid unused vars (underscore- prefix is ignored by lint).
- Linting: ESLint with `@typescript-eslint`, `react`, and `react-hooks`. Run `pnpm lint` before pushing.
- Structure: Export public APIs from each package’s `src/index.ts`. Keep tests mirroring source folder layout.
- Do not use 'any' type in typescript

## Testing Guidelines

- Framework: Vitest. Core runs in `node` env; React in `jsdom`.
- Location: `packages/*/tests/**`. Filenames: `*.test.ts` or `*.test.tsx`.
- Scope: Add unit tests for new logic and update snapshots when behavior changes intentionally.
- Run: `pnpm --filter <pkg> test` or `test:watch` for TDD.

## Commit & Pull Request Guidelines

- Commits: Use Conventional Commit style (e.g., `feat(core): ...`, `fix(mirror): ...`, `chore: ...`). Reference issues/PRs when relevant (e.g., `(#12)`).
- PRs: Include a clear description, linked issues, test coverage for changes, and any relevant before/after notes or screenshots. Ensure `pnpm build && pnpm test && pnpm lint && pnpm typecheck` pass.

## Security & Configuration Tips

- Peer deps: Keep `loro-crdt` versions aligned with peer requirements.
- Node/Tooling: Use Node 18+ and pnpm. Do not commit `dist/`; builds are produced by TypeScript (tsc).

## Public API (loro-mirror)

- `Mirror(options: MirrorOptions<S>)`
    - `doc` (required), `schema?`, `initialState?`, `validateUpdates?`, `ignoreUnknownProperties?`, `debug?` (no effect), `checkStateConsistency?`, `inferOptions?`.
    - Methods: `getState()`, `setState(updater, options?)`, `subscribe(cb)`, `dispose()`, `checkStateConsistency()`, `getContainerIds()`.
    - `SetStateOptions` supports `{ tags?: string | string[] }`; subscriber metadata includes `{ source: UpdateSource; tags?: string[] }`.
- `schema(definition, options?)` plus builders: `.String()`, `.Number()`, `.Boolean()`, `.Ignore()`, `.LoroMap()`, `.LoroMapRecord()`, `.LoroList()`, `.LoroMovableList()`, `.LoroText()`, `.LoroTree()`. Root fields may be `Ignore` (see `RootFieldSchemaType`); doc events targeting `Ignore` fields are dropped (no state change, no notification).
- Runtime helpers from the schema module: `validateSchema`, `getDefaultValue`, `createValueFromSchema`, and type guards such as `isContainerSchema`, `isLoroMapSchema`, `isLoroListSchema`, `isLoroMovableListSchema`, `isLoroTextSchema`, `isLoroTreeSchema`, `isRootSchemaType`, `isListLikeSchema`.
- Types re-exported at the root: `MirrorOptions`, `SetStateOptions`, `UpdateMetadata`, `SubscriberCallback`, `InferContainerOptions`, and everything in `schema/types.ts`, such as `InferType`, `InferInputType`, `SchemaType`, `LoroMapSchema`. `UpdateSource` is a value (enum).
- Utilities: `toNormalizedJson(doc)` for tree normalization. `$cid` is a reserved property injected into mirrored map values but there is no exported constant.

Consistency checks exclude Ignore values and their container identities at nested
schema paths as well as roots; document changes to Ignore must not make later
normal setState calls fail. Normal sibling values and identities remain checked.
Ignore list items are the exception to memory-only: they are written to the doc.
The check still excludes them, but rereading the state must take them from the
doc, since list positions may have shifted.

Tree consistency comparison applies nodeSchema to each node.data and the tree schema to children; wrapper fields are not node data. Ignore projection must not suppress comparison of ordinary tree fields.

### Modules of `packages/core/src/core`

`Mirror` only connects these. Each hides one decision; make it there and nowhere else.

| Module                                                    | Decides                                                                                                          |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `doc-replica.ts`                                          | When the state follows the doc: versions, events, commits, undoing a failed write                                |
| `slot.ts`                                                 | What the schema and the infer options say about a place: container type, mergeable, Ignore, transforms, defaults |
| `doc-reader.ts`                                           | How the doc becomes state                                                                                        |
| `loroEventApply.ts`, `state-editor.ts`                    | How an event changes the state, and which objects of it are copied                                               |
| `draft.ts`                                                | How an updater runs, and which fields it assigned                                                                |
| `storable.ts`                                             | What Loro cannot store                                                                                           |
| `diff.ts`, `list-plan.ts`, `tree-plan.ts`                 | Which `Change`s turn the doc into the new state                                                                  |
| `doc-writer.ts`                                           | How a `Change` becomes Loro operations                                                                           |
| `container-ids.ts`                                        | How the new state gets its `$cid` and tree node ids                                                              |
| `ephemeral.ts`                                            | Which changes are ephemeral, and how they cover the state                                                        |
| `ignored-values.ts`, `consistency.ts`, `initial-state.ts` | Keeping Ignore values, comparing state and doc, roots at the start                                               |

An update: `runUpdater` → `validate` → `assertStorable` → `diffState` → `writeChanges` →
`bindContainerIds`. An event: `applyEventBatchToState`, or `readState` if the event
cannot be applied to the state as it is.

### Invariants of the core

Types help with some rules: a `Change` needs a `Stored`, which `Slot.store` makes, and
`DocTransaction` only exists within `transact`. They cannot enforce these:

**Writing**

- Write to and commit the doc only inside `replica.transact(tx => tx.write(...))`, with
  `writeChanges`. Compute what to write inside the same `transact`. Nothing enforces
  this for code that holds `this.doc`; reading from `this.doc` is fine.
- All code of the application, such as `encode`, has to run in `diffState`, before the first
  operation. That is why a `Stored` has the finished content of a new container. An error
  halfway can only be undone by writing again, which gives deleted containers a new id and
  loses what peers edit in them. `DocReplica` does it as a last resort.
- Never commit an empty transaction; that discards the user's
  `doc.setNextCommitOptions()`.
- An `edit` that throws must leave no operations behind: `write` undoes them. An inverse
  only fits the version it was made for, and listeners may have added to the doc.
- Ask the `Slot` how to store or read a value. Do not look at `schema.type` or the infer
  options to decide that elsewhere, or a value will be stored in one way when it is set
  and in another when it is inserted.
- What a transform decodes and Ignore values belong to the application (`Slot.isOpaque`). Never
  look for ids in them, copy or change them, even if they have a map of the state inside. A
  string that they are stored as may be the id of a container that is elsewhere.
- A slot depends only on the path of a container, so never keep a registry of
  containers. `root.at(doc.getPathToContainer(id))` gives the slot of any; the path is
  undefined if the container was deleted.
- The order of `Change`s matters. `planList` and `planTree` give steps with indexes that
  hold at that step, with all steps before it done.
- Continue in an existing container only if both the old and the new value fit its type
  (`canHold`); otherwise replace it.
- A mergeable container that is created again has its old content. `Differ` finds it by its
  id (`getMergeableId`) before anything is written, and plans a `restore` with the changes
  that it needs. Never assume that it is empty and never rebuild it: its items and tree
  nodes keep their ids, or else what peers edit in them is lost and what two peers restore
  is there twice. The state did not show this content, so code of the application may fail
  for it, which must not prevent the write (`diffUnseen`). For the same reason, a field that
  only shows its default there has to be stored if the caller sets it. `Differ` must choose the
  same container as `ensureMergeable`: one that is there comes first.

- Never write an ephemeral value of another peer to the doc. The state that `setState`
  works on shows them, so `Differ` passes everything that is stored in a new
  container through `uncover`.

**Reading and events**

- Never skip a doc event because Mirror is writing. Skip it only if the state's
  version already includes it.
- `doc.commit()` returning does not mean the event was delivered: inside a
  listener Loro queues it.
- Loro resolves container paths against the live doc, uncommitted operations
  included. Apply such paths to the state only inside `replica.view` or
  `transact`, where both are at the same version.
- A doc may have several roots with the same name but other types, and the paths of
  events do not tell them apart. Go by the container id. Without a schema, the doc decides
  which one it shows, and may change its mind.
- `DocReplicaHost.onChange` runs mid-operation and must not call user code.
- Peers can write any key and any value. Skip `isReservedKey` keys wherever a map is
  read or an event path is followed, and look up keys with `getOwn`, never with `in` or
  through the prototype: `state["__proto__"]` is `Object.prototype`.
- Validate an update against the previous state (`schema/validation.ts`), so
  that bad data from a peer does not block unrelated updates.

**The state**

- Nobody may modify an object of the state, or put one into the state that the caller
  still holds. `StateEditor` copies what an event changes; `bindContainerIds` copies what
  the caller passed.
- A root is found by name and type (`getRootType`), not in `doc.getShallowValue()`, which
  may show one of another type.
- A container that a write created or restored gets all ids below it from the doc
  (`changes` of `bindContainerIds`), also if the state showed the same objects there as a
  default. Where the doc has a plain value, nothing in the state has a `$cid`.
- Unchanged parts must stay the same objects. Rereading ensures it with `reuseUnchanged`.
- Do not set `$cid` or tree node ids while writing. `bindContainerIds` sets them once,
  from the doc, after everything is written. `$cid` is not enumerable and locked; a map
  whose `$cid` is not locked was copied by Immer or the caller and must be copied again.
- Diffs, validation, `assertStorable` and `bindContainerIds` all skip the unchanged ends of
  a list (`findChangedRange`), so diffs must keep those items in their containers.
- Do not remember that an object was valid: callers can modify it afterwards.
  Only objects of the state may be cached by identity (`getItemSet`).
- `planTree` and `bindContainerIds` must agree on which nodes are new. Both use
  `matchTreeNodes`.
- The state shows schema defaults for required fields the doc lacks (`Slot.getDefault`).
  A field must show the same default before and after its map exists, so the `defaultValue`
  of a map counts for its fields, also for those of the maps in it. Undeclared keys cannot
  do that, so they are stored as a whole once the map is (`getEditedFields`).
  Every way a map enters the state must add them with `addDefaults`: reading, events and
  `bindContainerIds`. Never write them to the doc unless the user assigns an object to a
  map that is empty there, or assigns the field in a draft. A map that is created because
  the updater edited its default in place only gets the edited fields: with mergeable
  containers, others would overwrite what a peer sets concurrently. The new state does not
  tell all this, so `draft.ts` wraps the draft. Its wrappers must behave like the draft.
- In the state, a tree node is `{ id, data, children }`; in a doc path its id stands for
  its data. Use `Slot.member` to descend in the state and `Slot.child`/`at` for the doc.

**Tests**

- Test pure logic (`planList`, `planTree`, utilities) directly, with every small input
  rather than examples. Test all else through `Mirror` and a real `LoroDoc`: check the
  state, `doc.toJSON()` and, for minimal writes, `doc.opCount()`. Do not mock Loro.
- With several peers, check the expected result, such as that both edits are there. Peers
  that lost the same edit still converge, and each state still matches its doc.
