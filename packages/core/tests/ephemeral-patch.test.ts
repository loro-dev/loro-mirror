import { Mirror, UpdateMetadata, UpdateSource } from "../src/core/mirror.js";
import { schema } from "../src/schema/index.js";
import { LoroDoc, EphemeralStore, ContainerID, LoroMap } from "loro-crdt";
import { describe, expect, it, vi, afterEach } from "vitest";

type PrivatePatchEphemeralInvoker = {
    patchEphemeral(
        containerId: ContainerID,
        key: string,
        value: string | number | boolean | null,
        options?: {
            finalizeTimeout?: number;
            tags?: string[] | string;
        },
    ): void;
};

function callPatchEphemeral(
    mirror: object,
    containerId: ContainerID,
    key: string,
    value: string | number | boolean | null,
    options?: {
        finalizeTimeout?: number;
        tags?: string[] | string;
    },
): void {
    (mirror as PrivatePatchEphemeralInvoker).patchEphemeral(
        containerId,
        key,
        value,
        options,
    );
}

function createTestSetup() {
    const doc = new LoroDoc();
    const eph = new EphemeralStore();
    const testSchema = schema({
        items: schema.LoroList(
            schema.LoroMap({
                x: schema.Number(),
                y: schema.Number(),
                name: schema.String(),
            }),
        ),
    });

    const mirror = new Mirror({
        doc,
        schema: testSchema,
        ephemeralStore: eph,
        initialState: {
            items: [],
        },
    });

    // Push initial items to LoroDoc
    mirror.setState({
        items: [
            { x: 0, y: 0, name: "item1" },
            { x: 10, y: 20, name: "item2" },
        ],
    } as any);

    return { doc, eph, mirror };
}

function createSimpleSetup() {
    const doc = new LoroDoc();
    const eph = new EphemeralStore();
    const testSchema = schema({
        canvas: schema.LoroMap({
            x: schema.Number(),
            y: schema.Number(),
            width: schema.Number(),
            height: schema.Number(),
        }),
    });

    const mirror = new Mirror({
        doc,
        schema: testSchema,
        ephemeralStore: eph,
        initialState: {
            canvas: { x: 0, y: 0, width: 100, height: 100 },
        },
    });

    // Push initial state to LoroDoc so Map keys exist
    mirror.setState((s) => {
        s.canvas.x = 0;
        s.canvas.y = 0;
        s.canvas.width = 100;
        s.canvas.height = 100;
    });

    return { doc, eph, mirror };
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe("setState with ephemeral routing", () => {
    it("should emit a single local notification for one ephemeral setState call", () => {
        const { mirror } = createSimpleSetup();
        const sources: UpdateSource[] = [];

        mirror.subscribe((_, metadata) => {
            sources.push(metadata.source);
        });

        mirror.setState(
            (s) => {
                s.canvas.x = 50;
                s.canvas.y = 75;
            },
            { finalizeTimeout: 50_000 },
        );

        expect(sources).toEqual([UpdateSource.MIRROR]);

        mirror.dispose();
    });

    it("should decode transformed ephemeral values before exposing them in state", () => {
        const doc = new LoroDoc();
        const eph = new EphemeralStore();
        const testSchema = schema({
            record: schema.LoroMap({
                date: schema.String().transform({
                    decode: (value: string) => new Date(value),
                    encode: (value: Date) => value.toISOString(),
                }),
            }),
        });

        const mirror = new Mirror({
            doc,
            schema: testSchema,
            ephemeralStore: eph,
        });

        const firstDate = new Date("2025-01-01T00:00:00.000Z");
        const secondDate = new Date("2025-02-01T00:00:00.000Z");

        mirror.setState({
            record: { date: firstDate },
        });
        mirror.setState(
            {
                record: { date: secondDate },
            },
            { finalizeTimeout: 50_000 },
        );

        expect(doc.getMap("record").get("date")).toBe(firstDate.toISOString());
        expect(mirror.getState().record.date).toBeInstanceOf(Date);
        expect(mirror.getState().record.date!.toISOString()).toBe(
            secondDate.toISOString(),
        );

        mirror.finalizeEphemeralPatches();

        expect(doc.getMap("record").get("date")).toBe(secondDate.toISOString());
        expect(mirror.getState().record.date).toBeInstanceOf(Date);
        expect(mirror.getState().record.date!.toISOString()).toBe(
            secondDate.toISOString(),
        );

        mirror.dispose();
    });
});

describe("finalizeEphemeralPatches", () => {
    it("should skip values that were overwritten by remote peer", () => {
        const { doc, eph, mirror } = createSimpleSetup();

        mirror.setState(
            (s) => {
                s.canvas.x = 50;
            },
            { finalizeTimeout: 50_000 },
        );

        // Simulate remote peer overwriting the ephemeral value
        const canvasContainerId = doc.getMap("canvas").id;
        const currentPatch = eph.get(canvasContainerId) as
            | Record<string, unknown>
            | undefined;
        if (currentPatch) {
            eph.set(canvasContainerId, { ...currentPatch, x: 999 } as any);
        }

        mirror.finalizeEphemeralPatches();

        // LoroDoc should NOT have our value (remote overwrote it)
        expect(doc.getMap("canvas").toJSON().x).toBe(0);

        mirror.dispose();
    });
});

describe("EphemeralStore remote changes", () => {
    it("should recompose state when remote ephemeral patch arrives", () => {
        const { doc, eph, mirror } = createSimpleSetup();

        const canvasContainerId = doc.getMap("canvas").id;

        // Simulate remote peer writing to EphemeralStore
        eph.set(canvasContainerId, { x: 200, y: 300 } as any);

        // State should now reflect the ephemeral overlay
        const state = mirror.getState();
        expect(state.canvas.x).toBe(200);
        expect(state.canvas.y).toBe(300);

        mirror.dispose();
    });

    it("should notify subscribers with EPHEMERAL source", () => {
        const { doc, eph, mirror } = createSimpleSetup();
        let metadata: UpdateMetadata | undefined;

        mirror.subscribe((_, m) => {
            metadata = m;
        });

        const canvasContainerId = doc.getMap("canvas").id;
        eph.set(canvasContainerId, { x: 200 } as any);

        expect(metadata).toBeDefined();
        expect(metadata!.source).toBe(UpdateSource.EPHEMERAL);

        mirror.dispose();
    });
});

describe("patchEphemeral fast path", () => {
    it("should update state immediately without writing to LoroDoc", () => {
        const { doc, mirror } = createSimpleSetup();
        const canvasCid = doc.getMap("canvas").id;

        callPatchEphemeral(mirror, canvasCid, "x", 88, {
            finalizeTimeout: 50_000,
        });

        expect(mirror.getState().canvas.x).toBe(88);
        expect(doc.getMap("canvas").toJSON().x).toBe(0);

        mirror.dispose();
    });

    it("should finalize patched values into LoroDoc", () => {
        const { doc, mirror } = createSimpleSetup();
        const canvasCid = doc.getMap("canvas").id;

        callPatchEphemeral(mirror, canvasCid, "x", 88, {
            finalizeTimeout: 50_000,
        });
        mirror.finalizeEphemeralPatches();

        expect(doc.getMap("canvas").toJSON().x).toBe(88);

        mirror.dispose();
    });

    it("should reject invalid targets", () => {
        const { doc, mirror } = createSimpleSetup();
        const canvasCid = doc.getMap("canvas").id;

        expect(() => {
            callPatchEphemeral(mirror, canvasCid, "missing", 1);
        }).toThrow(/existing LoroMap keys/);

        mirror.dispose();
    });

    it("should require ephemeralStore", () => {
        const doc = new LoroDoc();
        const testSchema = schema({
            canvas: schema.LoroMap({
                x: schema.Number(),
            }),
        });
        const mirror = new Mirror({
            doc,
            schema: testSchema,
            initialState: { canvas: { x: 0 } },
        });

        expect(() => {
            callPatchEphemeral(
                mirror,
                "cid:root-canvas:Map" as ContainerID,
                "x",
                1,
            );
        }).toThrow(/requires an ephemeralStore/);

        mirror.dispose();
    });
});

describe("FROM_LORO with ephemeral overlay", () => {
    it("should preserve ephemeral overlay when LoroDoc changes other fields", () => {
        const { doc, mirror } = createSimpleSetup();

        // Set ephemeral patch on x
        mirror.setState(
            (s) => {
                s.canvas.x = 50;
            },
            { finalizeTimeout: 50_000 },
        );

        expect(mirror.getState().canvas.x).toBe(50);

        // Remote change to width via LoroDoc (different field)
        const doc2 = new LoroDoc();
        doc2.import(doc.export({ mode: "snapshot" }));
        doc2.getMap("canvas").set("width", 500);
        doc.import(doc2.export({ mode: "update", from: doc.oplogVersion() }));

        // Ephemeral overlay should still be applied
        const state = mirror.getState();
        expect(state.canvas.x).toBe(50);
        expect(state.canvas.width).toBe(500);

        mirror.dispose();
    });
});

describe("setState routes through ephemeral when ephemeralStore present", () => {
    it("should route eligible primitive changes to EphemeralStore, not LoroDoc", () => {
        const { doc, mirror } = createSimpleSetup();

        mirror.setState((s) => {
            s.canvas.x = 50;
        });

        // Visible in composed state
        expect(mirror.getState().canvas.x).toBe(50);
        // Not yet in LoroDoc
        expect(doc.getMap("canvas").toJSON().x).toBe(0);

        // After finalize, committed to LoroDoc
        mirror.finalizeEphemeralPatches();
        expect(doc.getMap("canvas").toJSON().x).toBe(50);

        mirror.dispose();
    });
});

describe("Drag-and-drop simulation", () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it("should keep LoroDoc clean during rapid moves and only write once on finalize", () => {
        vi.useFakeTimers();
        const { doc, mirror } = createSimpleSetup();
        const TIMEOUT = 1000;

        const initialVersion = doc.oplogVersion().toJSON();

        // Simulate 50 rapid moves
        for (let i = 0; i < 50; i++) {
            mirror.setState(
                (s) => {
                    s.canvas.x = i * 4;
                    s.canvas.y = i * 3;
                },
                { finalizeTimeout: TIMEOUT },
            );
            vi.advanceTimersByTime(16); // ~60fps
        }

        // LoroDoc should be unchanged during the entire drag
        expect(doc.getMap("canvas").toJSON().x).toBe(0);
        expect(doc.getMap("canvas").toJSON().y).toBe(0);
        expect(doc.oplogVersion().toJSON()).toEqual(initialVersion);

        // Mirror state should reflect the latest
        expect(mirror.getState().canvas.x).toBe(196);
        expect(mirror.getState().canvas.y).toBe(147);

        // Finalize
        vi.advanceTimersByTime(TIMEOUT);

        // Now LoroDoc should have the final value
        expect(doc.getMap("canvas").toJSON().x).toBe(196);
        expect(doc.getMap("canvas").toJSON().y).toBe(147);

        mirror.dispose();
    });

    it("should support manual finalize on drag end (mouseup) before timeout", () => {
        vi.useFakeTimers();
        const { doc, mirror } = createSimpleSetup();
        const TIMEOUT = 5000;

        // Drag moves
        for (let i = 0; i < 10; i++) {
            mirror.setState(
                (s) => {
                    s.canvas.x = (i + 1) * 20;
                    s.canvas.y = (i + 1) * 15;
                },
                { finalizeTimeout: TIMEOUT },
            );
            vi.advanceTimersByTime(16);
        }

        // LoroDoc still untouched
        expect(doc.getMap("canvas").toJSON().x).toBe(0);

        // Mouse-up: manually finalize immediately
        mirror.finalizeEphemeralPatches();

        expect(doc.getMap("canvas").toJSON().x).toBe(200);
        expect(doc.getMap("canvas").toJSON().y).toBe(150);

        // After timeout, nothing should break (timer was cleared by manual finalize)
        vi.advanceTimersByTime(TIMEOUT);

        // Values remain correct
        expect(doc.getMap("canvas").toJSON().x).toBe(200);
        expect(mirror.getState().canvas.x).toBe(200);

        mirror.dispose();
    });
});

describe("Debounce behavior", () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it("should reset the debounce timer on each ephemeral call", () => {
        vi.useFakeTimers();
        const { doc, mirror } = createSimpleSetup();
        const TIMEOUT = 200;

        mirror.setState(
            (s) => {
                s.canvas.x = 10;
            },
            { finalizeTimeout: TIMEOUT },
        );

        // Advance 150ms (within timeout), make another call
        vi.advanceTimersByTime(150);
        expect(doc.getMap("canvas").toJSON().x).toBe(0);

        mirror.setState(
            (s) => {
                s.canvas.x = 20;
            },
            { finalizeTimeout: TIMEOUT },
        );

        // Advance another 150ms — 300ms total since first call, but only 150ms since second
        vi.advanceTimersByTime(150);
        expect(doc.getMap("canvas").toJSON().x).toBe(0); // still not finalized

        // Advance another 50ms — 200ms since second call
        vi.advanceTimersByTime(50);
        expect(doc.getMap("canvas").toJSON().x).toBe(20); // finalized with latest value

        mirror.dispose();
    });

    it("should not finalize after dispose even when timer was pending", () => {
        vi.useFakeTimers();
        const { doc, mirror } = createSimpleSetup();

        mirror.setState(
            (s) => {
                s.canvas.x = 99;
            },
            { finalizeTimeout: 500 },
        );

        mirror.dispose();

        // Timer fires after dispose — should NOT write to doc
        vi.advanceTimersByTime(1000);
        expect(doc.getMap("canvas").toJSON().x).toBe(0);

        // No errors thrown
    });
});

describe("Remote ephemeral isolation", () => {
    it("should not leak ephemeral values into baseState after mixed changes", () => {
        const { doc, eph, mirror } = createTestSetup();

        // Ephemeral change on item[0].x + structural change (push new item)
        mirror.setState(
            (s) => {
                s.items[0].x = 999;
                s.items.push({ x: 50, y: 50, name: "item3" } as any);
            },
            { finalizeTimeout: 50_000 },
        );

        // item3 should be in LoroDoc (structural change)
        expect(doc.getList("items").toJSON().length).toBe(3);
        // item[0].x should NOT be in LoroDoc (ephemeral)
        expect(doc.getList("items").toJSON()[0].x).toBe(0);
        // State should show ephemeral value
        expect(mirror.getState().items[0].x).toBe(999);

        // Now if the ephemeral store clears, baseState should still have x=0
        const item0 = doc.getList("items").get(0) as any;
        eph.delete(item0.id);

        // After clearing ephemeral, x should revert to LoroDoc value
        expect(mirror.getState().items[0].x).toBe(0);

        mirror.dispose();
    });
});

describe("Ephemeral routing: only existing LoroMap key primitives go to Eph", () => {
    /**
     * Helper with a richer schema:
     *   settings: LoroMap { title: String, darkMode: Boolean, count: Number }
     *   items: LoroList(LoroMap { x: Number, y: Number, name: String })
     *   notes: LoroText
     */
    function createRichSetup() {
        const doc = new LoroDoc();
        const eph = new EphemeralStore();
        const testSchema = schema({
            settings: schema.LoroMap({
                title: schema.String({ defaultValue: "Docs" }),
                darkMode: schema.Boolean({ defaultValue: false }),
                count: schema.Number({ defaultValue: 0 }),
            }),
            items: schema.LoroList(
                schema.LoroMap({
                    x: schema.Number(),
                    y: schema.Number(),
                    name: schema.String(),
                }),
            ),
            notes: schema.LoroText(),
        });

        const mirror = new Mirror({
            doc,
            schema: testSchema,
            ephemeralStore: eph,
        });

        // Initialize LoroDoc with all values
        mirror.setState({
            settings: { title: "Docs", darkMode: false, count: 0 },
            items: [
                { x: 0, y: 0, name: "item1" },
                { x: 10, y: 20, name: "item2" },
            ],
            notes: "",
        } as any);

        return { doc, eph, mirror };
    }

    // --- Changes that MUST go to EphemeralStore ---

    it("number value change on existing Map key → Eph", () => {
        const { doc, eph, mirror } = createRichSetup();

        mirror.setState(
            (s) => {
                s.settings.count = 42;
            },
            { finalizeTimeout: 50_000 },
        );

        // State updated
        expect(mirror.getState().settings.count).toBe(42);
        // LoroDoc unchanged
        expect(doc.getMap("settings").toJSON().count).toBe(0);
        // EphemeralStore has it
        const allStates = eph.getAllStates();
        const settingsKey = Object.keys(allStates).find((k) => {
            const p = allStates[k] as Record<string, unknown>;
            return p && "count" in p;
        });
        expect(settingsKey).toBeDefined();
        expect((allStates[settingsKey!] as Record<string, unknown>).count).toBe(
            42,
        );

        mirror.dispose();
    });

    it("string value change on existing Map key → Eph", () => {
        const { doc, eph, mirror } = createRichSetup();

        mirror.setState(
            (s) => {
                s.settings.title = "New Title";
            },
            { finalizeTimeout: 50_000 },
        );

        expect(mirror.getState().settings.title).toBe("New Title");
        expect(doc.getMap("settings").toJSON().title).toBe("Docs");

        const allStates = eph.getAllStates();
        const settingsKey = Object.keys(allStates).find((k) => {
            const p = allStates[k] as Record<string, unknown>;
            return p && "title" in p;
        });
        expect(settingsKey).toBeDefined();

        mirror.dispose();
    });

    it("boolean value change on existing Map key → Eph", () => {
        const { doc, eph, mirror } = createRichSetup();

        mirror.setState(
            (s) => {
                s.settings.darkMode = true;
            },
            { finalizeTimeout: 50_000 },
        );

        expect(mirror.getState().settings.darkMode).toBe(true);
        expect(doc.getMap("settings").toJSON().darkMode).toBe(false);

        const allStates = eph.getAllStates();
        const settingsKey = Object.keys(allStates).find((k) => {
            const p = allStates[k] as Record<string, unknown>;
            return p && "darkMode" in p;
        });
        expect(settingsKey).toBeDefined();

        mirror.dispose();
    });

    it("null value on existing Map key → Eph", () => {
        const { doc, mirror } = createRichSetup();

        mirror.setState(
            (s) => {
                (s.settings as any).title = null;
            },
            { finalizeTimeout: 50_000 },
        );

        expect(mirror.getState().settings.title).toBe(null);
        expect(doc.getMap("settings").toJSON().title).toBe("Docs");

        mirror.dispose();
    });

    it("primitive change on list item's existing Map key → Eph", () => {
        const { doc, mirror } = createRichSetup();

        mirror.setState(
            (s) => {
                s.items[0].x = 999;
                s.items[0].name = "moved";
                s.items[1].y = 888;
            },
            { finalizeTimeout: 50_000 },
        );

        expect(mirror.getState().items[0].x).toBe(999);
        expect(mirror.getState().items[0].name).toBe("moved");
        expect(mirror.getState().items[1].y).toBe(888);

        // LoroDoc untouched
        const docItems = doc.getList("items").toJSON();
        expect(docItems[0].x).toBe(0);
        expect(docItems[0].name).toBe("item1");
        expect(docItems[1].y).toBe(20);

        mirror.dispose();
    });

    // --- Changes that MUST go to LoroDoc ---

    it("delete item from list → LoroDoc", () => {
        const { doc, mirror } = createRichSetup();

        mirror.setState((s) => {
            s.items.splice(0, 1);
        });

        expect(doc.getList("items").toJSON().length).toBe(1);
        expect(doc.getList("items").toJSON()[0].name).toBe("item2");

        mirror.dispose();
    });

    // --- Mixed: some go to Eph, some to LoroDoc ---

    it("mixed: multiple Map key changes → Eph, text change → LoroDoc", () => {
        const { doc, mirror } = createRichSetup();

        mirror.setState(
            (s) => {
                s.settings.count = 77; // → Eph
                s.settings.darkMode = true; // → Eph
                (s as any).notes = "Updated"; // → LoroDoc
            },
            { finalizeTimeout: 50_000 },
        );

        // Text committed to LoroDoc
        expect(doc.getText("notes").toString()).toBe("Updated");
        // Map values NOT in LoroDoc
        expect(doc.getMap("settings").toJSON().count).toBe(0);
        expect(doc.getMap("settings").toJSON().darkMode).toBe(false);
        // State shows all changes
        expect(mirror.getState().settings.count).toBe(77);
        expect(mirror.getState().settings.darkMode).toBe(true);
        expect(mirror.getState().notes).toBe("Updated");

        mirror.dispose();
    });
});

describe("finalizeEphemeralPatches flushes all pending to LoroDoc", () => {
    it("should flush all local ephemeral values to LoroDoc immediately", () => {
        const { doc, eph, mirror } = createSimpleSetup();

        // Multiple ephemeral patches
        mirror.setState(
            (s) => {
                s.canvas.x = 50;
                s.canvas.y = 75;
            },
            { finalizeTimeout: 50_000 },
        );
        mirror.setState(
            (s) => {
                s.canvas.width = 200;
                s.canvas.height = 150;
            },
            { finalizeTimeout: 50_000 },
        );

        // Nothing in LoroDoc yet
        const docBefore = doc.getMap("canvas").toJSON();
        expect(docBefore.x).toBe(0);
        expect(docBefore.width).toBe(100);

        // Flush
        mirror.finalizeEphemeralPatches();

        // All values now in LoroDoc
        const docAfter = doc.getMap("canvas").toJSON();
        expect(docAfter.x).toBe(50);
        expect(docAfter.y).toBe(75);
        expect(docAfter.width).toBe(200);
        expect(docAfter.height).toBe(150);

        // EphemeralStore should be empty for this container
        const canvasId = doc.getMap("canvas").id;
        expect(eph.get(canvasId)).toBeUndefined();

        // State still correct
        const state = mirror.getState();
        expect(state.canvas.x).toBe(50);
        expect(state.canvas.width).toBe(200);

        mirror.dispose();
    });

    it("should flush ephemeral values from multiple containers", () => {
        const { doc, mirror } = createTestSetup();

        mirror.setState(
            (s) => {
                s.items[0].x = 100;
                s.items[0].y = 200;
                s.items[1].x = 300;
                s.items[1].y = 400;
            },
            { finalizeTimeout: 50_000 },
        );

        // LoroDoc untouched
        expect(doc.getList("items").toJSON()[0].x).toBe(0);
        expect(doc.getList("items").toJSON()[1].x).toBe(10);

        // Flush all at once
        mirror.finalizeEphemeralPatches();

        // All values committed
        expect(doc.getList("items").toJSON()[0].x).toBe(100);
        expect(doc.getList("items").toJSON()[0].y).toBe(200);
        expect(doc.getList("items").toJSON()[1].x).toBe(300);
        expect(doc.getList("items").toJSON()[1].y).toBe(400);

        mirror.dispose();
    });

    it("should be idempotent (second call is a no-op)", () => {
        const { doc, mirror } = createSimpleSetup();

        mirror.setState(
            (s) => {
                s.canvas.x = 42;
            },
            { finalizeTimeout: 50_000 },
        );

        mirror.finalizeEphemeralPatches();
        const versionAfterFirst = doc.oplogVersion().toJSON();

        // Second call should be a no-op
        mirror.finalizeEphemeralPatches();
        const versionAfterSecond = doc.oplogVersion().toJSON();

        expect(versionAfterFirst).toEqual(versionAfterSecond);
        expect(doc.getMap("canvas").toJSON().x).toBe(42);

        mirror.dispose();
    });

    it("after flush, subsequent ephemeral patches start clean", () => {
        const { doc, mirror } = createSimpleSetup();

        // First round of ephemeral patches
        mirror.setState(
            (s) => {
                s.canvas.x = 50;
            },
            { finalizeTimeout: 50_000 },
        );
        mirror.finalizeEphemeralPatches();
        expect(doc.getMap("canvas").toJSON().x).toBe(50);

        // Second round
        mirror.setState(
            (s) => {
                s.canvas.x = 100;
            },
            { finalizeTimeout: 50_000 },
        );

        // LoroDoc should still be at 50 (new patch not flushed yet)
        expect(doc.getMap("canvas").toJSON().x).toBe(50);
        // State shows latest
        expect(mirror.getState().canvas.x).toBe(100);

        mirror.finalizeEphemeralPatches();
        expect(doc.getMap("canvas").toJSON().x).toBe(100);

        mirror.dispose();
    });
});

describe("$cid preservation", () => {
    it("should preserve $cid on list item maps after ephemeral compose", () => {
        const { mirror } = createTestSetup();

        // Get $cid from first item
        const cidBefore = (mirror.getState().items[0] as any).$cid;
        expect(cidBefore).toBeDefined();

        // Apply ephemeral patch on list item
        mirror.setState(
            (s) => {
                s.items[0].x = 42;
            },
            { finalizeTimeout: 50_000 },
        );

        // $cid should be preserved
        const cidAfter = (mirror.getState().items[0] as any).$cid;
        expect(cidAfter).toBe(cidBefore);

        mirror.dispose();
    });
});

describe("Regression: remote ephemeral not committed by unrelated local ephemeral", () => {
    it("should not finalize remote ephemeral values into LoroDoc", () => {
        const doc = new LoroDoc();
        const eph = new EphemeralStore();
        const testSchema = schema({
            items: schema.LoroList(
                schema.LoroMap({
                    x: schema.Number(),
                    y: schema.Number(),
                }),
            ),
        });

        const mirror = new Mirror({
            doc,
            schema: testSchema,
            ephemeralStore: eph,
        });

        // Initialize an item
        mirror.setState({ items: [{ x: 0, y: 0 }] } as never);
        const itemCid = mirror.getState().items[0].$cid;

        // Simulate a remote ephemeral write: x = 200
        const remoteEph = new EphemeralStore();
        remoteEph.set(itemCid, { x: 200 });
        const bytes = remoteEph.encodeAll();
        eph.apply(bytes);

        // State should now show x = 200 from remote ephemeral
        expect(mirror.getState().items[0].x).toBe(200);

        // Local ephemeral update only touches y
        mirror.setState((s) => {
            s.items[0].y = 100;
        });

        expect(mirror.getState().items[0].x).toBe(200);
        expect(mirror.getState().items[0].y).toBe(100);

        // Finalize — should NOT commit remote x=200 into LoroDoc
        mirror.finalizeEphemeralPatches();

        // Check LoroDoc directly
        const loroMap = doc.getList("items").get(0) as LoroMap;
        expect(loroMap.get("y")).toBe(100); // local was committed
        expect(loroMap.get("x")).toBe(0); // remote was NOT committed
    });
});

describe("Regression: schema.Ignore() fields preserved with ephemeralStore", () => {
    it("should not drop Ignore fields during ephemeral updates", () => {
        const doc = new LoroDoc();
        const eph = new EphemeralStore();
        const testSchema = schema({
            items: schema.LoroList(
                schema.LoroMap({
                    x: schema.Number(),
                }),
            ),
            cache: schema.Ignore({ defaultValue: "important" }) as never,
        });

        const mirror = new Mirror({
            doc,
            schema: testSchema,
            ephemeralStore: eph,
        });

        // Add an item
        mirror.setState({ items: [{ x: 0 }] } as never);
        expect((mirror.getState() as Record<string, unknown>).cache).toBe(
            "important",
        );

        // Ephemeral update
        mirror.setState(((s: Record<string, unknown>) => {
            (s.items as Array<Record<string, unknown>>)[0].x = 50;
        }) as never);
        expect((mirror.getState() as Record<string, unknown>).cache).toBe(
            "important",
        );

        // Finalize
        mirror.finalizeEphemeralPatches();
        expect((mirror.getState() as Record<string, unknown>).cache).toBe(
            "important",
        );
    });
});

describe("ephemeral values that a doc write replaces", () => {
    const recordSchema = schema({
        shapes: schema.LoroMapRecord(schema.Any()),
        slots: schema.LoroMapRecord(schema.LoroMap({ x: schema.Number() }), {
            mergeableMapChildContainers: true,
        }),
    });

    function setup() {
        const doc = new LoroDoc();
        const eph = new EphemeralStore();
        const mirror = new Mirror({
            doc,
            schema: recordSchema,
            ephemeralStore: eph,
        });
        mirror.setState({ shapes: { x: 0, y: 0 }, slots: { a: { x: 0 } } });
        // Ephemeral from here on: existing keys with primitive values.
        mirror.setState((s) => {
            s.shapes.x = 5;
            s.shapes.y = 5;
            s.slots.a.x = 5;
        });
        expect(doc.toJSON()).toEqual({
            shapes: { x: 0, y: 0 },
            slots: { a: { x: 0 } },
        });
        const finalize = () => {
            mirror.finalizeEphemeralPatches();
            mirror.dispose();
            return doc.toJSON() as unknown;
        };
        return { doc, eph, mirror, finalize };
    }

    it("does not bring back a deleted key", () => {
        const { mirror, finalize } = setup();
        mirror.setState((s) => {
            delete s.shapes.x;
        });
        expect(mirror.getState().shapes).toEqual({ y: 5 });
        expect(finalize()).toMatchObject({ shapes: { y: 5 } });
        expect(mirror.getState().shapes).toEqual({ y: 5 });
    });

    it("does not cover the value of a key that is set again", () => {
        const { doc, eph, mirror, finalize } = setup();
        mirror.setState((s) => {
            delete s.shapes.x;
        });
        mirror.setState((s) => {
            s.shapes.x = 1;
        });
        expect(mirror.getState().shapes).toEqual({ x: 1, y: 5 });
        expect(eph.get(doc.getMap("shapes").id)).toEqual({ y: 5 });
        expect(finalize()).toMatchObject({ shapes: { x: 1, y: 5 } });
    });

    it("does not cover a container that takes the key", () => {
        const { mirror, finalize } = setup();
        mirror.setState((s) => {
            s.shapes.x = { nested: true };
        });
        expect(mirror.getState().shapes).toEqual({
            x: { nested: true },
            y: 5,
        });
        expect(finalize()).toMatchObject({
            shapes: { x: { nested: true }, y: 5 },
        });
    });

    it("does not cover a mergeable map that is created again", () => {
        const { mirror, finalize } = setup();
        mirror.setState((s) => {
            delete s.slots.a;
        });
        mirror.setState((s) => {
            s.slots.a = { x: 1 } as never;
        });
        expect(mirror.getState().slots).toEqual({ a: { x: 1 } });
        expect(finalize()).toMatchObject({ slots: { a: { x: 1 } } });
    });

    it("does not cover a mergeable map that a peer deleted before", () => {
        const { doc, mirror, finalize } = setup();
        doc.getMap("slots").delete("a");
        doc.commit();
        mirror.setState((s) => {
            s.slots.a = { x: 1 } as never;
        });
        expect(mirror.getState().slots).toEqual({ a: { x: 1 } });
        expect(finalize()).toMatchObject({ slots: { a: { x: 1 } } });
    });

    it("is not finalized if a peer deleted the key", () => {
        const { doc, mirror, finalize } = setup();
        doc.getMap("shapes").delete("x");
        doc.commit();
        expect(mirror.getState().shapes).toEqual({ y: 5 });
        expect(finalize()).toMatchObject({ shapes: { y: 5 } });
        expect(doc.getMap("shapes").get("x")).toBeUndefined();
    });
});

describe("ephemeral values in special places", () => {
    it("covers the data of tree nodes", () => {
        const doc = new LoroDoc();
        const mirror = new Mirror({
            doc,
            ephemeralStore: new EphemeralStore(),
            schema: schema({
                tree: schema.LoroTree(schema.LoroMap({ x: schema.Number() })),
            }),
        });
        const node = (x: number, children: unknown[] = []) => ({
            id: "",
            data: { x },
            children,
        });
        mirror.setState({ tree: [node(1, [node(2)]), node(3)] } as never);
        const before = mirror.getState();
        mirror.setState((s) => {
            s.tree[0].children[0].data.x = 5;
        });
        const after = mirror.getState();
        expect(after.tree[0].children[0].data).toEqual({ x: 5 });
        expect(before.tree[0].children[0].data).toEqual({ x: 2 });
        expect(after.tree[1]).toBe(before.tree[1]);
        expect(doc.getTree("tree").toJSON()[0].children[0].meta.x).toBe(2);
        mirror.finalizeEphemeralPatches();
        expect(doc.getTree("tree").toJSON()[0].children[0].meta.x).toBe(5);
    });

    it("ignores values for unknown containers and values that are no maps", () => {
        const { doc, eph, mirror } = createMapMirror();
        const id = doc.getMap("canvas").id;
        const remote = new EphemeralStore();
        remote.set("cid:9@9:Map", { x: 9 });
        remote.set(id, null);
        const before = mirror.getState();
        eph.apply(remote.encodeAll());
        expect(mirror.getState()).toBe(before);
    });

    it("can be finalized after the store was cleared by others", () => {
        const { doc, eph, mirror } = createMapMirror();
        mirror.setState((s) => {
            s.canvas.x = 7;
        });
        eph.delete(doc.getMap("canvas").id);
        expect(mirror.getState().canvas.x).toBe(1);
        mirror.finalizeEphemeralPatches();
        expect(doc.getMap("canvas").get("x")).toBe(1);
    });

    function createMapMirror() {
        const doc = new LoroDoc();
        const eph = new EphemeralStore();
        const mirror = new Mirror({
            doc,
            ephemeralStore: eph,
            schema: schema({ canvas: schema.LoroMap({ x: schema.Number() }) }),
        });
        mirror.setState({ canvas: { x: 1 } });
        return { doc, eph, mirror };
    }

    it("does not store values of others when an item is stored again", () => {
        const doc = new LoroDoc();
        const eph = new EphemeralStore();
        const mirror = new Mirror({
            doc,
            ephemeralStore: eph,
            schema: schema({
                list: schema.LoroList(
                    schema.LoroMap({
                        id: schema.String(),
                        x: schema.Number(),
                        in: schema.LoroMap({ y: schema.Number() }),
                    }),
                    (item) => item.id,
                ),
            }),
        });
        const ids = ["a", "b", "c"];
        mirror.setState({
            list: ids.map((id) => ({ id, x: 1, in: { y: 1 } })),
        });
        const remote = new EphemeralStore();
        for (const { $cid, in: inner } of mirror.getState().list) {
            remote.set($cid, { x: 11 });
            remote.set(inner.$cid, { y: 11 });
        }
        eph.apply(remote.encodeAll());
        expect(mirror.getState().list[0]).toMatchObject({ x: 11 });
        mirror.setState((s) => {
            s.list.reverse();
            s.list[0].in.y = 5;
        });
        expect(doc.toJSON().list).toEqual([
            { id: "c", x: 1, in: { y: 5 } },
            { id: "b", x: 1, in: { y: 1 } },
            { id: "a", x: 1, in: { y: 1 } },
        ]);
    });

    it("stores its own values when an item is stored again", () => {
        const doc = new LoroDoc();
        const mirror = new Mirror({
            doc,
            ephemeralStore: new EphemeralStore(),
            schema: schema({
                list: schema.LoroList(schema.LoroMap({ x: schema.Number() })),
            }),
        });
        mirror.setState({ list: [{ x: 1 }, { x: 2 }] });
        mirror.setState((s) => {
            for (const item of s.list) item.x += 10;
        });
        mirror.setState((s) => {
            s.list.reverse();
        });
        const shown = [{ x: 12 }, { x: 11 }];
        expect(mirror.getState().list).toEqual(shown);
        mirror.finalizeEphemeralPatches();
        expect(doc.toJSON().list).toEqual(shown);
    });

    it("does not store values of others with copies or in another tree", () => {
        const doc = new LoroDoc();
        const eph = new EphemeralStore();
        const item = schema.LoroMap({
            id: schema.String(),
            x: schema.Number(),
        });
        const mirror = new Mirror({
            doc,
            ephemeralStore: eph,
            schema: schema({
                list: schema.LoroList(item, (it) => it.id),
                from: schema.LoroTree(item),
                to: schema.LoroTree(item),
            }),
        });
        const node = { id: "", data: { id: "n", x: 1 }, children: [] };
        mirror.setState({
            list: ["a", "b"].map((id) => ({ id, x: 1 })),
            from: [{ ...node, children: [node] }],
        } as never);
        const remote = new EphemeralStore();
        const { list, from } = mirror.getState();
        const parent = from[0];
        for (const map of [...list, parent.data, parent.children[0].data]) {
            remote.set(map.$cid, { x: 11 });
        }
        eph.apply(remote.encodeAll());
        expect(mirror.getState().list[0].x).toBe(11);
        mirror.setState((s) => {
            const copies = s.list.map((it) => ({ ...it })).reverse();
            s.list.splice(0, 2, ...copies);
            s.to.push(...s.from.splice(0));
        });
        expect(doc.toJSON()).toMatchObject({
            list: [
                { id: "b", x: 1 },
                { id: "a", x: 1 },
            ],
            to: [{ meta: { x: 1 }, children: [{ meta: { x: 1 } }] }],
        });
    });

    it("ignores values for a map in another root with the same name", () => {
        const doc = new LoroDoc();
        const eph = new EphemeralStore();
        const other = doc.getMovableList("r").insertContainer(0, new LoroMap());
        other.set("x", 5);
        const mirror = new Mirror({
            doc,
            ephemeralStore: eph,
            schema: schema({
                r: schema.LoroList(schema.LoroMap({ x: schema.Number() })),
            }),
        });
        mirror.setState({ r: [{ x: 1 }] });
        const remote = new EphemeralStore();
        remote.set(other.id, { x: 55 });
        eph.apply(remote.encodeAll());
        expect(mirror.getState().r).toEqual([{ x: 1 }]);
    });

    describe("does not store or swap foreign values if nested lists change", () => {
        type Row = { id: string; x: number };
        const row = schema.LoroMap({ id: schema.String(), x: schema.Number() });
        const group = schema.LoroMap({
            id: schema.String(),
            rows: schema.LoroList(row, (r) => r.id),
        });
        const edits: Record<string, [(rows: Row[]) => Row[], Row[]]> = {
            reorder: [
                (rows) => rows.reverse(),
                [
                    { id: "q", x: 2 },
                    { id: "p", x: 1 },
                ],
            ],
            remove: [(rows) => rows.slice(1), [{ id: "q", x: 2 }]],
            add: [
                (rows) => [{ id: "n", x: 3 }, ...rows],
                [
                    { id: "n", x: 3 },
                    { id: "p", x: 1 },
                    { id: "q", x: 2 },
                ],
            ],
        };
        const combinations = Object.keys(edits).flatMap((name) => [
            { name, values: [88, 88] },
            { name, values: [11, 12] },
        ]);
        it.each(combinations)("$name with $values", ({ name, values }) => {
            const [edit, expected] = edits[name];
            const doc = new LoroDoc();
            const eph = new EphemeralStore();
            const mirror = new Mirror({
                doc,
                ephemeralStore: eph,
                schema: schema({ groups: schema.LoroList(group, (g) => g.id) }),
            });
            const rows = [
                { id: "p", x: 1 },
                { id: "q", x: 2 },
            ];
            mirror.setState({
                groups: [
                    { id: "a", rows: [] },
                    { id: "b", rows },
                ],
            });
            const remote = new EphemeralStore();
            for (const [i, r] of mirror.getState().groups[1].rows.entries()) {
                remote.set(r.$cid, { x: values[i] });
            }
            eph.apply(remote.encodeAll());
            mirror.setState((s) => {
                const copies = s.groups[1].rows.map((r) => ({ ...r }));
                const group = { id: "b", rows: edit(copies) };
                s.groups.splice(0, 2, group as never, s.groups[0]);
            });
            expect(doc.toJSON().groups[0].rows).toEqual(expected);
        });
    });

    it("does not store foreign values if a node gets another parent in a new container", () => {
        const doc = new LoroDoc();
        const eph = new EphemeralStore();
        const data = schema.LoroMap({ x: schema.Number() });
        const group = schema.LoroMap({
            id: schema.String(),
            tree: schema.LoroTree(data),
        });
        const mirror = new Mirror({
            doc,
            ephemeralStore: eph,
            schema: schema({ groups: schema.LoroList(group, (g) => g.id) }),
        });
        const node = (x: number) => ({ id: "", data: { x }, children: [] });
        mirror.setState({
            groups: [
                { id: "a", tree: [] },
                { id: "b", tree: [node(1), node(2)] },
            ],
        } as never);
        const remote = new EphemeralStore();
        remote.set(mirror.getState().groups[1].tree[1].data.$cid, { x: 88 });
        eph.apply(remote.encodeAll());
        const [a, b] = mirror.getState().groups;
        const [p, q] = b.tree;
        const moved = { ...p, children: [structuredClone(q)] };
        mirror.setState({ groups: [{ id: "b", tree: [moved] }, a] } as never);
        expect(doc.toJSON().groups[0].tree).toMatchObject([
            { meta: { x: 1 }, children: [{ meta: { x: 2 } }] },
        ]);
    });
});
