import { expect, mock, test } from 'claude-code/testing'
import { handoffFor, isNative1M, percentOf, threshold, windowFor } from '../hooks/aviso.ts'

// CRE-CTX-AVISO-1. The world beneath the mod is an in-memory disk (fs.stat / fs.read / fs.write) and
// `mock.env`; the transcripts are plain ASCII JSONL, so one character is one byte.

const SONNET = 'claude-sonnet-5-5'
const usage = (tokens: number, model = SONNET, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    type: 'assistant', sessionId: 's1', ...extra,
    message: { model, usage: { input_tokens: 2, cache_creation_input_tokens: 1000, cache_read_input_tokens: tokens - 1002, output_tokens: 50 } },
  })
const boundary = (postTokens: number) => JSON.stringify({ type: 'system', subtype: 'compact_boundary', compactMetadata: { trigger: 'auto', preTokens: 360000, postTokens } })
const T = '/t/session.jsonl'

// Whether a write reached the disk hook with its `ifVersion` (the CLI that CI pins, 2.1.304, drops it).
let conditionalSeen = false
type Setup = { env?: Record<string, string>; files?: Record<string, string>; below?: string[]; failWrite?: boolean }
// The engine hands the hooks absolute paths («D:\t\session.jsonl» on Windows): the disk ignores drive and slash kind.
const norm = (p: string) => p.replace(/\\/g, '/').replace(/^[A-Za-z]:/, '')
function world(on: any, setup: Setup = {}) {
  conditionalSeen = false
  const raw: Record<string, string> = {}
  const files: Record<string, string> = new Proxy(raw, {
    get: (t, k) => (typeof k === 'string' ? t[norm(k)] : undefined),
    set: (t, k, v) => ((t[norm(String(k))] = v), true),
    ownKeys: t => Reflect.ownKeys(t),
    getOwnPropertyDescriptor: (t, k) => Reflect.getOwnPropertyDescriptor(t, k),
  })
  for (const [k, v] of Object.entries(setup.files ?? {})) files[k] = v
  mock.env(on, { TEMP: '/tmp', ...(setup.env ?? {}) })
  const versions: Record<string, number> = {}
  const versionOf = (path: string) => versions[norm(path)] ?? 0
  on('fs.stat', (_: unknown, e: { path: string }) => {
    if (files[e.path] === undefined) throw new Error('ENOENT')
    return { value: { kind: 'file', size: files[e.path]!.length, mtimeMs: 0, isLink: false, version: versionOf(e.path) + 1 } }
  })
  on('fs.read', (_: unknown, e: { path: string; offset?: number; length?: number }) => {
    const text = files[e.path]
    if (text === undefined) throw new Error('ENOENT')
    const from = e.offset ?? 0
    return { value: e.length === undefined ? text.slice(from) : text.slice(from, from + e.length) }
  })
  // A conditional write holds only while the file stands at that version (stat answers version + 1 for a file that exists; 0 is absent).
  on('fs.write', (_: unknown, e: { path: string; text: string; ifVersion?: number }) => {
    if (setup.failWrite) throw new Error('EACCES')
    if (e.ifVersion !== undefined) conditionalSeen = true
    const standing = files[e.path] === undefined ? 0 : versionOf(e.path) + 1
    if (e.ifVersion !== undefined && e.ifVersion !== standing) return { value: { isSet: false, version: standing } }
    files[e.path] = e.text
    versions[norm(e.path)] = versionOf(e.path) + 1
    return { value: e.ifVersion === undefined ? undefined : { isSet: true, version: versionOf(e.path) + 1 } }
  })
  // What the engine answers beneath the mod: nothing, or another hook's own context.
  const below = setup.below === undefined ? {} : { additionalContext: setup.below }
  on('classic.UserPromptSubmit', () => below)
  on('classic.PostToolUse', () => below)
  return files
}
const prompt = ($: any, id = 's1', path = T) => $.classic.UserPromptSubmit({ prompt: 'x', session_id: id, transcript_path: path, cwd: '/repo' })
const tool = ($: any) => $.classic.PostToolUse({ tool_name: 'Bash', tool_input: {}, tool_response: {}, tool_use_id: 'u1', session_id: 's1', transcript_path: T, cwd: '/repo' })
const said = (r: { additionalContext?: string[] }) => r.additionalContext?.join('\n') ?? ''

// 400K window for Sonnet 5.5: 70 % = 280K, 85 % = 340K, 95 % = 380K.
test('70 %: one line «Contexto al N %», tells the model to warn el responsable and close only the current stage', async ($, on) => {
  world(on, { files: { [T]: usage(290_000) } })
  const text = said(await prompt($))
  expect(text).toContain('Contexto al 73 %')
  expect(text).toContain('Avisa al responsable')
  expect(text).toContain('termina solo la etapa en curso')
  expect(text).not.toContain('traspaso')
})

test('below 70 %: silence', async ($, on) => {
  world(on, { files: { [T]: usage(250_000) } })
  expect(said(await prompt($))).toBe('')
})

test('85 %: stop and hand off, with both documents named', async ($, on) => {
  world(on, { files: { [T]: usage(345_000) } })
  const text = said(await prompt($))
  expect(text).toContain('Contexto al 86 %')
  expect(text).toContain('Deja de avanzar')
  expect(text).toContain('templates\\handoff.md')
  expect(text).toContain('skills\\orquestador\\traspaso.md')
})

test('PostToolUse warns the same way as UserPromptSubmit', async ($, on) => {
  world(on, { files: { [T]: usage(290_000) } })
  expect(said(await tool($))).toContain('Contexto al 73 %')
})

test('each threshold is warned once per session: no repetition', async ($, on) => {
  const files = world(on, { files: { [T]: usage(290_000) } })
  expect(said(await prompt($))).toContain('Contexto al 73 %')
  expect(said(await prompt($))).toBe('')
  files[T] = usage(300_000) // still between 70 and 85
  expect(said(await prompt($))).toBe('')
  files[T] = usage(345_000)
  expect(said(await prompt($))).toContain('Deja de avanzar')
  expect(said(await prompt($))).toBe('')
  files[T] = usage(350_000)
  expect(said(await tool($))).toBe('')
})

test('another session has its own state', async ($, on) => {
  world(on, { files: { [T]: usage(290_000), '/t/other.jsonl': usage(290_000) } })
  expect(said(await prompt($, 's1'))).toContain('Contexto al 73 %')
  expect(said(await prompt($, 's2', '/t/other.jsonl'))).toContain('Contexto al 73 %')
})

test('the 85 % warning repeats once at 95 %', async ($, on) => {
  const files = world(on, { files: { [T]: usage(345_000) } })
  expect(said(await prompt($))).toContain('Deja de avanzar')
  files[T] = usage(382_000)
  const again = said(await prompt($))
  expect(again).toContain('Contexto al 96 %')
  expect(again).toContain('Deja de avanzar')
  expect(again).toContain('Ya se avisó del traspaso')
  expect(said(await prompt($))).toBe('') // only once
  files[T] = usage(390_000)
  expect(said(await tool($))).toBe('')
})

test('first seen already at 95 %: one hand-off line, then silence', async ($, on) => {
  world(on, { files: { [T]: usage(385_000) } })
  const text = said(await prompt($))
  expect(text).toContain('Contexto al 96 %')
  expect(text).not.toContain('Ya se avisó')
  expect(said(await prompt($))).toBe('')
})

test('the state is kept per session in the temp folder', async ($, on) => {
  const files = world(on, { files: { [T]: usage(290_000) } })
  await prompt($)
  expect(JSON.parse(files['/tmp/creador-contexto/s1.json']!)).toEqual({ warn: true, handoff: false, repeat: false })
})

test('a compaction (compact_boundary) rearms the warnings', async ($, on) => {
  const files = world(on, { files: { [T]: usage(345_000) } })
  expect(said(await prompt($))).toContain('Deja de avanzar')
  files[T] += '\n' + boundary(33_344) // compacted, no response yet: 33K of 400K = 8 %
  expect(said(await prompt($))).toBe('')
  files[T] += '\n' + usage(291_000)
  expect(said(await prompt($))).toContain('Contexto al 73 %') // warned again
})

test('a compact_boundary newer than the last usage counts for its postTokens, model from the record before it', async ($, on) => {
  world(on, { files: { [T]: usage(345_000) + '\n' + boundary(300_000) } })
  expect(said(await prompt($))).toContain('Contexto al 75 %') // 300K of the 400K window of Sonnet 5.5, not of 200K
})

test('the window is 1M when the reading exceeds 400K', async ($, on) => {
  const files = world(on, { files: { [T]: usage(450_000) } })
  expect(said(await prompt($))).toBe('') // 45 % of 1M, not 112 % of 400K
  files[T] = usage(700_000)
  expect(said(await prompt($))).toContain('Contexto al 70 %')
})

test('CLAUDE_CODE_AUTO_COMPACT_WINDOW sets the window', async ($, on) => {
  world(on, { env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '1000000' }, files: { [T]: usage(290_000) } })
  expect(said(await prompt($))).toBe('') // 29 % of 1M
})

test('CLAUDE_CODE_AUTO_COMPACT_WINDOW can make the window smaller', async ($, on) => {
  world(on, { env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '200000' }, files: { [T]: usage(150_000) } })
  expect(said(await prompt($))).toContain('Contexto al 75 %')
})

test('CLAUDE_CODE_DISABLE_1M_CONTEXT=1 leaves a native-1M model at 200K', async ($, on) => {
  world(on, { env: { CLAUDE_CODE_DISABLE_1M_CONTEXT: '1' }, files: { [T]: usage(150_000) } })
  expect(said(await prompt($))).toContain('Contexto al 75 %')
})

test('modelSettings.<model>.autoCompactWindow of the user settings sets the window', async ($, on) => {
  const settings = JSON.stringify({ modelSettings: { [SONNET]: { autoCompactWindow: 1_000_000 } } })
  world(on, { env: { HOME: '/home/a' }, files: { [T]: usage(290_000), '/home/a/.claude/settings.json': settings } })
  expect(said(await prompt($))).toBe('')
})

test('a settings file that is not JSON is ignored', async ($, on) => {
  world(on, { env: { HOME: '/home/a' }, files: { [T]: usage(290_000), '/home/a/.claude/settings.json': '{ roto' } })
  expect(said(await prompt($))).toContain('Contexto al 73 %')
})

test('a model without a native 1M window defaults to 200K', async ($, on) => {
  world(on, { files: { [T]: usage(150_000, 'claude-haiku-4-5') } })
  expect(said(await prompt($))).toContain('Contexto al 75 %')
})

test('thresholds come from CREADOR_CTX_AVISO and CREADOR_CTX_TRASPASO; a bad value falls back to 70 / 85', async ($, on) => {
  world(on, { env: { CREADOR_CTX_AVISO: '50', CREADOR_CTX_TRASPASO: '60' }, files: { [T]: usage(210_000) } })
  expect(said(await prompt($))).toContain('Contexto al 53 %') // 53 % >= 50
  expect(said(await prompt($))).toBe('')
})

test('thresholds: a value that is no whole percent gives the default', async ($, on) => {
  world(on, { env: { CREADOR_CTX_AVISO: 'abc', CREADOR_CTX_TRASPASO: '0' }, files: { [T]: usage(250_000) } })
  expect(said(await prompt($))).toBe('') // 62 %: below the default 70
})

test('no data: missing transcript, empty file, no usage, no path or no session id: silence, no error', async ($, on) => {
  world(on, { files: { [T]: '', '/t/nouse.jsonl': JSON.stringify({ type: 'user', message: {} }) + '\n' } })
  expect(said(await prompt($, 's1', '/t/missing.jsonl'))).toBe('')
  expect(said(await prompt($, 's1', T))).toBe('')
  expect(said(await prompt($, 's1', '/t/nouse.jsonl'))).toBe('')
  expect(said(await $.classic.UserPromptSubmit({ prompt: 'x', session_id: 's1', cwd: '/repo' } as never))).toBe('')
  expect(said(await prompt($, '../escape'))).toBe('')
  expect(said(await prompt($, ''))).toBe('')
})

test('broken JSON: bad lines are skipped, and a transcript that is all garbage gives silence', async ($, on) => {
  world(on, { files: { [T]: '{"cortada\n' + usage(290_000) + '\n{ no es json\n[1,2\n', '/t/bad.jsonl': 'basura\n{ roto\n{"type":"assistant","message":{"usage":"x"}}\n' } })
  expect(said(await prompt($))).toContain('Contexto al 73 %')
  expect(said(await prompt($, 's2', '/t/bad.jsonl'))).toBe('')
})

test('subagent messages (isSidechain) and zero-token records do not count', async ($, on) => {
  const own = usage(100_000)
  const side = usage(390_000, SONNET, { isSidechain: true })
  const zero = JSON.stringify({ type: 'assistant', message: { model: SONNET, usage: { input_tokens: 0, output_tokens: 0 } } })
  world(on, { files: { [T]: own + '\n' + side + '\n' + zero } })
  expect(said(await prompt($))).toBe('') // 25 % from the main conversation
})

test('what other hooks add to additionalContext is kept', async ($, on) => {
  world(on, { files: { [T]: usage(290_000) }, below: ['otro aviso'] })
  const text = said(await prompt($))
  expect(text).toContain('otro aviso')
  expect(text).toContain('Contexto al 73 %')
})

test('a state that cannot be written ends in silence', async ($, on) => {
  const files = world(on, { files: { [T]: usage(290_000) }, failWrite: true })
  expect(said(await prompt($))).toBe('')
  expect(Object.keys(files)).toEqual([T])
})

test('a big transcript: only the tail is read, and the first read is enough', async ($, on) => {
  const filler = (usage(10_000) + '\n').repeat(4000) // well over 256 KB
  world(on, { files: { [T]: filler + usage(290_000) } })
  expect(said(await prompt($))).toContain('Contexto al 73 %')
})

test('a usage buried under a long tail of other records is found with the second read', async ($, on) => {
  const noise = (JSON.stringify({ type: 'user', message: { content: 'x'.repeat(2000) } }) + '\n').repeat(300) // ~600 KB
  world(on, { files: { [T]: usage(290_000) + '\n' + noise } })
  expect(said(await prompt($))).toContain('Contexto al 73 %')
})

const inSubagent = ($: any) => $.classic.PostToolUse({ tool_name: 'Bash', tool_input: {}, tool_response: {}, tool_use_id: 'u2', session_id: 's1', transcript_path: T, cwd: '/repo', agent_id: 'a1', agent_type: 'general-purpose' })

// C1: a call inside a subagent would read the main transcript, take the warning for itself and mark it sent.
test('a PostToolUse inside a subagent (agent_id) says nothing and leaves the state alone; the main chat still gets the warning', async ($, on) => {
  const files = world(on, { files: { [T]: usage(290_000) } })
  expect(said(await inSubagent($))).toBe('')
  expect(files['/tmp/creador-contexto/s1.json']).toBeUndefined()
  expect(said(await prompt($))).toContain('Contexto al 73 %') // no agent_id: warns
})

// C2: at 200K compaction comes near 83 %, so an 85 % hand-off line would arrive too late.
test('with a 200K window the hand-off comes at 80 %', async ($, on) => {
  world(on, { files: { [T]: usage(162_000, 'claude-haiku-4-5') } })
  const text = said(await prompt($))
  expect(text).toContain('Contexto al 81 %')
  expect(text).toContain('Deja de avanzar')
})

test('with a 400K window 81 % is still only the warning', async ($, on) => {
  world(on, { files: { [T]: usage(324_000) } })
  const text = said(await prompt($))
  expect(text).toContain('Contexto al 81 %')
  expect(text).toContain('Avisa al responsable')
  expect(text).not.toContain('Deja de avanzar')
})

test('a hand-off threshold below 80 stays as set on a 200K window', () => {
  expect([handoffFor(85, 200_000), handoffFor(70, 200_000), handoffFor(85, 400_000), handoffFor(85, 1_000_000)]).toEqual([80, 70, 85, 85])
})

// C4: with CREADOR_CTX_AVISO <= 20 the rearm threshold must not go to zero or below.
test('the rearm still works with a low warning threshold', async ($, on) => {
  const files = world(on, { env: { CREADOR_CTX_AVISO: '10' }, files: { [T]: usage(41_000) } })
  expect(said(await prompt($))).toContain('Contexto al 10 %')
  expect(said(await prompt($))).toBe('')
  files[T] += '\n' + boundary(1_000) // compacted to 0 %
  expect(said(await prompt($))).toBe('')
  files[T] += '\n' + usage(41_000)
  expect(said(await prompt($))).toContain('Contexto al 10 %') // rearmed
})

// C5: the user's settings come from CLAUDE_CONFIG_DIR, then USERPROFILE\\.claude, then HOME/.claude.
const big = JSON.stringify({ modelSettings: { [SONNET]: { autoCompactWindow: 1_000_000 } } })
test('settings folder: USERPROFILE is read when HOME is a MSYS path that is no native folder', async ($, on) => {
  world(on, { env: { HOME: '/c/Users/usuario', USERPROFILE: '/Users/a' }, files: { [T]: usage(290_000), '/Users/a/.claude/settings.json': big } })
  expect(said(await prompt($))).toBe('') // 29 % of the 1M window from USERPROFILE
})

test('settings folder: CLAUDE_CONFIG_DIR wins over USERPROFILE and HOME', async ($, on) => {
  const small = JSON.stringify({ modelSettings: { [SONNET]: { autoCompactWindow: 200_000 } } })
  world(on, {
    env: { CLAUDE_CONFIG_DIR: '/cfg', USERPROFILE: '/Users/a', HOME: '/home/a' },
    files: { [T]: usage(150_000), '/cfg/settings.json': big, '/Users/a/.claude/settings.json': small, '/home/a/.claude/settings.json': small },
  })
  expect(said(await prompt($))).toBe('') // 15 % of 1M; the 200K of the others would give 75 %
})

// C6: two PostToolUse in parallel must not both warn.
test('two parallel calls: only one warns', async ($, on) => {
  world(on, { files: { [T]: usage(290_000) } })
  const both = await Promise.all([tool($), tool($)])
  const warned = both.map(said).filter(t => t.includes('Contexto al 73 %')).length
  expect(warned).toBeGreaterThanOrEqual(1)
  // The CLI that CI pins (2.1.304) drops the condition: the race is then a known limit (README).
  if (conditionalSeen) expect(warned).toBe(1)
  expect(said(await prompt($))).toBe('')
})

// C7: the orchestrator's hand-off waits for its worker.
test('the hand-off line tells an orchestrator to wait for its worker and launch nothing else', async ($, on) => {
  world(on, { files: { [T]: usage(345_000) } })
  expect(said(await prompt($))).toContain('espera a que tu trabajador cierre la etapa en curso y no lances otra')
})

test('pure helpers: thresholds, native-1M models, window and percent', () => {
  expect([threshold(undefined, 70), threshold('', 70), threshold('85', 70), threshold('101', 70), threshold('7.5', 70), threshold('x', 70)]).toEqual([70, 70, 85, 70, 70, 70])
  expect(['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-opus-4-7', 'claude-fable-5-2', 'claude-haiku-5-5'].map(isNative1M)).toEqual([true, true, true, true, true])
  expect(['claude-sonnet-4-6', 'claude-opus-4-6', 'claude-haiku-4-5', 'claude-haiku-4-5-20251001', 'claude-opus-4-20250514', 'claude-3-5-haiku-20241022', 'claude-3-7-sonnet-20250219', 'claude-3-opus-20240229', 'gpt', undefined].map(isNative1M)).toEqual(Array(10).fill(false))
  expect(windowFor({ tokens: 1000, model: SONNET })).toBe(400_000)
  expect(windowFor({ tokens: 500_000, model: SONNET })).toBe(1_000_000)
  expect(windowFor({ tokens: 1000, model: SONNET, envWindow: '300000' })).toBe(300_000)
  expect(windowFor({ tokens: 1000, model: SONNET, envWindow: 'x' })).toBe(400_000)
  expect(percentOf(290_000, 400_000)).toBe(73)
})
