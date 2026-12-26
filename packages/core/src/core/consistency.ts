import { CID_KEY } from "../constants.js";
import type { Slot } from "./slot.js";
import {
    applyEncode,
    deepEqual,
    getCid,
    getOwn,
    hasTransform,
    isObject,
} from "./utils.js";

/**
 * Throw if `state` is not what the doc contains, which `expected` is. Ignore values are
 * not compared, since they are not taken from the doc.
 */
export function assertConsistent(
    state: unknown,
    expected: unknown,
    root: Slot,
): void {
    const path = findDivergence(state, expected, root, []);
    if (!path) return;
    const at = path.join(".") || "the root";
    const valueAt = (value: unknown) =>
        safeStringify(path.reduce<unknown>(getMember, value));
    console.error(`State diverged at ${at}`, valueAt(state), valueAt(expected));
    throw new Error(`[InternalError] State diverged at ${at}`);
}

function findDivergence(
    a: unknown,
    b: unknown,
    slot: Slot,
    path: string[],
): string[] | undefined {
    if (a === b || slot.isIgnored) return undefined;
    const isComparable =
        (Array.isArray(a) && Array.isArray(b)) || (isObject(a) && isObject(b));
    if (hasTransform(slot.schema)) {
        // Values such as a URL have nothing to compare, but what is stored for them has.
        const [storedA, storedB] = [a, b].map((x) =>
            applyEncode(slot.schema, x),
        );
        return deepEqual(storedA, storedB) ? undefined : path;
    }
    if (!isComparable) return deepEqual(a, b) ? undefined : path;
    if (getCid(a) !== getCid(b)) {
        return [...path, CID_KEY];
    }
    if (Array.isArray(a) && a.length !== getMember(b, "length")) return path;
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
        const member = slot.member(key);
        if (member.isIgnored) continue;
        const at = [...path, key];
        if (Object.hasOwn(a, key) !== Object.hasOwn(b, key)) return at;
        const found = findDivergence(
            getMember(a, key),
            getMember(b, key),
            member,
            at,
        );
        if (found) return found;
    }
    return undefined;
}

function getMember(value: unknown, key: string): unknown {
    return getOwn(value, key);
}

/** Stringify any value for a message, including what JSON leaves out. */
function safeStringify(value: unknown): string {
    const seen = new WeakSet<object>();
    return (
        JSON.stringify(
            value,
            (_key, item: unknown) => {
                if (typeof item === "object" && item !== null) {
                    if (seen.has(item)) return "[Circular]";
                    seen.add(item);
                    return item;
                }
                return ["bigint", "function", "symbol"].includes(typeof item)
                    ? `[${typeof item}]`
                    : item;
            },
            2,
        ) ?? String(value)
    );
}
