import type { ContainerID } from "loro-crdt";
import type { MapContent, Stored } from "./slot.js";
import type { TreeCreateStep, TreeStep } from "./tree-plan.js";

/**
 * A change of one container of the doc, as `diffState` finds and `writeChanges`
 * applies them. The order matters: a change may rely on those in front of it.
 */
export type Change = MapSet | MapDelete | ListChange | TextChange | TreeChange;

export type MapSet = {
    kind: "set";
    container: ContainerID;
    key: string;
    stored: Stored;
};

export type MapDelete = {
    kind: "delete";
    container: ContainerID;
    key: string;
};

/** The steps of a `ListPlan`, along with what to store. */
export type ListChange = {
    kind: "list";
    container: ContainerID;
    deletions: number[];
    moves: { from: number; to: number }[];
    insertions: { index: number; stored: Stored }[];
    /** Items to replace. Their indexes are those after everything else. */
    replacements: { index: number; stored: Stored }[];
};

export type TextChange = { kind: "text"; container: ContainerID; text: string };

export type TreeChange = {
    kind: "tree";
    container: ContainerID;
    steps: TreeStep[];
    /** The data of the nodes that are created. */
    newData: ReadonlyMap<TreeCreateStep, MapContent>;
};
