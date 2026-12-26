import { describe, expect, it } from "vitest";
import { LoroDoc, LoroList, LoroMap } from "loro-crdt";
import { Mirror, schema, toNormalizedJson } from "../src/index.js";

type Item = { id: string; tags: { name: string }[]; $cid?: string };

const itemSchema = schema.LoroMap({
    id: schema.String(),
    tags: schema.LoroList(schema.LoroMap({ name: schema.String() })),
});
const item = (id: string): Item => ({ id, tags: [{ name: `tag ${id}` }] });

const byId = (value: { id: string }) => value.id;
const lists = {
    "LoroList with idSelector": schema.LoroList(itemSchema, byId),
    "LoroList without idSelector": schema.LoroList(itemSchema),
    "LoroMovableList with idSelector": schema.LoroMovableList(itemSchema, byId),
};

/** Every ordered selection of distinct `ids`. */
function selectionsOf(ids: string[]): string[][] {
    return [
        [],
        ...ids.flatMap((id) =>
            selectionsOf(ids.filter((other) => other !== id)).map((rest) => [
                id,
                ...rest,
            ]),
        ),
    ];
}

/** Every sequence of up to `length` of `ids`, with repetition. */
function sequencesOf(ids: string[], length: number): string[][] {
    if (length === 0) return [[]];
    return [
        [],
        ...sequencesOf(ids, length - 1).flatMap((rest) =>
            ids.map((id) => [id, ...rest]),
        ),
    ];
}

/**
 * How the caller builds the next list from the current one. `drafted` keeps
 * the current objects, `rebuilt` passes new objects without `$cid`.
 */
const styles: Record<string, (current: Item[], ids: string[]) => Item[]> = {
    drafted: (current, ids) =>
        ids.map((id) => current.find((it) => it.id === id) ?? item(id)),
    rebuilt: (_current, ids) => ids.map(item),
};

describe("$cid after setState", () => {
    for (const [listName, list] of Object.entries(lists)) {
        for (const [styleName, build] of Object.entries(styles)) {
            it(`names the container of every ${styleName} item in a ${listName}`, () => {
                const selections = selectionsOf(["a", "b", "c"]);
                const failures: string[] = [];
                for (const from of selections) {
                    for (const to of selections) {
                        const doc = new LoroDoc();
                        const mirror = new Mirror({
                            doc,
                            schema: schema({ list }),
                        });
                        mirror.setState({ list: from.map(item) } as never);
                        const before = mirror.getState();
                        const idsBefore = JSON.stringify(cidsIn(before));
                        mirror.setState({
                            list: build(before.list as unknown as Item[], to),
                        } as never);
                        const actual = JSON.stringify(
                            cidsIn(mirror.getState()),
                        );
                        const real = JSON.stringify(
                            cidsIn(toNormalizedJson(doc)),
                        );
                        if (
                            actual !== real ||
                            JSON.stringify(cidsIn(before)) !== idsBefore ||
                            JSON.stringify(doc.toJSON().list) !==
                                JSON.stringify(to.map(item))
                        ) {
                            failures.push(`${from.join()} -> ${to.join()}`);
                        }
                    }
                }
                expect(failures).toEqual([]);
            });
        }
    }

    for (const [listName, list] of Object.entries(lists)) {
        it(`names the container of an item used repeatedly in a ${listName}`, () => {
            const failures: string[] = [];
            for (const to of sequencesOf(["a", "b", "c"], 4)) {
                const doc = new LoroDoc();
                const mirror = new Mirror({ doc, schema: schema({ list }) });
                mirror.setState({ list: ["a", "b", "c"].map(item) } as never);
                const current = mirror.getState().list as unknown as Item[];
                const next = styles.drafted(current, to);
                mirror.setState({ list: next } as never);
                const actual = JSON.stringify(cidsIn(mirror.getState()));
                const real = JSON.stringify(cidsIn(toNormalizedJson(doc)));
                if (
                    actual !== real ||
                    JSON.stringify(doc.toJSON().list) !==
                        JSON.stringify(to.map(item))
                ) {
                    failures.push(to.join());
                }
            }
            expect(failures).toEqual([]);
        });
    }

    it("follows a value that moves to another map key", () => {
        const doc = new LoroDoc();
        const mirror = new Mirror({
            doc,
            schema: schema({
                items: schema.LoroMapRecord(
                    schema.LoroMap({ n: schema.Number() }),
                ),
            }),
        });
        mirror.setState({ items: { x: { n: 1 }, taken: { n: 2 } } });
        const before = mirror.getState();
        mirror.setState((s) => {
            s.items.y = s.items.x;
            s.items.taken = s.items.x;
            delete s.items.x;
        });
        expect(cidsIn(mirror.getState())).toEqual(
            cidsIn(toNormalizedJson(doc)),
        );
        expect(doc.toJSON().items).toEqual({ y: { n: 1 }, taken: { n: 1 } });
        // The state handed out earlier still describes the earlier document.
        expect(before.items.x.$cid).not.toBe(mirror.getState().items.y.$cid);
        mirror.checkStateConsistency();
    });

    it("differs between two uses of the same object", () => {
        const doc = new LoroDoc();
        const mirror = new Mirror({
            doc,
            schema: schema({
                list: schema.LoroList(
                    schema.LoroMap({ text: schema.String() }),
                    (it) => it.$cid,
                ),
            }),
        });
        const template = { text: "new" };
        mirror.setState((s) => {
            s.list.push(template as never, template as never);
        });
        mirror.setState((s) => {
            s.list.push(template as never);
        });
        expect(doc.toJSON().list).toEqual([template, template, template]);
        expect(new Set(mirror.getState().list.map((it) => it.$cid)).size).toBe(
            3,
        );
        mirror.checkStateConsistency();
    });
});

/** The `$cid` of every object in `value`, in the shape of `value`. */
function cidsIn(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(cidsIn);
    if (!value || typeof value !== "object") return null;
    const record = value as Record<string, unknown>;
    return {
        $cid: record.$cid ?? null,
        fields: Object.fromEntries(
            Object.keys(record)
                .sort()
                .map((key) => [key, cidsIn(record[key])]),
        ),
    };
}

it("the state does not share objects with the caller", () => {
    const doc = new LoroDoc();
    const mirror = new Mirror({
        doc,
        schema: schema({
            title: schema.LoroText(),
            any: schema.LoroMapRecord(schema.Any()),
            list: schema.LoroList(schema.Any()),
        }),
    });
    const bytes = () => new Uint8Array([1, 2]);
    const given = {
        title: "doc",
        any: { bytes: bytes(), nested: { list: [bytes()] } },
        list: [bytes(), [1]],
    };
    const expected = structuredClone(given);
    mirror.setState(() => given as never);
    given.title = "changed";
    given.any.bytes[0] = 9;
    given.any.nested.list[0][0] = 9;
    (given.list[0] as Uint8Array)[0] = 9;
    expect(mirror.getState()).toEqual(expected);
    expect(doc.toJSON()).toEqual(expected);
});

describe("values that get a container, or none, for the first time", () => {
    it("does not take the id of another container to a plain value", () => {
        const doc = new LoroDoc();
        doc.getList("src").pushContainer(new LoroMap()).set("x", 1);
        const m = doc.getMap("m");
        m.setContainer("rows", new LoroList()).push({ x: 1 });
        m.set("one", { x: 1 });
        doc.commit();
        const row = schema.LoroMap({ x: schema.Number() });
        const mirror = new Mirror({
            doc,
            schema: schema({
                src: schema.LoroList(row),
                m: schema.LoroMap({ rows: schema.LoroList(row), one: row }),
            }),
        });
        const [first] = mirror.getState().src;
        mirror.setState({ m: { rows: [first], one: first } });
        mirror.setState((s) => {
            s.m.rows[0].x = 2;
            s.m.one.x = 3;
        });
        expect(doc.toJSON()).toEqual({
            src: [{ x: 1 }],
            m: { rows: [{ x: 2 }], one: { x: 3 } },
        });
        mirror.checkStateConsistency();
    });

    it("sets the ids in a default that gets stored", () => {
        const doc = new LoroDoc();
        const data = schema.LoroMap({ x: schema.Number() });
        const def = schema({
            src: schema.LoroTree(data),
            m: schema.LoroMap(
                {
                    n: schema.Number(),
                    a: data,
                    l: schema.LoroList(data),
                    t: schema.LoroTree(data),
                },
                {
                    defaultValue: {
                        a: { x: 5 },
                        l: [{ x: 6 }],
                        t: [{ id: "0@1", data: { x: 1 }, children: [] }],
                    } as never,
                },
            ),
        });
        doc.setPeerId(1);
        doc.getTree("src").createNode().data.set("x", 77);
        doc.commit();
        const check = (mirror: { getState(): object }) => {
            const fresh = new Mirror({ doc, schema: def }).getState();
            expect(mirror.getState()).toEqual(fresh);
        };
        const mirror = new Mirror({ doc, schema: def });
        expect(mirror.getState().src[0].id).toBe("0@1");
        mirror.setState({ m: { ...mirror.getState().m, n: 1 } } as never);
        mirror.checkStateConsistency();
        check(mirror);
        mirror.setState((s) => {
            s.m.t[0].data.x = 9;
            s.m.l.push({ x: 7 } as never);
        });
        mirror.setState((s) => {
            s.m.l[0].x = 8;
        });
        mirror.checkStateConsistency();
        check(mirror);
        expect(doc.toJSON().src[0].meta).toEqual({ x: 77 });
        expect(doc.toJSON().m).toMatchObject({
            a: { x: 5 },
            l: [{ x: 8 }, { x: 7 }],
            t: [{ meta: { x: 9 } }],
        });
    });
});

describe("values of a transform belong to the application", () => {
    it.each([1, 17])("does not take a stored id for a container: %i", (n) => {
        const ref = schema.String().transform({
            decode: (target) => ({ target }),
            encode: (value: { target: string }) => value.target,
        });
        const doc = new LoroDoc();
        const { id } = doc.getMap("src");
        const mirror = new Mirror({
            doc,
            schema: schema({
                src: schema.LoroMap({ x: schema.Number() }),
                refs: schema.LoroList(ref),
            }),
        });
        mirror.setState({
            src: { x: 7 },
            refs: Array.from({ length: n }, () => ({ target: id })),
        });
        mirror.setState((s) => {
            s.refs[0] = { target: "cid:root-other:Map" };
        });
        expect(doc.toJSON().src).toEqual({ x: 7 });
        expect(doc.toJSON().refs[0]).toBe("cid:root-other:Map");
    });

    it("keeps them as they are, even if they contain a map of the state", () => {
        class Ref {
            self = this;
            constructor(readonly row: object & { $cid?: string }) {
                Object.freeze(this);
            }
        }
        const rows = new Map<string, object>();
        const ref = schema.String({ required: false }).transform({
            decode: (id) => new Ref(rows.get(id) ?? {}),
            encode: (value: Ref) => value.row.$cid ?? "",
        });
        const mirror = new Mirror({
            doc: new LoroDoc(),
            schema: schema({
                rows: schema.LoroList(schema.LoroMap({ x: schema.Number() })),
                m: schema.LoroMap({ ref, refs: schema.LoroList(ref) }),
            }),
        });
        mirror.setState({ rows: [{ x: 1 }] });
        const [row] = mirror.getState().rows;
        rows.set(row.$cid, row);
        const value = new Ref(row);
        mirror.setState({ m: { ref: value, refs: [value] } });
        expect(mirror.getState().m.ref).toBe(value);
        expect(mirror.getState().m.refs[0]).toBe(value);
        expect(value.row).toBe(row);
    });
});

it("does not share plain values with the caller", () => {
    const doc = new LoroDoc();
    const map = doc.getMap("m");
    map.set("obj", { x: { y: 1 } });
    map.setContainer("list", new LoroList()).push({ x: { y: 1 } });
    doc.commit();
    const mirror = new Mirror({
        doc,
        schema: schema({
            m: schema.LoroMap({ obj: schema.Any(), list: schema.Any() }),
        }),
    });
    const obj = { x: { y: 1 } };
    const item = { x: { y: 1 } };
    mirror.setState({ m: { obj, list: [item] } });
    obj.x.y = 8;
    item.x.y = 9;
    expect(mirror.getState()).toEqual({
        m: { obj: { x: { y: 1 } }, list: [{ x: { y: 1 } }] },
    });
});

it("keeps a key named $cid in a plain value of the doc", () => {
    const doc = new LoroDoc();
    doc.getMap("m").set("v", { $cid: "external", name: "a" });
    doc.commit();
    const mirror = new Mirror({
        doc,
        schema: schema({ m: schema.LoroMap({ v: schema.Any() }) }),
    });
    mirror.setState(structuredClone(mirror.getState()));
    expect(mirror.getState().m.v).toEqual({ $cid: "external", name: "a" });
    mirror.checkStateConsistency();
});
