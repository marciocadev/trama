/** Monaco needs a real browser. This one shows the text and remembers what it was asked. */
import type { LineMark } from "../src/features/code/authors.ts";
import type * as monaco from "../src/features/code/monaco.ts";

const NEW = {
  line: 1,
  wentTo: [] as number[],
  marks: [] as readonly LineMark[],
  /** Where there is room for a comment, as `line 3` or `lines 3-4`. */
  boxes: [] as readonly monaco.Box[],
  revealed: [] as string[],
  choose: (_line: number) => {},
  /** What a click on a number does, or a drag over many. */
  comment: (_first: number, _last?: number) => {},
  broken: false,
};
export const editor = { ...NEW };
export const resetEditor = () => Object.assign(editor, NEW, { wentTo: [], revealed: [] });

export const tokenize: typeof monaco.tokenize = async () => null;

export const createReader: typeof monaco.createReader = (host, onChoose, onComment) => {
  if (editor.broken) throw new Error("It is broken.");
  const code = host.appendChild(document.createElement("pre"));
  code.dataset.testid = "code";
  code.tabIndex = 0;
  let shown: string | null = null;
  let rooms = new Map<string, HTMLElement>();
  editor.choose = onChoose;
  editor.comment = (first, last = first) => {
    const lines = code.textContent.split("\n").slice(first - 1, last);
    onComment({ first, last, lines });
  };
  return {
    show: (file, text) => {
      code.textContent = text;
      if (file !== shown) onChoose(null);
      shown = file;
    },
    mark: (marks) => {
      editor.marks = marks;
    },
    hold: (boxes) => {
      editor.boxes = boxes;
      for (const [id, node] of rooms) {
        if (!boxes.some((box) => box.id === id)) node.remove();
      }
      // One that stays is not touched, or it would lose the focus.
      rooms = new Map(
        boxes.map(({ id }) => [
          id,
          rooms.get(id) ?? host.appendChild(document.createElement("div")),
        ]),
      );
      return rooms;
    },
    reveal: (id) => {
      editor.revealed.push(id);
    },
    comment: () => editor.comment(editor.line),
    focus: () => code.focus(),
    goTo: (line) => {
      editor.wentTo.push(line);
      onChoose(line);
    },
    line: () => editor.line,
    place: () => null,
    dispose: () => code.remove(),
  };
};
