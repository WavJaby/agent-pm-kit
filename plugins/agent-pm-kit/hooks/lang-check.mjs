// SPDX-License-Identifier: MIT
// Entry (hooks.json Stop): `node lang-check.mjs [--log PATH]`. The code is lib/lang-check.ts.
import { main } from "../lib/lang-check.ts";
import { platformOf } from "../lib/platform/index.ts";

main(platformOf(process.argv));
