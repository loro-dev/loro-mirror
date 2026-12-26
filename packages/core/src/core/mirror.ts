/**
 * Mirror core functionality for bidirectional sync between app state and Loro CRDT
 */
import { setAutoFreeze } from "immer";
import { produce } from "./immer-instance.js";
// Mirror itself accepts frozen values and does not need this. It stays because it is
// observable: the host application's own `produce` would start to freeze its results,
// including any part of the mirrored state in them.
setAutoFreeze(false);
import {
    Container,
    ContainerID,
    ContainerType,
    EphemeralStore,
    isContainer,
    LoroDoc,
    LoroEventBatch,
    LoroList,
    LoroMap,
    LoroMovableList,
    LoroText,
    LoroTree,
    TreeID,
} from "loro-crdt";
import {
    EphemeralPatchManager,
    type EphemeralEligibleChange,
    type EphemeralPatchDelta,
    type EphemeralStoreChangeEvent,
    type PathResolverContext,
} from "./ephemeral.js";
import { DocReplica } from "./doc-replica.js";
import type { InferContainerOptions } from "../schema/types.js";
export type { InferContainerOptions } from "../schema/types.js";

import { applyEventBatchToState } from "./loroEventApply.js";
import { normalizeTreeJson } from "./tree-utils.js";
import {
    ContainerSchemaType,
    getDefaultValue,
    InferInputType,
    InferType,
    isContainerSchema,
    isListLikeSchema,
    isLoroListSchema,
    isLoroMapSchema,
    isLoroMovableListSchema,
    isLoroTreeSchema,
    LoroMapSchema,
    RootSchemaType,
    SchemaType,
    schemaContainsIgnoreField,
} from "../schema/index.js";
import { validate } from "../schema/validation.js";
import {
    getChildContainerSchema,
    getChildSchema,
    getMapFieldSchema,
} from "../schema/resolver.js";
import {
    deepEqual,
    isObject,
    isValueOfContainerType,
    applySchemaToInferOptions,
    schemaToContainerType,
    tryInferContainerType,
    getOwn,
    getRootContainerByType,
    defineCidProperty,
    hardenCidDescriptors,
    hasTransform,
    isReservedKey,
    restorePrototypes,
    applyDecode,
    applyEncode,
    decodeNestedJsonValues,
    safeStringify,
    cidsEqual,
    reuseUnchanged,
} from "./utils.js";
import { diffContainer, diffTree } from "./diff.js";
import {
    type AssignedFields,
    trackAssignments,
    unwrapDraft,
} from "./draft-assignments.js";
import { bindContainerIds } from "./container-ids.js";
import { findChangedRange, getItemSet } from "./list-pairing.js";
import { getFieldDefault, getMissingFields } from "./missing-fields.js";
import { CID_KEY } from "../constants.js";

// Plain JSON-like value used for state snapshots
type MirrorStatePrimitive = string | number | boolean | null | undefined | {};
type MirrorState = MirrorStatePrimitive | MirrorStateObject | MirrorState[];
interface MirrorStateObject {
    [k: string]: MirrorState;
}

type RootSnapshotOptions = {
    registerContainers?: boolean;
};

type RegisterContainerOptions = {
    scanNested?: boolean;
};

type ChildRegistrationContext = {
    parentSchema: ContainerSchemaType | undefined;
    parentLocalInfer: InferContainerOptions | undefined;
};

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

function hasKeyProp(c: Change): c is Extract<Change, { key: string | number }> {
    return (c as { key?: unknown }).key !== undefined;
}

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

export type ChangeKinds = {
    set: {
        container: ContainerID | "";
        key: string | number;
        value: unknown;
        kind: "set";
        childContainerType?: ContainerType;
    };
    setContainer: {
        container: ContainerID | "";
        key: string | number;
        value: unknown;
        kind: "set-container";
        childContainerType?: ContainerType;
    };
    insert: {
        container: ContainerID | "";
        key: string | number;
        value: unknown;
        kind: "insert";
    };
    insertContainer: {
        container: ContainerID | "";
        key: string | number;
        value: unknown;
        kind: "insert-container";
        childContainerType?: ContainerType;
    };
    delete: {
        container: ContainerID | "";
        key: string | number;
        value: unknown;
        kind: "delete";
    };
    move: {
        container: ContainerID;
        key: number;
        value: unknown;
        kind: "move";
        fromIndex: number;
        toIndex: number;
        childContainerType?: ContainerType;
    };
    treeCreate: {
        container: ContainerID;
        kind: "tree-create";
        parent?: TreeID;
        index: number;
        value?: unknown; // initial node.data
        // Called immediately after the node is created in Loro so we can
        // patch queued changes that place other nodes below this one.
        //
        // Note: this implies an ordering requirement when applying changes — tree creates must be
        // applied one-by-one and `onCreate` invoked right away to ensure children have the correct parent.
        onCreate(id: TreeID): void;
    };
    treeMove: {
        container: ContainerID;
        kind: "tree-move";
        target: TreeID;
        parent?: TreeID;
        index: number;
    };
    treeDelete: {
        container: ContainerID;
        kind: "tree-delete";
        target: TreeID;
    };
};

export type Change = ChangeKinds[keyof ChangeKinds];
export type MapChangeKinds =
    | ChangeKinds["insert"]
    | ChangeKinds["insertContainer"]
    | ChangeKinds["delete"];
export type ListChangeKinds =
    | ChangeKinds["insert"]
    | ChangeKinds["insertContainer"]
    | ChangeKinds["delete"];
export type MovableListChangeKinds =
    | ChangeKinds["insert"]
    | ChangeKinds["insertContainer"]
    | ChangeKinds["delete"]
    | ChangeKinds["move"]
    | ChangeKinds["set"]
    | ChangeKinds["setContainer"];
export type TreeChangeKinds =
    | ChangeKinds["treeCreate"]
    | ChangeKinds["treeMove"]
    | ChangeKinds["treeDelete"];
export type TextChangeKinds = ChangeKinds["insert"] | ChangeKinds["delete"];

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

type ContainerRegistry = Map<
    ContainerID,
    {
        schema: ContainerSchemaType | undefined;
        registered: boolean;
    }
>;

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

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
    return (
        typeof (value as PromiseLike<unknown> | undefined)?.then === "function"
    );
}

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

type MapOrList = Record<string, unknown> | unknown[];

/**
 * Visit every map and list in `value` along with the schema it follows and
 * whatever is at the same position in `counterpart`.
 */
function walkWithSchema(
    value: unknown,
    schema: SchemaType | undefined,
    visit: (node: MapOrList, schema: SchemaType, counterpart: unknown) => void,
    counterpart?: unknown,
): void {
    if (!schema || !value || typeof value !== "object") return;
    const other = (counterpart ?? {}) as Record<string, unknown>;
    if (isLoroTreeSchema(schema)) {
        if (!Array.isArray(value)) return;
        for (const [i, node] of (value as MirrorStateObject[]).entries()) {
            // Tree nodes wrap the schema-owned data in { id, data, children }.
            const otherNode = (other[i] ?? {}) as MirrorStateObject;
            walkWithSchema(node.data, schema.nodeSchema, visit, otherNode.data);
            walkWithSchema(node.children, schema, visit, otherNode.children);
        }
        return;
    }
    const node = value as Record<string, unknown>;
    visit(value as MapOrList, schema, counterpart);
    for (const key of Object.keys(node)) {
        walkWithSchema(
            node[key],
            getChildSchema(schema, key),
            visit,
            other[key],
        );
    }
}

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
 * Throw if a part of `value` that is not in `old` contains something Loro cannot
 * store. Ignore values are not stored, and encoders may accept anything.
 */
function assertStorable(
    value: unknown,
    old: unknown,
    schema: SchemaType | undefined,
    path: string[] = [],
): void {
    if (value === old || schema?.type === "ignore") return;
    if (hasTransform(schema)) return;
    const reject = (what: string) => {
        throw new Error(
            `Cannot store ${what} in LoroDoc (at "${path.join(".")}")`,
        );
    };
    if (["function", "symbol", "bigint"].includes(typeof value)) {
        reject(`a ${typeof value}`);
    }
    if (value && typeof value === "object" && !Array.isArray(value)) {
        if (value instanceof Uint8Array) return;
        // A Date, Map, Set or the like would silently lose its content.
        const tag = Object.prototype.toString.call(value).slice(8, -1);
        if (tag !== "Object") reject(`a ${tag}`);
        if (Object.hasOwn(value, "__proto__")) reject('the key "__proto__"');
    }
    if (isLoroTreeSchema(schema) && Array.isArray(value)) {
        const oldNodes = (Array.isArray(old) ? old : []) as MirrorStateObject[];
        for (const [i, node] of (value as MirrorStateObject[]).entries()) {
            const at = [...path, String(i)];
            const oldNode = oldNodes[i];
            assertStorable(node.data, oldNode?.data, schema.nodeSchema, [
                ...at,
                "data",
            ]);
            assertStorable(node.children, oldNode?.children, schema, [
                ...at,
                "children",
            ]);
        }
        return;
    }
    if (Array.isArray(value)) {
        const before: unknown[] = Array.isArray(old) ? old : [];
        const itemSchema = getChildSchema(schema);
        const { start, newEnd } = findChangedRange(before, value);
        for (let i = start; i < newEnd; i++) {
            const item: unknown = value[i];
            const at = [...path, String(i)];
            if (item === undefined && itemSchema?.type !== "ignore") {
                throw new Error(
                    `Cannot store undefined in a list (at "${at.join(".")}"). Use null or remove the item.`,
                );
            }
            // Most items of a reordered list only moved.
            if (isObject(item) && getItemSet(before).has(item)) continue;
            assertStorable(item, before[i], itemSchema, at);
        }
        return;
    }
    if (!isObject(value)) return;
    const before = (old ?? {}) as Record<string, unknown>;
    const after = value as Record<string, unknown>;
    for (const key of Object.keys(after)) {
        const child = after[key];
        if (child === before[key]) continue;
        assertStorable(child, before[key], getChildSchema(schema, key), [
            ...path,
            key,
        ]);
    }
}

/**
 * Mirror class that provides bidirectional sync between application state and Loro
 */
export class Mirror<S extends SchemaType> {
    private doc: LoroDoc;
    private schema?: S;
    private state: InferType<S>;
    /**
     * The doc-backed part of the state, without the ephemeral overlay. All
     * writes to the doc go through {@link DocReplica.transact}.
     */
    private replica: DocReplica<InferType<S>>;
    private subscribers: Set<SubscriberCallback<InferType<S>>> = new Set();
    /** Subscribers are being notified of something other than a `setState`. */
    private announcing = false;
    private options: MirrorOptions<S>;
    private containerRegistry: ContainerRegistry = new Map();
    private inferOptionsByContainerId: Map<ContainerID, InferContainerOptions> =
        new Map();
    private subscriptions: (() => void)[] = [];
    // Canonical root path (e.g., ["profile"]) per root container id
    private rootPathById: Map<ContainerID, string[]> = new Map();
    /** Root keys declared `schema.Ignore()` — memory-only; doc events for
     * them are dropped (see {@link filterIgnoredEvents}). */
    private ignoredRootKeys: Set<string> = new Set();
    /** Whether any nested (below-root) schema field is `schema.Ignore()`. */
    private hasNestedIgnoreFields = false;

    // Ephemeral patch manager (handles EphemeralStore, local tracking, path resolution, finalization)
    private ephemeralManager?: EphemeralPatchManager;
    private suppressLocalEphemeralEvents = 0;

    /**
     * Creates a new Mirror instance
     */
    constructor(options: MirrorOptions<S>) {
        this.doc = options.doc;
        this.schema = options.schema;

        // Cache Ignore fields up front: they are memory-only, so doc events
        // targeting them must be dropped before registration/application.
        if (this.schema && this.schema.type === "schema") {
            for (const [key, fieldSchema] of Object.entries(
                this.schema.definition,
            )) {
                if (fieldSchema.type === "ignore") {
                    this.ignoredRootKeys.add(key);
                } else if (schemaContainsIgnoreField(fieldSchema)) {
                    this.hasNestedIgnoreFields = true;
                }
            }
        }

        // Set default options
        this.options = {
            doc: options.doc,
            schema: options.schema,
            initialState: options.initialState || {},
            validateUpdates: options.validateUpdates !== false,
            ignoreUnknownProperties: options.ignoreUnknownProperties || false,
            debug: options.debug || false,
            checkStateConsistency: options.checkStateConsistency || false,
            inferOptions: options.inferOptions || {},
        };

        // Pre-create root containers hinted by initialState (no-op in Loro for roots)
        // so that doc.toJSON() reflects empty shapes and matches normalized state.
        this.ensureRootContainersFromInitialState();

        // Initialize in-memory state without writing to LoroDoc:
        // 1) Start from schema defaults (if any)
        // 2) Fill any missing top-level keys hinted by initialState with a normalized empty shape
        //    (arrays -> [], strings -> '', objects -> {}), but do NOT override existing values
        //    from the doc/defaults. This keeps doc pristine while providing a predictable state shape.
        // 3) After container registration, initializeContainers overlays the current LoroDoc snapshot.
        const baseState: Record<string, unknown> = {};
        const defaults = (
            this.schema ? getDefaultValue(this.schema) : undefined
        ) as Record<string, unknown> | undefined;
        if (defaults && typeof defaults === "object") {
            Object.assign(baseState, defaults);
        }

        // Merge initialState with awareness of schema:
        // - Respect Ignore fields by keeping their values in memory only
        // - For container fields, fill missing base keys with normalized empties ([], "", {})
        // - For primitives, use provided initial values if doc/defaults do not provide them
        const initForMerge = (this.options.initialState || {}) as Record<
            string,
            unknown
        >;
        if (this.schema && this.schema.type === "schema") {
            mergeInitialIntoBaseWithSchema(
                baseState,
                initForMerge,
                this.schema as RootSchemaType<
                    Record<string, ContainerSchemaType>
                >,
            );
        } else {
            const hinted = normalizeInitialShapeShallow(initForMerge);
            for (const [k, v] of Object.entries(hinted)) {
                if (!Object.hasOwn(baseState, k)) baseState[k] = v;
            }
        }

        this.state = baseState as InferType<S>;

        // Initialize ephemeral manager if store provided
        if (options.ephemeralStore) {
            this.ephemeralManager = new EphemeralPatchManager(
                options.ephemeralStore,
            );
            this.subscriptions.push(
                this.ephemeralManager.subscribe(this.handleEphemeralEvent),
            );
        }

        // Initialize Loro containers and setup subscriptions
        this.initializeContainers();

        // Subscribes to the root doc for global updates
        this.replica = new DocReplica(this.doc, this.state, {
            read: (previous) => {
                const next = reuseUnchanged(
                    previous,
                    this.readDocState(previous),
                );
                return next === previous ? undefined : next;
            },
            applyEvent: (previous, event) =>
                this.applyLoroEvent(previous, event),
            onChange: (state) => {
                this.state = this.composeState(state);
            },
            onExternalChange: () => {
                this.announce(UpdateSource.LORO);
            },
        });
        this.subscriptions.push(() => {
            this.replica.dispose();
        });
        this.state = this.composeState(this.state);
        this.warnAboutUnusedInitialState();
    }

    /** `initialState` only gives roots a shape. Most likely more was meant. */
    private warnAboutUnusedInitialState() {
        const state = this.replica.state as Record<string, unknown>;
        for (const [key, given] of Object.entries(
            this.options.initialState ?? {},
        )) {
            if (this.ignoredRootKeys.has(key)) continue;
            const actual = getOwn(state, key);
            const isUnused = isObject(given)
                ? isObject(actual) &&
                  !this.rootHasContent(key) &&
                  Object.keys(given).some(
                      (field) =>
                          given[field] !== undefined &&
                          !this.isIgnoredField(key, field) &&
                          !deepEqual(given[field], getOwn(actual, field)),
                  )
                : (Array.isArray(given) || typeof given === "string") &&
                  given.length > 0 &&
                  (actual as unknown[] | string | undefined)?.length === 0;
            if (!isUnused) continue;
            console.warn(
                `initialState does not set the content of "${key}", which the doc lacks. ` +
                    `Write it with setState once you know that no peer has it already.`,
            );
        }
    }

    private rootHasContent(key: string): boolean {
        const id = getOwn(this.doc.getShallowValue(), key) as
            | ContainerID
            | undefined;
        const root = id && this.doc.getContainerById(id);
        return root?.kind() === "Map" && (root as LoroMap).size > 0;
    }

    private isIgnoredField(rootKey: string, field: string): boolean {
        const root = getChildSchema(this.schema, rootKey);
        return getChildSchema(root, field)?.type === "ignore";
    }

    /**
     * Ensure root containers exist for keys hinted by initialState.
     * Creating root containers is a no-op in Loro (no operations are recorded),
     * but it makes them visible in doc JSON, staying consistent with Mirror state.
     */
    private ensureRootContainersFromInitialState() {
        const init = (this.options?.initialState || {}) as Record<
            string,
            unknown
        >;
        const rootSchema =
            this.schema && this.schema.type === "schema"
                ? (this.schema as RootSchemaType<
                      Record<string, ContainerSchemaType>
                  >)
                : undefined;
        for (const [key, value] of Object.entries(init)) {
            const fieldSchema = rootSchema?.definition[key];
            const containerType =
                (fieldSchema
                    ? schemaToContainerType(fieldSchema)
                    : undefined) ??
                this.inferRootContainerTypeFromInitialValue(value);
            if (!containerType) {
                // null/undefined are treated as "absent" and silently skipped.
                if (value == null) continue;
                // LoroDoc cannot store primitives at the document root — only
                // containers (Map, List, MovableList, Text, Tree). Silently
                // dropping the value would cause Mirror state to drift from
                // doc state on the next sync, so fail loudly instead.
                const fieldType = fieldSchema?.type;
                const observed = Array.isArray(value) ? "array" : typeof value;
                const detail = fieldType
                    ? `schema type "${fieldType}"`
                    : `value of type "${observed}"`;
                throw new Error(
                    `initialState["${key}"] is a primitive (${detail}), but LoroDoc only supports container types (Map, List, MovableList, Text, Tree) at the root. Wrap it under a root LoroMap (e.g. a "meta" map).`,
                );
            }

            const container = getRootContainerByType(
                this.doc,
                key,
                containerType,
            );
            this.rootPathById.set(container.id, [key]);
            this.registerContainerWithRegistry(container.id, undefined);
        }
    }

    private inferRootContainerTypeFromInitialValue(
        value: unknown,
    ): ContainerType | undefined {
        if (Array.isArray(value)) {
            return this.options.inferOptions?.defaultMovableList
                ? "MovableList"
                : "List";
        }
        if (typeof value === "string") {
            return "Text";
        }
        if (isObject(value)) {
            return "Map";
        }
        return undefined;
    }

    /**
     * Initialize containers based on schema
     */
    private initializeContainers() {
        if (this.schema && this.schema.type !== "schema") {
            throw new Error('Root schema must be of type "schema"');
        }

        // Register root containers first so registry is ready
        if (this.schema) {
            for (const key in this.schema.definition) {
                if (
                    Object.prototype.hasOwnProperty.call(
                        this.schema.definition,
                        key,
                    )
                ) {
                    const fieldSchema = this.schema.definition[key];

                    if (
                        [
                            "loro-map",
                            "loro-list",
                            "loro-text",
                            "loro-movable-list",
                            "loro-tree",
                        ].includes(fieldSchema.type)
                    ) {
                        const containerType =
                            schemaToContainerType(fieldSchema);
                        if (!containerType) {
                            continue;
                        }
                        const container = getRootContainerByType(
                            this.doc,
                            key,
                            containerType,
                        );
                        // Record canonical root path for this root container id
                        this.rootPathById.set(container.id, [key]);
                        this.registerContainerHandle(
                            container,
                            // narrowed by the type check above
                            fieldSchema as ContainerSchemaType,
                            {
                                scanNested: false,
                            },
                        );
                    }
                }
            }
        }

        // Build initial state snapshot from the current document
        const currentDocState = this.buildRootStateSnapshot();
        this.state = produce<InferType<S>>((draft) => {
            Object.assign(
                draft as unknown as Record<string, unknown>,
                currentDocState,
            );
        })(this.state);
    }

    private registerContainerHandle(
        container: Container,
        schemaType: ContainerSchemaType | undefined,
        options: RegisterContainerOptions = {},
    ) {
        const containerId = container.id;
        const shouldScanNested = options.scanNested !== false;

        // If already registered, optionally upgrade schema
        const existing = this.containerRegistry.get(containerId);
        if (existing) {
            if (!existing.schema && schemaType) {
                existing.schema = schemaType;
                // Schema was missing on initial registration (e.g. from
                // ensureRootContainersFromInitialState), so nested
                // containers were never scanned. Do it now.
                if (shouldScanNested) {
                    this.registerNestedContainers(container);
                }
            }
            return;
        }

        this.registerContainerWithRegistry(containerId, schemaType);

        // Register nested containers
        if (shouldScanNested) {
            this.registerNestedContainers(container);
        }
    }

    private registerChildContainer(
        parent: Container,
        child: Container,
        childKey: string | number,
        context: ChildRegistrationContext,
        options: RegisterContainerOptions = {},
    ) {
        const { parentSchema, parentLocalInfer } = context;
        let nestedSchema: ContainerSchemaType | undefined;

        if (parent.kind() === "Map") {
            if (
                parentSchema &&
                isLoroMapSchema(parentSchema) &&
                typeof childKey === "string"
            ) {
                const candidate = getMapFieldSchema(parentSchema, childKey);
                if (candidate?.type === "any") {
                    this.inferOptionsByContainerId.set(
                        child.id,
                        this.getInferOptionsForChild(parent.id, candidate),
                    );
                }
                if (candidate && isContainerSchema(candidate)) {
                    nestedSchema = candidate;
                }
            }
        } else if (
            parent.kind() === "List" ||
            parent.kind() === "MovableList"
        ) {
            if (
                parentSchema &&
                (isLoroListSchema(parentSchema) ||
                    isLoroMovableListSchema(parentSchema))
            ) {
                const itemSchema = parentSchema.itemSchema;
                if (itemSchema?.type === "any") {
                    this.inferOptionsByContainerId.set(
                        child.id,
                        this.getInferOptionsForChild(parent.id, itemSchema),
                    );
                }
                if (isContainerSchema(itemSchema)) {
                    nestedSchema = itemSchema;
                }
            }
        }

        if (
            !parentSchema &&
            !nestedSchema &&
            parentLocalInfer &&
            !this.inferOptionsByContainerId.has(child.id)
        ) {
            this.inferOptionsByContainerId.set(child.id, parentLocalInfer);
        }

        this.registerContainerHandle(child, nestedSchema, options);
    }

    private getChildRegistrationContext(
        parent: Container,
    ): ChildRegistrationContext {
        return {
            parentSchema: this.getContainerSchema(parent.id),
            parentLocalInfer: this.inferOptionsByContainerId.get(parent.id),
        };
    }

    /**
     * Register nested containers within a container
     */
    private registerNestedContainers(container: Container) {
        if (!container.isAttached) return;

        try {
            if (container.kind() === "Map") {
                const map = container as LoroMap;
                const context = this.getChildRegistrationContext(container);
                for (const key of map.keys()) {
                    const value = map.get(key);
                    if (isContainer(value)) {
                        this.registerChildContainer(
                            container,
                            value,
                            key,
                            context,
                        );
                    }
                }
            } else if (
                container.kind() === "List" ||
                container.kind() === "MovableList"
            ) {
                const list = container as LoroList | LoroMovableList;
                const context = this.getChildRegistrationContext(container);
                const len = list.length;
                for (let i = 0; i < len; i++) {
                    const value = list.get(i);
                    if (isContainer(value)) {
                        this.registerChildContainer(
                            container,
                            value,
                            i,
                            context,
                        );
                    }
                }
            } else if (container.kind() === "Tree") {
                const tree = container as LoroTree;
                const { parentSchema, parentLocalInfer } =
                    this.getChildRegistrationContext(container);
                let nodeSchema: ContainerSchemaType | undefined;
                if (parentSchema && isLoroTreeSchema(parentSchema)) {
                    nodeSchema = parentSchema.nodeSchema as ContainerSchemaType;
                }
                if (nodeSchema) {
                    const nodes = tree.getNodes();
                    for (const node of nodes) {
                        // Register the node.data map and its nested containers
                        this.registerContainerHandle(node.data, nodeSchema);
                    }
                } else if (!parentSchema && parentLocalInfer) {
                    const nodes = tree.getNodes();
                    for (const node of nodes) {
                        if (!this.inferOptionsByContainerId.has(node.data.id)) {
                            this.inferOptionsByContainerId.set(
                                node.data.id,
                                parentLocalInfer,
                            );
                        }
                        this.registerContainerHandle(node.data, undefined);
                    }
                }
            }
        } catch (error) {
            if (this.options.debug) {
                console.warn(
                    `Error registering nested containers for ${container.id}:`,
                    error,
                );
            }
        }
    }

    /**
     * Apply a doc event to the state. Returns undefined if it only concerns
     * Ignore fields.
     */
    private applyLoroEvent(
        previous: InferType<S>,
        event: LoroEventBatch,
    ): InferType<S> | undefined {
        // Drop events targeting Ignore fields before anything else: they must
        // not be registered, normalized, applied, or notified.
        const filtered = this.filterIgnoredEvents(event);
        if (filtered.events.length === 0) return undefined;
        // Pre-register any containers referenced in this batch
        this.registerContainersFromLoroEvent(filtered);
        try {
            // With canonicalized paths this updates roots precisely; no
            // additional root refresh is required.
            const next = this.applyNormalizedLoroEventToState(
                previous,
                this.normalizeLoroEventBatch(filtered),
            );
            // A moved list item arrives as a deletion and an insertion, for
            // which it is read from the doc again.
            if (this.hasNestedIgnoreFields && insertsContainers(filtered)) {
                this.carryNestedIgnoreValues(previous, next);
            }
            return next;
        } finally {
            this.registerContainersFromLoroEvent(filtered);
        }
    }

    /**
     * Drop events that target `schema.Ignore()` fields — an ignored root key
     * (`event.path[0]`, or the event target's root container), or a nested
     * Ignore map field when the event path resolves to one.
     *
     * Ignored fields are memory-only: applying their deltas would materialize
     * state the schema asked to skip (e.g. rebuild a streaming list item by
     * item with wrong indices) and grow the container registry with
     * containers Mirror never reads.
     *
     * Returns the batch unchanged when the schema declares no Ignore fields
     * (fast path) or when nothing was filtered.
     */
    private filterIgnoredEvents(event: LoroEventBatch): LoroEventBatch {
        if (this.ignoredRootKeys.size === 0 && !this.hasNestedIgnoreFields) {
            return event;
        }
        // Inverted doc.getShallowValue(), built only when an event's path is
        // unusable and the target's root container must be resolved instead.
        let rootKeyByCid: Map<ContainerID, string> | undefined;
        const getRootKeyByCid = () => {
            if (!rootKeyByCid) {
                rootKeyByCid = new Map();
                for (const [key, cid] of Object.entries(
                    this.doc.getShallowValue(),
                )) {
                    rootKeyByCid.set(cid as ContainerID, key);
                }
            }
            return rootKeyByCid;
        };
        const events = event.events.filter(
            (e) => !this.isIgnoredEvent(e, getRootKeyByCid),
        );
        if (events.length === event.events.length) return event;
        return { ...event, events } as LoroEventBatch;
    }

    private isIgnoredEvent(
        e: LoroEventBatch["events"][number],
        getRootKeyByCid: () => Map<ContainerID, string>,
    ): boolean {
        const path = e.path;
        if (
            Array.isArray(path) &&
            path.length > 0 &&
            typeof path[0] === "string"
        ) {
            if (this.ignoredRootKeys.has(path[0])) return true;
            return (
                this.hasNestedIgnoreFields && this.pathResolvesToIgnore(path)
            );
        }
        // Fallback for events without a usable root-anchored path: resolve
        // the target's root container and match it against ignored roots.
        const rootCid = this.rootContainerIdOf(e.target);
        if (!rootCid) return false;
        const rootKey = getRootKeyByCid().get(rootCid);
        return rootKey !== undefined && this.ignoredRootKeys.has(rootKey);
    }

    /**
     * Walk the schema along an event path; true when any position — most
     * usefully the last — resolves to an `ignore` field. Positions that leave
     * the schema (unknown keys, list indices under `any`, tree node ids)
     * resolve to `undefined` and are not ignored.
     */
    private pathResolvesToIgnore(path: (string | number)[]): boolean {
        if (!this.schema || this.schema.type !== "schema") return false;
        let current: SchemaType | undefined = (
            this.schema.definition as Record<string, SchemaType>
        )[String(path[0])];
        for (let i = 1; i < path.length && current; i++) {
            if ((current as { type: string }).type === "ignore") return true;
            current = getChildSchema(current, path[i]);
        }
        return !!current && (current as { type: string }).type === "ignore";
    }

    /** Root container id of the container `target` belongs to. */
    private rootContainerIdOf(target: ContainerID): ContainerID | undefined {
        let cur = this.doc.getContainerById(target);
        if (!cur) return undefined;
        let root = cur;
        let parent = root.parent() ?? undefined;
        while (parent) {
            root = parent;
            parent = root.parent() ?? undefined;
        }
        return root.id;
    }

    private normalizeLoroEventBatch(event: LoroEventBatch): LoroEventBatch {
        return {
            ...event,
            events: event.events.map((e) => {
                const canon = this.rootPathById.get(e.target);
                if (
                    canon &&
                    (!Array.isArray(e.path) || e.path[0] !== canon[0])
                ) {
                    return { ...e, path: canon } as typeof e;
                }
                return e;
            }),
        } as LoroEventBatch;
    }

    private applyNormalizedLoroEventToState(
        currentState: InferType<S>,
        event: LoroEventBatch,
    ): InferType<S> {
        const nextState = applyEventBatchToState(
            currentState as unknown as Record<string, unknown>,
            event,
            {
                getContainerById: (id) => this.doc.getContainerById(id),
                containerToMirrorState: (c) => this.containerToMirrorState(c),
                nodeDataWithCid: (treeId) => {
                    const schema = this.getContainerSchema(treeId);
                    return !!(schema && isLoroTreeSchema(schema));
                },
                getNodeDataCid: (treeId, nodeId) => {
                    try {
                        const node = this.doc
                            .getTree(treeId)
                            .getNodeByID(nodeId);
                        return node ? node.data.id : undefined;
                    } catch {
                        return undefined;
                    }
                },
                completeMap: (containerId, map) => {
                    const schema = this.getContainerSchema(containerId);
                    Object.assign(map, getMissingFields(map, schema));
                },
                getSchemaForKey: (containerId, mapKey) => {
                    return getChildSchema(
                        this.getContainerSchema(containerId),
                        mapKey,
                    );
                },
            },
        ) as unknown as InferType<S>;
        this.stampCidForEventTargets(nextState, event);
        return nextState;
    }

    private stampCidForEventTargets(
        state: InferType<S>,
        event: LoroEventBatch,
    ): void {
        const visited = new Set<ContainerID>();
        for (const item of event.events) {
            if (visited.has(item.target)) continue;
            visited.add(item.target);

            const container = this.doc.getContainerById(item.target);
            if (!container || container.kind() !== "Map") {
                continue;
            }

            const path = this.doc.getPathToContainer(container.id);
            if (!path || path.length === 0) continue;

            let target: unknown = state;
            for (const segment of path) {
                if (!target || typeof target !== "object") {
                    target = undefined;
                    break;
                }
                target = getOwn(target, segment);
            }

            if (target && typeof target === "object") {
                defineCidProperty(target, container.id);
            }
        }
    }

    /**
     * Processes container additions/removals from the LoroDoc
     * and ensures the containers are reflected in the container registry.
     *
     * TODO: need to handle removing containers from the registry on import
     * right now the Diff Delta only returns the number of items removed
     * not the container IDs , of those that were removed.
     */
    private registerContainersFromLoroEvent(batch: LoroEventBatch) {
        for (const event of batch.events) {
            if (event.diff.type === "list") {
                const diff = event.diff.diff;

                const schema = this.getContainerSchema(event.target);
                const itemSchema =
                    schema && isListLikeSchema(schema)
                        ? schema.itemSchema
                        : undefined;
                const parentLocalInfer = this.inferOptionsByContainerId.get(
                    event.target,
                );

                for (const change of diff) {
                    if (!change.insert) continue;
                    for (const item of change.insert) {
                        if (isContainer(item)) {
                            const container = item;

                            let containerSchema:
                                | ContainerSchemaType
                                | undefined;

                            if (itemSchema?.type === "any") {
                                this.inferOptionsByContainerId.set(
                                    container.id,
                                    this.getInferOptionsForChild(
                                        event.target,
                                        itemSchema,
                                    ),
                                );
                            } else if (isContainerSchema(itemSchema)) {
                                containerSchema = itemSchema;
                            } else if (
                                !schema &&
                                parentLocalInfer &&
                                !this.inferOptionsByContainerId.has(
                                    container.id,
                                )
                            ) {
                                this.inferOptionsByContainerId.set(
                                    container.id,
                                    parentLocalInfer,
                                );
                            }

                            this.registerContainerHandle(
                                container,
                                containerSchema,
                            );

                            if (
                                schema &&
                                itemSchema &&
                                itemSchema.type !== "any" &&
                                !containerSchema
                            ) {
                                console.warn(
                                    `Container schema not found for key  in list ${event.target}`,
                                );
                            }
                        }
                    }
                }
            } else if (event.diff.type === "map") {
                const diff = event.diff.updated;
                const parentSchema = this.getContainerSchema(event.target);
                const parentLocalInfer = this.inferOptionsByContainerId.get(
                    event.target,
                );

                for (const [key, change] of Object.entries(diff)) {
                    const schema = this.getSchemaForChild(event.target, key);
                    if (isContainer(change)) {
                        const containerSchema = isContainerSchema(schema)
                            ? schema
                            : undefined;
                        if (schema?.type === "any") {
                            this.inferOptionsByContainerId.set(
                                change.id,
                                this.getInferOptionsForChild(
                                    event.target,
                                    schema,
                                ),
                            );
                        } else if (
                            !parentSchema &&
                            parentLocalInfer &&
                            !this.inferOptionsByContainerId.has(change.id)
                        ) {
                            this.inferOptionsByContainerId.set(
                                change.id,
                                parentLocalInfer,
                            );
                        }
                        this.registerContainerHandle(change, containerSchema);

                        if (
                            parentSchema &&
                            !containerSchema &&
                            schema?.type !== "any"
                        ) {
                            console.warn(
                                `Container schema not found for key ${key} in map ${event.target}`,
                            );
                        }
                    }
                }
            } else if (event.diff.type === "tree") {
                const tree = this.doc.getTree(event.target);
                const schema = this.getContainerSchema(event.target);
                let nodeSchema: ContainerSchemaType | undefined;
                if (schema && isLoroTreeSchema(schema)) {
                    nodeSchema = schema.nodeSchema as ContainerSchemaType;
                }
                if (!nodeSchema) continue;

                for (const item of event.diff.diff) {
                    if (item.action === "create") {
                        const node = tree.getNodeByID(item.target);
                        if (node) {
                            this.registerContainerHandle(node.data, nodeSchema);
                        }
                    }
                }
            }
        }
    }

    // Tree node $cid injection happens during event application

    /**
     * Apply a set of changes to the Loro document
     */
    private applyChangesToLoro(changes: Change[]) {
        // Group changes by container for batch processing
        const changesByContainer = new Map<ContainerID | "", Change[]>();

        for (const change of changes) {
            if (!changesByContainer.has(change.container)) {
                changesByContainer.set(change.container, []);
            }
            changesByContainer.get(change.container)!.push(change);
        }

        // Process changes by container
        for (const [
            containerId,
            containerChanges,
        ] of changesByContainer.entries()) {
            if (containerId === "") {
                // Handle root level changes
                this.applyRootChanges(containerChanges);
            } else {
                // Handle container-specific changes
                const container = this.doc.getContainerById(containerId);
                if (container) {
                    this.applyContainerChanges(container, containerChanges);
                } else {
                    throw new Error(
                        `Container not found for ID: ${containerId}.
                        This is likely due to a stale reference or a synchronization issue.`,
                    );
                }
            }
        }
    }

    /**
     * Update root-level fields
     */
    private applyRootChanges(changes: Change[]) {
        for (const change of changes) {
            if (!hasKeyProp(change)) continue;
            const { key, value } = change;
            const keyStr = key.toString();

            const fieldSchema = (
                this.schema as RootSchemaType<
                    Record<string, ContainerSchemaType>
                >
            )?.definition?.[keyStr];
            const type =
                (fieldSchema && schemaToContainerType(fieldSchema)) ??
                (change as ChangeKinds["insertContainer"]).childContainerType;
            if (!type) {
                throw new Error(`"${keyStr}" cannot be a root of a LoroDoc`);
            }
            const container = getRootContainerByType(this.doc, keyStr, type);

            this.registerContainerWithRegistry(container.id, fieldSchema);

            // Apply direct changes to the container
            this.updateTopLevelContainer(container, value);
        }
    }

    /**
     * Apply multiple changes to a container
     */
    private applyContainerChanges(container: Container, changes: Change[]) {
        // Apply changes in bulk by container type
        switch (container.kind()) {
            case "Map": {
                const map = container as LoroMap;

                for (const change of changes) {
                    const { key, value, kind } = change as MapChangeKinds;
                    // If schema marks this key as Ignore, skip writing to Loro
                    const fieldSchema = this.getSchemaForChild(
                        container.id,
                        key,
                    );
                    if (fieldSchema && fieldSchema.type === "ignore") {
                        continue;
                    }
                    if (kind === "insert") {
                        map.set(key as string, value);
                    } else if (kind === "insert-container") {
                        const schema = this.getSchemaForChildContainer(
                            container.id,
                            key,
                        );
                        const childInfer =
                            fieldSchema?.type === "any"
                                ? this.getInferOptionsForChild(
                                      container.id,
                                      fieldSchema,
                                  )
                                : undefined;
                        this.insertContainerIntoMap(
                            map,
                            schema,
                            key as string,
                            value,
                            childInfer,
                        );
                    } else if (kind === "delete") {
                        // The state may show a default for a missing key.
                        if (map.get(key as string) !== undefined) {
                            map.delete(key as string);
                        }
                    } else {
                        throw new Error("Unsupported change kind for map");
                    }
                }
                break;
            }
            case "List": {
                const list = container as LoroList;
                // Process other changes (add/remove/replace)
                for (const change of changes) {
                    const { key, value, kind } = change as ListChangeKinds;
                    if (typeof key !== "number") {
                        throw new Error(`Invalid list index: ${key}`);
                    }

                    const index = key;
                    if (index < 0) {
                        console.warn(`Invalid list index: ${index}`);
                        continue;
                    }

                    if (kind === "delete") {
                        list.delete(index, 1);
                    } else if (kind === "insert") {
                        list.insert(index, value);
                    } else if (kind === "insert-container") {
                        const fieldSchema = this.getSchemaForChild(
                            container.id,
                            key,
                        );
                        const schema = this.getSchemaForChildContainer(
                            container.id,
                            key,
                        );
                        this.insertContainerIntoList(
                            list,
                            schema,
                            index,
                            value,
                            fieldSchema?.type === "any"
                                ? this.getInferOptionsForChild(
                                      container.id,
                                      fieldSchema,
                                  )
                                : undefined,
                        );
                    } else {
                        throw new Error("Unsupported change kind for list");
                    }
                }
                break;
            }
            case "MovableList": {
                const list = container as LoroMovableList;

                for (const change of changes) {
                    const { key, value, kind } =
                        change as MovableListChangeKinds;
                    if (typeof key !== "number") {
                        throw new Error(`Invalid list index: ${key}`);
                    }

                    const index = key;
                    if (index < 0) {
                        console.warn(`Invalid list index: ${index}`);
                        continue;
                    }

                    if (kind === "delete") {
                        list.delete(index, 1);
                    } else if (kind === "insert") {
                        list.insert(index, value);
                    } else if (kind === "insert-container") {
                        const fieldSchema = this.getSchemaForChild(
                            container.id,
                            key,
                        );
                        const schema = this.getSchemaForChildContainer(
                            container.id,
                            key,
                        );
                        this.insertContainerIntoList(
                            list,
                            schema,
                            index,
                            value,
                            fieldSchema?.type === "any"
                                ? this.getInferOptionsForChild(
                                      container.id,
                                      fieldSchema,
                                  )
                                : undefined,
                        );
                    } else if (kind === "move") {
                        const c = change as ChangeKinds["move"];
                        const fromIndex = c.fromIndex;
                        const toIndex = c.toIndex;
                        list.move(fromIndex, toIndex);
                    } else if (kind === "set") {
                        list.set(index, value);
                    } else if (kind === "set-container") {
                        const fieldSchema = this.getSchemaForChild(
                            container.id,
                            key,
                        );
                        const schema = this.getSchemaForChildContainer(
                            container.id,
                            key,
                        );
                        const infer =
                            fieldSchema?.type === "any"
                                ? this.getInferOptionsForChild(
                                      container.id,
                                      fieldSchema,
                                  )
                                : !schema
                                  ? this.getInferOptionsForContainer(
                                        container.id,
                                    )
                                  : undefined;
                        const [detachedContainer, _containerType] =
                            this.createContainerFromSchema(
                                schema,
                                value,
                                infer,
                            );
                        const newContainer = list.setContainer(
                            index,
                            detachedContainer,
                        );

                        if (!schema && infer) {
                            this.inferOptionsByContainerId.set(
                                newContainer.id,
                                infer,
                            );
                        }
                        this.registerContainerHandle(newContainer, schema);
                        this.initializeContainer(newContainer, value);
                    } else {
                        throw new Error();
                    }
                }

                break;
            }
            case "Text": {
                const text = container as LoroText;
                // Text containers only support direct value updates
                for (const change of changes) {
                    if (!("value" in change)) continue;
                    const v = (change as TextChangeKinds).value;
                    if (typeof v === "string") {
                        text.update(v);
                    } else {
                        // ignore
                    }
                }
                break;
            }
            case "Tree": {
                const tree = container as LoroTree;
                const treeSchema = this.getContainerSchema(tree.id);
                const nodeSchema = isLoroTreeSchema(treeSchema)
                    ? treeSchema.nodeSchema
                    : undefined;

                for (const change of changes) {
                    if (change.kind === "tree-create") {
                        const { data, id } = tree.createNode(
                            change.parent,
                            change.index,
                        );
                        change.onCreate(id);
                        if (!nodeSchema) {
                            this.inferOptionsByContainerId.set(
                                data.id,
                                this.getInferOptionsForContainer(tree.id),
                            );
                        }
                        this.registerContainerHandle(data, nodeSchema);
                        this.initializeContainer(data, change.value);
                    } else if (change.kind === "tree-move") {
                        tree.move(change.target, change.parent, change.index);
                    } else if (change.kind === "tree-delete") {
                        tree.delete(change.target);
                    } else {
                        // ignore non-tree changes for tree container
                    }
                }
                break;
            }
            default:
                console.warn(`Unsupported container type: ${container.kind()}`);
        }
    }

    /**
     * Update a top-level container directly with a new value
     */
    private updateTopLevelContainer(container: Container, value: unknown) {
        const kind = container.kind();

        switch (kind) {
            case "Text":
                this.updateTextContainer(container as LoroText, value);
                break;
            case "List":
                this.updateListContainer(container as LoroList, value);
                break;
            case "Map":
                this.updateMapContainer(container as LoroMap, value);
                break;
            case "MovableList":
                this.updateListContainer(container as LoroMovableList, value);
                break;
            case "Tree":
                this.updateTreeContainer(container as LoroTree, value);
                break;
            default:
                throw new Error(
                    `Unknown container kind for top-level update: ${kind}.
                    This is likely a programming error or unsupported container type.`,
                );
        }
    }

    /**
     * Update a Text container
     */
    private updateTextContainer(text: LoroText, value: unknown) {
        if (typeof value !== "string") {
            throw new Error("Text value must be a string");
        }
        text.update(value);
    }

    /**
     * Update a List container
     */
    private updateListContainer(
        list: LoroList | LoroMovableList,
        value: unknown,
    ) {
        // Replace entire list
        if (Array.isArray(value)) {
            // Find the schema for this container path
            const schema = this.getContainerSchema(list.id);

            if (
                schema &&
                !isLoroListSchema(schema) &&
                !isLoroMovableListSchema(schema)
            ) {
                throw new Error(
                    `Invalid schema for list: ${schema.type}. Expected LoroListSchema`,
                );
            }

            this.updateListByIndex(list, value, schema?.itemSchema);
        } else {
            throw new Error("List value must be an array");
        }
    }

    /**
     * Make a list that the state did not contain yet hold `newItems`. It may
     * have old items, for example a mergeable list that is created again.
     */
    private updateListByIndex(
        list: LoroList | LoroMovableList,
        newItems: unknown[],
        itemSchema: SchemaType | undefined,
    ) {
        // First, clear the list
        const oldLength = list.length;

        // Instead of clearing everything and re-adding, update existing items and add/remove as needed
        const maxLength = Math.max(oldLength, newItems.length);

        for (let i = 0; i < maxLength; i++) {
            if (i >= oldLength) {
                // Add new item
                this.insertItemIntoList(list, i, newItems[i], itemSchema);
            } else if (i >= newItems.length) {
                // Remove excess items, starting from the end
                list.delete(newItems.length, oldLength - newItems.length);
                break;
            } else {
                // Update existing item
                const oldItem = list.get(i);
                const newItem = newItems[i];

                if (!deepEqual(oldItem, newItem)) {
                    list.delete(i, 1);
                    this.insertItemIntoList(list, i, newItem, itemSchema);
                }
            }
        }
    }

    /**
     * Helper to insert an item into a list, handling containers appropriately
     */
    private insertItemIntoList(
        list: LoroList | LoroMovableList,
        index: number,
        item: unknown,
        itemSchema: SchemaType | undefined,
    ) {
        const baseInfer = this.getInferOptionsForContainer(list.id);
        const effectiveInfer = this.getInferOptionsForChild(
            list.id,
            itemSchema,
        );

        let containerSchema: ContainerSchemaType | undefined;
        let containerType: ContainerType | undefined;

        if (itemSchema && isContainerSchema(itemSchema)) {
            containerSchema = itemSchema;
            containerType = schemaToContainerType(itemSchema);
        } else if (!itemSchema || itemSchema.type === "any") {
            containerType = tryInferContainerType(item, effectiveInfer);
        }

        if (
            containerType &&
            (!containerSchema || isValueOfContainerType(containerType, item))
        ) {
            const childInfer = containerSchema
                ? undefined
                : effectiveInfer || baseInfer;
            this.insertContainerIntoList(
                list,
                containerSchema,
                index,
                item,
                childInfer,
            );
            return;
        }

        // Default to simple insert
        list.insert(index, applyEncode(itemSchema, item));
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

    /** Path resolver context for EphemeralPatchManager */
    private get ephemeralCtx(): PathResolverContext {
        return {
            doc: this.doc,
            decodeField: (containerId, key, value) => {
                const fieldSchema = this.getSchemaForChild(containerId, key);
                return applyDecode(fieldSchema, value);
            },
        };
    }

    /**
     * Compose state by overlaying ephemeral patches on top of base state.
     * If no ephemeral manager or no patches, returns base unchanged.
     */
    private composeState(base: InferType<S>): InferType<S> {
        if (!this.ephemeralManager) return base;
        return this.ephemeralManager.compose(base, this.ephemeralCtx);
    }

    private applyEphemeralDeltas(
        deltas: readonly EphemeralPatchDelta[],
        state: InferType<S> = this.state,
    ): InferType<S> {
        if (!this.ephemeralManager || deltas.length === 0) return state;
        return this.ephemeralManager.applyDelta(
            state,
            this.replica.state,
            deltas,
            this.ephemeralCtx,
        );
    }

    /** Whether the state shows a default for `key` if the map lacks it. */
    private hasDefault = (containerId: ContainerID, key: string): boolean =>
        getFieldDefault(this.getContainerSchema(containerId), key) !==
        undefined;

    private withSuppressedLocalEphemeralEvents<T>(callback: () => T): T {
        this.suppressLocalEphemeralEvents += 1;
        try {
            return callback();
        } finally {
            this.suppressLocalEphemeralEvents -= 1;
        }
    }

    /**
     * Handle events from the EphemeralStore (both local and remote)
     */
    private handleEphemeralEvent = (event: EphemeralStoreChangeEvent) => {
        if (event.by === "local" && this.suppressLocalEphemeralEvents > 0) {
            return;
        }
        // Patches are placed by container path, which Loro resolves against the
        // doc as it is now, so the state has to match it.
        this.replica.view(() => {
            this.state = this.applyEphemeralDeltas(event.deltas);
        });
        this.notifySubscribers(UpdateSource.EPHEMERAL);
    };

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
        if (!this.ephemeralManager || !this.ephemeralManager.hasLocalPatches)
            return;

        const finalized = this.replica.transact((tx) => {
            // A subscriber may have finalized while the state caught up.
            if (!this.ephemeralManager?.hasLocalPatches) return false;
            tx.write(() => {
                this.withSuppressedLocalEphemeralEvents(() =>
                    this.ephemeralManager?.finalize(this.doc, this.hasDefault),
                );
            });
            // Patches may be gone even if nothing was written to the doc.
            this.state = this.composeState(this.replica.state);
            return true;
        });
        if (finalized) this.announce(UpdateSource.MIRROR);
    }

    /**
     * Stop following the doc and the ephemeralStore, and drop all subscribers.
     * Ephemeral values that are not finalized yet are not written to the doc.
     */
    dispose() {
        // Clean up ephemeral resources
        this.ephemeralManager?.dispose();

        this.subscribers.clear();
        this.subscriptions.forEach((x) => {
            x();
        });
        this.subscriptions.length = 0;
    }

    /**
     * Attaches a detached container to a map
     *
     * If the schema is provided, the container will be registered with the schema
     */
    private insertContainerIntoMap(
        map: LoroMap,
        schema: ContainerSchemaType | undefined,
        key: string,
        value: unknown,
        childInferOptions?: InferContainerOptions,
    ) {
        const infer = this.getInferOptionsForMapChild(
            map.id,
            childInferOptions,
        );
        let insertedContainer: Container | undefined;
        if (infer?.mergeableMapChildContainers) {
            const containerType = this.getContainerTypeForInsert(
                schema,
                value,
                infer,
            );
            insertedContainer = this.insertMergeableContainerIntoMap(
                map,
                key,
                containerType,
            );
        } else {
            const [detachedContainer] = this.createContainerFromSchema(
                schema,
                value,
                infer,
            );
            insertedContainer = map.setContainer(key, detachedContainer);
        }

        if (!insertedContainer) {
            throw new Error("Failed to insert container into map");
        }

        if (!schema && infer) {
            this.inferOptionsByContainerId.set(insertedContainer.id, infer);
        }

        this.registerContainerHandle(insertedContainer, schema);

        if (infer?.mergeableMapChildContainers) {
            this.updateTopLevelContainer(insertedContainer, value);
        } else {
            this.initializeContainer(insertedContainer, value);
        }
        return insertedContainer;
    }

    private insertMergeableContainerIntoMap(
        map: LoroMap,
        key: string,
        containerType: ContainerType,
    ): Container {
        const existing = map.get(key);
        if (isContainer(existing) && existing.kind() === containerType) {
            return existing;
        }

        if (existing !== undefined) {
            map.delete(key);
        }

        switch (containerType) {
            case "Map":
                return map.ensureMergeableMap(key);
            case "List":
                return map.ensureMergeableList(key);
            case "MovableList":
                return map.ensureMergeableMovableList(key);
            case "Text":
                return map.ensureMergeableText(key);
            case "Tree":
                return map.ensureMergeableTree(key);
            default:
                throw new Error(
                    `Unsupported mergeable map child container type: ${containerType}`,
                );
        }
    }

    /**
     * Fill a container that was just attached to its parent and registered. A
     * value that does not fit, such as null for an optional map, leaves it empty.
     */
    private initializeContainer(container: Container, value: unknown) {
        if (isValueOfContainerType(container.kind(), value)) {
            this.updateTopLevelContainer(container, value);
        }
    }

    /**
     * Resolve the container type for an insert without allocating a detached container.
     */
    private getContainerTypeForInsert(
        schema: ContainerSchemaType | undefined,
        value: unknown,
        inferOptions?: InferContainerOptions,
    ): ContainerType {
        const containerType = schema
            ? schemaToContainerType(schema)
            : tryInferContainerType(value, inferOptions);

        if (!containerType) {
            throw new Error(`Unknown schema type: ${containerType}`);
        }

        return containerType;
    }

    /**
     * Create a new detached container based on a given schema.
     *
     * If the schema is undefined, we infer the container type from the value.
     */
    private createContainerFromSchema(
        schema: ContainerSchemaType | undefined,
        value: unknown,
        inferOptions?: InferContainerOptions,
    ): [Container, ContainerType] {
        const containerType = this.getContainerTypeForInsert(
            schema,
            value,
            inferOptions,
        );

        switch (containerType) {
            case "Map":
                return [new LoroMap(), "Map"];
            case "List":
                return [new LoroList(), "List"];
            case "MovableList":
                return [new LoroMovableList(), "MovableList"];
            case "Text":
                return [new LoroText(), "Text"];
            case "Tree":
                return [new LoroTree(), "Tree"];
            default:
                throw new Error(`Unknown schema type: ${containerType}`);
        }
    }

    /**
     * Attaches a detached container to a list
     *
     * If the schema is provided, the container will be registered with the schema
     */
    private insertContainerIntoList(
        list: LoroList | LoroMovableList,
        schema: ContainerSchemaType | undefined,
        index: number,
        value: unknown,
        childInferOptions?: InferContainerOptions,
    ) {
        const infer =
            childInferOptions ||
            (!schema ? this.getInferOptionsForContainer(list.id) : undefined);
        const [detachedContainer, _containerType] =
            this.createContainerFromSchema(schema, value, infer);
        let insertedContainer: Container | undefined;

        if (index === undefined) {
            insertedContainer = list.pushContainer(detachedContainer);
        } else {
            insertedContainer = list.insertContainer(index, detachedContainer);
        }

        if (!insertedContainer) {
            throw new Error("Failed to insert container into list");
        }

        if (!schema && infer) {
            this.inferOptionsByContainerId.set(insertedContainer.id, infer);
        }

        this.registerContainerHandle(insertedContainer, schema);

        this.initializeContainer(insertedContainer, value);
        return insertedContainer;
    }

    /**
     * Update a Tree container using existing tree diff to generate precise create/move/delete
     * and nested node.data changes, then apply via container change appliers.
     */
    private updateTreeContainer(tree: LoroTree, value: unknown) {
        if (!Array.isArray(value)) {
            throw new Error("Tree value must be an array of nodes");
        }

        // Normalize current tree JSON from Loro to Mirror node shape
        const current: unknown[] = normalizeTreeJsonForMirror(tree.toJSON());
        const next: unknown[] = value as unknown[];

        // Optional schema to enable nested node.data diffs
        const parentSchema = this.getContainerSchema(tree.id);
        const treeSchema =
            parentSchema && isLoroTreeSchema(parentSchema)
                ? parentSchema
                : undefined;

        // Compute changes
        const changes = diffTree(
            this.doc,
            current,
            next,
            tree.id,
            treeSchema,
            this.options?.inferOptions,
        );

        if (changes.length === 0) return;

        // Group changes by container; apply tree ops first, then nested containers.
        // The order here matters for trees: child creates may depend on a parent's freshly
        // assigned ID (filled via `onCreate`), so we must apply creates in order.
        const grouped = new Map<ContainerID | "", Change[]>();
        for (const ch of changes) {
            const cid = ch.container;
            const arr = grouped.get(cid);
            if (arr) arr.push(ch);
            else grouped.set(cid, [ch]);
        }

        // Apply structural tree changes on the target tree first
        const treeGroup = grouped.get(tree.id);
        if (treeGroup && treeGroup.length) {
            this.applyContainerChanges(tree, treeGroup);
            grouped.delete(tree.id);
        }

        // Apply nested container changes (e.g., node.data maps)
        for (const [cid, group] of grouped) {
            if (cid === "") continue;
            const container = this.doc.getContainerById(cid);
            if (!container || group.length === 0) continue;
            this.applyContainerChanges(container, group);
        }
    }

    /**
     * Update a Map container
     */
    private updateMapContainer(map: LoroMap, value: unknown) {
        // Replace entire map
        if (!isObject(value)) {
            throw new Error("Map value must be an object");
        }

        // Schema for this container (optional)
        const schema = this.getContainerSchema(map.id);

        // Get current keys
        const currentKeys = new Set(map.keys());

        // Process each field in the new value
        for (const [key, val] of Object.entries(value)) {
            if (key === CID_KEY) continue; // Skip CID
            // Treat explicit undefined the same as an absent key. This avoids
            // writing Loro nulls when updating newly ensured mergeable maps.
            if (val === undefined) continue;
            // If we have a loro-map schema, use it; otherwise, infer
            if (schema && schema.type === "loro-map") {
                this.updateMapEntry(map, key, val, schema);
            } else {
                // Infer whether this is a container
                const infer = this.getInferOptionsForContainer(map.id);
                const ct = tryInferContainerType(val, infer);
                if (ct) {
                    // No child schema; insert with inferred container type
                    this.insertContainerIntoMap(
                        map,
                        undefined,
                        key,
                        val,
                        infer,
                    );
                } else {
                    map.set(key, val);
                }
            }
            currentKeys.delete(key);
        }

        // Delete keys that are no longer present
        for (const key of currentKeys) {
            map.delete(key);
        }
    }

    /**
     * Helper to update a single entry in a map
     */
    private updateMapEntry(
        map: LoroMap,
        key: string,
        value: unknown,
        schema: SchemaType | null,
    ) {
        if (key === CID_KEY) return; // Ignore CID in writes
        // Check if this field should be a container according to schema
        const mapSchema = schema?.type === "loro-map" ? schema : null;
        if (mapSchema) {
            const fieldSchema = getMapFieldSchema(mapSchema, key);
            if (fieldSchema && fieldSchema.type === "ignore") {
                // Skip ignore fields: they live only in mirrored state
                return;
            }
            if (fieldSchema?.type === "any") {
                const infer = this.getInferOptionsForChild(map.id, fieldSchema);
                const ct = tryInferContainerType(value, infer);
                if (ct) {
                    this.insertContainerIntoMap(
                        map,
                        undefined,
                        key,
                        value,
                        infer,
                    );
                    return;
                }
            }
            if (fieldSchema && isContainerSchema(fieldSchema)) {
                const ct = schemaToContainerType(fieldSchema);
                if (ct && isValueOfContainerType(ct, value)) {
                    this.insertContainerIntoMap(map, fieldSchema, key, value);
                    return; // Avoid overwriting the inserted container
                }
            }

            // Primitive schema (possibly with transform) — encode and set
            map.set(key, applyEncode(fieldSchema, value));
            return;
        }

        // Default to simple set (no schema available)
        map.set(key, value);
    }

    /**
     * Get current state
     */
    getState(): InferType<S> {
        return this.state;
    }

    /**
     * @internal
     * Advanced ephemeral hot path. Prefer `setState` for the public API surface.
     */
    private patchEphemeral(
        containerId: ContainerID,
        key: string,
        value: string | number | boolean | null,
        options?: Pick<SetStateOptions, "finalizeTimeout" | "tags">,
    ): void {
        if (this.isBusy()) return;
        if (!this.ephemeralManager) {
            throw new Error("patchEphemeral requires an ephemeralStore");
        }
        const change: Change = {
            container: containerId,
            key,
            value,
            kind: "set",
        };
        const changed = this.replica.transact(() => {
            if (!this.ephemeralManager?.isEligible(change, this.doc)) {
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
     * Write to the EphemeralStore, and drop what `docChanges`, which are in the
     * doc already, replaced there. Returns whether anything changed.
     */
    private writeEphemeral(
        changes: EphemeralEligibleChange[],
        finalizeTimeout: number | undefined,
        docChanges: Change[] = [],
    ): boolean {
        const manager = this.ephemeralManager;
        if (!manager) return false;
        const [dropped, written] = this.withSuppressedLocalEphemeralEvents(
            () => [
                manager.dropReplaced(docChanges, this.doc),
                manager.writeChanges(changes),
            ],
        );
        const deltas = [...dropped, ...written];
        if (deltas.length === 0) return false;
        // Schedule debounced finalization
        if (written.length > 0) {
            manager.scheduleFinalizeAfter(finalizeTimeout, () => {
                this.finalizeEphemeralPatches();
            });
        }
        this.state = this.applyEphemeralDeltas(deltas);
        return true;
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
    setState(
        updater:
            | ((state: InferType<S>) => InferType<S> | InferInputType<S> | void)
            | ((state: Readonly<InferInputType<S>>) => InferInputType<S>)
            | Partial<InferInputType<S>>,
        options?: SetStateOptions,
    ): void {
        if (this.isBusy()) return;

        this.replica.transact((tx) => {
            const { newState, assigned } = this.computeNextState(updater);

            const docChanges: Change[] = [];
            const ephemeralChanges: EphemeralEligibleChange[] = [];
            tx.write(() => {
                // Diff against the composed state (not the replica's) so that
                // remote ephemeral values are not treated as local changes.
                const changes = diffContainer(
                    this.doc,
                    this.state,
                    newState,
                    "",
                    this.schema,
                    this.options?.inferOptions,
                    assigned,
                );
                const manager = this.ephemeralManager;
                for (const change of changes) {
                    if (manager?.isEligible(change, this.doc)) {
                        ephemeralChanges.push(change);
                    } else {
                        docChanges.push(change);
                    }
                }
                this.applyChangesToLoro(docChanges);
                const isMemoryUnchanged =
                    manager && !this.hasIgnoreChanges(newState);
                // Then the commit says all there is to know.
                if (isMemoryUnchanged) return undefined;

                const bound = bindContainerIds(
                    this.doc,
                    this.state,
                    newState,
                    this.schema,
                );
                if (!manager) return bound;
                // `bound` contains ephemeral values, so only take the values
                // that are not in the doc from it.
                return reuseUnchanged(
                    this.replica.state,
                    this.readDocState(bound),
                );
            }, toCommitOptions(options));
            this.writeEphemeral(
                ephemeralChanges,
                options?.finalizeTimeout,
                docChanges,
            );

            if (this.options.checkStateConsistency && !this.ephemeralManager) {
                this.checkStateConsistency();
            }
        });

        this.notifySubscribers(
            UpdateSource.MIRROR,
            normalizeTags(options?.tags),
        );
    }

    /** Whether any `schema.Ignore()` value may differ from the current state. */
    private hasIgnoreChanges(newState: InferType<S>): boolean {
        if (this.ignoredRootKeys.size === 0 && !this.hasNestedIgnoreFields) {
            return false;
        }
        const isChanged = (
            value: unknown,
            old: unknown,
            schema: SchemaType | undefined,
        ): boolean => {
            if (value === old || !schema) return false;
            if (schema.type === "ignore") return true;
            if (isLoroTreeSchema(schema)) {
                if (!Array.isArray(value)) return false;
                return value.some((node: MirrorStateObject, i) => {
                    const oldNode = (old as MirrorStateObject[] | undefined)?.[
                        i
                    ];
                    return (
                        isChanged(
                            node.data,
                            oldNode?.data,
                            schema.nodeSchema,
                        ) || isChanged(node.children, oldNode?.children, schema)
                    );
                });
            }
            if (!value || typeof value !== "object") return false;
            const before = (old ?? {}) as Record<string, unknown>;
            const after = value as Record<string, unknown>;
            return [
                ...new Set([...Object.keys(before), ...Object.keys(after)]),
            ].some((key) =>
                isChanged(after[key], before[key], getChildSchema(schema, key)),
            );
        };
        return isChanged(newState, this.state, this.schema);
    }

    /** Compute and validate the state a `setState` call asks for. */
    private computeNextState(
        updater:
            | ((state: InferType<S>) => InferType<S> | InferInputType<S> | void)
            | ((state: Readonly<InferInputType<S>>) => InferInputType<S>)
            | Partial<InferInputType<S>>,
    ): { newState: InferType<S>; assigned: AssignedFields | undefined } {
        let assigned: AssignedFields | undefined;
        // Calculate new state; support mutative or return-based updater via Immer
        const newState =
            typeof updater === "function"
                ? produce<InferType<S>>(this.state, (draft) => {
                      const tracking =
                          this.schema &&
                          trackAssignments(
                              draft as InferType<S> & object,
                              this.schema,
                              this.doc,
                          );
                      assigned = tracking?.assigned;
                      const returned = (
                          updater as (
                              state: InferType<S>,
                          ) => InferType<S> | void
                      )(tracking?.tracked ?? (draft as InferType<S>));
                      const res = unwrapDraft(returned);
                      if (isPromiseLike(res)) {
                          // It goes on with a draft that is revoked by then.
                          res.then(undefined, () => {});
                          throw new Error(
                              "The updater passed to setState must not be async. Await first, then call setState.",
                          );
                      }
                      // Anything else is the value of an expression, such as
                      // the new length in `s => s.list.push(item)`.
                      if (isObject(res) && res !== (draft as unknown)) {
                          return res as unknown as typeof draft;
                      }
                  })
                : (Object.assign(
                      {},
                      this.state as unknown as Record<string, unknown>,
                      updater as Record<string, unknown>,
                  ) as InferType<S>);

        // Immer's strict shallow copy keeps `$cid` but drops its read-only flags; restore
        // them before anything else observes the new state.
        hardenCidDescriptors(newState, this.state);

        // Validate state if needed
        if (this.options.validateUpdates) {
            const validation =
                this.schema &&
                validate(this.schema, newState, this.state, {
                    ignoreUnknownProperties:
                        this.options.ignoreUnknownProperties,
                });
            if (validation && !validation.valid) {
                const errorMessage = `State validation failed: ${validation.errors?.join(
                    ", ",
                )}`;
                throw new Error(errorMessage);
            }
        }

        // Loro only rejects these once part of the update has been written.
        assertStorable(newState, this.state, this.schema);

        return { newState: this.emptyRemovedRoots(newState), assigned };
    }

    /** Roots of a LoroDoc always exist, so removing one means to empty it. */
    private emptyRemovedRoots(newState: InferType<S>): InferType<S> {
        const old = this.state as Record<string, unknown>;
        const next = { ...(newState as Record<string, unknown>) };
        let isChanged = false;
        for (const key of new Set([
            ...Object.keys(old),
            ...Object.keys(next),
        ])) {
            if (this.ignoredRootKeys.has(key)) continue;
            if (next[key] !== undefined && next[key] !== null) continue;
            const value = old[key];
            if (value === undefined || value === null) {
                if (next[key] !== null) continue;
                delete next[key];
            } else if (Array.isArray(value)) next[key] = [];
            else next[key] = typeof value === "string" ? "" : {};
            isChanged = true;
        }
        return isChanged ? (next as InferType<S>) : newState;
    }

    checkStateConsistency() {
        // Compare the replica's state (doc-only + Ignore) against a fresh doc snapshot.
        // Using this.state would include the ephemeral overlay and always diverge
        // when ephemeral patches are active.
        const base = this.replica.state;
        const snapshot = this.readDocState(base, { registerContainers: false });
        // Ignore list items are stored in the doc, so readDocState returns them
        // from there, but like all Ignore values they are not compared.
        const excludeIgnoreItems = (
            list: MapOrList,
            schema: SchemaType,
            other: unknown,
        ) => {
            if (!Array.isArray(list) || !Array.isArray(other)) return;
            if (getChildSchema(schema)?.type !== "ignore") return;
            const shared = Math.min(list.length, other.length);
            for (let i = 0; i < shared; i++) list[i] = other[i];
        };
        if (this.hasNestedIgnoreFields) {
            walkWithSchema(snapshot, this.schema, excludeIgnoreItems, base);
        }
        // `$cid` is non-enumerable, so `deepEqual` cannot see it; compare the markers
        // separately to catch a tampered or stale container id in the state.
        const valuesDiverged = !deepEqual(base, snapshot);
        const cidsDiverged = !cidsEqual(base, snapshot);
        if (valuesDiverged || cidsDiverged) {
            console.error(
                valuesDiverged
                    ? "State diverged"
                    : `State diverged ($cid mismatch; values are equal)`,
                safeStringify(base),
                safeStringify(snapshot),
            );
            throw new Error("[InternalError] State diverged");
        }
    }

    private containerToMirrorState(
        c: Container,
        options: RootSnapshotOptions = {},
    ): MirrorState {
        const kind = c.kind();
        const schema = this.getContainerSchema(c.id);
        if (kind === "Map") {
            const m = c as LoroMap;
            const obj: MirrorStateObject = {};
            const childRegistrationContext = options.registerContainers
                ? this.getChildRegistrationContext(c)
                : undefined;
            defineCidProperty(obj, c.id);
            for (const k of m.keys()) {
                if (isReservedKey(k)) continue;
                const v = m.get(k);
                if (isContainer(v)) {
                    if (childRegistrationContext) {
                        this.registerChildContainer(
                            c,
                            v,
                            k,
                            childRegistrationContext,
                            {
                                scanNested: false,
                            },
                        );
                    }
                    obj[k] = this.containerToMirrorState(v, options);
                } else {
                    // Decode primitive values using field schema
                    const fieldSchema = getChildSchema(schema, k);
                    obj[k] = applyDecode(
                        fieldSchema,
                        restorePrototypes(v),
                    ) as MirrorState;
                }
            }
            return Object.assign(obj, getMissingFields(obj, schema));
        } else if (kind === "List" || kind === "MovableList") {
            const arr: MirrorState[] = [];
            const l = c as unknown as LoroList | LoroMovableList;
            const len = l.length;
            const childRegistrationContext = options.registerContainers
                ? this.getChildRegistrationContext(c)
                : undefined;
            // Get item schema for decoding list items
            const itemSchema = getChildSchema(schema);
            for (let i = 0; i < len; i++) {
                const v = l.get(i);
                if (isContainer(v)) {
                    if (childRegistrationContext) {
                        this.registerChildContainer(
                            c,
                            v,
                            i,
                            childRegistrationContext,
                            {
                                scanNested: false,
                            },
                        );
                    }
                    arr.push(this.containerToMirrorState(v, options));
                } else {
                    // Decode primitive items using item schema
                    arr.push(
                        applyDecode(
                            itemSchema,
                            restorePrototypes(v),
                        ) as MirrorState,
                    );
                }
            }
            return arr;
        } else if (kind === "Text") {
            // LoroText toJSON returns a string
            return (c as LoroText).toJSON();
        } else if (kind === "Tree") {
            const t = c as LoroTree;
            if (options.registerContainers) {
                this.registerNestedContainers(c);
            }
            const normalized = normalizeTreeJsonForMirror(t.toJSON());
            if (isLoroTreeSchema(schema)) {
                const dataById = new Map<string, LoroMap>(
                    t.getNodes().map((node) => [node.id, node.data]),
                );
                const complete = (nodes: typeof normalized) => {
                    for (const node of nodes) {
                        node.data = this.readTreeNodeData(
                            node.data,
                            dataById.get(node.id),
                            schema.nodeSchema,
                            options,
                        );
                        complete(node.children);
                    }
                };
                complete(normalized);
            }
            return normalized as unknown as MirrorState;
        }
        // Fallback
        return c.toJSON();
    }

    /** Complete the JSON of a tree node's data with `$cid` and decoded values. */
    private readTreeNodeData(
        json: Record<string, unknown>,
        map: LoroMap | undefined,
        schema: SchemaType,
        options: RootSnapshotOptions,
    ): Record<string, unknown> {
        if (!map) return json;
        // JSON leaves out the ids of nested maps. Read the container instead,
        // but only if there may be any, since that is slower.
        const isNested = Object.values(json).some(
            (value) => value && typeof value === "object",
        );
        if (isNested) {
            return this.containerToMirrorState(
                map,
                options,
            ) as MirrorStateObject;
        }
        delete json[CID_KEY];
        defineCidProperty(json, map.id);
        decodeNestedJsonValues(json, schema);
        return Object.assign(json, getMissingFields(json, schema));
    }

    /**
     * Read the whole state from the LoroDoc, as a successor of `previous`.
     * Ignore fields are preserved from the previous state at every depth
     * (they only exist in memory and are not backed by LoroDoc).
     */
    private readDocState(
        previousState: InferType<S>,
        options?: RootSnapshotOptions,
    ): InferType<S> {
        const previous = previousState as Record<string, unknown>;
        const snapshot = this.buildRootStateSnapshot(previous, options);
        // The snapshot leaves out some empty roots that the state shows.
        const declared =
            this.schema?.type === "schema" ? this.schema.definition : undefined;
        const shapes = normalizeInitialShapeShallow(previous);
        for (const key of Object.keys(shapes)) {
            if (Object.hasOwn(snapshot, key)) continue;
            if (declared && !Object.hasOwn(declared, key)) continue;
            snapshot[key] = shapes[key];
        }
        if (this.hasNestedIgnoreFields) {
            this.carryNestedIgnoreValues(previous, snapshot);
        }
        return snapshot as InferType<S>;
    }

    /**
     * Copy nested Ignore values between two states. Maps are matched by
     * container id, because list positions may have shifted in between. This
     * modifies `to`, but none of the maps that it shares with `from`.
     */
    private carryNestedIgnoreValues(from: unknown, to: unknown) {
        const previousById = new Map<unknown, Record<string, unknown>>();
        walkWithSchema(from, this.schema, (map) => {
            if (!Array.isArray(map)) previousById.set(map[CID_KEY], map);
        });
        walkWithSchema(to, this.schema, (map, schema) => {
            // The root has no container id; its own Ignore keys are kept above.
            if (Array.isArray(map) || !map[CID_KEY]) return;
            const memory = previousById.get(map[CID_KEY]) ?? {};
            for (const key of new Set([
                ...Object.keys(map),
                ...Object.keys(memory),
            ])) {
                if (getChildSchema(schema, key)?.type !== "ignore") continue;
                if (!Object.hasOwn(memory, key)) delete map[key];
                else if (map[key] !== memory[key]) map[key] = memory[key];
            }
        });
    }

    /**
     * Build a fresh state snapshot from the LoroDoc.
     *
     * When `prevState` is provided, Ignore fields are preserved from it
     * (they only exist in memory and are not backed by LoroDoc).
     */
    private buildRootStateSnapshot(
        prevState?: Record<string, unknown>,
        options: RootSnapshotOptions = { registerContainers: true },
    ): Record<string, unknown> {
        if (!this.schema || this.schema.type !== "schema") {
            // Fallback to previous normalization if no schema
            return toNormalizedJson(this.doc) as Record<string, unknown>;
        }

        const root: Record<string, unknown> = {};
        const rootSchema = this.schema as RootSchemaType<
            Record<string, ContainerSchemaType>
        >;
        for (const key in rootSchema.definition) {
            const fieldSchema = rootSchema.definition[key];
            // Preserve Ignore fields from previous state — they are memory-only
            if ((fieldSchema as { type: string }).type === "ignore") {
                if (prevState && Object.hasOwn(prevState, key)) {
                    root[key] = prevState[key];
                }
                continue;
            }
            const containerType = schemaToContainerType(fieldSchema);
            if (!containerType) continue;
            const container = getRootContainerByType(
                this.doc,
                key,
                containerType,
            );
            // Always include maps to expose $cid for stable identity
            if (containerType === "Map") {
                root[key] = this.containerToMirrorState(container, options);
            } else if (
                containerType === "List" ||
                containerType === "MovableList"
            ) {
                // Always include lists, even if empty, to match Mirror's state shape
                root[key] = this.containerToMirrorState(container, options);
            } else if (containerType === "Text") {
                // Always include text, even if empty, to match Mirror's state shape
                root[key] = this.containerToMirrorState(container, options);
            } else if (containerType === "Tree") {
                const arr = this.containerToMirrorState(
                    container,
                    options,
                ) as unknown[];
                const isOptional = fieldSchema.options.required === false;
                if (arr.length === 0 && isOptional) continue;
                root[key] = arr;
            } else {
                root[key] = this.containerToMirrorState(container, options);
            }
        }

        // With ignoreUnknownProperties, also mirror doc root keys the schema
        // does not declare (e.g. written by peers on a newer schema version),
        // so state stays consistent with the incremental event path — which
        // always applies them — instead of deleting them on the next write.
        if (this.options.ignoreUnknownProperties) {
            // LoroDoc roots are always containers, so this returns only
            // root key -> container id without descending into their values.
            const shallowDocState = this.doc.getShallowValue();
            for (const [key, containerId] of Object.entries(shallowDocState)) {
                if (isReservedKey(key)) continue;
                if (
                    Object.prototype.hasOwnProperty.call(
                        rootSchema.definition,
                        key,
                    )
                ) {
                    continue;
                }

                const container = this.doc.getContainerById(containerId);
                if (!container) {
                    // Match toNormalizedJson's error for an unresolved container
                    // id so this optimization does not hide a corrupt or
                    // inconsistent document state.
                    throw new Error(`ContainerID not found: ${containerId}`);
                }
                root[key] = normalizeContainerForJson(container);
            }
        }
        return root;
    }

    /**
     * Register a container schema
     */
    private registerContainerWithRegistry(
        containerId: ContainerID,
        schemaType: ContainerSchemaType | undefined,
    ) {
        this.containerRegistry.set(containerId, {
            schema: schemaType,
            registered: true,
        });
    }

    private getInferOptionsForContainer(containerId: ContainerID | "") {
        if (containerId !== "") {
            const local = this.inferOptionsByContainerId.get(containerId);
            if (local) return local;
        }
        return this.options?.inferOptions || {};
    }

    private getInferOptionsForChild(
        parentId: ContainerID,
        childSchema: SchemaType | undefined,
    ) {
        const base = this.getInferOptionsForContainer(parentId);
        return applySchemaToInferOptions(childSchema, base) || base;
    }

    private getInferOptionsForMapChild(
        parentId: ContainerID,
        childInferOptions?: InferContainerOptions,
    ): InferContainerOptions {
        const base =
            childInferOptions || this.getInferOptionsForContainer(parentId);
        const parentSchema = this.getContainerSchema(parentId);
        if (!parentSchema || !isLoroMapSchema(parentSchema)) {
            return base;
        }

        const { mergeableMapChildContainers } = parentSchema.options;
        if (mergeableMapChildContainers === undefined) {
            return base;
        }

        return {
            ...base,
            mergeableMapChildContainers,
        };
    }

    private getContainerSchema(
        containerId: ContainerID,
    ): ContainerSchemaType | undefined {
        return this.containerRegistry.get(containerId)?.schema;
    }

    private getSchemaForChildContainer(
        containerId: ContainerID,
        childKey: string | number,
    ): ContainerSchemaType | undefined {
        return getChildContainerSchema(
            this.getContainerSchema(containerId),
            childKey,
        );
    }

    private getSchemaForChild(
        containerId: ContainerID,
        childKey: string | number,
    ): SchemaType | undefined {
        return getChildSchema(this.getContainerSchema(containerId), childKey);
    }

    /* Get all container IDs registered with the mirror */
    getContainerIds(): ContainerID[] {
        return Array.from(this.containerRegistry.keys());
    }
}

/**
 * Export the json of the doc with LoroTree containers normalized
 * @param doc
 * @returns
 */
export function toNormalizedJson(doc: LoroDoc): unknown {
    // Document shallow values contain only root ContainerIDs. Resolve those IDs,
    // then normalize through container APIs without sending returned JS values
    // back to wasm, so `cid:`-prefixed strings stay strings.
    const root: Record<string, unknown> = {};
    for (const [key, id] of Object.entries(doc.getShallowValue())) {
        if (isReservedKey(key)) continue;
        const container = doc.getContainerById(id);
        if (!container) {
            throw new Error(`ContainerID not found: ${id}`);
        }
        root[key] = normalizeContainerForJson(container);
    }
    return root;
}

function normalizeContainerForJson(c: Container): unknown {
    const kind = c.kind();
    if (kind === "Tree") {
        return normalizeTreeJsonForMirror((c as LoroTree).toJSON());
    }
    if (kind === "Text") {
        return (c as LoroText).toJSON();
    }
    if (kind === "Map") {
        const m = c as LoroMap;
        const obj: Record<string, unknown> = {};
        for (const key of m.keys()) {
            if (isReservedKey(key)) continue;
            const child = m.get(key);
            obj[key] = isContainer(child)
                ? normalizeContainerForJson(child)
                : restorePrototypes(child);
        }
        defineCidProperty(obj, m.id);
        return obj;
    }
    if (kind === "List" || kind === "MovableList") {
        const l = c as LoroList | LoroMovableList;
        const arr: unknown[] = [];
        for (let i = 0; i < l.length; i++) {
            const item = l.get(i);
            arr.push(
                isContainer(item)
                    ? normalizeContainerForJson(item)
                    : restorePrototypes(item),
            );
        }
        return arr;
    }
    // Fallback for any other container kind (e.g. Counter): use its JSON form.
    return (c as unknown as { toJSON(): unknown }).toJSON();
}

// Normalize a shallow object shape from provided initialState by converting
// container-like primitives to empty shapes without carrying data:
// - arrays -> []
// - strings -> ''
// - plain objects -> {}
// Other primitive types are passed through (number, boolean, null/undefined).
function normalizeInitialShapeShallow(
    input: Record<string, unknown>,
): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(input)) {
        if (Array.isArray(value)) {
            out[key] = [];
        } else if (typeof value === "string") {
            out[key] = "";
        } else if (isObject(value)) {
            out[key] = {};
        } else {
            out[key] = value;
        }
    }
    return out;
}

function normalizeTreeJsonForMirror(input: unknown) {
    return normalizeTreeJson(restorePrototypes(input), {
        isTreeData: isObject,
        createEmptyData: () => ({}),
    });
}

// Deep merge initialState into a base state with awareness of the provided root schema.
// - Does not override values already present in base (doc/defaults take precedence)
// - For Ignore fields, copies values verbatim into in-memory state only
// - For container fields, fills missing keys with normalized empty shape when initialState hints at presence
// - For primitive fields, uses initial values if base lacks them
function mergeInitialIntoBaseWithSchema(
    base: Record<string, unknown>,
    init: Record<string, unknown>,
    rootSchema: RootSchemaType<Record<string, ContainerSchemaType>>,
) {
    for (const [k, initVal] of Object.entries(init)) {
        const fieldSchema = getOwn(rootSchema.definition, k) as
            | ContainerSchemaType
            | undefined;
        if (!fieldSchema) {
            // Unknown field at root: hint shape only
            if (!Object.hasOwn(base, k)) {
                if (Array.isArray(initVal)) base[k] = [];
                else if (typeof initVal === "string") base[k] = "";
                else if (isObject(initVal)) base[k] = {};
            }
            continue;
        }

        const t = fieldSchema.type as string;
        if (t === "ignore") {
            base[k] = initVal;
            continue;
        }
        if (t === "loro-map") {
            // Ensure object
            if (!Object.hasOwn(base, k) || !isObject(base[k])) base[k] = {};
            const nestedBase = base[k] as Record<string, unknown>;
            const nestedInit: Record<string, unknown> = isObject(initVal)
                ? initVal
                : {};
            const nestedSchema = fieldSchema as unknown as LoroMapSchema<
                Record<string, SchemaType>
            >; // actual types are not used at runtime
            // Recurse
            mergeInitialIntoBaseWithSchema(nestedBase, nestedInit, {
                type: "schema",
                definition: nestedSchema.definition as Record<
                    string,
                    ContainerSchemaType
                >,
                options: {},
                getContainerType() {
                    return "Map";
                },
            } as unknown as RootSchemaType<
                Record<string, ContainerSchemaType>
            >);
            continue;
        }
        if (t === "loro-list" || t === "loro-movable-list") {
            if (!Object.hasOwn(base, k)) base[k] = [];
            continue;
        }
        if (t === "loro-text") {
            if (!Object.hasOwn(base, k)) base[k] = "";
            continue;
        }
        if (t === "string" || t === "number" || t === "boolean") {
            if (!Object.hasOwn(base, k)) base[k] = initVal;
            continue;
        }
    }
}
