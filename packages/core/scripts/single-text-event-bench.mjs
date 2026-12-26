// Build first, then: node packages/core/scripts/single-text-event-bench.mjs
// Measures how long a mirror takes to follow a text event, not writes or UI latency.
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import loro from "loro-crdt";

const { LoroDoc, LoroMap, LoroText } = loro;
const EVENTS = 30;
const SAMPLES = 5;

const load = async (url) => (await import(url)).Mirror;
const builds = { current: await load("../dist/index.js") };
// Optional `dist` directory of another build.
const baseline = process.env.TEXT_EVENT_BASELINE;
if (baseline) {
    builds.baseline = await load(pathToFileURL(`${baseline}/index.js`).href);
}

const median = (values) =>
    [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

/** Milliseconds per event, less what the commits take without a mirror. */
function measure(Mirror, size) {
    const doc = new LoroDoc();
    const rows = doc.getList("rows");
    let text;
    for (let i = 0; i < size; i++) {
        const row = rows.pushContainer(new LoroMap());
        text = row.setContainer("body", new LoroText());
        text.update("seed");
        row.set("payload", { description: "synthetic", values: [1, 2, 3] });
    }
    doc.commit();
    const run = () => {
        const start = performance.now();
        for (let i = 0; i < EVENTS; i++) {
            text.insert(text.length, "x");
            doc.commit();
        }
        return (performance.now() - start) / EVENTS;
    };
    run();
    const without = run();
    const mirror = new Mirror({ doc });
    run();
    const result = run() - without;
    assert.deepEqual(mirror.getState(), doc.toJSON());
    mirror.dispose();
    return result;
}

for (const size of [1000, 5000, 20000]) {
    const row = { size };
    for (const [name, Mirror] of Object.entries(builds)) {
        const samples = Array.from({ length: SAMPLES }, () =>
            measure(Mirror, size),
        );
        row[name] = `${median(samples).toFixed(3)} ms`;
    }
    console.log(JSON.stringify(row));
}
