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
  /** Text that continues the conversation. */
  reply: string;
};

export const NEW_VIEW: GraphView = {
  open: PROMPT_NODE,
  file: null,
  skipped: [],
  dropped: [],
  feedback: null,
  reply: "",
};
