import { CID_KEY } from "../constants.js";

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
