import {
  Refusal
} from "./chunk-2RD2VYHF.mjs";

// plugins/agent-pm-kit/lib/project-docs/cli.ts
import { parseArgs } from "node:util";
var UsageError = class extends Error {
};
var say = (line) => {
  process.stdout.write(`${line}
`);
};
var DRY_RUN = "Dry run. Nothing changed. Pass --write to apply.";
function parse(argv, options) {
  try {
    return parseArgs({ args: [...argv], options: { ...options, help: { type: "boolean", short: "h" } }, allowPositionals: true, strict: true });
  } catch (e) {
    throw new UsageError(e.message);
  }
}
function checkCount(name, args, { usage, args: [least, most] = [0, 0] }) {
  if (args.length < least || args.length > most) throw new UsageError(`${name}${args.length} arguments
usage: ${usage}`);
}
function parseCommand(argv, commands, common = {}) {
  const parsed = parse(argv, Object.assign({}, common, ...Object.values(commands).map((c) => c.options ?? {})));
  const values = parsed.values, [command, ...args] = parsed.positionals;
  if (values.help) return null;
  const names = Object.keys(commands).join(", ");
  if (command === void 0) throw new UsageError(`a command is required: ${names}`);
  if (!Object.hasOwn(commands, command)) throw new UsageError(`unknown command '${command}': one of ${names}`);
  const spec = commands[command];
  const foreign = Object.keys(values).find((v) => !Object.hasOwn(common, v) && !Object.hasOwn(spec.options ?? {}, v));
  if (foreign !== void 0) throw new UsageError(`${command} takes no --${foreign}
usage: ${spec.usage}`);
  checkCount(`${command}: `, args, spec);
  return { command, args, values };
}
function parseOptions(argv, spec) {
  const { values, positionals: args } = parse(argv, spec.options ?? {});
  if (values.help) return null;
  checkCount("", args, spec);
  return { args, values };
}
async function exitCode(body, usage = "") {
  try {
    return await body();
  } catch (e) {
    if (!(e instanceof Refusal || e instanceof UsageError)) throw e;
    process.stderr.write(e instanceof UsageError && usage ? `${usage}
error: ${e.message}
` : `${e.message}
`);
    return e instanceof UsageError ? 2 : 1;
  }
}
var runCli = (help, options, argv, body) => exitCode(() => {
  const args = parse(argv, options);
  if (!args.values.help) return body(args);
  process.stdout.write(help);
  return 0;
}, help.split("\n", 1)[0]);

export {
  UsageError,
  say,
  DRY_RUN,
  parseCommand,
  parseOptions,
  exitCode,
  runCli
};
//# sourceMappingURL=chunk-5RCVHQXE.mjs.map
