/** The colours of the code, for the Code tab and for the diffs. */

/** The tokens of `tokens.css` that code uses, without the `--`. */
export type CodeColour =
  "ink-2" | "ink-3" | "asked" | "inferred" | "constraint" | "running" | "done" | "alert";

export type CodeStyle = { colour: CodeColour | null; font: "italic" | "bold" | null };

const plain = (colour: CodeColour): CodeStyle => ({ colour, font: null });

/** By the names that Monaco gives to the parts of a line. The longest name that fits is the one. */
export const STYLES: Readonly<Record<string, CodeStyle>> = {
  comment: { colour: "ink-3", font: "italic" },
  keyword: plain("asked"),
  tag: plain("asked"),
  string: plain("done"),
  "attribute.value": plain("done"),
  "attribute.value.number": plain("inferred"),
  "attribute.value.unit": plain("inferred"),
  "attribute.value.hex": plain("inferred"),
  number: plain("inferred"),
  constant: plain("inferred"),
  regexp: plain("inferred"),
  type: plain("running"),
  "attribute.name": plain("running"),
  key: plain("running"),
  "string.key": plain("running"),
  variable: plain("running"),
  predefined: plain("running"),
  delimiter: plain("ink-2"),
  annotation: plain("constraint"),
  metatag: plain("constraint"),
  invalid: plain("alert"),
  emphasis: { colour: null, font: "italic" },
  strong: { colour: null, font: "bold" },
};

/** The style of a token such as `keyword.flow.ts`. Null when it looks like the text around it. */
export function styleOf(token: string): CodeStyle | null {
  for (let name = token; name !== ""; name = name.slice(0, Math.max(name.lastIndexOf("."), 0))) {
    if (Object.hasOwn(STYLES, name)) return STYLES[name] ?? null;
  }
  return null;
}
