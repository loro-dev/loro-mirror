import type { LoroDoc, LoroEventBatch } from "loro-crdt";

type Version = ReturnType<LoroDoc["frontiers"]>;
type CommitOptions = Parameters<LoroDoc["commit"]>[0];

/** What a {@link DocReplica} needs to know about the state it maintains. */
export interface DocReplicaHost<T> {
    /** Derive the state from the doc, or return undefined if it is unchanged. */
    read(previous: T): T | undefined;
    /** Apply an event's delta, or return undefined if it is irrelevant. */
    applyEvent(previous: T, event: LoroEventBatch): T | undefined;
    /** The state was replaced. Runs mid-operation: must not call user code. */
    onChange(state: T): void;
    /** Changes made by others are in the state. May call user code. */
    onExternalChange(): void;
}

/** The only way to write to the doc. Obtained from {@link DocReplica.transact}. */
export interface DocTransaction<T> {
    /**
     * Run `edit` and commit the operations it adds to the doc. `edit` may
     * return the state those operations lead to; otherwise it is derived from
     * the commit.
     *
     * Throws without running `edit` if others changed the state since the
     * transaction started, since the edit would be based on outdated state.
     *
     * If `edit` throws, the operations it already added are undone before the
     * error is rethrown.
     */
    write(edit: () => T | void, options?: CommitOptions): void;
}

/**
 * State derived from a LoroDoc that other code also edits.
 *
 * Invariants, for anyone changing this class:
 *
 * 1. `state` and `version` describe the same doc content. Replace them
 *    together, through `advance`.
 * 2. Whether an event is already included is decided by comparing versions,
 *    never by whether we are writing. A commit can deliver other parties'
 *    events, and our own event can arrive long after the commit returned.
 * 3. `commit()` returning does not mean its event was delivered. Loro queues
 *    events committed from inside a listener. Use `catchUp` to be sure.
 * 4. Never commit an empty transaction: that discards metadata the user set
 *    with `doc.setNextCommitOptions()`.
 * 5. An edit that throws must not leave operations behind: the next commit, by
 *    whoever, would publish them.
 */
export class DocReplica<T> {
    /** `doc.frontiers()`, which also covers uncommitted operations. */
    private version: Version;
    /**
     * `state` includes part of a transaction that is still open. That
     * transaction's event must not be applied as a delta on top.
     */
    private midTransaction: boolean;
    private writing = false;
    /** Version our own write leads to, while it is being committed. */
    private ownVersion?: Version;
    private externalChanges = 0;
    private announcedChanges = 0;
    /** Nesting level of `view`; announcements wait until it is 0. */
    private depth = 0;
    private readonly unsubscribe: () => void;

    /** `current` must match what the doc contains right now. */
    constructor(
        private readonly doc: LoroDoc,
        private current: T,
        private readonly host: DocReplicaHost<T>,
    ) {
        this.version = doc.frontiers();
        this.midTransaction = doc.getPendingTxnLength() > 0;
        this.unsubscribe = doc.subscribe((event) => {
            this.absorb(event);
            this.announce();
        });
    }

    get state(): T {
        return this.current;
    }

    /** Whether a {@link DocTransaction.write} is in progress. */
    get isWriting(): boolean {
        return this.writing;
    }

    /**
     * Run `body` with `state` matching the doc, including uncommitted
     * operations, which stay uncommitted. External changes are announced when
     * it ends, also when it throws.
     */
    view<R>(body: () => R): R {
        this.depth += 1;
        try {
            this.catchUp();
            return body();
        } finally {
            this.depth -= 1;
            this.announce();
        }
    }

    /** Like {@link view}, for operations that may write to the doc. */
    transact<R>(body: (tx: DocTransaction<T>) => R): R {
        // Give pending operations a commit and an announcement of their own.
        // Only once: listeners may respond with more uncommitted edits every
        // time. view() includes those without committing them.
        this.commit();
        return this.view(() => {
            const start = this.externalChanges;
            return body({
                write: (edit, options) => {
                    this.catchUp();
                    if (this.externalChanges !== start) {
                        throw new Error(
                            "LoroDoc was modified while the new state was being computed. " +
                                "Edit the doc before or after setState, not inside the updater.",
                        );
                    }
                    this.write(edit, options);
                },
            });
        });
    }

    dispose(): void {
        this.unsubscribe();
    }

    private write(edit: () => T | void, options?: CommitOptions) {
        const { writing, ownVersion } = this;
        const start = this.doc.frontiers();
        this.writing = true;
        try {
            let result: T | void;
            try {
                result = edit();
            } catch (error) {
                this.undoSince(start);
                throw error;
            }
            this.ownVersion = this.doc.frontiers();
            if (result !== undefined) this.advance(result);
            this.commit(options);
            // Our event may still be queued (invariant 3), and listeners may
            // have left uncommitted edits.
            this.catchUp();
        } finally {
            this.writing = writing;
            this.ownVersion = ownVersion;
        }
    }

    /**
     * Undo our own operations since `start`. Loro cannot drop operations, so
     * this commits them and then their inverse.
     */
    private undoSince(start: Version) {
        const failed = this.doc.frontiers();
        if (sameVersion(failed, start)) return;
        const before = this.current;
        this.ownVersion = failed;
        this.commit();
        const { doc } = this;
        // Not `revertTo(start)`: that would also revert what listeners of the
        // commit added.
        if (sameVersion(doc.frontiers(), failed)) {
            doc.applyDiff(doc.diff(failed, start));
            this.ownVersion = doc.frontiers();
            this.commit();
        } else {
            // The inverse only fits `failed`, so make it there and let Loro merge
            // it with what listeners added.
            this.commit();
            const fork = doc.forkAt(failed);
            const inverse = fork.diff(failed, start);
            dropMapUpdates(inverse, doc.diff(failed, doc.frontiers()));
            fork.applyDiff(inverse);
            fork.commit();
            doc.import(fork.export({ mode: "update", from: doc.version() }));
        }
        this.catchUp();
        // The contents are as before, so go back to the same objects.
        this.advance(this.host.read(before) ?? before);
    }

    private commit(options?: CommitOptions) {
        if (this.doc.getPendingTxnLength() > 0) this.doc.commit(options);
    }

    private catchUp() {
        if (!sameVersion(this.version, this.doc.frontiers())) {
            this.advance(this.host.read(this.current));
        }
    }

    private absorb(event: LoroEventBatch) {
        if (sameVersion(event.to, this.version)) {
            this.midTransaction = false;
            return;
        }
        // A delta must start at our version. It must also end at the doc's:
        // containers it inserts are read from the doc as it is now, so if the
        // doc is ahead, the next event would apply their contents again.
        const isNextDelta =
            !this.midTransaction &&
            sameVersion(event.from, this.version) &&
            sameVersion(event.to, this.doc.frontiers());
        if (!isNextDelta) {
            this.catchUp();
            return;
        }
        this.advance(this.host.applyEvent(this.current, event));
    }

    /** Move to the doc's current version; undefined keeps the state. */
    private advance(next: T | undefined) {
        this.version = this.doc.frontiers();
        this.midTransaction = this.doc.getPendingTxnLength() > 0;
        if (next === undefined) return;
        this.current = next;
        if (!this.ownVersion || !sameVersion(this.version, this.ownVersion)) {
            this.externalChanges += 1;
        }
        this.host.onChange(next);
    }

    private announce() {
        if (this.depth > 0 || this.announcedChanges === this.externalChanges) {
            return;
        }
        this.announcedChanges = this.externalChanges;
        this.host.onExternalChange();
    }
}

type DocDiff = ReturnType<LoroDoc["diff"]>;

/** Drop the map fields from `diff` that `newer` sets, too, so that it wins. */
function dropMapUpdates(diff: DocDiff, newer: DocDiff) {
    const newerById = new Map(newer);
    for (const [id, change] of diff) {
        const other = newerById.get(id);
        if (change.type !== "map" || other?.type !== "map") continue;
        for (const key of Object.keys(other.updated)) {
            delete change.updated[key];
        }
    }
}

function sameVersion(a: Version, b: Version): boolean {
    return (
        a.length === b.length &&
        a.every((x) =>
            b.some((y) => x.peer === y.peer && x.counter === y.counter),
        )
    );
}
