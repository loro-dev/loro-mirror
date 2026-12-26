import { describe, expect, it } from "vitest";
import { LoroDoc, LoroMap, LoroMovableList, LoroText } from "loro-crdt";
import { Mirror, schema } from "../src/index.js";

const VALUES = [null, 1, "s", {}, { a: 1 }, [], [1], [{ a: 1 }]];

// The types ask for an idSelector, but plain JavaScript can omit it.
const withoutIds = undefined as never;

const holders = {
    LoroList: schema({ at: schema.LoroList(schema.Any()) }),
    LoroMovableList: schema({
        at: schema.LoroMovableList(schema.Any(), withoutIds),
    }),
    "LoroList with idSelector": schema({
        at: schema.LoroList(schema.Any(), (_item) => "same"),
    }),
    "LoroMovableList with idSelector": schema({
        at: schema.LoroMovableList(schema.Any(), (_item) => "same"),
    }),
};

describe("values that change their type", () => {
    for (const [name, holder] of Object.entries(holders)) {
        it(`are stored as given in a ${name}`, () => {
            const lists = [
                [],
                ...VALUES.map((a) => [a]),
                ...VALUES.flatMap((a) => [
                    [a, 1],
                    [1, a],
                ]),
            ];
            const failures: string[] = [];
            for (const from of lists) {
                for (const to of lists) {
                    const doc = new LoroDoc();
                    const peer = new LoroDoc();
                    const mirror = new Mirror({ doc, schema: holder });
                    const peerMirror = new Mirror({
                        doc: peer,
                        schema: holder,
                    });
                    const change = `${JSON.stringify(from)} -> ${JSON.stringify(to)}`;
                    try {
                        mirror.setState({ at: structuredClone(from) });
                        peer.import(doc.export({ mode: "update" }));
                        mirror.setState({ at: structuredClone(to) });
                        peer.import(doc.export({ mode: "update" }));
                        expect(doc.toJSON()).toEqual({ at: to });
                        expect(mirror.getState()).toEqual({ at: to });
                        expect(peerMirror.getState()).toEqual({ at: to });
                        mirror.checkStateConsistency();
                        peerMirror.checkStateConsistency();
                    } catch (error) {
                        failures.push(
                            `${change}: ${String(error).split("\n")[0]}`,
                        );
                    }
                }
            }
            expect(failures).toEqual([]);
        }, 30_000);
    }

    it("keeps null for an optional container item", () => {
        const doc = new LoroDoc();
        const mirror = new Mirror({
            doc,
            schema: schema({
                list: schema.LoroList(
                    schema.LoroMap({ a: schema.String() }, { required: false }),
                ),
            }),
        });
        mirror.setState({ list: [null, { a: "x" }] } as never);
        expect(doc.toJSON()).toEqual({ list: [null, { a: "x" }] });
        mirror.setState({ list: [{ a: "y" }, null] } as never);
        expect(doc.toJSON()).toEqual({ list: [{ a: "y" }, null] });
        mirror.checkStateConsistency();
    });
});

describe("a container field that was null", () => {
    const fields = schema.LoroMap({
        text: schema.LoroText({ required: false }),
        movable: schema.LoroMovableList(schema.String(), withoutIds, {
            required: false,
        }),
    });

    it("gets the container that its schema asks for", () => {
        const doc = new LoroDoc();
        const mirror = new Mirror({ doc, schema: schema({ map: fields }) });
        mirror.setState({ map: { text: null, movable: null } } as never);
        expect(doc.toJSON()).toEqual({ map: { text: null, movable: null } });
        mirror.setState((s) => {
            s.map.text = "hi";
            s.map.movable = ["a"];
        });
        const map = doc.getMap("map");
        expect(map.get("text")).toBeInstanceOf(LoroText);
        expect(map.get("movable")).toBeInstanceOf(LoroMovableList);
        expect(doc.toJSON()).toEqual({ map: { text: "hi", movable: ["a"] } });
        mirror.checkStateConsistency();
    });

    it("replaces a plain string that an earlier version stored", () => {
        const doc = new LoroDoc();
        doc.getMap("map").set("text", "plain");
        doc.commit();
        const mirror = new Mirror({ doc, schema: schema({ map: fields }) });
        mirror.setState((s) => {
            s.map.text = "plain!";
        });
        const text = (doc.getMap("map") as LoroMap).get("text");
        expect(text).toBeInstanceOf(LoroText);
        expect(String(text)).toBe("plain!");
        mirror.checkStateConsistency();
    });

    it.each([
        [new Uint8Array(), {}],
        [new Uint8Array([1]), { 0: 1 }],
        [{}, new Uint8Array()],
        [new Uint8Array([1]), new Uint8Array([2])],
    ])("tells binary data and maps apart (%o, %o)", (from, to) => {
        const doc = new LoroDoc();
        const mirror = new Mirror({
            doc,
            schema: schema({ r: schema.LoroMapRecord(schema.Any()) }),
        });
        for (const x of [from, to]) {
            mirror.setState({ r: { x } });
            expect(doc.toJSON().r.x).toStrictEqual(x);
        }
    });
});
