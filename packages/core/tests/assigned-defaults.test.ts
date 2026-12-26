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
