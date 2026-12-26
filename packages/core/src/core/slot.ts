import type { ContainerID, ContainerType, LoroDoc } from "loro-crdt";
import type { InferContainerOptions, SchemaType } from "../schema/index.js";
import {
    getDefaultValue,
    schemaContainsIgnoreField,
} from "../schema/validators.js";
import { getChildSchema, schemaContains } from "../schema/resolver.js";
import { assertStorable } from "./storable.js";
import { childrenOf, type TreeNodeInput } from "./tree-plan.js";
import {
    applyDecode,
    applyEncode,
    containerIdToContainerType,
    copyPlain,
    getOwn,
    hasTransform,
    isObject,
    isReservedKey,
    valuesEqual,
} from "./utils.js";

/** What to write for a value: the value itself, or a new container. */
export type Stored =
    | { type?: undefined; value: unknown }
    | (Content & { isMergeable: boolean });

/** Compares two values at a slot that has a transform, or none below it. */
export type IsSame = (slot: Slot, a: unknown, b: unknown) => boolean;

/**
 * All that a new container contains. Values are encoded already, so writing it runs no code
 * of the application, which could throw halfway.
 */
export type Content =
    | MapContent
    | { type: "List" | "MovableList"; items: Stored[] }
    | { type: "Text"; text: string }
    | { type: "Tree"; nodes: NodeContent[] };
export type MapContent = { type: "Map"; fields: Map<string, Stored> };
type NodeContent = { data: MapContent; children: NodeContent[] };

/**
 * A place in the doc, and all that the schema and the infer options say about what
 * is there. Everything that reads, compares or writes must ask the slot instead of
 * deciding on its own, so that a value is treated the same however it gets there.
 *
 * What a slot says only depends on its path. A container never changes its place,
 * except for its index in a list, which makes no difference. So there is no need to
 * keep track of containers: `root.at(doc.getPathToContainer(id))` is the slot of any.
 */
export class Slot {
    /** All items of a list and all undeclared keys of a map are at `undefined`. */
    private readonly children = new Map<string | undefined, Slot>();
    private treeNode?: Slot;
    private containsIgnored?: boolean;
    private containsMaps?: boolean;
    private containsTransforms?: boolean;

    constructor(
        readonly schema: SchemaType | undefined,
        private readonly infer: InferContainerOptions = {},
        /** Whether a container here is created as a mergeable one, if in a map. */
        readonly isMergeable = false,
        /**
         * What a map here, or one that it is in, has as `defaultValue`. It counts for
         * each field, so a field shows the same whether the map is in the doc or not.
         */
        private readonly givenDefaults: unknown = undefined,
    ) {}

    /** The slot of a map's field, or that of all items of a list. */
    child(key?: string | number): Slot {
        // Nothing below an Ignore value is any less ignored.
        if (this.isIgnored) return this;
        const at = this.isDeclared(key) ? key : undefined;
        let child = this.children.get(at);
        if (!child) {
            child = this.createChild(getChildSchema(this.schema, key), at);
            this.children.set(at, child);
        }
        return child;
    }

    /** The slot at a path as Loro gives it, in which a tree node stands for its data. */
    at(path: readonly (string | number)[]): Slot {
        return path.reduce<Slot>((slot, key) => slot.child(key), this);
    }

    /**
     * The slot of what is at `key` in the value that the state has here. Unlike the
     * doc, the state has nodes `{ id, data, children }` in a tree.
     */
    member(key: string | number): Slot {
        if (this.schema?.type !== "loro-tree") return this.child(key);
        return (this.treeNode ??= new TreeNodeSlot(this));
    }

    /** Whether the state never takes the field `key` of a map here from the doc. */
    isOutsideDoc(key: string): boolean {
        if (isReservedKey(key)) return true;
        return !this.isIgnored && this.child(key).isIgnored;
    }

    get isIgnored(): boolean {
        return this.schema?.type === "ignore";
    }

    /**
     * Whether a value here belongs to the application as a whole: Ignore values, and what
     * a transform gives. Never look for containers or ids in it, even if it has a map of
     * the state inside, and never copy or change it.
     */
    get isOpaque(): boolean {
        return this.isIgnored || hasTransform(this.schema);
    }

    /** Whether there are Ignore values here or anywhere below. */
    get hasIgnored(): boolean {
        return (this.containsIgnored ??= schemaContainsIgnoreField(
            this.schema,
        ));
    }

    /** Whether the schema has maps here or below, whose fields may have defaults. */
    get hasMaps(): boolean {
        return (this.containsMaps ??= schemaContains(this.schema, ({ type }) =>
            ["schema", "loro-map", "loro-tree"].includes(type),
        ));
    }

    /** Whether the schema has transforms here or below. */
    get hasTransforms(): boolean {
        return (this.containsTransforms ??= schemaContains(
            this.schema,
            hasTransform,
        ));
    }

    /**
     * Whether two values of the state are the same here. Only a transform knows how to
     * compare its values: a URL, for example, has no fields that could differ.
     */
    isEqual(
        a: unknown,
        b: unknown,
        isSame: IsSame = (slot, x, y) =>
            valuesEqual(slot.schema, x, y, "deep-equality"),
    ): boolean {
        if (hasTransform(this.schema) || !this.hasTransforms) {
            return isSame(this, a, b);
        }
        if (a === b) return true;
        const areLists = Array.isArray(a) && Array.isArray(b);
        if (!areLists && !(isObject(a) && isObject(b))) return false;
        const keys = Object.keys(a);
        return (
            keys.length === Object.keys(b).length &&
            keys.every(
                (key) =>
                    Object.hasOwn(b, key) &&
                    this.member(key).isEqual(
                        getOwn(a, key),
                        getOwn(b, key),
                        isSame,
                    ),
            )
        );
    }

    /** What to write for `value` here. */
    store(value: unknown): Stored {
        const type = this.getContainerType(value);
        if (type) {
            const { isMergeable } = this;
            return { ...this.getContent(type, value), isMergeable };
        }
        const encoded = applyEncode(this.schema, value);
        if (hasTransform(this.schema)) {
            assertStorable(encoded, undefined, new Slot(undefined), [
                "(encoded value)",
            ]);
        }
        return { value: encoded };
    }

    /** What a map here contains if it has the fields of `value`. */
    storeFields(value: Record<string, unknown>): MapContent {
        const fields = new Map<string, Stored>();
        for (const key of Object.keys(value)) {
            if (value[key] === undefined || this.isOutsideDoc(key)) continue;
            fields.set(key, this.child(key).store(value[key]));
        }
        return { type: "Map", fields };
    }

    /** The value in the state for a plain value of the doc. */
    decode(value: unknown): unknown {
        return applyDecode(this.schema, value);
    }

    /**
     * What the state shows for the field `key` of a map here that lacks it.
     *
     * The state has a value for every required field, while a doc may lack it: it
     * may be empty, or written by a peer with an older schema. Such defaults only
     * exist in the state. They are not written to the doc, where they could
     * overwrite what a peer sets concurrently.
     */
    getDefault(key: string): unknown {
        if (this.schema?.type !== "loro-map" || !this.isDeclared(key)) {
            return undefined;
        }
        const field = this.schema.definition[key];
        // Ignore values only come from the application.
        if (field.type === "ignore") return undefined;
        const given = getOwn(this.givenDefaults, key);
        const value = given === undefined ? getDefaultValue(field) : given;
        if (field.type !== "loro-map" || !isObject(value)) {
            return given === undefined ? value : copyPlain(given);
        }
        const child = this.child(key);
        const result: Record<string, unknown> = {};
        for (const name of Object.keys(value)) {
            if (!child.isDeclared(name)) result[name] = copyPlain(value[name]);
        }
        child.addDefaults(result);
        return result;
    }

    /** Whether `map`, which is here, lacks a field that has a default. */
    lacksDefaults(map: Record<string, unknown>): boolean {
        if (this.schema?.type !== "loro-map") return false;
        for (const key of Object.keys(this.schema.definition)) {
            if (map[key] === undefined && this.getDefault(key) !== undefined) {
                return true;
            }
        }
        return false;
    }

    /** Give `map`, which is here, the defaults for the fields that it lacks. */
    addDefaults(map: Record<string, unknown>): void {
        if (this.schema?.type !== "loro-map") return;
        for (const key of Object.keys(this.schema.definition)) {
            if (Object.hasOwn(map, key) && map[key] !== undefined) continue;
            const value = this.getDefault(key);
            if (value !== undefined) map[key] = value;
        }
    }

    private isDeclared(key: string | number | undefined): key is string {
        const { schema } = this;
        return (
            typeof key === "string" &&
            (schema?.type === "schema" || schema?.type === "loro-map") &&
            Object.hasOwn(schema.definition, key)
        );
    }

    private getContent(type: ContainerType, value: unknown): Content {
        switch (type) {
            case "Map":
                return this.storeFields(value as Record<string, unknown>);
            case "List":
            case "MovableList": {
                const item = this.child();
                const items = (value as unknown[]).map((x) => item.store(x));
                return { type, items };
            }
            case "Text":
                return { type, text: value as string };
            case "Tree": {
                const data = this.child();
                const store = (
                    nodes: readonly TreeNodeInput[],
                ): NodeContent[] =>
                    nodes.map((node) => ({
                        data: data.storeFields(
                            (node.data ?? {}) as Record<string, unknown>,
                        ),
                        children: store(childrenOf(node)),
                    }));
                return { type, nodes: store(value as TreeNodeInput[]) };
            }
            default:
                throw new Error(`Cannot create a container of type ${type}`);
        }
    }

    /** What tells an item of a list here from others. */
    get idSelector(): ((item: unknown) => unknown) | undefined {
        const { schema } = this;
        return schema?.type === "loro-list" ||
            schema?.type === "loro-movable-list"
            ? schema.idSelector
            : undefined;
    }

    /** The type of the container that `value` is stored in, if it needs one. */
    getContainerType(value: unknown): ContainerType | undefined {
        const { schema, infer } = this;
        // Ignored items of a list are stored too, as plain values.
        if (this.isOpaque) return undefined;
        const declared = schema?.getContainerType();
        if (declared) {
            if (canHold(declared, value)) return declared;
            // Null is how an optional container is said to be absent.
            if (value !== null) {
                console.warn(
                    `Schema mismatch: expected ${declared} but got ${JSON.stringify(value)}. ` +
                        `Storing it by its own type.`,
                );
            }
        }
        if (Array.isArray(value)) {
            return infer.defaultMovableList ? "MovableList" : "List";
        }
        if (isObject(value)) return "Map";
        const isText =
            typeof value === "string" &&
            infer.defaultLoroText &&
            (!schema || schema.type === "any");
        return isText ? "Text" : undefined;
    }

    private createChild(schema: SchemaType | undefined, key?: string): Slot {
        const { infer } = this;
        const given = key === undefined ? key : getOwn(this.givenDefaults, key);
        const defaults =
            schema?.type === "loro-map"
                ? (given ?? schema.options.defaultValue)
                : undefined;
        const declared =
            this.schema?.type === "loro-map"
                ? this.schema.options.mergeableMapChildContainers
                : undefined;
        const isMergeable =
            declared ?? infer.mergeableMapChildContainers ?? false;
        // Below a container with a schema, the global options apply.
        if (schema?.getContainerType()) {
            return new Slot(schema, infer, isMergeable, defaults);
        }
        const inherited = {
            ...infer,
            mergeableMapChildContainers: isMergeable,
        };
        if (schema?.type === "any") {
            const { defaultLoroText, defaultMovableList } = schema.options;
            inherited.defaultLoroText = defaultLoroText ?? false;
            if (defaultMovableList !== undefined) {
                inherited.defaultMovableList = defaultMovableList;
            }
        }
        return new Slot(schema, inherited, isMergeable);
    }
}

/** What the state has for a node of the tree at `tree`. */
class TreeNodeSlot extends Slot {
    constructor(private readonly tree: Slot) {
        super(undefined);
    }

    override member(key: string | number): Slot {
        if (key === "children") return this.tree;
        return key === "data" ? this.tree.child() : this;
    }

    override get hasIgnored(): boolean {
        return this.tree.hasIgnored;
    }

    override get hasMaps(): boolean {
        return true;
    }

    override get hasTransforms(): boolean {
        return this.tree.hasTransforms;
    }
}

/** Whether a container of this type can represent `value`. */
export function canHold(type: ContainerType, value: unknown): boolean {
    switch (type) {
        case "Map":
            return isObject(value);
        case "List":
        case "MovableList":
        case "Tree":
            return Array.isArray(value);
        case "Text":
            return typeof value === "string";
        default:
            return false;
    }
}

/**
 * The type of the root `key`, which has or gets `value`. Undefined if a root cannot have
 * it. Without a schema, the value alone does not tell a list from a movable list or a
 * tree, but the doc does if it has the root.
 */
export function getRootType(
    doc: LoroDoc,
    key: string,
    value: unknown,
    slot: Slot,
): ContainerType | undefined {
    const declared = slot.schema?.getContainerType();
    if (declared) return declared;
    const id = getOwn(doc.getShallowValue(), key) as ContainerID | undefined;
    if (id) return containerIdToContainerType(id);
    // Roots can only be containers, so a string can only be a text.
    if (typeof value === "string") return "Text";
    const isContent = Array.isArray(value) || isObject(value);
    return isContent ? slot.getContainerType(value) : undefined;
}
