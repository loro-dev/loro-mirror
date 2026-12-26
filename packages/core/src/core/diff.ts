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
import {
    canHold,
    getRootType,
    type IsSame,
    type MapContent,
    type Slot,
} from "./slot.js";
import {
    planTree,
    type TreeCreateStep,
    type TreeNodeInput,
} from "./tree-plan.js";
import {
    applyEncode,
    deepEqual,
    getCid,
    getMergeableId,
    getOwn,
    getRootContainerByType,
    hasTransform,
    isObject,
} from "./utils.js";

type MapValue = Record<string, unknown>;

/**
 * Replaces values in `value`, which gets stored in a new container at `slot`, by what the
 * doc should have. `old` is what the value continues, if known.
 */
export type Uncover = (value: unknown, slot: Slot, old?: unknown) => unknown;

/**
 * Find the changes that make the doc contain `next`, given that it contains `old`. This runs
 * all code of the application that is needed for it, such as encoders.
 *
 * `usage` tells what an updater did with the draft of `old`, if there was one.
 */
export function diffState(
    doc: LoroDoc,
    old: object,
    next: object,
    root: Slot,
    options: { usage?: DraftUsage; uncover?: Uncover } = {},
): Change[] {
    const differ = new Differ(doc, options.usage, options.uncover);
    differ.diffRoots(old as MapValue, next as MapValue, root);
    return differ.changes;
}

class Differ {
    readonly changes: Change[] = [];

    constructor(
        private readonly doc: LoroDoc,
        private readonly usage?: DraftUsage,
        private readonly uncover: Uncover = (value) => value,
        private readonly isSame?: IsSame,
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
                this.changes.push(...this.diffUnseen(container, value, slot));
            }
        }
    }

    /**
     * Find the changes for a container whose content the state does not show, so that nobody
     * could check it. Code of the application that fails for what is in it must not
     * prevent the write: what cannot be decoded just differs from everything.
     */
    private diffUnseen(container: Container, value: unknown, slot: Slot) {
        const sources = new WeakMap<object, unknown>();
        const decode = (at: Slot, source: unknown): unknown => {
            let decoded: unknown;
            try {
                decoded = isContainer(source) ? {} : at.decode(source);
            } catch {
                decoded = {};
            }
            if (hasTransform(at.schema) && isReference(decoded)) {
                sources.set(decoded, source);
            }
            return decoded;
        };
        // Compare what is stored. By default, two dates that were decoded separately differ,
        // and replacing one with the same would undo what a peer sets.
        const isSame: IsSame = (at, a, b) => {
            if (!hasTransform(at.schema)) return deepEqual(a, b);
            if (a === b) return true;
            if (!isReference(a)) return false;
            // Without a source, it is a default, of which every read gives a copy.
            const source = sources.has(a)
                ? sources.get(a)
                : applyEncode(at.schema, a);
            return deepEqual(source, applyEncode(at.schema, b));
        };
        const old = readContainer(container, slot, {
            addDefaults: true,
            decode,
        });
        const differ = new Differ(this.doc, undefined, undefined, isSame);
        differ.diffInside(container, old, value, slot);
        return differ.changes;
    }

    /**
     * The container that `ensureMergeable` gives for `value` at `key`, if it exists: the one
     * that is there, which an ephemeral value may cover, or a mergeable one from before.
     */
    private findMergeable(
        id: ContainerID,
        key: string,
        value: unknown,
        slot: Slot,
    ): Container | undefined {
        const type = slot.isMergeable
            ? slot.getContainerType(value)
            : undefined;
        if (!type) return undefined;
        const map = this.doc.getContainerById(id) as LoroMap | undefined;
        const current = map?.get(key);
        if (isContainer(current) && current.kind() === type) return current;
        return this.doc.getContainerById(getMergeableId(id, key, type));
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
        const isEqual = slot.isEqual(old, next, this.isSame);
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
        if (!isContainer(container) || slot.isOpaque) return false;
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
            const child = slot.child(key);
            const uncovered = this.uncover(value, child);
            const before = this.findMergeable(id, key, uncovered, child);
            if (before) {
                const changes = this.diffUnseen(before, uncovered, child);
                const type = before.kind();
                this.changes.push({
                    kind: "restore",
                    container: id,
                    key,
                    type,
                    changes,
                });
                return;
            }
            const stored = child.store(uncovered);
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
        return isObject(old) && isObject(next) && !!this.usage?.seen.has(old);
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
        const assignedKeys = this.usage?.assigned.get(old);
        const result: MapValue = {};
        // Once the map exists, only the doc tells which undeclared keys there are, and what
        // is in them. So these are stored as a whole, and deleting one is an edit.
        const isOnlyHere = (key: string) =>
            !slot.isOutsideDoc(key) && slot.getDefault(key) === undefined;
        const kept: MapValue = {};
        let isEdited = Object.keys(old).some(
            (key) => isOnlyHere(key) && getOwn(next, key) === undefined,
        );
        for (const [key, value] of Object.entries(next as MapValue)) {
            if (value === undefined || slot.isOutsideDoc(key)) continue;
            const before = getOwn(old, key);
            let edited: unknown = value;
            if (!assignedKeys?.has(key)) {
                if (value === before) edited = undefined;
                else if (this.isEditedDefault(before, value)) {
                    const child = slot.child(key);
                    edited = this.getEditedFields(before, value, child);
                }
            }
            if (edited !== undefined) isEdited = true;
            if (isOnlyHere(key)) kept[key] = value;
            else if (edited !== undefined) result[key] = edited;
        }
        return isEdited ? { ...result, ...kept } : undefined;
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
        if (this.isSame) {
            // `old` was read with defaults that the state never showed. A caller who puts a
            // map of the state back did not choose its defaults, anyone else did.
            if (getCid(next) === id) return () => true;
            const map = this.doc.getContainerById(id) as LoroMap | undefined;
            return (key) => map?.get(key) !== undefined;
        }
        const assignedKeys = this.usage?.assigned.get(old);
        // Rule out most maps without asking the doc.
        const isInitialized =
            CID_KEY in old &&
            !(CID_KEY in next) &&
            Object.keys(old).every(
                (key) =>
                    slot.isOutsideDoc(key) ||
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
        const item = slot.child();
        const plan = planList(old, next, {
            canMove: list.kind() === "MovableList",
            idSelector: this.getIdSelector(slot),
            isEqual: hasTransform(item.schema)
                ? (a, b) => item.isEqual(a, b, this.isSame)
                : undefined,
        });
        const store = (index: number, oldIndex?: number) => {
            const before = oldIndex === undefined ? undefined : old[oldIndex];
            const value = this.uncover(next[index], item, before);
            return { index, stored: item.store(value) };
        };
        const change: ListChange = {
            kind: "list",
            container: list.id,
            deletions: plan.deletions,
            moves: plan.moves,
            insertions: plan.insertions.map((x) =>
                store(x.newIndex, x.oldIndex),
            ),
            replacements: [],
        };
        this.changes.push(change);
        for (const { oldIndex, newIndex } of plan.updates) {
            const before = old[oldIndex];
            const value = next[newIndex];
            const id = item.isOpaque ? undefined : getCid(before);
            if (id && isObject(value)) {
                this.diffMap(id, before as MapValue, value, item);
                continue;
            }
            const isDone = this.diffEntry(before, value, item, () =>
                list.get(oldIndex),
            );
            if (isDone) continue;
            change.replacements.push(store(newIndex, oldIndex));
        }
    }

    private getIdSelector({ idSelector }: Slot): Slot["idSelector"] {
        if (!idSelector || !this.isSame) return idSelector;
        return (item) => {
            try {
                return idSelector(item);
            } catch {
                return undefined;
            }
        };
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
            const newData = new Map<TreeCreateStep, MapContent>();
            for (const step of steps) {
                if (step.type !== "create") continue;
                const data = this.uncover(step.node.data ?? {}, dataSlot);
                newData.set(step, dataSlot.storeFields(data as MapValue));
            }
            this.changes.push({ kind: "tree", container: id, steps, newData });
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

/** Others are never stored in a container, so there is no need to look for one. */
function mayBeInContainer(value: unknown): boolean {
    return typeof value === "string" || isReference(value);
}

function isReference(value: unknown): value is object {
    return !!value && typeof value === "object";
}
