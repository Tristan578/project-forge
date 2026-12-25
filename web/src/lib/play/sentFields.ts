/**
 * Lists of the fields that a visitor of a published game may get. A field that is added to a type
 * fails the type check until someone decides about it in its list.
 */
export type Fields = Record<string, unknown>;
/** Returns what to send of a value, or `undefined` for nothing. */
export type Rule = (value: unknown) => unknown;
/** Every field of `T` with what is sent of it. `null` is a field that stays here. */
export type Rules<T> = Record<keyof T, Rule | null>;
export type KeysOfUnion<T> = T extends unknown ? keyof T : never;

export const isRecord = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);

export const fields = (rules: Record<string, Rule | null>): Rule => (value) => (isRecord(value)
  ? Object.fromEntries(Object.entries(rules).flatMap(([name, rule]) => {
    const sent = rule && Object.hasOwn(value, name) ? rule(value[name]) : undefined;
    return sent === undefined ? [] : [[name, sent]];
  })) : null);
export const list = (rule: Rule): Rule => (value) => (Array.isArray(value) ? value.map(rule).filter((item) => item !== undefined && item !== null) : undefined);
