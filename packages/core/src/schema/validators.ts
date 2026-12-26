/**
 * Validators for schema definitions
 */
import {
    AnySchemaType,
    BaseSchemaType,
    ContainerSchemaType,
    InferType,
    LoroListSchema,
    LoroMapSchema,
    LoroMovableListSchema,
    LoroTextSchemaType,
    LoroTreeSchema,
    RootFieldSchemaType,
    RootSchemaType,
    SchemaType,
} from "./types.js";
import { applyDecode, getTransform } from "../core/utils.js";
import {
    NO_PREVIOUS,
    validate,
    type ValidationOptions,
    type ValidationResult,
} from "./validation.js";

/**
 * Type guard for LoroMapSchema
 */
export function isLoroMapSchema<T extends Record<string, SchemaType>>(
    schema?: SchemaType,
): schema is LoroMapSchema<T> {
    return !!schema && (schema as BaseSchemaType).type === "loro-map";
}

/**
 * Type guard for LoroListSchema
 */
export function isLoroListSchema<T extends SchemaType>(
    schema?: SchemaType,
): schema is LoroListSchema<T> {
    return !!schema && (schema as BaseSchemaType).type === "loro-list";
}

export function isListLikeSchema<T extends SchemaType>(
    schema?: SchemaType,
): schema is LoroListSchema<T> | LoroMovableListSchema<T> {
    return isLoroListSchema(schema) || isLoroMovableListSchema(schema);
}

export function isLoroMovableListSchema<T extends SchemaType>(
    schema?: SchemaType,
): schema is LoroMovableListSchema<T> {
    return !!schema && (schema as BaseSchemaType).type === "loro-movable-list";
}

/**
 * Type guard for RootSchemaType
 */
export function isRootSchemaType<T extends Record<string, RootFieldSchemaType>>(
    schema?: SchemaType,
): schema is RootSchemaType<T> {
    return !!schema && (schema as BaseSchemaType).type === "schema";
}

/**
 * Whether a schema subtree contains any `Ignore` field. Recursive schemas are
 * tolerated (each schema object is visited once).
 */
export function schemaContainsIgnoreField(
    schema: SchemaType | undefined,
): boolean {
    const visited = new Set<SchemaType>();
    const walk = (s: SchemaType | undefined): boolean => {
        if (!s || visited.has(s)) return false;
        visited.add(s);
        if (s.type === "ignore") return true;
        switch (s.type) {
            case "schema":
            case "loro-map": {
                const record = s as {
                    definition: Record<string, SchemaType>;
                    catchallType?: SchemaType;
                };
                return (
                    Object.values(record.definition).some(walk) ||
                    walk(record.catchallType)
                );
            }
            case "loro-list":
            case "loro-movable-list":
                return walk(s.itemSchema);
            case "loro-tree":
                return walk(s.nodeSchema);
            default:
                return false;
        }
    };
    return walk(schema);
}

/**
 * Type guard for LoroTextSchemaType
 */
export function isLoroTextSchema(
    schema?: SchemaType,
): schema is LoroTextSchemaType {
    return !!schema && (schema as BaseSchemaType).type === "loro-text";
}

/**
 * Type guard for LoroTreeSchema
 */
export function isLoroTreeSchema<T extends Record<string, SchemaType>>(
    schema?: SchemaType,
): schema is LoroTreeSchema<T> {
    return !!schema && (schema as BaseSchemaType).type === "loro-tree";
}

/**
 * Type guard for AnySchemaType
 */
export function isAnySchema(schema?: SchemaType): schema is AnySchemaType {
    return !!schema && (schema as BaseSchemaType).type === "any";
}

/**
 * Check if a schema is for a Loro container
 */
export function isContainerSchema(
    schema?: SchemaType,
): schema is ContainerSchemaType {
    return (
        !!schema &&
        (schema.type === "loro-map" ||
            schema.type === "loro-list" ||
            schema.type === "loro-text" ||
            schema.type === "loro-movable-list" ||
            schema.type === "loro-tree")
    );
}

/**
 * Validate a value against a schema
 *
 * When `options.ignoreUnknownProperties` is true, the root schema check does
 * not reject properties missing from the schema definition — typically
 * written by peers on a newer schema version. (Nested map schemas never
 * reject undeclared properties.)
 */
export function validateSchema<S extends SchemaType>(
    schema: S,
    value: unknown,
    options?: ValidationOptions,
): ValidationResult {
    return validate(schema, value, NO_PREVIOUS, options);
}

/**
 * Get default value for a schema
 * Based on the schema type, it might return a plain value or a wrapped value
 */
export function getDefaultValue<S extends SchemaType>(
    schema: S,
): InferType<S> | undefined {
    // If a default value is provided in options, use it
    if ("defaultValue" in schema.options) {
        const { defaultValue } = schema.options;
        // A copy, since the caller may modify the result. Ignore values may be
        // anything, including cyclic, and are never modified.
        return (
            (schema as BaseSchemaType).type === "ignore"
                ? defaultValue
                : copyPlain(defaultValue)
        ) as InferType<S>;
    }

    // Otherwise, create a default based on the schema type
    const schemaType = (schema as BaseSchemaType).type;

    if (schemaType !== "schema" && schema.options.required === false) {
        return undefined;
    }

    switch (schemaType) {
        case "any": {
            // Only honor explicit defaultValue (handled above); otherwise undefined
            return undefined;
        }

        case "string": {
            if (getTransform(schema)) {
                return undefined;
            }
            return "" as InferType<S>;
        }

        case "number": {
            if (getTransform(schema)) {
                return undefined;
            }
            return 0 as InferType<S>;
        }

        case "boolean": {
            if (getTransform(schema)) {
                return undefined;
            }
            return false as InferType<S>;
        }

        case "loro-text": {
            return "" as InferType<S>;
        }

        case "loro-map": {
            if (isLoroMapSchema(schema)) {
                const result: Record<string, unknown> = {};
                for (const key in schema.definition) {
                    if (
                        Object.prototype.hasOwnProperty.call(
                            schema.definition,
                            key,
                        )
                    ) {
                        const value = getDefaultValue(schema.definition[key]);
                        if (value !== undefined) {
                            result[key] = value;
                        }
                    }
                }
                return result as InferType<S>;
            }
            return {} as InferType<S>;
        }

        case "loro-list":
        case "loro-movable-list":
        case "loro-tree":
            return [] as InferType<S>;

        case "schema": {
            if (isRootSchemaType(schema)) {
                const result: Record<string, unknown> = {};
                for (const key in schema.definition) {
                    if (
                        Object.prototype.hasOwnProperty.call(
                            schema.definition,
                            key,
                        )
                    ) {
                        const value = getDefaultValue(schema.definition[key]);
                        if (value !== undefined) {
                            result[key] = value;
                        }
                    }
                }
                return result as InferType<S>;
            }
            return {} as InferType<S>;
        }

        default:
            return undefined;
    }
}

/**
 * Creates a properly typed value based on the schema
 * This ensures consistency between schema types and runtime values
 */
export function createValueFromSchema<S extends SchemaType>(
    schema: S,
    value: unknown,
): InferType<S> {
    // For primitive types, handle wrapping consistently
    const schemaType = (schema as BaseSchemaType).type;

    if (
        schemaType === "string" ||
        schemaType === "number" ||
        schemaType === "boolean"
    ) {
        return applyDecode(schema, value) as InferType<S>;
    }

    // For complex types, pass through as is
    return value as InferType<S>;
}

/** Copy arrays and plain objects, without undefined fields. Everything else, such as a Date, is shared. */
function copyPlain(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(copyPlain);
    if (!value || Object.getPrototypeOf(value) !== Object.prototype) {
        return value;
    }
    return Object.fromEntries(
        Object.entries(value)
            .filter(([, item]) => item !== undefined)
            .map(([key, item]) => [key, copyPlain(item)]),
    );
}
