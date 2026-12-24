/** Nodes that are not steps. Steps use their own id. */
export const PROMPT_NODE = "prompt";
export const OUTSIDE_NODE = "outside";

/** What the user is doing in the graph of one prompt. It is lost when the app closes. */
export type GraphView = {
  /** The node whose detail is open. */
  open: string | null;
  /** The file of that node whose diff is open. */
  file: string | null;
  /** Steps the user unchecked. The ones that depend on them are left out too. */
  skipped: readonly string[];
  /** Criteria the user unchecked. */
  dropped: readonly string[];
  /** What should change in the plan. Null while the user is not writing it. */
  feedback: string | null;
  /** What should change in single steps, by step. */
  notes: Readonly<Record<string, string>>;
  /** Whether the user is asked about the notes that an approval would leave behind. */
  leavingNotes: boolean;
  /** Text that continues the conversation. */
  reply: string;
};

/** What the user is reading in the Code tab of one project. It is lost when the app closes too. */
export type CodeView = {
  file: string | null;
  /** A line to go to when the file is on screen. */
  line: number | null;
  /** What takes the focus as soon as it is on screen, once. */
  focus: "search" | "code" | null;
  /** Whether the panel that says why the file changed is there. */
  why: boolean;
  /** Whether the explorer has only what the selected prompt changed. */
  changedOnly: boolean;
  /** Folders that the user opened, and the ones they closed where all of them start open. */
  opened: readonly string[];
  closed: readonly string[];
  /** The name that the user looks for. Null while they are not. */
  query: string | null;
};

export const NEW_CODE: CodeView = {
  file: null,
  line: null,
  focus: null,
  why: true,
  changedOnly: false,
  opened: [],
  closed: [],
  query: null,
};

export const NEW_VIEW: GraphView = {
  open: PROMPT_NODE,
  file: null,
  skipped: [],
  dropped: [],
  feedback: null,
  notes: {},
  leavingNotes: false,
  reply: "",
};
