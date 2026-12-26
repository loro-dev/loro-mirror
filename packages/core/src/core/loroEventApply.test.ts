/* eslint-disable unicorn/consistent-function-scoping */
import { describe, it, expect, vi } from "vitest";
import { LoroDoc, LoroText, LoroList, LoroMap, LoroCounter } from "loro-crdt";
import type { LoroEventBatch } from "loro-crdt";
import { applyEventBatchToState } from "./loroEventApply.js";
import * as immerInstance from "./immer-instance.js";
import { Mirror } from "./mirror.js";

const commitAndAssert = (doc: LoroDoc, getState: () => unknown) => {
    doc.commit();
    expect(getState()).toEqual(doc.toJSON());
};

describe("applyEventBatchToState (inline)", () => {
    it.each([
        "dense",
        "sparse",
        "extra",
        "hidden",
        "symbol",
        "readonly",
        "accessor",
        "length",
        "subclass",
    ])(
        "preserves array descriptors and references for %s ancestors",
        (kind) => {
            const doc = new LoroDoc();
            const text = doc
                .getList("rows")
                .pushContainer(new LoroMap())
                .setContainer("body", new LoroText());
            text.update("a");
            doc.commit();
            let batch: LoroEventBatch | undefined;
            const unsubscribe = doc.subscribe((event) => {
                batch = event;
            });
            text.update("ab");
            doc.commit();
            unsubscribe();
            expect(batch).toBeDefined();
            const rows: unknown[] = [{ body: "a" }, { body: "sibling" }];
            let getterReads = 0;
            switch (kind) {
                case "sparse":
                    Reflect.deleteProperty(rows, "1");
                    break;
                case "extra":
                    Reflect.deleteProperty(rows, "1");
                    Object.defineProperty(rows, "extra", { value: true });
                    break;
                case "hidden":
                    Object.defineProperty(rows, "hidden", { value: true });
                    break;
                case "symbol":
                    Object.defineProperty(rows, Symbol("meta"), {
                        value: true,
                    });
                    break;
                case "readonly":
                    Object.defineProperty(rows, "1", { writable: false });
                    break;
                case "accessor":
                    Object.defineProperty(rows, "1", {
                        get: () => {
                            getterReads++;
                            return "sibling";
                        },
                    });
                    break;
                case "length":
                    Object.defineProperty(rows, "length", { writable: false });
                    break;
                case "subclass":
                    Object.setPrototypeOf(
                        rows,
                        class extends Array {}.prototype,
                    );
                    break;
            }
            const descriptors = Object.getOwnPropertyDescriptors(
                rows as object,
            );
            const before = { rows };
            const defineProperties = vi.spyOn(Object, "defineProperties");
            let after: typeof before;
            try {
                after = applyEventBatchToState(before, batch!);
                if (kind === "dense") {
                    expect(
                        defineProperties.mock.calls.some(([target]) =>
                            Array.isArray(target),
                        ),
                    ).toBe(false);
                }
            } finally {
                defineProperties.mockRestore();
            }
            expect(after.rows[0]).toEqual({ body: "ab" });
            expect(after.rows[0]).not.toBe(rows[0]);
            expect(Object.getOwnPropertyDescriptor(after.rows, "1")).toEqual(
                descriptors[1],
            );
            expect(Object.getOwnPropertyDescriptors(after.rows)).toEqual({
                ...descriptors,
                0: { ...descriptors[0], value: after.rows[0] },
            });
            expect(Object.getOwnPropertyDescriptors(rows)).toEqual(descriptors);
            if (kind === "subclass") {
                const event = batch!.events[0];
                // Force the general path with an equivalent empty text event.
                const general = applyEventBatchToState(before, {
                    ...batch!,
                    events: [
                        ...batch!.events,
                        { ...event, diff: { type: "text", diff: [] } },
                    ],
                });
                expect(Object.getPrototypeOf(after.rows)).toBe(
                    Object.getPrototypeOf(rows),
                );
                expect(Object.getPrototypeOf(after.rows)).toBe(
                    Object.getPrototypeOf(general.rows),
                );
                expect(Object.getOwnPropertyDescriptors(after.rows)).toEqual(
                    Object.getOwnPropertyDescriptors(general.rows),
                );
                expect(after.rows[1]).toBe(rows[1]);
            } else {
                expect(Object.getPrototypeOf(after.rows)).toBe(Array.prototype);
            }
            expect(getterReads).toBe(0);
        },
    );

    it("copies only an existing text path without drafting, preserving snapshots and cid descriptors", () => {
        const doc = new LoroDoc();
        const list = doc.getList("rows");
        const row = list.pushContainer(new LoroMap());
        const text = row.setContainer("text", new LoroText());
        text.update("hello");
        list.pushContainer(new LoroMap()).set("untouched", true);
        doc.commit();
        const mirror = new Mirror({ doc });
        const before = mirror.getState() as { rows: { text: string }[] };
        const descriptor = Object.getOwnPropertyDescriptor(
            before.rows[0],
            "$cid",
        );
        expect(descriptor).toMatchObject({
            enumerable: false,
            writable: false,
        });
        const produce = vi.spyOn(immerInstance, "produce");
        try {
            text.insert(5, " world");
            doc.commit();
            const after = mirror.getState() as typeof before;
            expect(after.rows[0].text).toBe("hello world");
            expect(before.rows[0].text).toBe("hello");
            expect(after.rows).not.toBe(before.rows);
            expect(after.rows[0]).not.toBe(before.rows[0]);
            expect(after.rows[1]).toBe(before.rows[1]);
            expect(
                Object.getOwnPropertyDescriptor(after.rows[0], "$cid"),
            ).toEqual(descriptor);
            // Deterministic work guard: disabling the fast path must fail this test,
            // even if the resulting JSON is still correct. No timing threshold.
            expect(produce).not.toHaveBeenCalled();
        } finally {
            produce.mockRestore();
            mirror.dispose();
        }
    });

    describe("a batch with a single list event", () => {
        const setup = () => {
            const doc = new LoroDoc();
            const root = doc.getMap("root");
            const rows = root.setContainer("rows", new LoroList());
            rows.push("a");
            rows.pushContainer(new LoroMap()).set("n", 1);
            root.setContainer("other", new LoroMap()).set("x", 1);
            doc.commit();
            let state = doc.toJSON() as {
                root: { rows: unknown[]; other: object };
            };
            const produce = vi.spyOn(immerInstance, "produce");
            doc.subscribe((event) => {
                state = applyEventBatchToState(state, event, {
                    getContainerById: (id) => doc.getContainerById(id),
                });
            });
            return { doc, root, rows, produce, getState: () => state };
        };

        it("changes only the list, without drafting", () => {
            const { doc, rows, produce, getState } = setup();
            const before = getState();
            const snapshot = structuredClone(before);
            rows.insert(1, "b");
            rows.delete(0, 1);
            commitAndAssert(doc, getState);

            expect(produce).not.toHaveBeenCalled();
            expect(before).toEqual(snapshot);
            expect(getState().root.other).toBe(before.root.other);
            expect(getState().root.rows[1]).toBe(before.root.rows[1]);
            produce.mockRestore();
        });

        it("reads inserted containers with what was written to them", () => {
            const { doc, rows, produce, getState } = setup();
            const item = rows.insertContainer(0, new LoroMap());
            item.set("n", 2);
            item.setContainer("t", new LoroText()).insert(0, "hi");
            commitAndAssert(doc, getState);

            expect(getState().root.rows[0]).toEqual({ n: 2, t: "hi" });
            expect(produce).not.toHaveBeenCalled();
            produce.mockRestore();
        });

        it("does not lose other events of the batch", () => {
            const { doc, root, rows, getState } = setup();
            rows.push("b");
            root.set("title", "t");
            (rows.get(1) as LoroMap).set("n", 5);
            commitAndAssert(doc, getState);
            expect(getState().root.rows).toEqual(["a", { n: 5 }, "b"]);
        });
    });

    it("matches the general path across local and concurrent imported text edits", () => {
        const doc = new LoroDoc();
        doc.setPeerId("1");
        const rows = doc.getMap("task").setContainer("rows", new LoroList());
        const text = rows
            .pushContainer(new LoroMap())
            .setContainer("body", new LoroText());
        rows.pushContainer(new LoroMap()).set("unchanged", true);
        text.update("seed");
        doc.commit();
        const peer = new LoroDoc();
        peer.setPeerId("2");
        peer.import(doc.export({ mode: "snapshot" }));
        let fast = doc.toJSON();
        let general = doc.toJSON();
        const observations: {
            fast: unknown;
            general: unknown;
            doc: unknown;
            old: unknown;
            oldGeneral: unknown;
            previous: string;
        }[] = [];
        const errors: unknown[] = [];
        const unsub = doc.subscribe((batch) => {
            try {
                const previous = JSON.stringify(fast);
                const old = fast;
                const oldGeneral = general;
                fast = applyEventBatchToState(fast, batch, (id) =>
                    doc.getContainerById(id),
                );
                const event = batch.events[0];
                // An extra empty text delta forces the unchanged general batch path.
                const control =
                    batch.events.length === 1 && event.diff.type === "text"
                        ? {
                              ...batch,
                              events: [
                                  ...batch.events,
                                  {
                                      ...event,
                                      diff: { type: "text" as const, diff: [] },
                                  },
                              ],
                          }
                        : batch;
                general = applyEventBatchToState(general, control, (id) =>
                    doc.getContainerById(id),
                );
                observations.push({
                    fast,
                    general,
                    doc: doc.toJSON(),
                    old,
                    oldGeneral,
                    previous,
                });
            } catch (error) {
                errors.push(error);
            }
        });
        try {
            for (let i = 0; i < 50; i++) {
                text.update(`local ${i} 🦀`);
                doc.commit();
                const peerRow = (
                    peer.getMap("task").get("rows") as LoroList
                ).get(0) as LoroMap;
                (peerRow.get("body") as LoroText).update(`peer ${i} 文本`);
                peer.commit();
                doc.import(
                    peer.export({ mode: "update", from: doc.version() }),
                );
                peer.import(
                    doc.export({ mode: "update", from: peer.version() }),
                );
                expect(peer.toJSON()).toEqual(doc.toJSON());
            }
            // Structural and mixed batches must still initialize/delete correctly.
            const extra = doc
                .getMap("task")
                .setContainer("extra", new LoroText());
            extra.update("new");
            text.update("final");
            doc.commit();
            doc.getMap("task").delete("extra");
            doc.commit();
            // Wasm dispatch may turn callback throws into unhandled rejections.
            // Assert in the test body, including application errors and delivery.
            expect(errors).toEqual([]);
            expect(observations.length).toBeGreaterThanOrEqual(100);
            const assertParity = (
                a: unknown,
                b: unknown,
                oldA: unknown,
                oldB: unknown,
            ) => {
                if (
                    a === null ||
                    typeof a !== "object" ||
                    b === null ||
                    typeof b !== "object"
                ) {
                    expect(a).toEqual(b);
                    return;
                }
                expect(Object.getPrototypeOf(a)).toBe(Object.getPrototypeOf(b));
                expect(Reflect.ownKeys(a)).toEqual(Reflect.ownKeys(b));
                expect(a === oldA).toBe(b === oldB);
                for (const key of Reflect.ownKeys(a)) {
                    const da = Object.getOwnPropertyDescriptor(a, key)!;
                    const db = Object.getOwnPropertyDescriptor(b, key)!;
                    expect({ ...da, value: undefined }).toEqual({
                        ...db,
                        value: undefined,
                    });
                    assertParity(
                        da.value,
                        db.value,
                        oldA && typeof oldA === "object"
                            ? Object.getOwnPropertyDescriptor(oldA, key)?.value
                            : undefined,
                        oldB && typeof oldB === "object"
                            ? Object.getOwnPropertyDescriptor(oldB, key)?.value
                            : undefined,
                    );
                }
            };
            for (const observed of observations) {
                assertParity(
                    observed.fast,
                    observed.general,
                    observed.old,
                    observed.oldGeneral,
                );
                expect(observed.fast).toEqual(observed.general);
                expect(observed.fast).toEqual(observed.doc);
                expect(JSON.stringify(observed.old)).toBe(observed.previous);
            }
        } finally {
            unsub();
        }
    });

    it("syncs map primitives", () => {
        const doc = new LoroDoc();
        let state: Record<string, unknown> = {};
        const unsub = doc.subscribe((b) => {
            state = applyEventBatchToState(state, b, (id) =>
                doc.getContainerById(id),
            );
        });

        const m = doc.getMap("m");
        m.set("a", 1);
        commitAndAssert(doc, () => state);

        m.set("b", 2);
        commitAndAssert(doc, () => state);

        m.delete("a");
        commitAndAssert(doc, () => state);

        unsub();
    });

    it("syncs list operations", async () => {
        const doc = new LoroDoc();
        let state: Record<string, unknown> = {};
        const unsub = doc.subscribe((b) => {
            state = applyEventBatchToState(state, b, (id) =>
                doc.getContainerById(id),
            );
        });

        const l = doc.getList("l");
        l.insert(0, "x");
        commitAndAssert(doc, () => state);

        l.insert(1, "y");
        commitAndAssert(doc, () => state);

        l.delete(0, 1);
        commitAndAssert(doc, () => state);

        unsub();
    });

    it("syncs text updates", async () => {
        const doc = new LoroDoc();
        let state: Record<string, unknown> = {};
        const unsub = doc.subscribe((b) => {
            state = applyEventBatchToState(state, b, (id) =>
                doc.getContainerById(id),
            );
        });

        const t = doc.getText("t");
        t.update("Hello");
        commitAndAssert(doc, () => state);

        t.update("Hello World");
        commitAndAssert(doc, () => state);

        unsub();
    });

    it("syncs nested container in map (text)", async () => {
        const doc = new LoroDoc();
        let state: Record<string, unknown> = {};
        const unsub = doc.subscribe((b) => {
            state = applyEventBatchToState(state, b, (id) =>
                doc.getContainerById(id),
            );
        });

        const m = doc.getMap("m");
        const inner = new LoroText();
        inner.update("Hi");
        m.setContainer("inner", inner);
        commitAndAssert(doc, () => state);

        inner.update("Hello");
        commitAndAssert(doc, () => state);

        unsub();
    });

    it("preserves null values and supports deletes", async () => {
        const doc = new LoroDoc();
        let state: Record<string, unknown> = {};
        const unsub = doc.subscribe((b) => {
            state = applyEventBatchToState(state, b, (id) =>
                doc.getContainerById(id),
            );
        });

        const m = doc.getMap("m");
        // Setting null should persist as a normal value
        m.set("a", null);
        commitAndAssert(doc, () => state);

        // Setting a value then deleting it removes the key
        m.set("a", 42);
        commitAndAssert(doc, () => state);
        m.delete("a");
        commitAndAssert(doc, () => state);

        unsub();
    });

    it("syncs nested container in list (text)", async () => {
        const doc = new LoroDoc();
        let state: Record<string, unknown> = {};
        const unsub = doc.subscribe((b) => {
            state = applyEventBatchToState(state, b, (id) =>
                doc.getContainerById(id),
            );
        });

        const list = doc.getList("list");
        const text = list.insertContainer(0, new LoroText());
        text.update("Item 0");
        commitAndAssert(doc, () => state);

        list.insert(1, "plain");
        commitAndAssert(doc, () => state);

        text.update("Item 0 updated");
        commitAndAssert(doc, () => state);

        unsub();
    });

    it("syncs movable list moves", async () => {
        const doc = new LoroDoc();
        let state: Record<string, unknown> = {};
        const unsub = doc.subscribe((b) => {
            state = applyEventBatchToState(state, b, (id) =>
                doc.getContainerById(id),
            );
        });

        const ml = doc.getMovableList("ml");
        ml.push("a");
        ml.push("b");
        ml.push("c");
        commitAndAssert(doc, () => state);

        ml.move(0, 2); // [b, c, a]
        commitAndAssert(doc, () => state);

        unsub();
    });

    it("handles deep nested paths (map -> list -> map)", async () => {
        const doc = new LoroDoc();
        let state: Record<string, unknown> = {};
        const unsub = doc.subscribe((b) => {
            state = applyEventBatchToState(state, b, (id) =>
                doc.getContainerById(id),
            );
        });

        const rootMap = doc.getMap("root");
        const list = rootMap.setContainer("list", new LoroList());
        const innerMap = list.insertContainer(0, new LoroMap());
        innerMap.set("k", 1);
        commitAndAssert(doc, () => state);

        innerMap.set("k", 2);
        commitAndAssert(doc, () => state);

        unsub();
    });

    it("batches multiple container diffs in one commit", async () => {
        const doc = new LoroDoc();
        let state: Record<string, unknown> = {};
        const unsub = doc.subscribe((b) => {
            state = applyEventBatchToState(state, b, (id) =>
                doc.getContainerById(id),
            );
        });

        const m = doc.getMap("m");
        const t = doc.getText("t");
        const l = doc.getList("l");

        // Multiple operations before a single commit should arrive as one batch
        m.set("a", 1);
        t.update("hello");
        l.push("x");
        doc.commit();
        await Promise.resolve();
        expect(state).toEqual(doc.toJSON());

        unsub();
    });

    it("syncs counter increments", async () => {
        const doc = new LoroDoc();
        let state: Record<string, unknown> = {};
        const unsub = doc.subscribe((b) => {
            state = applyEventBatchToState(state, b, (id) =>
                doc.getContainerById(id),
            );
        });

        const c = doc.getCounter("count");
        c.increment(5);
        commitAndAssert(doc, () => state);

        c.decrement(2);
        commitAndAssert(doc, () => state);

        unsub();
    });

    it("map.clear and list.clear propagate", async () => {
        const doc = new LoroDoc();
        let state: Record<string, unknown> = {};
        const unsub = doc.subscribe((b) => {
            state = applyEventBatchToState(state, b, (id) =>
                doc.getContainerById(id),
            );
        });

        const m = doc.getMap("m");
        m.set("a", 1);
        m.set("b", 2);
        const l = doc.getList("l");
        l.push(1);
        l.push(2);
        commitAndAssert(doc, () => state);

        m.clear();
        l.clear();
        commitAndAssert(doc, () => state);

        unsub();
    });

    it("movable list set/replace and delete in same commit", async () => {
        const doc = new LoroDoc();
        let state: Record<string, unknown> = {};
        const unsub = doc.subscribe((b) => {
            state = applyEventBatchToState(state, b, (id) =>
                doc.getContainerById(id),
            );
        });

        const ml = doc.getMovableList("ml");
        ml.push("x");
        ml.push("y");
        ml.push("z");
        commitAndAssert(doc, () => state);

        // Replace middle with a container and delete last in one commit
        const t = new LoroText();
        t.update("middle");
        ml.setContainer(1, t);
        ml.delete(2, 1);
        commitAndAssert(doc, () => state);

        unsub();
    });

    it("nested counter inside map and list", async () => {
        const doc = new LoroDoc();
        let state: Record<string, unknown> = {};
        const unsub = doc.subscribe((b) => {
            state = applyEventBatchToState(state, b, (id) =>
                doc.getContainerById(id),
            );
        });

        const root = doc.getMap("root");
        const cnt = root.setContainer("cnt", new LoroCounter());
        const lst = root.setContainer("lst", new LoroList());
        const cnt2 = lst.insertContainer(0, new LoroCounter());
        cnt.increment(3);
        cnt2.increment(7);
        commitAndAssert(doc, () => state);

        cnt.decrement(1);
        cnt2.decrement(2);
        commitAndAssert(doc, () => state);

        unsub();
    });

    it("list: multiple container inserts then edits in one batch", async () => {
        const doc = new LoroDoc();
        let state: Record<string, unknown> = {};
        const unsub = doc.subscribe((b) => {
            state = applyEventBatchToState(state, b, (id) =>
                doc.getContainerById(id),
            );
        });

        const l = doc.getList("l");
        const t0 = l.insertContainer(0, new LoroText());
        const t1 = l.insertContainer(1, new LoroText());
        t0.update("A");
        t1.update("B");
        commitAndAssert(doc, () => state);

        t0.update("AA");
        t1.update("BB");
        commitAndAssert(doc, () => state);

        unsub();
    });

    it("text complex edits: splice, delete, applyDelta, mark/unmark", async () => {
        const doc = new LoroDoc();
        let state: Record<string, unknown> = {};
        const unsub = doc.subscribe((b) => {
            state = applyEventBatchToState(state, b, (id) =>
                doc.getContainerById(id),
            );
        });

        const t = doc.getText("t");
        t.insert(0, "Hello");
        t.splice(5, 0, " World");
        commitAndAssert(doc, () => state);

        t.delete(0, 1); // remove 'H'
        commitAndAssert(doc, () => state);

        t.applyDelta([{ retain: 0 }, { insert: "Start: " }]);
        commitAndAssert(doc, () => state);

        // Mark/unmark shouldn't change string content
        doc.configTextStyle({ bold: { expand: "after" } });
        t.mark({ start: 0, end: 3 }, "bold", true);
        t.unmark({ start: 0, end: 3 }, "bold");
        commitAndAssert(doc, () => state);

        unsub();
    });

    it("import updates apply via event (by: import)", async () => {
        const a = new LoroDoc();
        const b = new LoroDoc();
        let state: Record<string, unknown> = {};
        const unsub = b.subscribe((batch) => {
            state = applyEventBatchToState(state, batch, (id) =>
                b.getContainerById(id),
            );
        });

        // author edits on a
        const m = a.getMap("m");
        const l = a.getList("l");
        const t = a.getText("t");
        m.set("x", 1);
        l.push("a");
        l.push("b");
        t.update("hello");
        a.commit();

        const updates = a.export({ mode: "update" });
        b.import(updates);
        await Promise.resolve();
        expect(state).toEqual(b.toJSON());

        unsub();
    });

    it("setting a map key to same value is a no-op (no divergence)", async () => {
        const doc = new LoroDoc();
        let state: Record<string, unknown> = {};
        const unsub = doc.subscribe((b) => {
            state = applyEventBatchToState(state, b);
        });

        const m = doc.getMap("m");
        m.set("k", 1);
        commitAndAssert(doc, () => state);

        // Setting the same value should not emit changes; state should remain in sync
        m.set("k", 1);
        doc.commit();
        await Promise.resolve();
        expect(state).toEqual(doc.toJSON());

        unsub();
    });

    it("map: container replaced with primitive in same commit", async () => {
        const doc = new LoroDoc();
        let state: Record<string, unknown> = {};
        const unsub = doc.subscribe((b) => {
            state = applyEventBatchToState(state, b);
        });

        const m = doc.getMap("m");
        const txt = new LoroText();
        txt.update("A");
        m.setContainer("k", txt);
        // Replace with primitive before commit
        m.set("k", "B");
        commitAndAssert(doc, () => state);

        unsub();
    });

    it("map: primitive replaced with container in same commit", async () => {
        const doc = new LoroDoc();
        let state: Record<string, unknown> = {};
        const unsub = doc.subscribe((b) => {
            state = applyEventBatchToState(state, b);
        });

        const m = doc.getMap("m");
        m.set("k", "B");
        const txt = new LoroText();
        txt.update("C");
        m.setContainer("k", txt);
        commitAndAssert(doc, () => state);

        unsub();
    });

    it("list: insert container then delete it in same commit (no residual)", async () => {
        const doc = new LoroDoc();
        let state: Record<string, unknown> = {};
        const unsub = doc.subscribe((b) => {
            state = applyEventBatchToState(state, b);
        });

        const l = doc.getList("l");
        const t = new LoroText();
        t.update("x");
        l.insertContainer(0, t);
        l.delete(0, 1);
        commitAndAssert(doc, () => state);

        unsub();
    });

    it("random fuzz maintains mirrored state", async () => {
        const doc = new LoroDoc();
        let state: Record<string, unknown> = {};
        const unsub = doc.subscribe((b) => {
            // console.log("state", JSON.stringify(state, null, 2));
            // console.log("batch", JSON.stringify(b, null, 2));
            state = applyEventBatchToState(state, b, (id) =>
                doc.getContainerById(id),
            );
        });

        // Seeded PRNG for reproducibility
        /* eslint-disable unicorn/consistent-function-scoping */
        function mulberry32(seed: number) {
            return function () {
                let t = (seed += 0x6d2b79f5) | 0;
                t = Math.imul(t ^ (t >>> 15), t | 1);
                t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
                return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
            };
        }
        const rnd = mulberry32(0xdecafbad);
        const rand = (n: number) => Math.floor(rnd() * n);
        const chance = (p: number) => rnd() < p;
        const randStr = () =>
            Array.from({ length: rand(6) + 1 }, () =>
                String.fromCharCode(97 + rand(26)),
            ).join("");

        // Root containers
        const maps = [doc.getMap("m0"), doc.getMap("m1")];
        const lists = [doc.getList("l0"), doc.getList("l1")];
        const mlist = doc.getMovableList("ml0");
        const texts = [doc.getText("t0"), doc.getText("t1")];
        const counters = [doc.getCounter("c0"), doc.getCounter("c1")];

        // Track nested containers for later mutations
        const nestedTexts: LoroText[] = [];
        const nestedLists: LoroList[] = [];
        const nestedMaps: LoroMap[] = [];
        const nestedCounters: LoroCounter[] = [];

        const mapSetPrimitive = () => {
            const m = maps[rand(maps.length)];
            const key = `k${rand(6)}`;
            const valueTypes = [
                () => rand(100),
                () => randStr(),
                () => chance(0.5),
                () => null,
            ];
            const v = valueTypes[rand(valueTypes.length)]();
            m.set(key, v as any);
        };

        const mapDelete = () => {
            const m = maps[rand(maps.length)];
            if (m.isDeleted()) {
                return;
            }

            const keys = m.keys();
            if (keys.length === 0) return;
            const k = keys[rand(keys.length)];
            m.delete(k);
        };

        const mapSetContainer = () => {
            const m = maps[rand(maps.length)];
            if (m.isDeleted()) {
                return;
            }

            const key = `c${rand(6)}`;
            const which = rand(4);
            if (which === 0) {
                const t = new LoroText();
                m.setContainer(key, t);
                if (chance(0.8)) t.update(randStr());
                nestedTexts.push(t);
            } else if (which === 1) {
                const l = new LoroList();
                m.setContainer(key, l);
                if (chance(0.8)) l.push(randStr());
                nestedLists.push(l);
            } else if (which === 2) {
                const mm = new LoroMap();
                m.setContainer(key, mm);
                if (chance(0.8)) mm.set("x", rand(10));
                nestedMaps.push(mm);
            } else {
                const c = new LoroCounter();
                m.setContainer(key, c);
                if (chance(0.8)) c.increment(rand(5) + 1);
                nestedCounters.push(c);
            }
        };

        const listOp = () => {
            const isMovable = chance(0.3);
            const list = isMovable ? mlist : lists[rand(lists.length)];
            if (list.isDeleted()) {
                return;
            }

            const len = list.length;
            const doWhat = rand(isMovable ? 4 : 3);
            if (doWhat === 0) {
                // insert primitive
                const idx = rand(len + 1);
                list.insert(idx, chance(0.5) ? randStr() : rand(100));
            } else if (doWhat === 1) {
                // insert container
                const idx = rand(len + 1);
                const pick = rand(3);
                if (pick === 0) {
                    const t = list.insertContainer(idx, new LoroText());
                    if (chance(0.8)) t.update(randStr());
                    nestedTexts.push(t);
                } else if (pick === 1) {
                    const l2 = list.insertContainer(idx, new LoroList());
                    if (chance(0.8)) l2.push(randStr());
                    nestedLists.push(l2);
                } else {
                    const m2 = list.insertContainer(idx, new LoroMap());
                    if (chance(0.8)) m2.set("z", rand(10));
                    nestedMaps.push(m2);
                }
            } else if (doWhat === 2) {
                // delete
                if (len > 0) {
                    const idx = rand(len);
                    list.delete(idx, 1);
                }
            } else {
                // move (movable only)
                if (len > 1 && "move" in (list as any)) {
                    const from = rand(len);
                    let to = rand(len);
                    if (to === from) to = (to + 1) % len;
                    (list as any).move(from, to);
                }
            }
        };

        const textOp = () => {
            const t = chance(0.5)
                ? texts[rand(texts.length)]
                : nestedTexts[rand(nestedTexts.length)] || texts[0];
            if (t.isDeleted()) {
                return;
            }

            const s = t.toString();
            const kind = rand(3);
            if (kind === 0) {
                const pos = rand(s.length + 1);
                t.insert(pos, randStr());
            } else if (kind === 1) {
                if (s.length > 0) {
                    const pos = rand(s.length);
                    const del = Math.min(s.length - pos, 1 + rand(3));
                    t.delete(pos, del);
                }
            } else {
                t.update(randStr());
            }
        };

        const counterOp = () => {
            const c = chance(0.5)
                ? counters[rand(counters.length)]
                : nestedCounters[rand(nestedCounters.length)] || counters[0];
            if (doc.getPathToContainer(c.id) == null) {
                return;
            }

            const delta = (rand(7) + 1) * (chance(0.5) ? 1 : -1);
            if (delta >= 0) c.increment(delta);
            else c.decrement(-delta);
        };

        const nestedMapOp = () => {
            if (nestedMaps.length === 0) return;
            const mm = nestedMaps[rand(nestedMaps.length)];
            if (mm.isDeleted()) {
                return;
            }

            if (chance(0.5)) mm.set(`n${rand(5)}`, rand(10));
            else {
                const ks = mm.keys();
                if (ks.length) mm.delete(ks[rand(ks.length)]);
            }
        };

        const nestedListOp = () => {
            if (nestedLists.length === 0) return;
            const l = nestedLists[rand(nestedLists.length)];
            if (l.isDeleted()) {
                return;
            }

            const len = l.length;
            if (chance(0.5)) l.insert(rand(len + 1), randStr());
            else if (len > 0) l.delete(rand(len), 1);
        };

        // Perform random ops in random-sized commits
        const commits = 1000;
        for (let c = 0; c < commits; c++) {
            const ops = 1 + rand(5);
            for (let i = 0; i < ops; i++) {
                const pick = rand(7);
                switch (pick) {
                    case 0:
                        mapSetPrimitive();
                        break;
                    case 1:
                        mapDelete();
                        break;
                    case 2:
                        mapSetContainer();
                        break;
                    case 3:
                        listOp();
                        break;
                    case 4:
                        textOp();
                        break;
                    case 5:
                        counterOp();
                        break;
                    default:
                        // mutate nested content occasionally
                        if (chance(0.5)) nestedMapOp();
                        else nestedListOp();
                }
            }
            // Commit this batch and validate
            doc.commit();
            await Promise.resolve();
            // console.log(JSON.stringify({ state, doc: doc.toJSON(), updates: doc.exportJsonUpdates() }, null, 2));
            expect(normalize(state)).toEqual(normalize(doc.toJSON()));
        }

        unsub();
    });
});

function normalize(i: Record<string, unknown>): Record<string, unknown> {
    const s = JSON.parse(JSON.stringify(i));
    for (const [k, v] of Object.entries(s)) {
        if (Array.isArray(v)) {
            if (v.length === 0) {
                delete s[k];
            }
        } else if (typeof v === "object" && v !== null) {
            if (Object.keys(v).length === 0) {
                delete s[k];
            }
        } else if (typeof v === "number") {
            if (v === 0) {
                delete s[k];
            }
        } else if (typeof v === "string") {
            if (v === "") {
                delete s[k];
            }
        }
    }

    return s;
}
