import { describe, expect, it } from "vitest";
import { LoroDoc, LoroList, LoroMap, LoroMovableList } from "loro-crdt";
import { Mirror, schema } from "../src/index.js";

type Item = { id: string; text: string };
type Kind = "LoroList" | "LoroMovableList";
const KINDS: Kind[] = ["LoroList", "LoroMovableList"];

const itemSchema = schema.LoroMap({
    id: schema.String(),
    text: schema.String(),
});

function schemaFor(kind: Kind) {
    return schema({
        // Both peers create `items` on their own, so it has to be mergeable for
        // the two lists to end up in one.
        root: schema.LoroMap(
            { items: schema[kind](itemSchema, (item) => item.id) },
            { mergeableMapChildContainers: true },
        ),
    });
}

function createPeer(kind: Kind, peerId: `${number}`) {
    const doc = new LoroDoc();
    doc.setPeerId(peerId);
    const mirror = new Mirror({ doc, schema: schemaFor(kind) });
    const list = () =>
        doc.getMap("root").get("items") as LoroList | LoroMovableList;
    return {
        doc,
        mirror,
        items: () => mirror.getState().root.items,
        docItems: () => list().toJSON() as Item[],
        docCids: () =>
            list()
                .toArray()
                .map((item) => (item as LoroMap).id),
    };
}

/** Two peers that both added `{ id: "todo" }` before they first synced. */
function createDuplicates(kind: Kind) {
    const a = createPeer(kind, "1");
    const b = createPeer(kind, "2");
    a.mirror.setState({ root: { items: [{ id: "todo", text: "first" }] } });
    b.mirror.setState({ root: { items: [{ id: "todo", text: "second" }] } });
    a.doc.import(b.doc.export({ mode: "update" }));
    expect(a.docItems()).toEqual([
        { id: "todo", text: "first" },
        { id: "todo", text: "second" },
    ]);
    return a;
}

describe.each(KINDS)("%s items that share an id", (kind) => {
    it.each([
        [0, ["edited", "second"]],
        [1, ["first", "edited"]],
    ])("edits the item at index %i in place", (index, texts) => {
        const peer = createDuplicates(kind);
        const cids = peer.docCids();

        peer.mirror.setState((s) => {
            s.root.items[index].text = "edited";
        });

        expect(peer.docItems().map((x) => x.text)).toEqual(texts);
        expect(peer.items().map((x) => x.text)).toEqual(texts);
        expect(peer.docCids()).toEqual(cids);
    });

    it.each([0, 1])("deletes exactly the item at index %i", (index) => {
        const peer = createDuplicates(kind);
        const survivor = peer.docCids()[1 - index];

        peer.mirror.setState((s) => {
            s.root.items.splice(index, 1);
        });

        expect(peer.docCids()).toEqual([survivor]);
        expect(peer.items().map((x) => x.$cid)).toEqual([survivor]);
    });

    it("keeps both when the state is replaced with plain objects", () => {
        const peer = createDuplicates(kind);
        const cids = peer.docCids();
        const items = [
            { id: "todo", text: "one" },
            { id: "todo", text: "two" },
        ];

        peer.mirror.setState({ root: { items } });

        expect(peer.docItems()).toEqual(items);
        expect(peer.docCids()).toEqual(cids);
    });

    it("can still tell items apart after a replacement without $cid", () => {
        const peer = createDuplicates(kind);
        const [, second] = peer.docCids();
        peer.mirror.setState({
            root: {
                items: [
                    { id: "todo", text: "first" },
                    { id: "todo", text: "second" },
                ],
            },
        });

        peer.mirror.setState((s) => {
            s.root.items.shift();
        });

        expect(peer.docCids()).toEqual([second]);
    });

    it("accepts a frozen item that already matches the doc", () => {
        const peer = createDuplicates(kind);
        const frozen = Object.freeze({ id: "todo", text: "first" });

        peer.mirror.setState({ root: { items: [frozen] } });

        expect(peer.docItems()).toEqual([{ id: "todo", text: "first" }]);
    });

    it("follows an item by $cid when its id is edited", () => {
        const peer = createPeer(kind, "1");
        peer.mirror.setState({ root: { items: [{ id: "a", text: "x" }] } });
        const cids = peer.docCids();

        peer.mirror.setState((s) => {
            s.root.items[0].id = "b";
        });

        expect(peer.docItems()).toEqual([{ id: "b", text: "x" }]);
        expect(peer.docCids()).toEqual(cids);
    });
});

it("LoroMovableList moves the chosen duplicate instead of recreating it", () => {
    const peer = createDuplicates("LoroMovableList");
    const cids = peer.docCids();

    peer.mirror.setState((s) => {
        s.root.items.reverse();
    });

    expect(peer.docCids()).toEqual([...cids].reverse());
    expect(peer.docItems().map((x) => x.text)).toEqual(["second", "first"]);
});

/**
 * Every change between any two lists of up to 3 items whose ids may repeat or be
 * empty. `reuse` keeps the $cid of the item with the same id, like editing a
 * draft does; `plain` passes new objects.
 */
describe.each(KINDS)(
    "%s: all small lists with repeated or empty ids",
    (kind) => {
        const idLists: string[][] = [[]];
        for (const ids of idLists) {
            if (ids.length < 3)
                for (const id of ["", "a"]) idLists.push([...ids, id]);
        }

        it.each(["plain", "reuse"])(
            "writes exactly the requested list (%s)",
            (style) => {
                const failures: string[] = [];
                for (const from of idLists) {
                    for (const to of idLists) {
                        const peer = createPeer(kind, "1");
                        const before = from.map((id, i) => ({
                            id,
                            text: `old${i}`,
                        }));
                        const after = to.map((id, i) => ({
                            id,
                            text: `new${i}`,
                        }));
                        peer.mirror.setState({
                            root: { items: before.map((x) => ({ ...x })) },
                        });
                        peer.mirror.setState((s) => {
                            const unused = [...s.root.items];
                            s.root.items = after.map((item) => {
                                const at = unused.findIndex(
                                    (x) => x.id === item.id,
                                );
                                if (style === "plain" || at < 0)
                                    return { ...item };
                                return Object.assign(
                                    unused.splice(at, 1)[0],
                                    item,
                                );
                            }) as typeof s.root.items;
                        });
                        const want = JSON.stringify(
                            after.map((x) => [x.id, x.text]),
                        );
                        for (const [where, got] of [
                            ["doc", peer.docItems()],
                            ["state", peer.items()],
                        ] as const) {
                            const actual = JSON.stringify(
                                got.map((x) => [x.id, x.text]),
                            );
                            if (actual !== want) {
                                failures.push(
                                    `${where}: ${from.join()} -> ${to.join()}: ${actual}`,
                                );
                            }
                        }
                    }
                }
                expect(failures).toEqual([]);
            },
        );
    },
);
