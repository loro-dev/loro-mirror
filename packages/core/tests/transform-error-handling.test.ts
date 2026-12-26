import { describe, expect, it } from "vitest";
import { LoroDoc } from "loro-crdt";
import { Mirror } from "../src/core/mirror.js";
import { schema } from "../src/schema/index.js";

describe("Transform Error Handling", () => {
    describe("decode errors", () => {
        it("propagates error when decode throws on setState initialization", () => {
            const doc = new LoroDoc();
            const throwingTransform = {
                decode: (_s: string) => {
                    throw new Error("Decode failed: invalid format");
                },
                encode: (d: Date) => d.toISOString(),
            };

            const testSchema = schema({
                record: schema.LoroMap({
                    date: schema.String().transform(throwingTransform),
                }),
            });

            // Pre-populate doc with data that will trigger decode on Mirror init
            doc.getMap("record").set("date", "invalid-date");

            expect(() => {
                new Mirror({ doc, schema: testSchema });
            }).toThrow("Decode failed");
        });
    });

    describe("encode errors", () => {
        it("propagates error when encode returns wrong type", () => {
            const doc = new LoroDoc();
            const badTransform = {
                decode: (s: string) => ({ value: s }),
                encode: (_obj: { value: string }) => 123 as unknown as string, // Returns number instead of string
                validateEncodedType: true, // Enable encode type checking
            };

            const testSchema = schema({
                record: schema.LoroMap({
                    field: schema.String().transform(badTransform),
                }),
            });

            const mirror = new Mirror({ doc, schema: testSchema });

            // This should fail - Loro expects string but gets number
            expect(() => {
                mirror.setState({ record: { field: { value: "test" } } });
            }).toThrow();
        });
    });

    describe("list transform errors", () => {
        it("propagates decode error for list items", () => {
            const doc = new LoroDoc();
            const throwingTransform = {
                decode: (s: string) => {
                    if (s === "bad") throw new Error("Bad item in list");
                    return new Date(s);
                },
                encode: (d: Date) => d.toISOString(),
            };

            const testSchema = schema({
                dates: schema.LoroList(
                    schema.String().transform(throwingTransform),
                ),
            });

            // Pre-populate with bad data
            const list = doc.getList("dates");
            list.insert(0, "2025-01-01T00:00:00.000Z");
            list.insert(1, "bad");

            expect(() => {
                new Mirror({ doc, schema: testSchema });
            }).toThrow("Bad item in list");
        });
    });
});
