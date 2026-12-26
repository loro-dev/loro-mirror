import { describe, expect, it } from "vitest";
import { EphemeralStore, LoroDoc, LoroList, LoroMap } from "loro-crdt";
import {
    Mirror,
    schema,
    type SchemaType,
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

/** Runs `edit` uncommitted between two steps, which forces a reread. */
function rereadAfter<S extends SchemaType>(
    doc: LoroDoc,
    mirror: Mirror<S>,
    edit: () => void,
) {
    const stop = mirror.subscribe(() => {
        stop();
        edit();
    });
    doc.getMap("meta").set("x", 1);
    mirror.setState({});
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

const broken = schema.Number().transform({
    decode: (n: number) => n,
    encode: () => {
        throw new Error("write failed");
    },
});

describe("external doc operations around setState", () => {
    it("bases the updater, and later edits, on pending external operations", () => {
        const { doc, mirror, items } = setup();
        items.delete(0, 1);
        let seen: string[] = [];
        mirror.setState((s) => {
            seen = [...s.items];
            s.meta.x = 1;
        });
        expect(seen).toEqual(["b"]);
        // The user removes "a", which is already gone.
        mirror.setState((s) => {
            const index = s.items.indexOf("a");
            if (index >= 0) s.items.splice(index, 1);
        });
        expectBoth(doc, mirror, { items: ["b"], meta: { x: 1 } });
    });

    it("undoes a write that fails after reaching the doc in part", () => {
        const doc = createDoc();
        const mirror = new Mirror({
            doc,
            schema: schema({
                items: schema.LoroList(schema.String()),
                rows: schema.LoroList(
                    schema.LoroMap({
                        x: broken,
                    }),
                ),
            }),
        });
        expect(() => {
            mirror.setState((s) => {
                s.items.push("c");
                s.rows.push({ x: 1 });
            });
        }).toThrow("write failed");
        expect(doc.toJSON()).toMatchObject({
            items: ["a", "b"],
            rows: [],
        });
        mirror.setState((s) => {
            s.items.splice(s.items.indexOf("b"), 1);
        });
        expect(doc.toJSON()).toMatchObject({ items: ["a"], rows: [] });
        expect(mirror.getState()).toEqual({ items: ["a"], rows: [] });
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
        }).toThrow("modified while the new state was being computed");
        expectBoth(doc, mirror, { items: ["b"], meta: { x: 0 } });
    });
});

describe("reentrancy", () => {
    it.each([
        ["doc", undefined],
        ["ephemeral", new EphemeralStore(30_000)],
    ])(
        "applies setState called from a doc listener once (%s mode)",
        (_mode, ephemeralStore) => {
            const doc = createDoc();
            const mirror = new Mirror({
                doc,
                schema: appSchema,
                ephemeralStore,
            });
            let inside: string[] | undefined;
            doc.subscribe(() => {
                if (inside) return;
                mirror.setState((s) => {
                    s.items.push("nested");
                });
                inside = mirror.getState().items;
            });
            doc.getList("items").delete(0, 1);
            doc.commit();
            // Its own event is still queued when setState returns.
            expect(inside).toEqual(["b", "nested"]);
            expectBoth(doc, mirror, { items: ["b", "nested"], meta: { x: 0 } });
        },
    );

    it("keeps untouched branches identical when alternating writers", () => {
        const { doc, mirror, items } = setup();
        mirror.setState((s) => {
            s.meta.x = 1;
        });
        const { meta } = mirror.getState();
        items.delete(0, 1);
        doc.commit();
        expect(mirror.getState().items).toEqual(["b"]);
        expect(mirror.getState().meta).toBe(meta);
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

describe("rereading the state", () => {
    it("keeps unchanged objects, also when their position shifts", () => {
        const doc = new LoroDoc();
        const rows = doc.getList("rows");
        for (const id of ["a", "b", "c"]) {
            const row = rows.insertContainer(rows.length, new LoroMap());
            row.set("id", id);
            row.setContainer("tags", new LoroList()).push(id);
        }
        const node = doc.getTree("tree").createNode();
        node.data.set("x", 1);
        doc.commit();
        const mirror = new Mirror({
            doc,
            schema: schema({
                rows: schema.LoroList(
                    schema.LoroMap({
                        id: schema.String(),
                        tags: schema.LoroList(schema.String()),
                    }),
                ),
                tree: schema.LoroTree(schema.LoroMap({ x: schema.Number() })),
                meta: schema.LoroMap({ x: schema.Number() }),
            }),
        });
        const before = mirror.getState();
        rereadAfter(doc, mirror, () => {
            rows.delete(0, 1);
            (rows.get(1) as LoroMap).set("id", "c2");
            doc.getTree("tree").createNode(undefined, 0).data.set("x", 2);
        });
        const after = mirror.getState();
        expect(after).toEqual({
            rows: [
                { id: "b", tags: ["b"] },
                { id: "c2", tags: ["c"] },
            ],
            tree: [
                expect.objectContaining({ data: { x: 2 } }),
                expect.objectContaining({ data: { x: 1 } }),
            ],
            meta: { x: 1 },
        });
        expect(after.rows[0]).toBe(before.rows[1]);
        expect(after.rows[1].tags).toBe(before.rows[2].tags);
        expect(after.tree?.[1]).toBe(before.tree?.[0]);
        mirror.checkStateConsistency();
    });

    it("notices changes to decoded values without enumerable fields", () => {
        class Opaque {
            #value: number;
            constructor(value: number) {
                this.#value = value;
            }
            get value() {
                return this.#value;
            }
        }
        const doc = createDoc();
        const mirror = new Mirror({
            doc,
            schema: schema({
                meta: schema.LoroMap({
                    x: schema.Number().transform({
                        decode: (n: number) => new Opaque(n),
                        encode: (o: Opaque) => o.value,
                    }),
                }),
            }),
        });
        rereadAfter(doc, mirror, () => {
            doc.getMap("meta").set("x", 2);
        });
        expect(mirror.getState().meta.x?.value).toBe(2);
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
    function setupRows() {
        const doc = new LoroDoc();
        const rows = doc.getList("rows");
        const [, second] = [1, 2].map((x) => {
            const row = rows.insertContainer(rows.length, new LoroMap());
            row.set("x", x);
            return row;
        });
        doc.commit();
        const store = new EphemeralStore(30_000);
        const mirror = new Mirror({
            doc,
            schema: schema({
                rows: schema.LoroList(schema.LoroMap({ x: schema.Number() })),
                log: schema.LoroList(schema.String()),
            }),
            ephemeralStore: store,
        });
        const seen: unknown[] = [];
        mirror.subscribe((s, { source }) => {
            seen.push([source, s.rows.map((row) => row.x)]);
        });
        const applyRemotePatch = () => {
            const remote = new EphemeralStore(30_000);
            remote.set(second.id, { x: 20 });
            store.apply(remote.encodeAll());
        };
        return { doc, rows, second, mirror, seen, applyRemotePatch };
    }

    it("patchEphemeral hits the right row after a pending delete", () => {
        const { rows, second, mirror } = setupRows();
        rows.delete(0, 1);
        const internal = mirror as unknown as {
            patchEphemeral(id: string, key: string, value: number): void;
        };
        internal.patchEphemeral(second.id, "x", 20);
        expect(mirror.getState().rows).toEqual([{ x: 20 }]);
        mirror.dispose();
    });

    it("places a remote patch on the right row without committing", () => {
        const { doc, rows, mirror, seen, applyRemotePatch } = setupRows();
        rows.delete(0, 1);
        applyRemotePatch();
        expect(doc.getPendingTxnLength()).toBe(1);
        expect(seen).toEqual([
            [UpdateSource.LORO, [20]],
            [UpdateSource.EPHEMERAL, [20]],
        ]);
        doc.commit();
        expect(mirror.getState().rows).toEqual([{ x: 20 }]);
        expect(seen).toHaveLength(2);
        mirror.dispose();
    });

    it("keeps a remote patch that arrives while setState commits", () => {
        const { doc, mirror, applyRemotePatch } = setupRows();
        doc.subscribe(applyRemotePatch);
        mirror.setState((s) => {
            s.log.push("a");
        });
        expect(mirror.getState()).toEqual({
            rows: [{ x: 1 }, { x: 20 }],
            log: ["a"],
        });
        mirror.dispose();
    });

    it.each([
        ["uncommitted", false],
        ["committed", true],
    ])("finishes setState before announcing %s reactions", (_name, commit) => {
        const { doc, rows, mirror, seen } = setupRows();
        let done = false;
        doc.subscribe(() => {
            if (done) return;
            done = true;
            rows.delete(0, 1);
            if (commit) doc.commit();
        });
        mirror.setState((s) => {
            s.log.push("a");
            s.rows[1].x = 20;
        });
        expect(seen).toEqual([
            [UpdateSource.LORO, [20]],
            [UpdateSource.MIRROR, [20]],
        ]);
        mirror.dispose();
    });

    it("drops patches on deleted maps and commits the rest", () => {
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
            schema: schema({
                rows: schema.LoroList(
                    schema.LoroMap({
                        x: schema.Number(),
                        child: schema.LoroMap({ y: schema.Number() }),
                    }),
                ),
                tree: schema.LoroTree(schema.LoroMap({ x: schema.Number() })),
            }),
            ephemeralStore: store,
        });
        mirror.setState((s) => {
            for (const row of s.rows) {
                row.x += 10;
                row.child.y += 10;
            }
            s.tree[0].data.x = 11;
        });
        rows.delete(0, 1);
        doc.getTree("tree").delete(node.id);
        doc.commit();
        const sources: string[] = [];
        mirror.subscribe((_s, { source }) => {
            sources.push(source);
        });
        mirror.finalizeEphemeralPatches();
        expect(sources).toEqual([UpdateSource.MIRROR]);

        const expected = { rows: [{ x: 12, child: { y: 12 } }], tree: [] };
        expect(doc.toJSON()).toEqual(expected);
        expect(mirror.getState()).toEqual(expected);
        expect(store.getAllStates()).toEqual({});
        mirror.dispose();
    });

    it.each([true, false])(
        "undoes only its own part if a listener edits the doc meanwhile (commit: %s)",
        (commits) => {
            const doc = createDoc();
            const mirror = new Mirror({
                doc,
                schema: schema({
                    items: schema.LoroList(schema.String()),
                    failing: schema.LoroList(schema.LoroMap({ x: broken })),
                }),
            });
            let isFirst = true;
            doc.subscribe(() => {
                if (!isFirst) return;
                isFirst = false;
                doc.getList("items").insert(0, "external");
                if (commits) doc.commit();
            });
            expect(() => {
                mirror.setState((s) => {
                    s.items.push("c");
                    s.failing.push({ x: 1 });
                });
            }).toThrow("write failed");
            const items = ["external", "a", "b"];
            expect(doc.toJSON()).toMatchObject({ items, failing: [] });
            expect(mirror.getState()).toEqual({ items, failing: [] });
        },
    );
});
