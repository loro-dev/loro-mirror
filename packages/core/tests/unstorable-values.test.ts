import { describe, expect, it } from "vitest";
import { LoroDoc } from "loro-crdt";
import { Mirror, schema } from "../src/index.js";

const looseSchema = schema({
    r: schema.LoroMapRecord(schema.Any()),
    list: schema.LoroList(schema.Any()),
    optional: schema.LoroList(schema.LoroMap({}, { required: false })),
});

describe("values that Loro cannot represent", () => {
    const cases: [string, () => object, RegExp][] = [
        ["undefined in a list", () => ({ list: [1, undefined] }), /"list\.1"/],
        [
            "undefined in a nested list",
            () => ({ r: { a: [undefined] } }),
            /"r\.a\.0"/,
        ],
        // oxlint-disable-next-line no-sparse-arrays
        ["a hole in a list", () => ({ list: [1, , 2] }), /"list\.1"/],
        [
            "undefined instead of an optional map",
            () => ({ optional: [undefined] }),
            /"optional\.0"/,
        ],
        [
            "a Date",
            () => ({ r: { a: { at: new Date(0) } } }),
            /Date.*"r\.a\.at"/,
        ],
        ["a Map", () => ({ r: { a: new Map([[1, 2]]) } }), /Map.*"r\.a"/],
        ["a Set", () => ({ list: [new Set([1])] }), /Set.*"list\.0"/],
        ["a RegExp", () => ({ r: { a: { b: /x/ } } }), /RegExp.*"r\.a\.b"/],
    ];
    for (const [name, value, message] of cases) {
        it(`rejects ${name}`, () => {
            const doc = new LoroDoc();
            const mirror = new Mirror({ doc, schema: looseSchema });
            const before = mirror.getState();
            expect(() => {
                mirror.setState(value() as never);
            }).toThrow(message);
            expect(doc.opCount()).toBe(0);
            expect(mirror.getState()).toBe(before);
        });
    }

    it("still treats undefined in a map as an absent field", () => {
        const doc = new LoroDoc();
        const mirror = new Mirror({ doc, schema: looseSchema });
        mirror.setState({ r: { a: undefined, b: { c: undefined } } });
        expect(doc.getMap("r").toJSON()).toEqual({ b: {} });
        mirror.checkStateConsistency();
    });
});

describe("binary values", () => {
    it("are stored as such, also when they move", () => {
        const doc = new LoroDoc();
        const mirror = new Mirror({ doc, schema: looseSchema });
        const bytes = new Uint8Array([1, 2, 3]);
        mirror.setState({ r: { bytes }, list: [bytes] });
        expect(doc.getMap("r").get("bytes")).toEqual(bytes);
        mirror.setState((s) => {
            s.list.unshift("first");
        });
        expect(doc.getList("list").get(1)).toEqual(bytes);
        mirror.checkStateConsistency();
    });
});
