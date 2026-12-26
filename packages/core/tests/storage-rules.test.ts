import {
    isContainer,
    LoroDoc,
    type LoroList,
    LoroMap,
    LoroText,
} from "loro-crdt";
import { describe, expect, it, vi } from "vitest";
import { Mirror, schema } from "../src/index.js";

/**
 * How a value is stored only depends on its place in the schema. It must not matter
 * whether it is written directly or along with a new container around it, nor which
 * mirror created that container.
 */
describe("where values are stored", () => {
    const typeOf = (value: unknown) =>
        isContainer(value) ? value.kind() : typeof value;

    it("keeps schema.String() a plain string with defaultLoroText", () => {
        const doc = new LoroDoc();
        const mirror = new Mirror({
            doc,
            inferOptions: { defaultLoroText: true },
            schema: schema({
                map: schema.LoroMap({ name: schema.String() }),
                maps: schema.LoroList(
                    schema.LoroMap({ name: schema.String() }),
                ),
                names: schema.LoroList(schema.String()),
            }),
        });
        mirror.setState((s) => {
            s.map.name = "a";
            s.maps.push({ name: "b" });
            s.names.push("c");
        });
        const map = doc.getList("maps").get(0) as LoroMap;
        expect(typeOf(doc.getMap("map").get("name"))).toBe("string");
        expect(typeOf(map.get("name"))).toBe("string");
        expect(typeOf(doc.getList("names").get(0))).toBe("string");
    });

    it("edits a text that schema.String() finds in the doc", () => {
        const doc = new LoroDoc();
        const text = doc.getMap("map").setContainer("name", new LoroText());
        text.insert(0, "Hello");
        doc.commit();
        const mirror = new Mirror({
            doc,
            schema: schema({ map: schema.LoroMap({ name: schema.String() }) }),
        });
        mirror.setState((s) => {
            s.map.name = "Hello!";
        });
        expect(text.toString()).toBe("Hello!");
        mirror.checkStateConsistency();
    });

    it("creates mergeable maps below schema.Any() after a reload, too", () => {
        const withAny = schema({
            map: schema.LoroMap(
                { any: schema.Any() },
                { mergeableMapChildContainers: true },
            ),
        });
        const [a, b] = [new LoroDoc(), new LoroDoc()];
        new Mirror({ doc: a, schema: withAny }).setState({ map: { any: {} } });
        b.import(a.export({ mode: "snapshot" }));
        const mirrors = [a, b].map((doc) => {
            const mirror = new Mirror({ doc, schema: withAny });
            mirror.setState((s) => {
                (s.map.any as Record<string, unknown>).same = {
                    [String(doc === a)]: 1,
                };
            });
            return mirror;
        });
        a.import(b.export({ mode: "update" }));
        // Both wrote to the same container, so neither lost its key.
        expect(mirrors[0].getState().map.any).toEqual({
            same: { true: 1, false: 1 },
        });
    });

    it("stores items of an ignored list the same way in a new container", () => {
        const doc = new LoroDoc();
        const mirror = new Mirror({
            doc,
            schema: schema({
                list: schema.LoroList(schema.Ignore()),
                lists: schema.LoroList(schema.LoroList(schema.Ignore())),
            }),
        });
        mirror.setState((s) => {
            s.list.push({ x: 1 });
            s.lists.push([{ x: 1 }]);
        });
        const nested = doc.getList("lists").get(0) as LoroList;
        expect(typeOf(doc.getList("list").get(0))).toBe("object");
        expect(typeOf(nested.get(0))).toBe("object");
        expect(doc.toJSON()).toEqual({ list: [{ x: 1 }], lists: [[{ x: 1 }]] });
    });

    it("stores a value that does not fit the schema as it is", () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const doc = new LoroDoc();
        const mirror = new Mirror({
            doc,
            validateUpdates: false,
            schema: schema({
                map: schema.LoroMap({ text: schema.LoroText() }),
            }),
        });
        mirror.setState({ map: { text: { a: 1 } } } as never);
        expect(warn).toHaveBeenCalledOnce();
        warn.mockRestore();
        expect(doc.toJSON()).toEqual({ map: { text: { a: 1 } } });
        mirror.checkStateConsistency();
    });

    it("follows declared fields and the catchall of a map", () => {
        const doc = new LoroDoc();
        const mirror = new Mirror({
            doc,
            schema: schema({
                map: schema
                    .LoroMap({ title: schema.LoroText() })
                    .catchall(schema.LoroList(schema.Number())),
            }),
        });
        mirror.setState({ map: { title: "t", other: [1] } } as never);
        const map = doc.getMap("map");
        expect(typeOf(map.get("title"))).toBe("Text");
        expect(typeOf(map.get("other"))).toBe("List");
        mirror.checkStateConsistency();
    });

    it("ignores a root of another type with the same name", () => {
        const doc = new LoroDoc();
        const mirror = new Mirror({
            doc,
            schema: schema({ root: schema.LoroMap({ x: schema.Number() }) }),
        });
        doc.getList("root").push("item");
        doc.getTree("root").createNode().data.set("y", 2);
        doc.commit();
        mirror.setState((s) => {
            s.root.x = 1;
        });
        expect(mirror.getState()).toEqual({ root: { x: 1 } });
        expect(doc.getMap("root").toJSON()).toEqual({ x: 1 });
        expect(doc.getList("root").toJSON()).toEqual(["item"]);
        mirror.checkStateConsistency();
    });

    it("ignores a root of a similar type with the same name, and all below it", () => {
        const doc = new LoroDoc();
        const mirror = new Mirror({
            doc,
            schema: schema({
                r: schema.LoroList(schema.LoroMap({ x: schema.Number() })),
            }),
        });
        mirror.setState({ r: [{ x: 3 }] });
        const peer = new LoroDoc();
        const other = peer
            .getMovableList("r")
            .insertContainer(0, new LoroMap());
        peer.commit();
        doc.import(peer.export({ mode: "update" }));
        other.set("x", 8);
        peer.commit();
        doc.import(peer.export({ mode: "update" }));
        expect(mirror.getState()).toEqual({ r: [{ x: 3 }] });
    });

    it("shows the same of several roots with one name as the doc does", () => {
        const doc = new LoroDoc();
        const mirror = new Mirror({ doc });
        const check = () => {
            doc.commit();
            expect(mirror.getState()).toEqual(doc.toJSON());
        };
        doc.getList("r").push("L");
        check();
        doc.getMovableList("r").push("M");
        check();
        doc.getList("r").push("L2");
        check();
        mirror.setState((s) => {
            (s as { r: string[] }).r.push("X");
        });
        check();
        doc.getMovableList("r").delete(0, 1);
        check();
    });
});
