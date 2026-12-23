/** The editors that Trama knows, and how each one opens a file at a line. */
import { z } from "zod";
import type { Backend, Platform } from "./backend.ts";

export const Editor = z.object({
  name: z.string(),
  program: z.string(),
  /** `{file}` is the path of the file and `{line}` the line. */
  args: z.array(z.string()),
  /** What the user typed, when it is not one of the editors below. */
  command: z.string().nullable(),
});
export type Editor = z.infer<typeof Editor>;

type Known = {
  name: string;
  args: string[];
  /** Names in the `PATH`, or paths with `/`. The first one that exists counts. See `editor.rs`. */
  places: Partial<Record<Platform, string[]>>;
};

/** https://code.visualstudio.com/docs/configure/command-line. The others are made from it. */
function likeCode(name: string, command: string, windows: string, app: string): Known {
  const inside = `${app}.app/Contents/Resources/app/bin/${command}`;
  return {
    name,
    args: ["--goto", "{file}:{line}"],
    places: {
      windows: [`%LOCALAPPDATA%/Programs/${windows}`, `%ProgramFiles%/${windows}`],
      macos: [command, `/Applications/${inside}`, `~/Applications/${inside}`],
      linux: [command],
    },
  };
}

/** https://www.jetbrains.com/help/idea/opening-files-from-command-line.html */
function jetBrains(name: string, command: string, ...others: string[]): Known {
  return {
    name,
    args: ["--line", "{line}", "{file}"],
    places: {
      windows: [
        `%LOCALAPPDATA%/Programs/*/bin/${command}64.exe`,
        `%ProgramFiles%/JetBrains/*/bin/${command}64.exe`,
      ],
      macos: [command, `~/Library/Application Support/JetBrains/Toolbox/scripts/${command}`],
      linux: [command, `~/.local/share/JetBrains/Toolbox/scripts/${command}`, ...others],
    },
  };
}

export const EDITORS: readonly Known[] = [
  likeCode("Visual Studio Code", "code", "Microsoft VS Code/Code.exe", "Visual Studio Code"),
  likeCode(
    "Visual Studio Code Insiders",
    "code-insiders",
    "Microsoft VS Code Insiders/Code - Insiders.exe",
    "Visual Studio Code - Insiders",
  ),
  likeCode("VSCodium", "codium", "VSCodium/VSCodium.exe", "VSCodium"),
  likeCode("Cursor", "cursor", "cursor/Cursor.exe", "Cursor"),
  likeCode("Windsurf", "windsurf", "Windsurf/Windsurf.exe", "Windsurf"),
  {
    // https://zed.dev/docs/reference/cli. On Linux, `zed` may also be a part of ZFS.
    name: "Zed",
    args: ["{file}:{line}"],
    places: {
      windows: ["%LOCALAPPDATA%/Programs/Zed/bin/zed.exe"],
      macos: ["zed", "/Applications/Zed.app/Contents/MacOS/cli"],
      linux: ["~/.local/bin/zed", "zeditor"],
    },
  },
  {
    // https://www.sublimetext.com/docs/command_line.html
    name: "Sublime Text",
    args: ["{file}:{line}"],
    places: {
      windows: ["%ProgramFiles%/Sublime Text/subl.exe"],
      macos: ["subl", "/Applications/Sublime Text.app/Contents/SharedSupport/bin/subl"],
      linux: ["subl"],
    },
  },
  jetBrains(
    "IntelliJ IDEA",
    "idea",
    "intellij-idea",
    "intellij-idea-ultimate",
    "intellij-idea-community",
  ),
  jetBrains("WebStorm", "webstorm"),
  jetBrains("PyCharm", "pycharm"),
  jetBrains("PhpStorm", "phpstorm"),
  jetBrains("GoLand", "goland"),
  jetBrains("Rider", "rider"),
  jetBrains("RustRover", "rustrover"),
  jetBrains("CLion", "clion"),
  jetBrains("RubyMine", "rubymine"),
  {
    // https://npp-user-manual.org/docs/command-prompt/
    name: "Notepad++",
    args: ["-n{line}", "{file}"],
    places: {
      windows: [
        "%ProgramFiles%/Notepad++/notepad++.exe",
        "%ProgramFiles(x86)%/Notepad++/notepad++.exe",
      ],
    },
  },
  {
    // https://docs.kde.org/stable_kf6/en/kate/kate/fundamentals.html
    name: "Kate",
    args: ["--line", "{line}", "{file}"],
    places: { linux: ["kate"] },
  },
];

type Finder = Pick<Backend, "platform" | "findPrograms">;

/** The ones of the list that are on this computer. */
export async function findEditors({ platform, findPrograms }: Finder): Promise<Editor[]> {
  const programs = await findPrograms(EDITORS.map(({ places }) => places[platform] ?? []));
  return EDITORS.flatMap(({ name, args }, index) => {
    const program = programs[index];
    return program ? [{ name, program, args, command: null }] : [];
  });
}

/** The editor of a command such as `mate --line {line} {file}`. The error says what is wrong. */
export async function editorOf(command: string, finder: Finder): Promise<Editor> {
  const [name, ...args] = splitCommand(command);
  if (!name) throw new Error("Type the command of your editor.");
  const [program] = await finder.findPrograms([[name]]);
  if (!program) {
    const hint = finder.platform === "windows" ? " It has to end in .exe." : "";
    throw new Error(`Trama did not find the program ${name}. Type its full path.${hint}`);
  }
  if (!args.some((arg) => arg.includes("{file}"))) args.push("{file}");
  const file = program.split(/[\\/]/).at(-1) ?? program;
  return { name: file.replace(/\.exe$/i, ""), program, args, command: command.trim() };
}

/** Quotes keep spaces together. A `\` is only a character, because Windows has it in its paths. */
export function splitCommand(command: string): string[] {
  const words = command.match(/(?:"[^"]*"|'[^']*'|[^\s"'])+|["']/g) ?? [];
  if (words.some((word) => word === '"' || word === "'")) {
    throw new Error("A quote in the command is not closed.");
  }
  return words.map((word) =>
    word.replace(
      /"([^"]*)"|'([^']*)'/g,
      (_, double?: string, single?: string) => double ?? single ?? "",
    ),
  );
}
