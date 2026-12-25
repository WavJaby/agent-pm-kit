// SPDX-License-Identifier: MIT
// What the entry of a docs tool does around its work: arguments, --help, exit codes. 0 done, 1 refused or findings, 2 usage.
import { parseArgs, type ParseArgsConfig } from "node:util";
import { Refusal } from "./project.ts";

type Options = NonNullable<ParseArgsConfig["options"]>;
export type Args = { values: Record<string, string | boolean | string[] | undefined>; positionals: string[] };
/** args: least and most positional arguments after the command name. */
export type Command = { usage: string; options?: Options; args?: readonly [number, number] };
export type Parsed = { command: string; args: string[]; values: { [name: string]: string | boolean | undefined } };
/** A call the tool cannot read: usage on stderr, exit 2. */
export class UsageError extends Error {}

export const say = (line: string): void => {
  process.stdout.write(`${line}\n`);
};
export const DRY_RUN = "Dry run. Nothing changed. Pass --write to apply.";

function parse(argv: readonly string[], options: Options): Args {
  try {
    return parseArgs({ args: [...argv], options: { ...options, help: { type: "boolean", short: "h" } }, allowPositionals: true, strict: true }) as Args;
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
}

function checkCount(name: string, args: readonly string[], { usage, args: [least, most] = [0, 0] }: Command): void {
  if (args.length < least || args.length > most) throw new UsageError(`${name}${args.length} arguments\nusage: ${usage}`);
}

/** A tool of commands. argv = a command name, its arguments and options in any order; common: options every command takes. null = help was asked for. */
export function parseCommand(argv: readonly string[], commands: Readonly<Record<string, Command>>, common: Options = {}): Parsed | null {
  const parsed = parse(argv, Object.assign({}, common, ...Object.values(commands).map((c) => c.options ?? {})));
  const values = parsed.values as Parsed["values"],
    [command, ...args] = parsed.positionals;
  if (values.help) return null;
  const names = Object.keys(commands).join(", ");
  if (command === undefined) throw new UsageError(`a command is required: ${names}`);
  if (!Object.hasOwn(commands, command)) throw new UsageError(`unknown command '${command}': one of ${names}`);
  const spec = commands[command]!;
  const foreign = Object.keys(values).find((v) => !Object.hasOwn(common, v) && !Object.hasOwn(spec.options ?? {}, v));
  if (foreign !== undefined) throw new UsageError(`${command} takes no --${foreign}\nusage: ${spec.usage}`);
  checkCount(`${command}: `, args, spec);
  return { command, args, values };
}

/** parseCommand for a tool without commands. */
export function parseOptions(argv: readonly string[], spec: Command): Omit<Parsed, "command"> | null {
  const { values, positionals: args } = parse(argv, spec.options ?? {});
  if (values.help) return null;
  checkCount("", args, spec);
  return { args, values: values as Parsed["values"] };
}

/** Runs a tool's body -> its exit code; a Refusal or a usage error (after `usage`, when given) ends as its message on stderr, any other error keeps its stack. */
export async function exitCode(body: () => number | Promise<number>, usage = ""): Promise<number> {
  try {
    return await body();
  } catch (e) {
    if (!(e instanceof Refusal || e instanceof UsageError)) throw e;
    process.stderr.write(e instanceof UsageError && usage ? `${usage}\nerror: ${e.message}\n` : `${e.message}\n`);
    return e instanceof UsageError ? 2 : 1;
  }
}

/** A tool of options only. help: its first line is the usage. */
export const runCli = (help: string, options: Options, argv: readonly string[], body: (args: Args) => number | Promise<number>): Promise<number> =>
  exitCode(() => {
    const args = parse(argv, options);
    if (!args.values.help) return body(args);
    process.stdout.write(help);
    return 0;
  }, help.split("\n", 1)[0]);
