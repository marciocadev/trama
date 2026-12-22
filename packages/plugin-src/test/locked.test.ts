/** Apart from the other hook tests because it has to wait for the lock. */
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { createProject } from "../../core/test/project.ts";
import { before, write } from "./hook.ts";

test("a database that stays locked denies the edit well before the hook times out", async () => {
  const { root, work } = createProject();
  work();
  const other = new DatabaseSync(join(root, ".trama/local/trama.db"));
  other.exec("BEGIN IMMEDIATE");
  const startedAt = Date.now();
  expect(await before(root, write(root, "a.txt"))).toBe("deny");
  // The hook has 15 s, and an edit goes through when it runs out of time.
  expect(Date.now() - startedAt).toBeLessThan(12_000);
  other.close();
});
