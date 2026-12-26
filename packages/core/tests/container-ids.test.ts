import { describe, expect, it } from "vitest";
import { LoroDoc } from "loro-crdt";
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
