import { CID_KEY } from "../constants.js";
import { applyEncode, getOwn, getTransform, isObject } from "../core/utils.js";
import type { BaseSchemaType, LoroTreeSchema, SchemaType } from "./types.js";
import {
    isLoroListSchema,
    isLoroMapSchema,
    isLoroMovableListSchema,
    isLoroTreeSchema,
    isRootSchemaType,
} from "./validators.js";

export type ValidationResult = { valid: boolean; errors?: string[] };
export type ValidationOptions = { ignoreUnknownProperties?: boolean };

/** Passed as `previous` to validate all of a value. */
export const NO_PREVIOUS = Symbol("no previous value");

const VALID: ValidationResult = { valid: true };
const validatedSchemas = new WeakMap<object, WeakSet<object>>();

function isKnownToBeValid(schema: SchemaType, value: unknown): boolean {
    return (
        typeof value === "object" &&
        value !== null &&
        !!validatedSchemas.get(value)?.has(schema)
    );
}

function rememberAsValid(schema: SchemaType, value: unknown): void {
    if (typeof value !== "object" || value === null) return;
    const schemas = validatedSchemas.get(value) ?? new WeakSet<object>();
    validatedSchemas.set(value, schemas.add(schema));
}

/**
 * Validate `value`, skipping the parts it shares with `previous`. Those come
 * from the doc, where a peer may have written values that do not match the
 * schema. An edit is not to blame for them, and must not fail because of them.
 */
export function validate(
    schema: SchemaType,
    value: unknown,
    previous: unknown,
    options?: ValidationOptions,
): ValidationResult {
    if (previous !== NO_PREVIOUS && value === previous) return VALID;
    if (value === undefined || value === null) {
        return schema.options.required
            ? { valid: false, errors: ["Value is required"] }
            : VALID;
    }

    // The result depends on `options`, so bypass the schema-only validation
    // cache when tolerating unknown properties: a value cached as valid here
    // must not pass a later strict validation of the same object (and vice
    // versa).
    const useCache = !options?.ignoreUnknownProperties;
    if (useCache && isKnownToBeValid(schema, value)) return VALID;

    const errors: string[] = [];
    const check = (
        label: string,
        childSchema: SchemaType,
        child: unknown,
        previousChild: unknown,
    ) => {
        const result = validate(childSchema, child, previousChild);
        for (const error of result.errors ?? []) {
            errors.push(`${label}: ${error}`);
        }
    };
    const checkFields = (definition: Record<string, SchemaType>) => {
        const before = isObject(previous) ? previous : undefined;
        const isSameMap =
            before && before[CID_KEY] === (value as typeof before)[CID_KEY];
        for (const key of Object.keys(definition)) {
            const child = getOwn(value, key);
            // That another map lacks a field does not excuse this one.
            const isComparable = isSameMap || (before && child !== undefined);
            check(
                key,
                definition[key],
                child,
                isComparable ? getOwn(before, key) : NO_PREVIOUS,
            );
        }
    };

    const type = (schema as BaseSchemaType).type;
    switch (type) {
        case "any":
            // Accept what Loro can store. Nested values are checked on writing.
            if (
                !["string", "number", "boolean"].includes(typeof value) &&
                !Array.isArray(value) &&
                !isObject(value) &&
                !(value instanceof Uint8Array)
            ) {
                errors.push("Value must be JSON-like");
            }
            break;

        case "string":
        case "number":
        case "boolean":
            validateTransformablePrimitive(schema, value, type, errors);
            break;

        case "ignore":
            // Ignored fields are always valid
            break;

        case "loro-text":
            if (typeof value !== "string") {
                errors.push("Content must be a string");
            }
            break;

        case "loro-map":
            if (!isObject(value)) {
                errors.push("Value must be an object");
            } else if (isLoroMapSchema(schema)) {
                checkFields(schema.definition);
            }
            break;

        case "loro-movable-list":
        case "loro-list":
            if (!Array.isArray(value)) {
                errors.push("Value must be an array");
            } else if (
                isLoroListSchema(schema) ||
                isLoroMovableListSchema(schema)
            ) {
                const { itemSchema } = schema;
                const previousOf = matchPreviousItems(previous);
                value.forEach((item, i) => {
                    check(`Item ${i}`, itemSchema, item, previousOf(item, i));
                });
            }
            break;

        case "loro-tree":
            if (!Array.isArray(value)) {
                errors.push("Value must be an array of tree nodes");
            } else if (!isLoroTreeSchema(schema)) {
                errors.push("Invalid tree schema");
            } else {
                validateTree(schema, value, previous, errors);
            }
            break;

        case "schema":
            if (!isObject(value)) {
                errors.push("Value must be an object");
            } else if (isRootSchemaType(schema)) {
                checkFields(schema.definition);
                if (options?.ignoreUnknownProperties) break;
                for (const key of Object.keys(value)) {
                    if (!Object.hasOwn(schema.definition, key)) {
                        errors.push(`Unknown property: ${key}`);
                    }
                }
            }
            break;

        default:
            errors.push(`Unknown schema type: ${String(type)}`);
    }

    // Run custom validation if provided
    if (typeof schema.options.validate === "function") {
        try {
            const result = schema.options.validate(value);
            if (result !== true) {
                errors.push(
                    typeof result === "string"
                        ? result
                        : "Value failed custom validation",
                );
            }
        } catch (error) {
            errors.push(`Validation error: ${String(error)}`);
        }
    }

    if (errors.length > 0) return { valid: false, errors };
    // With a previous value, parts of this one may not have been checked.
    if (useCache && previous === NO_PREVIOUS) rememberAsValid(schema, value);
    return VALID;
}

/** Find what a list item was before: itself if it only moved. */
function matchPreviousItems(previous: unknown) {
    const items: unknown[] = Array.isArray(previous) ? previous : [];
    let known: Set<unknown> | undefined;
    let byId: Map<unknown, unknown> | undefined;
    return (item: unknown, index: number): unknown => {
        if (items.length === 0) return NO_PREVIOUS;
        if (index < items.length && items[index] === item) return item;
        known ??= new Set(items);
        if (known.has(item)) return item;
        const id = isObject(item) ? item[CID_KEY] : undefined;
        if (id === undefined) return NO_PREVIOUS;
        byId ??= new Map(
            items.map((old) => [isObject(old) ? old[CID_KEY] : undefined, old]),
        );
        return byId.has(id) ? byId.get(id) : NO_PREVIOUS;
    };
}

function validateTree(
    schema: LoroTreeSchema<Record<string, SchemaType>>,
    roots: unknown[],
    previous: unknown,
    errors: string[],
): void {
    let previousById: Map<unknown, Record<string, unknown>> | undefined;
    const previousOf = (id: unknown) => {
        if (!previousById) {
            const byId = (previousById = new Map());
            const collect = (nodes: unknown) => {
                if (!Array.isArray(nodes)) return;
                for (const node of nodes) {
                    if (!isObject(node)) continue;
                    byId.set(node.id, node);
                    collect(node.children);
                }
            };
            collect(previous);
        }
        return id ? previousById.get(id) : undefined;
    };
    const visit = (node: unknown, path: string) => {
        if (!isObject(node)) {
            errors.push(`${path}: Node must be an object`);
            return;
        }
        const before = previousOf(node.id);
        if (node === before) return;
        if (node.id != null && typeof node.id !== "string") {
            errors.push(`${path}: id must be a string if provided`);
        }

        //TODO: validate valid TreeID
        const { errors: dataErrors = [] } = validate(
            schema.nodeSchema,
            node.data,
            before ? before.data : NO_PREVIOUS,
        );
        errors.push(...dataErrors.map((error) => `${path}.data: ${error}`));
        if (!Array.isArray(node.children)) {
            errors.push(`${path}: children must be an array`);
            return;
        }
        node.children.forEach((child, i) => {
            visit(child, `${path}.children[${i}]`);
        });
    };
    roots.forEach((node, i) => {
        visit(node, `node[${i}]`);
    });
}

function validateTransformablePrimitive<S extends SchemaType>(
    schema: S,
    value: {},
    expectedType: "string" | "number" | "boolean",
    errors: string[],
) {
    const transform = getTransform(schema);

    if (transform) {
        // Call transform's validate if present
        if (transform.validate) {
            try {
                // Value is known to be non-null/undefined at this point
                const result = transform.validate(value);
                if (result !== true) {
                    errors.push(
                        typeof result === "string"
                            ? result
                            : "Transform validation failed",
                    );
                }
            } catch (error) {
                errors.push(`Transform validation error: ${String(error)}`);
            }
        }

        // Optionally check encoded type
        if (transform.validateEncodedType) {
            try {
                const encoded = applyEncode(schema, value);
                if (typeof encoded !== expectedType) {
                    errors.push(
                        `Transform encode must return a ${expectedType}, got ${typeof encoded}`,
                    );
                }
            } catch (error) {
                errors.push(
                    `Transform encode validation error: ${String(error)}`,
                );
            }
        }
    } else {
        // No transform - check value is the expected primitive type
        if (typeof value !== expectedType) {
            errors.push(`Value must be a ${expectedType}`);
        }
    }
}
