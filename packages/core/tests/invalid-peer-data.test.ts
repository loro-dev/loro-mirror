import { describe, expect, it } from "vitest";
import { LoroDoc, LoroMap } from "loro-crdt";
import { Mirror, schema, validateSchema } from "../src/index.js";

const testSchema = schema({
    meta: schema.LoroMap({ title: schema.String(), count: schema.Number() }),
    items: schema.LoroList(
        schema.LoroMap({
            id: schema.String(),
            at: schema.Number({ required: true }).transform({
                decode: (n: number) => new Date(n),
                encode: (d: Date) => d.getTime(),
            }),
        }),
        (item) => item.id,
    ),
    names: schema.LoroList(schema.String()),
});

/** A mirror whose doc has values that do not match the schema. */
function setup() {
    const doc = new LoroDoc();
    doc.getMap("meta").set("title", 42);
    doc.getList("items").insertContainer(0, new LoroMap()).set("id", 7);
    doc.getList("names").insert(0, 5);
    doc.commit();
    const mirror = new Mirror({ doc, schema: testSchema });
    return { doc, mirror };
}

describe("values in the doc that do not match the schema", () => {
    it("do not block edits of anything else", () => {
        const { doc, mirror } = setup();
        mirror.setState((s) => {
            s.meta.count = 1;
        });
        mirror.setState((s) => ({ ...s, meta: { ...s.meta, count: 2 } }));
        mirror.setState((s) => {
            s.items.unshift({ id: "new", at: new Date(3) });
            s.names.unshift("new");
        });
        expect(doc.toJSON()).toEqual({
            meta: { title: 42, count: 2 },
            items: [{ id: "new", at: 3 }, { id: 7 }],
            names: ["new", 5],
        });
    });

    it("are reported when validating all of the state", () => {
        const { mirror } = setup();
        mirror.setState((s) => {
            s.meta.count = 1;
        });
        const { meta } = mirror.getState();
        expect(validateSchema(testSchema.definition.meta, meta).valid).toBe(
            false,
        );
    });

    it("do not excuse the same in a map that replaces theirs", () => {
        const required = { required: true } as const;
        const mirror = new Mirror({
            doc: new LoroDoc(),
            schema: schema({
                map: schema.LoroMap({
                    a: schema.Any(required),
                    b: schema.Number(),
                }),
            }),
        });
        mirror.setState((s) => {
            s.map.b = 1;
        });
        expect(() => {
            mirror.setState({ map: { b: 2 } } as never);
        }).toThrow("map: a: Value is required");
    });

    it("can be repaired", () => {
        const { doc, mirror } = setup();
        mirror.setState((s) => {
            s.meta.title = "ok";
            s.items[0].id = "a";
            s.names[0] = "b";
        });
        expect(doc.toJSON()).toEqual({
            meta: { title: "ok" },
            items: [{ id: "a" }],
            names: ["b"],
        });
    });

    it("are still rejected when they come from an update", () => {
        const { mirror } = setup();
        const set = (update: object) => () => {
            mirror.setState(update as never);
        };
        expect(set({ meta: { title: 43 } })).toThrow("title: Value must be");
        expect(set({ names: [5, 6] })).toThrow("Item 1: Value must be");
        const at = new Date(1);
        expect(set({ items: [{ id: "a" }] })).toThrow("at: Value is required");
        expect(set({ items: [{ id: 8, at }] })).toThrow("id: Value must be");
    });
});

it("a plain object of a peer does not pass for the container that its $cid names", () => {
    const doc = new LoroDoc();
    const source = doc.getMap("source");
    source.set("name", "A");
    doc.getList("rows").push({ name: "copy", $cid: source.id });
    doc.commit();
    const mirror = new Mirror({ doc });
    mirror.setState((s) => {
        (s as { rows: { name: string }[] }).rows[0].name = "edited";
    });
    expect(doc.toJSON()).toMatchObject({
        rows: [{ name: "edited" }],
        source: { name: "A" },
    });
    mirror.checkStateConsistency();
});

it("a plain object is not taken for the item that its $cid names", () => {
    const doc = new LoroDoc();
    const list = doc.getList("rows");
    const real = list.pushContainer(new LoroMap());
    real.set("id", "B");
    list.insert(0, { id: "A", $cid: real.id });
    doc.commit();
    const mirror = new Mirror({
        doc,
        schema: schema({
            rows: schema.LoroList(
                schema.LoroMap({ id: schema.String(), n: schema.Number() }),
                (row) => row.id,
            ),
        }),
    });
    mirror.setState((s) => {
        s.rows.shift();
        s.rows[0].n = 1;
    });
    expect(mirror.getState().rows).toEqual([{ id: "B", n: 1 }]);
    expect(mirror.getState().rows[0].$cid).toBe(real.id);
});

it("writes to the declared root if a peer has one of another type with the name", () => {
    const doc = new LoroDoc();
    const mirror = new Mirror({
        doc,
        schema: schema({
            r: schema.LoroList(schema.LoroMap({ x: schema.Number() })),
        }),
    });
    const peer = new LoroDoc();
    peer.getMovableList("r").insertContainer(0, new LoroMap()).set("x", 9);
    doc.import(peer.export({ mode: "update" }));
    mirror.setState({ r: [{ x: 1 }] });
    const real = doc.getList("r").get(0) as LoroMap;
    expect(mirror.getState().r[0].$cid).toBe(real.id);
    expect(mirror.getContainerIds()).toContain(real.id);
    mirror.setState((s) => {
        s.r[0].x = 2;
    });
    expect(doc.getList("r").toJSON()).toEqual([{ x: 2 }]);
    expect(doc.getMovableList("r").toJSON()).toEqual([{ x: 9 }]);
});
