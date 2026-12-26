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
        writeChange(doc, container, change);
    }
}

function writeChange(doc: LoroDoc, container: Container, change: Change) {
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
        case "restore":
            ensureMergeable(container as LoroMap, change.key, change.type);
            writeChanges(doc, change.changes);
            break;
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
        const container = ensureMergeable(map, key, stored.type);
        // Had `diffState` found this content, it would have planned to keep it.
        if (!isEmpty(container)) {
            throw new Error(`Unexpected content in ${container.id}`);
        }
        fill(container, stored);
    } else {
        const container = map.setContainer(key, createDetached(stored.type));
        fill(container, stored);
    }
}

function writeList(list: LoroList | LoroMovableList, change: ListChange) {
    for (const index of change.deletions) list.delete(index, 1);
    for (const { from, to } of change.moves) {
        (list as LoroMovableList).move(from, to);
    }
    for (const { index, stored } of change.insertions) {
        insertItem(list, index, stored);
    }
    for (const { index, stored } of change.replacements) {
        if (list.kind() === "List") {
            list.delete(index, 1);
            insertItem(list, index, stored);
            continue;
        }
        const movable = list as LoroMovableList;
        if (!stored.type) {
            movable.set(index, stored.value);
            continue;
        }
        const container = createDetached(stored.type);
        fill(movable.setContainer(index, container), stored);
    }
}

function insertItem(
    list: LoroList | LoroMovableList,
    index: number,
    stored: Stored,
) {
    if (!stored.type) {
        list.insert(index, stored.value);
        return;
    }
    const container = createDetached(stored.type);
    fill(list.insertContainer(index, container), stored);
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
            if (data) fill(node.data, data);
        }
    }
}

/** Fill a container that is empty. */
function fill(container: Container, content: Content) {
    switch (content.type) {
        case "Map":
            for (const [key, stored] of content.fields) {
                setField(container as LoroMap, key, stored);
            }
            break;
        case "List":
        case "MovableList":
            for (const [index, stored] of content.items.entries()) {
                insertItem(container as LoroList, index, stored);
            }
            break;
        case "Text":
            (container as LoroText).update(content.text);
            break;
        case "Tree": {
            const tree = container as LoroTree;
            const create = (nodes: typeof content.nodes, parent?: TreeID) => {
                for (const { data, children } of nodes) {
                    const node = tree.createNode(parent);
                    fill(node.data, data);
                    create(children, node.id);
                }
            };
            create(content.nodes);
        }
    }
}

function isEmpty(container: Container): boolean {
    switch (container.kind()) {
        case "Map":
            return (container as LoroMap).size === 0;
        case "Tree":
            return (container as LoroTree).roots().length === 0;
        default:
            return (container as LoroText | LoroList).length === 0;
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
