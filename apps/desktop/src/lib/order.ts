/** By id: they are ULIDs. The number of an imported prompt says nothing about its age. */
export function newestFirst<T extends { id: string }>(prompts: readonly T[]): T[] {
  return [...prompts].sort((a, b) => (a.id < b.id ? 1 : -1));
}
