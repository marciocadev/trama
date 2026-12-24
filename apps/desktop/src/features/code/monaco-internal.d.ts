/**
 * Two modules of Monaco that its public API does not have. The version is pinned in `package.json`,
 * and `test/monaco.test.ts` runs them.
 */

declare module "monaco-editor/editor/common/languages.js" {
  type State = { readonly state: unique symbol };
  type Support = {
    getInitialState(): State;
    tokenize(
      line: string,
      hasEOL: boolean,
      state: State,
    ): { tokens: { offset: number; type: string }[]; endState: State };
    /** Whether the languages that were found inside this one are loaded, such as CSS in HTML. */
    getLoadStatus?(): { loaded: true } | { loaded: false; promise: Promise<void> };
  };
  export const TokenizationRegistry: {
    /** Loads the language. Null when it has no colours. */
    getOrCreate(languageId: string): Promise<Support | null>;
  };
}

declare module "monaco-editor/editor/standalone/browser/standaloneServices.js" {
  export const StandaloneServices: { initialize(overrides: Record<string, unknown>): unknown };
}
