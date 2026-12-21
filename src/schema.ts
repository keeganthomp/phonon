// Keep every provider on the same subset of JSON Schema.
export const object = (
  properties: Record<string, unknown>,
  ...required: string[]
) => ({
  type: "object",
  properties,
  additionalProperties: false,
  ...(required.length && { required }),
});
export const range = (minimum: number, maximum: number, type = "number") => ({
  type,
  minimum,
  maximum,
});
export const choice = (values: readonly number[]) => ({
  type: "integer",
  enum: values,
});
