import type { KeptRole } from '../types'
import { isCompactionSummary, NO_SIGNS, roleSigns, type RoleSigns } from './rules.ts'

// Rule 3's role kept in the mod's state (CRE-GRD-STATE-2). Pure: register.ts
// reads and writes it with `$.state`, always with `lasts: "transcript"`.

export const MAX_SUMMARIES = 8

// A compaction summary's name: FNV-1a (32 bits) of its text, `\r` dropped, and
// its length. It only says whether a summary is one a compaction recorded.
export function summaryKey(text: string): string {
  const t = text.replace(/\r/g, '')
  let h = 0x811c9dc5
  for (let i = 0; i < t.length; i++) {
    h ^= t.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return `${h.toString(16).padStart(8, '0')}:${t.length}`
}

const KEY = /^[0-9a-f]{8}:\d+$/
const FIELDS = ['firm', 'orchestrator', 'summaries', 'v', 'weak']

// The kept value in exactly the form this version writes, or undefined.
export function asKeptRole(value: unknown): KeptRole | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const v = value as Record<string, unknown>
  if (Object.keys(v).sort().join() !== FIELDS.join()) return undefined
  if (v.v !== 1 || typeof v.orchestrator !== 'boolean' || typeof v.firm !== 'boolean' || typeof v.weak !== 'boolean') return undefined
  const s = v.summaries
  if (!Array.isArray(s) || s.length > MAX_SUMMARIES || !s.every(k => typeof k === 'string' && KEY.test(k))) return undefined
  return { v: 1, orchestrator: v.orchestrator, firm: v.firm, weak: v.weak, summaries: [...s] }
}

// The signs of the kept value plus those of the user messages' texts. A
// compaction summary the kept value names is not walked: its transcript was
// walked whole when it was compacted, each sign classified there from its
// original, so the summary's quotes add nothing truer. Any other summary is
// walked as roleOf walks it. With no kept value this is roleOf's own walk.
export function foldRole(kept: KeptRole | undefined, texts: string[]): RoleSigns {
  const covered = new Set(kept?.summaries ?? [])
  const read = covered.size === 0 ? texts : texts.filter(t => !(isCompactionSummary(t) && covered.has(summaryKey(t))))
  return roleSigns(read, kept ?? NO_SIGNS)
}

// The summaries the value names that the transcript still shows, in its order.
// A compaction keeps these and adds its own: the names of summaries no longer
// shown (an earlier `precompute` result replaced by a later one) go, so a run
// of precomputes never pushes out the summary in force. A dropped one that the
// engine still installed is walked as today (fails closed).
export function liveSummaries(kept: KeptRole | undefined, texts: string[]): string[] {
  const named = new Set(kept?.summaries ?? [])
  return [...new Set(texts.filter(isCompactionSummary).map(summaryKey).filter(k => named.has(k)))]
}

// The value to keep: the signs and the summaries already covered, the newest
// one added last (at most MAX_SUMMARIES, oldest dropped).
export function keptRole(signs: RoleSigns, summaries: string[], added?: string): KeptRole {
  const list = added === undefined ? summaries : [...summaries.filter(k => k !== added), added]
  return { v: 1, orchestrator: signs.orchestrator, firm: signs.firm, weak: signs.weak, summaries: list.slice(-MAX_SUMMARIES) }
}

export const sameKept = (a: KeptRole, b: KeptRole) =>
  a.orchestrator === b.orchestrator && a.firm === b.firm && a.weak === b.weak &&
  a.summaries.length === b.summaries.length && a.summaries.every((k, i) => k === b.summaries[i])

export const isEmptyKept = (k: KeptRole) => !k.orchestrator && !k.firm && !k.weak && k.summaries.length === 0
