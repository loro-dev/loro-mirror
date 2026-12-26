import { longestIncreasingSubsequence } from "./list-plan.js";

export type TreeNodeInput = {
    id?: unknown;
    data?: unknown;
    children?: unknown;
};

/** An existing node by id, or the `create` step that makes the node. */
export type TreeNodeRef = string | TreeCreateStep;

export type TreeCreateStep = {
    type: "create";
    node: TreeNodeInput;
    parent: TreeNodeRef | undefined;
    index: number;
};

export type TreeStep =
    | TreeCreateStep
    | { type: "delete"; id: string }
    | {
          type: "move";
          id: string;
          parent: TreeNodeRef | undefined;
          index: number;
      };

export type TreePlan = {
    steps: TreeStep[];
    /** Nodes in both trees. */
    kept: { id: string; oldNode: TreeNodeInput; newNode: TreeNodeInput }[];
};

/** A node of the tree that the steps so far lead to. */
type SimNode = {
    /** Undefined for the root, which holds the top-level nodes. */
    ref: TreeNodeRef | undefined;
    input?: TreeNodeInput;
    parent?: SimNode;
    children: SimNode[];
};

/** A node of the new tree; `existing` is the old node it continues. */
type Target = {
    node: TreeNodeInput;
    existing: SimNode | undefined;
    children: Target[];
};

/**
 * Plan the steps that turn one tree into another, in the order to apply them.
 *
 * Every step is simulated, so its index and parent are right at the time it is
 * applied. `place` puts all children of a node in place before it descends into
 * them. Therefore, whenever it moves a node below `parent`:
 *
 * - `parent` and all its ancestors are already where they belong. The node is
 *   not one of them, so the move cannot create a cycle.
 * - The node still exists. A node is only deleted if no node that is kept is
 *   below it, which for some holds only after everything has been placed.
 */
export function planTree(
    oldNodes: readonly TreeNodeInput[],
    newNodes: readonly TreeNodeInput[],
): TreePlan {
    const steps: TreeStep[] = [];
    const kept: TreePlan["kept"] = [];
    const root: SimNode = { ref: undefined, children: [] };
    const oldById = new Map<string, SimNode>();

    const load = (nodes: readonly TreeNodeInput[], parent: SimNode) => {
        for (const input of nodes) {
            const id = input.id as string;
            const node: SimNode = { ref: id, input, parent, children: [] };
            parent.children.push(node);
            oldById.set(id, node);
            load(childrenOf(input), node);
        }
    };
    load(oldNodes, root);

    const targets = matchTreeNodes(
        newNodes,
        (id) => oldById.get(id),
        (node, existing, children: Target[]): Target => ({
            node,
            existing,
            children,
        }),
    );
    const wanted = new Set<SimNode>();
    const collect = (nodes: Target[]) => {
        for (const { node, existing, children } of nodes) {
            if (existing) {
                wanted.add(existing);
                kept.push({
                    id: existing.ref as string,
                    oldNode: existing.input as TreeNodeInput,
                    newNode: node,
                });
            }
            collect(children);
        }
    };
    collect(targets);

    // Deleting a node deletes everything below it, so spare the ones that
    // still have a wanted node below them until `place` has moved it away.
    const holdsWanted = new Set<SimNode>();
    for (const node of wanted) {
        let holder: SimNode | undefined = node;
        while (holder && !holdsWanted.has(holder)) {
            holdsWanted.add(holder);
            holder = holder.parent;
        }
    }
    const deleteAllExcept = (spared: Set<SimNode>, parent: SimNode) => {
        parent.children = parent.children.filter((node) => {
            if (spared.has(node)) {
                deleteAllExcept(spared, node);
                return true;
            }
            steps.push({ type: "delete", id: node.ref as string });
            return false;
        });
    };
    deleteAllExcept(holdsWanted, root);

    const place = (nodes: Target[], parent: SimNode) => {
        const siblings = parent.children;
        const settled = findSettled(nodes, parent);
        const placed: SimNode[] = [];
        // Position right after the child placed last. Nodes in front of it may
        // include some that do not belong here and are yet to be moved away.
        let index = 0;
        for (const { node, existing } of nodes) {
            let current: SimNode;
            if (existing && settled.has(existing)) {
                current = existing;
                while (siblings[index] !== current) index++;
            } else {
                if (existing) {
                    current = existing;
                    const from = (existing.parent as SimNode).children;
                    const fromIndex = from.indexOf(existing);
                    from.splice(fromIndex, 1);
                    if (from === siblings && fromIndex < index) index--;
                    steps.push({
                        type: "move",
                        id: existing.ref as string,
                        parent: parent.ref,
                        index,
                    });
                } else {
                    const step: TreeCreateStep = {
                        type: "create",
                        node,
                        parent: parent.ref,
                        index,
                    };
                    steps.push(step);
                    current = { ref: step, children: [] };
                    wanted.add(current);
                }
                current.parent = parent;
                siblings.splice(index, 0, current);
            }
            index++;
            placed.push(current);
        }
        nodes.forEach(({ children }, i) => {
            place(children, placed[i]);
        });
    };
    place(targets, root);

    deleteAllExcept(wanted, root);
    return { steps, kept };
}

/**
 * The most children of `parent` that can stay where they are while the others
 * are moved around them.
 */
function findSettled(nodes: Target[], parent: SimNode): Set<SimNode> {
    const candidates = nodes
        .map(({ existing }) => existing)
        .filter((node) => node?.parent === parent) as SimNode[];
    if (candidates.length === 0) return new Set();
    const positions = new Map(parent.children.map((node, i) => [node, i]));
    return new Set(
        longestIncreasingSubsequence(
            candidates.map((node) => positions.get(node) as number),
        ).map((i) => candidates[i]),
    );
}

/**
 * Map every node of a new tree together with the old node it continues: the
 * one with its id, for the first node in preorder that has this id. All others
 * are new nodes, whatever their id says, since ids are assigned by Loro.
 */
export function matchTreeNodes<Old, Result>(
    nodes: readonly TreeNodeInput[],
    getOld: (id: string) => Old | undefined,
    map: (
        node: TreeNodeInput,
        old: Old | undefined,
        children: Result[],
        index: number,
    ) => Result,
): Result[] {
    const used = new Set<string>();
    const walk = (level: readonly TreeNodeInput[]): Result[] =>
        level.map((node, index) => {
            let old: Old | undefined;
            if (typeof node.id === "string" && !used.has(node.id)) {
                old = getOld(node.id);
                if (old !== undefined) used.add(node.id);
            }
            return map(node, old, walk(childrenOf(node)), index);
        });
    return walk(nodes);
}

export function childrenOf(node: TreeNodeInput): readonly TreeNodeInput[] {
    return Array.isArray(node.children) ? node.children : [];
}

/** All nodes of a tree by their id. */
export function indexNodes(tree: unknown): Map<unknown, TreeNodeInput> {
    const byId = new Map<unknown, TreeNodeInput>();
    const collect = (nodes: readonly TreeNodeInput[]) => {
        for (const node of nodes) {
            byId.set(node.id, node);
            collect(childrenOf(node));
        }
    };
    if (Array.isArray(tree)) collect(tree as TreeNodeInput[]);
    return byId;
}
