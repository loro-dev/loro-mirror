import { CID_KEY } from "../constants.js";

/**
 * Where two versions of a list differ: between `start` and `oldEnd` in the old
 * one, and between `start` and `newEnd` in the new one. The items in front of and
 * behind that are the same objects.
 *
 * List diffs leave those items alone, so they stay in the same containers.
 * `bindContainerIds` relies on it.
 */
export function findChangedRange(
    oldItems: readonly unknown[],
    newItems: readonly unknown[],
): { start: number; oldEnd: number; newEnd: number } {
    let start = 0;
    let oldEnd = oldItems.length;
    let newEnd = newItems.length;
    while (
        start < oldEnd &&
        start < newEnd &&
        oldItems[start] === newItems[start]
    ) {
        start++;
    }
    while (
        oldEnd > start &&
        newEnd > start &&
        oldItems[oldEnd - 1] === newItems[newEnd - 1]
    ) {
        oldEnd--;
        newEnd--;
    }
    return { start, oldEnd, newEnd };
}

const setsByList = new WeakMap<readonly unknown[], ReadonlySet<unknown>>();

/** The items of a list that is part of a state, and so never changes. */
export function getItemSet(list: readonly unknown[]): ReadonlySet<unknown> {
    let set = setsByList.get(list);
    if (!set) setsByList.set(list, (set = new Set(list)));
    return set;
}

/**
 * Find which old list item each new item continues. Returns, for every new
 * index, the old index or undefined for a new item. An old item is used at most
 * once.
 *
 * Items are paired by `$cid`, then the rest by `idSelector`. Ids may repeat:
 * two peers that add the same id concurrently both keep their item after a
 * merge. Items with equal ids and no `$cid` are paired in order.
 */
export function pairListItems(
    oldItems: readonly unknown[],
    newItems: readonly unknown[],
    idSelector: (item: unknown) => string | undefined,
): (number | undefined)[] {
    // Common for a list that was rebuilt from new objects: every item is where
    // it was. The general way gives the same result, but is slower.
    const isInPlace = (item: unknown, i: number) => {
        const cid = cidOf(item);
        if (cid !== undefined && cid !== cidOf(oldItems[i])) return false;
        const id = idSelector(item);
        return id != null && id === idSelector(oldItems[i]);
    };
    if (oldItems.length === newItems.length && newItems.every(isInPlace)) {
        return newItems.map((_, i) => i);
    }

    const pairs = Array.from<number | undefined>({ length: newItems.length });
    const unpairedOld = new Set(oldItems.keys());

    for (const keyOf of [cidOf, idSelector]) {
        const oldIndexesByKey = new Map<string, number[]>();
        for (const index of [...unpairedOld].reverse()) {
            const key = keyOf(oldItems[index]);
            if (key == null) continue;
            const indexes = oldIndexesByKey.get(key);
            if (indexes) indexes.push(index);
            else oldIndexesByKey.set(key, [index]);
        }
        if (oldIndexesByKey.size === 0) continue;
        for (let i = 0; i < newItems.length; i++) {
            if (pairs[i] !== undefined) continue;
            const key = keyOf(newItems[i]);
            // Indexes are in descending order, so this takes the first one left.
            const oldIndex =
                key == null ? undefined : oldIndexesByKey.get(key)?.pop();
            if (oldIndex === undefined) continue;
            pairs[i] = oldIndex;
            unpairedOld.delete(oldIndex);
        }
    }
    return pairs;
}

function cidOf(item: unknown): string | undefined {
    if (!item || typeof item !== "object") return undefined;
    const cid = (item as Record<string, unknown>)[CID_KEY];
    return typeof cid === "string" ? cid : undefined;
}
