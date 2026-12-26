import { describe, expect, it } from "vitest";
import { LoroDoc } from "loro-crdt";
import { Mirror, schema, toNormalizedJson } from "../src/index.js";

/** A tree written as nested `[name, children]` pairs. */
type Shape = [name: string, children: Shape][];
type StateNode = {
    id: string;
    data: { name: string };
    children: StateNode[];
};

const treeSchema = schema({
    tree: schema.LoroTree(schema.LoroMap({ name: schema.String() })),
});

function shapeOf(nodes: unknown): Shape {
    return ((nodes ?? []) as StateNode[]).map((node) => [
        node.data.name,
        shapeOf(node.children),
    ]);
}

function docTree(doc: LoroDoc) {
    return (toNormalizedJson(doc) as { tree?: unknown }).tree;
}

function setup(initial: Shape) {
    const doc = new LoroDoc();
    const peer = new LoroDoc();
    const mirror = new Mirror({
        doc,
        schema: treeSchema,
        checkStateConsistency: true,
    });
    const peerMirror = new Mirror({ doc: peer, schema: treeSchema });

    /** Set the tree to `shape`, reusing the ids of nodes that already exist. */
    const setShape = (shape: Shape) => {
        const ids = new Map<string, string>();
        const collect = (nodes: StateNode[]) => {
            for (const node of nodes) {
                ids.set(node.data.name, node.id);
                collect(node.children);
            }
        };
        collect((mirror.getState().tree ?? []) as StateNode[]);
        const build = (nodes: Shape): StateNode[] =>
            nodes.map(([name, children]) => ({
                ...(ids.has(name) ? { id: ids.get(name) } : {}),
                data: { name },
                children: build(children),
            })) as StateNode[];
        mirror.setState({ tree: build(shape) });
    };
    const expectShape = (shape: Shape) => {
        expect(shapeOf(mirror.getState().tree)).toEqual(shape);
        expect(shapeOf(docTree(doc))).toEqual(shape);
        peer.import(doc.export({ mode: "update", from: peer.oplogVersion() }));
        expect(shapeOf(peerMirror.getState().tree)).toEqual(shape);
        peerMirror.checkStateConsistency();
    };

    setShape(initial);
    expectShape(initial);
    return { doc, mirror, setShape, expectShape };
}

/** A tree of top-level nodes only. */
function flat(names: string[]): Shape {
    return names.map((name) => [name, []]);
}

/** Every ordered forest that uses each of `names` exactly once. */
function forestsOver(names: string[]): Shape[] {
    if (names.length === 0) return [[]];
    return names.flatMap((root) => {
        const rest = names.filter((name) => name !== root);
        return subsetsOf(rest).flatMap((below) => {
            const beside = rest.filter((name) => !below.includes(name));
            return forestsOver(below).flatMap((children) =>
                forestsOver(beside).map(
                    (siblings): Shape => [[root, children], ...siblings],
                ),
            );
        });
    });
}

function subsetsOf(names: string[]): string[][] {
    return names.reduce<string[][]>(
        (sets, name) => [...sets, ...sets.map((set) => [...set, name])],
        [[]],
    );
}

describe("tree structure changes", () => {
    const cases: { name: string; from: Shape; to: Shape }[] = [
        {
            name: "wraps an existing node in a new parent",
            from: [["A", []]],
            to: [["W", [["A", []]]]],
        },
        {
            name: "moves a child out while appending a new node",
            from: [["A", [["B", []]]]],
            to: [
                ["A", []],
                ["B", []],
                ["C", []],
            ],
        },
        {
            name: "deletes a parent but keeps its child",
            from: [["A", [["B", [["C", []]]]]]],
            to: [["B", [["C", []]]]],
        },
        {
            name: "swaps a parent and its child",
            from: [["A", [["B", []]]]],
            to: [["B", [["A", []]]]],
        },
    ];
    for (const { name, from, to } of cases) {
        it(name, () => {
            const { setShape, expectShape } = setup(from);
            setShape(to);
            expectShape(to);
        });
    }

    it("turns every small tree into every other", () => {
        const shapes = subsetsOf(["A", "B", "C"]).flatMap(forestsOver);
        expect(shapes).toHaveLength(46);
        const failures: string[] = [];
        for (const from of shapes) {
            let { setShape, expectShape } = setup(from);
            for (const to of shapes) {
                try {
                    setShape(to);
                    expectShape(to);
                    setShape(from);
                } catch (error) {
                    failures.push(
                        `${JSON.stringify(from)} -> ${JSON.stringify(to)}: ${String(error).split("\n")[0]}`,
                    );
                    ({ setShape, expectShape } = setup(from));
                }
            }
        }
        expect(failures).toEqual([]);
    }, 30_000);

    it("does not move siblings that keep their order", () => {
        const names = Array.from({ length: 50 }, (_, i) => `n${i}`);

        const removal = setup(flat(names));
        let before = removal.doc.opCount();
        removal.setShape(flat(names.slice(1)));
        removal.expectShape(flat(names.slice(1)));
        expect(removal.doc.opCount() - before).toBe(1);

        const rotation = setup(flat(names));
        const rotated = [...names.slice(1), names[0]];
        before = rotation.doc.opCount();
        rotation.setShape(flat(rotated));
        rotation.expectShape(flat(rotated));
        expect(rotation.doc.opCount() - before).toBe(1);
    });

    it("creates a separate node for a node that is used twice", () => {
        const { mirror, expectShape } = setup([["A", [["B", []]]]]);
        mirror.setState((s) => {
            (s.tree as unknown[]).push(s.tree[0]);
        });
        expectShape([
            ["A", [["B", []]]],
            ["A", [["B", []]]],
        ]);
        const [first, second] = mirror.getState().tree;
        expect(second.id).not.toBe(first.id);
        expect(second.data.$cid).not.toBe(first.data.$cid);
    });

    it("writes node data without a schema", () => {
        const doc = new LoroDoc();
        doc.getMovableList("movable").push("a");
        doc.getTree("tree").createNode().data.set("name", "a");
        doc.commit();
        const mirror = new Mirror<never>({ doc } as never);
        mirror.setState(((s: { tree: StateNode[]; movable: string[] }) => {
            s.movable.unshift("b");
            s.tree[0].data.name = "b";
            s.tree.push({ data: { name: "c" }, children: [] } as never);
        }) as never);
        expect(shapeOf(docTree(doc))).toEqual([
            ["b", []],
            ["c", []],
        ]);
        expect(doc.getMovableList("movable").toJSON()).toEqual(["b", "a"]);
        mirror.checkStateConsistency();
    });
});
