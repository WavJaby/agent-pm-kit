// First import of every built entry (tools/build_plugin.ts injects it; sources never import .ts, Node < 22.18 cannot load one).
// It evaluates before any chunk, so a chunk using a newer API never runs on an old Node.
// NODE_MIN is the user floor; the build checks it against the esbuild target (node22).
export const NODE_MIN = 22;

const major = Number(process.versions.node.split(".")[0]);
if (!process.versions.bun && major < NODE_MIN) {
  process.stderr.write(`agent-pm-kit: Node ${NODE_MIN} or newer is required (found v${process.versions.node}); hooks are off until Node is updated: https://nodejs.org\n`);
  process.exit(1);
}
