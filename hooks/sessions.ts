import type { Session, Status } from '../types'

/** One row of `claude agents --json --all`. */
type AgentRow = {
  id?: string
  sessionId?: string
  cwd?: string
  kind?: string
  name?: string
  status?: string
  state?: string
  startedAt?: number
  pid?: number
}

export type Saved = Pick<Session, 'id' | 'title' | 'cwd' | 'updatedAt' | 'store'>
export type Group = { cwd: string; sessions: Session[] }

export function statusOf(row: AgentRow): Status {
  if (row.status === 'waiting') return 'needs'
  if (row.status === 'busy') return 'working'
  switch (row.state) {
    case 'blocked':
      return 'needs'
    case 'working':
    case 'running':
      return 'working'
    case 'done':
      return 'done'
    case 'failed':
      return 'failed'
    default:
      return 'idle'
  }
}

export function parseAgents(stdout: string): Session[] {
  const rows: unknown = JSON.parse(stdout)
  if (!Array.isArray(rows)) throw new Error('unexpected output of claude agents --json')
  const out: Session[] = []
  for (const row of rows as AgentRow[]) {
    if (!row.sessionId || !row.cwd) continue
    const isBackground = row.kind === 'background'
    out.push({
      id: row.sessionId,
      title: oneLine(row.name ?? '') || row.sessionId.slice(0, 8),
      cwd: row.cwd,
      status: statusOf(row),
      kind: isBackground ? 'background' : 'interactive',
      ...(isBackground && row.id ? { jobId: row.id } : {}),
      ...(row.pid ? { pid: row.pid } : {}),
      updatedAt: row.startedAt ?? 0,
    })
  }
  return out
}

function records(text: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = []
  for (const line of text.split('\n')) {
    if (!line.startsWith('{')) continue
    try {
      out.push(JSON.parse(line) as Record<string, unknown>)
    } catch {
      // A line the byte range cut in half.
    }
  }
  return out
}

/**
 * Reads what the list shows from the two ends of a transcript: the folder from
 * its head, the latest title from its tail. Undefined for what is no session a
 * person held: an SDK run, or a file with neither a title nor a prompt.
 */
export function readTranscript(head: string, tail: string): { title: string; cwd: string } | undefined {
  let cwd = ''
  let custom = ''
  let ai = ''
  let prompt = ''
  let entrypoint = ''
  const first = records(head)
  for (const r of first) {
    if (!cwd && typeof r.cwd === 'string') cwd = r.cwd
  }
  for (const r of [...first, ...records(tail)]) {
    if (!cwd && typeof r.cwd === 'string') cwd = r.cwd
    if (typeof r.entrypoint === 'string') entrypoint = r.entrypoint
    if (typeof r.customTitle === 'string') custom = r.customTitle
    if (typeof r.aiTitle === 'string') ai = r.aiTitle
    if (typeof r.lastPrompt === 'string') prompt = r.lastPrompt
  }
  const title = oneLine(custom || ai || prompt)
  if (!cwd || !title || entrypoint.startsWith('sdk')) return undefined
  return { title, cwd }
}

/** Live sessions win over their own transcripts, which lend them a time and a store. */
export function merge(live: readonly Session[], saved: readonly Saved[]): Session[] {
  const byId = new Map(saved.map(s => [s.id, s]))
  const seen = new Set<string>()
  const out: Session[] = []
  for (const one of live) {
    if (seen.has(one.id)) continue
    seen.add(one.id)
    const file = byId.get(one.id)
    if (!file) {
      out.push(one)
      continue
    }
    // Resumed in the background and not prompted since: Claude Code names it by
    // its short id and counts it as waiting, though it asks nothing.
    const isUntouched = one.kind === 'background' && one.title === one.jobId
    out.push({
      ...one,
      ...(isUntouched ? { title: file.title, status: one.status === 'needs' ? 'idle' : one.status } : {}),
      updatedAt: Math.max(one.updatedAt, file.updatedAt),
      store: file.store,
    })
  }
  for (const one of saved) {
    if (!seen.has(one.id)) out.push({ ...one, status: 'inactive', kind: 'saved' })
  }
  return out
}

const RANK: Record<Status, number> = { needs: 0, working: 1, idle: 2, failed: 3, done: 3, inactive: 3 }

/** By project, the current session's first, then by latest activity. */
export function group(sessions: readonly Session[], currentId: string): Group[] {
  const map = new Map<string, Session[]>()
  for (const one of sessions) map.set(one.cwd, [...(map.get(one.cwd) ?? []), one])
  const newest = (g: Group) => Math.max(...g.sessions.map(s => s.updatedAt))
  const holds = (g: Group) => (g.sessions.some(s => s.id === currentId) ? 0 : 1)
  return [...map]
    .map(([cwd, list]) => ({
      cwd,
      sessions: [...list].sort((a, b) => RANK[a.status] - RANK[b.status] || b.updatedAt - a.updatedAt),
    }))
    .sort((a, b) => holds(a) - holds(b) || newest(b) - newest(a))
}

export type Plan =
  /** Already on screen. */
  | { kind: 'none' }
  | { kind: 'refuse'; reason: string }
  /** Run by the daemon: attach to it. */
  | { kind: 'attach' }
  /** A transcript only: hand it to the daemon, then attach. */
  | { kind: 'resume' }
  /** Idle in another terminal: ask, close it there, then as `resume`. */
  | { kind: 'move' }

/** How to bring a session on screen in this terminal. */
export function plan(target: Session, currentId: string): Plan {
  if (target.id === currentId) return { kind: 'none' }
  if (target.kind === 'background') return { kind: 'attach' }
  if (target.kind === 'saved') return { kind: 'resume' }
  if (target.status === 'working' || target.status === 'needs') {
    return { kind: 'refuse', reason: 'It is busy in another terminal. Pick it again once it is idle.' }
  }
  if (target.store === undefined) {
    return { kind: 'refuse', reason: 'It is open in another terminal and has no conversation yet.' }
  }
  return { kind: 'move' }
}

/**
 * The process under `root` whose command line ends in `command`, from the
 * output of `ps -A -o pid=,ppid=,args=`. Under `root` alone: the same session
 * may be attached in another terminal too.
 */
export function descendant(ps: string, root: number, command: string): number | undefined {
  const rows = ps.split('\n').flatMap(line => {
    const [, pid, ppid, args] = /^\s*(\d+)\s+(\d+)\s+(.*?)\s*$/.exec(line) ?? []
    return pid && ppid && args !== undefined ? [{ pid: Number(pid), ppid: Number(ppid), args }] : []
  })
  const under = new Set([root])
  let size = 0
  while (size !== under.size) {
    size = under.size
    for (const row of rows) if (under.has(row.ppid)) under.add(row.pid)
  }
  // The shell it is started through ends in the same words: the innermost is it.
  const found = rows.filter(row => row.pid !== root && under.has(row.pid) && row.args.endsWith(command))
  return found.find(row => !found.some(other => other.ppid === row.pid))?.pid
}

/** The same choice for the same id every time, so that a session keeps its color. */
export function pick<T>(choices: readonly [T, ...T[]], id: string): T {
  let hash = 0
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return choices[hash % choices.length] ?? choices[0]
}

export function oneLine(text: string): string {
  return text.replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, ' ').trim()
}

export function tilde(path: string, home: string): string {
  if (home && path === home) return '~'
  return home && path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path
}

export function age(ms: number): string {
  const m = Math.floor(ms / 60_000)
  if (m < 1) return 'now'
  if (m < 60) return `${m}m`
  if (m < 1440) return `${Math.floor(m / 60)}h`
  return `${Math.floor(m / 1440)}d`
}

function cells(char: string): number {
  return /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|\p{Emoji_Presentation}/u.test(char) ? 2 : 1
}

/** Cuts to a width in terminal cells, where a CJK character takes two. */
export function fit(text: string, width: number): string {
  let used = 0
  let out = ''
  const all = [...text]
  const total = all.reduce((n, c) => n + cells(c), 0)
  if (total <= width) return text
  for (const char of all) {
    if (used + cells(char) > width - 1) break
    used += cells(char)
    out += char
  }
  return `${out}…`
}
