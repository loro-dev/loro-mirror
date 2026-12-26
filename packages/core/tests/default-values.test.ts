import { describe, expect, it, vi } from "vitest";
import { EphemeralStore, LoroDoc, LoroMap } from "loro-crdt";
import { getDefaultValue, Mirror, schema } from "../src/index.js";

const settings = schema.LoroMap({
    title: schema.String({ defaultValue: "Docs" }),
    count: schema.Number(),
    dark: schema.Boolean(),
    note: schema.LoroText(),
    tags: schema.LoroList(schema.String()),
    order: schema.LoroMovableList(schema.String(), (item) => item),
    nested: schema.LoroMap({ size: schema.Number({ defaultValue: 3 }) }),
    optional: schema.String({ required: false }),
    optionalList: schema.LoroList(schema.String(), undefined, {
        required: false,
    }),
    optionalWithDefault: schema.String({
        required: false,
        defaultValue: "set",
    }),
    any: schema.Any(),
    memo: schema.Ignore(),
});
const defaults = {
    title: "Docs",
    count: 0,
    dark: false,
    note: "",
    tags: [],
    order: [],
    nested: { size: 3 },
    optionalWithDefault: "set",
};
const stateSchema = schema({
    settings,
    list: schema.LoroList(settings),
    tree: schema.LoroTree(settings),
});

function setup(options: { ephemeral?: boolean } = {}) {
    const doc = new LoroDoc();
    const mirror = new Mirror({
        doc,
        schema: stateSchema,
        ephemeralStore: options.ephemeral ? new EphemeralStore() : undefined,
    });
    return { doc, mirror };
}

describe("fields that the doc does not contain", () => {
    it("have their default in the state but are not written", () => {
        const { doc, mirror } = setup();
        expect(mirror.getState()).toEqual({
            settings: defaults,
            list: [],
            tree: [],
        });
        expect(doc.opCount()).toBe(0);
        mirror.checkStateConsistency();

        mirror.setState((s) => {
            s.settings.count = 5;
        });
        expect(doc.getMap("settings").toJSON()).toEqual({ count: 5 });
        expect(mirror.getState().settings).toEqual({ ...defaults, count: 5 });
        mirror.checkStateConsistency();
    });

    it("are written when an object initializes an empty map", () => {
        const { doc, mirror } = setup();
        const given = { title: "Docs", count: 0, tags: [] };
        mirror.setState({ settings: { ...given } } as never);
        expect(doc.toJSON().settings).toEqual(given);
        mirror.checkStateConsistency();
    });

    it("do not overwrite what a peer sets at the same time", () => {
        const { doc, mirror } = setup();
        doc.setPeerId(9n);
        doc.getMap("settings").set("dark", false);
        doc.commit();
        const peer = new LoroDoc();
        peer.setPeerId(1n);
        peer.import(doc.export({ mode: "update" }));
        peer.getMap("settings").set("count", 5);
        peer.commit();
        mirror.setState((s) => ({
            ...s,
            settings: { ...s.settings, dark: true },
        }));
        doc.import(peer.export({ mode: "update" }));
        expect(doc.toJSON().settings).toEqual({ dark: true, count: 5 });
        expect(mirror.getState().settings.count).toBe(5);
    });

    it("have their default in containers that a peer adds", () => {
        const { doc, mirror } = setup();
        const peer = new LoroDoc();
        peer.getList("list").insertContainer(0, new LoroMap()).set("count", 1);
        peer.getTree("tree").createNode().data.set("count", 2);
        peer.commit();
        doc.import(peer.export({ mode: "update" }));
        const state = mirror.getState();
        expect(state.list).toEqual([{ ...defaults, count: 1 }]);
        expect(state.tree[0].data).toEqual({ ...defaults, count: 2 });
        mirror.checkStateConsistency();
        expect(new Mirror({ doc, schema: stateSchema }).getState()).toEqual(
            state,
        );
    });

    it("have their default in a tree node that a peer creates empty", () => {
        const { doc, mirror } = setup();
        doc.getTree("tree").createNode();
        doc.commit();
        expect(mirror.getState().tree[0].data).toEqual(defaults);
        mirror.checkStateConsistency();
    });

    it("do not include Ignore fields", () => {
        const doc = new LoroDoc();
        const memo = schema.Ignore({ defaultValue: "memo" });
        const mirror = new Mirror({
            doc,
            schema: schema({
                map: schema.LoroMap({ count: schema.Number(), memo }),
            }),
        });
        expect(mirror.getState()).toEqual({ map: { count: 0 } });
    });

    it("get their default back when a peer deletes them", () => {
        const { doc, mirror } = setup();
        mirror.setState((s) => {
            s.settings.title = "Mine";
            s.settings.tags.push("a");
        });
        const map = doc.getMap("settings");
        map.delete("title");
        map.delete("tags");
        doc.commit();
        expect(mirror.getState().settings).toEqual(defaults);
        mirror.checkStateConsistency();
    });

    it("can be edited in place when they are containers", () => {
        const { doc, mirror } = setup();
        mirror.setState((s) => {
            s.settings.tags.push("a");
            s.settings.order.push("b");
            s.settings.note = "hi";
            s.settings.nested.size = 4;
            s.tree.push({
                id: "",
                data: { count: 1 },
                children: [],
            } as never);
        });
        expect(doc.toJSON().settings).toEqual({
            tags: ["a"],
            order: ["b"],
            note: "hi",
            nested: { size: 4 },
        });
        expect(doc.getMap("settings").get("nested")).toBeInstanceOf(LoroMap);
        expect(mirror.getState().tree[0].data).toEqual({
            ...defaults,
            count: 1,
        });
        mirror.checkStateConsistency();
    });

    it("have their default when a new object omits them", () => {
        const loose = new LoroDoc();
        const mirror = new Mirror({
            doc: loose,
            schema: stateSchema,
            validateUpdates: false,
        });
        const partial = { count: 1 };
        mirror.setState({ list: [partial] } as never);
        expect(loose.toJSON().list).toEqual([{ count: 1 }]);
        expect(mirror.getState().list).toEqual([{ ...defaults, count: 1 }]);
        expect(partial).toEqual({ count: 1 });
        mirror.checkStateConsistency();

        // Omitting them again deletes nothing.
        const ops = loose.opCount();
        mirror.setState({ list: [{ count: 1 }] } as never);
        expect(loose.opCount()).toBe(ops);
    });

    it("do not make later edits fail validation", () => {
        const { doc, mirror } = setup();
        doc.getList("list").insertContainer(0, new LoroMap());
        doc.commit();
        mirror.setState((s) => {
            s.settings.dark = true;
        });
        expect(doc.toJSON().settings).toEqual({ dark: true });
    });

    it("store their first value in the doc despite an ephemeralStore", () => {
        const { doc, mirror } = setup({ ephemeral: true });
        mirror.setState((s) => {
            s.settings.count = 1;
        });
        expect(doc.toJSON().settings).toEqual({ count: 1 });
        mirror.setState((s) => {
            s.settings.count = 2;
        });
        expect(doc.toJSON().settings).toEqual({ count: 1 });
        // A peer deletes the field, but the state still shows the new value.
        doc.getMap("settings").delete("count");
        doc.commit();
        expect(mirror.getState().settings).toEqual({ ...defaults, count: 2 });
        mirror.finalizeEphemeralPatches();
        mirror.dispose();
        expect(doc.toJSON().settings).toEqual({ count: 2 });
        expect(mirror.getState().settings).toEqual({ ...defaults, count: 2 });
    });

    it("do not share a default object between containers", () => {
        const doc = new LoroDoc();
        const shared = { list: ["a"] };
        const mirror = new Mirror({
            doc,
            schema: schema({
                items: schema.LoroMapRecord(
                    schema.LoroMap({
                        any: schema.Any({ defaultValue: shared }),
                    }),
                ),
            }),
        });
        const items = doc.getMap("items");
        items.setContainer("a", new LoroMap());
        items.setContainer("b", new LoroMap());
        doc.commit();
        mirror.setState((s) => {
            (s.items.a.any as typeof shared).list.push("b");
        });
        expect(doc.toJSON().items).toEqual({
            a: { any: { list: ["a", "b"] } },
            b: {},
        });
        expect(mirror.getState().items.b.any).toEqual({ list: ["a"] });
        expect(shared).toEqual({ list: ["a"] });
        mirror.checkStateConsistency();
    });

    it("keep the state object when nothing changed", () => {
        const { doc, mirror } = setup();
        const before = mirror.getState();
        const subscriber = vi.fn();
        mirror.subscribe(subscriber);
        doc.getMap("settings").set("title", "Mine");
        mirror.setState(() => {});
        expect(mirror.getState().settings.nested).toBe(before.settings.nested);
        expect(mirror.getState().list).toBe(before.list);
    });
});

describe("getDefaultValue", () => {
    it("returns a copy of the default in the schema", () => {
        const defaultValue = { list: [{ a: 1 }] };
        const value = getDefaultValue(schema.Any({ defaultValue }));
        expect(value).toEqual(defaultValue);
        expect(value).not.toBe(defaultValue);
        expect((value as typeof defaultValue).list[0]).not.toBe(
            defaultValue.list[0],
        );
    });

    it("follows `required`", () => {
        expect(getDefaultValue(settings)).toEqual(defaults);
        expect(getDefaultValue(stateSchema)).toEqual({
            settings: defaults,
            list: [],
            tree: [],
        });
    });
});

it("keeps the default of a transformed field as it is when a sibling changes", () => {
    const url = schema
        .String({ defaultValue: new URL("https://example.org/") as never })
        .transform({
            decode: (value) => new URL(value),
            encode: (value: URL) => value.href,
        });
    const doc = new LoroDoc();
    doc.getList("rows").insertContainer(0, new LoroMap()).set("id", "A");
    doc.commit();
    const mirror = new Mirror({
        doc,
        schema: schema({
            rows: schema.LoroList(schema.LoroMap({ id: schema.String(), url })),
        }),
    });
    mirror.setState((s) => {
        s.rows[0].id = "B";
    });
    const shown: unknown = mirror.getState().rows[0].url;
    expect(shown).toBeInstanceOf(URL);
    expect(String(shown)).toBe("https://example.org/");
    mirror.checkStateConsistency();
});
