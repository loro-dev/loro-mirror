import { describe, expect, it, vi } from "vitest";
import { LoroDoc } from "loro-crdt";
import { Mirror, schema, toNormalizedJson } from "../src/index.js";

const unsupported = () => 1;

function setup() {
    const doc = new LoroDoc();
    const mirror = new Mirror({
        doc,
        schema: schema({
            values: schema.LoroMapRecord(schema.Any()),
            list: schema.LoroList(schema.String()),
            tree: schema.LoroTree(schema.LoroMap({ name: schema.String() })),
        }),
    });
    mirror.setState({
        values: { kept: 1, nested: { a: 1 }, text: "x" },
        list: ["a", "b"],
        tree: [{ id: "", data: { name: "n" }, children: [] }],
    });
    return { doc, mirror };
}

describe("setState that throws while writing", () => {
    it("leaves no part of the update behind", () => {
        const { doc, mirror } = setup();
        const stateBefore = mirror.getState();
        const docBefore = JSON.stringify(toNormalizedJson(doc));
        const subscriber = vi.fn();
        mirror.subscribe(subscriber);

        expect(() => {
            mirror.setState((s) => {
                s.list.shift();
                s.tree.pop();
                delete s.values.nested;
                s.values.kept = 2;
                s.values.bad = { deep: [unsupported] };
            });
        }).toThrow(/values\.bad\.deep\.0/);

        expect(doc.getPendingTxnLength()).toBe(0);
        expect(JSON.stringify(toNormalizedJson(doc))).toBe(docBefore);
        expect(mirror.getState()).toBe(stateBefore);
        expect(subscriber).not.toHaveBeenCalled();

        mirror.setState((s) => {
            s.values.ok = true;
        });
        expect(doc.toJSON().values).toEqual({
            kept: 1,
            nested: { a: 1 },
            text: "x",
            ok: true,
        });
        mirror.checkStateConsistency();
    });

    it("undoes what was already written when a transform throws", () => {
        const doc = new LoroDoc();
        const mirror = new Mirror({
            doc,
            schema: schema({
                items: schema.LoroList(
                    schema.LoroMap({
                        name: schema.String(),
                        code: schema.String().transform({
                            decode: (value: string) => value,
                            encode: (value: string) => {
                                if (value === "bad") throw new Error("encode");
                                return value;
                            },
                        }),
                    }),
                    (item) => item.name,
                ),
            }),
        });
        mirror.setState({
            items: [
                { name: "a", code: "1" },
                { name: "b", code: "2" },
            ],
        });
        const stateBefore = mirror.getState();
        const subscriber = vi.fn();
        mirror.subscribe(subscriber);

        expect(() => {
            mirror.setState((s) => {
                s.items.shift();
                s.items.push({ name: "c", code: "3" } as never);
                s.items.push({ name: "d", code: "bad" } as never);
            });
        }).toThrow("encode");

        const items = [
            { name: "a", code: "1" },
            { name: "b", code: "2" },
        ];
        expect(doc.getPendingTxnLength()).toBe(0);
        expect(toNormalizedJson(doc)).toEqual({ items });
        expect(mirror.getState()).toEqual({ items });
        expect(subscriber).not.toHaveBeenCalled();
        mirror.checkStateConsistency();

        const peer = new LoroDoc();
        peer.import(doc.export({ mode: "update" }));
        expect(peer.toJSON()).toEqual({ items });

        // The update that failed must not appear with the next one either.
        mirror.setState((s) => {
            s.items[1].code = "9";
        });
        items[1].code = "9";
        expect(toNormalizedJson(doc)).toEqual({ items });
        expect(mirror.getState()).toEqual({ items });
        expect(stateBefore).toEqual({
            items: [
                { name: "a", code: "1" },
                { name: "b", code: "2" },
            ],
        });
    });

    it("keeps edits that others left uncommitted", () => {
        const { doc, mirror } = setup();
        doc.getMap("values").set("external", true);
        expect(() => {
            mirror.setState((s) => {
                s.values.bad = unsupported;
            });
        }).toThrow();
        expect(mirror.getState().values.external).toBe(true);
        expect(doc.getMap("values").get("external")).toBe(true);
        expect(doc.getMap("values").get("bad")).toBeUndefined();
    });

    it("accepts frozen input", () => {
        const { doc, mirror } = setup();
        const nested = Object.freeze({ a: Object.freeze({ b: 1 }) });
        const node = Object.freeze({
            id: "",
            data: Object.freeze({ name: "frozen" }),
            children: Object.freeze([]) as never,
        });
        mirror.setState((s) => {
            s.values.frozen = nested;
            s.tree.push(node as never);
        });
        expect(doc.getMap("values").toJSON().frozen).toEqual({ a: { b: 1 } });
        expect(mirror.getState().tree[1].data.name).toBe("frozen");
        mirror.checkStateConsistency();
    });
});
