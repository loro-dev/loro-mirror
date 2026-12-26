/** Whether an entry of `doc.getDeepValueWithID()` is a container of this type. */
export function isContainerOfType(value: unknown, type: string): boolean {
    const cid = (value as { cid?: unknown } | undefined)?.cid;
    return typeof cid === "string" && cid.endsWith(type);
}
