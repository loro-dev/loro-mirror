import { describe, expect, it } from "vitest";
import { type ListPlan, planList } from "../src/core/list-plan.js";

/** Every list of up to `length` items out of these. */
function allLists(items: string[], length: number): string[][] {
    if (length === 0) return [[]];
    const shorter = allLists(items, length - 1);
    const longest = shorter.filter((list) => list.length === length - 1);
    return [
        ...shorter,
        ...longest.flatMap((list) => items.map((item) => [...list, item])),
    ];
}

function apply(plan: ListPlan, oldItems: unknown[], newItems: unknown[]) {
    const list = [...oldItems];
    for (const index of plan.deletions) list.splice(index, 1);
    for (const { from, to } of plan.moves) {
        list.splice(to, 0, ...list.splice(from, 1));
    }
    for (const index of plan.insertions) list.splice(index, 0, newItems[index]);
    for (const { oldIndex, newIndex } of plan.updates) {
        // What is updated must have been put in its place by the steps before.
        expect(list[newIndex]).toBe(oldItems[oldIndex]);
        list[newIndex] = newItems[newIndex];
    }
    return list;
}

describe("planList", () => {
    const lists = allLists(["a", "b", "c"], 4);
    const selectors = {
        "no idSelector": undefined,
        "an idSelector": (item: unknown) => item as string,
        "ids that may be missing": (item: unknown) =>
            item === "a" ? undefined : (item as string),
    };
    for (const [name, idSelector] of Object.entries(selectors)) {
        it.each([true, false])(
            `turns any list into any other, with ${name} (canMove: %s)`,
            (canMove) => {
                for (const oldItems of lists) {
                    for (const newItems of lists) {
                        const plan = planList(oldItems, newItems, {
                            canMove,
                            idSelector,
                        });
                        expect(apply(plan, oldItems, newItems)).toEqual(
                            newItems,
                        );
                        if (!canMove) expect(plan.moves).toEqual([]);
                    }
                }
            },
        );
    }

    it("moves as few items as possible", () => {
        const plan = (newItems: string) =>
            planList(Array.from("abcdef"), Array.from(newItems), {
                canMove: true,
            });
        expect(plan("fabcde")).toMatchObject({ moves: [{ from: 5, to: 0 }] });
        expect(plan("bcdefa")).toMatchObject({ moves: [{ from: 0, to: 5 }] });
        expect(plan("fbcdea").moves).toHaveLength(2);
        expect(plan("abXdef")).toEqual({
            deletions: [],
            moves: [],
            insertions: [],
            updates: [{ oldIndex: 2, newIndex: 2 }],
        });
    });

    it("prefers the container over the id", () => {
        const [first, second] = ["1@1", "2@1"].map((id) => ({
            id: "same",
            $cid: `cid:${id}:Map`,
        }));
        const plan = planList([first, second], [{ ...second }], {
            canMove: false,
            idSelector: (item) => (item as { id: string }).id,
        });
        expect(plan).toEqual({
            deletions: [0],
            moves: [],
            insertions: [],
            updates: [{ oldIndex: 1, newIndex: 0 }],
        });
    });
});
