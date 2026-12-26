import { describe, it, expect } from "vitest";
import { Mirror, schema } from "../src/index.js";
import { LoroDoc } from "loro-crdt";

describe("setState for LoroList", () => {

    it("without selector", async () => {
        const s = schema({
            items: schema.LoroList(schema.Number()),
        });
        const doc = new LoroDoc();
        const m = new Mirror({ doc, schema: s });
        {
            const s = { items: [123] };
            m.setState(s as any);
            expect(doc.toJSON()).toStrictEqual(s);
        }
        let counter = doc.frontiers()[0].counter;
        expect(counter).toBe(0);

        {
            const s = {
                items: [0, 1, 123],
            };
            m.setState(s as any);
            expect(doc.toJSON()).toStrictEqual(s);
        }
        counter = doc.frontiers()[0].counter;
        expect(counter).toBe(2);

        {
            const s = {
                items: [0, 1, 123, 5],
            };
            m.setState(s as any);
            expect(doc.toJSON()).toStrictEqual(s);
        }
        counter = doc.frontiers()[0].counter;
        expect(counter).toBe(3);

        {
            const s = {
                items: [0, 1, 2, 123, 5],
            };
            m.setState(s as any);
            expect(doc.toJSON()).toStrictEqual(s);
        }
        counter = doc.frontiers()[0].counter;
        expect(counter).toBe(4);

        {
            const s = {
                items: [2, 123, 5],
            };
            m.setState(s as any);
            expect(doc.toJSON()).toStrictEqual(s);
        }
        counter = doc.frontiers()[0].counter;
        expect(counter).toBe(6);

        {
            const s = {
                items: [2, 5],
            };
            m.setState(s as any);
            expect(doc.toJSON()).toStrictEqual(s);
        }
        counter = doc.frontiers()[0].counter;
        expect(counter).toBe(7);

        {
            const s = {
                items: [2],
            };
            m.setState(s as any);
            expect(doc.toJSON()).toStrictEqual(s);
        }
        counter = doc.frontiers()[0].counter;
        expect(counter).toBe(8);
    });
});
