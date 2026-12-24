/**
 * The only file that knows Monaco. It weighs more than the rest of the page, so it loads when the
 * Code tab or a diff first needs it: import it with `import()` only.
 *
 * Trama only reads code. The parts that complete, check or change it stay out, and without them
 * Monaco needs no worker.
 */
import { TokenizationRegistry } from "monaco-editor/editor/common/languages.js";
import * as monaco from "monaco-editor/editor/editor.api.js";
import { StandaloneServices } from "monaco-editor/editor/standalone/browser/standaloneServices.js";
import "monaco-editor/features/bracketMatching/register.js";
import "monaco-editor/features/codicon/register.js";
import "monaco-editor/features/find/register.js";
import "monaco-editor/languages/definitions/register.all.js";
import type { Lines } from "../../lib/comments.ts";
import type { LineMark } from "./authors.ts";
import "./authors.css";
import { STYLES } from "./colours.ts";
import "./comments.css";
import { editBetween, splitLines } from "./lines.ts";

const THEME = "trama";

const readToken = (name: string): string =>
  getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim();

const canvas = document.createElement("canvas").getContext("2d");

/**
 * A token as `#rrggbb`, the only form that Monaco takes, and `alpha` in two more digits. The build
 * writes the same colour in fewer letters, such as `#fff`, and a canvas gives them all back.
 */
function readColour(name: string, alpha = ""): string {
  if (!canvas) return "";
  canvas.fillStyle = readToken(name);
  return canvas.fillStyle + alpha;
}

function defineTheme(): void {
  const brackets = ["asked", "inferred", "running"];
  monaco.editor.defineTheme(THEME, {
    base: "vs-dark",
    // Its colours are fixed, and would stay the same in every theme of the user.
    inherit: false,
    rules: Object.entries(STYLES).map(([token, { colour, font }]) => ({
      token,
      ...(colour && { foreground: readColour(colour).slice(1) }),
      ...(font && { fontStyle: font }),
    })),
    colors: {
      // The page shows through, with its gradient and its grain.
      "editor.background": readColour("page-b", "00"),
      "editorGutter.background": readColour("page-b", "00"),
      "editor.foreground": readColour("ink"),
      "editor.lineHighlightBackground": readColour("ink", "0a"),
      "editor.lineHighlightBorder": readColour("ink", "00"),
      "editor.selectionBackground": readColour("focus", "4d"),
      "editor.inactiveSelectionBackground": readColour("focus", "2b"),
      "editor.findMatchBackground": readColour("inferred", "80"),
      "editor.findMatchHighlightBackground": readColour("inferred", "40"),
      "editorLineNumber.foreground": readColour("link"),
      "editorLineNumber.activeForeground": readColour("ink"),
      "editorCursor.foreground": readColour("ink"),
      "editorIndentGuide.background1": readColour("ink", "14"),
      "editorIndentGuide.activeBackground1": readColour("ink", "33"),
      "editorBracketMatch.background": readColour("ink", "1a"),
      "editorBracketMatch.border": readColour("ink", "59"),
      "editorWidget.background": readColour("raised"),
      "editorWidget.foreground": readColour("ink"),
      "editorWidget.border": readColour("line"),
      "widget.shadow": readColour("page-a", "99"),
      "input.background": readColour("page-b"),
      "input.foreground": readColour("ink"),
      "input.border": readColour("line"),
      "input.placeholderForeground": readColour("ink-3"),
      "inputOption.activeBackground": readColour("focus", "4d"),
      "inputOption.activeForeground": readColour("ink"),
      "inputOption.activeBorder": readColour("focus"),
      "scrollbar.shadow": readColour("page-a", "00"),
      "scrollbarSlider.background": readColour("ink", "26"),
      "scrollbarSlider.hoverBackground": readColour("ink", "40"),
      "scrollbarSlider.activeBackground": readColour("ink", "4d"),
      focusBorder: readColour("focus"),
      ...Object.fromEntries(
        brackets.map((name, index) => [
          `editorBracketHighlight.foreground${index + 1}`,
          readColour(name),
        ]),
      ),
      "editorBracketHighlight.unexpectedBracket.foreground": readColour("ink-2"),
    },
  });
  monaco.editor.setTheme(THEME);
}

/**
 * The keys that copy work without this service: the browser does it. The one of Monaco answers each
 * key and click in WebKit with a request to write, which the system refuses and the console reports.
 */
const clipboardService = {
  readText: async () => "",
  writeText: async () => {},
  readFindText: async () => "",
  writeFindText: async () => {},
  triggerPaste: () => undefined,
};

// Monaco only takes a service before the first thing that it is asked to do, which may be a diff.
StandaloneServices.initialize({ clipboardService });

const labels = document.head.appendChild(document.createElement("style"));
const known = new Set<string>();

/** A class that writes the label, such as "S5", because Monaco takes no text for a mark. */
function classOfLabel(label: string): string {
  const name = `author-is-${label}`;
  if (!known.has(label)) {
    known.add(label);
    labels.sheet?.insertRule(`.${name}::before { content: ${JSON.stringify(label)}; }`);
  }
  return name;
}

/** The space beside the numbers, without marks and with them. */
const [NARROW, WIDE] = [14, 48];
/** What each letter needs when a label has more than three. */
const LETTER = 7;

const widthOf = (marks: readonly LineMark[]): number =>
  marks.length === 0
    ? NARROW
    : WIDE + LETTER * Math.max(0, ...marks.map(({ label }) => label.length - 3));

/** Where someone was in a file: the scroll, the cursor, what was selected and the chosen line. */
export type Place = { view: monaco.editor.ICodeEditorViewState; line: number | null };

/** Lines that the user wants to say something about, and their text. */
export type Selected = Lines & { lines: string[] };

/** What the page draws under the last of some lines. */
export type Box = Lines & { id: string };

export type Reader = {
  /** Shows a file. When it is the one on screen, only what is different changes. */
  show: (file: string, text: string, place: Place | null) => void;
  /** Who wrote the lines that are on screen now. */
  mark: (marks: readonly LineMark[]) => void;
  /** Makes room under the lines of each box. Returns the elements where the page draws them. */
  hold: (boxes: readonly Box[]) => ReadonlyMap<string, HTMLElement>;
  /** Moves as little as it needs to show all of a box. */
  reveal: (id: string) => void;
  /** Says that the user wants to write about the lines that they selected. */
  comment: () => void;
  focus: () => void;
  goTo: (line: number) => void;
  /** The line of the cursor, or the first one on screen when the cursor is somewhere else. */
  line: () => number;
  place: () => { file: string; place: Place } | null;
  dispose: () => void;
};

/** The widest box, so that a long line of text can still be read. */
const WIDEST = 720;

/**
 * `onChoose` hears of the line where the user puts the cursor, and of null in a new file.
 * `onComment` hears of the lines whose number they click, or that are selected when they press Enter.
 */
export function createReader(
  host: HTMLElement,
  onChoose: (line: number | null) => void,
  onComment: (selected: Selected) => void,
): Reader {
  const options: monaco.editor.IStandaloneEditorConstructionOptions = {
    model: null,
    readOnly: true,
    domReadOnly: true,
    // `Tab` goes to the next control of the page.
    tabFocusMode: true,
    // The same way to receive keys in the three systems.
    editContext: false,
    automaticLayout: true,
    fontFamily: readToken("mono"),
    fontSize: 12.5,
    lineHeight: 20,
    padding: { top: 10, bottom: 10 },
    lineNumbersMinChars: 3,
    lineDecorationsWidth: NARROW,
    glyphMargin: false,
    folding: false,
    minimap: { enabled: false },
    overviewRulerBorder: false,
    overviewRulerLanes: 0,
    hideCursorInOverviewRuler: true,
    renderLineHighlight: "line",
    renderLineHighlightOnlyWhenFocus: true,
    occurrencesHighlight: "off",
    selectionHighlight: false,
    scrollBeyondLastLine: false,
    stickyScroll: { enabled: false },
    wordWrap: "on",
    find: { addExtraSpaceOnTop: false, seedSearchStringFromSelection: "selection" },
  };
  defineTheme();
  const editor = monaco.editor.create(host, options);
  let file: string | null = null;
  let chosen: number | null = null;
  let isOpening = false;
  const marked = editor.createDecorationsCollection();

  const choose = (line: number | null): void => {
    if (isOpening || line === chosen) return;
    chosen = line;
    onChoose(line);
  };
  editor.onDidChangeCursorPosition(({ position }) => choose(position.lineNumber));
  // The cursor starts in the first line, so a click there moves nothing.
  editor.onMouseUp(({ target }) => {
    if (target.position) choose(editor.getPosition()?.lineNumber ?? null);
  });

  const comment = (): void => {
    const model = editor.getModel();
    const selection = editor.getSelection();
    if (!model || !selection) return;
    const { startLineNumber: first, endLineNumber, endColumn } = selection;
    // Whole lines are selected until the beginning of the next one.
    const last = endColumn === 1 && endLineNumber > first ? endLineNumber - 1 : endLineNumber;
    // Otherwise the cursor stays on the line after them, and the arrows would skip it.
    editor.setPosition({ lineNumber: last, column: 1 });
    onComment({ first, last, lines: model.getLinesContent().slice(first - 1, last) });
  };
  editor.onMouseDown(({ target, event }) => {
    const { GUTTER_LINE_DECORATIONS, GUTTER_LINE_NUMBERS } = monaco.editor.MouseTargetType;
    if (target.type === GUTTER_LINE_DECORATIONS) {
      // Monaco does nothing with a click on the space of the marks.
      editor.setPosition({ lineNumber: target.position.lineNumber, column: 1 });
      editor.focus();
    } else if (target.type === GUTTER_LINE_NUMBERS && event.leftButton) {
      // Until then, Monaco selects the lines that the mouse goes through.
      window.addEventListener("mouseup", comment, { once: true });
    }
  });
  editor.onKeyDown((event) => {
    if (!event.equals(monaco.KeyCode.Enter)) return;
    event.preventDefault();
    event.stopPropagation();
    // The same key may have chosen the file, and the user did not let go of it yet.
    if (!event.browserEvent.repeat) comment();
  });

  /** Changes the room between lines, and leaves the line at the top of the window where it is. */
  const changeRoom = (change: (zones: monaco.editor.IViewZoneChangeAccessor) => void): void => {
    const top = editor.getVisibleRanges()[0]?.startLineNumber ?? 1;
    const offset = editor.getScrollTop() - editor.getTopForLineNumber(top);
    editor.changeViewZones(change);
    editor.setScrollTop(editor.getTopForLineNumber(top) + offset);
  };

  // Monaco covers the room between two lines with its own layers, where nothing hears a click. What
  // the user sees is a widget above them, which follows the room as it moves.
  type Room = {
    node: HTMLElement;
    zone: monaco.editor.IViewZone;
    zoneId: string;
    remove: () => void;
  };
  let rooms: ReadonlyMap<string, Room> = new Map();
  let nodes: ReadonlyMap<string, HTMLElement> = new Map();
  const commented = editor.createDecorationsCollection();

  const reveal = (id: string): void => {
    const room = rooms.get(id);
    if (!room) return;
    fit(room);
    const line = room.zone.afterLineNumber;
    const bottom = editor.getBottomForLineNumber(line) + room.node.offsetHeight;
    const lowest = editor.getTopForLineNumber(line);
    const highest = bottom - editor.getLayoutInfo().height;
    const now = editor.getScrollTop();
    if (now < highest || now > lowest) editor.setScrollTop(Math.min(highest, lowest));
  };
  /** Makes the room as high as what is in it. */
  const fit = ({ node, zone, zoneId }: Room): void => {
    if (zone.heightInPx === node.offsetHeight) return;
    zone.heightInPx = node.offsetHeight;
    changeRoom((zones) => zones.layoutZone(zoneId));
  };
  const widen = (node: HTMLElement): void => {
    const { contentLeft, contentWidth, verticalScrollbarWidth } = editor.getLayoutInfo();
    node.style.left = `${contentLeft}px`;
    node.style.width = `${Math.min(contentWidth - verticalScrollbarWidth, WIDEST)}px`;
  };
  /** The user still sees what they write when the box grows, or when the window gets smaller. */
  const follow = (): void => {
    for (const [id, { node }] of rooms) if (node.contains(document.activeElement)) reveal(id);
  };
  editor.onDidLayoutChange(() => {
    for (const { node } of rooms.values()) widen(node);
    follow();
  });

  const createRoom = (id: string, line: number): Room => {
    const node = document.createElement("div");
    node.className = "comment-room";
    widen(node);
    const widget = { getId: () => `room-${id}`, getDomNode: () => node, getPosition: () => null };
    editor.addOverlayWidget(widget);
    const zone: monaco.editor.IViewZone = {
      afterLineNumber: line,
      heightInPx: 0,
      domNode: document.createElement("div"),
      onDomNodeTop: (top) => {
        node.style.top = `${top}px`;
      },
    };
    let zoneId = "";
    changeRoom((zones) => {
      zoneId = zones.addZone(zone);
    });
    const observer = new ResizeObserver(() => {
      const room = rooms.get(id);
      if (!room || node.offsetHeight === 0) return;
      fit(room);
      follow();
    });
    observer.observe(node);
    const remove = () => {
      observer.disconnect();
      editor.removeOverlayWidget(widget);
      changeRoom((zones) => zones.removeZone(zoneId));
    };
    return { node, zone, zoneId, remove };
  };
  const hold = (boxes: readonly Box[]): ReadonlyMap<string, HTMLElement> => {
    const count = editor.getModel()?.getLineCount() ?? 0;
    const next = new Map<string, Room>();
    for (const { id, last } of count > 0 ? boxes : []) {
      const line = Math.min(last, count);
      const room = rooms.get(id) ?? createRoom(id, line);
      next.set(id, room);
      if (room.zone.afterLineNumber === line) continue;
      room.zone.afterLineNumber = line;
      changeRoom((zones) => zones.layoutZone(room.zoneId));
    }
    for (const [id, room] of rooms) if (!next.has(id)) room.remove();
    const isSame = next.size === rooms.size && [...next.keys()].every((id) => rooms.has(id));
    rooms = next;
    if (!isSame) nodes = new Map([...next].map(([id, { node }]) => [id, node]));
    commented.set(
      boxes.map(({ first, last }) => ({
        range: new monaco.Range(first, 1, last, 1),
        options: { isWholeLine: true, lineNumberClassName: "commented" },
      })),
    );
    return nodes;
  };

  // The theme of the user is in the style of the root element, and each drag writes it again.
  const observer = new MutationObserver(defineTheme);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });

  /** Changes the text and leaves the line at the top of the window where it is. */
  const update = (model: monaco.editor.ITextModel, text: string): void => {
    const edit = editBetween(model.getLinesContent(), splitLines(text));
    if (!edit) return;
    const { from, to } = edit;
    const top = editor.getVisibleRanges()[0]?.startLineNumber ?? 1;
    const offset = editor.getScrollTop() - editor.getTopForLineNumber(top);
    // It moves with the text above it.
    const [mark = ""] = model.deltaDecorations(
      [],
      [{ range: new monaco.Range(top, 1, top, 1), options: {} }],
    );
    model.applyEdits([
      { range: new monaco.Range(from.line, from.column, to.line, to.column), text: edit.text },
    ]);
    const line = model.getDecorationRange(mark)?.startLineNumber ?? top;
    model.deltaDecorations([mark], []);
    editor.setScrollTop(editor.getTopForLineNumber(line) + offset);
  };

  return {
    show: (next, text, place) => {
      const before = editor.getModel();
      if (before && next === file) {
        update(before, text);
        return;
      }
      hold([]);
      file = next;
      isOpening = true;
      // The name is what tells the language.
      const uri = monaco.Uri.from({ scheme: "trama", path: `/${next}` });
      const model = monaco.editor.createModel(text, undefined, uri);
      model.setEOL(monaco.editor.EndOfLineSequence.LF);
      editor.setModel(model);
      editor.updateOptions({
        ariaLabel: `${next}, read only. Enter writes a comment on the line.`,
      });
      before?.dispose();
      if (place) editor.restoreViewState(place.view);
      isOpening = false;
      chosen = place?.line ?? null;
      onChoose(chosen);
    },
    mark: (marks) => {
      editor.updateOptions({ lineDecorationsWidth: widthOf(marks) });
      marked.set(
        marks.map(({ first, last, label, title, tone, chosen: isChosen }) => ({
          range: new monaco.Range(first, 1, last, 1),
          options: {
            isWholeLine: true,
            className: isChosen ? `author-chosen author-${tone}` : null,
            linesDecorationsClassName: `author-bar author-${tone}`,
            linesDecorationsTooltip: title,
            firstLineDecorationClassName: `author-label author-${tone} ${classOfLabel(label)}`,
          },
        })),
      );
    },
    hold,
    reveal,
    comment,
    focus: () => editor.focus(),
    goTo: (line) => {
      const last = editor.getModel()?.getLineCount() ?? 1;
      const lineNumber = Math.max(1, Math.min(line, last));
      editor.setPosition({ lineNumber, column: 1 });
      choose(lineNumber);
      editor.revealLineInCenterIfOutsideViewport(lineNumber);
    },
    line: () => {
      const cursor = editor.getPosition()?.lineNumber ?? 1;
      const visible = editor.getVisibleRanges();
      const isVisible = visible.some(
        ({ startLineNumber, endLineNumber }) =>
          cursor >= startLineNumber && cursor <= endLineNumber,
      );
      return isVisible ? cursor : (visible[0]?.startLineNumber ?? 1);
    },
    place: () => {
      const view = editor.saveViewState();
      return file !== null && view ? { file, place: { view, line: chosen } } : null;
    },
    dispose: () => {
      observer.disconnect();
      hold([]);
      editor.getModel()?.dispose();
      editor.dispose();
    },
  };
}

/** Where a part of a line starts, and what it is, such as `keyword.ts`. */
export type Token = { readonly offset: number; readonly type: string };

/** How long the page may wait for the colours at a time. */
const SLICE_MS = 8;
const pause = () => new Promise<void>((resolve) => setTimeout(resolve));

/**
 * The parts of each line, for whoever draws code without an editor. `lines` have to start at the
 * first one of the file, because each depends on the ones above it. Null when the language has no
 * colours, or when `isWanted` says no: it is asked after each pause.
 */
export async function tokenize(
  file: string,
  lines: readonly string[],
  isWanted: () => boolean,
): Promise<Token[][] | null> {
  // The name tells the language, or else the first line.
  const uri = monaco.Uri.from({ scheme: "trama-diff", path: `/${file}` });
  const model = monaco.editor.createModel(lines[0] ?? "", undefined, uri);
  const language = model.getLanguageId();
  model.dispose();
  const support = await TokenizationRegistry.getOrCreate(language);
  if (!support) return null;
  for (;;) {
    const read: Token[][] = [];
    let state = support.getInitialState();
    let until = performance.now() + SLICE_MS;
    for (const line of lines) {
      if (performance.now() > until) {
        await pause();
        if (!isWanted()) return null;
        until = performance.now() + SLICE_MS;
      }
      const { tokens, endState } = support.tokenize(line, true, state);
      read.push(tokens);
      state = endState;
    }
    // A language inside this one, such as CSS in HTML, only loads when it is found.
    const status = support.getLoadStatus?.();
    if (!status || status.loaded) return read;
    await status.promise;
    if (!isWanted()) return null;
  }
}
