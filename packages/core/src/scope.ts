import picomatch from "picomatch";
import { RuleError } from "./model.ts";

const ABSOLUTE = /^([\\/]|[a-z]:)/i;

/** A step without a scope covers the whole project. Absolute paths are outside the project. */
export function isInScope(scope: readonly string[], path: string): boolean {
  if (ABSOLUTE.test(path)) return false;
  return scope.length === 0 || matches(path, scope);
}

export function matches(path: string, globs: readonly string[]): boolean {
  return globs.some((glob) => {
    const pattern = glob.replace(/^\.\//, "").replace(/\/+$/, "");
    // A plain folder name covers what is inside it.
    return picomatch.isMatch(path, [pattern, `${pattern}/**`], { dot: true });
  });
}

export function checkScope(ref: string, scope: readonly string[]): void {
  for (const glob of scope) {
    // A negated glob matches everything else, which would widen the scope instead of limiting it.
    if (glob.startsWith("!")) {
      throw new RuleError(
        `Step "${ref}" has the negated glob "${glob}" in its scope. List only the files it may change.`,
      );
    }
    if (ABSOLUTE.test(glob) || glob.split(/[\\/]/).includes("..")) {
      throw new RuleError(
        `Step "${ref}" has "${glob}" in its scope. Use globs relative to the project folder.`,
      );
    }
  }
}
