import { describe, expect, test } from "vitest";
import { firstChangedLine } from "../src/features/detail/diff.ts";
import type { Platform } from "../src/lib/backend.ts";
import { EDITORS, editorOf, findEditors, splitCommand } from "../src/lib/editors.ts";
import { loadSettings } from "../src/lib/settings.ts";

/** A computer that has these programs. */
const computer = (platform: Platform, ...programs: string[]) => ({
  platform,
  findPrograms: async (groups: readonly (readonly string[])[]) =>
    groups.map((places) => places.find((place) => programs.includes(place)) ?? null),
});

describe("the editors that Trama knows", () => {
  test("each one gets the file and the line", () => {
    for (const { name, args, places } of EDITORS) {
      expect(args.join(" "), name).toContain("{file}");
      expect(args.join(" "), name).toContain("{line}");
      expect(Object.values(places).flat().length, name).toBeGreaterThan(0);
    }
  });

  test("a place is a name or a full path, and a program of Windows is never a script", () => {
    for (const { name, places } of EDITORS) {
      for (const place of places.windows ?? []) {
        expect(place, name).toMatch(/^%(LOCALAPPDATA|ProgramFiles|ProgramFiles\(x86\))%\/.+\.exe$/);
      }
      for (const place of [...(places.macos ?? []), ...(places.linux ?? [])]) {
        expect(place, name).toMatch(/^(?:[\w-]+|~?\/.+)$/);
      }
    }
  });

  test("only the ones on the computer are offered", async () => {
    const code = "%LOCALAPPDATA%/Programs/Microsoft VS Code/Code.exe";
    const notepad = "%ProgramFiles%/Notepad++/notepad++.exe";
    expect(await findEditors(computer("windows", code, notepad, "code", "kate"))).toEqual([
      {
        name: "Visual Studio Code",
        program: code,
        args: ["--goto", "{file}:{line}"],
        command: null,
      },
      { name: "Notepad++", program: notepad, args: ["-n{line}", "{file}"], command: null },
    ]);
    expect(await findEditors(computer("linux"))).toEqual([]);
  });
});

describe("a command that the user types", () => {
  test("is split like a shell does it, and nothing in it is run", () => {
    expect(splitCommand("mate --line {line} {file}")).toEqual([
      "mate",
      "--line",
      "{line}",
      "{file}",
    ]);
    expect(
      splitCommand(String.raw`"C:\Program Files\My Editor\ed.exe" -g "{file}:{line}"`),
    ).toEqual([String.raw`C:\Program Files\My Editor\ed.exe`, "-g", "{file}:{line}"]);
    expect(splitCommand(`  '/opt/my editor/ed' --title="a b" $(touch x) `)).toEqual([
      "/opt/my editor/ed",
      "--title=a b",
      "$(touch",
      "x)",
    ]);
    expect(splitCommand("")).toEqual([]);
    expect(() => splitCommand('"/opt/my editor')).toThrow("not closed");
  });

  test("gets the file at the end when it does not say where", async () => {
    const linux = computer("linux", "mate", "/opt/ed/ed");
    expect(await editorOf(" mate -l {line} ", linux)).toEqual({
      name: "mate",
      program: "mate",
      args: ["-l", "{line}", "{file}"],
      command: "mate -l {line}",
    });
    expect((await editorOf("/opt/ed/ed {file} -w", linux)).args).toEqual(["{file}", "-w"]);
  });

  test("says what is wrong", async () => {
    await expect(editorOf(" ", computer("linux"))).rejects.toThrow("Type the command");
    await expect(editorOf("vjm", computer("linux"))).rejects.toThrow(
      /find the program vjm\..*path\.$/,
    );
    await expect(editorOf("ed.cmd", computer("windows"))).rejects.toThrow("has to end in .exe");
  });
});

test.each([
  ["an added line", "@@ -3,3 +3,4 @@\n a\n b\n+c\n d", 5],
  ["a changed line", "@@ -3,3 +3,3 @@\n a\n-b\n+c\n d", 4],
  ["a removed line, where the next one is now", "@@ -3,3 +3,2 @@\n a\n-b\n d", 4],
  ["a new file", "@@ -0,0 +1,2 @@\n+a\n+b", 1],
  ["a file that is empty now", "@@ -1,2 +0,0 @@\n-a\n-b", 1],
  ["only the first of two parts", "@@ -1,2 +1,2 @@\n-a\n+b\n c\n@@ -9 +9 @@\n-x\n+y", 1],
  ["nothing", "", 1],
])("the first changed line: %s", (_, patch, line) => {
  expect(firstChangedLine(patch)).toBe(line);
});

test("a damaged editor is asked for again, and the rest of the settings stays", () => {
  const saved = { projects: ["/a"], drafts: { "/a": "text" }, editor: { name: "x", program: 1 } };
  const storage = { getItem: () => JSON.stringify(saved), setItem: () => {} };
  expect(loadSettings(storage)).toMatchObject({
    projects: ["/a"],
    drafts: { "/a": "text" },
    editor: null,
  });
});
