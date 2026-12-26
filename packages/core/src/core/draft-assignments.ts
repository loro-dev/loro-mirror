import { isDraft, original } from "immer";
import type { ContainerID, LoroDoc, LoroMap } from "loro-crdt";
import { CID_KEY } from "../constants.js";
import {
    isLoroMapSchema,
    isLoroTreeSchema,
    isRootSchemaType,
    type SchemaType,
} from "../schema/index.js";
import { getChildSchema } from "../schema/resolver.js";
import { getFieldDefault } from "./missing-fields.js";

/**
 * Fields that an updater assigned although the doc lacks them, by the map of the
 * old state that they belong to. That map shows a default for them.
 */
export type AssignedFields = ReadonlyMap<object, ReadonlySet<string>>;

/**
 * Wrap an Immer draft of the state, to learn which fields are assigned the
 * default that they already show. Immer takes that for no change, but such a
 * field is not in the doc yet, and the caller wants it to be.
 *
 * Everything else is passed on to the draft. Use `unwrapDraft` on what comes back
 * from the updater.
 */
export function trackAssignments<T extends object>(
    draft: T,
    schema: SchemaType,
    doc: LoroDoc,
): { tracked: T; assigned: AssignedFields } {
    const session: Session = {
        doc,
        assigned: new Map(),
        wrappers: new WeakMap(),
    };
    const tracked = wrap(draft, getShape(schema), session, undefined, "") as T;
    return { tracked, assigned: session.assigned };
}

/** The draft that a wrapper stands for, or any other value as it is. */
export function unwrapDraft(value: unknown): unknown {
    if (!isObjectValue(value)) return value;
    return (value as { [DRAFT]?: unknown })[DRAFT] ?? value;
}

type Session = {
    doc: LoroDoc;
    assigned: Map<object, Set<string>>;
    wrappers: WeakMap<object, object>;
};

/** Reading this from a wrapper gives its draft. */
const DRAFT = Symbol("draft");
const CHANGED = Symbol("changed");

function wrap(
    value: unknown,
    shape: Shape | undefined,
    session: Session,
    parent: Wrapper | undefined,
    key: string,
): unknown {
    if (!shape || !isObjectValue(value)) return value;
    const known = session.wrappers.get(value);
    if (known) return known;
    // Only drafts can be edited in place. What the updater created itself is new,
    // so all of its fields are stored anyway.
    if (!isDraft(value) || unwrapDraft(value) !== value) return value;
    // As Immer does, use a plain object or array as target, because a proxy must
    // not contradict fixed properties of its target.
    const wrapper = new Proxy<object>(
        Array.isArray(value) ? [] : {},
        new Wrapper(value, shape, session, parent, key),
    );
    session.wrappers.set(value, wrapper);
    return wrapper;
}

type Callback = (this: unknown, ...args: unknown[]) => unknown;

/** Proxy handler for one draft. A long list has many, so it has few fields. */
class Wrapper implements ProxyHandler<object> {
    constructor(
        private readonly draft: object,
        private readonly shape: Shape,
        private readonly session: Session,
        private readonly parent: Wrapper | undefined,
        /** Where the parent has this. */
        private readonly key: string,
    ) {}

    get(_: object, key: PropertyKey, receiver: unknown): unknown {
        if (key === DRAFT) return this.draft;
        const value: unknown = Reflect.get(this.draft, key);
        if (typeof key !== "string") return value;
        if (typeof value === "function") {
            return Array.isArray(this.draft)
                ? this.getListMethod(key, value as Callback, receiver)
                : value;
        }
        return this.wrapChild(key, value);
    }

    set(_: object, key: PropertyKey, value: unknown): boolean {
        const next = unwrapDraft(value);
        const { schema } = this.shape;
        if (typeof key === "string" && isLoroMapSchema(schema)) {
            if (isObjectValue(next)) {
                this.markAssigned(key);
            } else if (
                Object.is(next, getFieldDefault(schema, key)) &&
                this.markAssigned(key)
            ) {
                // Immer ignores an equal value, so make it see a change.
                Reflect.set(this.draft, key, CHANGED);
            }
        }
        return Reflect.set(this.draft, key, next);
    }

    has(_: object, key: PropertyKey): boolean {
        return Reflect.has(this.draft, key);
    }

    deleteProperty(_: object, key: PropertyKey): boolean {
        return Reflect.deleteProperty(this.draft, key);
    }

    ownKeys(): (string | symbol)[] {
        return Reflect.ownKeys(this.draft);
    }

    getOwnPropertyDescriptor(
        _: object,
        key: PropertyKey,
    ): PropertyDescriptor | undefined {
        const descriptor = Reflect.getOwnPropertyDescriptor(this.draft, key);
        if (descriptor && typeof key === "string") {
            descriptor.value = this.wrapChild(key, descriptor.value);
        }
        return descriptor;
    }

    getPrototypeOf(): object | null {
        return Reflect.getPrototypeOf(this.draft);
    }

    // Immer rejects the next two with an explanation.
    defineProperty(
        _: object,
        key: PropertyKey,
        descriptor: PropertyDescriptor,
    ): boolean {
        return Reflect.defineProperty(this.draft, key, descriptor);
    }

    setPrototypeOf(_: object, prototype: object | null): boolean {
        return Reflect.setPrototypeOf(this.draft, prototype);
    }

    private wrapChild(key: string, value: unknown): unknown {
        // Most values are primitives, so check that first.
        return isObjectValue(value)
            ? wrap(value, this.shape.getChild(key), this.session, this, key)
            : value;
    }

    /**
     * The common methods work on the draft itself, which is much faster for a
     * long list than going through this handler for every item.
     */
    private getListMethod(
        name: string,
        method: Callback,
        wrapper: unknown,
    ): Callback {
        const { draft } = this;
        const wrapItem = (item: unknown) => this.wrapChild("0", item);
        switch (name) {
            case "push":
            case "pop":
            case "shift":
            case "unshift":
                return (...args) =>
                    wrapItem(
                        Reflect.apply(method, draft, args.map(unwrapDraft)),
                    );
            case "splice":
                return (...args) =>
                    (
                        Reflect.apply(
                            method,
                            draft,
                            args.map(unwrapDraft),
                        ) as unknown[]
                    ).map(wrapItem);
            case "every":
            case "filter":
            case "find":
            case "findIndex":
            case "findLast":
            case "findLastIndex":
            case "forEach":
            case "map":
            case "some":
                return (callback, thisArg) => {
                    const args =
                        typeof callback === "function"
                            ? [
                                  (item: unknown, index: number) =>
                                      (callback as Callback).call(
                                          thisArg,
                                          wrapItem(item),
                                          index,
                                          wrapper,
                                      ),
                              ]
                            : [callback];
                    const result: unknown = Reflect.apply(method, draft, args);
                    if (name === "filter") {
                        return (result as unknown[]).map(wrapItem);
                    }
                    return name === "find" || name === "findLast"
                        ? wrapItem(result)
                        : result;
                };
            default:
                return method;
        }
    }

    /** Returns whether the doc lacks the field, so that it has to be written. */
    private markAssigned(key: string): boolean {
        const { schema, isTreeNode } = this.shape;
        if (isTreeNode || !isLoroMapSchema(schema)) {
            this.parent?.markAssigned(this.key);
            return false;
        }
        const base = original(this.draft) as { [CID_KEY]?: ContainerID };
        if (!Object.hasOwn(base, key)) return false;
        if (getFieldDefault(schema, key) === undefined) return false;
        const id = base[CID_KEY];
        const { doc, assigned } = this.session;
        const map = id && (doc.getContainerById(id) as LoroMap | undefined);
        if (map && map.get(key) !== undefined) return false;
        const keys = assigned.get(base);
        if (keys) keys.add(key);
        else assigned.set(base, new Set([key]));
        // The map itself only exists as a default.
        if (!map) this.parent?.markAssigned(this.key);
        return true;
    }
}

function isObjectValue(value: unknown): value is object {
    return typeof value === "object" && value !== null;
}

/** What the state has at some place. A tree node has the schema of its tree. */
class Shape {
    /** Items of a list and values of a record all are at `undefined`. */
    private readonly children = new Map<
        string | undefined,
        Shape | undefined
    >();

    constructor(
        readonly schema: SchemaType,
        readonly isTreeNode = false,
    ) {}

    getChild(key: string): Shape | undefined {
        const { schema, children } = this;
        const isField =
            this.isTreeNode ||
            ((isLoroMapSchema(schema) || isRootSchemaType(schema)) &&
                Object.hasOwn(schema.definition, key));
        const slot = isField ? key : undefined;
        if (!children.has(slot)) children.set(slot, this.createChild(key));
        return children.get(slot);
    }

    private createChild(key: string): Shape | undefined {
        const { schema } = this;
        if (this.isTreeNode) {
            if (key === "children") return getShape(schema);
            return key === "data" ? toShape(getChildSchema(schema)) : undefined;
        }
        return isLoroTreeSchema(schema)
            ? new Shape(schema, true)
            : toShape(getChildSchema(schema, key));
    }
}

const shapes = new WeakMap<SchemaType, Shape>();

function getShape(schema: SchemaType): Shape {
    let shape = shapes.get(schema);
    if (!shape) shapes.set(schema, (shape = new Shape(schema)));
    return shape;
}

/** Undefined if there are no maps in it, and so no fields with defaults. */
function toShape(schema: SchemaType | undefined): Shape | undefined {
    return schema && containsMaps(schema) ? getShape(schema) : undefined;
}

function containsMaps(schema: SchemaType): boolean {
    if (isLoroMapSchema(schema) || isLoroTreeSchema(schema)) return true;
    const items = getChildSchema(schema);
    return !!items && containsMaps(items);
}
