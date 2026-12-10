import type { EngineInterface, Register } from 'claude-code'
import {
  currentWork, findKill, findLinkCreate, findMerge, findPrCreate, findShellWrite, isOpen, isProtected, joinPath, linkVerdict,
  MSG_KILL_ESCAPE, MSG_KILL_NAME, MSG_KILL_UNCLEAR, MSG_LINK_FAILED, MSG_MERGE_ENV, MSG_MERGE_FAILED, MSG_MERGE_PROD, MSG_MERGE_REPO, MSG_MERGE_ROLE, MSG_MERGE_UNCLEAR, MSG_PR,
  MSG_SHELL_FAILED, MSG_SKILLS, MSG_SKILLS_FAILED, NAMES_PROTECTED, publishesOnMerge, repoOf, roleVerdict, isCompactionSummary,
  type RoleSigns,
} from './rules.ts'
import type { KeptRole } from '../types'
import { asKeptRole, foldRole, isEmptyKept, keptRole, liveSummaries, sameKept, summaryKey } from './rolestate.ts'
import { findGitMain, MSG_GITMAIN, MSG_GITMAIN_UNCLEAR, namesGitChange } from './gitmain.ts'
import { findWorktreeRemove, MSG_WORKTREE_REMOVE, MSG_WORKTREE_UNCLEAR, namesWorktreeRemove } from './worktree.ts'
import { findPush, MSG_PUSH, MSG_PUSH_UNCLEAR, namesPush } from './push.ts'

const git = ($: EngineInterface, cwd: string, args: string[]) =>
  $.process.run(['git', ...args], { cwd })

// The first file in HEAD whose «Trabajo actual» is still open: the branch's
// own progress/<x>.md, any other progress/*.md (its id need not match the
// branch), then PROGRESS.md. undefined when all are closed, there are none,
// or the folder is not a repository.
async function openWork($: EngineInterface, cwd: string) {
  const top = await git($, cwd, ['rev-parse', '--show-toplevel'])
  if (top.exitCode !== 0) return undefined
  const root = top.stdout.trim()
  const listed = await git($, root, ['ls-tree', '--name-only', 'HEAD'])
  if (listed.exitCode !== 0) return undefined
  const entries = listed.stdout.split('\n').map(l => l.trim())

  const files: string[] = []
  const folder = entries.find(n => n.toLowerCase() === 'progress')
  if (folder !== undefined) {
    const inFolder = await git($, root, ['ls-tree', '--name-only', 'HEAD', `${folder}/`])
    const branch = (await git($, root, ['rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim()
    const own = `${folder}/${branch.match(/^tarea\/(.+)$/i)?.[1] ?? ''}.md`.toLowerCase()
    const notes = inFolder.stdout.split('\n').map(l => l.trim()).filter(n => /\.md$/i.test(n))
    files.push(...notes.filter(n => n.toLowerCase() === own), ...notes.filter(n => n.toLowerCase() !== own))
  }
  const progress = entries.find(n => n.toLowerCase() === 'progress.md')
  if (progress !== undefined) files.push(progress)

  for (const file of files) {
    const shown = await git($, root, ['show', `HEAD:${file}`])
    if (shown.exitCode !== 0) throw new Error(`git show HEAD:${file} failed`)
    const status = currentWork(shown.stdout)
    if (isOpen(status)) return { file, heading: `## Trabajo actual: ${status}` }
  }
  return undefined
}

const BRANCH = /^(?!-)[A-Za-z0-9._/-]+$/

// Why the orchestrator may not merge PR `pr` from this folder, or undefined
// when it may: the PR must be of origin's repo (gh may resolve another, e.g.
// `gh repo set-default upstream`), and AGENTS.md on the remote base branch,
// origin/<the PR's base> (origin/HEAD when gh names none; a base that is no
// plain branch name stops it), never HEAD (the PR's
// own branch must not decide), must say merging does not publish. Whatever
// cannot be read stops it.
async function mergeDenial($: EngineInterface, cwd: string, pr: string) {
  const top = await git($, cwd, ['rev-parse', '--show-toplevel'])
  if (top.exitCode !== 0) return MSG_MERGE_PROD(undefined)
  const root = top.stdout.trim()
  const view = await $.process.run(['gh', 'pr', 'view', pr, '--json', 'url,baseRefName'], { cwd: root })
    .catch(() => undefined)
  let seen: { url?: unknown; baseRefName?: unknown } = {}
  try {
    if (view?.exitCode === 0) seen = JSON.parse(view.stdout)
  } catch {}
  const origin = await git($, root, ['remote', 'get-url', 'origin'])
  const prRepo = typeof seen.url === 'string' ? repoOf(seen.url) : undefined
  const originRepo = origin.exitCode === 0 ? repoOf(origin.stdout) : undefined
  if (prRepo === undefined || prRepo !== originRepo) return MSG_MERGE_REPO(prRepo, originRepo)

  // origin/HEAD only when gh names no base; a base it names that is no plain
  // branch name stops it below.
  let base = typeof seen.baseRefName === 'string' ? seen.baseRefName.trim() : ''
  if (base === '') {
    const head = await git($, root, ['rev-parse', '--abbrev-ref', 'origin/HEAD'])
    base = head.exitCode === 0 ? head.stdout.trim().replace(/^origin\//, '') : ''
  }
  if (!BRANCH.test(base)) return MSG_MERGE_PROD(undefined)
  const ref = `origin/${base}`
  const listed = await git($, root, ['ls-tree', '--name-only', ref])
  const agents = listed.exitCode !== 0 ? undefined
    : listed.stdout.split('\n').map(l => l.trim()).find(n => n.toLowerCase() === 'agents.md')
  const shown = agents === undefined ? undefined : await git($, root, ['show', `${ref}:${agents}`])
  const line = shown?.exitCode === 0 ? publishesOnMerge(shown.stdout) : undefined
  return line?.value === 'no' ? undefined : MSG_MERGE_PROD(line?.line, ref)
}

// Where a path lands, links followed; for a file not there yet, its folder's
// real path plus its name. undefined when it cannot be placed.
async function placed($: EngineInterface, path: string) {
  const own = await $.fs.stat(path, { resolve: true }).catch(() => undefined)
  if (own !== undefined) return own.realPath
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  if (cut < 0) return undefined
  const dir = await $.fs.stat(path.slice(0, cut + 1), { resolve: true }).catch(() => undefined)
  return dir?.realPath === undefined ? undefined : `${dir.realPath.replace(/[\\/]$/, '')}/${path.slice(cut + 1)}`
}

// ---- Rule 3's role kept with the conversation (CRE-GRD-STATE-2) ----

const ROLE = { plugin: 'guardia', key: 'role' } as const

// What the state holds: `kept` the value, when it is in this version's form;
// `canWrite` only when the read worked and held that form or nothing. A read
// that fails ($.state missing before Claude Code 2.1.333, an error) or a value
// in another form leaves rule 3 as it was without the state, and is never
// overwritten: a write from the messages alone could drop a kept firm sign.
type Held = { kept: KeptRole | undefined; canWrite: boolean; version: number }
const UNREAD: Held = { kept: undefined, canWrite: false, version: 0 }

async function readRole($: EngineInterface): Promise<Held> {
  try {
    const held = await $.state.get(ROLE)
    const version = typeof held?.version === 'number' ? held.version : 0
    if (held?.value === undefined) return { kept: undefined, canWrite: true, version }
    const kept = asKeptRole(held.value)
    return kept === undefined ? UNREAD : { kept, canWrite: true, version }
  } catch {
    return UNREAD
  }
}

// Writes the value when it changed, only over the version read, always kept
// with the conversation. Never throws: a failed write leaves rule 3 as it was.
async function keepRole($: EngineInterface, held: Held, next: KeptRole) {
  if (!held.canWrite) return
  if (held.kept === undefined ? isEmptyKept(next) : sameKept(held.kept, next)) return
  try {
    await $.state.set(ROLE, next, { ifVersion: held.version, lasts: 'transcript' })
  } catch {}
}

const userTexts = (messages: readonly { role: string; text: string }[]) =>
  messages.filter(m => m.role === 'user').map(m => m.text)

// The signs of the user messages plus the kept ones, written back when they
// changed. Without a readable state, roleOf's own walk.
async function roleNow($: EngineInterface, texts: string[]): Promise<RoleSigns> {
  const held = await readRole($)
  const signs = foldRole(held.kept, texts)
  await keepRole($, held, keptRole(signs, held.kept?.summaries ?? []))
  return signs
}

const namesSkills = (text: string) => NAMES_PROTECTED.test(text)

const shellCommand = (input: unknown) => {
  const command = (input as { command?: unknown } | undefined)?.command
  return typeof command === 'string' ? command : ''
}

export const register: Register = on => {
  // Rule 1: no `gh pr create` while PROGRESS.md (or progress/<task>.md) in HEAD
  // still has work in «Trabajo actual».
  // Rule 2, by the shell: no writing command aimed at Creador's main skills/.
  // Rule 3: only the orchestrator merges a PR, and only where merging does not
  // publish to production.
  on('tool.call', { tool: ['Bash', 'PowerShell'] }, async ($, e, next) => {
    if (e.tool !== 'Bash' && e.tool !== 'PowerShell') return next(e)
    // Rule 4: a command that names a process killer passes only in a clear PID form.
    const kill = findKill(e.command, e.tool)
    if (kill !== undefined) return { deny: kill.kind === 'name' ? MSG_KILL_NAME(kill.why) : kill.kind === 'escape' ? MSG_KILL_ESCAPE(kill.why) : MSG_KILL_UNCLEAR(kill.why) }
    const pr = findPrCreate(e.command)
    // Every command is read for rule 2: a `cd` or the session's folder may
    // put it under skills/ without the word in the text.
    const cwd = await $.session.cwd()
    // Rule 6: no `git worktree remove`, with or without --force, in any folder (before rule 5,
    // so its message wins; when the folder cannot be read, the catch below applies it).
    const removal = findWorktreeRemove(e.command)
    if (removal !== undefined) return { deny: removal.kind === 'remove' ? MSG_WORKTREE_REMOVE(removal.why) : MSG_WORKTREE_UNCLEAR(removal.why) }
    // Rule 7: a push passes only in one of the method's three clear forms, in any folder (after the
    // folder is read, like rule 6: when it cannot be read, the catch below applies it).
    const push = findPush(e.command)
    if (push !== undefined) return { deny: push.kind === 'push' ? MSG_PUSH(push.why) : MSG_PUSH_UNCLEAR(push.why) }
    // Rule 5: in Creador's main folder git changes the checkout only in a clear form.
    const gitMain = findGitMain(e.command, cwd)
    if (gitMain !== undefined) return { deny: gitMain.kind === 'branch' ? MSG_GITMAIN(gitMain.why) : MSG_GITMAIN_UNCLEAR(gitMain.why) }
    if (pr !== undefined) {
      const open = await openWork($, pr.cd === undefined ? cwd : joinPath(cwd, pr.cd))
      if (open !== undefined) return { deny: MSG_PR(open.file, open.heading) }
    }
    const merge = findMerge(e.command)
    if (merge !== undefined) {
      if (!merge.isClear || merge.pr === undefined) return { deny: MSG_MERGE_UNCLEAR(merge.why ?? 'forma no clara') }
      if (await $.env.get('GH_REPO') || await $.env.get('GH_HOST')) return { deny: MSG_MERGE_ENV }
      // The repo and the production line first, then the role: after a compaction the orchestrator's
      // sign may be gone, and where merging publishes the reason to give is the production one
      // (CRE-GRD-FP-1, R3). Cost: a worker's clear `gh pr merge` now also reads git and `gh pr view`.
      const denial = await mergeDenial($, merge.cd === undefined ? cwd : joinPath(cwd, merge.cd), merge.pr)
      if (denial !== undefined) return { deny: denial }
      const messages = await $.session.messages()
      if (!Array.isArray(messages)) throw new Error('session messages unavailable')
      // The messages plus the role kept in the state (CRE-GRD-STATE-2).
      const role = roleVerdict(await roleNow($, userTexts(messages)))
      if (role !== 'orquestador') return { deny: MSG_MERGE_ROLE }
    }
    // A skill link into ~/.claude/skills, in its exact form and in PowerShell
    // only, is the owner's to approve: the tool.check hook below asks him. Git Bash
    // drops unquoted backslashes and rewrites `/c`, so the card would not show
    // what runs there.
    if (e.tool === 'PowerShell' && findLinkCreate(e.command) !== undefined) return next(e)
    const write = findShellWrite(e.command, cwd)
    if (write !== undefined) return { deny: MSG_SKILLS(write) }
    return next(e)
  }).catch(($, e, next) => {
    if (next.called) return next(e)
    const command = 'command' in e && typeof e.command === 'string' ? e.command : ''
    const tool = 'tool' in e && e.tool === 'PowerShell' ? 'PowerShell' : 'Bash'
    try {
      const kill = findKill(command, tool)
      if (kill !== undefined) return { deny: kill.kind === 'name' ? MSG_KILL_NAME(kill.why) : kill.kind === 'escape' ? MSG_KILL_ESCAPE(kill.why) : MSG_KILL_UNCLEAR(kill.why) }
    } catch {
      return { deny: MSG_KILL_UNCLEAR('no pude analizarlo') }
    }
    // Rule 6 before rule 7, in the main handler's order (B5 of round 2).
    try {
      const removal = findWorktreeRemove(command)
      if (removal !== undefined) return { deny: removal.kind === 'remove' ? MSG_WORKTREE_REMOVE(removal.why) : MSG_WORKTREE_UNCLEAR(removal.why) }
    } catch {
      if (namesWorktreeRemove(command)) return { deny: MSG_WORKTREE_UNCLEAR('no pude analizarlo') }
    }
    try {
      const push = findPush(command)
      if (push !== undefined) return { deny: push.kind === 'push' ? MSG_PUSH(push.why) : MSG_PUSH_UNCLEAR(push.why) }
    } catch {
      if (namesPush(command) || namesPush(command.replace(/[\\`]\r?\n/g, ''))) return { deny: MSG_PUSH_UNCLEAR('no pude analizarlo') }
    }
    if (namesGitChange(command)) return { deny: MSG_GITMAIN_UNCLEAR('no pude comprobar la carpeta del comando') }
    if (findMerge(command) !== undefined) return { deny: MSG_MERGE_FAILED }
    return findPrCreate(command) !== undefined || namesSkills(command) ? { deny: MSG_SHELL_FAILED } : next(e)
  })

  // Rule 2's one exception: the skill link the tool.call hook let through asks
  // a person, or is refused when nobody can be asked. A refusal beneath stands.
  on('tool.check', { tool: 'PowerShell' }, async ($, e, next) => {
    if (e.tool !== 'PowerShell') return next(e)
    const verdict = linkVerdict(shellCommand(e.input), e.approver)
    if (verdict === undefined) return next(e)
    const below = await next(e)
    return below.decision === 'deny' ? below : verdict
  }).catch(($, e, next) =>
    findLinkCreate(shellCommand(e.input)) !== undefined ? { decision: 'deny' as const, reason: MSG_LINK_FAILED } : next(e))

  // Rule 2, by the edit tools: no edit under Creador's main skills/, by any
  // spelling or through the ~/.claude/skills links; worktrees pass.
  on('tool.call', { tool: ['Edit', 'Write', 'NotebookEdit'] }, async ($, e, next) => {
    const path = e.tool === 'NotebookEdit' ? e.notebook_path
      : e.tool === 'Edit' || e.tool === 'Write' ? e.file_path : undefined
    if (path === undefined) return next(e)

    const full = joinPath(await $.session.cwd(), path)
    if (isProtected(full)) return { deny: MSG_SKILLS(path) }
    const real = await placed($, full)
    if (real !== undefined && isProtected(real)) return { deny: MSG_SKILLS(path) }
    return next(e)
  }).catch(($, e, next) => {
    if (next.called) return next(e)
    const path = 'file_path' in e ? e.file_path : 'notebook_path' in e ? e.notebook_path : ''
    return typeof path === 'string' && !namesSkills(path) ? next(e) : { deny: MSG_SKILLS_FAILED }
  })

  // Rule 3's role, kept with the conversation (CRE-GRD-STATE-2): each turn walks
  // the messages before they leave the 4096 newest. It never stops a prompt.
  on('prompt.submit', async ($, e, next) => {
    try {
      const messages = await $.session.messages()
      if (Array.isArray(messages)) await roleNow($, userTexts(messages))
    } catch {}
    return next(e)
  }).catch(($, e, next) => next(e))

  // Before the main conversation is compacted, its whole transcript is walked
  // and kept; the summary that replaces it is named in the value, so its quotes
  // are not walked again (foldRole). A subagent's compaction is not the session's.
  on('session.compact', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    // Every trigger alike, `precompute` included: its summary is made from these same
    // messages, walked here, whether or not a later compaction installs it.
    let held = UNREAD
    let signs: RoleSigns | undefined
    let live: string[] = []
    try {
      held = await readRole($)
      const texts = userTexts(e.messages)
      if (held.canWrite) {
        signs = foldRole(held.kept, texts)
        live = liveSummaries(held.kept, texts)
      }
    } catch {
      signs = undefined
    }
    const result = await next(e)
    if (signs === undefined) return result
    let added: string | undefined
    try {
      const after = 'messages' in result && Array.isArray(result.messages) ? result.messages : []
      const summary = after.find(m => m.role === 'user' && typeof m.text === 'string' && isCompactionSummary(m.text))
      added = summary === undefined ? undefined : summaryKey(summary.text)
    } catch {
      added = undefined
    }
    await keepRole($, held, keptRole(signs, live, added))
    return result
  }).catch(($, e, next) => next(e))
}
