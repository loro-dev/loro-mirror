import { Mirror, type SetStateOptions } from "../src/core/mirror.js";
import { isContainerOfType } from "./helpers.js";
import { schema } from "../src/schema/index.js";
import { LoroDoc, LoroList, LoroMap } from "loro-crdt";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Utility function to wait for sync to complete (three microtasks for better reliability)
const waitForSync = async () => {
    await Promise.resolve();
};

describe("Mirror - State Consistency", () => {
    let doc: LoroDoc;

    beforeEach(() => {
        // Create a fresh LoroDoc for each test
        doc = new LoroDoc();
    });

    it("commits with the metadata in the options of setState", () => {
        const mirror = new Mirror({
            doc,
            schema: schema({ root: schema.LoroMap({ n: schema.Number() }) }),
        });
        doc.setChangeMergeInterval(0);
        const origins: (string | undefined)[] = [];
        doc.subscribe((event) => origins.push(event.origin));
        const commit = (n: number, options?: SetStateOptions) => {
            mirror.setState({ root: { n } }, options);
            const { message, timestamp } = doc.getChangeAt(doc.frontiers()[0]);
            return { message, timestamp };
        };

        expect(
            commit(1, { origin: "ui", timestamp: 1234, message: "all" }),
        ).toEqual({ message: "all", timestamp: 1234 });
        expect(commit(2, { message: "note" })).toMatchObject({
            message: "note",
        });
        expect(commit(3, { timestamp: 5678 })).toEqual({ timestamp: 5678 });
        expect(commit(4).message).toBeUndefined();
        expect(origins.map((origin) => origin || undefined)).toEqual([
            "ui",
            undefined,
            undefined,
            undefined,
        ]);
    });

    it("resource cleanup happens correctly", async () => {
        // Define schema
        const dataSchema = schema({
            data: schema.LoroMap({
                key1: schema.String(),
                key2: schema.String(),
                key3: schema.String(),
            }),
        });

        // Initialize LoroDoc with the container matching schema
        const dataMap = doc.getMap("data");
        dataMap.set("key1", "value1");
        doc.commit(); // Commit changes to the doc

        // Create mirror
        const mirror = new Mirror({
            doc,
            schema: dataSchema,
        });

        // Wait for sync to complete
        await waitForSync();

        // Set up a subscriber
        const subscriber = vi.fn();
        const unsubscribe = mirror.subscribe(subscriber);

        // Verify subscriber works
        dataMap.set("key2", "value2");
        doc.commit(); // Commit changes to the doc

        // Wait for sync to complete
        await waitForSync();

        expect(subscriber).toHaveBeenCalled();

        // Reset the mock
        subscriber.mockReset();

        // Dispose the mirror
        mirror.dispose();

        // Changes to the doc should no longer trigger the subscriber
        dataMap.set("key3", "value3");
        doc.commit(); // Commit changes to the doc

        // Wait for sync to complete
        await waitForSync();

        expect(subscriber).not.toHaveBeenCalled();

        // Unsubscribe should still work (even though dispose already cleaned up)
        unsubscribe();
    });

    it("correctly initializes nested containers with schemas", async () => {
        const nestedSchema = schema({
            users: schema.LoroMap({
                profile: schema.LoroMap({
                    name: schema.LoroText(),
                    age: schema.Number(),
                    tags: schema.LoroList(schema.String()),
                }),
                posts: schema.LoroList(
                    schema.LoroMap({
                        title: schema.String(),
                        content: schema.String(),
                        comments: schema.LoroList(
                            schema.LoroMap({
                                author: schema.String(),
                                text: schema.LoroText(),
                            }),
                        ),
                    }),
                ),
            }),
        });

        const mirror = new Mirror({
            doc,
            schema: nestedSchema,
        });

        await waitForSync();

        mirror.setState({
            users: {
                profile: {
                    name: "John",
                    age: 30,
                    tags: ["developer", "typescript"],
                },
                posts: [
                    {
                        title: "First Post",
                        content: "Hello World",
                        comments: [
                            {
                                author: "Jane",
                                text: "Great post!",
                            },
                            {
                                author: "Bob",
                                text: "Nice job!",
                            },
                        ],
                    },
                ],
            },
        });

        await waitForSync();

        const serialized: any = doc.getDeepValueWithID();

        const userContainer = serialized.users;
        expect(isContainerOfType(userContainer, ":Map")).toBe(true);

        const profileContainer = userContainer.value.profile;
        // Profile container should be a LoroMap
        expect(isContainerOfType(profileContainer, ":Map")).toBe(true);

        // Name in profile container should be a LoroText
        expect(isContainerOfType(profileContainer.value.name, ":Text")).toBe(
            true,
        );
        expect(profileContainer.value.name.value).toBe("John");

        // Age in profile should be a regular number
        expect(profileContainer.value.age).toBe(30);

        // Tags in profile should be a LoroList
        const tagsList = profileContainer.value.tags;
        expect(isContainerOfType(tagsList, ":List")).toBe(true);
        expect(tagsList.value).toEqual(["developer", "typescript"]);

        // Posts container should be a LoroList
        const postsContainer = userContainer.value.posts;
        expect(isContainerOfType(postsContainer, ":List")).toBe(true);
        expect(postsContainer.value.length).toBe(1);

        // First post container should be a LoroMap
        const postContainer = postsContainer.value[0];
        expect(isContainerOfType(postContainer, ":Map")).toBe(true);
        expect(postContainer.value.title).toBe("First Post");
        expect(postContainer.value.content).toBe("Hello World");

        // Comments container should be a LoroList
        const innerCommentsContainer = postContainer.value.comments;
        expect(isContainerOfType(innerCommentsContainer, ":List")).toBe(true);
        expect(innerCommentsContainer.value.length).toBe(2);

        // Comment container should be a LoroMap
        const commentContainer = innerCommentsContainer.value[0];
        expect(isContainerOfType(commentContainer, ":Map")).toBe(true);

        // Author in comment should be a regular string
        expect(commentContainer.value.author).toBe("Jane");

        // Comment text container should be a LoroText
        const commentTextContainer = commentContainer.value.text;
        expect(isContainerOfType(commentTextContainer, ":Text")).toBe(true);
        expect(commentTextContainer.value).toBe("Great post!");
    });

    it("handles recursive schemas", async () => {
        const nodeSchema = schema.LoroMap({
            name: schema.LoroText(),
            children: schema.LoroList({} as any),
        });

        nodeSchema.definition.children.itemSchema = nodeSchema;

        const recursiveSchema = schema({
            root: nodeSchema,
        });

        const loroDoc = new LoroDoc();

        const mirror = new Mirror({
            doc: loroDoc,
            schema: recursiveSchema,
        });

        await waitForSync();

        mirror.setState({
            root: {
                name: "Root",
                children: [
                    {
                        name: "Child 1",
                        children: [
                            {
                                name: "Grandchild 1",
                                children: [],
                            },
                            {
                                name: "Grandchild 2",
                                children: [],
                            },
                        ],
                    },
                    {
                        name: "Child 2",
                        children: [],
                    },
                ],
            },
        });

        await waitForSync();

        let serialized = loroDoc.getDeepValueWithID();
        expect(isContainerOfType(serialized.root, ":Map")).toBe(true);
        expect(isContainerOfType(serialized.root.value.name, ":Text")).toBe(
            true,
        );
        expect(isContainerOfType(serialized.root.value.children, ":List")).toBe(
            true,
        );
        expect(
            isContainerOfType(serialized.root.value.children.value[0], ":Map"),
        ).toBe(true);
        expect(
            isContainerOfType(
                serialized.root.value.children.value[0].value.children,
                ":List",
            ),
        ).toBe(true);
        expect(
            isContainerOfType(
                serialized.root.value.children.value[0].value.children.value[0],
                ":Map",
            ),
        ).toBe(true);
    });

    it("should respect the infer options that are passed to it", async () => {
        const someState = {
            list: [{}],
            text: "some string",
        };

        const doc = new LoroDoc();
        const mirror = new Mirror({
            doc,
            inferOptions: {
                defaultLoroText: true,
                defaultMovableList: true,
            },
        });

        mirror.setState(someState);
        await waitForSync();

        const state = doc.getDeepValueWithID();

        expect(isContainerOfType(state.list, "MovableList")).toBe(true);
        expect(isContainerOfType(state.text, "Text")).toBe(true);
    });

    it("should not override LoroDoc data even if initState is provided", async () => {
        const someState = {
            list: [{}],
            text: "some string",
        };

        const doc = new LoroDoc();
        doc.getText("text").insert(0, "hello");
        doc.getList("list").push(0);
        const _mirror = new Mirror({
            doc,
            schema: schema({
                list: schema.LoroList(schema.LoroMap({})),
                text: schema.LoroText(),
            }),
            initialState: someState,
        });

        await waitForSync();

        expect(doc.toJSON()).toStrictEqual({
            list: [0],
            text: "hello",
        });
    });

    it("reads each root list item once during construction", () => {
        const todosSchema = schema({
            todos: schema.LoroList(
                schema.LoroMap({
                    id: schema.String(),
                    text: schema.String(),
                }),
            ),
        });

        const todos = doc.getList("todos");
        const todo = todos.insertContainer(0, new LoroMap());
        todo.set("id", "1");
        todo.set("text", "already in doc");
        doc.commit();

        const getSpy = vi.spyOn(LoroList.prototype, "get");
        let mirror: Mirror<typeof todosSchema> | undefined;

        try {
            mirror = new Mirror({
                doc,
                schema: todosSchema,
                initialState: { todos: [] },
            });
            expect(mirror.getState().todos).toHaveLength(1);
            expect(mirror.getContainerIds()).toContain(todo.id);
            expect(getSpy).toHaveBeenCalledTimes(1);
        } finally {
            mirror?.dispose();
            getSpy.mockRestore();
        }
    });

    it("should not write into LoroDoc with initState", async () => {
        const someState = {
            list: [{}],
            text: "some string",
        };

        const doc = new LoroDoc();
        const mirror = new Mirror({
            doc,
            initialState: someState,
        });

        await waitForSync();
        expect(doc.toJSON()).toStrictEqual({
            list: [],
            text: "",
        });
        expect(doc.frontiers().length).toBe(0);
        expect(doc.toJSON()).toStrictEqual(mirror.getState());
    });

    it("throws when initialState contains a primitive at the root (no schema)", () => {
        const doc = new LoroDoc();
        expect(
            () =>
                new Mirror({
                    doc,
                    initialState: { version: 0, notes: [] } as any,
                }),
        ).toThrow(/initialState\["version"\].*root/i);
    });

    it("rejects root-level primitives at the type level", () => {
        // Type-only assertions; the function body is never executed.
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const _typeChecks = () => {
            const doc = new LoroDoc();
            // @ts-expect-error - bare number at root must be a TS error
            new Mirror({ doc, initialState: { version: 0 } });
            // @ts-expect-error - bare boolean at root must be a TS error
            new Mirror({ doc, initialState: { active: true } });
            // Allowed: containers (object/array/string), null, undefined
            new Mirror({
                doc: new LoroDoc(),
                initialState: {
                    list: [],
                    text: "hi",
                    map: { a: 1 },
                    absent: null,
                    also: undefined,
                },
            });
        };
        expect(_typeChecks).toBeDefined();
    });

    it("throws when initialState contains a primitive at the root (with schema)", () => {
        const doc = new LoroDoc();
        const badSchema = schema({
            // Bypass type-level constraint to simulate runtime misuse.
            version: schema.Number() as any,
            notes: schema.LoroList(schema.LoroMap({})),
        } as any);
        expect(
            () =>
                new Mirror({
                    doc,
                    schema: badSchema,
                    initialState: { version: 0, notes: [] } as any,
                }),
        ).toThrow(/initialState\["version"\].*root/i);
    });

    it("ignores null/undefined root values in initialState", () => {
        const doc = new LoroDoc();
        const mirror = new Mirror({
            doc,
            initialState: {
                missing: null,
                absent: undefined,
                notes: [],
            } as any,
        });
        expect(doc.toJSON()).toStrictEqual({ notes: [] });
        expect(mirror.getState()).toMatchObject({ notes: [] });
    });

    it("getContainerIds returns all registered container IDs for complex nested structures", async () => {
        const doc = new LoroDoc();

        const complexSchema = schema({
            profile: schema.LoroMap({
                name: schema.String(),
                settings: schema.LoroMap({
                    theme: schema.String(),
                    preferences: schema.LoroMap({
                        notifications: schema.Boolean(),
                    }),
                }),
            }),
            todos: schema.LoroList(
                schema.LoroMap({
                    id: schema.String(),
                    text: schema.String(),
                    completed: schema.Boolean(),
                }),
            ),
            tree: schema.LoroTree(
                schema.LoroMap({
                    title: schema.String(),
                    metadata: schema.LoroMap({
                        priority: schema.Number(),
                    }),
                }),
            ),
        });

        const mirror = new Mirror({
            doc,
            schema: complexSchema,
        });

        mirror.setState({
            profile: {
                name: "John",
                settings: {
                    theme: "dark",
                    preferences: {
                        notifications: true,
                    },
                },
            },
            todos: [
                { id: "1", text: "Task 1", completed: false },
                { id: "2", text: "Task 2", completed: true },
            ],
            tree: [
                {
                    id: "root",
                    data: {
                        title: "Root Node",
                        metadata: {
                            priority: 1,
                        },
                    },
                    children: [
                        {
                            id: "child1",
                            data: {
                                title: "Child 1",
                                metadata: {
                                    priority: 2,
                                },
                            },
                            children: [],
                        },
                    ],
                },
            ],
        });

        await waitForSync();

        const containerIds = mirror.getContainerIds();

        expect(containerIds.length).toBe(11);

        const uniqueIds = new Set(containerIds);
        expect(uniqueIds.size).toBe(containerIds.length);

        mirror.dispose();
    });
});
