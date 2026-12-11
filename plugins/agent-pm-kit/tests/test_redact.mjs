// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { nameRe, redactor } from "../lib/redact.ts";

test("host names match whole tokens", () => {
  assert.equal(redactor({ home: "", env: {}, host: "Mac" })("macOS 15 on Mac (mac); host=MAC."), "macOS 15 on <name> (<name>); host=<name>.");
  assert.equal(nameRe("Mac").test("macOS 15 / Darwin"), false);
});

test("other homes and email are redacted", () => {
  const redact = redactor({ home: "", env: {}, host: "" });
  for (const input of ["C:\\Users\\" + "someone\\x", "/home/" + "someone/x", "/Users/" + "someone/x", "x@" + "y.io"]) {
    const output = redact(input);
    assert.ok(!output.includes("someone") && !output.includes("y.io"));
  }
});

test("account names are masked in paths and identity fields, not prose", () => {
  const redact = redactor({ home: path.join(os.tmpdir(), "user"), env: { USERNAME: "user", USER: "user" }, host: "" });
  const prose = "the user skill, `user` label, user-level, a user said";
  assert.equal(redact(prose), prose);
  assert.equal(redact("/c/Users/user/notes.md and x\\user\\y"), "/c/Users/<name>/notes.md and x\\<name>\\y");
  assert.equal(redact('USERNAME=user "user": "user" account: user'), 'USERNAME=<name> "user": "<name>" account: <name>');
});

test("home, email, identifiers and tokens are redacted", () => {
  const home = path.join(os.tmpdir(), "fixture-account");
  const token = "sk-" + "ant-abcdefghijkl";
  const values = [home, "a.b@example.org", "7bc0261905eb", "0e69b4ff-1111-4222-8333-444455556666", token];
  const output = redactor({ home, env: {}, host: "" })(`${home}/mark ${values.slice(1).join(" ")}`);
  for (const expected of ["~/mark", "<email>", "<hex>", "<uuid>", "<token>"]) assert.ok(output.includes(expected));
  for (const value of values) assert.ok(!output.includes(value));
});

test("Unicode accounts and literal dollar sequences in homes", () => {
  const redact = redactor({ home: path.join(os.tmpdir(), "José"), env: {}, host: "" });
  assert.equal(redact("/c/Users/José/x"), "/c/Users/<name>/x");
  const home = "C:\\Users\\" + "a$&b";
  assert.equal(redactor({ home, env: {}, host: "" })(`${home}\\mark`), "~\\mark");
});
