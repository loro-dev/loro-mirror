import { describe, expect, it, vi } from "vitest";
import { EphemeralStore, LoroDoc, LoroList, LoroMap } from "loro-crdt";
import {
    Mirror,
    schema,
    toNormalizedJson,
    UpdateSource,
} from "../src/index.js";

const appSchema = schema({
    items: schema.LoroList(schema.String()),
    meta: schema.LoroMap({ x: schema.Number() }),
});

function createDoc() {
    const doc = new LoroDoc();
    doc.setPeerId("1");
    doc.getList("items").push("a");
    doc.getList("items").push("b");
    doc.getMap("meta").set("x", 0);
    doc.commit();
    return doc;
}

function setup() {
    const doc = createDoc();
    const mirror = new Mirror({ doc, schema: appSchema });
    return { doc, mirror, items: doc.getList("items") };
}

function mulberry32(seed: number) {
    return () => {
        seed = (seed + 0x6d2b79f5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** Both sides must equal the literal, so neither can drift with the other. */
function expectBoth(
    doc: LoroDoc,
    mirror: { getState(): unknown; checkStateConsistency(): void },
    expected: { items: string[]; meta: { x: number } },
) {
    expect(doc.toJSON()).toEqual(expected);
    expect(mirror.getState()).toEqual(expected);
    mirror.checkStateConsistency();
}

describe("external doc operations around setState", () => {
    it("shows pending external operations to a function updater", () => {
        const { doc, mirror, items } = setup();
        items.delete(0, 1);
        let seen: string[] = [];
        mirror.setState((s) => {
            seen = [...s.items];
            s.meta.x = 1;
        });
        expect(seen).toEqual(["b"]);
        expectBoth(doc, mirror, { items: ["b"], meta: { x: 1 } });
    });

    it("does not delete the wrong item after a pending external delete", () => {
        const { doc, mirror, items } = setup();
        items.delete(0, 1);
        mirror.setState((s) => {
            s.meta.x = 1;
        });
        // The user removes "a", which is already gone.
        mirror.setState((s) => {
            const index = s.items.indexOf("a");
            if (index >= 0) s.items.splice(index, 1);
        });
        expectBoth(doc, mirror, { items: ["b"], meta: { x: 1 } });
    });

    it("merges an object update into the synchronized state", () => {
        const { doc, mirror, items } = setup();
        items.delete(0, 1);
        mirror.setState({ meta: { x: 1 } });
        expectBoth(doc, mirror, { items: ["b"], meta: { x: 1 } });
    });

    it("announces external operations before and separately from its own", () => {
        const { doc, mirror, items } = setup();
        const seen: unknown[] = [];
        mirror.subscribe((state, { source, tags }) =>
            seen.push([source, tags, [...state.items], state.meta.x]),
        );
        const origins: unknown[] = [];
        doc.subscribe((e) => origins.push(e.origin));

        doc.setNextCommitOptions({ origin: "external" });
        items.delete(0, 1);
        mirror.setState(
            (s) => {
                s.meta.x = 1;
            },
            { origin: "mine", tags: "t" },
        );
        expect(seen).toEqual([
            [UpdateSource.LORO, undefined, ["b"], 0],
            [UpdateSource.MIRROR, ["t"], ["b"], 1],
        ]);
        expect(origins).toEqual(["external", "mine"]);
    });

    it.each([
        [
            "the change itself",
            (s: { meta: { x: number } }) => void (s.meta.x = 1),
        ],
        ["a later commit after a no-op", () => {}],
    ])("keeps metadata set for the next commit for %s", (_name, updater) => {
        const { doc, mirror, items } = setup();
        const origins: unknown[] = [];
        doc.subscribe((e) => origins.push(e.origin));
        doc.setNextCommitOptions({ origin: "mine", message: "msg" });
        mirror.setState(updater);
        items.push("c");
        doc.commit();
        expect(origins[0]).toBe("mine");
        expect(doc.getChangeAt({ peer: "1", counter: 3 }).message).toBe("msg");
    });

    it("does not re-apply operations that were pending at construction", () => {
        const doc = createDoc();
        const items = doc.getList("items");
        items.push("c");
        const mirror = new Mirror({ doc, schema: appSchema });
        items.push("d");
        mirror.setState((s) => {
            s.meta.x = 1;
        });
        expectBoth(doc, mirror, {
            items: ["a", "b", "c", "d"],
            meta: { x: 1 },
        });
    });

    it("lets a throwing updater leave the synchronized state intact", () => {
        const { doc, mirror, items } = setup();
        items.delete(0, 1);
        expect(() => {
            mirror.setState(() => {
                throw new Error("boom");
            });
        }).toThrow("boom");
        expectBoth(doc, mirror, { items: ["b"], meta: { x: 0 } });
        mirror.setState((s) => {
            s.items.push("c");
        });
        expectBoth(doc, mirror, { items: ["b", "c"], meta: { x: 0 } });
    });

    it("recovers when writing to the doc fails half way", () => {
        const { doc, mirror } = setup();
        const failingSet = vi
            .spyOn(LoroMap.prototype, "set")
            .mockImplementation(() => {
                throw new Error("write failed");
            });
        try {
            expect(() => {
                mirror.setState((s) => {
                    s.items.push("c");
                    s.meta.x = 1;
                });
            }).toThrow("write failed");
        } finally {
            failingSet.mockRestore();
        }
        // "c" reached the doc before the failure; the next write must see it.
        mirror.setState((s) => {
            s.items.splice(s.items.indexOf("b"), 1);
        });
        expectBoth(doc, mirror, { items: ["a", "c"], meta: { x: 0 } });
    });

    it.each([
        ["uncommitted", false],
        ["committed", true],
    ])("rejects %s doc edits made inside the updater", (_name, commit) => {
        const { doc, mirror, items } = setup();
        expect(() => {
            mirror.setState((s) => {
                items.delete(0, 1);
                if (commit) doc.commit();
                s.items.push("c");
            });
        }).toThrow("modified while setState was computing");
        expectBoth(doc, mirror, { items: ["b"], meta: { x: 0 } });
    });
});

describe("reentrancy", () => {
    it("applies setState called from a doc listener exactly once", () => {
        const { doc, mirror, items } = setup();
        let done = false;
        doc.subscribe(() => {
            if (done) return;
            done = true;
            mirror.setState((s) => {
                s.items.push("nested");
            });
        });
        items.delete(0, 1);
        doc.commit();
        expectBoth(doc, mirror, { items: ["b", "nested"], meta: { x: 0 } });
    });

    it("sees an event a doc listener received before Mirror did", () => {
        const doc = createDoc();
        const items = doc.getList("items");
        let mirror: Mirror<typeof appSchema> | undefined;
        let seen: string[] = [];
        doc.subscribe(() => {
            if (seen.length) return;
            mirror?.setState((s) => {
                seen = [...s.items];
                s.items.push("nested");
            });
        });
        mirror = new Mirror({ doc, schema: appSchema });
        const sources: string[] = [];
        mirror.subscribe((_s, { source }) => {
            sources.push(source);
        });
        items.delete(0, 1);
        doc.commit();
        expect(seen).toEqual(["b"]);
        expect(sources).toEqual([UpdateSource.LORO, UpdateSource.MIRROR]);
        expectBoth(doc, mirror, { items: ["b", "nested"], meta: { x: 0 } });
    });

    it("keeps edits a doc listener commits in response to Mirror's commit", () => {
        const { doc, mirror, items } = setup();
        let done = false;
        doc.subscribe(() => {
            if (done) return;
            done = true;
            items.delete(0, 1);
            doc.commit();
        });
        const sources: string[] = [];
        mirror.subscribe((_s, { source }) => {
            sources.push(source);
        });
        mirror.setState((s) => {
            s.meta.x = 1;
        });
        expect(sources).toEqual([UpdateSource.LORO, UpdateSource.MIRROR]);
        expectBoth(doc, mirror, { items: ["b"], meta: { x: 1 } });
    });

    it("keeps edits a Mirror subscriber commits in response to a doc event", () => {
        const { doc, mirror, items } = setup();
        let done = false;
        mirror.subscribe(() => {
            if (done) return;
            done = true;
            items.delete(0, 1);
            doc.commit();
        });
        doc.getMap("meta").set("x", 1);
        doc.commit();
        expectBoth(doc, mirror, { items: ["b"], meta: { x: 1 } });
    });

    it("terminates when a subscriber leaves an edit pending every time", () => {
        const { doc, mirror } = setup();
        let n = 0;
        mirror.subscribe(() => {
            doc.getList("items").push(`n${n++}`);
        });
        doc.getMap("meta").set("x", 1);
        mirror.setState((s) => {
            s.meta.x = 2;
        });
        doc.commit();
        expect(mirror.getState()).toEqual(
            // The last notification left one more edit pending.
            { items: doc.toJSON().items.slice(0, -1), meta: { x: 2 } },
        );
    });

    it("notifies about a checkout back to Mirror's own version", () => {
        const { doc, mirror } = setup();
        mirror.setState((s) => {
            s.meta.x = 1;
        });
        const own = doc.frontiers();
        doc.getMap("meta").set("x", 2);
        doc.commit();
        const seen: number[] = [];
        mirror.subscribe((s) => seen.push(s.meta.x));
        doc.checkout(own);
        expect(seen).toEqual([1]);
    });

    it("does not notify about external edits to Ignore fields", () => {
        const doc = createDoc();
        const mirror = new Mirror({
            doc,
            schema: schema({
                meta: schema.LoroMap({ x: schema.Number() }),
                items: schema.Ignore(),
            }),
        });
        const sources: string[] = [];
        mirror.subscribe((_s, { source }) => {
            sources.push(source);
        });
        doc.getList("items").push("c");
        mirror.setState((s) => {
            doc.getList("items").push("d");
            s.meta.x = 1;
        });
        expect(sources).toEqual([UpdateSource.MIRROR]);
        expect(doc.toJSON()).toEqual({
            items: ["a", "b", "c", "d"],
            meta: { x: 1 },
        });
    });

    it("applies edits to a new container once when the doc is ahead", () => {
        const doc = new LoroDoc();
        let done = false;
        doc.subscribe(() => {
            if (done) return;
            done = true;
            (doc.getList("lists").get(0) as LoroList).push("x");
            doc.commit();
        });
        const mirror = new Mirror({
            doc,
            schema: schema({
                lists: schema.LoroList(schema.LoroList(schema.String())),
            }),
        });
        doc.getList("lists").insertContainer(0, new LoroList());
        doc.commit();
        expect(mirror.getState()).toEqual({ lists: [["x"]] });
    });

    it("shows a tree emptied before a snapshot as an empty array", () => {
        const doc = new LoroDoc();
        const node = doc.getTree("tree").createNode();
        node.data.set("x", 1);
        doc.commit();
        const mirror = new Mirror({
            doc,
            schema: schema({
                tree: schema.LoroTree(schema.LoroMap({ x: schema.Number() })),
                meta: schema.LoroMap({ x: schema.Number() }),
            }),
        });
        let done = false;
        mirror.subscribe(() => {
            if (done) return;
            done = true;
            // Left uncommitted, so it is absorbed as a snapshot.
            doc.getTree("tree").delete(node.id);
        });
        doc.getMap("meta").set("x", 1);
        mirror.setState((s) => {
            s.meta.x = 2;
        });
        expect(mirror.getState()).toEqual({ tree: [], meta: { x: 2 } });
    });

    it("keeps nested Ignore values when it falls back to a snapshot", () => {
        const doc = new LoroDoc();
        const listSchema = schema({
            rows: schema.LoroList(
                schema.LoroMap({
                    id: schema.String(),
                    local: schema.Ignore(),
                }),
                (row) => row.id,
            ),
            n: schema.LoroMap({ x: schema.Number() }),
        });
        let mirror: Mirror<typeof listSchema> | undefined;
        let armed = false;
        doc.subscribe(() => {
            if (!armed) return;
            armed = false;
            mirror?.setState((s) => {
                s.n.x = 1;
            });
        });
        mirror = new Mirror({ doc, schema: listSchema });
        mirror.setState((s) => {
            s.rows.push({ id: "a", local: "A" });
            s.rows.push({ id: "b", local: "B" });
        });
        // Changed after insertion, so the value exists in memory only.
        mirror.setState((s) => {
            s.rows[1].local = "B2";
        });
        armed = true;
        doc.getList("rows").delete(0, 1);
        doc.commit();
        expect(mirror.getState()).toEqual({
            rows: [{ id: "b", local: "B2" }],
            n: { x: 1 },
        });
    });
});

describe("random interleavings", () => {
    const treeSchema = schema({
        items: schema.LoroList(schema.String()),
        rows: schema.LoroMovableList(
            schema.LoroMap({ id: schema.String(), x: schema.Number() }),
            (row) => row.id,
        ),
        tree: schema.LoroTree(schema.LoroMap({ x: schema.Number() })),
    });

    it.each(["doc", "ephemeral"])("converges in %s mode", (mode) => {
        for (let seed = 0; seed < 150; seed++) {
            const random = mulberry32(seed);
            const pick = (n: number) => Math.floor(random() * n);
            const doc = new LoroDoc();
            doc.setPeerId("1");
            let id = 0;

            const editDoc = () => {
                const items = doc.getList("items");
                const rows = doc.getMovableList("rows");
                const tree = doc.getTree("tree");
                const action = pick(6);
                if (action === 0)
                    items.insert(pick(items.length + 1), `e${id++}`);
                if (action === 1 && items.length)
                    items.delete(pick(items.length), 1);
                if (action === 2) {
                    const row = rows.insertContainer(
                        pick(rows.length + 1),
                        new LoroMap(),
                    );
                    row.set("id", `e${id++}`);
                    row.set("x", pick(9));
                }
                if (action === 3 && rows.length)
                    rows.delete(pick(rows.length), 1);
                if (action === 4) tree.createNode().data.set("x", pick(9));
                if (action === 5) {
                    const nodes = tree.getNodes({ withDeleted: false });
                    if (nodes.length) tree.delete(nodes[pick(nodes.length)].id);
                }
            };
            const editMirror = () => {
                mirror.setState((s) => {
                    if (s.items.length && random() < 0.4)
                        s.items.splice(pick(s.items.length), 1);
                    if (random() < 0.4)
                        s.items.splice(pick(s.items.length + 1), 0, `m${id++}`);
                    if (s.rows.length && random() < 0.4)
                        s.rows[pick(s.rows.length)].x = pick(9);
                    if (random() < 0.3) s.rows.push({ id: `m${id++}`, x: 0 });
                });
            };
            // Bounded, so listeners reacting to each other terminate.
            let reactions = 0;
            const react = () => {
                if (reactions <= 0 || random() < 0.5) return;
                reactions--;
                if (random() < 0.4) editMirror();
                else editDoc();
                if (random() < 0.5) doc.commit();
            };

            doc.subscribe(() => {
                if (ready) react();
            });
            let ready = false;
            const store = new EphemeralStore(30_000);
            const mirror = new Mirror({
                doc,
                schema: treeSchema,
                ephemeralStore: mode === "ephemeral" ? store : undefined,
            });
            ready = true;
            doc.subscribe(react);
            mirror.subscribe(react);

            for (let step = 0; step < 25; step++) {
                reactions = 3;
                const action = pick(5);
                if (action <= 1) editDoc();
                if (action === 2) doc.commit();
                if (action === 3) editMirror();
                if (action === 4) mirror.finalizeEphemeralPatches();
            }
            reactions = 0;
            mirror.finalizeEphemeralPatches();
            doc.commit();
            const docState = doc.toJSON();
            const state = mirror.getState();
            expect(state.items, `seed ${seed}`).toEqual(docState.items ?? []);
            expect(state.rows, `seed ${seed}`).toEqual(docState.rows ?? []);
            expect(state.tree ?? [], `seed ${seed}`).toEqual(
                (toNormalizedJson(doc) as { tree?: unknown }).tree ?? [],
            );
            mirror.dispose();
        }
    });
});

describe("ephemeral mode", () => {
    function setupEphemeral() {
        const doc = createDoc();
        const store = new EphemeralStore(30_000);
        const mirror = new Mirror({
            doc,
            schema: appSchema,
            ephemeralStore: store,
        });
        return { doc, mirror, store, items: doc.getList("items") };
    }

    it("sees pending external operations in setState", () => {
        const { doc, mirror, items } = setupEphemeral();
        items.delete(0, 1);
        mirror.setState((s) => {
            s.meta.x = 1;
            s.items.push("c");
        });
        expect(mirror.getState()).toEqual({
            items: ["b", "c"],
            meta: { x: 1 },
        });
        mirror.finalizeEphemeralPatches();
        expectBoth(doc, mirror, { items: ["b", "c"], meta: { x: 1 } });
        mirror.dispose();
    });

    it("does not re-apply its own nested commit", () => {
        const { doc, mirror, items } = setupEphemeral();
        let done = false;
        doc.subscribe(() => {
            if (done) return;
            done = true;
            mirror.setState((s) => {
                s.items.push("nested");
            });
        });
        items.delete(0, 1);
        doc.commit();
        expectBoth(doc, mirror, { items: ["b", "nested"], meta: { x: 0 } });
        mirror.dispose();
    });

    it("finalizes separately from pending external operations", () => {
        const { doc, mirror, items } = setupEphemeral();
        mirror.setState((s) => {
            s.meta.x = 1;
        });
        const seen: unknown[] = [];
        mirror.subscribe((s, { source }) =>
            seen.push([source, [...s.items], s.meta.x]),
        );
        items.delete(0, 1);
        mirror.finalizeEphemeralPatches();
        expect(seen).toEqual([
            [UpdateSource.LORO, ["b"], 1],
            [UpdateSource.MIRROR, ["b"], 1],
        ]);
        expectBoth(doc, mirror, { items: ["b"], meta: { x: 1 } });
        mirror.dispose();
    });

    it("keeps edits a doc listener commits while finalizing", () => {
        const { doc, mirror, items } = setupEphemeral();
        mirror.setState((s) => {
            s.meta.x = 1;
        });
        let done = false;
        doc.subscribe(() => {
            if (done) return;
            done = true;
            items.delete(0, 1);
            doc.commit();
        });
        mirror.finalizeEphemeralPatches();
        expectBoth(doc, mirror, { items: ["b"], meta: { x: 1 } });
        mirror.dispose();
    });

    it("keeps next-commit metadata when finalizing writes nothing", () => {
        const { doc, mirror, items } = setupEphemeral();
        mirror.setState((s) => {
            s.meta.x = 1;
        });
        doc.getMap("meta").set("x", 1);
        doc.commit();
        doc.setNextCommitOptions({ message: "msg" });
        mirror.finalizeEphemeralPatches();
        items.push("c");
        doc.commit();
        expect(doc.getChangeAt({ peer: "1", counter: 4 }).message).toBe("msg");
        mirror.dispose();
    });

    it("patches the right row after a pending external delete", () => {
        const doc = new LoroDoc();
        const rows = doc.getList("rows");
        for (const x of [1, 2]) {
            rows.insertContainer(rows.length, new LoroMap()).set("x", x);
        }
        doc.commit();
        const mirror = new Mirror({
            doc,
            schema: schema({
                rows: schema.LoroList(schema.LoroMap({ x: schema.Number() })),
            }),
            ephemeralStore: new EphemeralStore(30_000),
        });
        const second = rows.get(1) as LoroMap;
        rows.delete(0, 1);
        const internal = mirror as unknown as {
            patchEphemeral(id: string, key: string, value: number): void;
        };
        internal.patchEphemeral(second.id, "x", 20);
        expect(mirror.getState()).toEqual({ rows: [{ x: 20 }] });
        mirror.dispose();
    });

    describe("finalizing patches on maps deleted from the doc", () => {
        const deletedSchema = schema({
            rows: schema.LoroList(
                schema.LoroMap({
                    x: schema.Number(),
                    child: schema.LoroMap({ y: schema.Number() }),
                }),
            ),
            tree: schema.LoroTree(schema.LoroMap({ x: schema.Number() })),
        });

        function setupDeleted() {
            const doc = new LoroDoc();
            const rows = doc.getList("rows");
            for (const x of [1, 2]) {
                const row = rows.insertContainer(rows.length, new LoroMap());
                row.set("x", x);
                row.setContainer("child", new LoroMap()).set("y", x);
            }
            const node = doc.getTree("tree").createNode();
            node.data.set("x", 1);
            doc.commit();
            const store = new EphemeralStore(30_000);
            const mirror = new Mirror({
                doc,
                schema: deletedSchema,
                ephemeralStore: store,
            });
            mirror.setState((s) => {
                for (const row of s.rows) {
                    row.x += 10;
                    row.child.y += 10;
                }
                s.tree[0].data.x = 11;
            });
            const deleteExternally = () => {
                rows.delete(0, 1);
                doc.getTree("tree").delete(node.id);
            };
            return { doc, store, mirror, deleteExternally };
        }

        it.each([
            ["uncommitted", false],
            ["committed", true],
        ])("drops them and commits the rest (%s delete)", (_name, commit) => {
            const { doc, store, mirror, deleteExternally } = setupDeleted();
            deleteExternally();
            if (commit) doc.commit();
            mirror.finalizeEphemeralPatches();

            const rows = [{ x: 12, child: { y: 12 } }];
            expect(doc.toJSON()).toEqual({ rows, tree: [] });
            expect(mirror.getState()).toEqual({ rows, tree: [] });
            expect(store.getAllStates()).toEqual({});

            // Nothing is left over for a later finalize to trip on.
            const version = doc.frontiers();
            mirror.finalizeEphemeralPatches();
            expect(doc.frontiers()).toEqual(version);
            mirror.dispose();
        });
    });
});
