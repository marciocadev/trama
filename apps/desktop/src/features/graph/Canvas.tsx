import {
  type NodeChangeset,
  type NodeHandle,
  Panel,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
} from "@xyflow/react";
import { Maximize, Minus, Plus, Undo2 } from "lucide-react";
import {
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useApp, useController } from "../../app/controller.ts";
import type { Positions } from "../../lib/settings.ts";
import { IconButton } from "../../ui/Button.tsx";
import type { Flow, FlowItem, FlowNode } from "./flow.ts";
import { HighlightContext } from "./highlight.ts";
import { NODE, nodeInDirection, type Place, viewOf } from "./layout.ts";
import { NODE_TYPES } from "./nodes.tsx";

type Props = {
  /** Names the layout. The nodes of each graph stay where they were. */
  graph: string;
  flow: Flow;
  place: Place;
  label: string;
  /** The node that takes the focus first. */
  current: string | null;
  onOpen: (id: string) => void;
  children?: ReactNode;
};

const MIN_ZOOM = 0.2;
/** Below this, the text of the nodes is hard to read. */
const READABLE = 0.75;
/** The size is fixed, so React Flow has nothing to measure and draws the lines at once. */
const SIZE = { ...NODE, measured: NODE };
/** The README gives the credit. Projects that hide it are asked to subscribe to React Flow Pro. */
const PRO_OPTIONS = { hideAttribution: true };
const HANDLES: NodeHandle[] = [
  { type: "target", position: Position.Left, x: 0, y: NODE.height / 2, width: 1, height: 1 },
  {
    type: "source",
    position: Position.Right,
    x: NODE.width,
    y: NODE.height / 2,
    width: 1,
    height: 1,
  },
];

export function Canvas(props: Props) {
  return (
    <ReactFlowProvider>
      <Graph {...props} />
    </ReactFlowProvider>
  );
}

function Graph({ graph, flow, place, label, current, onOpen, children }: Props) {
  const controller = useController();
  const highlight = use(HighlightContext);
  const { setViewport, setCenter, getViewport, zoomIn, zoomOut } = useReactFlow();
  const container = useRef<HTMLElement>(null);
  const isSaved = useApp(({ settings }) => settings.layouts[graph] !== undefined);

  const [positions, setPositions] = useState(() => place(flow.shape, controller.layoutOf(graph)));
  // New nodes find a place before they are drawn. The ones that are there stay.
  const placed = place(flow.shape, positions);
  if (placed !== positions) setPositions(placed);
  useEffect(() => controller.keepLayout(graph, placed, false), [controller, graph, placed]);

  // One stop for the Tab key. The arrows go from there to the others.
  const [stop, setStop] = useState<string | null>(null);
  const { ids } = flow.shape;
  const entry = [stop, current, ids[0]].find((id) => id && ids.includes(id));

  const nodes = useMemo(
    () => flow.items.map((item) => toNode(item, placed[item.id] ?? ORIGIN, item.id === entry)),
    [flow, placed, entry],
  );

  const onNodesChange = useCallback((changes: NodeChangeset<FlowNode>) => {
    const moved = [...changes].flatMap((change) =>
      change.type === "position" && change.position ? [[change.id, change.position] as const] : [],
    );
    if (moved.length > 0) setPositions((before) => ({ ...before, ...Object.fromEntries(moved) }));
  }, []);

  const show = (shown: Positions, minZoom: number, duration: number) => {
    const area = container.current?.getBoundingClientRect();
    if (!area?.width || !area.height) return;
    const points = ids.flatMap((id) => shown[id] ?? []);
    void setViewport(viewOf(points, area, shown[current ?? ""], minZoom), { duration });
  };

  // The first plan is the only update that may change what is on screen, and only if the user did
  // not choose it. Later ones leave the position and the zoom alone.
  const chosen = useRef(controller.viewportOf(graph) !== undefined);
  const isGrown = ids.length > 1;
  // biome-ignore lint/correctness/useExhaustiveDependencies: again when the first steps arrive
  useEffect(() => {
    if (!chosen.current) show(placed, READABLE, 0);
  }, [isGrown]);

  const restore = () => {
    controller.forgetLayout(graph);
    const original = place(flow.shape, {});
    setPositions(original);
    show(original, READABLE, 200);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const id = nodeOf(event.target);
    if (!id || event.target instanceof HTMLInputElement) return;
    if (event.key === "Enter" && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      onOpen(id);
      return;
    }
    if (event.key === " ") {
      // The box of the node, when it has one.
      event.preventDefault();
      container.current
        ?.querySelector<HTMLInputElement>(`[data-id="${CSS.escape(id)}"] input`)
        ?.click();
      return;
    }
    const next = nodeInDirection(ids, placed, id, event.key);
    if (!event.key.startsWith("Arrow")) return;
    event.preventDefault();
    if (!next) return;
    container.current
      ?.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(next)}"]`)
      ?.focus({ preventScroll: true });
    reveal(next);
  };

  /** Brings a node that is out of sight to the middle, with the same zoom. */
  const reveal = (id: string) => {
    const position = placed[id];
    const area = container.current?.getBoundingClientRect();
    if (!position || !area) return;
    const { x, y, zoom } = getViewport();
    const [left, top] = [position.x * zoom + x, position.y * zoom + y];
    const visible =
      left >= 0 &&
      top >= 0 &&
      left + NODE.width * zoom <= area.width &&
      top + NODE.height * zoom <= area.height;
    if (visible) return;
    void setCenter(position.x + NODE.width / 2, position.y + NODE.height / 2, {
      zoom,
      duration: 150,
      // The default one zooms out on the way.
      interpolate: "linear",
    });
  };

  // What the user opens somewhere else, such as in the prompt, comes into sight here.
  const opened = useRef(current);
  useEffect(() => {
    if (current === opened.current) return;
    opened.current = current;
    if (current) reveal(current);
  });

  const onFocus = (event: FocusEvent) => {
    const id = nodeOf(event.target);
    if (!id) return;
    setStop(id);
    highlight.update({ stepIds: [id] });
  };

  return (
    <section
      ref={container}
      aria-label={label}
      className="absolute inset-0"
      onKeyDown={onKeyDown}
      onFocus={onFocus}
      onBlur={() => highlight.update({ stepIds: [] })}
    >
      <ReactFlow
        nodes={nodes}
        edges={flow.edges}
        nodeTypes={NODE_TYPES}
        onNodesChange={onNodesChange}
        onNodeClick={(_, { id }) => onOpen(id)}
        onNodeMouseEnter={(_, { id }) => highlight.update({ stepIds: [id] })}
        onNodeMouseLeave={() => highlight.update({ stepIds: [] })}
        onNodeDragStop={(_, { id, position }) =>
          controller.keepLayout(graph, { ...placed, [id]: position }, true)
        }
        onMoveEnd={(event, viewport) => {
          // Without an event, it was the app that moved the graph.
          if (event) chosen.current = true;
          if (chosen.current) controller.keepViewport(graph, viewport);
        }}
        {...withDefault(controller.viewportOf(graph))}
        minZoom={MIN_ZOOM}
        maxZoom={1.5}
        nodesConnectable={false}
        nodesFocusable={false}
        edgesFocusable={false}
        elementsSelectable={false}
        deleteKeyCode={null}
        selectionKeyCode={null}
        multiSelectionKeyCode={null}
        disableKeyboardA11y
        zoomOnDoubleClick={false}
        forceColorMode="dark"
        proOptions={PRO_OPTIONS}
      >
        {children}
        <Panel
          position="bottom-left"
          className="m-3! flex rounded-pill border border-line bg-raised"
        >
          <IconButton label="Zoom out" onClick={() => void zoomOut()}>
            <Minus size={16} />
          </IconButton>
          <IconButton label="Zoom in" onClick={() => void zoomIn()}>
            <Plus size={16} />
          </IconButton>
          <IconButton label="Fit to the window" onClick={() => show(placed, MIN_ZOOM, 200)}>
            <Maximize size={14} />
          </IconButton>
          {isSaved && (
            <IconButton label="Restore the layout" onClick={restore}>
              <Undo2 size={14} />
            </IconButton>
          )}
        </Panel>
      </ReactFlow>
    </section>
  );
}

const ORIGIN = { x: 0, y: 0 };
const known = new WeakMap<FlowItem, FlowNode>();

/** Gives the same object while nothing changes, because React Flow skips the nodes it knows. */
function toNode(item: FlowItem, position: { x: number; y: number }, isStop: boolean): FlowNode {
  const tabIndex = isStop ? 0 : -1;
  const before = known.get(item);
  if (before?.position === position && before.domAttributes?.tabIndex === tabIndex) return before;
  const node: FlowNode = {
    ...item,
    ...SIZE,
    position,
    handles: HANDLES,
    ariaRole: "group",
    domAttributes: { tabIndex, "aria-roledescription": undefined },
  };
  known.set(item, node);
  return node;
}

function withDefault(viewport: { x: number; y: number; zoom: number } | undefined) {
  return viewport ? { defaultViewport: viewport } : {};
}

function nodeOf(target: EventTarget): string | null {
  const node = target instanceof Element ? target.closest<HTMLElement>(".react-flow__node") : null;
  return node?.dataset.id ?? null;
}
