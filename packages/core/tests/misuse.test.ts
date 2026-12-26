import { afterEach, describe, expect, it, vi } from "vitest";
import { LoroDoc } from "loro-crdt";
import { Mirror, schema, UpdateSource } from "../src/index.js";

const testSchema = schema({
    list: schema.LoroList(schema.Any()),
    map: schema.LoroMapRecord(schema.Any()),
    tree: schema.LoroTree(schema.LoroMap({ tags: schema.Any() })),
});

function setup() {
    const doc = new LoroDoc();
    return { doc, mirror: new Mirror({ doc, schema: testSchema }) };
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe("the result of an updater", () => {
    it("is ignored if it cannot be a state", () => {
        const { doc, mirror } = setup();
        mirror.setState((s) => s.list.push("a", "b"));
        mirror.setState((s) => delete s.map.missing);
        mirror.setState((s) => s.list.splice(0, 1) as never);
        expect(doc.toJSON().list).toEqual(["b"]);
    });

    it("must not be a promise", async () => {
        const { doc, mirror } = setup();
        expect(() => {
            mirror.setState((async (s: { list: unknown[] }) => {
                await Promise.resolve();
                s.list.push("a");
            }) as never);
        }).toThrow(/async/);
        // The updater goes on with a draft that no longer works. That must not
        // surface as an unhandled rejection.
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(doc.opCount()).toBe(0);
    });
});

describe("an object passed to setState", () => {
    it("can be modified afterwards", () => {
        const { doc, mirror } = setup();
        const item = { tags: ["a"], nested: { n: 1 } };
        const list = [item, "b"];
        const data = { tags: ["a"] };
        const children: never[] = [];
        const tree = [{ id: "", data, children }];
        mirror.setState({ list, tree, map: { item } } as never);
        const state = structuredClone(doc.toJSON());
        const before = mirror.getState();
        const expected = JSON.stringify(before);

        list.push("c");
        item.tags.push("c");
        item.nested.n = 2;
        data.tags.push("c");
        children.push({ id: "", data, children: [] } as never);
        expect(JSON.stringify(mirror.getState())).toBe(expected);
        expect(doc.toJSON()).toEqual(state);
        expect("$cid" in item).toBe(false);

        const { id, ...rest } = before.tree[0];
        const node = { ...rest, id };
        mirror.setState({ tree: [node] });
        node.id = "changed";
        expect(mirror.getState().tree[0].id).toBe(id);

        const pushed = { n: 1 };
        mirror.setState((s) => {
            s.list.push(pushed);
        });
        pushed.n = 2;
        mirror.checkStateConsistency();
    });
});

describe("subscribers", () => {
    it("are all notified even if one throws", () => {
        const { doc, mirror } = setup();
        const last = vi.fn();
        mirror.subscribe(() => {
            throw new Error("first");
        });
        mirror.subscribe(last);
        expect(() => {
            mirror.setState({ list: ["a"] });
        }).toThrow("first");
        expect(last).toHaveBeenCalledTimes(1);
        expect(doc.toJSON().list).toEqual(["a"]);
        mirror.checkStateConsistency();
    });

    it("are warned that setState is ignored during a doc event", () => {
        const { doc, mirror } = setup();
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        mirror.subscribe((_state, { source }) => {
            if (source === UpdateSource.LORO)
                mirror.setState({ map: { a: 1 } });
        });
        doc.getList("list").push(1);
        doc.commit();
        expect(doc.toJSON().map).toEqual({});
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0][0]).toMatch(/setState.*ignored/);
    });
});

describe("initialState", () => {
    const create = (doc: LoroDoc, initialState: Record<string, {}>) =>
        new Mirror({ doc, schema: testSchema, initialState });

    it("warns that content which the doc lacks is not used", () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const mirror = create(new LoroDoc(), { list: ["a"], map: { b: 1 } });
        expect(mirror.getState()).toEqual({ list: [], map: {}, tree: [] });
        expect(warn.mock.calls.map(([message]) => message)).toEqual([
            expect.stringMatching(/initialState.*list/),
            expect.stringMatching(/initialState.*map/),
        ]);
    });

    it("does not warn about an empty shape or a doc with content", () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        create(new LoroDoc(), { list: [], map: {} });
        const doc = new LoroDoc();
        doc.getList("list").push("mine");
        doc.commit();
        create(doc, { list: ["a"] });
        expect(warn).not.toHaveBeenCalled();
    });
});
