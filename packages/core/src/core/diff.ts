import {
    Container,
    ContainerID,
    isContainer,
    isContainerId,
    LoroDoc,
    LoroMap,
    TreeID,
} from "loro-crdt";
import {
    ContainerSchemaType,
    isLoroListSchema,
    isLoroMapSchema,
    isLoroMovableListSchema,
    isLoroTreeSchema,
    isRootSchemaType,
    LoroListSchema,
    LoroMapSchema,
    LoroMovableListSchema,
    LoroTreeSchema,
    RootSchemaType,
    SchemaType,
    type InferContainerOptions,
} from "../schema/index.js";
import { getMapFieldSchema } from "../schema/resolver.js";
import { ChangeKinds, type Change } from "./mirror.js";
import { CID_KEY } from "../constants.js";
import { findChangedRange, pairListItems } from "./list-pairing.js";
import { longestIncreasingSubsequence } from "./lis.js";
import { planTree, type TreeCreateStep, type TreeNodeInput } from "./tree-plan.js";
import { treeNodeDataId } from "./container-ids.js";

export { longestIncreasingSubsequence };

import type { AssignedFields } from "./draft-assignments.js";
import {
    containerIdToContainerType,
    getRootContainerByType,
    applySchemaToInferOptions,
    deepEqual,
    isObjectLike,
    isStateAndSchemaOfType,
    isValueOfContainerType,
    type ObjectLike,
    type ArrayLike,
    tryInferContainerType,
    tryUpdateToContainer,
    isArrayLike,
    valuesEqual,
    applyEncode,
    getOwn,
    hasTransform,
} from "./utils.js";

type IdSelector<T> = (item: T) => string | undefined;

/** Whether a list item can be updated within the container it is stored in. */
function canContinueIn(
    item: unknown,
    oldValue: unknown,
    newValue: unknown,
): item is Container {
    return (
        isContainer(item) &&
        isValueOfContainerType(item.kind(), oldValue) &&
        isValueOfContainerType(item.kind(), newValue)
    );
}

/**
 * Diffs a container between two states
 *
 * @param doc The LoroDoc instance
 * @param oldState The old state
 * @param newState The new state
 * @param containerId The container ID can be "" for root level changes
 * @param schema The schema for the container (can be undefined)
 * @returns The list of changes
 */
export function diffContainer(
    doc: LoroDoc,
    oldState: unknown,
    newState: unknown,
    containerId: ContainerID | "",
    schema: SchemaType | undefined,
    inferOptions?: InferContainerOptions,
    assigned?: AssignedFields,
): Change[] {
    const effectiveInferOptions = applySchemaToInferOptions(schema, inferOptions);
    const stateAndSchema = { oldState, newState, schema };
    if (containerId === "") {
        if (
            !isStateAndSchemaOfType<
                ObjectLike,
                RootSchemaType<Record<string, ContainerSchemaType>>
            >(stateAndSchema, isObjectLike, isRootSchemaType)
        ) {
            console.log("stateAndSchema:", stateAndSchema);
            throw new Error(
                "Failed to diff container. Old and new state must be objects",
            );
        }

        return diffMap(
            doc,
            stateAndSchema.oldState,
            stateAndSchema.newState,
            containerId,
            stateAndSchema.schema,
            effectiveInferOptions,
            assigned,
        );
    }

    const containerType = containerIdToContainerType(containerId);

    switch (containerType) {
        case "Map": {
            if (!isObjectLike(oldState) || !isObjectLike(newState)) {
                throw new Error(
                    "Failed to diff container(map). Old and new state must be objects",
                );
            }

            const mapSchema = isLoroMapSchema(schema) ? schema : undefined;

            return diffMap(
                doc,
                oldState,
                newState,
                containerId,
                mapSchema,
                effectiveInferOptions,
                assigned,
            );
        }
        case "List": {
            if (!isArrayLike(oldState) || !isArrayLike(newState)) {
                throw new Error(
                    "Failed to diff container(list). Old and new state must be arrays",
                );
            }

            const listSchema = isLoroListSchema(schema) ? schema : undefined;
            const idSelector = listSchema?.idSelector;

            if (idSelector) {
                return diffListWithIdSelector(
                    doc,
                    oldState,
                    newState,
                    containerId,
                    listSchema,
                    idSelector,
                    effectiveInferOptions,
                    assigned,
                );
            }

            return diffList(
                doc,
                oldState,
                newState,
                containerId,
                listSchema,
                effectiveInferOptions,
                assigned,
            );
        }
        case "MovableList": {
            if (!isArrayLike(oldState) || !isArrayLike(newState)) {
                throw new Error(
                    "Failed to diff container(movable list). Old and new state must be arrays",
                );
            }

            const movableSchema = isLoroMovableListSchema(schema)
                ? schema
                : undefined;
            const idSelector = movableSchema?.idSelector;

            if (idSelector) {
                return diffMovableList(
                    doc,
                    oldState,
                    newState,
                    containerId,
                    movableSchema,
                    idSelector,
                    effectiveInferOptions,
                    assigned,
                );
            }

            return diffMovableListByIndex(
                doc,
                oldState,
                newState,
                containerId,
                movableSchema,
                effectiveInferOptions,
                assigned,
            );
        }
        case "Text": {
            if (typeof oldState !== "string" || typeof newState !== "string") {
                throw new Error(
                    "Failed to diff container(text). Old and new state must be strings",
                );
            }

            return diffText(oldState, newState, containerId);
        }
        case "Tree": {
            if (!isArrayLike(oldState) || !isArrayLike(newState)) {
                throw new Error(
                    "Failed to diff container(tree). Old and new state must be arrays",
                );
            }

            const treeSchema = isLoroTreeSchema(schema) ? schema : undefined;
            return diffTree(
                doc,
                oldState,
                newState,
                containerId,
                treeSchema,
                effectiveInferOptions,
                assigned,
            );
        }
        default:
            throw new Error(`Unsupported container type: ${containerType}`);
    }
}

/**
 * Diffs a [LoroText] between two states
 *
 * @param oldState The old state
 * @param newState The new state
 * @param containerId The container ID
 * @returns The list of changes
 */
export function diffText(
    oldState: string,
    newState: string,
    containerId: ContainerID | "",
): Change[] {
    if (newState === oldState) {
        return [];
    }

    return [
        {
            container: containerId,
            key: "",
            value: newState,
            kind: "insert",
        },
    ];
}

/**
 * Diffs a LoroTree between two states
 *
 * Produces structural tree operations (create/move/delete) and per-node data updates.
 */
export function diffTree(
    doc: LoroDoc,
    oldState: ArrayLike,
    newState: ArrayLike,
    containerId: ContainerID,
    schema: LoroTreeSchema<Record<string, SchemaType>> | undefined,
    inferOptions?: InferContainerOptions,
    assigned?: AssignedFields,
): Change[] {
    if (oldState === newState) return [];

    const { steps, kept } = planTree(
        oldState as TreeNodeInput[],
        newState as TreeNodeInput[],
    );
    const changes: Change[] = [];

    // Loro assigns the id of a new node when it is created, so steps below such
    // a node get their parent from its `onCreate`. Changes must therefore be
    // applied in order.
    const waiting = new Map<TreeCreateStep, { parent?: TreeID }[]>();
    for (const step of steps) {
        if (step.type === "delete") {
            changes.push({
                container: containerId,
                kind: "tree-delete",
                target: step.id as TreeID,
            });
            continue;
        }
        const { parent, index } = step;
        const position = {
            container: containerId,
            parent: typeof parent === "string" ? (parent as TreeID) : undefined,
            index,
        };
        let change: ChangeKinds["treeCreate"] | ChangeKinds["treeMove"];
        if (step.type === "move") {
            change = {
                ...position,
                kind: "tree-move",
                target: step.id as TreeID,
            };
        } else {
            const below: { parent?: TreeID }[] = [];
            waiting.set(step, below);
            change = {
                ...position,
                kind: "tree-create",
                value: step.node.data,
                onCreate: (id) => {
                    for (const child of below) child.parent = id;
                },
            };
        }
        if (typeof parent === "object") waiting.get(parent)?.push(change);
        changes.push(change);
    }

    for (const { id, oldNode, newNode } of kept) {
        if (oldNode.data === newNode.data) continue;
        changes.push(
            ...diffContainer(
                doc,
                oldNode.data ?? {},
                newNode.data ?? {},
                treeNodeDataId(id as TreeID),
                schema?.nodeSchema,
                inferOptions,
                assigned,
            ),
        );
    }

    return changes;
}

/**
 * Finds the difference between two lists based on an idSelector function
 *
 * Time Complexity:
 *
 * - O(1) if not changed
 * - O(n + klogk) for insertions/deletions/replacements, where k is the number of deletions
 * - O(n) for one move op
 * - Worst case O(n^2) for move op
 *
 * @param doc The LoroDoc instance
 * @param oldState The old state
 * @param newState The new state
 * @param containerId The container ID
 * @param schema The schema for the container
 * @param idSelector The idSelector function
 * @returns The list of changes
 */
export function diffMovableList<S extends ArrayLike>(
    doc: LoroDoc,
    oldList: S,
    newList: S,
    containerId: ContainerID,
    schema:
        | LoroListSchema<SchemaType>
        | LoroMovableListSchema<SchemaType>
        | undefined,
    idSelector: IdSelector<unknown>,
    inferOptions?: InferContainerOptions,
    assigned?: AssignedFields,
): Change[] {
    const changes: Change[] = [];
    if (oldList === newList) return changes;

    // From here on, indexes are relative to the part that changed.
    const { start, oldEnd, newEnd } = findChangedRange(oldList, newList);
    const oldState = oldList.slice(start, oldEnd);
    const newState = newList.slice(start, newEnd);
    const pairs = pairListItems(oldState, newState, idSelector);
    const kept = new Set(pairs);

    // 1) Deletions (from highest index to lowest)
    for (let i = oldState.length - 1; i >= 0; i--) {
        if (kept.has(i)) continue;
        changes.push({
            container: containerId,
            key: start + i,
            value: undefined,
            kind: "delete",
        });
    }

    // 2) Moves (simulate post-deletion order; place each target item)
    //
    // Items are identified by their old index. Use LIS to keep the longest
    // subsequence of items that are already in the correct relative order, and move
    // only the remaining items. This minimizes the number of `move` operations for
    // pure reorders.
    const targetOrder = pairs.filter((x): x is number => x !== undefined);
    const order = [...targetOrder].sort((a, b) => a - b);
    const stable = new Set(longestIncreasingSubsequence(targetOrder));
    if (stable.size < targetOrder.length) {
        const positionOf = new Map<number, number>();
        order.forEach((oldIndex, i) => positionOf.set(oldIndex, i));
        const currentPosition = (oldIndex: number) => {
            const position = positionOf.get(oldIndex);
            if (position === undefined) {
                throw new Error("Invariant violation: item missing in current order");
            }
            return position;
        };

        for (let i = targetOrder.length - 1; i >= 0; i--) {
            if (stable.has(i)) continue;
            const from = currentPosition(targetOrder[i]);

            // Place the item right before the already-processed "anchor" (the next item
            // in new order), or at the end if there is none. This avoids index drift
            // when earlier moves shift later indices.
            //
            // `toIndex` is defined in the list *after* the removal, which shifts the
            // anchor left by 1 when the item was in front of it.
            const targetBeforeRemoval =
                i + 1 < targetOrder.length
                    ? currentPosition(targetOrder[i + 1])
                    : order.length;
            const to =
                from < targetBeforeRemoval
                    ? targetBeforeRemoval - 1
                    : targetBeforeRemoval;
            if (from === to) continue;

            changes.push({
                container: containerId,
                key: start + from,
                value: undefined,
                kind: "move",
                fromIndex: start + from,
                toIndex: start + to,
            });

            const [moved] = order.splice(from, 1);
            order.splice(to, 0, moved);
            for (let j = Math.min(from, to); j <= Math.max(from, to); j++) {
                positionOf.set(order[j], j);
            }
        }
    }

    // 3) Insertions (items only in new state)
    const itemSchema = schema?.itemSchema;
    for (const [newIndex, item] of newState.entries()) {
        if (pairs[newIndex] !== undefined) continue;
        changes.push(
            tryUpdateToContainer(
                {
                    container: containerId,
                    key: start + newIndex,
                    value: item,
                    kind: "insert",
                },
                true,
                itemSchema,
                inferOptions,
            ),
        );
    }

    // 4) Updates (for items present in both states)
    const movableList = doc.getMovableList(containerId);
    for (const [newIndex, newItem] of newState.entries()) {
        const oldIndex = pairs[newIndex];
        if (oldIndex === undefined) continue;
        const oldItem = oldState[oldIndex];
        if (oldItem === newItem) continue;
        // Equal maps may differ in what the updater assigned.
        const isEqual = valuesEqual(itemSchema, oldItem, newItem, "deep-equality");
        if (isEqual && !assigned?.size) continue;

        const currentItem = movableList.get(start + oldIndex);
        if (isEqual && !isContainer(currentItem)) continue;
        if (canContinueIn(currentItem, oldItem, newItem)) {
            const nested = diffContainer(
                doc,
                oldItem,
                newItem,
                currentItem.id,
                itemSchema,
                inferOptions,
                assigned,
            );
            changes.push(...nested);
        } else {
            changes.push(
                tryUpdateToContainer(
                    {
                        container: containerId,
                        key: start + newIndex,
                        value: newItem,
                        kind: "set",
                    },
                    true,
                    itemSchema,
                    inferOptions,
                ),
            );
        }
    }

    return changes;
}

/**
 * Finds the difference between two lists based on an idSelector function
 *
 * @param doc The LoroDoc instance
 * @param oldState The old state
 * @param newState The new state
 * @param containerId The container ID
 * @param schema The schema for the container
 * @param idSelector The idSelector function
 * @returns The list of changes
 */
export function diffListWithIdSelector<S extends ArrayLike>(
    doc: LoroDoc,
    oldList: S,
    newList: S,
    containerId: ContainerID,
    schema: LoroListSchema<SchemaType> | undefined,
    idSelector: IdSelector<unknown>,
    inferOptions?: InferContainerOptions,
    assigned?: AssignedFields,
): Change[] {
    const changes: Change[] = [];
    if (oldList === newList) return changes;

    // From here on, indexes are relative to the part that changed.
    const { start, oldEnd, newEnd } = findChangedRange(oldList, newList);
    const oldState = oldList.slice(start, oldEnd);
    const newState = newList.slice(start, newEnd);

    const useContainer = !!(schema?.itemSchema.getContainerType() ?? true);
    // A LoroList cannot move items, so only the longest run of paired items that are
    // already in order is kept. The others are deleted and inserted again.
    const pairs = pairListItems(oldState, newState, idSelector);
    const pairedNewIndexes: number[] = [];
    const pairedOldIndexes: number[] = [];
    pairs.forEach((oldIndex, newIndex) => {
        if (oldIndex === undefined) return;
        pairedNewIndexes.push(newIndex);
        pairedOldIndexes.push(oldIndex);
    });
    const keptOldByNew = new Map<number, number>();
    for (const i of longestIncreasingSubsequence(pairedOldIndexes)) {
        keptOldByNew.set(pairedNewIndexes[i], pairedOldIndexes[i]);
    }
    const keptOldIndexes = new Set(keptOldByNew.values());

    // 1) Deletions (from highest index to lowest).
    for (let i = oldState.length - 1; i >= 0; i--) {
        if (keptOldIndexes.has(i)) continue;
        changes.push({
            container: containerId,
            key: start + i,
            value: undefined,
            kind: "delete",
        });
    }

    // 2) Insertions (items that are new or moved).
    const itemSchema = schema?.itemSchema;
    for (const [newIndex, item] of newState.entries()) {
        if (keptOldByNew.has(newIndex)) continue;
        changes.push(
            tryUpdateToContainer(
                {
                    container: containerId,
                    key: start + newIndex,
                    value: item,
                    kind: "insert",
                },
                useContainer,
                itemSchema,
                inferOptions,
            ),
        );
    }

    // 3) Updates for kept items (preserve nested containers when possible).
    const list = doc.getList(containerId);
    for (const [newIndex, oldIndex] of keptOldByNew) {
        const oldItem = oldState[oldIndex];
        const newItem = newState[newIndex];
        if (oldItem === newItem) continue;
        // Equal maps may differ in what the updater assigned.
        const isEqual = valuesEqual(itemSchema, oldItem, newItem, "deep-equality");
        if (isEqual && !assigned?.size) continue;

        const itemOnLoro = list.get(start + oldIndex);
        if (isEqual && !isContainer(itemOnLoro)) continue;
        if (canContinueIn(itemOnLoro, oldItem, newItem)) {
            changes.push(
                ...diffContainer(
                    doc,
                    oldItem,
                    newItem,
                    itemOnLoro.id,
                    itemSchema,
                    inferOptions,
                    assigned,
                ),
            );
        } else {
            changes.push({
                container: containerId,
                key: start + newIndex,
                value: undefined,
                kind: "delete",
            });
            changes.push(
                tryUpdateToContainer(
                    {
                        container: containerId,
                        key: start + newIndex,
                        value: newItem,
                        kind: "insert",
                    },
                    useContainer,
                    itemSchema,
                    inferOptions,
                ),
            );
        }
    }

    return changes;
}

/**
 * Diffs a [LoroList] between two states
 *
 * This function handles list diffing without an ID selector.
 * This can result in less precise updates, and can cause clone/fork of items.
 *
 * If an ID selector is possible, use [diffMovableList] instead.
 *
 * @param doc The LoroDoc instance
 * @param oldState The old state
 * @param newState The new state
 * @param containerId The container ID of the list
 * @param schema The schema for the container
 * @returns The list of changes
 */
export function diffList<S extends ArrayLike>(
    doc: LoroDoc,
    oldState: S,
    newState: S,
    containerId: ContainerID,
    schema: LoroListSchema<SchemaType> | undefined,
    inferOptions?: InferContainerOptions,
    assigned?: AssignedFields,
): Change[] {
    if (oldState === newState) {
        return [];
    }

    const changes: Change[] = [];
    const oldLen = oldState.length;
    const newLen = newState.length;
    const list = doc.getList(containerId);
    const itemSchema = schema?.itemSchema;

    // Find common prefix
    let start = 0;
    while (
        start < oldLen &&
        start < newLen &&
        valuesEqual(itemSchema, oldState[start], newState[start], "reference-equality")
    ) {
        start++;
    }

    // Find common suffix (after the differing middle), ensuring no overlap with prefix
    let suffix = 0;
    while (
        suffix < oldLen - start &&
        suffix < newLen - start &&
        valuesEqual(itemSchema, oldState[oldLen - 1 - suffix], newState[newLen - 1 - suffix], "reference-equality")
    ) {
        suffix++;
    }

    const oldBlockLen = oldLen - start - suffix;
    const newBlockLen = newLen - start - suffix;

    // First, handle overlapping part in the middle block as updates (preserve nested containers)
    const overlap = Math.min(oldBlockLen, newBlockLen);
    for (let j = 0; j < overlap; j++) {
        const i = start + j;
        if (valuesEqual(itemSchema, oldState[i], newState[i], "reference-equality")) continue;

        const itemOnLoro = list.get(i);
        if (canContinueIn(itemOnLoro, oldState[i], newState[i])) {
            const nestedChanges = diffContainer(
                doc,
                oldState[i],
                newState[i],
                itemOnLoro.id,
                itemSchema,
                inferOptions,
                assigned,
            );
            changes.push(...nestedChanges);
        } else {
            changes.push({
                container: containerId,
                key: i,
                value: undefined,
                kind: "delete",
            });
            changes.push(
                tryUpdateToContainer(
                    {
                        container: containerId,
                        key: i,
                        value: newState[i],
                        kind: "insert",
                    },
                    true,
                    itemSchema,
                    inferOptions,
                ),
            );
        }
    }

    // Then handle extra deletions (when old middle block is longer)
    for (let k = 0; k < oldBlockLen - overlap; k++) {
        // Always delete at the same index (start + overlap) to remove a contiguous block
        changes.push({
            container: containerId,
            key: start + overlap,
            value: undefined,
            kind: "delete",
        });
    }

    // Finally handle extra insertions (when new middle block is longer)
    for (let k = 0; k < newBlockLen - overlap; k++) {
        const insertIndex = start + overlap + k;
        changes.push(
            tryUpdateToContainer(
                {
                    container: containerId,
                    key: insertIndex,
                    value: newState[insertIndex],
                    kind: "insert",
                },
                true,
                itemSchema,
                inferOptions,
            ),
        );
    }

    return changes;
}

/**
 * Diffs a [LoroMovableList] between two states without requiring an idSelector.
 *
 * This is an index-based fallback intended for inference-driven movable lists
 * (e.g. when `inferOptions.defaultMovableList` is enabled).
 */
export function diffMovableListByIndex(
    doc: LoroDoc,
    oldState: ArrayLike,
    newState: ArrayLike,
    containerId: ContainerID,
    schema: LoroMovableListSchema<SchemaType> | undefined,
    inferOptions?: InferContainerOptions,
    assigned?: AssignedFields,
): Change[] {
    /**
     * Index-based fallback for MovableList diffs.
     *
     * Why this exists:
     * - A MovableList can appear without an explicit `LoroMovableListSchema` (e.g. when
     *   `inferOptions.defaultMovableList` is enabled or when `schema.Any()` infers an array
     *   as MovableList). In such cases we may not have an `idSelector`, so we cannot emit
     *   true `move` operations.
     *
     * Algorithm (similar to `diffList`):
     * 0) `$cid` idSelector fallback:
     *    - If every element in both old/new arrays has a `$cid`, use `$cid` as an implicit
     *      idSelector and delegate to `diffMovableList` (supports complex move detection).
     * 1) Best-effort single-move detection:
     *    - If the list length is unchanged and `newState` equals `oldState` after moving exactly
     *      one element, emit a single `move` op and stop. Element identity is matched by either
     *      strict equality (`===`) or a shared `$cid` (for map containers).
     * 2) Find a common prefix and suffix by strict reference equality.
     * 3) For the overlapping middle region, prefer preserving nested container identity:
     *    - If the current Loro item is a container and the next JS value is compatible with
     *      that container kind, recursively diff the child container.
     *    - Otherwise, emit a `set`/`set-container` at that index (via `tryUpdateToContainer`).
     * 4) Delete extra trailing items (when the old middle block is longer).
     * 5) Insert extra items (when the new middle block is longer).
     *
     * Limitations:
     * - If `$cid` is missing on any element, move detection is limited to the
     *   "single move and nothing else changed" case. Complex reorders typically degrade into
     *   a sequence of `set`/`insert`/`delete` operations.
     * - Without stable IDs, "minimal diff" is not guaranteed; large shuffles can cause many writes.
     * - Container identity is only preserved when the container stays at the same index AND the
     *   next value remains compatible with that container kind.
     */
    if (oldState === newState) return [];

    const cidSelector: IdSelector<unknown> = (item) => {
        if (!item || typeof item !== "object") return;
        const cid = (item as Record<string, unknown>)[CID_KEY];
        if (typeof cid === "string" && isContainerId(cid)) {
            return cid
        }
        return undefined;
    };
    const allHaveCid = (arr: ArrayLike) =>
        arr.every((x) => cidSelector(x) !== undefined);

    if (allHaveCid(oldState) && allHaveCid(newState)) {
        return diffMovableList(
            doc,
            oldState,
            newState,
            containerId,
            schema,
            cidSelector,
            inferOptions,
            assigned,
        );
    }

    const identityEquals = (a: unknown, b: unknown) => {
        if (a === b) return true;
        if (!a || !b) return false;
        if (typeof a !== "object" || typeof b !== "object") return false;
        const aa = a as Record<string, unknown>;
        const bb = b as Record<string, unknown>;
        const ac = aa[CID_KEY];
        const bc = bb[CID_KEY];
        return typeof ac === "string" && typeof bc === "string" && ac === bc;
    };

    const tryDetectSingleMove = (
        oldArr: ArrayLike,
        newArr: ArrayLike,
    ): { from: number; to: number } | undefined => {
        if (oldArr.length !== newArr.length) return;
        const n = oldArr.length;
        if (n <= 1) return;

        let start = 0;
        while (start < n && identityEquals(oldArr[start], newArr[start])) start++;
        if (start === n) return;

        // Case A: element moved forward (from=start, to>start)
        const movedForward = oldArr[start];
        for (let to = start + 1; to < n; to++) {
            if (!identityEquals(newArr[to], movedForward)) continue;
            let ok = true;
            for (let i = start; i < to; i++) {
                if (!identityEquals(newArr[i], oldArr[i + 1])) {
                    ok = false;
                    break;
                }
            }
            if (!ok) continue;
            for (let i = to + 1; i < n; i++) {
                if (!identityEquals(newArr[i], oldArr[i])) {
                    ok = false;
                    break;
                }
            }
            if (ok) return { from: start, to };
        }

        // Case B: element moved backward (to=start, from>start)
        const movedBackward = newArr[start];
        for (let from = start + 1; from < n; from++) {
            if (!identityEquals(oldArr[from], movedBackward)) continue;
            let ok = true;
            for (let i = start; i < from; i++) {
                if (!identityEquals(newArr[i + 1], oldArr[i])) {
                    ok = false;
                    break;
                }
            }
            if (!ok) continue;
            for (let i = from + 1; i < n; i++) {
                if (!identityEquals(newArr[i], oldArr[i])) {
                    ok = false;
                    break;
                }
            }
            if (ok) return { from, to: start };
        }

        return;
    };

    const singleMove = tryDetectSingleMove(oldState, newState);
    if (singleMove) {
        const { from, to } = singleMove;
        const moved: Change[] = [
            {
                container: containerId,
                key: from,
                value: undefined,
                kind: "move",
                fromIndex: from,
                toIndex: to,
            },
        ];
        const oldOrder = [...oldState];
        oldOrder.splice(to, 0, ...oldOrder.splice(from, 1));
        for (const [i, item] of newState.entries()) {
            // Then both have the same `$cid`.
            const id = item !== oldOrder[i] && cidSelector(item);
            if (!id) continue;
            moved.push(
                ...diffContainer(
                    doc,
                    oldOrder[i],
                    item,
                    id as ContainerID,
                    schema?.itemSchema,
                    inferOptions,
                    assigned,
                ),
            );
        }
        return moved;
    }

    const changes: Change[] = [];
    const oldLen = oldState.length;
    const newLen = newState.length;
    const list = doc.getMovableList(containerId);
    const itemSchema = schema?.itemSchema;

    // Find common prefix
    let start = 0;
    while (
        start < oldLen &&
        start < newLen &&
        valuesEqual(itemSchema, oldState[start], newState[start], "reference-equality")
    ) {
        start++;
    }

    // Find common suffix (after the differing middle), ensuring no overlap with prefix
    let suffix = 0;
    while (
        suffix < oldLen - start &&
        suffix < newLen - start &&
        valuesEqual(itemSchema, oldState[oldLen - 1 - suffix], newState[newLen - 1 - suffix], "reference-equality")
    ) {
        suffix++;
    }

    const oldBlockLen = oldLen - start - suffix;
    const newBlockLen = newLen - start - suffix;

    // First, handle overlapping part in the middle block as updates (preserve nested containers)
    const overlap = Math.min(oldBlockLen, newBlockLen);
    for (let j = 0; j < overlap; j++) {
        const i = start + j;
        if (valuesEqual(itemSchema, oldState[i], newState[i], "reference-equality")) continue;

        const itemOnLoro = list.get(i);
        const next = newState[i];

        if (canContinueIn(itemOnLoro, oldState[i], next)) {
            changes.push(
                ...diffContainer(
                    doc,
                    oldState[i],
                    next,
                    itemOnLoro.id,
                    itemSchema,
                    inferOptions,
                    assigned,
                ),
            );
            continue;
        }

        changes.push(
            tryUpdateToContainer(
                {
                    container: containerId,
                    key: i,
                    value: next,
                    kind: "set",
                },
                true,
                itemSchema,
                inferOptions,
            ),
        );
    }

    // Then handle extra deletions (when old middle block is longer)
    for (let k = 0; k < oldBlockLen - overlap; k++) {
        // Always delete at the same index (start + overlap) to remove a contiguous block
        changes.push({
            container: containerId,
            key: start + overlap,
            value: undefined,
            kind: "delete",
        });
    }

    // Finally handle extra insertions (when new middle block is longer)
    for (let k = 0; k < newBlockLen - overlap; k++) {
        const insertIndex = start + overlap + k;
        changes.push(
            tryUpdateToContainer(
                {
                    container: containerId,
                    key: insertIndex,
                    value: newState[insertIndex],
                    kind: "insert",
                },
                true,
                itemSchema,
                inferOptions,
            ),
        );
    }

    return changes;
}

/**
 * Diffs a [LoroMap] between two states
 *
 * @param doc The LoroDoc instance
 * @param oldState The old state
 * @param newState The new state
 * @param containerId The container ID of the map
 * @param schema The schema for the container
 * @returns The list of changes
 */
export function diffMap<S extends ObjectLike>(
    doc: LoroDoc,
    oldState: S,
    newState: S,
    containerId: ContainerID | "",
    schema:
        | LoroMapSchema<Record<string, SchemaType>>
        | RootSchemaType<Record<string, ContainerSchemaType>>
        | undefined,
    inferOptions?: InferContainerOptions,
    assigned?: AssignedFields,
): Change[] {
    const changes: Change[] = [];
    // The state shows defaults for fields that the doc lacks. They are only written
    // if the updater assigned them, or an object to a map that is still empty: that
    // is meant to initialize it, so store all that it says. To write them, treat
    // them as new.
    const isAssigned = CID_KEY in oldState && !(CID_KEY in newState);
    const isInitializing =
        isAssigned && !!containerId && isEmptyMap(doc, containerId);
    const assignedKeys = assigned?.get(oldState);
    const oldStateObj: Record<string, unknown> = isInitializing
        ? {}
        : assignedKeys
          ? Object.fromEntries(
                Object.entries(oldState).filter(([key]) => !assignedKeys.has(key)),
            )
          : oldState;
    const newStateObj = newState as Record<string, unknown>;
    // Without a schema, the value alone does not tell whether a root is a list,
    // a movable list or a tree, but the doc does if the root already exists.
    let rootIds: Record<string, ContainerID> | undefined;
    const existingRootType = (key: string) => {
        if (containerId !== "") return undefined;
        rootIds ??= doc.getShallowValue();
        const id = getOwn(rootIds, key) as ContainerID | undefined;
        if (id) return containerIdToContainerType(id);
        // Roots can only be containers.
        return typeof newStateObj[key] === "string" ? "Text" : undefined;
    };

    // Check for removed keys
    for (const key of Object.keys(oldStateObj)) {
        // Skip synthetic CID field for maps
        if (key === CID_KEY) {
            continue;
        }
        // Skip ignored fields defined in schema
        const childSchemaForDelete = getMapFieldSchema(schema, key);
        if (childSchemaForDelete && childSchemaForDelete.type === "ignore") {
            continue;
        }
        if (!Object.hasOwn(newStateObj, key)) {
            changes.push({
                container: containerId,
                key,
                value: undefined,
                kind: "delete",
            });
        }
    }

    // Check for added or modified keys
    for (const key of Object.keys(newStateObj)) {
        // Skip synthetic CID field for maps
        if (key === CID_KEY) {
            continue;
        }
        const oldItem = getOwn(oldStateObj, key);
        const newItem = newStateObj[key];

        // Treat undefined values as non-existent fields.
        // This allows users to pass objects with undefined values without causing errors.
        if (newItem === undefined) {
            // If old item exists, we need to delete it
            if (oldItem !== undefined) {
                const childSchemaForDelete = getMapFieldSchema(schema, key);
                if (!(childSchemaForDelete && childSchemaForDelete.type === "ignore")) {
                    changes.push({
                        container: containerId,
                        key,
                        value: undefined,
                        kind: "delete",
                    });
                }
            }
            continue;
        }

        // Figure out if the modified new value is a container
        const childSchema = getMapFieldSchema(schema, key);

        // Skip ignored fields defined in schema
        if (childSchema && childSchema.type === "ignore") {
            continue;
        }

        // Determine container type with schema-first, but respect actual value.
        // If schema suggests a container but the provided value doesn't match it,
        // log a warning and fall back to inferring from the value to avoid divergence.
        const childInferOptions = applySchemaToInferOptions(
            childSchema,
            inferOptions,
        );
        let containerType =
            hasTransform(childSchema)
                ? undefined
                : (childSchema?.getContainerType() ??
                  existingRootType(key) ??
                  tryInferContainerType(newItem, childInferOptions));
        if (
            childSchema?.getContainerType() &&
            containerType &&
            !isValueOfContainerType(containerType, newItem)
        ) {
            console.warn(
                `Schema mismatch on key "${key}": expected ${childSchema.getContainerType()} but got value ${JSON.stringify(
                    newItem,
                )}. Falling back to value-based inference to avoid divergence.`,
            );
            containerType = tryInferContainerType(newItem, childInferOptions);
        }

        if (containerId === "" && !containerType) {
            throw new Error(
                `Cannot store a ${typeof newItem} in "${key}": the root of a LoroDoc only holds containers. ` +
                    `Put it in a map, such as "meta".`,
            );
        }

        // Added new key: detect by property presence, not truthiness.
        // Using `!oldItem` breaks for valid falsy values like "" or null.
        if (!Object.hasOwn(oldStateObj, key)) {
            // Inserted a new container
            if (
                containerType &&
                isValueOfContainerType(containerType, newItem)
            ) {
                changes.push({
                    container: containerId,
                    key,
                    value: newItem,
                    kind: "insert-container",
                    childContainerType: containerType,
                });
                // Inserted a new value
            } else {
                changes.push({
                    container: containerId,
                    key,
                    value: applyEncode(childSchema, newItem),
                    kind: "insert",
                });
            }
            continue;
        }

        // Item inside map has changed
        if (oldItem !== newItem) {
            // The key was previously a container and new item is also a container
            if (
                containerType &&
                isValueOfContainerType(containerType, newItem) &&
                isValueOfContainerType(containerType, oldItem)
            ) {
                // the parent is the root container
                if (containerId === "") {
                    const container = getRootContainerByType(
                        doc,
                        key,
                        containerType,
                    );
                    changes.push(
                        ...diffContainer(
                            doc,
                            oldStateObj[key],
                            newStateObj[key],
                            container.id,
                            childSchema,
                            inferOptions,
                            assigned,
                        ),
                    );
                    continue;
                }

                const container = doc.getContainerById(containerId);

                if (container?.kind() !== "Map") {
                    throw new Error("Expected map container");
                }

                const map = container as LoroMap;
                const child = map.get(key) as Container | undefined;
                if (!child || !isContainer(child)) {
                    // The state shows a default, or the doc has a plain value.
                    if (deepEqual(oldItem, newItem)) continue;
                    changes.push({
                        container: containerId,
                        key,
                        value: newItem,
                        kind: "insert-container",
                        childContainerType: containerType,
                    });
                } else {
                    changes.push(
                        ...diffContainer(
                            doc,
                            oldStateObj[key],
                            newStateObj[key],
                            child.id,
                            childSchema,
                            inferOptions,
                            assigned,
                        ),
                    );
                }
            } else {
                if (valuesEqual(childSchema, oldItem, newItem, "reference-equality")) {
                    continue; 
                }

                // The type or value of the child has changed
                // Either the value has changed, or it was previously a container and now it's not,
                // or it was not a container and now it is
                changes.push(
                    containerType &&
                        isValueOfContainerType(containerType, newItem)
                        ? {
                              container: containerId,
                              key,
                              value: newItem,
                              kind: "insert-container",
                              childContainerType: containerType,
                          }
                        : {
                              container: containerId,
                              key,
                              value: applyEncode(childSchema, newItem),
                              kind: "insert",
                          },
                );
            }
        }
    }

    return changes;
}

function isEmptyMap(doc: LoroDoc, id: ContainerID): boolean {
    const map = doc.getContainerById(id);
    return map?.kind() === "Map" && (map as LoroMap).size === 0;
}
