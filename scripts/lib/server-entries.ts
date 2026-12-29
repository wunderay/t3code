// The Windows sidecar repacks the server bundle. Live builds also load entries directly by name.
export const serverEntries = {
  bin: "src/bin.ts",
  server: "src/server.ts",
  "claude-history-worker": "src/claude-history-worker.ts",
  // For hot/LiveBuilds.ts, which runs both from a copy of this folder. Neither source
  // may start with "#!": the banner below does.
  "live-build": "src/hot/liveBuild.ts",
  "install-client-patch": "../../scripts/install-client-patch.ts",
};
