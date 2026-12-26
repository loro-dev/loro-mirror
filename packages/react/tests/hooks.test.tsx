// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, renderHook } from "@testing-library/react";
import { EphemeralStore, LoroDoc } from "loro-crdt";
import { Mirror, schema } from "loro-mirror";
import { createLoroContext, useLoroStore, useLoroValue } from "../src/index.js";

const testSchema = schema({
    todos: schema.LoroList(
        schema.LoroMap({ text: schema.String(), done: schema.Boolean() }),
    ),
    pos: schema.LoroMap({ x: schema.Number() }),
});

function createStore() {
    const doc = new LoroDoc();
    const store = new Mirror({ doc, schema: testSchema });
    store.setState({
        todos: [
            { text: "a", done: false },
            { text: "b", done: true },
        ],
        pos: { x: 0 },
    });
    return { doc, store };
}

afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe("useLoroValue", () => {
    it("accepts an inline selector that returns a new value every time", () => {
        const { store } = createStore();
        let renders = 0;
        const { result } = renderHook(() => {
            renders += 1;
            return useLoroValue(store, (s) => s.todos.filter((t) => t.done));
        });
        expect(result.current.map((t) => t.text)).toEqual(["b"]);
        expect(renders).toBe(1);
        act(() => {
            store.setState((s) => {
                s.todos[0].done = true;
            });
        });
        expect(result.current.map((t) => t.text)).toEqual(["a", "b"]);
        expect(renders).toBe(2);
    });

    it("renders only when the selected value changes", () => {
        const { store } = createStore();
        let renders = 0;
        const { result } = renderHook(() => {
            renders += 1;
            return useLoroValue(store, (s) => s.todos.length);
        });
        act(() => {
            store.setState((s) => {
                s.pos.x = 1;
            });
        });
        expect(renders).toBe(1);
        act(() => {
            store.setState((s) => {
                s.todos.pop();
            });
        });
        expect(result.current).toBe(1);
    });

    it("follows a new selector and a new store at once", () => {
        const one = createStore().store;
        const two = createStore().store;
        two.setState((s) => {
            s.todos.pop();
        });
        const seen: unknown[] = [];
        const { rerender } = renderHook(
            ({ store, field }: { store: typeof one; field: "text" | "done" }) =>
                seen.push(
                    useLoroValue(store, (s) => s.todos.map((t) => t[field])),
                ),
            { initialProps: { store: one, field: "text" } },
        );
        rerender({ store: one, field: "done" });
        rerender({ store: two, field: "text" });
        expect(seen).toEqual([["a", "b"], [false, true], ["a"]]);
        act(() => {
            one.setState((s) => {
                s.todos.pop();
            });
        });
        expect(seen).toHaveLength(3);
    });

    it("sees a change between render and effect", () => {
        const { store } = createStore();
        function Child() {
            React.useLayoutEffect(() => {
                store.setState((s) => {
                    s.pos.x = 5;
                });
            }, []);
            return null;
        }
        function View() {
            const x = useLoroValue(store, (s) => s.pos.x);
            return (
                <>
                    <Child />
                    {x}
                </>
            );
        }
        expect(render(<View />).container.textContent).toBe("5");
    });

    it("sees a change made while a new selector is rendered", () => {
        const { store } = createStore();
        const { result, rerender } = renderHook(
            ({ index }) => {
                const text = useLoroValue(store, (s) => s.todos[index].text);
                React.useLayoutEffect(() => {
                    if (index === 0) return;
                    store.setState((s) => {
                        s.todos[index].text = "changed";
                    });
                }, [index]);
                return text;
            },
            { initialProps: { index: 0 } },
        );
        rerender({ index: 1 });
        expect(result.current).toBe("changed");
    });
});

describe("setState of the hooks", () => {
    it("passes its options on", () => {
        vi.useFakeTimers();
        const { doc } = createStore();
        const { LoroProvider, useLoroState, useLoroContext } =
            createLoroContext(testSchema);
        const ephemeralStore = new EphemeralStore();
        const tags = vi.fn();
        const fromStore = renderHook(() =>
            useLoroStore({ doc, schema: testSchema, ephemeralStore }),
        ).result;
        const fromContext = renderHook(
            () => {
                const store = useLoroContext();
                React.useEffect(
                    () => store.subscribe((_, meta) => tags(meta.tags)),
                    [store],
                );
                return useLoroState();
            },
            {
                wrapper: ({ children }) => (
                    <LoroProvider
                        doc={doc}
                        ephemeralStore={new EphemeralStore()}
                    >
                        {children}
                    </LoroProvider>
                ),
            },
        ).result;

        const setters = [
            fromStore.current.setState,
            fromContext.current[1],
        ] as const;
        for (const [i, setState] of setters.entries()) {
            act(() => {
                setState(
                    (s) => {
                        s.pos.x = i + 10;
                    },
                    { finalizeTimeout: 100, tags: "drag" },
                );
            });
            expect(doc.toJSON().pos.x).not.toBe(i + 10);
            act(() => {
                vi.advanceTimersByTime(101);
            });
            expect(doc.toJSON().pos.x).toBe(i + 10);
        }
        expect(tags).toHaveBeenCalledWith(["drag"]);
    });
});

describe("the options of the hooks", () => {
    it("include inferOptions and ignoreUnknownProperties", () => {
        const doc = new LoroDoc();
        doc.getMap("unknown").set("a", 1);
        doc.commit();
        const { LoroProvider, useLoroContext } = createLoroContext(testSchema);
        const options = {
            ignoreUnknownProperties: true,
            inferOptions: { mergeableMapChildContainers: true },
        };
        const { result } = renderHook(() => useLoroContext(), {
            wrapper: ({ children }) => (
                <LoroProvider doc={doc} {...options}>
                    {children}
                </LoroProvider>
            ),
        });
        act(() => {
            result.current.setState((s) => {
                (s as unknown as { unknown: object }).unknown = { list: [1] };
            });
        });
        const list = doc.getMap("unknown").get("list");
        expect(String((list as { id: string }).id)).toContain("unknown");
        renderHook(() => useLoroStore({ doc, schema: testSchema, ...options }));
    });
});

describe("unmounting", () => {
    function Counter({ doc }: { doc: LoroDoc }) {
        const { state, setState } = useLoroStore({
            doc,
            schema: testSchema,
            // A new object every time, like most callers pass.
            initialState: { todos: [] },
        });
        return (
            <button
                onClick={() => {
                    setState((s) => {
                        s.pos.x += 1;
                    });
                }}
            >
                {state.pos.x}
            </button>
        );
    }

    it("stops following the doc", () => {
        vi.useFakeTimers();
        const { doc } = createStore();
        const dispose = vi.spyOn(Mirror.prototype, "dispose");
        const { rerender, unmount } = render(<Counter doc={doc} />);
        rerender(<Counter doc={doc} />);
        vi.runAllTimers();
        expect(dispose).not.toHaveBeenCalled();
        const other = createStore().doc;
        rerender(<Counter doc={other} />);
        vi.runAllTimers();
        expect(dispose).toHaveBeenCalledTimes(1);
        unmount();
        vi.runAllTimers();
        expect(dispose).toHaveBeenCalledTimes(2);
        dispose.mockRestore();
    });

    it("keeps working in StrictMode", () => {
        vi.useFakeTimers();
        const { doc } = createStore();
        const { container } = render(
            <React.StrictMode>
                <Counter doc={doc} />
            </React.StrictMode>,
        );
        vi.runAllTimers();
        act(() => {
            container.querySelector("button")!.click();
        });
        expect(container.textContent).toBe("1");
        act(() => {
            doc.getMap("pos").set("x", 7);
            doc.commit();
        });
        expect(container.textContent).toBe("7");
    });

    it("commits ephemeral values that are not finalized yet", () => {
        vi.useFakeTimers();
        const { doc } = createStore();
        const { result, unmount } = renderHook(() =>
            useLoroStore({
                doc,
                schema: testSchema,
                ephemeralStore: new EphemeralStore(),
            }),
        );
        act(() => {
            result.current.setState((s) => {
                s.pos.x = 9;
            });
        });
        unmount();
        vi.runAllTimers();
        expect(doc.toJSON().pos.x).toBe(9);
    });
});

describe("useLoroAction", () => {
    it("updates the store with the arguments of the call", () => {
        const { doc } = createStore();
        const { LoroProvider, useLoroAction, useLoroSelector } =
            createLoroContext(testSchema);
        const { result } = renderHook(
            () => ({
                rename: useLoroAction((s, index: number, text: string) => {
                    s.todos[index].text = text;
                }),
                first: useLoroSelector((s) => s.todos[0].text),
            }),
            {
                wrapper: ({ children }) => (
                    <LoroProvider doc={doc}>{children}</LoroProvider>
                ),
            },
        );
        act(() => {
            result.current.rename(0, "c");
        });
        expect(result.current.first).toBe("c");
        expect(doc.toJSON().todos[0]).toEqual({ text: "c", done: false });
    });
});
