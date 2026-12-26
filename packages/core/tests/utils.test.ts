import { describe, it, expect } from "vitest";
import type { ContainerID } from "loro-crdt";
import {
    deepEqual,
    defineCidProperty,
    reuseUnchanged,
} from "../src/core/utils.js";

describe("Utility Functions", () => {
    describe("deepEqual", () => {
        it("should return true for identical primitive values", () => {
            expect(deepEqual(42, 42)).toBe(true);
            expect(deepEqual("hello", "hello")).toBe(true);
            expect(deepEqual(true, true)).toBe(true);
            expect(deepEqual(null, null)).toBe(true);
            expect(deepEqual(undefined, undefined)).toBe(true);
        });

        it("should return false for different primitive values", () => {
            expect(deepEqual(42, 43)).toBe(false);
            expect(deepEqual("hello", "world")).toBe(false);
            expect(deepEqual(true, false)).toBe(false);
            expect(deepEqual(null, undefined)).toBe(false);
            expect(deepEqual(0, null)).toBe(false);
        });

        it("should return true for identical simple objects", () => {
            expect(deepEqual({ a: 1, b: 2 }, { a: 1, b: 2 })).toBe(true);
            expect(deepEqual({ b: 2, a: 1 }, { a: 1, b: 2 })).toBe(true); // Order doesn't matter
        });

        it("should return false for different simple objects", () => {
            expect(deepEqual({ a: 1, b: 2 }, { a: 1, b: 3 })).toBe(false);
            expect(deepEqual({ a: 1, b: 2 }, { a: 1 })).toBe(false);
            expect(deepEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false);
        });

        it("should return true for identical arrays", () => {
            expect(deepEqual([1, 2, 3], [1, 2, 3])).toBe(true);
        });

        it("should return false for different arrays", () => {
            expect(deepEqual([1, 2, 3], [1, 2, 4])).toBe(false);
            expect(deepEqual([1, 2, 3], [1, 2])).toBe(false);
            expect(deepEqual([1, 2], [1, 2, 3])).toBe(false);
        });

        it("should handle nested objects and arrays", () => {
            expect(
                deepEqual(
                    { a: 1, b: { c: 3, d: [4, 5] } },
                    { a: 1, b: { c: 3, d: [4, 5] } },
                ),
            ).toBe(true);

            expect(
                deepEqual(
                    { a: 1, b: { c: 3, d: [4, 5] } },
                    { a: 1, b: { c: 3, d: [4, 6] } },
                ),
            ).toBe(false);
        });
    });
});

describe("reuseUnchanged", () => {
    it.each([
        ["a removed key", { a: 1, b: undefined }, { a: 1 }],
        ["a renamed key", { a: undefined }, { b: undefined }],
        ["a removed item", [1, 2], [1]],
        ["an array in place of an object", {}, []],
        ["a changed Date", { d: new Date(1) }, { d: new Date(2) }],
    ])("does not reuse a parent with %s", (_name, previous, next) => {
        expect(reuseUnchanged<unknown>(previous, next)).toBe(next);
    });

    it("does not reuse an equal map that is another container", () => {
        const previous = { x: 1 };
        const next = { x: 1 };
        defineCidProperty(previous, "cid:1@1:Map" as ContainerID);
        defineCidProperty(next, "cid:2@1:Map" as ContainerID);
        expect(reuseUnchanged(previous, next)).toBe(next);
    });
});
