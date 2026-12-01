import * as Schema from "effect/Schema";

/** What a row's JSON column failed to decode with (`rowJson`). */
export class RowUnreadable extends Error {}

/** A JSON column of a row, read and written by its shape. The shapes are
 * part of the store's format as its tables are. Until the first release
 * under this kit, a changed format refuses existing data without converting it. */
export const rowJson = <S extends Schema.Codec<unknown, unknown>>(shape: S) => {
  const codec = Schema.fromJsonString(shape);
  const decode = Schema.decodeUnknownSync(codec, { onExcessProperty: "error" });
  return {
    encode: Schema.encodeSync(codec),
    decode: (text: string): S["Type"] => {
      try {
        return decode(text);
      } catch (cause) {
        throw new RowUnreadable("A row of Code's records didn't decode", { cause });
      }
    },
  };
};
