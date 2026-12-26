import { describe, expect, it } from "vitest";
import {
    EphemeralStore,
    isContainer,
    LoroDoc,
    LoroList,
    LoroMap,
    type LoroMovableList,
    LoroText,
    type LoroTree,
    UndoManager,
} from "loro-crdt";
import { getMergeableId } from "../src/core/utils.js";
import { Mirror, schema } from "../src/index.js";

const waitForSync = async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
};

function syncDocs(a: LoroDoc, b: LoroDoc) {
    const updateA = a.export({ mode: "update" });
    const updateB = b.export({ mode: "update" });
    a.import(updateB);
    b.import(updateA);
}

const makeSchema = () =>
    schema({
        records: schema.LoroMapRecord(
            schema.LoroMap({
                entries: schema.LoroList(schema.String()),
            }),
        ),
    });

const makeRecordTextSchema = (mergeableMapChildContainers = true) =>
    schema({
        records: schema.LoroMapRecord(schema.LoroMapRecord(schema.String()), {
            mergeableMapChildContainers,
        }),
    });

const makeFixedTextSchema = () =>
    schema({
        root: schema.LoroMap(
            {
                note: schema.LoroMapRecord(schema.String()),
            },
            { mergeableMapChildContainers: true },
        ),
    });

const makeNestedContainerSchema = () =>
    schema({
        root: schema.LoroMap(
            {
                note: schema.LoroMap(
                    {
                        body: schema.LoroText(),
                        tags: schema.LoroList(schema.String()),
                    },
                    { mergeableMapChildContainers: true },
                ),
            },
            { mergeableMapChildContainers: true },
        ),
    });

const makeTextContainerSchema = () =>
    schema({
        root: schema.LoroMap(
            {
                body: schema.LoroText(),
            },
            { mergeableMapChildContainers: true },
        ),
    });

const selectItemId = (item: unknown) => {
    if (item && typeof item === "object" && "id" in item) {
        const id = (item as { id: unknown }).id;
        return typeof id === "string" ? id : "";
    }
    return "";
};

const makeMovableListContainerSchema = () =>
    schema({
        root: schema.LoroMap(
            {
                items: schema.LoroMovableList(
                    schema.LoroMap({
                        id: schema.String(),
                        text: schema.String(),
                    }),
                    selectItemId,
                ),
            },
            { mergeableMapChildContainers: true },
        ),
    });

const makeTreeContainerSchema = () =>
    schema({
        root: schema.LoroMap(
            {
                tree: schema.LoroTree(
                    schema.LoroMap({
                        title: schema.String(),
                    }),
                ),
            },
            { mergeableMapChildContainers: true },
        ),
    });

const makeOptionalFieldSchema = () =>
    schema({
        root: schema.LoroMap(
            {
                note: schema.LoroMap({
                    title: schema.String(),
                    opt: schema.String({ required: false }),
                }),
            },
            { mergeableMapChildContainers: true },
        ),
    });

describe("mergeable map child containers", () => {
    it("keeps old setContainer semantics by default", async () => {
        const docA = new LoroDoc();
        const docB = new LoroDoc();
        const mirrorA = new Mirror({ doc: docA, schema: makeSchema() });
        const mirrorB = new Mirror({ doc: docB, schema: makeSchema() });

        mirrorA.setState({
            records: { note: { entries: ["A"] } },
        });
        mirrorB.setState({
            records: { note: { entries: ["B"] } },
        });

        syncDocs(docA, docB);
        await waitForSync();

        const stateA = mirrorA.getState();
        const stateB = mirrorB.getState();
        const entriesA = stateA.records.note.entries;
        const entriesB = stateB.records.note.entries;

        expect(entriesA).toEqual(entriesB);
        expect(entriesA).toHaveLength(1);
        expect(["A", "B"]).toContain(entriesA[0]);
    });

    it("merges concurrent first creation when enabled", async () => {
        const docA = new LoroDoc();
        const docB = new LoroDoc();
        const options = { mergeableMapChildContainers: true };
        const mirrorA = new Mirror({
            doc: docA,
            schema: makeSchema(),
            inferOptions: options,
        });
        const mirrorB = new Mirror({
            doc: docB,
            schema: makeSchema(),
            inferOptions: options,
        });

        mirrorA.setState({
            records: { note: { entries: ["A"] } },
        });
        mirrorB.setState({
            records: { note: { entries: ["B"] } },
        });

        syncDocs(docA, docB);
        await waitForSync();

        const stateA = mirrorA.getState();
        const stateB = mirrorB.getState();
        const entriesA = [...stateA.records.note.entries].sort();
        const entriesB = [...stateB.records.note.entries].sort();

        expect(entriesA).toEqual(["A", "B"]);
        expect(entriesB).toEqual(["A", "B"]);
    });

    it("uses parent map options for non-Any catchall child containers", async () => {
        const docA = new LoroDoc();
        const docB = new LoroDoc();
        const mirrorA = new Mirror({
            doc: docA,
            schema: makeRecordTextSchema(),
        });
        const mirrorB = new Mirror({
            doc: docB,
            schema: makeRecordTextSchema(),
        });

        mirrorA.setState({
            records: { note: { title: "A" } },
        });
        mirrorB.setState({
            records: { note: { body: "B" } },
        });

        syncDocs(docA, docB);
        await waitForSync();

        expect(mirrorA.getState().records.note.title).toBe("A");
        expect(mirrorA.getState().records.note.body).toBe("B");
        expect(mirrorB.getState().records.note.title).toBe("A");
        expect(mirrorB.getState().records.note.body).toBe("B");
    });

    it("uses parent map options for fixed child containers", async () => {
        const docA = new LoroDoc();
        const docB = new LoroDoc();
        const mirrorA = new Mirror({
            doc: docA,
            schema: makeFixedTextSchema(),
        });
        const mirrorB = new Mirror({
            doc: docB,
            schema: makeFixedTextSchema(),
        });

        mirrorA.setState({
            root: { note: { title: "A" } },
        });
        mirrorB.setState({
            root: { note: { body: "B" } },
        });

        syncDocs(docA, docB);
        await waitForSync();

        expect(mirrorA.getState().root.note.title).toBe("A");
        expect(mirrorA.getState().root.note.body).toBe("B");
        expect(mirrorB.getState().root.note.title).toBe("A");
        expect(mirrorB.getState().root.note.body).toBe("B");
    });

    it("merges schema opted-in nested grandchildren on concurrent first creation", async () => {
        const docA = new LoroDoc();
        const docB = new LoroDoc();
        const mirrorA = new Mirror({
            doc: docA,
            schema: makeNestedContainerSchema(),
        });
        const mirrorB = new Mirror({
            doc: docB,
            schema: makeNestedContainerSchema(),
        });

        mirrorA.setState({
            root: { note: { body: "A", tags: [] } },
        });
        mirrorB.setState({
            root: { note: { body: "", tags: ["B"] } },
        });

        syncDocs(docA, docB);
        await waitForSync();

        expect(mirrorA.getState().root.note.body).toBe("A");
        expect(mirrorB.getState().root.note.body).toBe("A");
        expect(mirrorA.getState().root.note.tags).toEqual(["B"]);
        expect(mirrorB.getState().root.note.tags).toEqual(["B"]);
    });

    it("can edit an empty mergeable child created by an earlier setState", () => {
        const doc = new LoroDoc();
        const mirror = new Mirror({
            doc,
            schema: makeRecordTextSchema(),
        });

        mirror.setState({
            records: { note: {} },
        });

        expect(() => {
            mirror.setState({
                records: { note: { title: "later" } },
            });
        }).not.toThrow();
        expect(mirror.getState().records.note.title).toBe("later");
    });

    it("merges concurrent first creation for LoroText fields", async () => {
        const docA = new LoroDoc();
        const docB = new LoroDoc();
        const mirrorA = new Mirror({
            doc: docA,
            schema: makeTextContainerSchema(),
        });
        const mirrorB = new Mirror({
            doc: docB,
            schema: makeTextContainerSchema(),
        });

        mirrorA.setState({
            root: { body: "A" },
        });
        mirrorB.setState({
            root: { body: "B" },
        });

        syncDocs(docA, docB);
        await waitForSync();

        const bodyA = mirrorA.getState().root.body;
        const bodyB = mirrorB.getState().root.body;
        const bodyContainer = docA.getMap("root").get("body");

        expect(isContainer(bodyContainer)).toBe(true);
        if (!isContainer(bodyContainer)) {
            throw new Error("Expected LoroText to be stored as a container");
        }
        expect(bodyContainer.kind()).toBe("Text");
        expect(bodyA).toHaveLength(2);
        expect(bodyA).toContain("A");
        expect(bodyA).toContain("B");
        expect(bodyB).toBe(bodyA);
    });

    it("merges concurrent first creation for LoroMovableList fields", async () => {
        const docA = new LoroDoc();
        const docB = new LoroDoc();
        const mirrorA = new Mirror({
            doc: docA,
            schema: makeMovableListContainerSchema(),
        });
        const mirrorB = new Mirror({
            doc: docB,
            schema: makeMovableListContainerSchema(),
        });

        mirrorA.setState({
            root: { items: [{ id: "a", text: "A" }] },
        });
        mirrorB.setState({
            root: { items: [{ id: "b", text: "B" }] },
        });

        syncDocs(docA, docB);
        await waitForSync();

        const itemsA = mirrorA
            .getState()
            .root.items.map((item) => ({ id: item.id, text: item.text }))
            .sort((left, right) => left.id.localeCompare(right.id));
        const itemsB = mirrorB
            .getState()
            .root.items.map((item) => ({ id: item.id, text: item.text }))
            .sort((left, right) => left.id.localeCompare(right.id));
        const listContainer = docA.getMap("root").get("items");

        expect(isContainer(listContainer)).toBe(true);
        if (!isContainer(listContainer)) {
            throw new Error(
                "Expected LoroMovableList to be stored as a container",
            );
        }
        expect(listContainer.kind()).toBe("MovableList");
        expect(itemsA).toEqual([
            { id: "a", text: "A" },
            { id: "b", text: "B" },
        ]);
        expect(itemsB).toEqual(itemsA);
    });

    it("merges concurrent first creation for LoroTree fields", async () => {
        const docA = new LoroDoc();
        const docB = new LoroDoc();
        const mirrorA = new Mirror({
            doc: docA,
            schema: makeTreeContainerSchema(),
        });
        const mirrorB = new Mirror({
            doc: docB,
            schema: makeTreeContainerSchema(),
        });

        mirrorA.setState({
            root: {
                tree: [{ id: "", data: { title: "A" }, children: [] }],
            },
        });
        mirrorB.setState({
            root: {
                tree: [{ id: "", data: { title: "B" }, children: [] }],
            },
        });

        syncDocs(docA, docB);
        await waitForSync();

        const titlesA = mirrorA
            .getState()
            .root.tree.map((node) => node.data.title)
            .sort();
        const titlesB = mirrorB
            .getState()
            .root.tree.map((node) => node.data.title)
            .sort();
        const treeContainer = docA.getMap("root").get("tree");

        expect(isContainer(treeContainer)).toBe(true);
        if (!isContainer(treeContainer)) {
            throw new Error("Expected LoroTree to be stored as a container");
        }
        expect(treeContainer.kind()).toBe("Tree");
        expect(titlesA).toEqual(["A", "B"]);
        expect(titlesB).toEqual(["A", "B"]);
    });

    it("skips explicit undefined fields without writing nulls or diverging", () => {
        const doc = new LoroDoc();
        const mirror = new Mirror({
            doc,
            schema: makeOptionalFieldSchema(),
            checkStateConsistency: true,
        });

        mirror.setState({
            root: {
                note: {
                    title: "x",
                    opt: undefined,
                },
            },
        });

        const noteAfterFirstWrite = doc.getMap("root").get("note");
        expect(isContainer(noteAfterFirstWrite)).toBe(true);
        if (!isContainer(noteAfterFirstWrite)) {
            throw new Error("Expected note to be stored as a container");
        }
        expect(noteAfterFirstWrite.toJSON()).toEqual({
            title: "x",
        });
        expect(() => {
            mirror.setState({
                root: {
                    note: {
                        title: "y",
                        opt: undefined,
                    },
                },
            });
        }).not.toThrow();
        const noteAfterSecondWrite = doc.getMap("root").get("note");
        expect(isContainer(noteAfterSecondWrite)).toBe(true);
        if (!isContainer(noteAfterSecondWrite)) {
            throw new Error("Expected note to be stored as a container");
        }
        expect(noteAfterSecondWrite.toJSON()).toEqual({
            title: "y",
        });
    });

    it("lets parent map options override global mergeable defaults", async () => {
        const docA = new LoroDoc();
        const docB = new LoroDoc();
        const options = { mergeableMapChildContainers: true };
        const mirrorA = new Mirror({
            doc: docA,
            schema: makeRecordTextSchema(false),
            inferOptions: options,
        });
        const mirrorB = new Mirror({
            doc: docB,
            schema: makeRecordTextSchema(false),
            inferOptions: options,
        });

        mirrorA.setState({
            records: { note: { title: "A" } },
        });
        mirrorB.setState({
            records: { note: { body: "B" } },
        });

        syncDocs(docA, docB);
        await waitForSync();

        const stateA = mirrorA.getState().records.note;
        const stateB = mirrorB.getState().records.note;
        const visibleValues = [stateA.title, stateA.body].filter(
            (value): value is string => typeof value === "string",
        );

        expect(stateA).toEqual(stateB);
        expect(visibleValues).toHaveLength(1);
        expect(["A", "B"]).toContain(visibleValues[0]);
    });

    it("does not replace existing regular containers when mergeable creation is enabled", () => {
        const doc = new LoroDoc();
        const records = doc.getMap("records");
        const note = records.setContainer("note", new LoroMap());
        const entries = note.setContainer("entries", new LoroList());
        entries.push("old");
        const noteId = note.id;
        const entriesId = entries.id;

        const mirror = new Mirror({
            doc,
            schema: makeSchema(),
            inferOptions: { mergeableMapChildContainers: true },
        });

        mirror.setState({
            records: { note: { entries: ["old", "new"] } },
        });

        const noteAfter = records.get("note");
        const entriesAfter = note.get("entries");

        expect(isContainer(noteAfter)).toBe(true);
        expect(isContainer(entriesAfter)).toBe(true);
        if (!isContainer(noteAfter) || !isContainer(entriesAfter)) {
            throw new Error("Expected regular containers to be preserved");
        }
        expect(noteAfter.id).toBe(noteId);
        expect(entriesAfter.id).toBe(entriesId);
        expect(entries.toArray()).toEqual(["old", "new"]);
    });

    it("deletes an occupied slot before ensuring a mergeable container", () => {
        const doc = new LoroDoc();
        const records = doc.getMap("records");
        records.set("note", "legacy");

        const mirror = new Mirror({
            doc,
            schema: makeRecordTextSchema(),
        });

        mirror.setState({
            records: { note: { title: "new" } },
        });

        const note = records.get("note");
        expect(isContainer(note)).toBe(true);
        if (!isContainer(note)) {
            throw new Error("Expected a mergeable container");
        }
        expect(note.id).toContain("root-");
        expect(mirror.getState().records.note.title).toBe("new");
    });

    it.each(["LoroList", "LoroMovableList"] as const)(
        "creates a %s whose items are identified by $cid",
        (kind) => {
            const doc = new LoroDoc();
            const mirror = new Mirror({
                doc,
                schema: schema({
                    root: schema.LoroMap(
                        {
                            items: schema[kind](
                                schema.LoroMap({ text: schema.String() }),
                                (item) => item.$cid,
                            ),
                        },
                        { mergeableMapChildContainers: true },
                    ),
                }),
                checkStateConsistency: true,
            });

            // New items have no $cid yet.
            mirror.setState({
                root: { items: [{ text: "a" }, { text: "b" }] },
            });

            expect(doc.toJSON()).toEqual({
                root: { items: [{ text: "a" }, { text: "b" }] },
            });
        },
    );

    it("recreates a deleted list with repeated primitive items", () => {
        const doc = new LoroDoc();
        const mirror = new Mirror({
            doc,
            schema: schema({
                root: schema.LoroMap(
                    {
                        tags: schema.LoroList(schema.String(), (tag) => tag, {
                            required: false,
                        }),
                    },
                    { mergeableMapChildContainers: true },
                ),
            }),
        });
        mirror.setState({ root: { tags: ["a"] } });
        mirror.setState((s) => {
            s.root.tags = undefined;
        });

        mirror.setState((s) => {
            s.root.tags = ["a", "a"];
        });

        expect(doc.toJSON()).toEqual({
            root: { tags: ["a", "a"] },
        });
    });

    it("restores deleted lists and text exactly once on undo", () => {
        const doc = new LoroDoc();
        const undo = new UndoManager(doc, { mergeInterval: 0 });
        const mirror = new Mirror({
            doc,
            schema: schema({
                records: schema.LoroMapRecord(
                    schema.LoroMap(
                        {
                            tags: schema.LoroList(schema.String()),
                            note: schema.LoroText(),
                        },
                        { mergeableMapChildContainers: true },
                    ),
                    { mergeableMapChildContainers: true },
                ),
            }),
        });
        const records = { x: { tags: ["a"], note: "hi" } };
        mirror.setState({ records });
        mirror.setState((s) => {
            delete s.records.x;
        });

        undo.undo();

        expect(doc.toJSON()).toEqual({ records });
        expect(mirror.getState()).toEqual({ records });
    });

    /**
     * Two peers start from nothing, each write one of these lists concurrently,
     * merge, and then one of them writes another. All combinations.
     */
    it.each(["LoroList", "LoroMovableList"] as const)(
        "%s: writes after any concurrent creation reach both peers",
        (kind) => {
            const testSchema = schema({
                root: schema.LoroMap(
                    {
                        items: schema[kind](
                            schema.LoroMap({ id: schema.String() }),
                            (item) => item.id,
                            { required: false },
                        ),
                    },
                    { mergeableMapChildContainers: true },
                ),
            });
            const createPeer = (peerId: `${number}`) => {
                const doc = new LoroDoc();
                doc.setPeerId(peerId);
                const mirror = new Mirror({ doc, schema: testSchema });
                const write = (ids: string[] | undefined) => {
                    mirror.setState({
                        root: { items: ids?.map((id) => ({ id })) },
                    });
                };
                return { doc, mirror, write };
            };
            const lists = [undefined, [], ["a"], ["b"], ["a", "b"], ["b", "a"]];
            const failures: string[] = [];
            for (const first of lists) {
                for (const second of lists) {
                    for (const next of lists) {
                        const a = createPeer("1");
                        const b = createPeer("2");
                        a.write(first);
                        b.write(second);
                        syncDocs(a.doc, b.doc);
                        a.write(next);
                        syncDocs(a.doc, b.doc);

                        const want = JSON.stringify(
                            next ? { items: next.map((id) => ({ id })) } : {},
                        );
                        const got = {
                            stateA: a.mirror.getState().root,
                            docA: a.doc.toJSON().root,
                            stateB: b.mirror.getState().root,
                            docB: b.doc.toJSON().root,
                        };
                        for (const [where, value] of Object.entries(got)) {
                            const actual = JSON.stringify(value);
                            if (actual === want) continue;
                            failures.push(
                                `${JSON.stringify([first, second, next])} ${where}: ${actual}`,
                            );
                        }
                    }
                }
            }
            expect(failures).toEqual([]);
        },
    );
});

describe("a deleted mergeable container that is set again", () => {
    const row = schema.LoroMap({ id: schema.String(), x: schema.Number() });
    const cases = {
        map: {
            slot: schema.LoroMap({ row, ui: schema.Ignore() }),
            value: { row: { id: "i", x: 1 } },
            edit: (slot: LoroMap) => {
                (slot.get("row") as LoroMap).set("x", 2);
            },
            result: { row: { id: "i", x: 2 } },
        },
        list: {
            slot: schema.LoroList(row),
            value: [{ id: "i", x: 1 }],
            edit: (slot: LoroList) => {
                (slot.get(0) as LoroMap).set("x", 2);
            },
            result: [{ id: "i", x: 2 }],
        },
        "movable list": {
            slot: schema.LoroMovableList(row, (item) => item.id),
            value: [{ id: "i", x: 1 }],
            edit: (slot: LoroMovableList) => {
                (slot.get(0) as LoroMap).set("x", 2);
            },
            result: [{ id: "i", x: 2 }],
        },
        tree: {
            slot: schema.LoroTree(row),
            value: [{ id: "", data: { id: "i", x: 1 }, children: [] }],
            edit: (slot: LoroTree) => {
                slot.roots()[0].data.set("x", 2);
            },
            result: [
                expect.objectContaining({ data: { id: "i", x: 2 } }) as object,
            ],
        },
        text: {
            slot: schema.LoroText(),
            value: "ab",
            edit: (slot: LoroText) => {
                slot.insert(2, "c");
            },
            result: "abc",
        },
    };

    const setup = (name: keyof typeof cases) => {
        const { slot, value, edit, result } = cases[name];
        const def = schema({
            m: schema.LoroMap(
                { slot: schema.Any() },
                { mergeableMapChildContainers: true },
            ),
        });
        // The cases differ in type, which only matters for what is passed below.
        def.definition.m.definition.slot = slot as never;
        const peers = [1, 2].map((id) => {
            const doc = new LoroDoc();
            doc.setPeerId(id);
            return doc;
        });
        const [a, b] = peers;
        const ma = new Mirror({ doc: a, schema: def });
        ma.setState({ m: { slot: value } } as never);
        b.import(a.export({ mode: "snapshot" }));
        const mb = new Mirror({ doc: b, schema: def });
        const remove = (mirror: typeof ma) => {
            mirror.setState((s) => {
                delete s.m.slot;
            });
        };
        const editDirectly = (doc: LoroDoc) => {
            edit(doc.getMap("m").get("slot") as never);
            doc.commit();
        };
        return { a, b, ma, mb, remove, editDirectly, result };
    };
    const names = Object.keys(cases) as (keyof typeof cases)[];

    it.each(names)("keeps what a peer edits in it: %s", (name) => {
        const { a, b, ma, mb, remove, editDirectly, result } = setup(name);
        const saved = ma.getState().m.slot;
        remove(ma);
        editDirectly(b);
        ma.setState({ m: { slot: saved } });
        expect(ma.getState().m.slot).toEqual(saved);
        syncDocs(a, b);
        for (const mirror of [ma, mb]) {
            expect(mirror.getState().m.slot).toEqual(result);
            mirror.checkStateConsistency();
        }
    });

    it.each(names)("is not repeated if two peers do it: %s", (name) => {
        const { a, b, ma, mb, remove } = setup(name);
        const saved = [ma, mb].map((mirror) => mirror.getState().m.slot);
        remove(ma);
        syncDocs(a, b);
        ma.setState({ m: { slot: saved[0] } });
        mb.setState({ m: { slot: saved[1] } });
        syncDocs(a, b);
        expect(ma.getState().m.slot).toEqual(saved[0]);
        expect(mb.getState().m.slot).toEqual(saved[0]);
    });

    it("keeps a field in the doc that the schema ignores", () => {
        const { a, ma, remove } = setup("map");
        (a.getMap("m").get("slot") as LoroMap).set("ui", "old client");
        a.commit();
        const saved = ma.getState().m.slot;
        remove(ma);
        ma.setState({ m: { slot: saved } });
        expect(a.toJSON().m.slot.ui).toBe("old client");
    });

    it("contains only what is set, not what it contained before", () => {
        const { a, ma, remove } = setup("list");
        remove(ma);
        ma.setState({ m: { slot: [{ id: "j", x: 5 }] } });
        expect(a.toJSON().m.slot).toEqual([{ id: "j", x: 5 }]);
        remove(ma);
        ma.setState({ m: { slot: [] } });
        expect(a.toJSON().m.slot).toEqual([]);
    });
});

describe("restoring a mergeable container runs no code of the application while writing", () => {
    const date = schema.String().transform({
        decode: (value) => new Date(value),
        encode: (value: Date) => value.toISOString(),
    });
    const toKey = (value: unknown) => (value as Date).toISOString();
    const mergeable = { mergeableMapChildContainers: true };
    const fork = (doc: LoroDoc) => {
        const peer = new LoroDoc();
        peer.import(doc.export({ mode: "snapshot" }));
        return peer;
    };

    it("handles old content without a field that the idSelector needs", () => {
        const doc = new LoroDoc();
        const restored = schema.LoroList(
            schema.LoroMap({
                x: schema.Number(),
                key: schema.String({ defaultValue: "default" }),
            }),
            (item) => item.key.toUpperCase(),
            { required: false },
        );
        const def = schema({
            rows: schema.LoroList(schema.LoroMap({ x: schema.Number() })),
            m: schema.LoroMap({ restored }, mergeable),
        });
        const old = doc.getMap("m").ensureMergeableList("restored");
        old.insertContainer(0, new LoroMap()).set("x", 0);
        doc.commit();
        const mirror = new Mirror({ doc, schema: def });
        mirror.setState((s) => {
            delete s.m.restored;
        });
        mirror.setState({ m: { restored: [{ x: 0, key: "default" }] } });
        expect(mirror.getState().m.restored).toEqual([
            { x: 0, key: "default" },
        ]);
        mirror.checkStateConsistency();
    });

    it("handles old content that cannot be decoded or encoded", () => {
        const doc = new LoroDoc();
        const json = schema.String().transform({
            decode: (value) => JSON.parse(value) as number[],
            encode: (value: number[]) => JSON.stringify(value),
        });
        const slot = schema.LoroMap(
            {
                date,
                json,
                dates: schema.LoroList(date, toKey),
            },
            { required: false },
        );
        const map = doc.getMap("m").ensureMergeableMap("slot");
        map.set("date", "bad");
        map.set("json", "{bad");
        map.ensureMergeableList("dates").push("bad");
        doc.getMap("m").delete("slot");
        doc.commit();
        const mirror = new Mirror({
            doc,
            schema: schema({ m: schema.LoroMap({ slot }, mergeable) }),
        });
        const value = { date: new Date(0), json: [1], dates: [new Date(1)] };
        mirror.setState({ m: { slot: value } });
        expect(doc.toJSON().m.slot).toEqual({
            date: new Date(0).toISOString(),
            json: "[1]",
            dates: [new Date(1).toISOString()],
        });
        mirror.checkStateConsistency();
    });

    it.each(["List", "MovableList"] as const)(
        "writes nothing for transformed items that are the same: %s",
        (kind) => {
            const doc = new LoroDoc();
            const slot =
                kind === "List"
                    ? schema.LoroList(date, toKey)
                    : schema.LoroMovableList(date, toKey);
            const def = schema({
                m: schema.LoroMap({ slot: schema.Any() }, mergeable),
            });
            def.definition.m.definition.slot = slot as never;
            const mirror = new Mirror({ doc, schema: def });
            mirror.setState({ m: { slot: [new Date(0), new Date(5)] } });
            const peer = fork(doc);
            const saved = mirror.getState().m.slot;
            mirror.setState((s) => {
                delete s.m.slot;
            });
            const list = peer.getMap("m").get("slot") as LoroMovableList;
            const later = new Date(1000).toISOString();
            if (kind === "List") list.insert(2, later);
            else list.set(0, later);
            const before = doc.opCount();
            mirror.setState({ m: { slot: saved } });
            // Only the one that puts it back.
            expect(doc.opCount()).toBe(before + 1);
            syncDocs(doc, peer);
            expect(doc.toJSON().m.slot).toEqual(list.toJSON());
            expect(list.toJSON()).toContain(later);
        },
    );

    it("keeps other containers if the new value cannot be encoded", () => {
        const doc = new LoroDoc();
        const slot = schema.LoroMap({ date }, { required: false });
        const mirror = new Mirror({
            doc,
            schema: schema({
                rows: schema.LoroList(schema.LoroMap({ x: schema.Number() })),
                m: schema.LoroMap({ slot }, mergeable),
            }),
        });
        mirror.setState({
            rows: [{ x: 1 }],
            m: { slot: { date: new Date(0) } },
        });
        mirror.setState((s) => {
            delete s.m.slot;
        });
        const { $cid } = mirror.getState().rows[0];
        const before = doc.opCount();
        expect(() => {
            mirror.setState({ rows: [], m: { slot: { date: new Date("x") } } });
        }).toThrow();
        expect(doc.opCount()).toBe(before);
        expect(mirror.getState().rows[0].$cid).toBe($cid);
    });

    it("stores a field that is set to its default", () => {
        const doc = new LoroDoc();
        const slot = schema.LoroMap(
            { x: schema.Number({ defaultValue: 5 }), y: schema.Number() },
            { required: false },
        );
        const mirror = new Mirror({
            doc,
            schema: schema({ m: schema.LoroMap({ slot }, mergeable) }),
        });
        const remove = () => {
            mirror.setState((s) => {
                delete s.m.slot;
            });
        };
        mirror.setState({ m: { slot: { y: 8 } } } as never);
        const saved = mirror.getState().m.slot;
        remove();
        // Nobody set `x` in this one: it only shows the default.
        mirror.setState({ m: { slot: saved } });
        expect(doc.toJSON().m.slot).toEqual({ y: 8 });
        remove();
        mirror.setState({ m: { slot: { x: 5, y: 9 } } });
        expect(doc.toJSON().m.slot).toEqual({ x: 5, y: 9 });
    });

    it("handles an old tree node that cannot be decoded", () => {
        const doc = new LoroDoc();
        const json = schema.String().transform({
            decode: (value) => JSON.parse(value) as number,
            encode: (value: number) => JSON.stringify(value),
        });
        const map = doc.getMap("m");
        map.ensureMergeableTree("t").createNode().data.set("json", "{bad");
        map.delete("t");
        doc.commit();
        const t = schema.LoroTree(schema.LoroMap({ json }), {
            required: false,
        });
        const mirror = new Mirror({
            doc,
            schema: schema({ m: schema.LoroMap({ t }, mergeable) }),
        });
        const node = { id: "", data: { json: 1 }, children: [] };
        mirror.setState({ m: { t: [node] } } as never);
        expect(doc.toJSON().m.t).toMatchObject([{ meta: { json: "1" } }]);
    });

    it("writes to the regular container that an ephemeral null covers", () => {
        const doc = new LoroDoc();
        doc.getMap("m").setContainer("slot", new LoroMap()).set("x", 1);
        doc.getList("rows").pushContainer(new LoroMap()).set("x", 1);
        doc.commit();
        const row = schema.LoroMap({ x: schema.Number() });
        const slot = schema.LoroMap(
            { x: schema.Number() },
            { required: false },
        );
        const mirror = new Mirror({
            doc,
            ephemeralStore: new EphemeralStore(),
            schema: schema({
                rows: schema.LoroList(row),
                m: schema.LoroMap({ slot }, mergeable),
            }),
        });
        mirror.setState((s) => {
            s.m.slot = null as never;
        });
        mirror.setState((s) => {
            s.m.slot = { x: 2 } as never;
        });
        const expected = { rows: [{ x: 1 }], m: { slot: { x: 2 } } };
        expect(doc.toJSON()).toEqual(expected);
        expect(mirror.getState()).toEqual(expected);
    });

    it.each([{ theme: "light" }, ["light"]])(
        "does not write a default that is an object over what a peer sets: %j",
        (defaultValue) => {
            const pref = schema
                .String({ defaultValue: defaultValue as never })
                .transform({
                    decode: (value) => JSON.parse(value) as object,
                    encode: (value: unknown) => JSON.stringify(value),
                });
            const slot = schema.LoroMap(
                { pref, y: schema.Number() },
                { required: false },
            );
            const def = schema({ m: schema.LoroMap({ slot }, mergeable) });
            const doc = new LoroDoc();
            const mirror = new Mirror({ doc, schema: def });
            mirror.setState({ m: { slot: { y: 8 } } } as never);
            const saved = mirror.getState().m.slot;
            const peer = fork(doc);
            mirror.setState((s) => {
                delete s.m.slot;
            });
            (peer.getMap("m").get("slot") as LoroMap).set("pref", '"dark"');
            const before = doc.opCount();
            mirror.setState({ m: { slot: saved } });
            expect(doc.opCount()).toBe(before + 1);
            syncDocs(doc, peer);
            expect(mirror.getState().m.slot).toEqual({ pref: "dark", y: 8 });
        },
    );

    describe("handles a field that was a container before it got a transform", () => {
        const json = schema.String().transform({
            decode: (value) => JSON.parse(value) as object,
            encode: (value: object) => JSON.stringify(value),
        });
        const olds = {
            Map: () => {
                const map = new LoroMap();
                map.set("x", 1);
                return map;
            },
            List: () => {
                const list = new LoroList();
                list.push(1);
                return list;
            },
            Text: () => {
                const text = new LoroText();
                text.insert(0, "old");
                return text;
            },
        };
        // The values of `json` include those that the old containers show.
        const values = [
            {
                field: date,
                value: new Date(0),
                stored: "1970-01-01T00:00:00.000Z",
            },
            { field: json, value: { x: 1 }, stored: '{"x":1}' },
            { field: json, value: { x: 2 }, stored: '{"x":2}' },
            { field: json, value: [1], stored: "[1]" },
        ];
        const cases = Object.entries(olds).flatMap(([kind, create]) =>
            values.map((value) => ({ kind, create, ...value })),
        );

        it.each(
            cases.flatMap((x) => [
                { ...x, isDeleted: true },
                // A mirror cannot be opened if it shows a text that is not JSON.
                ...(x.kind === "Text" ? [] : [{ ...x, isDeleted: false }]),
            ]),
        )(
            "$kind to $stored, if deleted: $isDeleted",
            ({ create, field, value, stored, isDeleted }) => {
                const doc = new LoroDoc();
                const map = doc.getMap("m");
                const old = map.ensureMergeableMap("slot");
                old.setContainer("field", create());
                const list = old.ensureMergeableList("list");
                list.pushContainer(create());
                old.ensureMergeableTree("tree")
                    .createNode()
                    .data.setContainer("field", create());
                if (isDeleted) map.delete("slot");
                doc.commit();
                const slot = schema.LoroMap(
                    {
                        field: field as typeof json,
                        list: schema.LoroList(field as typeof json),
                        tree: schema.LoroTree(
                            schema.LoroMap({ field: field as typeof json }),
                        ),
                    },
                    { required: false },
                );
                const def = schema({ m: schema.LoroMap({ slot }, mergeable) });
                const mirror = new Mirror({ doc, schema: def });
                const node = { id: "", data: { field: value }, children: [] };
                mirror.setState({
                    m: { slot: { field: value, list: [value], tree: [node] } },
                } as never);
                expect(doc.toJSON().m.slot).toMatchObject({
                    field: stored,
                    list: [stored],
                    tree: [{ meta: { field: stored } }],
                });
                const reopened = new Mirror({ doc, schema: def });
                expect(reopened.getState()).toEqual(mirror.getState());
            },
        );
    });

    it("keeps ignored list items that are containers", () => {
        const doc = new LoroDoc();
        const list = doc.getMap("m").ensureMergeableList("slot");
        list.pushContainer(new LoroMap()).set("x", 1);
        doc.getMap("m").delete("slot");
        doc.commit();
        const slot = schema.LoroList(schema.Ignore(), undefined, {
            required: false,
        });
        const def = schema({ m: schema.LoroMap({ slot }, mergeable) });
        const mirror = new Mirror({ doc, schema: def });
        mirror.setState({ m: { slot: [{}, { x: 1 }] } });
        expect(doc.toJSON().m.slot).toEqual([{}, { x: 1 }]);
    });

    it("derives the same ids as Loro", () => {
        const parts = [
            "a",
            ">",
            "/",
            "\\",
            "\0",
            "$",
            "@",
            ":",
            "🤝",
            "",
            "\n",
        ];
        for (const key of parts.flatMap((a) => parts.map((b) => a + b))) {
            const doc = new LoroDoc();
            doc.setPeerId("18446744073709551000");
            // A root cannot have some of these names, and Loro uses "🤝:" for its own.
            const root = doc.getMap(
                `m${key.replaceAll("/", "").replaceAll("\0", "")}`,
            );
            for (let i = 0; i < 40; i++) root.set("counter", i);
            const map = root.ensureMergeableMap(key);
            const list = map.ensureMergeableList(key);
            const item = list.pushContainer(new LoroMap());
            const text = item.ensureMergeableText(key);
            expect(getMergeableId(root.id, key, "Map")).toBe(map.id);
            expect(getMergeableId(map.id, key, "List")).toBe(list.id);
            expect(getMergeableId(item.id, key, "Text")).toBe(text.id);
        }
    });
});
