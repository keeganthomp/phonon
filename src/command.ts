export const isMap = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
export const within = (
  value: unknown,
  min: number,
  max: number,
): value is number => typeof value === "number" && value >= min && value <= max;
export const isIndex = (value: unknown, count: number): value is number =>
  Number.isInteger(value) && within(value, 0, count - 1);
export function invalid(): never {
  throw Error("The model mixed up the controls. No changes applied.");
}
