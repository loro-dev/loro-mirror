import { findChangedRange, getItemSet } from "./list-plan.js";
import type { Slot } from "./slot.js";
import { getOwn, hasTransform, isObject } from "./utils.js";

/**
 * Throw if a part of `value` that is not in `old` contains something Loro cannot
 * store. Encoders may accept anything, and Ignore values are not stored. (Items of a list
 * are, but whoever ignores them does not care what is lost.)
 */
export function assertStorable(
    value: unknown,
    old: unknown,
    slot: Slot,
    path: string[] = [],
): void {
    if (value === old || slot.isIgnored || hasTransform(slot.schema)) return;
    const reject = (what: string) => {
        throw new Error(
            `Cannot store ${what} in LoroDoc (at "${path.join(".")}")`,
        );
    };
    if (["function", "symbol", "bigint"].includes(typeof value)) {
        reject(`a ${typeof value}`);
    }
    if (Array.isArray(value)) {
        const before: unknown[] = Array.isArray(old) ? old : [];
        const item = slot.member(0);
        const { start, newEnd } = findChangedRange(before, value);
        for (let i = start; i < newEnd; i++) {
            const at = [...path, String(i)];
            if (value[i] === undefined && !item.isIgnored) {
                throw new Error(
                    `Cannot store undefined in a list (at "${at.join(".")}"). Use null or remove the item.`,
                );
            }
            // Most items of a reordered list only moved.
            if (isObject(value[i]) && getItemSet(before).has(value[i]))
                continue;
            assertStorable(value[i], before[i], item, at);
        }
        return;
    }
    if (!value || typeof value !== "object") return;
    if (value instanceof Uint8Array) return;
    // A Date, Map, Set or the like would silently lose its content.
    const tag = Object.prototype.toString.call(value).slice(8, -1);
    if (tag !== "Object") reject(`a ${tag}`);
    if (Object.hasOwn(value, "__proto__")) reject('the key "__proto__"');
    for (const [key, child] of Object.entries(value)) {
        assertStorable(child, getOwn(old, key), slot.member(key), [
            ...path,
            key,
        ]);
    }
}
