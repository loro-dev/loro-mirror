import {
    type Container,
    type ContainerID,
    isContainer,
    type LoroDoc,
    type LoroList,
    type LoroMap,
    type LoroMovableList,
    type LoroTree,
} from "loro-crdt";
import { Slot } from "./slot.js";
import {
    defineCidProperty,
    getRootContainerByType,
    hasTransform,
    isObject,
    isReservedKey,
    restorePrototypes,
} from "./utils.js";

type MapValue = Record<string, unknown>;
type StateNode = { id: string; data: MapValue; children: StateNode[] };
type ReadOptions = {
    /** Whether to show defaults for the fields that the doc lacks. */
    addDefaults: boolean;
    /** Used instead of `slot.decode`, also for a container where a transform is. */
    decode?: (slot: Slot, value: unknown) => unknown;
};

/**
 * Read the state of the whole doc, as a successor of `previous`. The roots that the
 * schema ignores are taken from there.
 *
 * Roots that the schema does not declare are only read if `includeUndeclared`, but
 * without a schema, all roots are.
 */
export function readState(
    doc: LoroDoc,
    root: Slot,
    previous: MapValue,
    includeUndeclared = false,
): MapValue {
    const state: MapValue = {};
    const declared =
        root.schema?.type === "schema" ? root.schema.definition : undefined;
    for (const key of Object.keys(declared ?? {})) {
        const slot = root.child(key);
        if (slot.isIgnored) {
            if (Object.hasOwn(previous, key)) state[key] = previous[key];
            continue;
        }
        const type = slot.schema?.getContainerType();
        if (!type) continue;
        const value = readContainer(
            getRootContainerByType(doc, key, type),
            slot,
        );
        const isAbsent =
            type === "Tree" &&
            slot.schema?.options.required === false &&
            (value as unknown[]).length === 0;
        if (!isAbsent) state[key] = value;
    }
    if (!declared || includeUndeclared) {
        // This has the ids of the roots. The containers have to be read one by one,
        // since a string in `doc.toJSON()` may look like an id.
        for (const [key, id] of Object.entries(doc.getShallowValue())) {
            if (isReservedKey(key)) continue;
            if (declared && Object.hasOwn(declared, key)) continue;
            const container = doc.getContainerById(id);
            if (!container) throw new Error(`ContainerID not found: ${id}`);
            state[key] = readContainer(container, root.child(key));
        }
    }
    // The doc does not list some empty roots that the state shows.
    for (const key of Object.keys(previous)) {
        if (Object.hasOwn(state, key)) continue;
        if (declared && !Object.hasOwn(declared, key)) continue;
        state[key] = emptyLike(previous[key]);
    }
    return state;
}

/** What is left of a root's value if it has no content. */
export function emptyLike(value: unknown): unknown {
    if (Array.isArray(value)) return [];
    if (typeof value === "string") return "";
    return isObject(value) ? {} : value;
}

/** Read what the state shows for a container. */
export function readContainer(
    container: Container,
    slot: Slot,
    options: ReadOptions = { addDefaults: true },
): unknown {
    switch (container.kind()) {
        case "Map":
            return readMap(container as LoroMap, slot, options);
        case "List":
        case "MovableList": {
            const list = container as LoroList | LoroMovableList;
            const item = slot.child();
            const items: unknown[] = [];
            for (let i = 0; i < list.length; i++) {
                items.push(readValue(list.get(i), item, options));
            }
            return items;
        }
        case "Tree":
            return readTree(container as LoroTree, slot, options);
        default:
            return container.toJSON();
    }
}

/** Read what the state shows for an entry of a map or an item of a list. */
export function readValue(
    value: unknown,
    slot: Slot,
    options?: ReadOptions,
): unknown {
    if (isContainer(value)) {
        // A transform is for plain values, but an old client may have stored this.
        return options?.decode && hasTransform(slot.schema)
            ? options.decode(slot, value)
            : readContainer(value, slot, options);
    }
    return decodeValue(restorePrototypes(value), slot, options);
}

function decodeValue(value: unknown, slot: Slot, options?: ReadOptions) {
    return options?.decode ? options.decode(slot, value) : slot.decode(value);
}

/** The ids of the containers that the state shows, starting from its roots. */
export function listContainers(doc: LoroDoc, root: Slot): ContainerID[] {
    const ids = new Set<ContainerID>();
    const visit = (container: Container, slot: Slot) => {
        if (slot.isIgnored) return;
        ids.add(container.id);
        const kind = container.kind();
        if (kind === "Map") {
            const map = container as LoroMap;
            for (const key of map.keys()) {
                const child = map.get(key);
                if (isContainer(child)) visit(child, slot.child(key));
            }
        } else if (kind === "List" || kind === "MovableList") {
            for (const child of (container as LoroList).toArray()) {
                if (isContainer(child)) visit(child, slot.child());
            }
        } else if (kind === "Tree") {
            for (const node of (container as LoroTree).getNodes()) {
                visit(node.data, slot.child());
            }
        }
    };
    const { schema } = root;
    if (schema?.type === "schema") {
        for (const key of Object.keys(schema.definition)) {
            const type = schema.definition[key].getContainerType();
            if (!type) continue;
            visit(getRootContainerByType(doc, key, type), root.child(key));
        }
    }
    for (const [key, id] of Object.entries(doc.getShallowValue())) {
        // Another root with the same name may be the one listed here.
        if (root.child(key).schema) continue;
        const container = doc.getContainerById(id);
        if (container) visit(container, root.child(key));
    }
    return [...ids];
}

function readMap(map: LoroMap, slot: Slot, options: ReadOptions): MapValue {
    const result: MapValue = {};
    defineCidProperty(result, map.id);
    for (const key of map.keys()) {
        if (slot.isOutsideDoc(key)) continue;
        result[key] = readValue(map.get(key), slot.child(key), options);
    }
    if (options.addDefaults) slot.addDefaults(result);
    return result;
}

function readTree(tree: LoroTree, slot: Slot, options: ReadOptions) {
    const dataSlot = slot.child();
    const dataById = new Map<unknown, LoroMap>(
        tree.getNodes().map((node) => [node.id, node.data]),
    );
    const readNodes = (nodes: unknown): StateNode[] =>
        (nodes as { id: string; meta: MapValue; children: unknown }[]).map(
            ({ id, meta, children }) => ({
                id,
                data: readNodeData(
                    meta,
                    dataById.get(id) as LoroMap,
                    dataSlot,
                    options,
                ),
                children: readNodes(children),
            }),
        );
    return readNodes(tree.toJSON());
}

/** Like `readMap`, but faster, as the JSON of the whole tree is there already. */
function readNodeData(
    json: MapValue,
    map: LoroMap,
    slot: Slot,
    options: ReadOptions,
): MapValue {
    // JSON leaves out the ids of maps inside.
    const isNested = Object.values(json).some(
        (value) => value && typeof value === "object",
    );
    if (isNested) return readMap(map, slot, options);
    const result: MapValue = {};
    defineCidProperty(result, map.id);
    for (const key of Object.keys(json)) {
        if (slot.isOutsideDoc(key)) continue;
        result[key] = decodeValue(json[key], slot.child(key), options);
    }
    if (options.addDefaults) slot.addDefaults(result);
    return result;
}

/**
 * Export the json of the doc in the shape that the state has. Nodes of a tree are
 * `{ id, data, children }`.
 */
export function toNormalizedJson(doc: LoroDoc): unknown {
    return readState(doc, new Slot(undefined), {});
}
