import { describe, expect, it } from "vitest";
import { EphemeralStore, LoroDoc, LoroMap } from "loro-crdt";
import { Mirror, schema, toNormalizedJson } from "../src/index.js";

const recordSchema = schema({ r: schema.LoroMapRecord(schema.Any()) });
const PROTOTYPE_NAMES = ["toString", "constructor", "prototype", "valueOf"];

describe("map keys with a special meaning in JavaScript", () => {
    for (const key of ["", ...PROTOTYPE_NAMES]) {
        for (const rootSchema of [recordSchema, undefined]) {
            const name = rootSchema ? "with" : "without";
            it(`stores, updates and deletes ${JSON.stringify(key)} ${name} a schema`, () => {
                const doc = new LoroDoc();
                const mirror = new Mirror({ doc, schema: rootSchema });
                const steps = [
                    {},
                    { [key]: "a" },
                    { [key]: { nested: 1 } },
                    { [key]: null, other: undefined },
                    {},
                ];
                for (const r of steps) {
                    mirror.setState({ r } as never);
                    const expected = JSON.parse(JSON.stringify(r));
                    expect(doc.getMap("r").toJSON()).toEqual(expected);
                    expect(mirror.getState()).toEqual({ r: expected });
                    mirror.checkStateConsistency();
                }
            });
        }
    }

    it("accepts them as declared fields and as roots", () => {
        const fields = Object.fromEntries(
            PROTOTYPE_NAMES.map((key) => [
                key,
                schema.String({ required: false }),
            ]),
        );
        const doc = new LoroDoc();
        const mirror = new Mirror({
            doc,
            schema: schema({ toString: schema.LoroMap(fields) }),
        });
        mirror.setState({ toString: {} } as never);
        mirror.setState({ toString: { valueOf: "a" } } as never);
        expect(doc.toJSON()).toEqual({ toString: { valueOf: "a" } });

        const loose = new LoroDoc();
        const looseMirror = new Mirror({ doc: loose });
        looseMirror.setState({ constructor: { a: 1 } } as never);
        expect(loose.toJSON()).toEqual({ constructor: { a: 1 } });
        looseMirror.checkStateConsistency();
    });
});

describe("keys that a mirrored map cannot have", () => {
    // `$cid` is set by Mirror, and `__proto__` would replace the prototype.
    function writeReserved(doc: LoroDoc) {
        const map = doc.getMap("r");
        map.set("$cid", "forged");
        map.setContainer("__proto__", new LoroMap()).set("isAdmin", true);
        map.set("plain", 1);
        const nested = map.setContainer("nested", new LoroMap());
        nested.set("$cid", "forged");
        nested.set("__proto__", { isAdmin: true });
        nested.set("value", JSON.parse('{"__proto__":{"isAdmin":true}}'));
        doc.commit();
    }

    for (const rootSchema of [recordSchema, undefined]) {
        const name = rootSchema ? "with" : "without";
        it(`are left out when a peer writes them, ${name} a schema`, () => {
            const existing = new LoroDoc();
            writeReserved(existing);
            const doc = new LoroDoc();
            const live = new Mirror({ doc, schema: rootSchema });
            doc.import(existing.export({ mode: "snapshot" }));

            const mirrors = [
                new Mirror({ doc: existing, schema: rootSchema }),
                live,
            ];
            for (const mirror of mirrors) {
                const { r } = mirror.getState() as {
                    r: Record<string, Record<string, Record<string, unknown>>>;
                };
                expect(Object.keys(r).sort()).toEqual(["nested", "plain"]);
                expect(r.isAdmin).toBeUndefined();
                expect(r.nested.isAdmin).toBeUndefined();
                expect(r.nested.value.isAdmin).toBeUndefined();
                expect((r as { $cid?: unknown }).$cid).toMatch(/^cid:/);
                mirror.checkStateConsistency();
            }

            // They survive an edit of the same map.
            live.setState({ r: { plain: 2 } } as never);
            expect(doc.getMap("r").get("$cid")).toBe("forged");
            doc.getMap("r").delete("$cid");
            doc.getMap("r").delete("__proto__");
            doc.commit();
            expect(live.getState()).toEqual({ r: { plain: 2 } });
        });
    }

    it("never touch Object.prototype when a peer edits what is below them", () => {
        for (const rootSchema of [recordSchema, undefined]) {
            const peer = new LoroDoc();
            const root = peer.getMap("r");
            const hidden = root.setContainer("__proto__", new LoroMap());
            const deeper = hidden.setContainer("deeper", new LoroMap());
            peer.commit();
            const doc = new LoroDoc();
            const store = new EphemeralStore();
            const mirror = new Mirror({
                doc,
                schema: rootSchema,
                ephemeralStore: store,
            });
            const sync = () =>
                doc.import(
                    peer.export({ mode: "update", from: doc.oplogVersion() }),
                );
            sync();
            const properties = Reflect.ownKeys(Object.prototype);
            hidden.set("isAdmin", true);
            deeper.set("isAdmin", true);
            sync();
            for (const id of [root.id, hidden.id, deeper.id]) {
                store.set(id, { isAdmin: false, toString: 1, $cid: "x" });
            }
            expect(Reflect.ownKeys(Object.prototype)).toEqual(properties);
            expect(typeof Object.prototype.toString).toBe("function");
            expect(mirror.getState()).toEqual({ r: {} });
            const { r } = mirror.getState() as { r: { $cid: string } };
            expect(r.$cid).toBe(root.id);
            mirror.dispose();
        }
    });

    it("reject __proto__ in an update", () => {
        const doc = new LoroDoc();
        const mirror = new Mirror({ doc, schema: recordSchema });
        const r = JSON.parse('{"a":{"__proto__":{"isAdmin":true}}}');
        expect(() => {
            mirror.setState({ r });
        }).toThrow(/__proto__.*"r\.a"/);
        expect(doc.opCount()).toBe(0);
    });

    it("are left out of toNormalizedJson", () => {
        const doc = new LoroDoc();
        writeReserved(doc);
        const { r } = toNormalizedJson(doc) as { r: { isAdmin?: boolean } };
        expect(Object.keys(r).sort()).toEqual(["nested", "plain"]);
        expect(r.isAdmin).toBeUndefined();
    });
});
