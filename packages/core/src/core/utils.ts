/**
 * Utility functions for Loro Mirror core
 */

import { Container, ContainerID, ContainerType, LoroDoc } from "loro-crdt";
import {
    EqualityStrategy,
    SchemaType,
    TransformDefinition,
} from "../schema/index.js";
import { CID_KEY } from "../constants.js";

/**
 * Schema type with transform property.
 */
export type SchemaWithTransform = SchemaType & {
    transform: TransformDefinition<unknown, unknown>;
};

/**
 * Check if a schema has a transform.
 * Distinguishes between the .transform() builder method (function) and an actual
 * TransformDefinition object (with decode/encode functions).
 */
export function hasTransform(
    schema: SchemaType | undefined,
): schema is SchemaWithTransform {
    if (schema === undefined) return false;
    // typeof check distinguishes a TransformDefinition object from the .transform() builder method (function)
    const t = (schema as { transform?: unknown }).transform;
    return t != null && typeof t === "object";
}

/**
 * Get the transform from a schema, or undefined if none exists.
 */
export function getTransform(
    schema: SchemaType | undefined,
): TransformDefinition<unknown, unknown> | undefined {
    if (hasTransform(schema)) {
        return schema.transform;
    }
    return undefined;
}

/**
 * Get the effective equality strategy for a transform.
 * Default: "reference-equality"
 */
export function getEqualityStrategy(
    schema: SchemaType | undefined,
    strategyIfNotTransformable: EqualityStrategy<unknown>,
): EqualityStrategy<unknown> {
    const transform = getTransform(schema);
    if (!transform) return strategyIfNotTransformable;
    return transform.isEqual ?? "reference-equality";
}

/**
 * Apply decode transform to a CRDT value.
 * Null/undefined pass through as-is - transform is only called for real values.
 */
export function applyDecode(
    schema: SchemaType | undefined,
    crdtValue: unknown,
): unknown {
    if (crdtValue === null || crdtValue === undefined) {
        return crdtValue;
    }
    const transform = getTransform(schema);
    return transform ? transform.decode(crdtValue) : crdtValue;
}

/**
 * Apply encode transform to a domain value.
 * Null/undefined pass through as-is - transform is only called for real values.
 */
export function applyEncode(
    schema: SchemaType | undefined,
    domainValue: unknown,
): unknown {
    if (domainValue === null || domainValue === undefined) {
        return domainValue;
    }
    const transform = getTransform(schema);
    return transform ? transform.encode(domainValue) : domainValue;
}

/**
 * Check if two domain values are equal according to the schema's equality strategy.
 *
 * Reference equality is always checked first (performance optimization).
 * If refs match, returns true (no change).
 * If refs differ, behavior depends on isEqual setting.
 */
export function valuesEqual(
    schema: SchemaType | undefined,
    oldValue: unknown,
    newValue: unknown,
    strategyIfNotTransformable: EqualityStrategy<unknown>,
): boolean {
    if (oldValue === newValue) {
        return true;
    }

    const strategy = getEqualityStrategy(schema, strategyIfNotTransformable);

    if (strategy === "reference-equality") {
        return false;
    } else if (strategy === "encoded-value-equality") {
        const encodedOld = applyEncode(schema, oldValue);
        const encodedNew = applyEncode(schema, newValue);
        return encodedOld === encodedNew;
    } else if (strategy === "deep-equality") {
        return deepEqual(oldValue, newValue);
    } else {
        return strategy(oldValue, newValue);
    }
}

/** Set the `$cid` of a map in the state. It cannot be modified or enumerated. */
export function defineCidProperty(target: unknown, cid: ContainerID) {
    if (!isObject(target) || Object.hasOwn(target, CID_KEY)) return;
    Object.defineProperty(target, CID_KEY, { value: cid });
}

/**
 * The id of the container that a map of the state is in. A plain value of the doc may have
 * a field `$cid` too, but that one is enumerable, and says nothing about where it is.
 */
export function getCid(map: unknown): ContainerID | undefined {
    return isObject(map) &&
        Object.hasOwn(map, CID_KEY) &&
        !Object.prototype.propertyIsEnumerable.call(map, CID_KEY)
        ? (map[CID_KEY] as ContainerID)
        : undefined;
}

/** Whether a value has the shape of a map. */
export function isObject(value: unknown): value is Record<string, unknown> {
    return (
        typeof value === "object" &&
        value !== null &&
        !Array.isArray(value) &&
        !(value instanceof Date) &&
        !(value instanceof RegExp) &&
        // Loro stores binary data as a plain value.
        !ArrayBuffer.isView(value)
    );
}

const PROTO_KEY = "__proto__";

/**
 * Whether a map in the state leaves out `key` even if the doc has it. Peers can
 * write any key, but Mirror sets `$cid` itself, and assigning `__proto__` would
 * replace the prototype, or modify `Object.prototype` when reading through it.
 */
export function isReservedKey(key: unknown): boolean {
    return key === CID_KEY || key === PROTO_KEY;
}

/** `target[key]`, but undefined instead of something inherited. */
export function getOwn(target: unknown, key: string | number): unknown {
    return target && typeof target === "object" && Object.hasOwn(target, key)
        ? (target as Record<string | number, unknown>)[key]
        : undefined;
}

/**
 * Restore the prototypes in a plain value that Loro returned: it assigns the
 * keys of an object one by one, so `__proto__` replaces the prototype. Modifies
 * and returns `value`.
 */
export function restorePrototypes<T>(value: T): T {
    if (Array.isArray(value)) {
        for (const item of value) restorePrototypes(item);
    } else if (isObject(value)) {
        if (Object.getPrototypeOf(value) !== Object.prototype) {
            Object.setPrototypeOf(value, Object.prototype);
        }
        for (const key of Object.keys(value)) restorePrototypes(value[key]);
    }
    return value;
}

/**
 * Performs a deep equality check between two values
 */
export function deepEqual(a: unknown, b: unknown): boolean {
    // Check if both values are the same reference or primitive equality
    if (a === b) return true;

    // If either value is null or not an object or function, they can't be deeply equal unless they were strictly equal (checked above)
    if (
        a === null ||
        b === null ||
        (typeof a !== "object" && typeof a !== "function") ||
        (typeof b !== "object" && typeof b !== "function")
    ) {
        return false;
    }

    // Handle arrays
    if (Array.isArray(a) && Array.isArray(b)) {
        if (a.length !== b.length) return false;

        for (let i = 0; i < a.length; i++) {
            if (!deepEqual(a[i], b[i])) return false;
        }

        return true;
    }
    // Loro stores binary data as a value of its own type.
    if (a instanceof Uint8Array || b instanceof Uint8Array) {
        return (
            a instanceof Uint8Array &&
            b instanceof Uint8Array &&
            a.length === b.length &&
            a.every((byte, i) => byte === b[i])
        );
    }
    // Handle Date objects
    if (a instanceof Date && b instanceof Date) {
        return a.getTime() === b.getTime();
    }

    // Handle RegExp objects
    if (a instanceof RegExp && b instanceof RegExp) {
        return a.toString() === b.toString();
    }

    // Handle other objects
    if (!Array.isArray(a) && !Array.isArray(b)) {
        const keysA = Object.keys(a);
        const keysB = Object.keys(b);

        if (keysA.length !== keysB.length) return false;

        for (const key of keysA) {
            if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
            if (
                !deepEqual(
                    (a as Record<string, unknown>)[key],
                    (b as Record<string, unknown>)[key],
                )
            )
                return false;
        }

        return true;
    }

    return false;
}

/**
 * Return `next` with every part that is unchanged from `previous` replaced by
 * the previous object, or `previous` itself if nothing changed. Modifies `next`,
 * which the caller must own.
 *
 * Unlike `deepEqual`, this never treats two instances of a class as equal: a
 * decoded value may keep its content where it cannot be compared.
 */
export function reuseUnchanged<T>(previous: T, next: T): T {
    if (Object.is(previous, next)) return previous;
    if (previous instanceof Date && next instanceof Date) {
        return previous.getTime() === next.getTime() ? previous : next;
    }
    if (!isListOrRecord(previous) || !isListOrRecord(next)) return next;
    if (Array.isArray(previous) !== Array.isArray(next)) return next;
    if (getCid(previous) !== getCid(next)) return next;

    const counterpartOf = Array.isArray(previous)
        ? matchListItems(previous)
        : (key: string) => previous[key];
    const keys = Object.keys(next);
    let unchanged = keys.length === Object.keys(previous).length;
    for (const key of keys) {
        const value = reuseUnchanged(counterpartOf(key, next[key]), next[key]);
        if (value !== next[key]) (next as Record<string, unknown>)[key] = value;
        unchanged &&=
            Object.prototype.hasOwnProperty.call(previous, key) &&
            Object.is(previous[key], value);
    }
    return unchanged ? previous : next;
}

/** Find an item's predecessor by container or tree node id, else by index. */
function matchListItems(previous: unknown[]) {
    const idOf = (item: unknown) =>
        isListOrRecord(item) ? (getCid(item) ?? item.id) : undefined;
    let byId: Map<unknown, unknown> | undefined;
    return (index: string, item: unknown) => {
        const id = idOf(item);
        const samePosition = previous[Number(index)];
        if (id === undefined || idOf(samePosition) === id) return samePosition;
        byId ??= new Map(previous.map((old) => [idOf(old), old]));
        return byId.get(id);
    };
}

function isListOrRecord(value: unknown): value is Record<string, unknown> {
    if (Array.isArray(value)) return true;
    if (!value || typeof value !== "object") return false;
    const prototype: unknown = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

export function containerIdToContainerType(
    containerId: ContainerID,
): ContainerType | undefined {
    const parts = containerId.split(":");
    return parts[parts.length - 1] as ContainerType;
}

/**
 * The id of the mergeable container of this type at `key` of the map `parent`, whether it
 * exists or not. All peers derive it from its place like this, and Loro stores it in docs.
 */
export function getMergeableId(
    parent: ContainerID,
    key: string,
    type: ContainerType,
): ContainerID {
    const root = "cid:root-";
    const name = parent.slice(root.length, parent.lastIndexOf(":"));
    let path: string;
    if (parent.startsWith(`${root}🤝:`)) path = name;
    else if (parent.startsWith(root)) path = `🤝:$${escapeName(name)}`;
    else {
        const [counter, peer] = parent.split(":")[1].split("@");
        path = `🤝:@${BigInt(peer).toString(36)}:${Number(counter).toString(36)}`;
    }
    return `${root}${path}>${escapeName(key)}:${type}`;
}

function escapeName(name: string): string {
    return name
        .replaceAll("\\", "\\\\")
        .replaceAll(">", "\\>")
        .replaceAll("/", "\\s")
        .replaceAll("\0", "\\0");
}

export function getRootContainerByType(
    doc: LoroDoc,
    key: string,
    type: ContainerType,
): Container {
    if (type === "Text") {
        return doc.getText(key);
    } else if (type === "List") {
        return doc.getList(key);
    } else if (type === "MovableList") {
        return doc.getMovableList(key);
    } else if (type === "Map") {
        return doc.getMap(key);
    } else if (type === "Tree") {
        return doc.getTree(key);
    } else {
        throw new Error();
    }
}

/** Copy arrays and plain objects, without undefined fields. Everything else, such as a Date, is shared. */
export function copyPlain(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(copyPlain);
    if (!value || Object.getPrototypeOf(value) !== Object.prototype) {
        return value;
    }
    return Object.fromEntries(
        Object.entries(value)
            .filter(([, item]) => item !== undefined)
            .map(([key, item]) => [key, copyPlain(item)]),
    );
}
