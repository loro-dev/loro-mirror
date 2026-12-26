import type { LoroDoc, LoroEventBatch } from "loro-crdt";

export type DocVersion = ReturnType<LoroDoc["frontiers"]>;

/**
 * State derived from a LoroDoc, together with the exact doc version it
 * reflects. The two are one immutable value so that neither can be replaced
 * without the other.
 *
 * The version is what makes echo handling safe: an event is skipped because
 * the state already contains it, never because of when it happened to arrive.
 */
export interface DocProjection<T> {
    readonly state: T;
    /** `doc.frontiers()`, which also covers operations not yet committed. */
    readonly version: DocVersion;
    /**
     * The state was read in the middle of a transaction. The event for that
     * transaction covers operations on both sides of `version`, so its delta
     * must not be applied on top.
     */
    readonly midTransaction: boolean;
}

declare const synchronized: unique symbol;

/**
 * A projection that was checked against the doc's current version, including
 * uncommitted operations. Only Mirror's synchronization step produces one, and
 * every write path requires one, so writing from a state that was not
 * synchronized first does not type-check. The type cannot expire: code that
 * runs user callbacks in between has to synchronize again.
 */
export type SynchronizedProjection<T> = DocProjection<T> & {
    readonly [synchronized]: true;
};

export function sameVersion(a: DocVersion, b: DocVersion): boolean {
    return (
        a.length === b.length &&
        a.every((x) =>
            b.some((y) => x.peer === y.peer && x.counter === y.counter),
        )
    );
}

/**
 * How to bring a projection up to date with a delivered event.
 *
 * - `reflected`: the projection already contains it (e.g. Mirror's own write).
 * - `delta`: the event leads exactly from the projection to the current doc.
 * - `snapshot`: anything else. Loro queues events committed from inside a
 *   listener, so the doc can be ahead of the event; a delta resolves inserted
 *   containers against the current doc and would then double-apply.
 */
export function planCatchUp(
    projection: DocProjection<unknown>,
    event: Pick<LoroEventBatch, "from" | "to">,
    docVersion: DocVersion,
): "reflected" | "delta" | "snapshot" {
    const { version, midTransaction } = projection;
    if (sameVersion(event.to, version) || sameVersion(docVersion, version)) {
        return "reflected";
    }
    return !midTransaction &&
        sameVersion(event.from, version) &&
        sameVersion(event.to, docVersion)
        ? "delta"
        : "snapshot";
}
