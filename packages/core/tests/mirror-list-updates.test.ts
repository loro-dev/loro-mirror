/**
 * Tests focused on Mirror's efficient list update capabilities
 * These tests demonstrate how the Mirror class optimizes list updates
 * based on whether an idSelector is provided
 */

import { Mirror } from "../src/core/mirror.js";
import { LoroDoc } from "loro-crdt";
import { schema } from "../src/schema/index.js";
import { describe, expect, it } from "vitest";

// Utility function to wait for sync to complete (three microtasks for better reliability)
const waitForSync = async () => {
    await Promise.resolve();
};

describe("Mirror List Update Optimization", () => {
    /**
     * Test the behavior with nested lists and idSelectors
     */
    it("efficiently updates nested lists with idSelectors", async () => {
        // Define a schema with nested lists, both using idSelectors
        const nestedSchema = schema({
            categories: schema.LoroList(
                schema.LoroMap({
                    id: schema.String({ required: true }),
                    name: schema.String({ required: true }),
                    items: schema.LoroList(
                        schema.LoroMap({
                            id: schema.String({ required: true }),
                            name: schema.String({ required: true }),
                            quantity: schema.Number({ defaultValue: 1 }),
                        }),
                        // ID selector for the nested list
                        (item) => item.id,
                    ),
                }),
                // ID selector for the outer list
                (category) => category.id,
            ),
        });

        const doc = new LoroDoc();

        // Set up the container structure properly before creating the mirror
        doc.getList("categories");
        doc.commit();

        const mirror = new Mirror({
            doc,
            schema: nestedSchema,
        });

        // Initial state with 2 categories, each with 2 items
        const initialState = {
            categories: [
                {
                    id: "cat1",
                    name: "Category 1",
                    items: [
                        { id: "item1", name: "Item 1", quantity: 1 },
                        { id: "item2", name: "Item 2", quantity: 2 },
                    ],
                },
                {
                    id: "cat2",
                    name: "Category 2",
                    items: [
                        { id: "item3", name: "Item 3", quantity: 3 },
                        { id: "item4", name: "Item 4", quantity: 4 },
                    ],
                },
            ],
        };

        // Set initial state
        mirror.setState(initialState);
        doc.commit();

        await waitForSync();

        // Verify initial state
        expect(mirror.getState().categories).toHaveLength(2);
        expect(mirror.getState().categories[0].id).toBe("cat1");
        expect(mirror.getState().categories[0].items).toHaveLength(2);
        expect(mirror.getState().categories[0].items[0].id).toBe("item1");
        expect(mirror.getState().categories[0].items[0].quantity).toBe(1);

        // Scenario: Update a property of a nested item
        mirror.setState({
            categories: [
                {
                    id: "cat1",
                    name: "Category 1",
                    items: [
                        { id: "item1", name: "Item 1", quantity: 10 }, // Updated quantity
                        { id: "item2", name: "Item 2", quantity: 2 },
                    ],
                },
                {
                    id: "cat2",
                    name: "Category 2",
                    items: [
                        { id: "item3", name: "Item 3", quantity: 3 },
                        { id: "item4", name: "Item 4", quantity: 4 },
                    ],
                },
            ],
        });
        doc.commit();

        await waitForSync();

        // Verify that only the nested item's quantity was updated
        expect(mirror.getState().categories[0].items[0].quantity).toBe(10);
        expect(mirror.getState().categories[0].items[1].quantity).toBe(2);

        // Scenario: Add a new nested item
        mirror.setState({
            categories: [
                {
                    id: "cat1",
                    name: "Category 1",
                    items: [
                        { id: "item1", name: "Item 1", quantity: 10 },
                        { id: "item2", name: "Item 2", quantity: 2 },
                        { id: "item5", name: "Item 5", quantity: 5 }, // New item
                    ],
                },
                {
                    id: "cat2",
                    name: "Category 2",
                    items: [
                        { id: "item3", name: "Item 3", quantity: 3 },
                        { id: "item4", name: "Item 4", quantity: 4 },
                    ],
                },
            ],
        });
        doc.commit();

        await waitForSync();

        // Verify that the new nested item was added
        expect(mirror.getState().categories[0].items).toHaveLength(3);
        expect(mirror.getState().categories[0].items[2].id).toBe("item5");
        expect(mirror.getState().categories[0].items[2].quantity).toBe(5);
    });

    it("push new LoroText to list", async () => {
        const withSchema = schema({
            session: schema.LoroMap({
                items: schema.LoroList(
                    schema.LoroMap({
                        data: schema.LoroText(),
                        timestamp: schema.String(),
                    }),
                ),
            }),
        });

        const doc = new LoroDoc();
        const m = new Mirror({
            schema: withSchema,
            doc,
            initialState: { session: { items: [] } },
            checkStateConsistency: true,
        });
        m.setState((s: any) => {
            s.session = {
                ...s.session,
                items: [{ data: "he", timestamp: "123" }],
            };
        });
        m.setState((s: any) => {
            s.session = {
                ...s.session,
                items: [
                    ...((s.session && s.session.items) || []),
                    { data: "12345678890", timestamp: "123" },
                ],
            };
        });
        const docB = new LoroDoc();
        const m1 = new Mirror({
            schema: withSchema,
            doc: docB,
            initialState: { session: { items: [] } },
            checkStateConsistency: true,
        });
        docB.import(doc.export({ mode: "snapshot" }));
        await Promise.resolve();
        expect(m1.getState()).toStrictEqual(m.getState());
    });
});
