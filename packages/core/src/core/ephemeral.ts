import {
    type ContainerID,
    type EphemeralStore,
    isContainer,
    type LoroDoc,
    type LoroMap,
} from "loro-crdt";
import type { Change, MapSet } from "./changes.js";
import { DebounceTimer } from "./debounce-timer.js";
import type { Uncover } from "./diff.js";
import { pairItems } from "./list-plan.js";
import type { Slot } from "./slot.js";
import { StateEditor } from "./state-editor.js";
import { childrenOf, indexNodes, type TreeNodeInput } from "./tree-plan.js";
import {
    defineCidProperty,
    getCid,
    getOwn,
    hasTransform,
    isObject,
} from "./utils.js";

/** Values by the key of the map in the doc that they cover. */
type Patch = Record<string, unknown>;
type StoredPatch = Parameters<EphemeralStore["set"]>[1];
type StoreEvent = Parameters<Parameters<EphemeralStore["subscribe"]>[0]>[0];

/** How the patch of a map changed. */
export type PatchDelta = {
    container: ContainerID;
    previous: Patch | undefined;
    next: Patch | undefined;
};

/** A change that can be made in the EphemeralStore instead of the doc. */
export type EphemeralChange = MapSet & {
    stored: { type?: undefined; value: unknown };
};

/**
 * Temporary values that cover those of the doc. They live in the EphemeralStore, as one
 * patch per map, until `finalize` writes them to the doc.
 *
 * `patches` always has what the store has. Every method that writes to the store returns
 * what it changed, and does not report it to the listener.
 */
export class EphemeralPatches {
    private readonly patches = new Map<ContainerID, Patch>();
    /** What this peer wrote last. Only these values are its to finalize. */
    private readonly localValues = new Map<ContainerID, Patch>();
    private readonly timer = new DebounceTimer();
    private readonly unsubscribe: () => void;
    private isWriting = false;

    constructor(
        private readonly store: EphemeralStore,
        private readonly doc: LoroDoc,
        private readonly root: Slot,
        /** Told about changes that others make to the store. */
        listener: (deltas: PatchDelta[]) => void,
    ) {
        for (const id of Object.keys(store.getAllStates())) {
            this.reload(id as ContainerID);
        }
        this.unsubscribe = store.subscribe((event: StoreEvent) => {
            const { added, updated, removed } = event;
            const ids = new Set([...added, ...updated, ...removed]);
            const deltas = [...ids].map((id) => this.reload(id as ContainerID));
            if (!this.isWriting) listener(deltas);
        });
    }

    get hasLocalValues(): boolean {
        return this.localValues.size > 0;
    }

    /**
     * Whether a change may be made in the store: it has to set a plain value of a key
     * that the map in the doc has already. A default that the state shows does not make
     * a key exist, so the first value of a field is always stored in the doc.
     */
    accepts(change: Change): change is EphemeralChange {
        if (change.kind !== "set" || change.stored.type) return false;
        const { value } = change.stored;
        if (value !== null && typeof value === "object") return false;
        const map = this.doc.getContainerById(change.container);
        return (
            map?.kind() === "Map" &&
            (map as LoroMap).get(change.key) !== undefined
        );
    }

    write(changes: readonly EphemeralChange[]): PatchDelta[] {
        const updates = new Map<ContainerID, Patch>();
        for (const { container, key, stored } of changes) {
            const update = updates.get(container) ?? {};
            updates.set(container, { ...update, [key]: stored.value });
        }
        const deltas: PatchDelta[] = [];
        for (const [id, update] of updates) {
            const previous = this.patches.get(id);
            const isChanged = Object.keys(update).some(
                (key) => !previous || previous[key] !== update[key],
            );
            if (!isChanged) continue;
            this.localValues.set(id, {
                ...this.localValues.get(id),
                ...update,
            });
            deltas.push(this.replace(id, { ...previous, ...update }));
        }
        return deltas;
    }

    /**
     * Drop the values that changes just written to the doc replace: those of a
     * key that was deleted or set, and those of every map below it. Otherwise
     * they would cover the new values, now or once the key exists again.
     */
    dropReplaced(changes: readonly Change[]): PatchDelta[] {
        if (this.patches.size === 0 || changes.length === 0) return [];
        const keysByMap = new Map<ContainerID, Set<string>>();
        const newContainers = new Set<ContainerID>();
        for (const change of changes) {
            const isOfMap = "key" in change;
            if (!isOfMap) continue;
            const { container, key } = change;
            const keys = keysByMap.get(container) ?? new Set();
            keysByMap.set(container, keys.add(key));
            // A mergeable container has the same id when it is created again.
            if (change.kind === "delete") continue;
            if (change.kind === "set" && !change.stored.type) continue;
            const map = this.doc.getContainerById(container) as LoroMap;
            const child = map.get(key);
            if (isContainer(child)) newContainers.add(child.id);
        }
        const isReplaced = (id: ContainerID): boolean => {
            let container = this.doc.getContainerById(id);
            if (container?.kind() !== "Map") return false;
            if ((container as LoroMap).isDeleted()) return true;
            while (container) {
                if (newContainers.has(container.id)) return true;
                container = container.parent();
            }
            return false;
        };
        return this.drop((id) => {
            if (isReplaced(id)) return () => true;
            const keys = keysByMap.get(id);
            return (key) => !!keys?.has(key);
        });
    }

    /** Cover a state that only has what is in the doc. */
    cover<T extends object>(base: T): T {
        const deltas = [...this.patches].map(([container, next]) => ({
            container,
            previous: undefined,
            next,
        }));
        return this.update(base, base, deltas);
    }

    /** Apply deltas to `covered`, the covered version of `base`. */
    update<T extends object>(
        covered: T,
        base: T,
        deltas: readonly PatchDelta[],
    ): T {
        const editor = new StateEditor(covered);
        const baseEditor = new StateEditor(base);
        for (const { container, previous, next } of deltas) {
            const path = this.doc.getPathToContainer(container);
            if (!path) continue;
            const map = editor.get(path);
            const baseMap = baseEditor.get(path);
            if (!isObject(map) || !isObject(baseMap)) continue;
            // Another root with the same name has the same path.
            if (getCid(map) !== container) continue;
            const slot = this.root.at(path);
            for (const key of Object.keys({ ...previous, ...next })) {
                // A key that was deleted concurrently does not come back.
                if (!Object.hasOwn(baseMap, key)) continue;
                if (slot.isOutsideDoc(key)) continue;
                const value =
                    next && Object.hasOwn(next, key)
                        ? slot.child(key).decode(next[key])
                        : baseMap[key];
                if (map[key] !== value) editor.set([...path, key], value);
            }
        }
        return editor.state;
    }

    /**
     * Maps that are stored again, as those of a list are if they change their order, show
     * values that other peers gave them. It is not up to this peer to write these to the
     * doc, so this replaces them by what the doc has. `covered` is the covered version of
     * `base`. Maps that were deleted before are not known anymore: a caller who saved one
     * and stores it now stores it as it was shown.
     */
    createUncover(covered: object, base: object): Uncover | undefined {
        /** For every map, what the state shows and what the doc has instead. */
        const foreign = new Map<ContainerID, { shown: Patch; stored: Patch }>();
        for (const [id, patch] of this.patches) {
            const own = this.localValues.get(id);
            const keys = Object.keys(patch).filter(
                (key) => patch[key] !== getOwn(own, key),
            );
            const path = this.doc.getPathToContainer(id);
            if (keys.length === 0 || !path) continue;
            const pick = (state: object): Patch => {
                const map = new StateEditor(state).get(path);
                return Object.fromEntries(
                    keys.map((key) => [key, getOwn(map, key)]),
                );
            };
            foreign.set(id, { shown: pick(covered), stored: pick(base) });
        }
        if (foreign.size === 0) return undefined;

        // A node keeps its id wherever it is in the tree.
        const uncoverNodes = (
            nodes: readonly TreeNodeInput[],
            slot: Slot,
            oldById: ReadonlyMap<unknown, TreeNodeInput>,
        ): TreeNodeInput[] =>
            nodes.map((node) => ({
                ...node,
                data: uncover(node.data, slot, oldById.get(node.id)?.data),
                children: uncoverNodes(childrenOf(node), slot, oldById),
            }));

        const uncover: Uncover = (value, slot, old) => {
            if (slot.isIgnored || hasTransform(slot.schema)) return value;
            if (Array.isArray(value) && slot.schema?.type === "loro-tree") {
                return uncoverNodes(value, slot.child(), indexNodes(old));
            }
            if (Array.isArray(value)) {
                const before: unknown[] = Array.isArray(old) ? old : [];
                const pairs = pairItems(before, value, slot.idSelector);
                return value.map((item, i) => {
                    const pair = pairs[i];
                    const oldItem = pair === undefined ? pair : before[pair];
                    return uncover(item, slot.member(i), oldItem);
                });
            }
            if (!isObject(value)) return value;
            // A copy that the caller made has no id.
            const id = getCid(value) ?? getCid(old);
            const patch = id && foreign.get(id);
            const result: Patch = {};
            // If this gets back into a mergeable container, items are matched by id.
            const ownId = getCid(value);
            if (ownId) defineCidProperty(result, ownId);
            for (const [key, child] of Object.entries(value)) {
                const isForeign =
                    patch &&
                    Object.hasOwn(patch.shown, key) &&
                    patch.shown[key] === child;
                result[key] = isForeign
                    ? patch.stored[key]
                    : uncover(child, slot.member(key), getOwn(old, key));
            }
            return result;
        };
        return uncover;
    }

    /**
     * Write the values of this peer to the doc and drop them. Only call this in
     * `DocTransaction.write`.
     *
     * Values that another peer replaced are skipped, and so are those for maps and keys
     * that were deleted from the doc, unless the state still shows a default there.
     */
    finalize(): void {
        this.timer.clear();
        for (const [id, values] of this.localValues) {
            const map = this.doc.getContainerById(id);
            // Loro rejects writes to a deleted map.
            if (map?.kind() !== "Map" || (map as LoroMap).isDeleted()) continue;
            const path = this.doc.getPathToContainer(id);
            const slot = path && this.root.at(path);
            const patch = this.patches.get(id);
            for (const [key, value] of Object.entries(values)) {
                const isShown =
                    (map as LoroMap).get(key) !== undefined ||
                    slot?.getDefault(key) !== undefined;
                if (isShown && patch?.[key] === value) {
                    (map as LoroMap).set(key, value);
                }
            }
        }
        this.drop((id) => {
            const local = this.localValues.get(id) ?? {};
            return (key, value) =>
                Object.hasOwn(local, key) && local[key] === value;
        });
        this.localValues.clear();
    }

    finalizeAfter(timeout: number | undefined, finalize: () => void): void {
        this.timer.schedule(finalize, timeout);
    }

    dispose(): void {
        this.unsubscribe();
        this.timer.clear();
        this.patches.clear();
        this.localValues.clear();
    }

    /** Drop the values for which the function that `getFilter` returns is true. */
    private drop(
        getFilter: (
            id: ContainerID,
        ) => (key: string, value: unknown) => boolean,
    ): PatchDelta[] {
        const deltas: PatchDelta[] = [];
        for (const [id, patch] of Array.from(this.patches)) {
            const isDropped = getFilter(id);
            const local = this.localValues.get(id);
            const kept: Patch = {};
            for (const [key, value] of Object.entries(patch)) {
                if (isDropped(key, value)) delete local?.[key];
                else kept[key] = value;
            }
            if (local && Object.keys(local).length === 0) {
                this.localValues.delete(id);
            }
            const count = Object.keys(kept).length;
            if (count === Object.keys(patch).length) continue;
            deltas.push(this.replace(id, count > 0 ? kept : undefined));
        }
        return deltas;
    }

    /** Set a patch in the store, or delete it. */
    private replace(id: ContainerID, next: Patch | undefined): PatchDelta {
        const previous = this.patches.get(id);
        const isNested = this.isWriting;
        this.isWriting = true;
        try {
            // This calls the listener, which updates `patches`.
            if (next) this.store.set(id, next as StoredPatch);
            else this.store.delete(id);
        } finally {
            this.isWriting = isNested;
        }
        return { container: id, previous, next: this.reload(id).next };
    }

    /** Take a patch from the store. Patches are never modified. */
    private reload(id: ContainerID): PatchDelta {
        const previous = this.patches.get(id);
        const stored: unknown = this.store.get(id);
        const next = isObject(stored) ? { ...stored } : undefined;
        if (next) this.patches.set(id, next);
        else this.patches.delete(id);
        return { container: id, previous, next };
    }
}
