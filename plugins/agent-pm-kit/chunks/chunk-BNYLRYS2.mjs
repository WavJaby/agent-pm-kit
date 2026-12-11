// plugins/agent-pm-kit/lib/options.mjs
var BCP47 = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8})*$/;
function replyLanguage(env = process.env) {
  const v = (env.CLAUDE_PLUGIN_OPTION_REPLY_LANGUAGE ?? "").trim();
  return BCP47.test(v) ? v : "";
}

export {
  replyLanguage
};
//# sourceMappingURL=chunk-BNYLRYS2.mjs.map
