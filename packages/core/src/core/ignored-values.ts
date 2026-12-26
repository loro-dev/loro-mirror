import type { ContainerID } from "loro-crdt";
import type { Slot } from "./slot.js";
import { getCid, getOwn, isObject } from "./utils.js";

/**
 * Values of `schema.Ignore()` only exist in memory, so a state that comes from the doc
 * has to take them from its predecessor. (Items of a list are an exception: they are
 * stored, and always taken from the doc.)
 */

/**
 * Copy the Ignore values of maps from one state to its successor. Maps are matched by
 * container id, because list positions may have shifted in between. A map that only exists
 * as a default has none, but it is never in a list, so match it by the field it is in. This modifies `to`, but none of the maps that it shares with `from`.
 */
export function carryIgnoredValues(from: unknown, to: unknown, root: Slot) {
    if (!root.hasIgnored) return;
    const mapsById = new Map<ContainerID, object>();
    const collect = (value: unknown, slot: Slot) => {
        if (!slot.hasIgnored || slot.isIgnored) return;
        const id = getCid(value);
        if (id) mapsById.set(id, value as object);
        for (const key of keysOf(value)) {
            collect(getOwn(value, key), slot.member(key));
        }
    };
    const carry = (value: unknown, inSameField: unknown, slot: Slot) => {
        if (!slot.hasIgnored || slot.isIgnored) return;
        const id = getCid(value);
        const before = (id && mapsById.get(id)) ?? inSameField;
        if (before === value) return;
        if (isObject(value) && isObject(before)) {
            for (const key of Object.keys(before)) {
                if (slot.child(key).isIgnored) value[key] = before[key];
            }
        }
        for (const key of keysOf(value)) {
            const child = isObject(value) ? getOwn(before, key) : undefined;
            const isDefault = isObject(child) && !getCid(child);
            carry(
                getOwn(value, key),
                isDefault ? child : undefined,
                slot.member(key),
            );
        }
    };
    collect(from, root);
    carry(to, undefined, root);
}

/**
 * Whether any Ignore value may be another one in `next`, or belong to another map: a map
 * that moved within a list gets a new container.
 */
export function haveIgnoredValuesChanged(
    old: unknown,
    next: unknown,
    slot: Slot,
): boolean {
    if (old === next || !slot.hasIgnored) return false;
    if (slot.isIgnored || getCid(old) !== getCid(next)) return true;
    const keys = new Set([...keysOf(old), ...keysOf(next)]);
    return [...keys].some((key) =>
        haveIgnoredValuesChanged(
            getOwn(old, key),
            getOwn(next, key),
            slot.member(key),
        ),
    );
}

function keysOf(value: unknown): string[] {
    return value && typeof value === "object" ? Object.keys(value) : [];
}
