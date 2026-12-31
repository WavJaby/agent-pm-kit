// SPDX-License-Identifier: MIT
// Command line of skills/project-docs/tools/docs_state.mjs: reads in state.ts, `rec` in record.ts, `init` in init.ts.
import { DOCS_TABLE } from "../paths.ts";
import { ownSession, readHookStdin } from "../platform/index.ts";
import { exitCode, parseCommand, say, UsageError, type Command } from "./cli.ts";
import { build, lookup } from "./graph.ts";
import { init } from "./init.ts";
import { gitRunner, requireRoot, SEAT_UNKNOWN } from "./project.ts";
import { record, refusal } from "./record.ts";
import { briefProblems, CAPS, cleanReasons, MAX_CHARS, NAMES, NEXT_PER_PLAN, show, showData, showText, type Group } from "./state.ts";

const HELP = `usage: docs_state.mjs COMMAND ...

The state of the project: manager requests, item states, commits and away decisions, in the ledger (docs/${DOCS_TABLE.PRIVATE}/.ledger.jsonl, append-only). What is shown is derived from it, the docs graph and git on every call.

  show [--filter GROUP]... [--plan DOC] [--max-chars N] [--json [--messages]]  one line per item, \`<group> <node> <detail>\`
  show --clean --session ID                                       is this a clean point to compact: \`clean\`, exit 0; or the reasons, exit 1
  context [--work ID] [ID...]                                     the ids of a brief's \`Nodes:\` line that name nothing, one \`<id>: <why>\` line each, \`work <id>: <why>\` for the first; no line when all resolve
  rec                                                             records what a turn decided: one call per turn, before the reply, JSON on stdin
  init [--gate] [--layout off]                                    starts project state here, or switches the layout; only after the manager's yes

Groups, in print order:
  anomaly    \`! <text>\`: an open state on a landed commit and not rewritten since; a \`state\` or \`away\` row that names no item, or a state outside the grammar; a recorded commit git does not have;
             a dispatch without a \`Nodes:\` line, one that names nothing, or an implementer's hand-back without a commit (cleared by a \`resolve\`); an unknown \`req:<n>\`; a queued section no live plan holds
  migration  while \`migration: incremental\` is on: the count of legacy docs, each with its reason under --filter; with \`migration-drain: on\` the module to migrate next. An item of a legacy doc is marked \` legacy\` in every group
  backlog    plain show or --filter backlog only: how many docs and evidence/ data nothing names (drift \`orphan\`), how many live plans are archive candidates (\`plan-closed\`), and the command that lists them; none: no line
  running    dispatches without a report: \`<item> <role> <id> <task> [model]\`
  routing    this project's open routing attempts, and state notes no live task needs
  review     items whose recorded commit is on an unmerged branch: \`<node> <sha7> <branches>\`
  owed       an open request a landed section cites, until a row names the request; live plans with nothing open, anchored or running on them or below (a reader decides)
  request    open requests without an item state; \`decided\` when a message of it recorded a decision
  held, ask, manager   items in that state, with its text
  away       decisions taken while the manager was away, to be reviewed
  next       queued items not running, in review or landed: live plans (\`relations: {type: after}\` first), then reports, then requests
  report     live reports without an item state, newest first
  git        operations in progress, worktree sets (in use, dirty, unknown, removable, unmerged) with their private members, unlanded private branches, unpushed branches
Landed = the commit an item's \`commit\` row records is on the default branch; without a row nothing is judged.
Capped: next ${NEXT_PER_PLAN} per plan and ${CAPS.next} in all, report ${CAPS.report}, git ${CAPS.git}. What a cap or --max-chars leaves out is counted: \`(+N: ... --filter <group>)\`.

--clean, the reasons: a git operation in progress in the code root; of this session's own dispatches, an ended one with an open routing attempt or an implementer's hand-back without a commit row, unless a later one of the same task runs;
its manager messages since the opt-in without a \`msg\` row. A check that could not be made is a reason.

rec, the input, every key optional; a node is an id'd section \`<doc>#<id>\` or \`req:<n>\`:
  {"msgs":    {"<session8>.<record8>": null | [<item>, ...]},
   "title":   {"req:<n>": "<short title>"},
   "state":   {"<node>": "queued" | "held <blocker>" | "ask <question>" | "manager <action>" | "dropped <date> <why>" | null},
   "away":    {"<doc or node>": "<what -- why -- evidence>" | null},
   "commits": {"<node>": "<sha or unique prefix>"},
   "close":   {"<dispatch id or unique suffix>" | "<node>": "<reason or outcome>"},
   "resolve": {"<dispatch id or unique suffix>": "<reason>"},
   "fold":    {"req:<duplicate>": "req:<n>"}}
  msgs     every manager message once, by key; null = it opens and decides nothing. The key must be a message of a local transcript since the opt-in. An item is one of:
           {"text": "<request>", "title"?: "<short title>", "new"?: "<why no earlier request covers it>"}   a new request. Refused without \`new\` when an earlier one, closed ones too, reads like it, or when it has a \`record\`
           {"ref": "req:<n>", "text"?: "<new wording>", "record"?: "<decision>"}   an existing request; without \`record\` a question about it, which decides nothing
           {"text": "<part>", "title"?: "<short title>", "from": "req:<n>"}   a part of an open request, at least two per call: they take its messages and it closes
           each also takes "record" with "at": "<section>" (the decision becomes the last line of that section and closes nothing) and "also": ["<key>"] (earlier messages that belong to the request)
  title    sets or replaces an existing request's title; needs no message
  state    null = none: landed, or no longer tracked
  away     a decision taken while the manager is away, dated today; null = reviewed
  commits  the latest row of a node wins. A landed one closes the item's routing attempt when it has one handed-back implementer task of one dispatch
  close    ends a running dispatch nothing else will end, every running one of a node, or a request; an outcome that says landed, merged, released or done needs a landed commit or a live doc that cites the request
  resolve  clears a dispatch's anomaly; for one since the opt-in the reason names a request: \`manager, req:<n>\`
  fold     a duplicate closes, its messages and decisions move to the other request
Texts are one line. Any error: exit 2, all of them listed, nothing written. Printed: a line per change, under a new decision the request's earlier ones, \`?\` for requests near a new one, what a landing leaves owed, anomalies of the touched nodes.
A finished \`migration: incremental\` loses its line in docs/${DOCS_TABLE.OPT_IN}.

init makes docs/${DOCS_TABLE.PRIVATE} with its own repository, the marker docs/${DOCS_TABLE.OPT_IN} and the ledger's \`optin\` row, and keeps the directory out of the project's git through info/exclude. A second run changes nothing it finds done.
On a dispatch-only project it turns the full layout on; \`docs\` is added to .external-roots, so your own docs stay read-only to the tools. Ledger, requests and states carry over.
Refused, nothing written: an old layout, a private-only name in public docs/, --gate without a git work tree or on a hook that is no shell script, --layout off with --gate or over live docs. A step that fails restores what the run changed.

Reads: docs/, the ledger, git of the code root, the routing log and state notes under ~/.agent-pm-kit; rec and --clean also local session transcripts
Writes: rec: the ledger, a decision line in a section, the finished \`migration:\` line, a closed routing attempt and its state note; init: docs/${DOCS_TABLE.PRIVATE}, info/exclude, with --gate the pre-commit hook
Default: mutating

  --filter GROUP  only this group, uncapped; repeatable
  --plan DOC      only the items of one doc
  --max-chars N   output bound, default ${MAX_CHARS}; 0 = none
  --json          {groups: {group: [line]}, hidden: {group: N}, git_runner, items: [{id, type, title, text, state, state_text, since, opened, decision, at, messages}]}
  --messages      with --json: add ts and text (or why) from local transcripts to each item's messages
  --session ID    the full id of the calling PM session
  --gate          also install the pre-commit gate (git_hooks.mjs --init)
  --layout off    dispatch-only: requests, item states and the Stop gate; no docs corpus, drift or hidden notes
  --work ID       the item a brief works on: must be an id'd section or a request
`;

const flag = { type: "boolean" } as const,
  text = { type: "string" } as const;
const COMMANDS = {
  show: { usage: "docs_state.mjs show [--filter GROUP]... [--plan DOC] [--max-chars N] [--json [--messages]] | --clean --session ID", options: { filter: { type: "string", multiple: true }, plan: text, "max-chars": text, json: flag, messages: flag, clean: flag, session: text } },
  context: { usage: "docs_state.mjs context [--work ID] [ID...]", args: [0, Infinity], options: { work: text } },
  init: { usage: "docs_state.mjs init [--gate] [--layout off]", options: { gate: flag, layout: text } },
  rec: { usage: "docs_state.mjs rec < input.json" },
} satisfies Record<string, Command>;

function readInput(): unknown {
  try {
    return JSON.parse(readHookStdin(true));
  } catch (e) {
    throw refusal(`stdin is not JSON: ${(e as Error).message}`);
  }
}

export const main = (argv: readonly string[]): Promise<number> =>
  exitCode(async () => {
    const parsed = parseCommand(argv, COMMANDS);
    if (!parsed) {
      process.stdout.write(HELP);
      return 0;
    }
    const { command, args, values: v } = parsed;
    if (command === "rec") {
      say((await record(requireRoot(), readInput())).join("\n"));
      if (ownSession() === null) process.stderr.write(`${SEAT_UNKNOWN}\n`);
      return 0;
    }
    if (command === "init") {
      if (v.layout !== undefined && v.layout !== "off") throw new UsageError(`--layout ${v.layout}: only \`off\`; without it the full layout`);
      say((await init(requireRoot(), { gate: v.gate === true, off: v.layout === "off" })).join("\n"));
      return 0;
    }
    if (command === "context") {
      for (const line of await briefProblems(requireRoot(), v.work as string | undefined, args)) say(line);
      return 0;
    }
    const session = v.session as string | undefined,
      asked = (v.filter ?? []) as unknown as Group[],
      bound = String(v["max-chars"] ?? MAX_CHARS),
      unknown = asked.filter((n) => !NAMES.includes(n));
    if (v.clean && !session) throw new UsageError("--clean needs --session <this PM session's full id> (the SessionStart injection names it)");
    if (v.messages && !v.json) throw new UsageError("--messages needs --json");
    if (unknown.length) throw new UsageError(`--filter ${unknown.join(", ")}: one of ${NAMES.join(", ")}`);
    if (!/^\d+$/.test(bound)) throw new UsageError(`--max-chars ${bound}: a number of characters, 0 = no bound`);
    const g = build(requireRoot());
    if (v.clean) {
      const reasons = await cleanReasons(g, session!);
      say(reasons.join("\n") || "clean");
      return reasons.length ? 1 : 0;
    }
    const plan = v.plan ? lookup(g, v.plan as string) : null;
    if (v.plan && !g.is(plan, "doc")) throw new UsageError(`--plan ${v.plan}: not a doc of the graph`);
    if (v.json) {
      const { shown, items } = await showData(g, asked, Number(bound), plan, { messages: v.messages === true });
      say(JSON.stringify({ groups: Object.fromEntries(shown.map((s) => [s.group, s.lines])), hidden: Object.fromEntries(shown.map((s) => [s.group, s.hidden])), git_runner: (await gitRunner(g.code)).name, items }, null, 1));
    } else say(showText(await show(g, asked, Number(bound), plan)));
    return 0;
  });
