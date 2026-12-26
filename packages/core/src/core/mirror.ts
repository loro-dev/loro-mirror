/**
 * Mirror core functionality for bidirectional sync between app state and Loro CRDT
 */
import type {
    ContainerID,
    EphemeralStore,
    LoroDoc,
    LoroEventBatch,
} from "loro-crdt";
import { isContainer } from "loro-crdt";
import {
    getDefaultValue,
    type InferContainerOptions,
    type InferInputType,
    type InferType,
    type SchemaType,
} from "../schema/index.js";
import { validate } from "../schema/validation.js";
import type { Change } from "./changes.js";
import { assertConsistent } from "./consistency.js";
import { bindContainerIds } from "./container-ids.js";
import { diffState } from "./diff.js";
import { emptyLike, listContainers, readState } from "./doc-reader.js";
import { DocReplica } from "./doc-replica.js";
import { writeChanges } from "./doc-writer.js";
import { type DraftUsage, runUpdater } from "./draft.js";
import {
    type EphemeralChange,
    EphemeralPatches,
    type PatchDelta,
} from "./ephemeral.js";
import {
    carryIgnoredValues,
    haveIgnoredValuesChanged,
} from "./ignored-values.js";
import { ensureRoots, warnAboutUnusedContent } from "./initial-state.js";
import { applyEventBatchToState } from "./loroEventApply.js";
import { Slot } from "./slot.js";
import { assertStorable } from "./storable.js";
import { reuseUnchanged } from "./utils.js";

export type { InferContainerOptions } from "../schema/index.js";
export { toNormalizedJson } from "./doc-reader.js";

/**
 * Values allowed for root-level keys of `initialState`. LoroDoc only stores
 * container types at the root, so primitives (bare `number`/`boolean`) are
 * disallowed. A root-level `string` is permitted because it maps to a root
 * `LoroText` container.
 */
export type RootInitialValue =
    | string
    | ReadonlyArray<unknown>
    | { readonly [key: string]: unknown }
    | null
    | undefined;

/**
 * Source channel that caused this state update.
 */
export enum UpdateSource {
    /**
     * Changes coming from Loro to application state.
     */
    LORO = "LORO",

    /**
     * Local state changes initiated through Mirror APIs.
     */
    MIRROR = "MIRROR",

    /**
     * State recomposed due to an EphemeralStore change.
     */
    EPHEMERAL = "EPHEMERAL",
}

/**
 * Configuration options for the Mirror
 */
export interface MirrorOptions<S extends SchemaType> {
    /**
     * The Loro document to sync with
     */
    doc: LoroDoc;

    /**
     * The schema definition for the state
     */
    schema?: S;

    /**
     * Initial state (optional).
     *
     * LoroDoc can only hold container values at the root (Map, List,
     * MovableList, Text, Tree), so root entries must be container-shaped:
     * objects, arrays, strings, or `null`/`undefined`. Bare numbers and
     * booleans are rejected at the type level (and at runtime).
     */
    initialState?: Partial<import("../schema/index.js").InferInputType<S>> & {
        [key: string]: RootInitialValue;
    };

    /**
     * Whether to validate state updates against the schema
     * @default true
     */
    validateUpdates?: boolean;

    /**
     * Tolerate doc properties the schema does not declare — typically written
     * by peers running a newer schema version (forward compatibility).
     *
     * When enabled:
     * - Root keys missing from `schema.definition` are mirrored into state
     *   from every read path (initial snapshot and incremental events), just
     *   like the incremental event path already does by default. Unknown
     *   child keys of declared maps were always mirrored; that is unchanged.
     * - `validateUpdates` no longer rejects state with `Unknown property`
     *   errors for undeclared properties.
     *
     * State remains the source of truth for write-backs: an unknown key is
     * written back to the doc as long as it stays in state, and is deleted
     * from the doc if an update removes it from state — the same semantics
     * as any other key. No special preservation is applied.
     *
     * @default false
     */
    ignoreUnknownProperties?: boolean;

    /**
     * Debug mode - logs operations
     * @default false
     */
    debug?: boolean;

    /**
     * When enabled, performs an internal consistency check after setState
     * to ensure in-memory state equals the normalized LoroDoc JSON.
     * This throws on divergence but does not emit the verbose debug logs.
     * @default false
     */
    checkStateConsistency?: boolean;

    /**
     * Default values for new containers
     */
    inferOptions?: InferContainerOptions;

    /**
     * Optional `EphemeralStore` (from `loro-crdt`) for syncing temporary state
     * without polluting LoroDoc editing history.
     *
     * **Setting this changes how {@link Mirror.setState} works:** when
     * present, `setState` automatically classifies each change and routes
     * eligible ones (primitive values on existing Map keys) to the
     * EphemeralStore instead of LoroDoc. Structural changes (new keys,
     * containers, list/text/tree ops) still go to LoroDoc as usual.
     *
     * State returned by {@link Mirror.getState} is always the composed
     * result: `LoroDoc state + EphemeralStore overlay`. Callers don't need
     * to be aware of where each value lives.
     *
     * Ephemeral values are committed to LoroDoc when the
     * {@link SetStateOptions.finalizeTimeout | finalizeTimeout} expires
     * (default 50 000 ms) or when {@link Mirror.finalizeEphemeralPatches}
     * is called manually (e.g. on `mouseup`).
     *
     * Network sync of the EphemeralStore is the caller's responsibility:
     * ```ts
     * eph.subscribeLocalUpdates((bytes) => channel.send(bytes));
     * channel.on("ephemeral", (bytes) => eph.apply(bytes));
     * ```
     *
     * @see {@link Mirror.setState} for routing rules and examples
     * @see {@link Mirror.finalizeEphemeralPatches} for committing ephemeral values
     */
    ephemeralStore?: EphemeralStore;
}

/**
 * Options for setState and sync operations
 */
export interface SetStateOptions {
    /**
     * Tags to attach to this state update
     * Tags can be used for tracking the source of changes or grouping related changes
     */
    tags?: string[] | string;
    /**
     * Optional origin metadata forwarded to the underlying Loro commit.
     * Useful when callers need to tag commits with application-specific provenance.
     */
    origin?: string;
    /**
     * Optional timestamp forwarded to the underlying Loro commit metadata.
     */
    timestamp?: number;
    /**
     * Optional message forwarded to the underlying Loro commit metadata.
     */
    message?: string;
    /**
     * Debounce delay (in ms) before ephemeral values are automatically
     * committed to LoroDoc. The timer resets on every `setState` call that
     * produces ephemeral changes, so it only fires after the user stops
     * updating.
     *
     * Has no effect when no `ephemeralStore` is configured.
     *
     * Typical values:
     * - `1_000` (1 s) — drag/resize interactions where you want quick persistence
     * - `50_000` (50 s, default) — long-lived ephemeral state (e.g. cursor position)
     *
     * To commit immediately instead of waiting, call
     * {@link Mirror.finalizeEphemeralPatches}.
     *
     * @default 50_000
     */
    finalizeTimeout?: number;
}

/**
 * Additional metadata for state updates
 */
export interface UpdateMetadata {
    /**
     * Source channel that caused this update.
     */
    source: UpdateSource;

    /**
     * Tags associated with this update, if any
     */
    tags?: string[];
}

/**
 * Callback type for subscribers
 */
export type SubscriberCallback<T> = (
    state: T,
    metadata: UpdateMetadata,
) => void;

function normalizeTags(tags: SetStateOptions["tags"]): string[] | undefined {
    if (!tags) return undefined;
    return Array.isArray(tags) ? tags : [tags];
}

/** The commit metadata in `options`, or undefined if there is none. */
function toCommitOptions(
    options: SetStateOptions | undefined,
): Parameters<LoroDoc["commit"]>[0] {
    const meta: { origin?: string; timestamp?: number; message?: string } = {};
    if (options?.origin !== undefined) meta.origin = options.origin;
    if (options?.timestamp !== undefined) meta.timestamp = options.timestamp;
    if (options?.message !== undefined) meta.message = options.message;
    return Object.keys(meta).length > 0 ? meta : undefined;
}

/** The state of a root schema, or of a mirror without one, always is an object. */
type State<S extends SchemaType> = InferType<S> & object;

type Updater<S extends SchemaType> =
    | ((state: InferType<S>) => InferType<S> | InferInputType<S> | void)
    | ((state: Readonly<InferInputType<S>>) => InferInputType<S>)
    | Partial<InferInputType<S>>;

/** Whether any container appears in a list or map by this event. */
function insertsContainers(batch: LoroEventBatch): boolean {
    return batch.events.some(({ diff }) => {
        if (diff.type === "map") {
            return Object.values(diff.updated).some(isContainer);
        }
        if (diff.type !== "list") return false;
        return diff.diff.some(({ insert }) => insert?.some(isContainer));
    });
}

/**
 * Mirror class that provides bidirectional sync between application state and Loro
 */
export class Mirror<S extends SchemaType> {
    private readonly doc: LoroDoc;
    /** What the schema and the infer options say about the doc. */
    private readonly root: Slot;
    /**
     * The doc-backed part of the state, without the ephemeral values. All
     * writes to the doc go through {@link DocReplica.transact}.
     */
    private readonly replica: DocReplica<State<S>>;
    private readonly ephemeral?: EphemeralPatches;
    /**
     * The ids of the roots that `replica.state` has. A doc may have several with the same
     * name but other types. It shows one of them, which may become another.
     */
    private shownRoots: Record<string, ContainerID> = {};
    /** `replica.state`, covered by the ephemeral values. */
    private state: State<S>;
    private readonly subscribers = new Set<SubscriberCallback<InferType<S>>>();
    /** Subscribers are being notified of something other than a `setState`. */
    private announcing = false;

    /**
     * Creates a new Mirror instance
     */
    constructor(private readonly options: MirrorOptions<S>) {
        const { doc, schema, inferOptions, initialState = {} } = options;
        if (schema && schema.type !== "schema") {
            throw new Error('Root schema must be of type "schema"');
        }
        this.doc = doc;
        this.root = new Slot(schema, inferOptions);

        ensureRoots(doc, this.root, initialState);
        // These only matter for Ignore values and for roots that the doc lacks.
        this.state = this.readDoc({
            ...(schema && (getDefaultValue(schema) as object)),
            ...initialState,
        } as State<S>);
        warnAboutUnusedContent(doc, this.root, initialState, this.state);

        // Nothing may fail once this follows the doc and the store.
        this.replica = new DocReplica(doc, this.state, {
            read: (previous) => {
                const next = this.readDoc(previous);
                return next === previous ? undefined : next;
            },
            applyEvent: (previous, event) => this.applyEvent(previous, event),
            onChange: (state) => {
                this.state = this.ephemeral?.cover(state) ?? state;
            },
            onExternalChange: () => {
                this.announce(UpdateSource.LORO);
            },
        });
        if (options.ephemeralStore) {
            this.ephemeral = new EphemeralPatches(
                options.ephemeralStore,
                doc,
                this.root,
                (deltas) => {
                    this.updateEphemeral(deltas);
                    this.notifySubscribers(UpdateSource.EPHEMERAL);
                },
            );
            this.state = this.ephemeral.cover(this.state);
        }
    }

    /**
     * Get current state
     */
    getState(): InferType<S> {
        return this.state;
    }

    /**
     * Update state and propagate changes.
     *
     * `updater` may be:
     * - An **object** — shallow-merged into the current state.
     * - A **function** — receives a mutable Immer draft (mutate in place)
     *   or returns a new immutable state object.
     *
     * ---
     *
     * ### Behavior depends on `ephemeralStore` configuration
     *
     * **Without `ephemeralStore`** (default) — all changes are written to
     * LoroDoc synchronously. This is the standard path for persistent edits.
     *
     * **With `ephemeralStore`** — Mirror diffs the new state against the
     * current composed state (`LoroDoc + EphemeralStore overlay`) and
     * classifies each change automatically:
     *
     * | Condition | Destination |
     * |---|---|
     * | Primitive value (`string`, `number`, `boolean`, `null`) on an **existing key** of an **existing LoroMap** | → `EphemeralStore` (no LoroDoc write) |
     * | Everything else (new keys, new containers, list/text/tree ops) | → `LoroDoc` directly |
     *
     * This means a single `setState` call can write some changes to
     * EphemeralStore and others to LoroDoc in the same invocation.
     *
     * Ephemeral values are committed to LoroDoc when:
     * 1. The {@link SetStateOptions.finalizeTimeout | finalizeTimeout}
     *    expires (default 50 000 ms), or
     * 2. You call {@link finalizeEphemeralPatches} manually (e.g. on `mouseup`).
     *
     * The debounce timer resets on each `setState` call that produces
     * ephemeral changes, so it only fires after the user stops updating.
     *
     * @example
     * ```ts
     * // Without ephemeralStore — writes directly to LoroDoc
     * mirror.setState((s) => { s.count = 1; });
     *
     * // With ephemeralStore — x/y go to EphemeralStore, push goes to LoroDoc
     * mirror.setState(
     *     (s) => {
     *         s.items[0].x = e.clientX;   // → EphemeralStore (primitive on existing key)
     *         s.items[0].y = e.clientY;   // → EphemeralStore
     *         s.items.push({ x: 0, y: 0, name: "new" }); // → LoroDoc (structural change)
     *     },
     *     { finalizeTimeout: 1_000 },
     * );
     * ```
     */
    setState(
        updater: (state: Readonly<InferInputType<S>>) => InferInputType<S>,
        options?: SetStateOptions,
    ): void;
    setState(
        updater: (state: InferType<S>) => void,
        options?: SetStateOptions,
    ): void;
    setState(
        updater: Partial<InferInputType<S>>,
        options?: SetStateOptions,
    ): void;
    setState(updater: Updater<S>, options?: SetStateOptions): void {
        if (this.isBusy()) return;

        this.replica.transact((tx) => {
            const { next, usage } = this.computeNextState(updater);
            const { ephemeral, state } = this;
            const docChanges: Change[] = [];
            const ephemeralChanges: EphemeralChange[] = [];
            tx.write(() => {
                // Compare with the state that the caller saw, so that ephemeral
                // values of others are not taken for changes.
                const uncover = ephemeral?.createUncover(
                    state,
                    this.replica.state,
                );
                const changes = diffState(this.doc, state, next, this.root, {
                    usage,
                    uncover,
                });
                for (const change of changes) {
                    if (ephemeral?.accepts(change)) {
                        ephemeralChanges.push(change);
                    } else {
                        docChanges.push(change);
                    }
                }
                writeChanges(this.doc, docChanges);
                return this.getWrittenState(next, docChanges);
            }, toCommitOptions(options));
            this.writeEphemeral(
                ephemeralChanges,
                options?.finalizeTimeout,
                docChanges,
            );
            if (this.options.checkStateConsistency && !this.ephemeral) {
                this.checkStateConsistency();
            }
        });

        this.notifySubscribers(
            UpdateSource.MIRROR,
            normalizeTags(options?.tags),
        );
    }

    /**
     * Immediately commit all pending ephemeral patches to LoroDoc.
     *
     * Call this when the temporary operation ends (e.g. on `mouseup` after a drag)
     * to flush ephemeral values into permanent LoroDoc history without waiting for
     * the debounced timeout.
     *
     * Only values that still match what this peer last wrote to the EphemeralStore
     * are committed. Values overwritten by a remote peer are skipped.
     *
     * After finalization, the EphemeralStore patches are cleaned up and the
     * debounce timer is cancelled.
     *
     * No-op if there are no pending local ephemeral patches.
     */
    finalizeEphemeralPatches(): void {
        const { ephemeral } = this;
        if (!ephemeral?.hasLocalValues) return;

        const finalized = this.replica.transact((tx) => {
            // A subscriber may have finalized while the state caught up.
            if (!ephemeral.hasLocalValues) return false;
            tx.write(() => {
                ephemeral.finalize();
            });
            // Values may be gone even if nothing was written to the doc.
            this.state = ephemeral.cover(this.replica.state);
            return true;
        });
        if (finalized) this.announce(UpdateSource.MIRROR);
    }

    /**
     * Subscribe to state changes
     */
    subscribe(callback: SubscriberCallback<InferType<S>>): () => void {
        this.subscribers.add(callback);

        // Return unsubscribe function
        return () => {
            this.subscribers.delete(callback);
        };
    }

    /**
     * Stop following the doc and the ephemeralStore, and drop all subscribers.
     * Ephemeral values that are not finalized yet are not written to the doc.
     */
    dispose() {
        this.ephemeral?.dispose();
        this.replica.dispose();
        this.subscribers.clear();
    }

    /** Throw if the state is not what the doc contains. */
    checkStateConsistency() {
        // Not `this.state`, which has ephemeral values.
        const { state } = this.replica;
        const expected = this.readRoots(state);
        assertConsistent(state, expected, this.root);
    }

    /** Get the ids of all containers that the state shows, for debugging. */
    getContainerIds(): ContainerID[] {
        return listContainers(this.doc, this.root);
    }

    /** Compute the state a `setState` call asks for, and check that it is valid. */
    private computeNextState(updater: Updater<S>): {
        next: State<S>;
        usage?: DraftUsage;
    } {
        const { state, options, root } = this;
        const result: { next: State<S>; usage?: DraftUsage } =
            typeof updater === "function"
                ? runUpdater(
                      state,
                      updater as (state: State<S>) => unknown,
                      root,
                      this.doc,
                  )
                : { next: { ...state, ...updater } as State<S> };
        const { next, usage } = result;

        if (options.schema && options.validateUpdates !== false) {
            const { errors } = validate(options.schema, next, state, {
                ignoreUnknownProperties: options.ignoreUnknownProperties,
            });
            if (errors) {
                throw new Error(
                    `State validation failed: ${errors.join(", ")}`,
                );
            }
        }
        // Loro only rejects these once part of the update has been written.
        assertStorable(next, state, root);
        return { next: this.emptyRemovedRoots(next), usage };
    }

    /** Roots of a LoroDoc always exist, so removing one means to empty it. */
    private emptyRemovedRoots(next: State<S>): State<S> {
        const old = this.state as Record<string, unknown>;
        const given = next as Record<string, unknown>;
        const isRemoved = (key: string) =>
            !this.root.child(key).isIgnored &&
            (given[key] === undefined || given[key] === null);
        const removed = Object.keys({ ...old, ...given }).filter(isRemoved);
        if (removed.length === 0) return next;
        const result = { ...given };
        for (const key of removed) {
            const empty = emptyLike(old[key]);
            if (empty === undefined || empty === null) delete result[key];
            else result[key] = empty;
        }
        return result as State<S>;
    }

    /**
     * The doc-backed state after `next` was written, except for its ephemeral values.
     * Undefined if the commit says all there is to know.
     */
    private getWrittenState(
        next: State<S>,
        changes: readonly Change[],
    ): State<S> | undefined {
        const { doc, state, root } = this;
        this.shownRoots = doc.getShallowValue();
        const bind = () => bindContainerIds(doc, state, next, root, changes);
        if (!this.ephemeral) return bind();
        if (!haveIgnoredValuesChanged(state, next, root)) return undefined;
        // `next` has ephemeral values, so only take the ignored ones from it.
        return reuseUnchanged(this.replica.state, this.readRoots(bind()));
    }

    /** Read the state from the doc, reusing the unchanged parts of `previous`. */
    private readDoc(previous: State<S>): State<S> {
        return reuseUnchanged(previous, this.readRoots(previous));
    }

    private readRoots(previous: State<S>): State<S> {
        this.shownRoots = this.doc.getShallowValue();
        const next = readState(
            this.doc,
            this.root,
            previous as Record<string, unknown>,
            this.options.ignoreUnknownProperties,
        );
        carryIgnoredValues(previous, next, this.root);
        return next as State<S>;
    }

    private applyEvent(
        previous: State<S>,
        event: LoroEventBatch,
    ): State<S> | undefined {
        const shownRoots = this.doc.getShallowValue();
        const isOther = (key: string) =>
            !this.root.child(key).schema &&
            Object.hasOwn(shownRoots, key) &&
            this.shownRoots[key] !== shownRoots[key];
        const isReplaced = Object.keys(previous).some(isOther);
        this.shownRoots = shownRoots;
        if (isReplaced) return this.readDoc(previous);

        const next = applyEventBatchToState(
            this.doc,
            previous,
            event,
            this.root,
            shownRoots,
        );
        // A moved list item arrives as a deletion and an insertion, for which it is
        // read from the doc again.
        if (next && this.root.hasIgnored && insertsContainers(event)) {
            carryIgnoredValues(previous, next, this.root);
        }
        return next;
    }

    /**
     * Write to the EphemeralStore, and drop what `docChanges`, which are in the
     * doc already, replaced there. Returns whether anything changed.
     */
    private writeEphemeral(
        changes: EphemeralChange[],
        finalizeTimeout: number | undefined,
        docChanges: readonly Change[] = [],
    ): boolean {
        const { ephemeral } = this;
        if (!ephemeral) return false;
        const dropped = ephemeral.dropReplaced(docChanges);
        const written = ephemeral.write(changes);
        if (written.length > 0) {
            ephemeral.finalizeAfter(finalizeTimeout, () => {
                this.finalizeEphemeralPatches();
            });
        }
        const deltas = [...dropped, ...written];
        if (deltas.length === 0) return false;
        this.updateEphemeral(deltas);
        return true;
    }

    private updateEphemeral(deltas: PatchDelta[]) {
        // Loro finds the maps in the doc as it is now, so the state has to match it.
        this.replica.view(() => {
            const base = this.replica.state;
            this.state =
                this.ephemeral?.update(this.state, base, deltas) ?? this.state;
        });
    }

    /**
     * @internal
     * Advanced ephemeral hot path. Prefer `setState` for the public API surface.
     */
    private patchEphemeral(
        container: ContainerID,
        key: string,
        value: string | number | boolean | null,
        options?: Pick<SetStateOptions, "finalizeTimeout" | "tags">,
    ): void {
        if (this.isBusy()) return;
        const { ephemeral } = this;
        if (!ephemeral) {
            throw new Error("patchEphemeral requires an ephemeralStore");
        }
        const change: Change = {
            kind: "set",
            container,
            key,
            stored: { value },
        };
        const changed = this.replica.transact(() => {
            if (!ephemeral.accepts(change)) {
                throw new Error(
                    "patchEphemeral only supports primitive values on existing LoroMap keys",
                );
            }
            return this.writeEphemeral([change], options?.finalizeTimeout);
        });
        if (changed) {
            this.notifySubscribers(
                UpdateSource.MIRROR,
                normalizeTags(options?.tags),
            );
        }
    }

    /**
     * Notify all subscribers of state change
     * @param source The source channel for the sync operation
     * @param tags Optional tags associated with this update
     */
    private notifySubscribers(source: UpdateSource, tags?: string[]) {
        const metadata: UpdateMetadata = {
            source,
            tags,
        };

        // The update is done, so an error in one subscriber must not keep it from
        // the others.
        const errors: unknown[] = [];
        for (const subscriber of this.subscribers) {
            try {
                subscriber(this.state, metadata);
            } catch (error) {
                errors.push(error);
            }
        }
        if (errors.length > 0) throw errors[0];
    }

    /** Notify of a change that did not come from `setState`. */
    private announce(source: UpdateSource) {
        const outer = this.announcing;
        this.announcing = true;
        try {
            this.notifySubscribers(source);
        } finally {
            this.announcing = outer;
        }
    }

    /** `setState` is ignored if this returns true, to prevent recursive updates. */
    private isBusy(): boolean {
        if (!this.announcing && !this.replica.isWriting) return false;
        console.warn(
            "setState was ignored, because it was called while Mirror announces or writes a change. " +
                "Call it after that, for example in queueMicrotask().",
        );
        return true;
    }
}
