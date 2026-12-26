import type { ContainerID } from "loro-crdt";
import { CID_KEY } from "../constants.js";
import { defineCidProperty, getOwn, isReservedKey } from "./utils.js";

/** A path as Loro gives it. A tree node is given by its id and stands for its data. */
export type DocPath = readonly (string | number)[];

type Obj = Record<string | number, unknown>;
export type StateNode = { id: string; data: Obj; children: StateNode[] };

/**
 * Derives a new state from an old one, addressed by paths of the doc. Only objects on
 * the way to what changes are copied, once each, and nothing of the old state is
 * modified.
 */
export class StateEditor<T extends object> {
    /**
     * Objects that were made here, and so may be modified. If an object is, then so
     * is everything that contains it.
     */
    private readonly owned = new WeakSet<object>();
    /** The tree nodes that are owned, by the nodes at the top of their tree. */
    private readonly ownedNodes = new WeakMap<object, Map<string, StateNode>>();

    constructor(private root: T) {}

    get state(): T {
        return this.root;
    }

    /** What is at `path` now, or undefined. */
    get(path: DocPath): unknown {
        let value: unknown = this.root;
        for (const key of path) {
            value = isNodeId(key, value)
                ? findNode(value as StateNode[], key)?.at(-1)?.data
                : getOwn(value, key);
        }
        return value;
    }

    /** The object at `path`, which may be modified. Undefined if there is none. */
    edit(path: DocPath): object | undefined {
        let object: object = this.own(this.root, (copy) => {
            this.root = copy;
        });
        for (const key of path) {
            if (isNodeId(key, object)) {
                const node = this.editNode(object as StateNode[], key);
                if (!node) return undefined;
                object = node.data;
                continue;
            }
            const parent = object as Obj;
            const child = getOwn(parent, key);
            if (!child || typeof child !== "object") return undefined;
            object = this.own(child, (copy) => {
                parent[key] = copy;
            });
        }
        return object;
    }

    /** Set what is at `path`, unless there is nothing that could contain it. */
    set(path: DocPath, value: unknown): void {
        const key = path[path.length - 1];
        const parent = this.edit(path.slice(0, -1));
        if (!parent || key === undefined || isReservedKey(key)) return;
        const fits = Array.isArray(parent)
            ? typeof key === "number" && key < parent.length
            : typeof key === "string";
        if (fits) (parent as Obj)[key] = value;
    }

    /** Take over an object that was made for the new state. */
    adopt<O extends object>(object: O): O {
        this.owned.add(object);
        return object;
    }

    /** Take over a new node of the tree `nodes`, which must have been edited. */
    adoptNode(nodes: StateNode[], node: StateNode): StateNode {
        this.adopt(node.data);
        this.adopt(node.children);
        this.nodesOf(nodes).set(node.id, node);
        return this.adopt(node);
    }

    /** A node anywhere in the tree `nodes`, which must have been edited. */
    editNode(nodes: StateNode[], id: string): StateNode | undefined {
        const ownedNodes = this.nodesOf(nodes);
        const known = ownedNodes.get(id);
        if (known) return known;
        let siblings = nodes;
        let node: StateNode | undefined;
        for (const found of findNode(nodes, id) ?? []) {
            const list = siblings;
            const index = list.indexOf(found);
            const current = this.own(found, (copy) => {
                list[index] = copy;
            });
            this.own(current.data ?? {}, (copy) => {
                current.data = copy;
            });
            siblings = this.own(current.children, (copy) => {
                current.children = copy;
            });
            ownedNodes.set(found.id, current);
            node = current;
        }
        return node;
    }

    private nodesOf(nodes: StateNode[]): Map<string, StateNode> {
        let known = this.ownedNodes.get(nodes);
        if (!known) this.ownedNodes.set(nodes, (known = new Map()));
        return known;
    }

    private own<O extends object>(object: O, replace: (copy: O) => void): O {
        if (this.owned.has(object)) return object;
        const copy = this.adopt(shallowCopy(object));
        replace(copy);
        return copy;
    }
}

function shallowCopy<O extends object>(object: O): O {
    if (Array.isArray(object)) return object.slice() as unknown as O;
    const copy = { ...object };
    const cid = (object as { [CID_KEY]?: ContainerID })[CID_KEY];
    if (cid) defineCidProperty(copy, cid);
    return copy;
}

/** Only trees are arrays and yet have strings in a path. */
function isNodeId(key: string | number, parent: unknown): key is string {
    return Array.isArray(parent) && typeof key === "string";
}

/** The nodes from the top of the tree down to the one with this id. */
function findNode(
    nodes: readonly StateNode[],
    id: string,
): StateNode[] | undefined {
    for (const node of nodes) {
        // An event of a root with the same name may lead to a list instead.
        if (!Array.isArray(node?.children)) continue;
        if (node.id === id) return [node];
        const below = findNode(node.children, id);
        if (below) return [node, ...below];
    }
    return undefined;
}
