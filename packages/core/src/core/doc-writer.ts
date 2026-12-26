import {
    type Container,
    type ContainerID,
    type ContainerType,
    isContainer,
    type LoroDoc,
    LoroList,
    LoroMap,
    LoroMovableList,
    LoroText,
    LoroTree,
    type TreeID,
} from "loro-crdt";
import type { Change, ListChange, TreeChange } from "./changes.js";
import { planList } from "./list-plan.js";
import type { Content, Stored } from "./slot.js";
import type { TreeCreateStep, TreeNodeRef } from "./tree-plan.js";

/** Apply changes to the doc, in order. Only call this in `DocTransaction.write`. */
export function writeChanges(doc: LoroDoc, changes: readonly Change[]): void {
    let container: Container | undefined;
    let id: ContainerID | undefined;
    for (const change of changes) {
        // Changes of the same container follow each other.
        if (change.container !== id) {
            id = change.container;
            container = doc.getContainerById(id);
        }
        if (!container) throw new Error(`Container not found: ${id}`);
        writeChange(container, change);
    }
}

function writeChange(container: Container, change: Change) {
    switch (change.kind) {
        case "set":
            setField(container as LoroMap, change.key, change.stored);
            break;
        case "delete": {
            // The state may show a default for a missing key.
            const map = container as LoroMap;
            if (map.get(change.key) !== undefined) map.delete(change.key);
            break;
        }
        case "list":
            writeList(container as LoroList | LoroMovableList, change);
            break;
        case "text":
            (container as LoroText).update(change.text);
            break;
        case "tree":
            writeTree(container as LoroTree, change);
    }
}

function setField(map: LoroMap, key: string, stored: Stored) {
    if (!stored.type) {
        map.set(key, stored.value);
    } else if (stored.isMergeable) {
        // This has its old content if it is created again.
        fill(ensureMergeable(map, key, stored.type), stored, false);
    } else {
        fill(map.setContainer(key, createDetached(stored.type)), stored, true);
    }
}

type ListSteps = Omit<ListChange, "kind" | "container">;

function writeList(list: LoroList | LoroMovableList, change: ListSteps) {
    for (const index of change.deletions) list.delete(index, 1);
    for (const { from, to } of change.moves) {
        (list as LoroMovableList).move(from, to);
    }
    const insert = (index: number, stored: Stored) => {
        if (!stored.type) {
            list.insert(index, stored.value);
            return;
        }
        const container = createDetached(stored.type);
        fill(list.insertContainer(index, container), stored, true);
    };
    for (const { index, stored } of change.insertions) insert(index, stored);
    for (const { index, stored } of change.replacements) {
        if (list.kind() === "List") {
            list.delete(index, 1);
            insert(index, stored);
            continue;
        }
        const movable = list as LoroMovableList;
        if (!stored.type) {
            movable.set(index, stored.value);
            continue;
        }
        const container = createDetached(stored.type);
        fill(movable.setContainer(index, container), stored, true);
    }
}

function writeTree(tree: LoroTree, { steps, newData }: TreeChange) {
    // Loro assigns the id of a new node when it is created.
    const idByStep = new Map<TreeCreateStep, TreeID>();
    const resolve = (ref: TreeNodeRef | undefined): TreeID | undefined => {
        if (typeof ref !== "object") return ref as TreeID | undefined;
        const id = idByStep.get(ref);
        if (!id) throw new Error("A tree node was planned before its parent");
        return id;
    };
    for (const step of steps) {
        if (step.type === "delete") {
            tree.delete(step.id as TreeID);
        } else if (step.type === "move") {
            tree.move(step.id as TreeID, resolve(step.parent), step.index);
        } else {
            const node = tree.createNode(resolve(step.parent), step.index);
            idByStep.set(step, node.id);
            const data = newData.get(step);
            if (data) fill(node.data, data, true);
        }
    }
}

/** Make a container that has just been put in its place contain this and nothing else. */
function fill(container: Container, content: Content, isNew: boolean) {
    switch (content.type) {
        case "Map": {
            const map = container as LoroMap;
            const { fields } = content;
            for (const key of isNew ? [] : map.keys()) {
                if (!fields.has(key)) map.delete(key);
            }
            for (const [key, stored] of fields) setField(map, key, stored);
            break;
        }
        case "List":
        case "MovableList": {
            const list = container as LoroList;
            const { items } = content;
            // Keep what is the same, so that peers who do this too do not repeat it.
            const plan = planList(
                isNew ? [] : list.toArray(),
                items.map((item) => (item.type ? item : item.value)),
                { canMove: false },
            );
            const store = (index: number) => ({ index, stored: items[index] });
            writeList(list, {
                deletions: plan.deletions,
                moves: plan.moves,
                insertions: plan.insertions.map((x) => store(x.newIndex)),
                replacements: plan.updates.map((x) => store(x.newIndex)),
            });
            break;
        }
        case "Text":
            (container as LoroText).update(content.text);
            break;
        case "Tree": {
            const tree = container as LoroTree;
            for (const node of isNew ? [] : tree.roots()) tree.delete(node.id);
            const create = (nodes: typeof content.nodes, parent?: TreeID) => {
                for (const { data, children } of nodes) {
                    const node = tree.createNode(parent);
                    fill(node.data, data, true);
                    create(children, node.id);
                }
            };
            create(content.nodes);
        }
    }
}

function createDetached(type: ContainerType): Container {
    switch (type) {
        case "Map":
            return new LoroMap();
        case "List":
            return new LoroList();
        case "MovableList":
            return new LoroMovableList();
        case "Text":
            return new LoroText();
        case "Tree":
            return new LoroTree();
        default:
            throw new Error(`Cannot create a container of type ${type}`);
    }
}

/** Get the container that all peers share for this key and type. */
function ensureMergeable(
    map: LoroMap,
    key: string,
    type: ContainerType,
): Container {
    const existing = map.get(key);
    if (isContainer(existing) && existing.kind() === type) return existing;
    if (existing !== undefined) map.delete(key);
    switch (type) {
        case "Map":
            return map.ensureMergeableMap(key);
        case "List":
            return map.ensureMergeableList(key);
        case "MovableList":
            return map.ensureMergeableMovableList(key);
        case "Text":
            return map.ensureMergeableText(key);
        case "Tree":
            return map.ensureMergeableTree(key);
        default:
            throw new Error(`Cannot create a container of type ${type}`);
    }
}
