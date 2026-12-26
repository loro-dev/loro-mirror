import { describe, expect, it } from "vitest";
import { LoroDoc } from "loro-crdt";
import { Mirror, schema } from "../src/index.js";

const optional = { required: false } as const;
const optionalRoots = schema({
    map: schema.LoroMap({ a: schema.Number({ required: false }) }, optional),
    list: schema.LoroList(schema.String(), undefined, optional),
    movable: schema.LoroMovableList(schema.String(), (x) => x, optional),
    text: schema.LoroText(optional),
    tree: schema.LoroTree(schema.LoroMap({ a: schema.Number() }), optional),
});
const full = {
    map: { a: 1 },
    list: ["a"],
    movable: ["b"],
    text: "c",
    tree: [{ data: { a: 2 }, children: [] }],
};
const empty = { map: {}, list: [], movable: [], text: "", tree: [] };

// Loro roots always exist, so removing one can only empty it.
describe("removing a root field", () => {
    const removals = {
        "a returned state without it": (key: string) => (s: object) =>
            Object.fromEntries(Object.entries(s).filter(([k]) => k !== key)),
        "delete in a draft": (key: string) => (s: Record<string, unknown>) => {
            delete s[key];
        },
        undefined: (key: string) => ({ [key]: undefined }),
        null: (key: string) => ({ [key]: null }),
    };
    for (const [name, remove] of Object.entries(removals)) {
        it.each(Object.keys(full))(`by ${name} empties %s`, (key) => {
            const doc = new LoroDoc();
            const mirror = new Mirror({ doc, schema: optionalRoots });
            mirror.setState(full as never);
            mirror.setState(remove(key) as never);
            expect(doc.toJSON()[key]).toEqual(empty[key as keyof typeof empty]);
            mirror.checkStateConsistency();
            mirror.setState(full as never);
            expect(doc.toJSON().text).toBe("c");
            mirror.checkStateConsistency();
        });
    }

    it("empties it without a schema too", () => {
        const doc = new LoroDoc();
        const mirror = new Mirror({ doc });
        mirror.setState({ map: { a: 1 }, list: [1], text: "hi" } as never);
        expect(doc.getText("text").toString()).toBe("hi");
        mirror.setState(() => ({ list: [1] }) as never);
        expect(doc.toJSON()).toEqual({ map: {}, list: [1], text: "" });
        mirror.checkStateConsistency();
    });

    it("is rejected if the field is required", () => {
        const doc = new LoroDoc();
        const mirror = new Mirror({
            doc,
            schema: schema({
                list: schema.LoroList(schema.String(), undefined, {
                    required: true,
                }),
            }),
        });
        expect(() => {
            mirror.setState({ list: undefined });
        }).toThrow("list: Value is required");
    });
});

it("explains that a root cannot be a number", () => {
    const mirror = new Mirror({ doc: new LoroDoc() });
    expect(() => {
        mirror.setState({ count: 1 } as never);
    }).toThrow(/"count".*root/);
});
