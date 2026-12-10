import type { EngineInterface, Register } from 'claude-code'
import {
  DEFAULT_HANDOFF, DEFAULT_WARN, FRESH, decide, handoffFor, message, percentOf, readTail, threshold, windowFor,
} from './aviso.ts'
import type { Sent } from './aviso.ts'

// CRE-CTX-AVISO-1: tells the model its context percentage. The hook reads the last assistant
// `usage` from the transcript (the same figure as the status line's `total_input_tokens`) and, on
// crossing a threshold, hands the model one `additionalContext` line. No turn is forced (no Stop hook).
// Any failure or missing figure ends silently: the hook never blocks or changes anything else.

const FIRST_READ = 256 * 1024
const SECOND_READ = 3 * 1024 * 1024 // under $.fs.read's 4 MiB limit

async function tail($: EngineInterface, path: string) {
  const { size } = await $.fs.stat(path)
  for (const length of [FIRST_READ, SECOND_READ]) {
    const offset = Math.max(0, size - length)
    const found = readTail(await $.fs.read(path, { offset, length: size - offset }))
    if (found !== undefined || offset === 0) return found
  }
  return undefined
}

async function json($: EngineInterface, path: string): Promise<any> {
  try { return JSON.parse(await $.fs.read(path)) } catch { return undefined }
}

// modelSettings[model].autoCompactWindow: the user's settings, then the project's, then its local ones.
async function settingsWindow($: EngineInterface, cwd: string | undefined, model: string | undefined) {
  if (model === undefined) return undefined
  // The user's folder: CLAUDE_CONFIG_DIR, else USERPROFILE\.claude, else HOME/.claude (a MSYS-style HOME,
  // `/c/…`, is no native path, so it comes last). The first that reads as JSON is the one.
  const config = await $.env.get('CLAUDE_CONFIG_DIR')
  const profile = await $.env.get('USERPROFILE')
  const home = await $.env.get('HOME')
  const user = [config && `${config}/settings.json`, profile && `${profile}/.claude/settings.json`, home && `${home}/.claude/settings.json`]
  let found: number | undefined
  for (const file of user) {
    if (!file) continue
    const settings = await json($, file)
    if (settings === undefined) continue
    const w = settings?.modelSettings?.[model]?.autoCompactWindow
    if (typeof w === 'number') found = w
    break
  }
  for (const file of [cwd && `${cwd}/.claude/settings.json`, cwd && `${cwd}/.claude/settings.local.json`]) {
    if (!file) continue
    const w = (await json($, file))?.modelSettings?.[model]?.autoCompactWindow
    if (typeof w === 'number') found = w
  }
  return found
}

async function stateFile($: EngineInterface, sessionId: string) {
  const tmp = (await $.env.get('TEMP')) ?? (await $.env.get('TMPDIR')) ?? '/tmp'
  return `${tmp}/creador-contexto/${sessionId}.json`
}

async function due($: EngineInterface, e: { session_id?: string; transcript_path?: string; cwd?: string }) {
  if (typeof e.session_id !== 'string' || !/^[A-Za-z0-9_-]+$/.test(e.session_id)) return undefined
  if (typeof e.transcript_path !== 'string' || e.transcript_path === '') return undefined
  const reading = await tail($, e.transcript_path)
  if (reading === undefined) return undefined

  const window = windowFor({
    tokens: reading.tokens,
    model: reading.model,
    envWindow: await $.env.get('CLAUDE_CODE_AUTO_COMPACT_WINDOW'),
    disable1M: await $.env.get('CLAUDE_CODE_DISABLE_1M_CONTEXT'),
    settingsWindow: await settingsWindow($, e.cwd, reading.model),
  })
  const percent = percentOf(reading.tokens, window)
  const warnAt = threshold(await $.env.get('CREADOR_CTX_AVISO'), DEFAULT_WARN)
  const handoffAt = handoffFor(threshold(await $.env.get('CREADOR_CTX_TRASPASO'), DEFAULT_HANDOFF), window)

  // The state's version comes first, then its content: the write below holds only while nobody
  // else wrote in between, so two parallel PostToolUse calls never both warn.
  const file = await stateFile($, e.session_id)
  let version: number | undefined = 0 // 0: no state yet
  try { version = (await $.fs.stat(file)).version } catch { version = 0 }
  let sent: Sent = FRESH
  if (version !== 0) {
    try {
      const saved = JSON.parse(await $.fs.read(file))
      if (saved && typeof saved === 'object') sent = { warn: saved.warn === true, handoff: saved.handoff === true, repeat: saved.repeat === true }
    } catch { /* unreadable state counts as none */ }
  }

  const verdict = decide(percent, sent, warnAt, handoffAt)
  if (verdict.sent.warn !== sent.warn || verdict.sent.handoff !== sent.handoff || verdict.sent.repeat !== sent.repeat) {
    const text = JSON.stringify(verdict.sent)
    // A state that stands at no version (a hook answered without it) cannot be conditioned: plain write.
    const done = version === undefined ? (await $.fs.write(file, text), { isSet: true }) : await $.fs.write(file, text, { ifVersion: version })
    if (done?.isSet === false) return undefined // another call took this warning
  }
  return verdict.level === undefined ? undefined : message(verdict.level, percent)
}

async function warn($: EngineInterface, e: any, next: (e: any) => Promise<any>) {
  const result = await next(e)
  // A call inside a subagent (agent_id) must not read, warn or mark anything: the warning is for the main chat.
  if (typeof e?.agent_id === 'string') return result
  let text: string | undefined
  try { text = await due($, e) } catch { return result }
  return text === undefined ? result : { ...result, additionalContext: [...(result?.additionalContext ?? []), text] }
}

export const register: Register = (on, _options) => {
  on('classic.UserPromptSubmit', warn)
  on('classic.PostToolUse', warn)
}
