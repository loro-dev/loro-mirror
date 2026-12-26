import {
    type Container,
    type ContainerID,
    isContainer,
    isContainerId,
    type LoroDoc,
    type LoroList,
    type LoroMap,
    type LoroMovableList,
    type LoroTree,
    type TreeID,
} from "loro-crdt";
import { CID_KEY } from "../constants.js";
import type { Change } from "./changes.js";
import { findChangedRange, getItemSet } from "./list-plan.js";
import { getRootType, type Slot } from "./slot.js";
import {
    childrenOf,
    indexNodes,
    matchTreeNodes,
    type TreeNodeInput,
} from "./tree-plan.js";
import {
    containerIdToContainerType,
    defineCidProperty,
    getCid,
    getOwn,
    getRootContainerByType,
    isObject,
} from "./utils.js";

/**
 * Return `next`, a state whose values the doc already contains, with the
 * `$cid` of every map and the id of every tree node set to what they are in the
 * doc. `previous` is the state before the change, whose ids must be right. Fields
 * that maps in `next` lack get their defaults, as when reading the doc, and those
 * that are undefined are removed.
 *
 * The caller of `setState` decides where objects come from: an object may be
 * new, frozen, used twice, or come from elsewhere in the state and carry the id
 * of another container. So this looks up ids by position, not by history.
 *
 * `changes` are those that were written. What the previous state shows where a container was
 * created was a default, or in another container, so nothing in it has the right id.
 *
 * Neither the objects of the caller nor those of an earlier state are modified
 * or shared: every map without the right id is copied, and so is every list and
 * tree node that is not in `previous`.
 */
export function bindContainerIds<T>(
    doc: LoroDoc,
    previous: T,
    next: T,
    root: Slot,
    changes: readonly Change[] = [],
): T {
    if (next === previous || !isObject(next)) return next;
    const old = isObject(previous) ? previous : {};
    const created = new Map<ContainerID, Set<string>>();
    for (const change of changes) {
        const isCreated =
            change.kind === "restore" ||
            (change.kind === "set" && change.stored.type);
        if (!isCreated) continue;
        const keys = created.get(change.container) ?? new Set();
        created.set(change.container, keys.add(change.key));
    }
    return bindFields(next, old, root, undefined, (key) => {
        const type = getRootType(doc, key, getOwn(next, key), root.child(key));
        return type && getRootContainerByType(doc, key, type);
    }) as T;

    function bind(
        container: Container,
        value: unknown,
        old: unknown,
        slot: Slot,
    ): unknown {
        switch (container.kind()) {
            case "Map":
                return bindMap(container.id, value, old, slot);
            case "List":
            case "MovableList":
                return bindList(
                    container as LoroList | LoroMovableList,
                    value,
                    old,
                    slot,
                );
            case "Tree":
                return bindTree(container as LoroTree, value, old, slot);
            default:
                return value;
        }
    }

    /**
     * Returns `value` itself if nothing about it has to change, else a copy
     * without `$cid`. `old` may only be passed if it is the value of the same
     * container.
     */
    function bindFields(
        value: Record<string, unknown>,
        old: Record<string, unknown> | undefined,
        slot: Slot,
        createdKeys: ReadonlySet<string> | undefined,
        getChild: (key: string) => unknown,
    ): Record<string, unknown> {
        let result: Record<string, unknown> | undefined;
        for (const key of Object.keys(value)) {
            const child = value[key];
            if (child === undefined) {
                delete (result ??= copyWithoutCid(value))[key];
                continue;
            }
            if (!child || typeof child !== "object") continue;
            const oldChild = createdKeys?.has(key)
                ? undefined
                : getOwn(old, key);
            if (child === oldChild) continue;
            const childSlot = slot.child(key);
            if (childSlot.isOpaque) continue;
            let bound: unknown;
            if (child instanceof Uint8Array) {
                bound = new Uint8Array(child);
            } else if (Array.isArray(child) && !child.some(isBindable)) {
                // Nothing in it has an id, so do not look for its container.
                bound = [...(child as unknown[])];
            } else {
                const container = getChild(key);
                if (container === undefined) {
                    // Nothing was stored, so this is what a new reader sees.
                    const shown = slot.getDefault(key);
                    if (!isObject(shown)) bound = toPlain(child);
                    else {
                        bound = childSlot.hasIgnored
                            ? withIgnored(shown, child, childSlot)
                            : shown;
                    }
                } else if (!isContainer(container)) bound = toPlain(child);
                else bound = bind(container, child, oldChild, childSlot);
            }
            if (bound === child) continue;
            (result ??= copyWithoutCid(value))[key] = bound;
        }
        return result ?? value;
    }

    function bindMap(
        id: ContainerID,
        value: unknown,
        old: unknown,
        slot: Slot,
    ): unknown {
        if (!isObject(value)) return value;
        const known = isObject(old) && getCid(old) === id ? old : undefined;
        if (value === known) return value;
        // Most maps hold no containers, so do not get the map up front.
        let map: LoroMap | undefined;
        const bound = bindFields(value, known, slot, created.get(id), (key) => {
            map ??= doc.getContainerById(id) as LoroMap | undefined;
            return map?.get(key);
        });
        const isComplete =
            hasLockedCid(bound, id) && !slot.lacksDefaults(bound);
        if (isComplete) return bound;
        const result = bound === value ? copyWithoutCid(value) : bound;
        slot.addDefaults(result);
        defineCidProperty(result, id);
        return result;
    }

    function bindList(
        list: LoroList | LoroMovableList,
        value: unknown,
        old: unknown,
        slot: Slot,
    ): unknown {
        if (!Array.isArray(value)) return value;
        const itemSlot = slot.child();
        const result: unknown[] = [...value];
        // A string that an item is stored as may look like the id of a container.
        if (itemSlot.isOpaque) return result;
        const oldItems: unknown[] = Array.isArray(old) ? old : [];
        const { start, newEnd: end } = findChangedRange(oldItems, value);
        if (!value.slice(start, end).some(isBindable)) return result;

        // Reading all ids at once is much faster than one by one, but still
        // slow for a long list in which little changed.
        const allIds: unknown[] | undefined =
            end - start > 16 ? list.getShallowValue() : undefined;
        const idAt = (i: number) => {
            if (allIds) return allIds[i];
            const item = list.get(i);
            return isContainer(item) ? item.id : undefined;
        };
        const known = getItemSet(oldItems);
        for (let i = start; i < end; i++) {
            const item: unknown = value[i];
            if (!isBindable(item)) continue;
            if (item instanceof Uint8Array) {
                result[i] = new Uint8Array(item);
                continue;
            }
            const id = idAt(i);
            if (typeof id !== "string" || !isContainerId(id)) {
                result[i] = toPlain(item, known.has(item));
                continue;
            }
            // An object of the old state with the right id is right as a whole.
            if (getCid(item) === id && known.has(item)) continue;
            let bound: unknown;
            if (containerIdToContainerType(id) === "Map") {
                bound = bindMap(id, item, undefined, itemSlot);
            } else {
                const container = doc.getContainerById(id);
                if (!container) continue;
                bound = bind(container, item, undefined, itemSlot);
            }
            result[i] = bound;
        }
        return result;
    }

    function bindTree(
        tree: LoroTree,
        value: unknown,
        old: unknown,
        slot: Slot,
    ): unknown {
        if (!Array.isArray(value)) return value;
        const oldById = indexNodes(old);

        // Same matching as the planner uses, so `isNew` is true for exactly
        // the nodes that were created.
        type Matched = {
            node: TreeNodeInput;
            old: TreeNodeInput | undefined;
            children: Matched[];
        };
        const matched = matchTreeNodes(
            value as TreeNodeInput[],
            (id) => oldById.get(id),
            (node, oldNode, children: Matched[]): Matched => ({
                node,
                old: oldNode,
                children,
            }),
        );

        const bindLevel = (level: Matched[], parent?: TreeID): unknown[] => {
            const isNew = level.some((entry) => !entry.old);
            const nodes = !isNew
                ? []
                : parent
                  ? (tree.getNodeByID(parent)?.children() ?? [])
                  : tree.roots();
            return level.map(({ node, old: oldNode, children }, i) => {
                const id = (oldNode ? node.id : nodes[i]?.id) as
                    | TreeID
                    | undefined;
                if (!id) return node;
                const boundChildren = bindLevel(children, id);
                const data = bindMap(
                    treeNodeDataId(id),
                    node.data ?? {},
                    oldNode?.data,
                    slot.child(),
                );
                const isUnchanged =
                    node === oldNode &&
                    data === node.data &&
                    boundChildren.every(
                        (child, j) => child === childrenOf(node)[j],
                    );
                if (isUnchanged) return node;
                return { ...node, id, data, children: boundChildren };
            });
        };
        return bindLevel(matched);
    }
}

/** A default map with the Ignore values of `value`, which may have been given to it. */
function withIgnored(
    shown: Record<string, unknown>,
    value: unknown,
    slot: Slot,
): Record<string, unknown> {
    const result = { ...shown };
    for (const key of isObject(value) ? Object.keys(value) : []) {
        const child = getOwn(value, key);
        const before = getOwn(shown, key);
        const childSlot = slot.child(key);
        if (childSlot.isIgnored) result[key] = child;
        else if (childSlot.hasIgnored && isObject(before)) {
            result[key] = withIgnored(before, child, childSlot);
        }
    }
    return result;
}

/**
 * A copy of `value` for where the doc has a plain value. Its maps are in no container there, so
 * an id they brought from elsewhere would make later edits go there. If `isFromState`, this
 * returns `value` itself if it has no such id.
 */
function toPlain(value: unknown, isFromState = false): unknown {
    if (value instanceof Uint8Array) {
        return isFromState ? value : new Uint8Array(value);
    }
    const isList = Array.isArray(value);
    if (!isList && !isObject(value)) return value;
    let isChanged = !isFromState || !!getCid(value);
    const entries = Object.entries(value).map(([key, before]) => {
        const child = toPlain(before, isFromState);
        isChanged ||= child !== before;
        return [key, child] as const;
    });
    if (!isChanged) return value;
    if (isList) return entries.map(([, child]) => child);
    // The id of a container is not enumerable. A `$cid` that is belongs to the value.
    return Object.fromEntries(entries);
}

function isBindable(item: unknown): boolean {
    return !!item && typeof item === "object";
}

/**
 * Whether `map` has this id the way `defineCidProperty` sets it. If not, it was copied
 * by the caller or by Immer, and its `$cid` could be modified.
 */
function hasLockedCid(map: Record<string, unknown>, id: ContainerID): boolean {
    const descriptor = Object.getOwnPropertyDescriptor(map, CID_KEY);
    return descriptor?.value === id && !descriptor.configurable;
}

/** Id of the map that holds the data of a tree node. */
export function treeNodeDataId(id: TreeID): ContainerID {
    return `cid:${id}:Map`;
}

function copyWithoutCid(
    value: Record<string, unknown>,
): Record<string, unknown> {
    const copy = { ...value };
    // Only present if the caller passed an enumerable `$cid` of their own.
    delete copy[CID_KEY];
    return copy;
}
