// Cost of rereading the whole state from the doc, which Mirror falls back to
// when an event's delta cannot be applied (see src/core/doc-replica.ts).
//
// Each scenario runs in two variants that make the same edits: one in an order
// that forces a reread, one that stays on the delta path. The script checks
// that they do, and that the state matches the doc, before it measures.
//
// Build first, or run `pnpm --filter loro-mirror bench:reread`.
// REREAD_BENCH_SIZES=100,1000 and REREAD_BENCH_ITERATIONS=30 override defaults.
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";

import loroCrdt from "loro-crdt";

import { Mirror, schema } from "../dist/index.js";

const { EphemeralStore, LoroDoc, LoroMap } = loroCrdt;

const SIZES = (process.env.REREAD_BENCH_SIZES ?? "100,1000,5000")
    .split(",")
    .map(Number);
const ITERATIONS = Number(process.env.REREAD_BENCH_ITERATIONS ?? 30);
const WARMUP = 5;

const SCHEMA = schema({
    rows: schema.LoroList(
        schema.LoroMap({ name: schema.String(), x: schema.Number() }),
    ),
    meta: schema.LoroMap({ a: schema.Number(), b: schema.Number() }),
});

function createScene(size, { ephemeral = false, beforeMirror } = {}) {
    const doc = new LoroDoc();
    const rows = doc.getList("rows");
    let row;
    for (let i = 0; i < size; i += 1) {
        row = rows.insertContainer(i, new LoroMap());
        row.set("name", `row-${i}`);
        row.set("x", 0);
    }
    const meta = doc.getMap("meta");
    meta.set("a", 0);
    meta.set("b", 0);
    doc.commit();
    beforeMirror?.(doc);
    const store = ephemeral ? new EphemeralStore(60_000) : undefined;
    const mirror = new Mirror({ doc, schema: SCHEMA, ephemeralStore: store });
    return { doc, meta, mirror, store, lastRowId: row.id };
}

/** Each variant returns a scene and `run(value)`, which must use new values. */
const SCENARIOS = [
    {
        // Only listeners registered before the Mirror cause a reread: they
        // move the doc on before the Mirror receives the first event.
        name: "doc listener commits a follow-up edit",
        reread(size) {
            let value = 0;
            let handled = 0;
            const scene = createScene(size, {
                beforeMirror: (doc) => {
                    doc.subscribe(() => {
                        if (handled === value) return;
                        handled = value;
                        doc.getMap("meta").set("b", value);
                        doc.commit();
                    });
                },
            });
            const run = (next) => {
                value = next;
                scene.meta.set("a", value);
                scene.doc.commit();
            };
            return { scene, run };
        },
        delta(size) {
            const scene = createScene(size);
            const run = (value) => {
                scene.meta.set("a", value);
                scene.doc.commit();
                scene.meta.set("b", value);
                scene.doc.commit();
            };
            return { scene, run };
        },
    },
    {
        name: "subscriber edits the doc, then setState",
        reread: (size) => subscriberThenSetState(size, false),
        delta: (size) => subscriberThenSetState(size, true),
    },
    {
        name: "remote ephemeral patch, doc edit pending",
        reread: (size) => remotePatch(size, false),
        delta: (size) => remotePatch(size, true),
    },
];

function subscriberThenSetState(size, commit) {
    const scene = createScene(size);
    const { doc, meta, mirror } = scene;
    let value = 0;
    let handled = 0;
    mirror.subscribe(() => {
        if (handled === value) return;
        handled = value;
        meta.set("b", value);
        if (commit) doc.commit();
    });
    const run = (next) => {
        value = next;
        meta.set("a", value);
        // Commits "a", which notifies the subscriber before the updater runs.
        mirror.setState((state) => {
            state.meta.a = -value;
        });
    };
    return { scene, run };
}

function remotePatch(size, commitFirst) {
    const scene = createScene(size, { ephemeral: true });
    const { doc, meta, store, lastRowId } = scene;
    const remote = new EphemeralStore(60_000);
    const run = (value) => {
        remote.set(lastRowId, { x: value });
        const patch = remote.encode(lastRowId);
        meta.set("a", value);
        if (commitFirst) doc.commit();
        store.apply(patch);
        if (!commitFirst) doc.commit();
    };
    const dispose = () => {
        remote.destroy();
    };
    return { scene, run, dispose };
}

/** Run once and report what happened, checking that it took the right path. */
function verify({ scene, run }, expectedRereads, label) {
    const { doc, mirror } = scene;
    let rereads = 0;
    const original = mirror.buildRootStateSnapshot;
    assert.equal(typeof original, "function");
    mirror.buildRootStateSnapshot = function (...args) {
        rereads += 1;
        return original.apply(this, args);
    };
    const before = mirror.getState().rows;
    run(1);
    delete mirror.buildRootStateSnapshot;

    assert.equal(rereads, expectedRereads, `${label}: rereads`);
    assert.deepEqual(mirror.getState().meta, doc.toJSON().meta, label);
    const after = mirror.getState().rows;
    assert.equal(after.length, before.length, label);
    return after.filter((row, i) => row === before[i]).length;
}

function measure(size, scenario, variant) {
    const instance = scenario[variant](size);
    const { mirror, store } = instance.scene;
    try {
        const kept = verify(
            instance,
            variant === "reread" ? 1 : 0,
            `${scenario.name} (${variant}, ${size})`,
        );
        const samples = [];
        for (let i = 0; i < WARMUP + ITERATIONS; i += 1) {
            globalThis.gc?.();
            const start = performance.now();
            instance.run(i + 2);
            const elapsed = performance.now() - start;
            if (i >= WARMUP) samples.push(elapsed);
        }
        samples.sort((a, b) => a - b);
        const at = (ratio) => samples[Math.floor((samples.length - 1) * ratio)];
        return { p50: at(0.5), p95: at(0.95), kept };
    } finally {
        instance.dispose?.();
        mirror.dispose();
        store?.destroy();
    }
}

const ms = (value) => `${value.toFixed(2)} ms`;

for (const scenario of SCENARIOS) {
    console.log(`\n${scenario.name}`);
    console.table(
        SIZES.map((rows) => {
            const delta = measure(rows, scenario, "delta");
            const reread = measure(rows, scenario, "reread");
            return {
                rows,
                "delta p50": ms(delta.p50),
                "delta p95": ms(delta.p95),
                "reread p50": ms(reread.p50),
                "reread p95": ms(reread.p95),
                ratio: `${(reread.p50 / delta.p50).toFixed(1)}x`,
                // Rows that are still the same object after the operation.
                "rows kept": `${delta.kept} / ${reread.kept}`,
            };
        }),
    );
}
