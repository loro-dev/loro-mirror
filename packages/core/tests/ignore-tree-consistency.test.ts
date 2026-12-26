import { expect, it } from "vitest";
import { LoroDoc, LoroList } from "loro-crdt";
import { Mirror, schema } from "../src/index.js";

it("Ignore in tree data does not break a subsequent normal write", () => {
    const doc = new LoroDoc();
    const node = doc.getTree("tree").createNode();
    node.data.set("name", "before");
    const cache = node.data.setContainer("cache", new LoroList());
    cache.push("original");
    doc.commit();
    const mirror = new Mirror({
        doc,
        checkStateConsistency: true,
        schema: schema({
            tree: schema.LoroTree(
                schema.LoroMap({
                    name: schema.String(),
                    cache: schema.Ignore(),
                }),
            ),
        }),
    });
    cache.push("doc-only");
    doc.commit();
    expect(() => {
        mirror.setState((draft) => {
            draft.tree[0].data.name = "after";
        });
    }).not.toThrow();
    expect(node.data.get("name")).toBe("after");
    mirror.dispose();
});

it("preserves nested tree Ignore values while checking ordinary descendants", () => {
    const doc = new LoroDoc();
    const root = doc.getTree("tree").createNode();
    const child = root.createNode();
    for (const node of [root, child]) {
        node.data.set("name", "before");
        node.data.setContainer("cache", new LoroList()).push("old");
    }
    doc.commit();
    const mirror = new Mirror({
        doc,
        checkStateConsistency: true,
        schema: schema({
            tree: schema.LoroTree(
                schema.LoroMap({
                    name: schema.String(),
                    cache: schema.Ignore(),
                }),
            ),
        }),
    });
    (child.data.get("cache") as LoroList).push("ignored");
    doc.commit();
    mirror.setState((draft) => {
        draft.tree[0].children[0].data.name = "after";
    });
    expect(child.data.get("name")).toBe("after");
    expect(() => {
        mirror.checkStateConsistency();
    }).not.toThrow();
    mirror.dispose();
});

it("excludes Ignore list items, but not the list's length", () => {
    const doc = new LoroDoc();
    const mirror = new Mirror({
        doc,
        checkStateConsistency: true,
        schema: schema({
            meta: schema.LoroMap({ list: schema.LoroList(schema.Ignore()) }),
        }),
    });
    // The new object has no container id, and Loro does not store a Date as is.
    for (const item of [{ a: 1 }, { a: 2 }, { a: new Date(0) }]) {
        mirror.setState({ meta: { list: [item] } });
        expect(mirror.getState().meta.list).toEqual([item]);
    }

    mirror.getState().meta.list.push("not in the doc");
    expect(() => {
        mirror.checkStateConsistency();
    }).toThrow("State diverged");
    mirror.dispose();
});

it("takes Ignore list items from the doc when others change them", () => {
    const doc = new LoroDoc();
    const list = doc.getList("list");
    list.push("a");
    list.push("b");
    doc.commit();
    const mirror = new Mirror({
        doc,
        schema: schema({
            list: schema.LoroList(schema.Ignore()),
            meta: schema.LoroMap({ x: schema.Number() }),
        }),
    });
    let done = false;
    mirror.subscribe(() => {
        if (done) return;
        done = true;
        // Left uncommitted, so the state is read from the doc again.
        list.delete(0, 1);
        list.push("c");
    });
    doc.getMap("meta").set("x", 1);
    mirror.setState((s) => {
        s.meta.x = 2;
    });
    expect(mirror.getState().list).toEqual(["b", "c"]);
    mirror.dispose();
});

it("does not register containers while checking consistency", () => {
    const doc = new LoroDoc();
    const cache = doc.getMap("meta").setContainer("cache", new LoroList());
    doc.commit();
    const mirror = new Mirror({
        doc,
        schema: schema({ meta: schema.LoroMap({ cache: schema.Ignore() }) }),
    });
    cache.insertContainer(0, new LoroList());
    doc.commit();
    const before = mirror.getContainerIds();
    mirror.checkStateConsistency();
    expect(mirror.getContainerIds()).toEqual(before);
    mirror.dispose();
});
