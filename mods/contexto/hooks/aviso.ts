// Pure logic of the mod: nothing here touches the engine, so the tests feed it plain values.

export const WINDOW_NATIVE = 400_000 // `auto` auto-compact window of a native-1M model
export const WINDOW_SMALL = 200_000
export const WINDOW_FULL = 1_000_000
export const REPEAT_AT = 95
export const DEFAULT_WARN = 70
export const DEFAULT_HANDOFF = 85

export type Level = 'warn' | 'handoff' | 'repeat'
export type Sent = { warn: boolean; handoff: boolean; repeat: boolean }
export const FRESH: Sent = { warn: false, handoff: false, repeat: false }

// A whole percent 1..100 from an environment value; anything else gives the default.
export function threshold(raw: string | undefined, fallback: number): number {
  const n = Number(raw)
  return raw !== undefined && raw.trim() !== '' && Number.isInteger(n) && n >= 1 && n <= 100 ? n : fallback
}

// What the last assistant message of the transcript says about the context.
export type Reading = { tokens: number; model?: string }

// Walks the tail of a JSONL transcript from the end. The first record that tells the
// context size wins: an assistant `usage` (input + cache written + cache read, the status
// line's `total_input_tokens`) or a `compact_boundary` (its `postTokens`, valid until the
// next response). Lines that do not parse (the cut first line, a broken one) are skipped.
export function readTail(text: string): Reading | undefined {
  const lines = text.split('\n')
  let afterBoundary: number | undefined // postTokens of a compaction newer than any usage; the model comes from the record before it
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!.trim()
    if (line === '') continue
    let rec: any
    try { rec = JSON.parse(line) } catch { continue }
    if (rec === null || typeof rec !== 'object') continue
    if (afterBoundary === undefined && rec.type === 'system' && rec.subtype === 'compact_boundary') {
      const post = rec.compactMetadata?.postTokens
      if (typeof post === 'number' && post >= 0) afterBoundary = post
      continue
    }
    if (rec.type !== 'assistant' || rec.isSidechain === true) continue
    const model = typeof rec.message?.model === 'string' ? rec.message.model : undefined
    if (afterBoundary !== undefined) {
      if (model !== undefined) return { tokens: afterBoundary, model }
      continue
    }
    const u = rec.message?.usage
    if (u === null || typeof u !== 'object') continue
    const tokens = (num(u.input_tokens) ?? 0) + (num(u.cache_creation_input_tokens) ?? 0) + (num(u.cache_read_input_tokens) ?? 0)
    if (tokens <= 0) continue
    return { tokens, model }
  }
  return afterBoundary === undefined ? undefined : { tokens: afterBoundary }
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

// Models with a native 1M window (their `auto` window is 400K): Fable, Sonnet 5+, Haiku 5+, Opus 4.7+.
export function isNative1M(model: string | undefined): boolean {
  if (model === undefined) return false
  if (/fable/i.test(model)) return true
  // Version numbers have 1–2 digits: a longer number is a date (`claude-opus-4-20250514`), and the
  // old `claude-3-5-haiku-20241022` names carry the family after the version, so they do not match.
  const m = /claude-(sonnet|haiku|opus)-(\d{1,2})(?:-(\d{1,2}))?(?!\d)/i.exec(model)
  if (m === null) return false
  const major = Number(m[2])
  const minor = m[3] === undefined ? 0 : Number(m[3])
  if (/opus/i.test(m[1]!)) return major > 4 || (major === 4 && minor >= 7)
  return major >= 5
}

export type WindowInput = {
  tokens: number
  model?: string
  envWindow?: string // CLAUDE_CODE_AUTO_COMPACT_WINDOW
  disable1M?: string // CLAUDE_CODE_DISABLE_1M_CONTEXT
  settingsWindow?: number // modelSettings[model].autoCompactWindow
}

// The auto-compact window the status line's percentage is relative to (since 2.1.336).
// Order: environment variable, modelSettings, 200K when 1M is disabled, 400K for a native-1M
// model, else 200K. A reading above the window means the window is larger: 1M.
export function windowFor(i: WindowInput): number {
  const env = Number(i.envWindow)
  let w: number
  if (i.envWindow !== undefined && Number.isFinite(env) && env >= 1000) w = env
  else if (i.settingsWindow !== undefined && Number.isFinite(i.settingsWindow) && i.settingsWindow >= 1000) w = i.settingsWindow
  else if (i.disable1M !== undefined && i.disable1M !== '' && i.disable1M !== '0' && i.disable1M.toLowerCase() !== 'false') w = WINDOW_SMALL
  else w = isNative1M(i.model) ? WINDOW_NATIVE : WINDOW_SMALL
  return i.tokens > w ? Math.max(WINDOW_FULL, w) : w
}

export const percentOf = (tokens: number, window: number) => Math.round((tokens * 100) / window)

// With a 200K window compaction comes at ~83 %, before an 85 % hand-off line could be of use.
export const HANDOFF_AT_200K = 80
export const handoffFor = (handoffAt: number, window: number) => (window <= WINDOW_SMALL ? Math.min(handoffAt, HANDOFF_AT_200K) : handoffAt)

// Which warning is due at `percent`, and the state to keep. One message per call: the highest
// level reached and not yet sent; lower levels are marked as sent with it. The state rearms
// when the percentage falls 20 points under the warning threshold (a compaction).
export function decide(percent: number, sent: Sent, warnAt: number, handoffAt: number): { level?: Level; sent: Sent } {
  if (percent < Math.max(1, warnAt - 20)) return { sent: FRESH }
  if (percent >= REPEAT_AT && !sent.repeat) {
    const again = sent.handoff
    return { level: again ? 'repeat' : 'handoff', sent: { warn: true, handoff: true, repeat: true } }
  }
  if (percent >= handoffAt && !sent.handoff) return { level: 'handoff', sent: { warn: true, handoff: true, repeat: sent.repeat } }
  if (percent >= warnAt && !sent.warn) return { level: 'warn', sent: { ...sent, warn: true } }
  return { sent }
}

const HANDOFF_DOC = 'C:\\repos\\creador\\templates\\handoff.md'
const HANDOFF_ORQ = 'C:\\repos\\creador\\skills\\orquestador\\traspaso.md'

export function message(level: Level, percent: number): string {
  const head = `Contexto al ${percent} %.`
  if (level === 'warn') {
    return `${head} Avisa al responsable en tu respuesta de que el contexto va al ${percent} %, termina solo la etapa en curso y no empieces otra.`
  }
  const again = level === 'repeat' ? ' Ya se avisó del traspaso: sigue sin avanzar.' : ''
  return `${head}${again} Deja de avanzar y entrega ya el bloque de traspaso para pegar en un chat nuevo, según ${HANDOFF_DOC}; si eres orquestador, según ${HANDOFF_ORQ}: espera a que tu trabajador cierre la etapa en curso y no lances otra.`
}
