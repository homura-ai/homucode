import { WS_METHODS } from "@t3tools/contracts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";

import { connectionAtomRuntime } from "../connection/runtime";

export const agentSessionScan = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:agent-sessions:scan",
  tag: WS_METHODS.agentSessionsScan,
  staleTimeMs: 30_000,
  idleTtlMs: 5 * 60_000,
});

export const agentSessionImport = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:agent-sessions:import",
  tag: WS_METHODS.agentSessionsImport,
});

export const threadTranscriptImport = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:threads:import-transcript",
  tag: WS_METHODS.threadsImportTranscript,
});

export const threadBundleExport = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:threads:export-bundle",
  tag: WS_METHODS.threadsExportBundle,
});

export const threadBundleImport = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:threads:import-bundle",
  tag: WS_METHODS.threadsImportBundle,
});
