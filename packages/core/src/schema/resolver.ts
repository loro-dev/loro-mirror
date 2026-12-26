import {
    LoroMapSchema,
    LoroMapSchemaWithCatchall,
    RootFieldSchemaType,
    RootSchemaType,
    SchemaType,
} from "./types.js";

type RootSchemaRecord = RootSchemaType<Record<string, RootFieldSchemaType>>;
type MapSchemaRecord = LoroMapSchema<Record<string, SchemaType>>;
type MapSchemaWithCatchallRecord = LoroMapSchemaWithCatchall<
    Record<string, SchemaType>,
    SchemaType
>;
type MapLikeSchema =
    | RootSchemaRecord
    | MapSchemaRecord
    | MapSchemaWithCatchallRecord;

function getMapFieldSchema(
    schema: MapLikeSchema,
    key: string,
): SchemaType | undefined {
    if (Object.hasOwn(schema.definition, key)) {
        return schema.definition[key];
    }

    if (schema.type === "loro-map" && "catchallType" in schema) {
        return schema.catchallType;
    }

    return undefined;
}

/**
 * The schema of what a container has at `childKey`: a field of a map, any item of a
 * list, or the data of any node of a tree.
 */
export function getChildSchema(
    schema: SchemaType | undefined,
    childKey?: string | number,
): SchemaType | undefined {
    if (!schema) return undefined;

    switch (schema.type) {
        case "schema":
        case "loro-map":
            return childKey === undefined
                ? undefined
                : getMapFieldSchema(schema, String(childKey));
        case "loro-list":
        case "loro-movable-list":
            return schema.itemSchema;
        case "loro-tree":
            return schema.nodeSchema;
        default:
            return undefined;
    }
}
