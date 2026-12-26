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
import { diffContents } from "./diff.js";
import type { Slot, Stored } from "./slot.js";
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
            setField(doc, container as LoroMap, change.key, change.stored);
            break;
        case "delete": {
            // The state may show a default for a missing key.
            const map = container as LoroMap;
            if (map.get(change.key) !== undefined) map.delete(change.key);
            break;
        }
        case "list":
            writeList(doc, container as LoroList | LoroMovableList, change);
            break;
        case "text":
            (container as LoroText).update(change.text);
            break;
        case "tree":
            writeTree(doc, container as LoroTree, change);
    }
}

function setField(doc: LoroDoc, map: LoroMap, key: string, stored: Stored) {
    if (!stored.type) {
        map.set(key, stored.value);
    } else if (stored.slot.isMergeable) {
        const container = ensureMergeable(map, key, stored.type);
        fill(doc, container, stored.value, stored.slot, false);
    } else {
        const container = map.setContainer(key, createDetached(stored.type));
        fill(doc, container, stored.value, stored.slot, true);
    }
}

function writeList(
    doc: LoroDoc,
    list: LoroList | LoroMovableList,
    change: ListChange,
) {
    for (const index of change.deletions) list.delete(index, 1);
    for (const { from, to } of change.moves) {
        (list as LoroMovableList).move(from, to);
    }
    const insert = (index: number, stored: Stored) => {
        if (!stored.type) {
            list.insert(index, stored.value);
            return;
        }
        const container = list.insertContainer(
            index,
            createDetached(stored.type),
        );
        fill(doc, container, stored.value, stored.slot, true);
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
        const container = movable.setContainer(
            index,
            createDetached(stored.type),
        );
        fill(doc, container, stored.value, stored.slot, true);
    }
}

function writeTree(doc: LoroDoc, tree: LoroTree, change: TreeChange) {
    // Loro assigns the id of a new node when it is created.
    const idByStep = new Map<TreeCreateStep, TreeID>();
    const resolve = (ref: TreeNodeRef | undefined): TreeID | undefined => {
        if (typeof ref !== "object") return ref as TreeID | undefined;
        const id = idByStep.get(ref);
        if (!id) throw new Error("A tree node was planned before its parent");
        return id;
    };
    for (const step of change.steps) {
        if (step.type === "delete") {
            tree.delete(step.id as TreeID);
        } else if (step.type === "move") {
            tree.move(step.id as TreeID, resolve(step.parent), step.index);
        } else {
            const node = tree.createNode(resolve(step.parent), step.index);
            idByStep.set(step, node.id);
            const data = step.node.data ?? {};
            fill(doc, node.data, data, change.dataSlot, true);
        }
    }
}

/** Make a container that has just been put in its place contain `value`. */
function fill(
    doc: LoroDoc,
    container: Container,
    value: unknown,
    slot: Slot,
    isNew: boolean,
) {
    const id = container.id;
    for (const change of diffContents(doc, container, value, slot, isNew)) {
        if (change.container === id) writeChange(doc, container, change);
        else writeChanges(doc, [change]);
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
