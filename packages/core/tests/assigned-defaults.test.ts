import { current, isDraft } from "immer";
import { LoroDoc, LoroMap } from "loro-crdt";
import { describe, expect, it } from "vitest";
import { Mirror, schema, type InferType } from "../src/index.js";

const item = schema.LoroMap({
    id: schema.String(),
    done: schema.Boolean(),
    note: schema.LoroMap({ stars: schema.Number() }),
});

const rootSchema = schema({
    settings: schema.LoroMap({
        theme: schema.String({ defaultValue: "light" }),
        size: schema.Number(),
        tags: schema.LoroList(schema.String()),
        body: schema.LoroText(),
        nested: schema.LoroMap({ on: schema.Boolean() }),
        nick: schema.String({ required: false }),
        cache: schema.Ignore(),
    }),
    byIndex: schema.LoroList(item),
    byId: schema.LoroList(item, (x) => x.id),
    movable: schema.LoroMovableList(item, (x) => x.id),
    records: schema.LoroMapRecord(item),
    tree: schema.LoroTree(item),
});
type State = InferType<typeof rootSchema>;

function setup() {
    const doc = new LoroDoc();
    const mirror = new Mirror({
        doc,
        schema: rootSchema,
        checkStateConsistency: true,
    });
    const toJSON = () => doc.toJSON() as Record<string, unknown>;
    return { doc, mirror, toJSON };
}

describe("a field that the doc lacks, assigned its default in a draft", () => {
    it.each<[string, (s: State["settings"]) => void, object]>([
        [
            "a default of the schema",
            (s) => void (s.theme = "light"),
            { theme: "light" },
        ],
        ["a number", (s) => void (s.size = 0), { size: 0 }],
        ["a text", (s) => void (s.body = ""), { body: "" }],
        ["a list", (s) => void (s.tags = []), { tags: [] }],
        [
            "a map",
            (s) => void (s.nested = { on: false } as never),
            { nested: { on: false } },
        ],
        [
            "a field of a map that is only a default",
            (s) => void (s.nested.on = false),
            { nested: { on: false } },
        ],
        [
            "several fields",
            (s) => void Object.assign(s, { size: 0, theme: "light" }),
            { size: 0, theme: "light" },
        ],
        [
            "a value that was different in between",
            (s) => {
                s.size = 5;
                s.size = 0;
            },
            { size: 0 },
        ],
        [
            "a value that is different in the end",
            (s) => {
                s.size = 0;
                s.size = 5;
            },
            { size: 5 },
        ],
    ])("is stored: %s", (_, update, expected) => {
        const { doc, mirror, toJSON } = setup();
        mirror.setState((s) => {
            update(s.settings as State["settings"]);
        });
        expect(toJSON().settings).toEqual(expected);
        expect(new Mirror({ doc, schema: rootSchema }).getState()).toEqual(
            mirror.getState(),
        );
    });

    it("is not stored if it is only read, or removed again", () => {
        const { doc, mirror, toJSON } = setup();
        mirror.setState((s) => {
            expect(s.settings.size).toBe(0);
            expect({ ...s.settings }).toMatchObject({
                size: 0,
                theme: "light",
            });
            s.settings.size = 0;
            delete (s.settings as Partial<State["settings"]>).size;
            s.settings.theme = "dark";
        });
        expect(toJSON().settings).toEqual({ theme: "dark" });
        expect(doc.toJSON()).not.toHaveProperty("settings.size");
        expect(mirror.getState().settings.size).toBe(0);
    });

    it("is stored next to other fields of a map that is not empty", () => {
        const { mirror, toJSON } = setup();
        mirror.setState((s) => {
            s.settings.theme = "dark";
        });
        mirror.setState((s) => {
            s.settings.size = 0;
        });
        expect(toJSON().settings).toEqual({ theme: "dark", size: 0 });
    });

    it.each(["byIndex", "byId", "movable"] as const)(
        "is stored in an item of a list: %s",
        (name) => {
            const { doc, mirror, toJSON } = setup();
            const list =
                name === "movable"
                    ? doc.getMovableList(name)
                    : doc.getList(name);
            for (const id of ["a", "b", "c"]) {
                list.pushContainer(new LoroMap()).set("id", id);
            }
            doc.commit();
            mirror.setState((s) => {
                s[name].find((x) => x.id === "b")!.done = false;
                s[name][2].note.stars = 0;
            });
            expect(toJSON()[name]).toEqual([
                { id: "a" },
                { id: "b", done: false },
                { id: "c", note: { stars: 0 } },
            ]);
        },
    );

    it("is stored in an item that moves at the same time", () => {
        const { doc, mirror, toJSON } = setup();
        const list = doc.getMovableList("movable");
        for (const id of ["a", "b"]) {
            list.pushContainer(new LoroMap()).set("id", id);
        }
        doc.commit();
        mirror.setState((s) => {
            const last = s.movable.pop()!;
            s.movable.unshift(last);
            last.done = false;
        });
        expect(toJSON().movable).toEqual([
            { id: "b", done: false },
            { id: "a" },
        ]);
    });

    it("is stored in a record and in tree nodes", () => {
        const { doc, mirror, toJSON } = setup();
        doc.getMap("records").setContainer("r", new LoroMap()).set("id", "r");
        const parent = doc.getTree("tree").createNode();
        const child = parent.createNode();
        doc.commit();
        mirror.setState((s) => {
            s.records.r.done = false;
            s.tree[0].children[0].data.done = false;
        });
        expect(toJSON().records).toEqual({ r: { id: "r", done: false } });
        expect(parent.data.toJSON()).toEqual({});
        expect(child.data.toJSON()).toEqual({ done: false });
    });
});

describe("a draft of a state with defaults", () => {
    it("is not changed by assigning what the doc already has", () => {
        const { doc, mirror } = setup();
        mirror.setState((s) => {
            s.settings.size = 0;
        });
        const before = mirror.getState();
        const version = doc.version().toJSON();
        mirror.setState((s) => {
            s.settings.size = 0;
        });
        expect(mirror.getState()).toBe(before);
        expect(doc.version().toJSON()).toEqual(version);
    });

    it("works like an Immer draft", () => {
        const { mirror, toJSON } = setup();
        const make = (id: string) => ({
            id,
            done: false,
            note: { stars: 1 },
        });
        mirror.setState({ movable: ["a", "b", "c", "d"].map(make) as never });
        mirror.setState((s) => {
            const [a, b] = s.movable;
            expect(isDraft(a)).toBe(true);
            expect(s.movable[0]).toBe(a);
            expect(s.movable.indexOf(b)).toBe(1);
            expect(s.movable.includes(a)).toBe(true);
            expect(Array.isArray(s.movable)).toBe(true);
            expect(JSON.parse(JSON.stringify(a))).toEqual(make("a"));
            expect(current(a)).toEqual(make("a"));
            expect(Object.keys(a)).toEqual(["id", "done", "note"]);
            expect("done" in a).toBe(true);

            // Drafts in new arrays and at another place.
            (s as { movable: unknown }).movable = s.movable.filter(
                (x) => x.id !== "c",
            );
            s.movable[0].note.stars = 2;
            s.movable.sort((x, y) => (x.id < y.id ? 1 : -1));
            const [removed] = s.movable.splice(1, 1);
            removed.done = true;
            s.movable.push(removed);
            b.note.stars = 3;
        });
        const expected = [
            make("d"),
            { ...make("a"), note: { stars: 2 } },
            { ...make("b"), done: true, note: { stars: 3 } },
        ];
        expect(toJSON().movable).toEqual(expected);
        expect(mirror.getState().movable).toEqual(expected);
    });

    it("can be returned as it is, in part, or in a new object", () => {
        const { mirror, toJSON } = setup();
        mirror.setState((s) => {
            s.settings.size = 0;
            return s;
        });
        expect(toJSON().settings).toEqual({ size: 0 });
        mirror.setState((s) => ({
            ...s,
            settings: { ...s.settings, size: 4 },
        }));
        expect(toJSON().settings).toMatchObject({ size: 4 });
        expect(mirror.getState().settings.size).toBe(4);
    });
});

describe("editing a nested map that only exists as a default", () => {
    const nested = schema.LoroMap({
        x: schema.Number(),
        y: schema.Number(),
        list: schema.LoroList(schema.Number()),
        deep: schema.LoroMap({ on: schema.Boolean(), off: schema.Boolean() }),
        ui: schema.Ignore(),
    });
    const outer = schema({
        m: schema.LoroMap({ a: nested }, { mergeableMapChildContainers: true }),
    });
    type Nested = InferType<typeof nested>;

    it.each<[string, (a: Nested) => void, object]>([
        ["a value", (a) => void (a.x = 1), { m: { a: { x: 1 } } }],
        ["a default", (a) => void (a.y = 0), { m: { a: { y: 0 } } }],
        ["a list", (a) => void a.list.push(1), { m: { a: { list: [1] } } }],
        [
            "a deeper map",
            (a) => void (a.deep.on = true),
            { m: { a: { deep: { on: true } } } },
        ],
        [
            "a deeper default",
            (a) => void (a.deep.on = false),
            { m: { a: { deep: { on: false } } } },
        ],
        ["an Ignore value", (a) => void (a.ui = "hover"), { m: {} }],
        ["nothing", (a) => void a.deep.on, { m: {} }],
    ])("only writes %s", (_name, edit, written) => {
        const doc = new LoroDoc();
        const mirror = new Mirror({
            doc,
            schema: outer,
            checkStateConsistency: true,
        });
        mirror.setState((s) => {
            edit(s.m.a as Nested);
        });
        expect(doc.toJSON()).toEqual(written);
        const shown = structuredClone(mirror.getState().m.a) as Nested;
        const expected = structuredClone(
            new Mirror({ doc: new LoroDoc(), schema: outer }).getState().m.a,
        ) as Nested;
        edit(expected);
        expect(shown).toEqual(expected);
    });

    it("writes all of an object that is assigned", () => {
        const doc = new LoroDoc();
        const mirror = new Mirror({ doc, schema: outer });
        mirror.setState((s) => {
            s.m.a = { x: 1, y: 0 } as Nested;
        });
        expect(doc.toJSON()).toEqual({ m: { a: { x: 1, y: 0 } } });
    });

    it("does not overwrite what a peer sets concurrently", () => {
        const [a, b] = [new LoroDoc(), new LoroDoc()];
        a.setPeerId(1);
        b.setPeerId(2);
        const mirrorA = new Mirror({ doc: a, schema: outer });
        const mirrorB = new Mirror({ doc: b, schema: outer });
        mirrorA.setState((s) => {
            s.m.a.x = 1;
        });
        mirrorB.setState((s) => {
            s.m.a.y = 2;
        });
        a.import(b.export({ mode: "update" }));
        b.import(a.export({ mode: "update" }));
        expect(mirrorA.getState().m.a).toMatchObject({ x: 1, y: 2 });
        expect(mirrorB.getState().m.a).toMatchObject({ x: 1, y: 2 });
    });

    it("keeps an Ignore value when a peer creates the map", () => {
        const [a, b] = [new LoroDoc(), new LoroDoc()];
        const mirrorA = new Mirror({ doc: a, schema: outer });
        mirrorA.setState((s) => {
            s.m.a.ui = "hover";
        });
        new Mirror({ doc: b, schema: outer }).setState((s) => {
            s.m.a.y = 2;
        });
        a.import(b.export({ mode: "update" }));
        expect(mirrorA.getState().m.a).toMatchObject({ y: 2, ui: "hover" });
    });
});

describe("a map with defaults of its own", () => {
    const setupNested = () => {
        const doc = new LoroDoc();
        const nested = schema.LoroMap(
            {
                x: schema.Number(),
                y: schema.Number(),
                z: schema.Number({ required: false, defaultValue: 5 }),
                ui: schema.Ignore(),
            },
            { defaultValue: { x: 10, y: 20 } as never },
        );
        const inherit = schema.LoroMap({
            z: schema.Number({ required: false, defaultValue: 5 }),
            ui: schema.Ignore(),
        });
        const def = schema({
            m: schema.LoroMap({
                a: nested,
                b: schema.LoroMap({ c: inherit }),
                ui: schema.Ignore(),
                n: schema.Number(),
            }),
        });
        const mirror = new Mirror({
            doc,
            schema: def,
            checkStateConsistency: true,
        });
        return { doc, mirror, def };
    };

    it("keeps showing them once the map is stored", () => {
        const { doc, mirror, def } = setupNested();
        mirror.setState((s) => {
            s.m.a.x = 11;
        });
        expect(mirror.getState().m.a).toMatchObject({ x: 11, y: 20 });
        // Writing the others too would overwrite what a peer sets at the same time.
        expect(doc.toJSON().m.a).toEqual({ x: 11 });
        const reopened = new Mirror({ doc, schema: def });
        expect(reopened.getState()).toEqual(mirror.getState());
    });

    it("counts for the maps in it too, and keeps undeclared keys", () => {
        const doc = new LoroDoc();
        const def = schema({
            m: schema.LoroMap(
                {
                    x: schema.Number(),
                    c: schema.LoroMap({
                        p: schema.Number(),
                        q: schema.Number(),
                    }),
                    r: schema.LoroMapRecord(schema.Number(), {
                        defaultValue: { one: 1 } as never,
                    }),
                },
                { defaultValue: { x: 1, c: { q: 3 } } as never },
            ),
        });
        const mirror = new Mirror({ doc, schema: def });
        const shown = { x: 1, c: { p: 0, q: 3 }, r: { one: 1 } };
        expect(mirror.getState()).toEqual({ m: shown });
        mirror.setState((s) => {
            s.m.c.p = 5;
        });
        mirror.setState((s) => {
            s.m.r.two = 2;
        });
        expect(doc.toJSON()).toEqual({
            m: { c: { p: 5 }, r: { one: 1, two: 2 } },
        });
        const expected = { x: 1, c: { p: 5, q: 3 }, r: { one: 1, two: 2 } };
        expect(mirror.getState()).toEqual({ m: expected });
        expect(new Mirror({ doc, schema: def }).getState()).toEqual({
            m: expected,
        });
    });

    it("does not overwrite what peers edit at the same time", () => {
        const def = schema({
            m: schema.LoroMap(
                {
                    a: schema.LoroMap(
                        {
                            x: schema.Number(),
                            y: schema.Number(),
                            ui: schema.Ignore(),
                        },
                        { defaultValue: { x: 10, y: 20 } },
                    ),
                },
                { mergeableMapChildContainers: true },
            ),
        });
        const [a, b, c] = [1, 2, 3].map((id) => {
            const doc = new LoroDoc();
            doc.setPeerId(id);
            return { doc, mirror: new Mirror({ doc, schema: def }) };
        });
        a.mirror.setState((s) => {
            s.m.a.x = 99;
        });
        b.mirror.setState((s) => {
            s.m.a.y = 77;
        });
        c.mirror.setState((s) => {
            s.m.a.ui = "hover";
        });
        expect(c.doc.opCount()).toBe(0);
        a.doc.import(b.doc.export({ mode: "update" }));
        c.doc.import(a.doc.export({ mode: "update" }));
        expect(a.mirror.getState().m.a).toEqual({ x: 99, y: 77 });
        expect(c.mirror.getState().m.a).toEqual({ x: 99, y: 77, ui: "hover" });
    });

    it("stores one of them that is assigned", () => {
        const { doc, mirror } = setupNested();
        mirror.setState((s) => {
            s.m.a.y = 20;
        });
        expect(doc.toJSON().m.a).toMatchObject({ y: 20 });
    });

    it.each<[string, (c: { z?: number }) => void]>([
        [
            "deleting",
            (c) => {
                delete c.z;
            },
        ],
        [
            "assigning undefined to",
            (c) => {
                c.z = undefined;
            },
        ],
    ])("%s a default brings it back", (_name, edit) => {
        const { doc, mirror } = setupNested();
        mirror.setState((s) => {
            s.m.b.c.ui = "kept";
        });
        mirror.setState((s) => {
            edit(s.m.b.c);
        });
        expect(mirror.getState().m.b.c).toEqual({ z: 5, ui: "kept" });
        expect(doc.toJSON()).toEqual({ m: {} });
    });

    it("an Ignore value does not make a map count as initialized", () => {
        const { doc, mirror } = setupNested();
        mirror.setState((s) => {
            s.m.ui = "hover";
        });
        mirror.setState({ m: { n: 0 } as never });
        expect(doc.toJSON()).toEqual({ m: { n: 0 } });
    });
});

describe("a default of a record", () => {
    const setupRecord = () => {
        const doc = new LoroDoc();
        const r = schema.LoroMapRecord(
            schema.LoroMap({ x: schema.Number(), y: schema.Number() }),
            {
                defaultValue: {
                    a: { x: 10, y: 20 },
                    b: { x: 1, y: 2 },
                } as never,
            },
        );
        const def = schema({ m: schema.LoroMap({ r }) });
        const mirror = new Mirror({ doc, schema: def });
        const check = (expected: object) => {
            expect(doc.toJSON()).toEqual({ m: { r: expected } });
            expect(mirror.getState()).toEqual({ m: { r: expected } });
            const reopened = new Mirror({ doc, schema: def });
            expect(reopened.getState()).toEqual(mirror.getState());
            mirror.checkStateConsistency();
        };
        return { mirror, check };
    };

    it("is stored as a whole when an entry is edited", () => {
        const { mirror, check } = setupRecord();
        mirror.setState((s) => {
            s.m.r.a.x = 99;
        });
        check({ a: { x: 99, y: 20 }, b: { x: 1, y: 2 } });
    });

    it("loses the entries that are deleted", () => {
        const { mirror, check } = setupRecord();
        mirror.setState((s) => {
            delete s.m.r.a;
        });
        check({ b: { x: 1, y: 2 } });
        mirror.setState((s) => {
            delete s.m.r.b;
        });
        check({});
    });

    it("can be emptied at once", () => {
        const { mirror, check } = setupRecord();
        mirror.setState((s) => {
            delete s.m.r.a;
            delete s.m.r.b;
        });
        check({});
    });
});
