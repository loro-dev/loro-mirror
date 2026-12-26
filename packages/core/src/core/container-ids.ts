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
import { isLoroTreeSchema, type SchemaType } from "../schema/index.js";
import { getChildSchema } from "../schema/resolver.js";
import { getMissingFields } from "./missing-fields.js";
import { childrenOf, matchTreeNodes, type TreeNodeInput } from "./tree-plan.js";
import {
    containerIdToContainerType,
    copyPlain,
    defineCidProperty,
    getOwn,
    isObject,
} from "./utils.js";

/**
 * Return `next`, a state whose values the doc already contains, with the
 * `$cid` of every map and the id of every tree node set to what they are in the
 * doc. `previous` is the state before the change, whose ids must be right. Fields
 * that maps in `next` lack get their defaults, as when reading the doc.
 *
 * The caller of `setState` decides where objects come from: an object may be
 * new, frozen, used twice, or come from elsewhere in the state and carry the id
 * of another container. So this looks up ids by position, not by history.
 *
 * Neither the objects of the caller nor those of an earlier state are modified
 * or shared: every map without the right id is copied, and so is every list and
 * tree node that is not in `previous`.
 */
export function bindContainerIds<T>(
    doc: LoroDoc,
    previous: T,
    next: T,
    schema: SchemaType | undefined,
): T {
    if (next === previous || !isObject(next)) return next;
    const old = isObject(previous) ? previous : {};
    const rootIds: Record<string, ContainerID> = doc.getShallowValue();
    return bindFields(next, old, schema, (key) => {
        const id = getOwn(rootIds, key) as ContainerID | undefined;
        return id && doc.getContainerById(id);
    }) as T;

    function bind(
        container: Container,
        value: unknown,
        old: unknown,
        schema: SchemaType | undefined,
    ): unknown {
        switch (container.kind()) {
            case "Map":
                return bindMap(container.id, value, old, schema);
            case "List":
            case "MovableList":
                return bindList(
                    container as LoroList | LoroMovableList,
                    value,
                    old,
                    schema,
                );
            case "Tree":
                return bindTree(container as LoroTree, value, old, schema);
            default:
                return value;
        }
    }

    /** `old` may only be passed if it is the value of the same container. */
    function bindFields(
        value: Record<string, unknown>,
        old: Record<string, unknown> | undefined,
        schema: SchemaType | undefined,
        getChild: (key: string) => unknown,
    ): Record<string, unknown> {
        const changed = new Map<string, unknown>();
        for (const key of Object.keys(value)) {
            const child = value[key];
            if (!child || typeof child !== "object") continue;
            if (old && child === getOwn(old, key)) continue;
            const childSchema = getChildSchema(schema, key);
            if (childSchema?.type === "ignore") continue;
            const container = getChild(key);
            if (!isContainer(container)) continue;
            const bound = bind(container, child, getOwn(old, key), childSchema);
            if (bound !== child) changed.set(key, bound);
        }
        if (changed.size === 0) return value;
        const result = copyWithoutCid(value);
        for (const [key, child] of changed) result[key] = child;
        return result;
    }

    function bindMap(
        id: ContainerID,
        value: unknown,
        old: unknown,
        schema: SchemaType | undefined,
    ): unknown {
        if (!isObject(value)) return value;
        const known = isObject(old) && old[CID_KEY] === id ? old : undefined;
        if (value === known) return value;
        // Most maps hold no containers, so do not get the map up front.
        let map: LoroMap | undefined;
        const bound = bindFields(value, known, schema, (key) => {
            map ??= doc.getContainerById(id) as LoroMap | undefined;
            return map?.get(key);
        });
        const missing = getMissingFields(bound, schema);
        if (bound[CID_KEY] === id && !missing) return bound;
        const result = { ...copyWithoutCid(bound), ...missing };
        defineCidProperty(result, id);
        return result;
    }

    function bindList(
        list: LoroList | LoroMovableList,
        value: unknown,
        old: unknown,
        schema: SchemaType | undefined,
    ): unknown {
        if (!Array.isArray(value)) return value;
        const itemSchema = getChildSchema(schema);
        const result: unknown[] = [...value];
        if (itemSchema?.type === "ignore") return result;
        const [start, end] = findChangedRange(value, old);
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
        const known = new Set(Array.isArray(old) ? old : []);
        for (let i = start; i < end; i++) {
            const item: unknown = value[i];
            if (!isBindable(item)) continue;
            const id = idAt(i);
            if (typeof id !== "string" || !isContainerId(id)) continue;
            // An object of the old state with the right id is right as a whole.
            if (cidOf(item) === id && known.has(item)) continue;
            let bound: unknown;
            if (containerIdToContainerType(id) === "Map") {
                bound = bindMap(id, item, undefined, itemSchema);
            } else {
                const container = doc.getContainerById(id);
                if (!container) continue;
                bound = bind(container, item, undefined, itemSchema);
            }
            result[i] = bound;
        }
        return result;
    }

    function bindTree(
        tree: LoroTree,
        value: unknown,
        old: unknown,
        schema: SchemaType | undefined,
    ): unknown {
        if (!Array.isArray(value)) return value;
        const oldById = new Map<string, TreeNodeInput>();
        const collect = (nodes: readonly TreeNodeInput[]) => {
            for (const node of nodes) {
                oldById.set(node.id as string, node);
                collect(childrenOf(node));
            }
        };
        if (Array.isArray(old)) collect(old as TreeNodeInput[]);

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
                const data = bindNodeData(id, node.data, oldNode?.data, schema);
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

    function bindNodeData(
        id: TreeID,
        data: unknown,
        old: unknown,
        schema: SchemaType | undefined,
    ): unknown {
        // Without a schema, node data does not carry a `$cid`.
        if (old !== undefined && data === old) return data;
        if (!isLoroTreeSchema(schema)) return copyPlain(data ?? {});
        return bindMap(treeNodeDataId(id), data ?? {}, old, schema.nodeSchema);
    }
}

/**
 * The part of a list, from start to end, that may be in other containers than
 * before. Items that stay in front of or behind all changes keep theirs: list
 * diffs only delete and insert between them. The exception is an item behind the
 * changes that is also used within them, as either use may get its container.
 */
function findChangedRange(
    items: readonly unknown[],
    old: unknown,
): [start: number, end: number] {
    if (!Array.isArray(old)) return [0, items.length];
    let start = 0;
    let end = items.length;
    let oldEnd = old.length;
    while (start < end && start < oldEnd && items[start] === old[start]) {
        start++;
    }
    while (
        end > start &&
        oldEnd > start &&
        items[end - 1] === old[oldEnd - 1]
    ) {
        end--;
        oldEnd--;
    }
    if (start === end) return [start, end];
    const changed = new Set<unknown>();
    for (let i = start; i < end; i++) changed.add(cidOf(items[i]));
    changed.delete(undefined);
    if (changed.size === 0) return [start, end];
    for (let i = end; i < items.length; i++) {
        if (changed.has(cidOf(items[i]))) return [start, items.length];
    }
    return [start, end];
}

function isBindable(item: unknown): boolean {
    return !!item && typeof item === "object";
}

function cidOf(item: unknown): unknown {
    return isObject(item) ? item[CID_KEY] : undefined;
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
