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
    - `doc` (required), `schema?`, `initialState?`, `validateUpdates?`, `ignoreUnknownProperties?`, `debug?`, `checkStateConsistency?`, `inferOptions?`.
    - Methods: `getState()`, `setState(updater, options?)`, `subscribe(cb)`, `dispose()`, `checkStateConsistency()`, `getContainerIds()`.
    - `SetStateOptions` supports `{ tags?: string | string[] }`; subscriber metadata includes `{ source: UpdateSource; tags?: string[] }`.
- `schema(definition, options?)` plus builders: `.String()`, `.Number()`, `.Boolean()`, `.Ignore()`, `.LoroMap()`, `.LoroMapRecord()`, `.LoroList()`, `.LoroMovableList()`, `.LoroText()`, `.LoroTree()`. Root fields may be `Ignore` (see `RootFieldSchemaType`); doc events targeting `Ignore` fields are dropped (no state/registration/notification).
- Runtime helpers from the schema module: `validateSchema`, `getDefaultValue`, `createValueFromSchema`, and type guards such as `isContainerSchema`, `isLoroMapSchema`, `isLoroListSchema`, `isLoroMovableListSchema`, `isLoroTextSchema`, `isLoroTreeSchema`, `isRootSchemaType`, `isListLikeSchema`.
- Types re-exported at the root: `MirrorOptions`, `SetStateOptions`, `UpdateMetadata`, `InferType`, `InferInputType`, `InferContainerOptions`, `SchemaType`, `ContainerSchemaType`, `RootSchemaType`, `LoroMapSchema`, `LoroListSchema`, `LoroMovableListSchema`, `LoroTextSchemaType`, `LoroTreeSchema`, `SchemaOptions`, `ChangeKinds`, `MapChangeKinds`, `ListChangeKinds`, `MovableListChangeKinds`, `TreeChangeKinds`, `TextChangeKinds`, `SubscriberCallback`, `UpdateSource`.
- Utilities: `toNormalizedJson(doc)` for tree normalization. `$cid` is a reserved property injected into mirrored map values but there is no exported constant.

Consistency checks exclude Ignore values and their container identities at nested
schema paths as well as roots; document changes to Ignore must not make later
normal setState calls fail. Normal sibling values and identities remain checked.
Ignore list items are the exception to memory-only: they are written to the doc.
The check still excludes them, but rereading the state must take them from the
doc, since list positions may have shifted.

Tree consistency comparison applies nodeSchema to each node.data and the tree schema to children; wrapper fields are not node data. Ignore projection must not suppress comparison of ordinary tree fields.

### Doc synchronization invariants (`packages/core/src/core/doc-replica.ts`)

`DocReplica` owns the doc-backed state. Other code edits the same doc, often
without committing, and from inside listeners. When changing it or `Mirror`:

- Write to and commit the doc only inside `replica.transact(tx => tx.write(...))`.
  Compute what to write inside the same `transact`. Nothing enforces this for
  code that holds `this.doc`; reading from `this.doc` is fine.
- Never skip a doc event because Mirror is writing. Skip it only if the state's
  version already includes it.
- `doc.commit()` returning does not mean the event was delivered: inside a
  listener Loro queues it.
- Never commit an empty transaction; that discards the user's
  `doc.setNextCommitOptions()`.
- Loro resolves container paths against the live doc, uncommitted operations
  included. Apply such paths to the state only inside `replica.view` or
  `transact`, where both are at the same version.
- An `edit` that throws must leave no operations behind: `write` undoes them.
- Do not set `$cid` or tree node ids while writing. `bindContainerIds`
  (`container-ids.ts`) sets them once, from the doc, after everything is written.
  Like the list diffs and validation, it skips the unchanged ends of a list
  (`findChangedRange`), so diffs must keep those items in their containers.
- Do not remember that an object was valid: callers can modify it afterwards.
  Only objects of the state may be cached by identity (`getItemSet`).
- A batch with a single text or list event is applied without Immer
  (`applySingleEvent`); it must give the same result as the general path.
- Structural tree changes come from `planTree` (`tree-plan.ts`), which simulates
  every step. Matching of nodes by id must stay shared via `matchTreeNodes`.
- `DocReplicaHost.onChange` runs mid-operation and must not call user code.
- The state shows schema defaults for required fields the doc lacks
  (`missing-fields.ts`). Every way a map enters the state must add them: reading,
  events (`completeMap`) and writing (`bindContainerIds`). Never write them to
  the doc unless the user assigns an object to a map that is empty there, or
  assigns the field in a draft. Immer does not report the latter if the value is
  equal, so `trackAssignments` (`draft-assignments.ts`) wraps the draft. Its
  wrappers must behave like the draft itself.
- Peers can write any key. Skip `isReservedKey` keys wherever a map is read or
  an event path is followed, and look up keys with `getOwn`, never with `in` or
  through the prototype: `state["__proto__"]` is `Object.prototype`.
- Never put an object of the caller into the state; `bindContainerIds` copies.
- Validate an update against the previous state (`schema/validation.ts`), so
  that bad data from a peer does not block unrelated updates.
- Continue in an existing container only if the new value fits its type
  (`canContinueIn`); otherwise replace it.
- Rereading the state must return unchanged parts as the same objects
  (`reuseUnchanged`) and must not modify the previous state.
