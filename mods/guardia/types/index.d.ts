// The role signs guardia keeps with the conversation (CRE-GRD-STATE-2), so rule 3
// knows them after a compaction or past the 4096 newest messages. `summaries`
// names the compaction summaries whose transcript was walked before it was
// compacted (summaryKey in hooks/rolestate.ts): their own text is not walked.
export type KeptRole = {
  v: 1
  orchestrator: boolean
  firm: boolean
  weak: boolean
  summaries: string[]
}

declare module 'claude-code' {
  interface PluginState {
    guardia: { role: KeptRole }
  }
}
