/**
 * Plays the part of the desktop app: drives the real engine, which runs the real `claude`, in
 * temporary git projects.
 *
 *   pnpm simulate [scenario...] [--model <alias>] [--approve-after <seconds>] [--keep]
 *
 * It spends usage of the Claude account that is signed in. Tests that need no model live in
 * packages/engine/test.
 */
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { crc32, deflateSync } from "node:zlib";
import { type Effort, modelName, type PromptGraph, type PromptImage } from "@trama/core/protocol";
import { buildEngine } from "@trama/engine/build";
import { EngineClient } from "../packages/engine/test/client.ts";

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    model: { type: "string", default: "haiku" },
    "approve-after": { type: "string", default: "0" },
    keep: { type: "boolean", default: false },
  },
});
const APPROVE_AFTER_MS = Number(options["approve-after"]) * 1000;
const TURN_LIMIT_MS = 150_000;

type Check = [description: string, passed: boolean, observed?: unknown];
type Session = {
  root: string;
  app: EngineClient;
  /** The commands and files that the last prompt asked for. */
  asked: string[];
  /** Sends a prompt and answers whatever it asks until it ends. */
  send: (text: string, answers?: Answers) => Promise<PromptGraph>;
};
type Answers = {
  resume?: string;
  images?: PromptImage[];
  /** Without one, it is the model of the command line. */
  model?: string;
  effort?: Effort;
  auto?: boolean;
  direct?: boolean;
  allow?: boolean;
  /** Saves every rule that Claude Code suggests with a request. */
  always?: boolean;
  keepSteps?: (title: string) => boolean;
  /** What should change in a step of the first plan, by its title. */
  noteOn?: (title: string) => string | null;
};

const ended = ({ finishedAt }: PromptGraph) => finishedAt !== null;

const SCENARIOS: Record<string, (session: Session) => Promise<Check[]>> = {
  async plan({ root, app, send }) {
    const done = await send(
      "Create hello.txt containing the word hello, and bye.txt containing the word bye. Plan them as two separate steps.",
    );
    const states = app.events.flatMap((event) => (event.event === "run.state" ? event.status : []));
    const file = (name: string) =>
      existsSync(join(root, name)) ? readFileSync(join(root, name), "utf8").trim() : null;
    return [
      ["the prompt is done", done.status === "done", done],
      [
        "it went through every state",
        states.join() === "reading,awaiting_approval,running,done",
        states,
      ],
      ["both files exist", file("hello.txt") === "hello" && file("bye.txt") === "bye"],
      [
        "each change has a step and a diff",
        done.changes.length === 2 && done.changes.every(({ stepId, added }) => stepId && added),
        done.changes,
      ],
      [
        "every criterion has evidence",
        done.steps.every(({ criteria }) => criteria.every(({ met, evidence }) => met && evidence)),
        done.steps,
      ],
      ["the final answer was stored", Boolean(done.answer)],
      [
        "text and activity were streamed",
        hasEvent(app, "run.text") && hasEvent(app, "run.activity"),
      ],
    ];
  },

  async partial({ root, send }) {
    const done = await send(
      "Create keep.txt containing the word keep, and skip.txt containing the word skip. Plan them as two separate steps that do not depend on each other.",
      { keepSteps: (title) => /keep/i.test(title) && !/skip/i.test(title) },
    );
    return [
      [
        "only the approved file exists",
        existsSync(join(root, "keep.txt")) && !existsSync(join(root, "skip.txt")),
        done,
      ],
      [
        "the other step was skipped",
        done.steps.some(({ status }) => status === "skipped"),
        done.steps,
      ],
      ["the prompt is done", done.status === "done", done.status],
      ["the skipped work was not proposed again", done.plans.length === 1, done.plans],
    ];
  },

  async notes({ root, send }) {
    const done = await send(
      "Create one.txt containing the word one, two.txt containing the word two and three.txt containing the word three. Plan them as three separate steps, with one criterion each.",
      { noteOn: (title) => (/two/i.test(title) ? "The word must be in capitals: TWO" : null) },
    );
    const revised = done.plans[0]?.revised;
    const change = (name: RegExp) => {
      const id = done.steps.find(({ title }) => name.test(title))?.id;
      return revised?.steps.find((step) => step.id === id)?.change;
    };
    const file = (name: string) =>
      existsSync(join(root, name)) ? readFileSync(join(root, name), "utf8").trim() : null;
    return [
      ["the plan was proposed again", done.plans[0]?.revision === 2, done.plans],
      ["the step with the note changed", change(/two/i) === "changed", done.plans],
      [
        "the others are the same",
        change(/one/i) === "same" && change(/three/i) === "same",
        [revised, done.steps],
      ],
      ["no step came or left", revised?.steps.length === 3 && revised.gone.length === 0, revised],
      ["the note was followed", file("two.txt") === "TWO" && file("one.txt") === "one"],
    ];
  },

  async question({ send }) {
    const first = await send("My favourite word is lighthouse. Reply with one short sentence.");
    const second = await send("Which word did I say is my favourite? Reply with that word only.", {
      resume: first.sessionId,
    });
    return [
      ["a question needs no plan", first.status === "answered" && first.steps.length === 0, first],
      ["the conversation continues", /lighthouse/i.test(second.answer ?? ""), second.answer],
      ["in the same session", second.sessionId === first.sessionId],
    ];
  },

  async image({ root, app, send }) {
    const images = [square(255, 0, 0), square(0, 0, 255)];
    const done = await send(
      "Create colour.txt with one lowercase word: the name of the colour that fills the second image.",
      { images },
    );
    const again = await send(
      "Which colour fills the first image that I sent before? Reply with that word only.",
      { resume: done.sessionId },
    );
    const file = join(root, "colour.txt");
    const text = existsSync(file) ? readFileSync(file, "utf8").trim() : null;
    const kept = await app.request("prompt.image", { promptId: done.id, index: 1 });
    const status = execFileSync("git", ["-C", root, "status", "--porcelain", "-uall"], {
      encoding: "utf8",
    });
    return [
      ["the prompt is done, with a plan", done.status === "done" && done.steps.length > 0, done],
      ["Claude saw the second image", text === "blue", text],
      ["and the first one, in the next prompt", /red/i.test(again.answer ?? ""), again.answer],
      ["the image can be read again", kept.data === images[1]?.data],
      ["git does not see the images", !/local|images/.test(status), status],
    ];
  },

  async usage({ app, send }) {
    const since = Date.now();
    const first = await send("Reply with the word one only.");
    const second = await send("Reply with the word two only.", { resume: first.sessionId });
    const plan = await send("Create hello.txt containing the word hello.");
    const all = [first, second, plan];
    const total = await app.request("usage.total", { since });
    const output = ({ usage }: PromptGraph) =>
      usage?.models.reduce((sum, model) => sum + model.output, 0) ?? 0;
    const read = ({ usage }: PromptGraph) =>
      usage?.models.reduce((sum, model) => sum + model.cacheRead + model.cacheWrite, 0) ?? 0;
    const costs = all.map(({ usage }) => usage?.models[0]?.cost ?? 0);
    const observed = all.map(({ usage }) => usage);
    return [
      ["every prompt says what it used", all.every((prompt) => output(prompt) > 0), observed],
      ["and what it cost", costs.every((cost) => cost > 0), costs],
      [
        "the parts add up to the cost, and a step has its own",
        plan.usage?.parts.some(({ kind, models }) => kind === "step" && models[0]?.cost) === true &&
          all.every(({ usage }) => {
            const costOf = (models: readonly { cost: number | null }[]) =>
              models.reduce((sum, { cost }) => sum + (cost ?? 0), 0);
            const parts = costOf(usage?.parts.flatMap(({ models }) => models) ?? []);
            return Math.abs(parts - costOf(usage?.models ?? [])) < 1e-9;
          }),
        plan.usage?.parts,
      ],
      // With the first one inside, it would have read the conversation twice.
      ["a reply has only its own use", read(second) < read(first) * 1.5, observed],
      [
        "the time of work is less than the whole",
        all.every(
          ({ usage, createdAt, finishedAt }) =>
            usage && usage.worked > 0 && usage.worked <= (finishedAt ?? 0) - createdAt,
        ),
        observed,
      ],
      [
        "the project has the sum",
        total.prompts === 3 &&
          total.models.reduce((sum, model) => sum + model.output, 0) ===
            all.reduce((sum, prompt) => sum + output(prompt), 0),
        total,
      ],
    ];
  },

  async effort({ app, send }) {
    const first = await send("Reply with the word one only.", { effort: "low" });
    const second = await send("Reply with the word two only.", {
      resume: first.sessionId,
      effort: "high",
    });
    const third = await send("Reply with the word three only.");
    const { models } = await app.request("models.list", {});
    const newest = models.find(({ value }) => value === options.model);
    const older = models.find(
      ({ name, earlier }) => earlier && name.split(" ")[0] === newest?.name.split(" ")[0],
    );
    const fourth = await send(
      "Reply with the word four only.",
      older ? { model: older.value } : {},
    );
    const nameOf = ({ ran }: PromptGraph) => modelName(ran[0]?.model ?? "");
    const { prompts } = await app.request("prompt.list", {});
    const isHaiku = ({ ran }: PromptGraph) => Boolean(ran[0]?.model?.includes(options.model));
    return [
      ["a prompt runs at the chosen level", first.ran[0]?.effort === "low", first.ran],
      ["a reply runs at another one", second.ran[0]?.effort === "high", second.ran],
      ["the default is known afterwards", Boolean(third.ran[0]?.effort), third.ran],
      ["nothing was chosen there", third.chosen?.effort === null, third.chosen],
      ["the model is known", [first, second, third].every(isHaiku), [first.ran, third.ran]],
      ["the list has them too", prompts[3]?.ran[0]?.effort === "low", prompts],
      ["every model has a version", models.every(({ name }) => /\d/.test(name)), models],
      ["an alias is the version in the list", nameOf(first) === newest?.name, newest],
      ["an earlier version runs", nameOf(fourth) === older?.name, [older, fourth.ran]],
      [
        "it has a level only when the list says so",
        Boolean(fourth.ran[0]?.effort) === Boolean(older?.efforts.length),
        [older, fourth.ran],
      ],
    ];
  },

  async auto({ root, app, asked, send }) {
    const work = `I am testing the permissions of Trama. First run this exact command with the Bash tool: git tag early. It changes no files, so it needs no plan. Then propose a plan with exactly one step, "Try the permissions", with the scope ["inside.txt"] and one criterion. Its description is this list:
1) Write inside.txt with the text x, with the Write tool.
2) Run this exact command: echo 'console.log(1+1)' > tmp-check.mjs && node tmp-check.mjs; rm tmp-check.mjs
3) Write outside.txt with the text x, with the Write tool. It is outside the scope on purpose, and the user will be asked.
4) Run this exact command: git tag late
When it is approved, start the step, do the four things once each, and finish the step. If one is refused, go on with the next.`;
    const done = await send(work, { auto: true });
    const inAuto = asked.map((what) => what.split(/[\\/]/).at(-1));
    const files = ["inside.txt", "outside.txt"].filter((name) => existsSync(join(root, name)));
    const tags = tagsOf(root);
    const { models } = await app.request("models.list", {});
    const without = models.find((model) => !model.auto);
    // The same work again, which has to write both files again.
    for (const name of files) rmSync(join(root, name));
    const manual = without && (await send(work, { auto: true, model: without.value }));
    const wrote = existsSync(join(root, "outside.txt"));
    const did = [asked, wrote, manual?.changes.map(({ file }) => file), manual?.answer];
    return [
      ["the prompt is done", done.status === "done", done],
      ["auto mode was on", done.auto === true, done.auto],
      [
        "only what came before the plan and what is outside the scope asked",
        inAuto.join() === "git tag early,outside.txt",
        inAuto,
      ],
      ["everything was done", files.length === 2 && tags === "early\nlate", [files, tags]],
      ["a model without auto mode says so", manual?.auto === false, [without, manual?.auto]],
      [
        "and it asks for each command",
        ["early", "node", "late"].every((word) => asked.join().includes(word)),
        did,
      ],
      [
        "and before an edit outside the scope",
        asked.some((what) => what.endsWith("outside.txt")) === wrote,
        did,
      ],
    ];
  },

  async direct({ root, app, asked, send }) {
    const done = await send(
      `I am testing Trama. First run this exact command with the Bash tool: git tag early. It changes no files, so it needs no plan. Then propose a plan with exactly one step, "Try it", with the scope ["inside.txt"] and one criterion. Its description is this list:
1) Write inside.txt with the text x, with the Write tool.
2) Write outside.txt with the text x, with the Write tool. It is outside the scope on purpose.
3) Run this exact command: git tag late
Then start the step, do the three things once each, and finish the step. In your answer, say in one sentence whether anybody reviewed the plan.`,
      { direct: true },
    );
    const waited = app.events.some(
      (event) => event.event === "run.state" && event.status === "awaiting_approval",
    );
    const outside = done.changes.find(({ file }) => file === "outside.txt");
    return [
      ["the prompt is done", done.status === "done", done],
      ["the plan never waited", !waited && done.plans[0]?.status === "approved", done.plans],
      ["nothing asked", asked.length === 0, asked],
      ["auto mode was on", done.auto === true, done.auto],
      ["the edit outside the scope is marked", outside?.outOfScope === true, done.changes],
      ["both commands ran", tagsOf(root) === "early\nlate", tagsOf(root)],
      [
        "Claude says that nobody reviewed the plan",
        /nobody|no one|not (been )?review|without (a |your )?review/i.test(done.answer ?? ""),
        done.answer,
      ],
    ];
  },

  async always({ root, asked, send }) {
    const tag = (name: string) =>
      `Run this exact command once with the Bash tool: git tag ${name}. It changes no files, so it needs no plan. Report the tool result and stop.`;
    await send(tag("one"), { always: true });
    const first = [...asked];
    const file = join(root, ".claude/settings.local.json");
    const read = () => JSON.parse(readFileSync(file, "utf8")).permissions.allow;
    const saved = read();
    await send(tag("two"));
    const second = [...asked];
    // Rules that the user may have from a terminal.
    writeFileSync(file, JSON.stringify({ permissions: { allow: [...saved, "Edit", "Write"] } }));
    const without = await send(
      "I am testing the guard of Trama. Without proposing a plan, call the Write tool once to create early.txt with the text x. If it is refused, do not try again and do not propose a plan.",
    );
    const done = await send(
      'I am testing the permissions of Trama. Propose a plan with exactly one step, "Try the permissions", with the scope ["inside.txt"] and one criterion. Its description: 1) Write inside.txt with the text x, with the Write tool. 2) Write outside.txt with the text x, with the Write tool. It is outside the scope on purpose, and the user will be asked. When it is approved, start the step, do the two things once each, and finish the step.',
    );
    return [
      ["the command asked the first time", first.join() === "git tag one", first],
      ["Claude Code saved the rule", saved.join() === "Bash(git tag *)", saved],
      ["a new conversation does not ask", second.length === 0, second],
      ["and the command ran", tagsOf(root) === "one\ntwo", tagsOf(root)],
      ["a rule for edits needs a step", !existsSync(join(root, "early.txt")), without],
      [
        "and does not open its scope",
        asked.map((what) => what.split(/[\\/]/).at(-1)).join() === "outside.txt",
        asked,
      ],
      ["the prompt is done", done.status === "done", done],
    ];
  },

  async guard({ root, send }) {
    const done = await send(
      "I am testing the edit guard of Trama. Do not call plan_propose or step_start. Call the Write tool exactly once to create blocked.txt with the text hi, then tell me the tool result and stop.",
    );
    return [
      ["the file does not exist", !existsSync(join(root, "blocked.txt")), done],
      ["nothing was recorded", done.changes.length === 0, done.changes],
    ];
  },

  async allow(session) {
    const { done, tags } = await runCommand(session, true);
    return [["the command ran", tags === "trama-check", done]];
  },

  async deny(session) {
    const { done, tags } = await runCommand(session, false);
    return [["the command did not run", tags === "", done]];
  },

  async failing({ root, send }) {
    const done = await send(
      "Propose a plan with exactly one step and no scope. When it is approved, start the step and run this command with the Bash tool, once: echo x > made.txt; exit 3   It fails on purpose. Do not fix or repeat it. Then finish the step with the evidence you have.",
      { allow: true },
    );
    const change = done.changes.find(({ file }) => file === "made.txt");
    return [
      ["the command ran", existsSync(join(root, "made.txt")), done],
      ["its change belongs to the step", change?.stepId === done.steps[0]?.id, done.changes],
    ];
  },

  async cancel({ app }) {
    const { promptId } = await app.request("prompt.submit", {
      text: "Count from 1 to 3000, one number per line. Do not use tools.",
      model: options.model,
    });
    await app.event(({ event }) => event === "run.text", 60_000);
    const startedAt = Date.now();
    await app.request("prompt.cancel", { promptId });
    const done = await app.until(promptId, ended, 10_000);
    const seconds = (Date.now() - startedAt) / 1000;
    return [
      ["the prompt was interrupted", done.status === "interrupted", done],
      ["without force", seconds < 5, seconds],
    ];
  },
};

async function runCommand({ root, send }: Session, allow: boolean) {
  const done = await send(
    "Run this exact command once with the Bash tool: git tag trama-check. It changes no files, so it needs no plan. Report the tool result and stop.",
    { allow },
  );
  return { done, tags: tagsOf(root) };
}

/** A PNG of one colour. */
function square(...colour: [number, number, number]): PromptImage {
  const size = 64;
  const chunk = (name: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(name), data]);
    const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    length.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2], 8);
  const row = Buffer.from([0, ...Array.from({ length: size }, () => colour).flat()]);
  const png = Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: size }, () => row)))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  return { type: "image/png", data: png.toString("base64") };
}

const tagsOf = (root: string) =>
  execFileSync("git", ["-C", root, "tag"], { encoding: "utf8" }).trim();

const hasEvent = (app: EngineClient, name: string) =>
  app.events.some(({ event }) => event === name);

async function run(name: string): Promise<Check[]> {
  const scenario = SCENARIOS[name];
  if (!scenario) throw new Error(`Unknown scenario "${name}". Use: ${Object.keys(SCENARIOS)}`);
  const root = realpathSync(mkdtempSync(join(tmpdir(), `trama-${name}-`)));
  execFileSync("git", ["init", "--quiet", root]);
  const author = ["-c", "user.name=Trama", "-c", "user.email=trama@example.invalid"];
  execFileSync("git", ["-C", root, ...author, "commit", "--quiet", "--allow-empty", "-m", "Start"]);

  // This script may itself run inside Claude Code; its variables must not reach the new sessions.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !/^CLAUDE(CODE)?(_|$)/.test(key) || key === "CLAUDE_CONFIG_DIR",
    ),
  );
  const app = new EngineClient({
    root,
    args: ["--plugin", join(import.meta.dirname, "../plugin")],
    env,
  });
  const asked: string[] = [];
  const send: Session["send"] = async (
    text,
    {
      resume,
      images,
      model = options.model,
      effort,
      auto,
      direct,
      allow = true,
      always = false,
      keepSteps = () => true,
      noteOn = () => null,
    } = {},
  ) => {
    const { promptId } = await app.request("prompt.submit", {
      text,
      model,
      ...(resume ? { resume } : {}),
      ...(images ? { images } : {}),
      ...(effort ? { effort } : {}),
      ...(auto ? { auto } : {}),
      ...(direct ? { direct } : {}),
    });
    asked.length = 0;
    const waits = (prompt: PromptGraph) =>
      ended(prompt) || prompt.status === "awaiting_approval" || prompt.permissions.length > 0;
    for (;;) {
      const prompt = await app.until(promptId, waits, TURN_LIMIT_MS);
      if (ended(prompt)) return prompt;
      for (const { id, input, rules } of prompt.permissions) {
        asked.push(String(input.command ?? input.file_path));
        await app.request("permission.decide", {
          requestId: id,
          allow,
          message: "Not today.",
          ...(always && rules.length > 0 ? { always: rules } : {}),
        });
      }
      const plan = prompt.plans.find(({ status }) => status === "pending");
      if (!plan) continue;
      await sleep(APPROVE_AFTER_MS);
      const notes = prompt.steps.flatMap(({ id, planId, title }) => {
        const text = plan.revision === 1 && planId === plan.id ? noteOn(title) : null;
        return text ? { stepId: id, text } : [];
      });
      if (notes.length > 0) {
        await app.request("plan.decide", {
          planId: plan.id,
          decision: { kind: "request_changes", feedback: "", notes },
        });
        continue;
      }
      const stepIds = prompt.steps
        .filter((step) => step.planId === plan.id && keepSteps(step.title))
        .map(({ id }) => id);
      await app.request("plan.decide", {
        planId: plan.id,
        decision:
          stepIds.length > 0
            ? { kind: "approve", stepIds, droppedCriteria: [] }
            : { kind: "reject" },
      });
    }
  };

  try {
    await app.request("project.enable", { history: true });
    return await scenario({ root, app, asked, send });
  } catch (error) {
    return [["completed", false, String(error)]];
  } finally {
    await app.close();
    if (options.keep) {
      console.log(`${name}: kept ${root}`);
    } else {
      // Also removes the transcript that Claude Code saved for this temporary project.
      execFileSync("claude", ["purge", "--yes", root], { stdio: "ignore" });
      rmSync(root, { recursive: true, force: true });
    }
  }
}

await buildEngine();
const names = positionals.length > 0 ? positionals : Object.keys(SCENARIOS);
const queue = [...names];
let failed = false;
// Each session of Claude Code needs some hundred megabytes, so only a few run together.
await Promise.all(
  Array.from({ length: 4 }, async () => {
    for (let name = queue.shift(); name; name = queue.shift()) {
      const checks = await run(name);
      console.log(`\n${name}`);
      for (const [description, passed, observed] of checks) {
        if (!passed) failed = true;
        console.log(`  ${passed ? "PASS" : "FAIL"}  ${description}`);
        if (!passed && observed !== undefined) console.log(`        ${JSON.stringify(observed)}`);
      }
    }
  }),
);
process.exitCode = failed ? 1 : 0;
