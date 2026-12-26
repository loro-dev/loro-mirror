import { it, expect } from "vitest";
import { LoroDoc, LoroMap } from "loro-crdt";
import { Mirror, schema } from "../src/index.js";

it("Applying remote event then calling setState immediately may cause an event apply order issue", async () => {
    const docA = new LoroDoc();
    const docB = new LoroDoc();
    docA.getText("t").update("Hello");
    docB.import(docA.export({ mode: "snapshot" }));
    const m = new Mirror({
        doc: docA,
        schema: schema({
            t: schema.LoroText(),
        }),
    });

    docB.getText("t").push(" ABC!");
    docA.import(docB.export({ mode: "update" }));
    m.setState({ t: "" });
    await Promise.resolve();
    expect(m.getState()).toStrictEqual(docA.toJSON());
});

it("doc with map record containers misses $cid in initial getState (repro)", () => {
    const doc = new LoroDoc();
    const root = doc.getMap("root");
    const todo = new LoroMap();
    todo.set("text", "Buy eggs");
    root.setContainer("todo-1", todo);
    const list = doc.getList("list");
    list.pushContainer(new LoroMap());
    doc.commit();

    const todoSchema = schema({
        root: schema.LoroMapRecord(
            schema.LoroMap({
                text: schema.String(),
            }),
        ),
        list: schema.LoroList(schema.LoroMap({})),
    });

    const m = new Mirror({
        doc,
        schema: todoSchema,
    });

    const state = m.getState() as any;
    expect(state.root).toBeDefined();
    expect(state.root["todo-1"]).toBeDefined();
    // Bug: $cid is currently missing even though the container exists in the doc
    expect(typeof state.root["todo-1"].$cid).toBe("string");
    expect(typeof state.list[0].$cid).toBe("string");
});
