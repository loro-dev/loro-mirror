import {
    getDefaultValue,
    isLoroMapSchema,
    type SchemaType,
} from "../schema/index.js";

/**
 * Defaults for the fields that `schema` promises and `map` does not have, or
 * undefined if there are none.
 *
 * The state has a value for every required field, while a doc may lack it: it
 * may be empty, or written by a peer with an older schema. Such defaults only
 * exist in the state. They are not written to the doc, where they could
 * overwrite what a peer sets concurrently.
 */
export function getMissingFields(
    map: Record<string, unknown>,
    schema: SchemaType | undefined,
): Record<string, unknown> | undefined {
    if (!isLoroMapSchema(schema)) return undefined;
    let missing: Record<string, unknown> | undefined;
    for (const key of Object.keys(schema.definition)) {
        if (Object.hasOwn(map, key) && map[key] !== undefined) continue;
        const value = getFieldDefault(schema, key);
        if (value !== undefined) (missing ??= {})[key] = value;
    }
    return missing;
}

/** What the state shows for `key` of a map that lacks it. */
export function getFieldDefault(
    schema: SchemaType | undefined,
    key: string,
): unknown {
    if (!isLoroMapSchema(schema)) return undefined;
    if (!Object.hasOwn(schema.definition, key)) return undefined;
    const field = schema.definition[key];
    // Ignore values only come from the application.
    return field.type === "ignore" ? undefined : getDefaultValue(field);
}
