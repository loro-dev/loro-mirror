import { Immer, isDraft, original, setAutoFreeze } from "immer";
import type { ContainerID, LoroDoc, LoroMap } from "loro-crdt";
import { CID_KEY } from "../constants.js";
import type { Slot } from "./slot.js";
import { isObject } from "./utils.js";

// Mirror itself accepts frozen values and does not need this. It stays because it is
// observable: the host application's own `produce` would start to freeze its results,
// including any part of the mirrored state in them.
setAutoFreeze(false);

/**
 * By default, Immer only copies enumerable properties, so every map that an updater
 * touches would lose its `$cid`, and a list item without it looks like another item: it
 * would be replaced instead of edited. This is an instance of our own, because the
 * global setting would also change the host application's own use of Immer.
 */
const immer = new Immer({ autoFreeze: false, useStrictShallowCopy: true });

/**
 * Fields that an updater assigned although the doc lacks them, by the map of the
 * old state that they belong to. That map shows a default for them.
 */
export type AssignedFields = ReadonlyMap<object, ReadonlySet<string>>;

/**
 * Run an updater of `setState` on `state`, which is not modified. `root` is the slot of
 * the state, and `doc` must be at the version of it.
 *
 * Immer takes it for no change if a field is assigned the default that it already shows.
 * But such a field is not in the doc yet, and the caller wants it to be, so `assigned`
 * tells which ones there are.
 */
export function runUpdater<T extends object>(
    state: T,
    updater: (draft: T) => unknown,
    root: Slot,
    doc: LoroDoc,
): { next: T; assigned: AssignedFields } {
    const session: Session = {
        doc,
        assigned: new Map(),
        wrappers: new WeakMap(),
    };
    const next = immer.produce(state, (draft: unknown) => {
        const wrapper = wrap(draft, root, session, undefined, "") as T;
        const result = unwrapDraft(updater(wrapper));
        if (isPromiseLike(result)) {
            // It goes on with a draft that is revoked by then.
            result.then(undefined, () => {});
            throw new Error(
                "The updater passed to setState must not be async. Await first, then call setState.",
            );
        }
        // Anything else is the value of an expression, such as the new length in
        // `s => s.list.push(item)`.
        if (isObject(result) && result !== draft) return result;
    });
    return { next, assigned: session.assigned };
}

/** The draft that a wrapper stands for, or any other value as it is. */
function unwrapDraft(value: unknown): unknown {
    if (!isObjectValue(value)) return value;
    return (value as { [DRAFT]?: unknown })[DRAFT] ?? value;
}

type Session = {
    doc: LoroDoc;
    assigned: Map<object, Set<string>>;
    wrappers: WeakMap<object, object>;
};

/** Reading this from a wrapper gives its draft. */
const DRAFT = Symbol("draft");
const CHANGED = Symbol("changed");

function wrap(
    value: unknown,
    slot: Slot,
    session: Session,
    parent: Wrapper | undefined,
    key: string,
): unknown {
    if (!isObjectValue(value) || !slot.hasMaps) return value;
    const known = session.wrappers.get(value);
    if (known) return known;
    // Only drafts can be edited in place. What the updater created itself is new,
    // so all of its fields are stored anyway.
    if (!isDraft(value) || unwrapDraft(value) !== value) return value;
    // As Immer does, use a plain object or array as target, because a proxy must
    // not contradict fixed properties of its target.
    const wrapper = new Proxy<object>(
        Array.isArray(value) ? [] : {},
        new Wrapper(value, slot, session, parent, key),
    );
    session.wrappers.set(value, wrapper);
    return wrapper;
}

type Callback = (this: unknown, ...args: unknown[]) => unknown;

/** Proxy handler for one draft. A long list has many, so it has few fields. */
class Wrapper implements ProxyHandler<object> {
    constructor(
        private readonly draft: object,
        private readonly slot: Slot,
        private readonly session: Session,
        private readonly parent: Wrapper | undefined,
        /** Where the parent has this. */
        private readonly key: string,
    ) {}

    get(_: object, key: PropertyKey, receiver: unknown): unknown {
        if (key === DRAFT) return this.draft;
        const value: unknown = Reflect.get(this.draft, key);
        if (typeof key !== "string") return value;
        if (typeof value === "function") {
            return Array.isArray(this.draft)
                ? this.getListMethod(key, value as Callback, receiver)
                : value;
        }
        return this.wrapChild(key, value);
    }

    set(_: object, key: PropertyKey, value: unknown): boolean {
        const next = unwrapDraft(value);
        if (typeof key === "string") {
            if (isObjectValue(next)) {
                this.markAssigned(key);
            } else if (
                Object.is(next, this.slot.getDefault(key)) &&
                this.markAssigned(key)
            ) {
                // Immer ignores an equal value, so make it see a change.
                Reflect.set(this.draft, key, CHANGED);
            }
        }
        return Reflect.set(this.draft, key, next);
    }

    has(_: object, key: PropertyKey): boolean {
        return Reflect.has(this.draft, key);
    }

    deleteProperty(_: object, key: PropertyKey): boolean {
        return Reflect.deleteProperty(this.draft, key);
    }

    ownKeys(): (string | symbol)[] {
        return Reflect.ownKeys(this.draft);
    }

    getOwnPropertyDescriptor(
        _: object,
        key: PropertyKey,
    ): PropertyDescriptor | undefined {
        const descriptor = Reflect.getOwnPropertyDescriptor(this.draft, key);
        if (descriptor && typeof key === "string") {
            descriptor.value = this.wrapChild(key, descriptor.value);
        }
        return descriptor;
    }

    getPrototypeOf(): object | null {
        return Reflect.getPrototypeOf(this.draft);
    }

    // Immer rejects the next two with an explanation.
    defineProperty(
        _: object,
        key: PropertyKey,
        descriptor: PropertyDescriptor,
    ): boolean {
        return Reflect.defineProperty(this.draft, key, descriptor);
    }

    setPrototypeOf(_: object, prototype: object | null): boolean {
        return Reflect.setPrototypeOf(this.draft, prototype);
    }

    private wrapChild(key: string, value: unknown): unknown {
        // Most values are primitives, so check that first.
        return isObjectValue(value)
            ? wrap(value, this.slot.member(key), this.session, this, key)
            : value;
    }

    /**
     * The common methods work on the draft itself, which is much faster for a
     * long list than going through this handler for every item.
     */
    private getListMethod(
        name: string,
        method: Callback,
        wrapper: unknown,
    ): Callback {
        const { draft } = this;
        const wrapItem = (item: unknown) => this.wrapChild("0", item);
        switch (name) {
            case "push":
            case "pop":
            case "shift":
            case "unshift":
                return (...args) =>
                    wrapItem(
                        Reflect.apply(method, draft, args.map(unwrapDraft)),
                    );
            case "splice":
                return (...args) =>
                    (
                        Reflect.apply(
                            method,
                            draft,
                            args.map(unwrapDraft),
                        ) as unknown[]
                    ).map(wrapItem);
            case "every":
            case "filter":
            case "find":
            case "findIndex":
            case "findLast":
            case "findLastIndex":
            case "forEach":
            case "map":
            case "some":
                return (callback, thisArg) => {
                    const args =
                        typeof callback === "function"
                            ? [
                                  (item: unknown, index: number) =>
                                      (callback as Callback).call(
                                          thisArg,
                                          wrapItem(item),
                                          index,
                                          wrapper,
                                      ),
                              ]
                            : [callback];
                    const result: unknown = Reflect.apply(method, draft, args);
                    if (name === "filter") {
                        return (result as unknown[]).map(wrapItem);
                    }
                    return name === "find" || name === "findLast"
                        ? wrapItem(result)
                        : result;
                };
            default:
                return method;
        }
    }

    /** Returns whether the doc lacks the field, so that it has to be written. */
    private markAssigned(key: string): boolean {
        const base = original(this.draft) as { [CID_KEY]?: ContainerID };
        if (!Object.hasOwn(base, key)) return false;
        if (this.slot.getDefault(key) === undefined) return false;
        const id = base[CID_KEY];
        const { doc, assigned } = this.session;
        const map = id && (doc.getContainerById(id) as LoroMap | undefined);
        if (map && map.get(key) !== undefined) return false;
        const keys = assigned.get(base);
        if (keys) keys.add(key);
        else assigned.set(base, new Set([key]));
        // The map itself only exists as a default.
        if (!map) this.parent?.markAssigned(this.key);
        return true;
    }
}

function isObjectValue(value: unknown): value is object {
    return typeof value === "object" && value !== null;
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
    return (
        typeof (value as PromiseLike<unknown> | undefined)?.then === "function"
    );
}
