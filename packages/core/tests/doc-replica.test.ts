import { LoroDoc } from "loro-crdt";
import { describe, expect, it } from "vitest";
import { DocReplica } from "../src/core/doc-replica.js";

/**
 * Nothing that `Mirror` writes is known to throw halfway, so this is only a safety net and
 * cannot be reached through it.
 */
describe("a write that throws", () => {
    const setup = () => {
        const doc = new LoroDoc();
        doc.getList("l").push("a");
        doc.getMap("m").set("x", 1);
        doc.commit();
        const replica = new DocReplica<unknown>(doc, doc.toJSON(), {
            read: () => doc.toJSON() as unknown,
            applyEvent: () => doc.toJSON() as unknown,
            onChange: () => {},
            onExternalChange: () => {},
        });
        const fail = () => {
            replica.transact((tx) => {
                tx.write(() => {
                    doc.getList("l").push("ours");
                    doc.getMap("m").set("x", 2);
                    doc.getMap("m").set("y", 2);
                    throw new Error("failed");
                });
            });
        };
        return { doc, replica, fail };
    };

    it("leaves nothing behind", () => {
        const { doc, replica, fail } = setup();
        expect(fail).toThrow("failed");
        expect(doc.toJSON()).toEqual({ l: ["a"], m: { x: 1 } });
        expect(replica.state).toEqual(doc.toJSON());
        expect(doc.getPendingTxnLength()).toBe(0);
    });

    // Loro lets the greater peer win, so try one of each kind.
    for (const peer of ["1", "18446744073709551613"] as const) {
        it.each([true, false])(
            `keeps what a listener adds as peer ${peer} (commit: %s)`,
            (commits) => {
                const { doc, replica, fail } = setup();
                doc.setPeerId(peer);
                let isFirst = true;
                doc.subscribe(() => {
                    if (!isFirst) return;
                    isFirst = false;
                    doc.getList("l").insert(0, "theirs");
                    doc.getMap("m").set("x", 9);
                    if (commits) doc.commit();
                });
                expect(fail).toThrow("failed");
                expect(doc.toJSON()).toEqual({
                    l: ["theirs", "a"],
                    m: { x: 9 },
                });
                expect(replica.state).toEqual(doc.toJSON());
            },
        );
    }
});
