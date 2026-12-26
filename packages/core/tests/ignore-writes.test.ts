import { describe, expect, it } from "vitest";
import { EphemeralStore, LoroDoc } from "loro-crdt";
import { Mirror, schema, toNormalizedJson } from "../src/index.js";

const item = schema.LoroMap({
    name: schema.String(),
    memo: schema.Ignore(),
    child: schema.LoroMap(
        { n: schema.Number(), memo: schema.Ignore() },
        { required: false },
    ),
});
const stateSchema = schema({
    map: schema.LoroMapRecord(item),
    list: schema.LoroList(item),
    movable: schema.LoroMovableList(item, (it) => it.name),
    tree: schema.LoroTree(item),
});
// Loro cannot store a function, so this also shows that nothing tries to.
const memo = { open: () => true };
const value = () => ({ name: "a", memo, child: { n: 1, memo } });
const written = { name: "a", child: { n: 1 } };

describe("schema.Ignore() in new containers", () => {
    for (const ephemeral of [false, true]) {
        const suffix = ephemeral ? " with an ephemeralStore" : "";
        const setup = () => {
            const doc = new LoroDoc();
            const mirror = new Mirror({
                doc,
                schema: stateSchema,
                ephemeralStore: ephemeral ? new EphemeralStore() : undefined,
            });
            return { doc, mirror };
        };

        it(`stays in memory${suffix}`, () => {
            const { doc, mirror } = setup();
            mirror.setState({
                map: { k: value() },
                list: [value()],
                movable: [value()],
                tree: [{ data: value(), children: [] }],
            } as never);

            const json = toNormalizedJson(doc) as Record<string, never[]>;
            expect(json.map).toEqual({ k: written });
            expect(json.list).toEqual([written]);
            expect(json.movable).toEqual([written]);
            expect((json.tree[0] as { data: unknown }).data).toEqual(written);

            const state = mirror.getState();
            for (const it of [
                state.map.k,
                state.list[0],
                state.movable[0],
                state.tree[0].data,
            ]) {
                expect(it.memo).toBe(memo);
                expect(it.child?.memo).toBe(memo);
            }
            mirror.checkStateConsistency();
        });

        it(`updates in memory${suffix}`, () => {
            const { doc, mirror } = setup();
            mirror.setState((s) => {
                s.list.push(value() as never);
                s.list.push(value() as never);
            });
            const ops = doc.opCount();
            mirror.setState((s) => {
                s.list[1].memo = "selected";
            });
            expect(doc.opCount()).toBe(ops);
            expect(mirror.getState().list[0].memo).toBe(memo);
            expect(mirror.getState().list[1].memo).toBe("selected");
        });

        it(`follows an item to its new position${suffix}`, () => {
            const { mirror } = setup();
            mirror.setState((s) => {
                for (const name of ["a", "b"]) {
                    const it = { ...value(), name, memo: name };
                    s.list.push(it as never);
                    s.movable.push(it as never);
                }
            });
            mirror.setState((s) => {
                s.list.reverse();
                s.movable.reverse();
            });
            const state = mirror.getState();
            expect(state.list.map((it) => it.memo)).toEqual(["b", "a"]);
            expect(state.movable.map((it) => it.memo)).toEqual(["b", "a"]);
        });
    }

    it("stays with an item that a peer moves", () => {
        const doc = new LoroDoc();
        const mirror = new Mirror({ doc, schema: stateSchema });
        mirror.setState((s) => {
            for (const name of ["a", "b", "c"]) {
                s.movable.push({ ...value(), name, memo: name } as never);
            }
        });
        const before = mirror.getState();
        const peer = new LoroDoc();
        peer.import(doc.export({ mode: "update" }));
        peer.getMovableList("movable").move(0, 2);
        peer.commit();
        doc.import(peer.export({ mode: "update" }));

        const { movable } = mirror.getState();
        expect(movable.map((it) => it.memo)).toEqual(["b", "c", "a"]);
        expect(movable.map((it) => it.child?.memo)).toEqual([memo, memo, memo]);
        expect(before.movable.map((it) => it.memo)).toEqual(["a", "b", "c"]);
        mirror.checkStateConsistency();
    });

    it.each([false, true])(
        "keeps equal and missing values with their items (ephemeral: %s)",
        (ephemeral) => {
            const mirror = new Mirror({
                doc: new LoroDoc(),
                schema: stateSchema,
                ephemeralStore: ephemeral ? new EphemeralStore() : undefined,
            });
            for (const memos of [{ a: memo, b: memo }, { a: memo }]) {
                const list = ["a", "b"].map((name) => ({
                    name,
                    ...(name in memos && { memo }),
                }));
                mirror.setState({ list } as never);
                mirror.setState((s) => {
                    s.list.reverse();
                });
                expect(mirror.getState().list).toEqual([...list].reverse());
            }
        },
    );

    it("keeps values of the same name at the root and in a map apart", () => {
        const mirror = new Mirror({
            doc: new LoroDoc(),
            schema: schema({
                m: schema.LoroMap({ ui: schema.Ignore() }),
                ui: schema.Ignore(),
            }),
            initialState: { m: { ui: "child" }, ui: "root" } as never,
        });
        expect(mirror.getState().ui).toBe("root");
    });
});
