import type { ContainerID, ContainerType, LoroDoc, LoroMap } from "loro-crdt";
import { canHold, type Slot } from "./slot.js";
import {
    deepEqual,
    getOwn,
    getRootContainerByType,
    isObject,
} from "./utils.js";

type InitialState = Record<string, unknown>;

/**
 * Make the roots that `initialState` mentions visible in the doc, so that the state has
 * them. Loro does not record an operation for that.
 */
export function ensureRoots(doc: LoroDoc, root: Slot, initial: InitialState) {
    for (const [key, value] of Object.entries(initial)) {
        const { schema } = root.child(key);
        if (schema?.type === "ignore") continue;
        const type =
            schema?.getContainerType() ?? inferRootType(root.child(key), value);
        if (type) {
            getRootContainerByType(doc, key, type);
            continue;
        }
        // Null and undefined mean that the root is absent.
        if (value === null || value === undefined) continue;
        const detail = schema
            ? `schema type "${schema.type}"`
            : `value of type "${typeof value}"`;
        throw new Error(
            `initialState["${key}"] is a primitive (${detail}), but LoroDoc only supports container types (Map, List, MovableList, Text, Tree) at the root. Wrap it under a root LoroMap (e.g. a "meta" map).`,
        );
    }
}

function inferRootType(slot: Slot, value: unknown): ContainerType | undefined {
    // Roots can only be containers, so a string can only be a text.
    if (canHold("Text", value)) return "Text";
    const isContent = Array.isArray(value) || isObject(value);
    return isContent ? slot.store(value).type : undefined;
}

/** `initialState` only gives roots a shape. Most likely more was meant. */
export function warnAboutUnusedContent(
    doc: LoroDoc,
    root: Slot,
    initial: InitialState,
    state: unknown,
) {
    for (const [key, given] of Object.entries(initial)) {
        const slot = root.child(key);
        if (slot.isIgnored) continue;
        const actual = getOwn(state, key);
        const isUnused = isObject(given)
            ? isObject(actual) &&
              isEmptyRootMap(doc, key) &&
              Object.keys(given).some(
                  (field) =>
                      given[field] !== undefined &&
                      !slot.child(field).isIgnored &&
                      !deepEqual(given[field], getOwn(actual, field)),
              )
            : (Array.isArray(given) || typeof given === "string") &&
              given.length > 0 &&
              (actual as unknown[] | string | undefined)?.length === 0;
        if (!isUnused) continue;
        console.warn(
            `initialState does not set the content of "${key}", which the doc lacks. ` +
                `Write it with setState once you know that no peer has it already.`,
        );
    }
}

function isEmptyRootMap(doc: LoroDoc, key: string): boolean {
    const id = getOwn(doc.getShallowValue(), key) as ContainerID | undefined;
    const container = id && doc.getContainerById(id);
    return container?.kind() !== "Map" || (container as LoroMap).size === 0;
}
