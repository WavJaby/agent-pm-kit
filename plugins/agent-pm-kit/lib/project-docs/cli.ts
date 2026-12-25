// SPDX-License-Identifier: MIT
// Command line of the docs tools: one argument parser and one way to stop. Exit codes: 0, 1 = refused or found something, 2 = usage error.
import { parseArgs, type ParseArgsConfig } from "node:util";
import { Refusal } from "./project.ts";

type Options = NonNullable<ParseArgsConfig["options"]>;
/** args: least and most positional arguments after the command name. */
export type Command = { usage: string; options?: Options; args?: readonly [number, number] };
export type Parsed = { command: string; args: string[]; values: { [name: string]: string | boolean | undefined } };

export class UsageError extends Error {}

type Values = Parsed["values"];

/** null = help was asked for. */
function read(argv: readonly string[], options: Options): { values: Values; positionals: string[] } | null {
  try {
    const { values, positionals } = parseArgs({ args: [...argv], options: { help: { type: "boolean", short: "h" }, ...options }, allowPositionals: true, strict: true });
    return values.help ? null : { values: values as Values, positionals };
  } catch (e) { throw new UsageError((e as Error).message); }
}

function checkCount(name: string, args: readonly string[], { usage, args: [least, most] = [0, 0] }: Command): void {
  if (args.length < least || args.length > most) throw new UsageError(`${name}${args.length} arguments\nusage: ${usage}`);
}

/** argv = a command name, its arguments and options in any order; common: options every command takes. null = help was asked for. */
export function parseCommand(argv: readonly string[], commands: Readonly<Record<string, Command>>, common: Options = {}): Parsed | null {
  const parsed = read(argv, Object.assign({}, common, ...Object.values(commands).map((c) => c.options ?? {})));
  if (!parsed) return null;
  const { values, positionals: [command, ...args] } = parsed, names = Object.keys(commands).join(", ");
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
  const parsed = read(argv, spec.options ?? {});
  if (!parsed) return null;
  checkCount("", parsed.positionals, spec);
  return { args: parsed.positionals, values: parsed.values };
}

/** Runs a tool's body -> its exit code; a Refusal or a usage error ends as its message on stderr, any other error with its stack. */
export async function runCli(body: () => Promise<number>): Promise<number> {
  try {
    return await body();
  } catch (e) {
    if (!(e instanceof Refusal || e instanceof UsageError)) throw e;
    process.stderr.write(`${e.message}\n`);
    return e instanceof UsageError ? 2 : 1;
  }
}

export const print = (line: string): void => { process.stdout.write(`${line}\n`); };
