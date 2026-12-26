/**
 * React hooks for Loro Mirror
 */
import React, {
    createContext,
    PropsWithChildren,
    useCallback,
    useContext,
    useEffect,
    useReducer,
    useRef,
} from "react";
import { InferType, InferInputType, SchemaType, Mirror } from "loro-mirror";
import type {
    InferContainerOptions,
    RootInitialValue,
    SetStateOptions,
} from "loro-mirror";
import type { LoroDoc, EphemeralStore } from "loro-crdt";
// (No external state helper needed; Mirror handles Immer internally)

/**
 * Context options for creating a Loro Mirror store
 */
export interface UseLoroStoreOptions<S extends SchemaType> {
    /**
     * The Loro document to sync with
     */
    doc: LoroDoc;

    /**
     * The schema definition for the state
     */
    schema: S;

    /**
     * Initial state (optional). Root entries must be container-shaped
     * (objects, arrays, strings, or `null`/`undefined`); bare numbers and
     * booleans are rejected, since LoroDoc only stores containers at the
     * document root.
     */
    initialState?: Partial<InferInputType<S>> & {
        [key: string]: RootInitialValue;
    };

    /**
     * Whether to validate state updates against the schema
     * @default true
     */
    validateUpdates?: boolean;

    /**
     * Tolerate doc properties that the schema does not declare, for example
     * those written by peers with a newer schema
     * @default false
     */
    ignoreUnknownProperties?: boolean;

    /**
     * How to create containers for values that the schema does not describe,
     * and whether Map children are mergeable by default
     */
    inferOptions?: InferContainerOptions;

    /**
     * Debug mode - logs operations
     * @default false
     */
    debug?: boolean;

    /**
     * Optional EphemeralStore for syncing temporary state without polluting
     * LoroDoc history.
     *
     * **Setting this changes how `setState` works:** eligible changes
     * (primitive values on existing Map keys) are automatically routed to
     * EphemeralStore instead of LoroDoc. Structural changes still go to
     * LoroDoc. Pass `{ finalizeTimeout }` in `setState` options to control
     * the auto-commit delay, or call `finalizeEphemeralPatches()` manually.
     */
    ephemeralStore?: EphemeralStore;
}

type SetState<S extends SchemaType> = {
    (
        updater: (state: Readonly<InferInputType<S>>) => InferInputType<S>,
        options?: SetStateOptions,
    ): void;
    (updater: (state: InferType<S>) => void, options?: SetStateOptions): void;
    (updater: Partial<InferInputType<S>>, options?: SetStateOptions): void;
};

function useSetState<S extends SchemaType>(mirror: Mirror<S>): SetState<S> {
    return useCallback(
        (updater: unknown, options?: SetStateOptions) => {
            mirror.setState(updater as never, options);
        },
        [mirror],
    ) as unknown as SetState<S>;
}

function useFinalizeEphemeral<S extends SchemaType>(mirror: Mirror<S>) {
    return useCallback(() => {
        mirror.finalizeEphemeralPatches();
    }, [mirror]);
}

const identity = <T,>(value: T): T => value;

/**
 * Hook to create and use a Loro Mirror store
 *
 * The store belongs to `doc`: pass the same doc on every render, and expect the
 * other options to be read only when a store is created. After unmounting, the
 * store commits pending ephemeral values and stops following the doc.
 *
 * @example
 * ```tsx
 * const todoSchema = schema({
 *   todos: schema.LoroList(schema.LoroMap({
 *     id: schema.String({ required: true }),
 *     text: schema.String({ required: true }),
 *     completed: schema.Boolean({ defaultValue: false }),
 *   })),
 * });
 *
 * function TodoApp() {
 *   const doc = useMemo(() => new LoroDoc(), []);
 *   const { state, setState } = useLoroStore({
 *     doc,
 *     schema: todoSchema,
 *     initialState: { todos: [] },
 *   });
 *
 *   // Use state and setState to interact with the store
 * }
 * ```
 */
export function useLoroStore<S extends SchemaType>(
    options: UseLoroStoreOptions<S>,
) {
    const [, rerender] = useReducer((count: number) => count + 1, 0);
    const storeRef = useRef<{
        mirror: Mirror<S>;
        doc: LoroDoc;
        disposal?: ReturnType<typeof setTimeout>;
        isDisposed?: boolean;
    } | null>(null);
    if (storeRef.current?.doc !== options.doc) {
        storeRef.current = { mirror: new Mirror(options), doc: options.doc };
    }
    const store = storeRef.current;
    const { mirror } = store;

    useEffect(() => {
        clearTimeout(store.disposal);
        if (store.isDisposed) {
            // Shown again after having been hidden for a while.
            storeRef.current = null;
            rerender();
            return undefined;
        }
        return () => {
            // StrictMode runs the effect again right after this.
            store.disposal = setTimeout(() => {
                store.isDisposed = true;
                store.mirror.finalizeEphemeralPatches();
                store.mirror.dispose();
            }, 0);
        };
    }, [store]);

    return {
        state: useLoroValue<S, InferType<S>>(mirror, identity),
        setState: useSetState(mirror),
        finalizeEphemeralPatches: useFinalizeEphemeral(mirror),
        store: mirror,
    };
}

/**
 * Hook to subscribe to a specific value from a Loro Mirror store
 *
 * Renders again when the selected value is no longer the same object. A selector
 * may be an inline function and may return a new value every time, such as with
 * `filter`; then every state change renders again.
 *
 * @example
 * ```tsx
 * function TodoList({ store }) {
 *   // Subscribe only to the todos array
 *   const todos = useLoroValue(store, state => state.todos);
 *
 *   return (
 *     <ul>
 *       {todos.map(todo => (
 *         <li key={todo.id}>{todo.text}</li>
 *       ))}
 *     </ul>
 *   );
 * }
 * ```
 */
export function useLoroValue<S extends SchemaType, R>(
    store: Mirror<S>,
    selector: (state: InferType<S>) => R,
): R {
    const [, rerender] = useReducer((count: number) => count + 1, 0);
    const state = store.getState();
    const committed = useRef<{
        store: Mirror<S>;
        selector: (state: InferType<S>) => R;
        state: InferType<S>;
        value: R;
    } | null>(null);
    const last = committed.current;
    const value =
        last?.state === state && last.selector === selector
            ? last.value
            : selector(state);

    // Render again if the store does not have what is shown any more.
    const check = useCallback(() => {
        const shown = committed.current;
        const next = store.getState();
        if (!shown || shown.store !== store || shown.state === next) return;
        if (!Object.is(shown.selector(next), shown.value)) rerender();
    }, [store]);
    useEffect(() => {
        committed.current = { store, selector, state, value };
        // The store may have changed since rendering, while `check` still compared with
        // the previous selector, or there was no subscription yet.
        check();
    });
    useEffect(() => store.subscribe(check), [store, check]);

    return value;
}

/**
 * Hook to create a callback that updates a Loro Mirror store
 *
 * @example
 * ```tsx
 * function AddTodo({ store }) {
 *   const [text, setText] = useState('');
 *
 *   const addTodo = useLoroCallback(
 *     store,
 *     (state) => {
 *       state.todos.push({
 *         id: Date.now().toString(),
 *         text,
 *         completed: false,
 *       });
 *     },
 *     [text]
 *   );
 *
 *   return (
 *     <form onSubmit={(e) => {
 *       e.preventDefault();
 *       addTodo();
 *       setText('');
 *     }}>
 *       <input value={text} onChange={e => setText(e.target.value)} />
 *       <button type="submit">Add</button>
 *     </form>
 *   );
 * }
 * ```
 */
export function useLoroCallback<S extends SchemaType, Args extends unknown[]>(
    store: Mirror<S>,
    updater:
        | ((
              state: InferType<S>,
              ...args: Args
          ) => void | InferType<S> | InferInputType<S>)
        | ((
              state: Readonly<InferInputType<S>>,
              ...args: Args
          ) => InferInputType<S>),
    deps: React.DependencyList = [],
): (...args: Args) => void {
    return useCallback(
        (...args: Args) => {
            // Delegate to store.setState using an unknown-typed adapter to avoid `any`
            const adapter = (s: unknown) =>
                (updater as (state: unknown, ...a: Args) => unknown)(
                    s,
                    ...args,
                );
            store.setState(adapter as never);
        },
        [store, updater, ...deps],
    );
}

/**
 * Hook to create a Loro Mirror context provider and hooks
 *
 * @example
 * ```tsx
 * // In a shared file:
 * const todoSchema = schema({
 *   todos: schema.LoroList(schema.LoroMap({
 *     id: schema.String({ required: true }),
 *     text: schema.String({ required: true }),
 *     completed: schema.Boolean({ defaultValue: false }),
 *   })),
 * });
 *
 * export const {
 *   LoroProvider,
 *   useLoroContext,
 *   useLoroState,
 *   useLoroSelector,
 *   useLoroAction,
 * } = createLoroContext(todoSchema);
 *
 * // In your app:
 * function App() {
 *   const doc = useMemo(() => new LoroDoc(), []);
 *
 *   return (
 *     <LoroProvider doc={doc} initialState={{ todos: [] }}>
 *       <TodoList />
 *       <AddTodo />
 *     </LoroProvider>
 *   );
 * }
 * ```
 */
export function createLoroContext<S extends SchemaType>(schema: S) {
    // Create a React context
    const LoroContext = createContext<Mirror<S> | null>(null);

    // Create a provider component
    function LoroProvider({
        children,
        ...options
    }: PropsWithChildren<Omit<UseLoroStoreOptions<S>, "schema">>) {
        const { store } = useLoroStore({ ...options, schema });

        return (
            <LoroContext.Provider value={store}>
                {children}
            </LoroContext.Provider>
        );
    }

    // Hook to access the context
    function useLoroContext() {
        const context = useContext(LoroContext);
        if (!context) {
            throw new Error(
                "useLoroContext must be used within a LoroProvider",
            );
        }
        return context;
    }

    // Hook to access the full state
    function useLoroState() {
        const store = useLoroContext();
        const state = useLoroValue<S, InferType<S>>(store, identity);
        return [state, useSetState(store)] as const;
    }

    // Hook to select a specific value from the state
    function useLoroSelector<R>(selector: (state: InferType<S>) => R): R {
        const store = useLoroContext();
        return useLoroValue(store, selector);
    }

    // Hook to create an action that updates the state
    function useLoroAction<Args extends unknown[]>(
        updater: (state: InferType<S>, ...args: Args) => void,
        deps: React.DependencyList = [],
    ): (...args: Args) => void {
        const store = useLoroContext();
        return useLoroCallback(store, updater, deps);
    }

    // Hook to finalize ephemeral patches from context
    function useLoroFinalizeEphemeral(): () => void {
        return useFinalizeEphemeral(useLoroContext());
    }

    return {
        LoroContext,
        LoroProvider,
        useLoroContext,
        useLoroState,
        useLoroSelector,
        useLoroAction,
        useLoroFinalizeEphemeral,
    };
}
