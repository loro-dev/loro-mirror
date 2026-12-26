import { beforeEach, describe, expect, it, vi } from "vitest";
import {
    BooleanSchemaType,
    LoroListSchema,
    LoroMapSchema,
    LoroTextSchemaType,
    NumberSchemaType,
    RootSchemaType,
    schema,
    StringSchemaType,
} from "../src/schema/index.js";
import { Mirror, UpdateSource } from "../src/core/mirror.js";
import { LoroDoc } from "loro-crdt";

// Utility to wait for sync to complete (three microtasks for reliable sync)
const waitForSync = async () => {
    await Promise.resolve();
};

// Define a type for the state shape with proper wrapped values
interface TestState {
    meta: {
        name: string;
        count: number;
        isActive: boolean;
    };
    tags: string[];
    profile: {
        bio: string;
        avatar?: string;
    };
    notes: string;
}

describe("Core State Management", () => {
    let doc: LoroDoc;
    let testSchema: RootSchemaType<{
        meta: LoroMapSchema<{
            name: StringSchemaType;
            count: NumberSchemaType;
            isActive: BooleanSchemaType;
        }>;
        tags: LoroListSchema<StringSchemaType>;
        profile: LoroMapSchema<{
            bio: StringSchemaType;
            avatar?: StringSchemaType;
        }>;
        notes: LoroTextSchemaType;
    }>;

    beforeEach(() => {
        // Create a fresh LoroDoc for each test
        doc = new LoroDoc();

        // Define schema for test
        testSchema = schema({
            meta: schema.LoroMap({
                name: schema.String({ defaultValue: "Default Name" }),
                count: schema.Number({ defaultValue: 0 }),
                isActive: schema.Boolean({ defaultValue: false }),
            }),
            tags: schema.LoroList(schema.String()),
            profile: schema.LoroMap({
                bio: schema.String({ defaultValue: "" }),
                avatar: schema.String(),
            }),
            notes: schema.LoroText({ defaultValue: "" }),
        });

        // Initialize containers with the same names as in schema definition
        // This ensures container names match what Mirror expects
        const map = doc.getMap("meta");
        map.set("name", "Default Name");
        map.set("count", 0);
        map.set("isActive", false);
        map.set("isActive", false);

        const tagsList = doc.getList("tags");
        map.setContainer("tags", tagsList);

        const profileMap = doc.getMap("profile");
        profileMap.set("bio", "");
        map.setContainer("profile", profileMap);

        const notesText = doc.getText("notes");
        notesText.update("");
        map.setContainer("notes", notesText);

        // Commit all changes
        doc.commit();
    });

    describe("new Mirror", () => {
        it("should subscribe to state changes", async () => {
            const store = new Mirror({
                doc,
                schema: testSchema,
            });

            // Wait for initial sync to complete
            await waitForSync();

            const subscriber = vi.fn();
            const unsubscribe = store.subscribe(subscriber);

            // Get the current state to check format
            store.getState() as TestState;
            // Update state using proper format
            store.setState((state) => ({
                ...state,
                meta: { ...state.meta, name: "New Name" },
            }));

            // Wait for sync to complete - add extra microtasks to ensure subscriber is called
            await waitForSync();

            expect(subscriber).toHaveBeenCalledWith(expect.any(Object), {
                source: UpdateSource.MIRROR,
                tags: undefined,
            });
            expect(subscriber).toHaveBeenCalledTimes(1);

            // Verify name was updated in the callback state
            const callbackState = subscriber.mock.calls[0][0] as TestState;
            expect(callbackState.meta.name).toBe("New Name");

            unsubscribe();

            // Update after unsubscribe using proper format
            store.setState((state) => ({
                ...state,
                meta: { ...state.meta, name: "Another Name" },
            }));

            // Wait for sync to complete
            await waitForSync();

            // Called exactly once - not called again after unsubscribe
            expect(subscriber).toHaveBeenCalledTimes(1);
        });
    });
});
