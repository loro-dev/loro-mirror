import { LoroDoc } from "loro-crdt";
import { describe, expect, it } from "vitest";
import { Mirror, schema } from "../src/index.js";

const day = (day: number) => new Date(Date.UTC(2025, 0, day));
const sameTime = (a: Date, b: Date) => a.getTime() === b.getTime();

/** Whether setting the date `to`, after `from`, writes anything to the doc. */
function isWritten(
    isEqual: Parameters<
        ReturnType<typeof schema.String>["transform"]
    >[0]["isEqual"],
    from: Date,
    to: Date,
) {
    const doc = new LoroDoc();
    const date = schema.String().transform<Date>({
        decode: (text) => new Date(text),
        encode: (value) => value.toISOString(),
        isEqual: isEqual as "deep-equality",
    });
    const mirror = new Mirror({
        doc,
        schema: schema({
            map: schema.LoroMap({ date }),
            list: schema.LoroList(date),
        }),
    });
    mirror.setState({ map: { date: from }, list: [from] });
    // Only visible in the list: Loro itself ignores setting a field to what it has.
    const before = doc.opCount();
    mirror.setState({ list: [to] });
    const isWritten = doc.opCount() > before;
    mirror.setState({ map: { date: to } });
    expect(doc.toJSON()).toEqual({
        map: { date: to.toISOString() },
        list: [to.toISOString()],
    });
    return isWritten;
}

describe("isEqual of a transform decides whether a new value is written", () => {
    const value = day(1);

    it.each([
        ["by default", undefined, true],
        ["reference-equality", "reference-equality", true],
        ["encoded-value-equality", "encoded-value-equality", false],
        ["deep-equality", "deep-equality", false],
        ["a function", sameTime, false],
    ] as const)("%s", (_name, isEqual, writesEqualValue) => {
        const strategy = isEqual as Parameters<typeof isWritten>[0];
        expect(isWritten(strategy, value, value)).toBe(false);
        expect(isWritten(strategy, value, day(1))).toBe(writesEqualValue);
        expect(isWritten(strategy, value, day(2))).toBe(true);
    });
});

it("sees a change of values that have nothing to compare, wherever they are", () => {
    const url = schema.String().transform<URL>({
        decode: (text) => new URL(text),
        encode: (value) => value.href,
    });
    const doc = new LoroDoc();
    const mirror = new Mirror({
        doc,
        schema: schema({
            map: schema.LoroMap({
                links: schema.LoroList(url),
                lists: schema.LoroList(schema.LoroList(url)),
            }),
        }),
        checkStateConsistency: true,
    });
    for (const name of ["one", "two"]) {
        const link = () => new URL(`https://example.org/${name}`);
        mirror.setState({ map: { links: [link()], lists: [[link()]] } });
        expect(doc.toJSON()).toEqual({
            map: { links: [link().href], lists: [[link().href]] },
        });
    }
});

it("the consistency check compares what is stored", () => {
    let isBroken = false;
    const doc = new LoroDoc();
    const mirror = new Mirror({
        doc,
        schema: schema({
            map: schema.LoroMap({
                link: schema.String().transform<URL>({
                    decode: (text) => new URL(isBroken ? `${text}x` : text),
                    encode: (value) => value.href,
                }),
            }),
        }),
    });
    mirror.setState({ map: { link: new URL("https://example.org/") } });
    mirror.checkStateConsistency();
    isBroken = true;
    expect(() => {
        mirror.checkStateConsistency();
    }).toThrow(/map\.link/);
});
