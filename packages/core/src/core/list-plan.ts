import { getCid } from "./utils.js";

type List = readonly unknown[];
type IdSelector = (item: unknown) => unknown;

/**
 * How to turn one list into another. Apply it in the order of the fields: each
 * index is right once everything before it is done.
 */
export type ListPlan = {
    /** Indexes to delete, from last to first. */
    deletions: number[];
    /** `to` is the index after the item was taken out at `from`. */
    moves: { from: number; to: number }[];
    /**
     * Items to insert, from first to last. An `oldIndex` tells which old item this is
     * one again, if that could not be moved and was deleted.
     */
    insertions: { newIndex: number; oldIndex?: number }[];
    /**
     * Items that stay, or have been moved, but whose value is another object or
     * primitive now.
     */
    updates: { oldIndex: number; newIndex: number }[];
};

/**
 * Plan few changes that turn `oldItems` into `newItems`.
 *
 * An item continues the old one with the same `$cid`, else the one with the same
 * key. Keys may repeat: two peers that add the same id concurrently both keep their
 * item after a merge. Items with equal keys and no `$cid` are paired in order.
 *
 * Items are never paired otherwise if there is an `idSelector`: another id means
 * another item. Without one, the key is the item itself, and those left are taken for
 * edits of each other, in order.
 *
 * Only a movable list `canMove`. In others, items out of order are deleted and
 * inserted again.
 */
export function planList(
    oldItems: List,
    newItems: List,
    options: {
        canMove: boolean;
        idSelector?: IdSelector;
        /** Whether two items at either end of the list are the same. */
        isEqual?: (oldItem: unknown, newItem: unknown) => boolean;
    },
): ListPlan {
    const { canMove, idSelector, isEqual } = options;
    const { start, oldEnd, newEnd } = findChangedRange(
        oldItems,
        newItems,
        isEqual,
    );
    const pairs = pairItems(
        oldItems.slice(start, oldEnd),
        newItems.slice(start, newEnd),
        idSelector,
    );

    // Leave as many items as possible where they are.
    const paired = [...pairs.keys()].filter((i) => pairs[i] !== undefined);
    const settled = new Set(
        longestIncreasingSubsequence(paired.map((i) => pairs[i] as number)).map(
            (i) => paired[i],
        ),
    );
    const isKept = (i: number) =>
        pairs[i] !== undefined && (canMove || settled.has(i));
    const kept = new Set(pairs.filter((_, i) => isKept(i)));
    const plan: ListPlan = {
        deletions: [],
        moves: canMove ? planMoves(pairs, settled, start) : [],
        insertions: [],
        updates: [],
    };
    for (let i = oldEnd - start - 1; i >= 0; i--) {
        if (!kept.has(i)) plan.deletions.push(start + i);
    }
    for (const [i, pair] of pairs.entries()) {
        const newIndex = start + i;
        if (pair === undefined) {
            plan.insertions.push({ newIndex });
        } else if (!isKept(i)) {
            plan.insertions.push({ newIndex, oldIndex: start + pair });
        } else if (oldItems[start + pair] !== newItems[newIndex]) {
            plan.updates.push({ oldIndex: start + pair, newIndex });
        }
    }
    return plan;
}

/**
 * Where two versions of a list differ: between `start` and `oldEnd` in the old
 * one, and between `start` and `newEnd` in the new one. The items in front of and
 * behind that are the same, by default the same objects.
 *
 * `planList` leaves those items alone, so they stay in the same containers.
 * `bindContainerIds` relies on it.
 */
export function findChangedRange(
    oldItems: List,
    newItems: List,
    isEqual: (a: unknown, b: unknown) => boolean = isSame,
): { start: number; oldEnd: number; newEnd: number } {
    let start = 0;
    let oldEnd = oldItems.length;
    let newEnd = newItems.length;
    while (
        start < oldEnd &&
        start < newEnd &&
        isEqual(oldItems[start], newItems[start])
    ) {
        start++;
    }
    while (
        oldEnd > start &&
        newEnd > start &&
        isEqual(oldItems[oldEnd - 1], newItems[newEnd - 1])
    ) {
        oldEnd--;
        newEnd--;
    }
    return { start, oldEnd, newEnd };
}

function isSame(a: unknown, b: unknown): boolean {
    return a === b;
}

const setsByList = new WeakMap<List, ReadonlySet<unknown>>();

/** The items of a list that is part of a state, and so never changes. */
export function getItemSet(list: List): ReadonlySet<unknown> {
    let set = setsByList.get(list);
    if (!set) setsByList.set(list, (set = new Set(list)));
    return set;
}

/** For every new index, the old index of the item that it continues, if any. */
export function pairItems(
    oldItems: List,
    newItems: List,
    idSelector?: IdSelector,
): (number | undefined)[] {
    const keyOf = idSelector ?? ((item) => item);
    // Common for a list that was rebuilt from new objects: every item is where
    // it was. The general way gives the same result, but is slower.
    const isInPlace = (item: unknown, i: number) => {
        const cid = getCid(item);
        if (cid !== undefined && cid !== getCid(oldItems[i])) return false;
        const key = keyOf(item);
        return key !== undefined && key === keyOf(oldItems[i]);
    };
    if (oldItems.length === newItems.length && newItems.every(isInPlace)) {
        return newItems.map((_, i) => i);
    }

    const pairs = Array.from<number | undefined>({ length: newItems.length });
    const unpairedOld = new Set(oldItems.keys());
    const pair = (oldIndex: number, newIndex: number) => {
        pairs[newIndex] = oldIndex;
        unpairedOld.delete(oldIndex);
    };

    for (const getKey of [getCid, keyOf]) {
        const oldIndexesByKey = new Map<unknown, number[]>();
        for (const index of [...unpairedOld].reverse()) {
            const key = getKey(oldItems[index]);
            if (key === undefined) continue;
            const indexes = oldIndexesByKey.get(key);
            if (indexes) indexes.push(index);
            else oldIndexesByKey.set(key, [index]);
        }
        if (oldIndexesByKey.size === 0) continue;
        for (let i = 0; i < newItems.length; i++) {
            if (pairs[i] !== undefined) continue;
            const key = getKey(newItems[i]);
            // Indexes are in descending order, so this takes the first one left.
            const oldIndex =
                key === undefined ? undefined : oldIndexesByKey.get(key)?.pop();
            if (oldIndex !== undefined) pair(oldIndex, i);
        }
    }
    if (!idSelector) {
        const rest = [...unpairedOld];
        for (let i = 0, next = 0; i < pairs.length; i++) {
            if (next === rest.length) break;
            if (pairs[i] === undefined) pair(rest[next++], i);
        }
    }
    return pairs;
}

/**
 * Move every paired item that is not settled. All indexes are those after the
 * deletions, when only paired items are left.
 */
function planMoves(
    pairs: readonly (number | undefined)[],
    settled: ReadonlySet<number>,
    start: number,
): ListPlan["moves"] {
    const moves: ListPlan["moves"] = [];
    const target = pairs.filter((x): x is number => x !== undefined);
    if (settled.size === target.length) return moves;

    const order = [...target].sort((a, b) => a - b);
    const positionOf = new Map(order.map((oldIndex, i) => [oldIndex, i]));
    let anchor = order.length;
    // Place every item in front of the one that follows it in the new order.
    for (let newIndex = pairs.length - 1; newIndex >= 0; newIndex--) {
        const oldIndex = pairs[newIndex];
        if (oldIndex === undefined) continue;
        const from = positionOf.get(oldIndex) as number;
        if (settled.has(newIndex)) {
            anchor = from;
            continue;
        }
        // Taking the item out shifts the anchor if the item was in front of it.
        const to = from < anchor ? anchor - 1 : anchor;
        anchor = to;
        if (from === to) continue;
        moves.push({ from: start + from, to: start + to });
        order.splice(to, 0, ...order.splice(from, 1));
        for (let i = Math.min(from, to); i <= Math.max(from, to); i++) {
            positionOf.set(order[i], i);
        }
    }
    return moves;
}

/** The indexes of a longest increasing subsequence. */
export function longestIncreasingSubsequence(
    sequence: readonly number[],
): number[] {
    const previous: number[] = [];
    // The index of the smallest end of a subsequence, by its length minus 1.
    const ends: number[] = [];
    for (const [i, x] of sequence.entries()) {
        let low = 0;
        let high = ends.length;
        while (low < high) {
            const middle = (low + high) >> 1;
            if (sequence[ends[middle]] < x) low = middle + 1;
            else high = middle;
        }
        previous.push(low > 0 ? ends[low - 1] : -1);
        ends[low] = i;
    }
    const result: number[] = [];
    for (let i = ends.at(-1) ?? -1; i >= 0; i = previous[i]) result.push(i);
    return result.reverse();
}
