import {
    type Container,
    type ContainerID,
    isContainer,
    type LoroDoc,
    type LoroList,
    type LoroMap,
    type LoroMovableList,
    type TreeID,
} from "loro-crdt";
import { CID_KEY } from "../constants.js";
import type { Change, ListChange } from "./changes.js";
import { treeNodeDataId } from "./container-ids.js";
import { readContainer } from "./doc-reader.js";
import type { DraftUsage } from "./draft.js";
import { planList } from "./list-plan.js";
import { canHold, getRootType, type Slot } from "./slot.js";
import { planTree, type TreeNodeInput } from "./tree-plan.js";
import {
    deepEqual,
    getCid,
    getOwn,
    getRootContainerByType,
    hasTransform,
    isObject,
} from "./utils.js";

type MapValue = Record<string, unknown>;

/**
 * Find the changes that make the doc contain `next`, given that it contains `old`.
 * `updated` tells what an updater did with the draft of `old`, if there was one.
 */
export function diffState(
    doc: LoroDoc,
    old: object,
    next: object,
    root: Slot,
    updated?: DraftUsage,
): Change[] {
    const differ = new Differ(doc, updated);
    differ.diffRoots(old as MapValue, next as MapValue, root);
    return differ.changes;
}

/**
 * Find the changes that make `container` contain `value`. Pass `isNew` if it was just
 * created and so is empty. A mergeable container is not: it has its old content if it
 * is created again.
 */
export function diffContents(
    doc: LoroDoc,
    container: Container,
    value: unknown,
    slot: Slot,
    isNew: boolean,
): Change[] {
    const differ = new Differ(doc);
    differ.diffContents(container, value, slot, isNew);
    return differ.changes;
}

class Differ {
    readonly changes: Change[] = [];

    constructor(
        private readonly doc: LoroDoc,
        private readonly updated?: DraftUsage,
    ) {}

    /** Roots cannot be deleted, so one that `next` lacks is left alone. */
    diffRoots(old: MapValue, next: MapValue, root: Slot) {
        for (const key of Object.keys(next)) {
            const value = next[key];
            if (value === undefined || value === old[key]) continue;
            if (root.isOutsideDoc(key)) continue;
            const slot = root.child(key);
            const type = getRootType(this.doc, key, value, slot);
            if (!type || !canHold(type, value)) {
                const isContent = Array.isArray(value) || isObject(value);
                throw new Error(
                    isContent || type
                        ? `Cannot store this value in "${key}", which is a ${type} in the LoroDoc.`
                        : `Cannot store a ${typeof value} in "${key}": the root of a LoroDoc only holds containers. ` +
                          `Put it in a map, such as "meta".`,
                );
            }
            const container = getRootContainerByType(this.doc, key, type);
            if (!this.diffInside(container, getOwn(old, key), value, slot)) {
                this.diffContents(container, value, slot, false);
            }
        }
    }

    diffContents(
        container: Container,
        value: unknown,
        slot: Slot,
        isNew: boolean,
    ) {
        const current = isNew
            ? EMPTY[container.kind() as keyof typeof EMPTY]
            : readContainer(container, slot, { addDefaults: false });
        this.diffInside(container, current, value, slot);
    }

    /**
     * Compare the values of an entry of a map or list. Returns false if the entry has to
     * be replaced. Looking up its container is slow, so do that last.
     */
    private diffEntry(
        old: unknown,
        next: unknown,
        slot: Slot,
        getContainer: () => unknown,
    ): boolean {
        if (old === next) return true;
        const isEqual = slot.isEqual(old, next);
        // Equal maps may still differ in what the doc has of them.
        if (isEqual && !slot.hasMaps) return true;
        const isInside =
            mayBeInContainer(old) &&
            mayBeInContainer(next) &&
            this.diffInside(getContainer(), old, next, slot);
        return isInside || isEqual;
    }

    /**
     * Turn `old` into `next` within the container that holds it. Returns false if
     * there is none, or if it cannot hold both, so that it has to be replaced.
     */
    private diffInside(
        container: unknown,
        old: unknown,
        next: unknown,
        slot: Slot,
    ): boolean {
        if (!isContainer(container) || slot.isIgnored) return false;
        const type = container.kind();
        if (!canHold(type, old) || !canHold(type, next)) return false;
        const { id } = container;
        switch (type) {
            case "Map":
                this.diffMap(id, old as MapValue, next as MapValue, slot);
                break;
            case "List":
            case "MovableList":
                this.diffList(
                    container as LoroList | LoroMovableList,
                    old as unknown[],
                    next as unknown[],
                    slot,
                );
                break;
            case "Tree":
                this.diffTree(
                    id,
                    old as TreeNodeInput[],
                    next as TreeNodeInput[],
                    slot,
                );
                break;
            case "Text":
                if (old !== next) {
                    const text = next as string;
                    this.changes.push({ kind: "text", container: id, text });
                }
        }
        return true;
    }

    private diffMap(
        id: ContainerID,
        old: MapValue,
        next: MapValue,
        slot: Slot,
    ) {
        if (old === next) return;
        const isInDoc = this.getFieldFilter(id, old, next, slot);
        const isKept = (key: string) =>
            Object.hasOwn(next, key) && next[key] !== undefined;

        for (const key of Object.keys(old)) {
            if (isKept(key) || old[key] === undefined) continue;
            if (slot.isOutsideDoc(key) || !isInDoc(key)) continue;
            this.changes.push({ kind: "delete", container: id, key });
        }

        let map: LoroMap | undefined;
        const set = (key: string, value: unknown) => {
            const stored = slot.child(key).store(value);
            this.changes.push({ kind: "set", container: id, key, stored });
        };
        for (const key of Object.keys(next)) {
            if (!isKept(key) || slot.isOutsideDoc(key)) continue;
            const value = next[key];
            const child = slot.child(key);
            const getContainer = () => {
                map ??= this.doc.getContainerById(id) as LoroMap;
                return map.get(key);
            };
            if (Object.hasOwn(old, key) && isInDoc(key)) {
                const before = old[key];
                if (before === value) continue;
                if (this.isEditedDefault(before, value) && !getContainer()) {
                    const edited = this.getEditedFields(before, value, child);
                    if (edited) set(key, edited);
                    continue;
                }
                const isDone = this.diffEntry(
                    before,
                    value,
                    child,
                    getContainer,
                );
                if (isDone) continue;
            }
            set(key, value);
        }
    }

    /**
     * Whether the updater edited a map in place that it saw, but that only exists as a
     * default. If it assigned one instead, that is in `assigned`.
     */
    private isEditedDefault(
        old: unknown,
        next: unknown,
    ): old is MapValue & { [CID_KEY]?: undefined } {
        return isObject(old) && isObject(next) && !!this.updated?.seen.has(old);
    }

    /**
     * What to create such a map with: only the fields that the updater touched, since a
     * peer may set the others concurrently. Undefined if there are none.
     */
    private getEditedFields(
        old: MapValue,
        next: unknown,
        slot: Slot,
    ): MapValue | undefined {
        const assignedKeys = this.updated?.assigned.get(old);
        const result: MapValue = {};
        for (const [key, value] of Object.entries(next as MapValue)) {
            if (value === undefined || slot.isOutsideDoc(key)) continue;
            const before = getOwn(old, key);
            if (assignedKeys?.has(key)) result[key] = value;
            else if (value === before) continue;
            else if (this.isEditedDefault(before, value)) {
                const child = slot.child(key);
                const edited = this.getEditedFields(before, value, child);
                if (edited) result[key] = edited;
            } else result[key] = value;
        }
        return Object.keys(result).length > 0 ? result : undefined;
    }

    /**
     * Tells which fields of `old` to take for fields of the map in the doc.
     *
     * The state shows defaults for fields that the doc lacks. They are only written if
     * the updater assigned them, or an object to a map that is still empty: that is
     * meant to initialize it, so store all that it says. To write a field, treat it as
     * one that is new.
     */
    private getFieldFilter(
        id: ContainerID,
        old: MapValue,
        next: MapValue,
        slot: Slot,
    ): (key: string) => boolean {
        const assignedKeys = this.updated?.assigned.get(old);
        // Rule out most maps without asking the doc.
        const isInitialized =
            CID_KEY in old &&
            !(CID_KEY in next) &&
            Object.keys(old).every((key) =>
                deepEqual(old[key], slot.getDefault(key)),
            ) &&
            (this.doc.getContainerById(id) as LoroMap | undefined)?.size === 0;
        if (isInitialized) return () => false;
        return assignedKeys ? (key) => !assignedKeys.has(key) : () => true;
    }

    private diffList(
        list: LoroList | LoroMovableList,
        old: unknown[],
        next: unknown[],
        slot: Slot,
    ) {
        if (old === next) return;
        const { schema } = slot;
        const item = slot.child();
        const plan = planList(old, next, {
            canMove: list.kind() === "MovableList",
            idSelector:
                schema?.type === "loro-list" ||
                schema?.type === "loro-movable-list"
                    ? schema.idSelector
                    : undefined,
            isEqual: hasTransform(item.schema)
                ? (a, b) => item.isEqual(a, b)
                : undefined,
        });
        const store = (index: number) => ({
            index,
            stored: item.store(next[index]),
        });
        const change: ListChange = {
            kind: "list",
            container: list.id,
            deletions: plan.deletions,
            moves: plan.moves,
            insertions: plan.insertions.map(store),
            replacements: [],
        };
        this.changes.push(change);
        for (const { oldIndex, newIndex } of plan.updates) {
            const before = old[oldIndex];
            const value = next[newIndex];
            const id = item.isIgnored ? undefined : getCid(before);
            if (id && isObject(value)) {
                this.diffMap(id, before as MapValue, value, item);
                continue;
            }
            const isDone = this.diffEntry(before, value, item, () =>
                list.get(oldIndex),
            );
            if (isDone) continue;
            change.replacements.push(store(newIndex));
        }
    }

    private diffTree(
        id: ContainerID,
        old: TreeNodeInput[],
        next: TreeNodeInput[],
        slot: Slot,
    ) {
        if (old === next) return;
        const { steps, kept } = planTree(old, next);
        const dataSlot = slot.child();
        if (steps.length > 0) {
            this.changes.push({ kind: "tree", container: id, steps, dataSlot });
        }
        for (const node of kept) {
            this.diffMap(
                treeNodeDataId(node.id as TreeID),
                (node.oldNode.data ?? {}) as MapValue,
                (node.newNode.data ?? {}) as MapValue,
                dataSlot,
            );
        }
    }
}

const EMPTY = { Map: {}, List: [], MovableList: [], Tree: [], Text: "" };

/** Others are never stored in a container, so there is no need to look for one. */
function mayBeInContainer(value: unknown): boolean {
    return typeof value === "string" || (!!value && typeof value === "object");
}
