import {
    type ContainerID,
    isContainer,
    type LoroDoc,
    type LoroEvent,
    type LoroEventBatch,
} from "loro-crdt";
import { treeNodeDataId } from "./container-ids.js";
import { readValue } from "./doc-reader.js";
import type { Slot } from "./slot.js";
import { StateEditor, type StateNode } from "./state-editor.js";
import {
    containerIdToContainerType,
    defineCidProperty,
    getOwn,
    isObject,
    isReservedKey,
} from "./utils.js";

type Diff<Type extends LoroEvent["diff"]["type"]> = Extract<
    LoroEvent["diff"],
    { type: Type }
>;

/**
 * Apply an event to the state, without modifying it. The doc must be at the version
 * that the event leads to, and shows `shownRoots`. Returns undefined if the event only concerns what the state
 * does not take from the doc.
 */
export function applyEventBatchToState<T extends object>(
    doc: LoroDoc,
    state: T,
    batch: LoroEventBatch,
    root: Slot,
    shownRoots: Record<string, ContainerID>,
): T | undefined {
    const isShown = createFilter(doc, root, shownRoots);
    const events = batch.events.filter(isShown);
    if (events.length === 0) return undefined;
    const applier = new EventApplier(doc, new StateEditor(state));
    for (const event of events) applier.apply(event, root.at(event.path));
    return applier.editor.state;
}

/** Tells whether the state shows the container that an event is about. */
function createFilter(
    doc: LoroDoc,
    root: Slot,
    shownRoots: Record<string, ContainerID>,
) {
    // There may be roots of other types with the same name. A path is the same for both.
    const isShownRoot = (id: ContainerID, name: string | number) => {
        const declared = root.child(name).schema?.getContainerType();
        if (declared) return declared === containerIdToContainerType(id);
        const shown = getOwn(shownRoots, name);
        return shown === undefined || shown === id;
    };
    const known = new Map<ContainerID, boolean>();
    const isInShownRoot = (id: ContainerID, name: string | number): boolean => {
        const cached = known.get(id);
        if (cached !== undefined) return cached;
        const parent = doc.getContainerById(id)?.parent();
        const result = parent
            ? isInShownRoot(parent.id, name)
            : isShownRoot(id, name);
        known.set(id, result);
        return result;
    };
    return ({ path, target }: LoroEvent): boolean => {
        if (path.some(isReservedKey) || root.at(path).isIgnored) return false;
        return path.length > 1
            ? isInShownRoot(target, path[0])
            : isShownRoot(target, path[0]);
    };
}

class EventApplier<T extends object> {
    /**
     * Containers that an event inserted. They are read from the doc as it is now, so
     * what later events say about them, and everything below, is included already.
     */
    private readonly read = new Set<ContainerID>();

    constructor(
        private readonly doc: LoroDoc,
        readonly editor: StateEditor<T>,
    ) {}

    apply(event: LoroEvent, slot: Slot) {
        if (this.isRead(event.target)) return;
        const { path, diff } = event;
        switch (diff.type) {
            case "map": {
                const map = this.edit(path, isObject, () => {
                    const empty = {};
                    defineCidProperty(empty, event.target);
                    return empty;
                });
                if (map) this.applyMap(map, diff, slot);
                break;
            }
            case "list": {
                const list = this.edit(path, isArray, () => []);
                if (list) this.applyList(list, diff, slot.child());
                break;
            }
            case "tree": {
                const nodes = this.edit(path, isArray, () => []);
                if (nodes) this.applyTree(nodes as StateNode[], diff, slot);
                break;
            }
            case "text": {
                const text = this.editor.get(path);
                const before = typeof text === "string" ? text : "";
                this.editor.set(path, applyTextDelta(before, diff));
                break;
            }
            case "counter": {
                const count = this.editor.get(path);
                const before = typeof count === "number" ? count : 0;
                this.editor.set(path, before + diff.increment);
            }
        }
    }

    /**
     * What is at `path`, to be modified. The state may lack a root until there is an
     * event for it. Other containers were read along with their parents.
     */
    private edit<V extends object>(
        path: LoroEvent["path"],
        isType: (value: unknown) => value is V,
        createEmpty: () => V,
    ): V | undefined {
        if (!isType(this.editor.get(path))) {
            if (path.length > 1) return undefined;
            this.editor.set(path, this.editor.adopt(createEmpty()));
        }
        const value = this.editor.edit(path);
        return isType(value) ? value : undefined;
    }

    private applyMap(
        map: Record<string, unknown>,
        { updated }: Diff<"map">,
        slot: Slot,
    ) {
        for (const [key, value] of Object.entries(updated)) {
            if (slot.isOutsideDoc(key)) continue;
            // Undefined means that the key was deleted, unlike null.
            if (value === undefined) delete map[key];
            else map[key] = this.readInserted(value, slot.child(key));
        }
        slot.addDefaults(map);
    }

    private applyList(list: unknown[], { diff }: Diff<"list">, item: Slot) {
        let index = 0;
        for (const delta of diff) {
            if (delta.retain !== undefined) {
                index += delta.retain;
            } else if (delta.delete !== undefined) {
                list.splice(index, delta.delete);
            } else {
                const items = delta.insert.map((value) =>
                    this.readInserted(value, item),
                );
                list.splice(index, 0, ...items);
                index += items.length;
            }
        }
    }

    private applyTree(nodes: StateNode[], { diff }: Diff<"tree">, slot: Slot) {
        const { editor } = this;
        const childrenOf = (id: string | undefined) =>
            id === undefined ? nodes : editor.editNode(nodes, id, "children");
        const take = (id: string, parent: string | undefined, at: number) => {
            const siblings = childrenOf(parent);
            const index =
                siblings?.[at]?.id === id
                    ? at
                    : (siblings?.findIndex((node) => node.id === id) ?? -1);
            return index < 0 ? undefined : siblings?.splice(index, 1)[0];
        };
        for (const step of diff) {
            const { target } = step;
            let node: StateNode | undefined;
            if (step.action === "create") {
                const data = {};
                defineCidProperty(data, treeNodeDataId(target));
                slot.child().addDefaults(data);
                node = editor.adoptNode(nodes, {
                    id: target,
                    data,
                    children: [],
                });
            } else {
                node = take(target, step.oldParent, step.oldIndex);
            }
            if (step.action === "delete" || !node) continue;
            childrenOf(step.parent)?.splice(step.index, 0, node);
        }
    }

    private readInserted(value: unknown, slot: Slot): unknown {
        if (isContainer(value)) this.read.add(value.id);
        return readValue(value, slot);
    }

    private isRead(id: ContainerID): boolean {
        if (this.read.size === 0) return false;
        let container = this.doc.getContainerById(id);
        while (container) {
            if (this.read.has(container.id)) return true;
            container = container.parent();
        }
        return false;
    }
}

function isArray(value: unknown): value is unknown[] {
    return Array.isArray(value);
}

function applyTextDelta(text: string, { diff }: Diff<"text">): string {
    let result = "";
    let index = 0;
    for (const delta of diff) {
        if (delta.retain !== undefined) {
            result += text.slice(index, index + delta.retain);
            index += delta.retain;
        } else if (delta.delete !== undefined) {
            index += delta.delete;
        } else {
            result += delta.insert;
        }
    }
    return result + text.slice(index);
}
