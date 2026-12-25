// SPDX-License-Identifier: MIT
// What the entry of a docs tool does around its work: arguments, --help, exit codes. 0 done, 1 refused or findings, 2 usage.
import { parseArgs, type ParseArgsConfig } from "node:util";
import { Refusal } from "./project.ts";

type Options = NonNullable<ParseArgsConfig["options"]>;
export type Args = { values: Record<string, string | boolean | string[] | undefined>; positionals: string[] };
/** A call the tool cannot read: usage on stderr, exit 2. */
export class UsageError extends Error {}

export const say = (line: string): void => { process.stdout.write(`${line}\n`); };
export const DRY_RUN = "Dry run. Nothing changed. Pass --write to apply.";

/** help: its first line is the usage. body -> exit code; a Refusal prints its message, any other error keeps its stack. */
export async function runCli(help: string, options: Options, argv: readonly string[], body: (args: Args) => number | Promise<number>): Promise<number> {
  try {
    let args: Args;
    try {
      args = parseArgs({ args: [...argv], options: { ...options, help: { type: "boolean", short: "h" } }, allowPositionals: true, strict: true }) as Args;
    } catch (e) {
      throw new UsageError((e as Error).message);
    }
    if (args.values.help) {
      process.stdout.write(help);
      return 0;
    }
    return await body(args);
  } catch (e) {
    if (e instanceof UsageError) {
      process.stderr.write(`${help.split("\n", 1)[0]}\nerror: ${e.message}\n`);
      return 2;
    }
    if (!(e instanceof Refusal)) throw e;
    process.stderr.write(`${e.message}\n`);
    return 1;
  }
}
