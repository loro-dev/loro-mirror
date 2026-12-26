import { CID_KEY } from "../constants.js";
import type { Slot } from "./slot.js";
import { getOwn, isObject } from "./utils.js";

/**
 * Values of `schema.Ignore()` only exist in memory, so a state that comes from the doc
 * has to take them from its predecessor. (Items of a list are an exception: they are
 * stored, and always taken from the doc.)
 */

/**
 * Copy the Ignore values of maps from one state to its successor. Maps are matched by
 * container id, because list positions may have shifted in between. This modifies `to`,
 * but none of the maps that it shares with `from`.
 */
export function carryIgnoredValues(from: unknown, to: unknown, root: Slot) {
    if (!root.hasIgnored) return;
    const mapsById = new Map<unknown, Record<string, unknown>>();
    visitMaps(from, root, (map) => mapsById.set(map[CID_KEY], map));
    visitMaps(to, root, (map, slot) => {
        const before = mapsById.get(map[CID_KEY]);
        if (!before || before === map) return;
        for (const key of Object.keys(before)) {
            if (slot.child(key).isIgnored) map[key] = before[key];
        }
    });
}

/** Whether any Ignore value may be another one in `next`. */
export function haveIgnoredValuesChanged(
    old: unknown,
    next: unknown,
    slot: Slot,
): boolean {
    if (old === next || !slot.hasIgnored) return false;
    if (slot.isIgnored) return true;
    const keys = new Set([...keysOf(old), ...keysOf(next)]);
    return [...keys].some((key) =>
        haveIgnoredValuesChanged(
            getOwn(old, key),
            getOwn(next, key),
            slot.member(key),
        ),
    );
}

/** Visit the maps of a state that may have Ignore values, in them or below. */
function visitMaps(
    value: unknown,
    slot: Slot,
    visit: (map: Record<string, unknown>, slot: Slot) => void,
) {
    if (!slot.hasIgnored || slot.isIgnored) return;
    if (isObject(value)) visit(value, slot);
    for (const key of keysOf(value)) {
        visitMaps(getOwn(value, key), slot.member(key), visit);
    }
}

function keysOf(value: unknown): string[] {
    return value && typeof value === "object" ? Object.keys(value) : [];
}
