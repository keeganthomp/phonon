export const isMap = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
export function invalid(): never {
  throw Error("The model mixed up the controls. No changes applied.");
}
