import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Session, Status, View } from '../types'
import { age, descendant, fit, group, merge, parseAgents, pick, plan, readTranscript, tilde } from './sessions'
import type { Saved } from './sessions'

const PANE = 'command-center'
const TITLE = 'Command Center'
const PAGE = 20
const LIVE_MS = 3_000
const SAVED_MS = 30_000
const HEAD_BYTES = 65_536
const TAIL_BYTES = 131_072
/** Transcripts read, the newest first. */
const MAX_SAVED = 100

const sessions = atom({ plugin: 'command-center', key: 'sessions' } as const, [] as Session[], { shape: 'sessions-1' })
const current = atom({ plugin: 'command-center', key: 'current' } as const, '', { shape: 'current-1' })
const hostId = atom({ plugin: 'command-center', key: 'host' } as const, '', { shape: 'host-1' })
const view = atom({ plugin: 'command-center', key: 'view' } as const, { filter: 'all', limit: PAGE } as View, {
  shape: 'view-1',
})

const LOOK: Record<Status, { mark: string; label: string; color?: string }> = {
  needs: { mark: '●', label: 'Needs input', color: 'warning' },
  working: { mark: '●', label: 'Working', color: 'success' },
  idle: { mark: '○', label: 'Idle' },
  done: { mark: '✓', label: 'Done' },
  failed: { mark: '✗', label: 'Failed', color: 'error' },
  inactive: { mark: '○', label: 'Inactive' },
}

/** Theme colors, so that a light theme reads as well as a dark one. */
const TITLES = ['text', 'suggestion', 'planMode', 'permission', 'merged', 'claude'] as const
const HIGHLIGHT = 'userMessageBackground'

type Known = { mtimeMs: number; saved: Saved | undefined }

// Caches alone: a reload that loses them reads the files again.
const known = new Map<string, Known>()
let saved: Saved[] = []
let savedAt = 0
let home = ''
let isRefreshing = false
let failure = ''
let isTicking = false
let isSwitching = false

async function scan($: EngineInterface): Promise<void> {
  const root = `${(await $.env.get('CLAUDE_CONFIG_DIR')) || `${home}/.claude`}/projects`
  const files: { path: string; store: string; id: string; mtimeMs: number; size: number }[] = []
  for (const dir of await $.fs.list(root)) {
    if (dir.kind !== 'dir') continue
    const store = `${root}/${dir.name}`
    for (const file of await $.fs.list(store)) {
      if (file.kind !== 'file' || !file.name.endsWith('.jsonl')) continue
      files.push({ path: `${store}/${file.name}`, store, id: file.name.slice(0, -6), mtimeMs: file.mtimeMs, size: file.size })
    }
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs)
  const next: Saved[] = []
  for (const file of files.slice(0, MAX_SAVED)) {
    let entry = known.get(file.path)
    if (entry?.mtimeMs !== file.mtimeMs) {
      try {
        const head = await $.fs.read(file.path, { length: HEAD_BYTES })
        const tail =
          file.size > HEAD_BYTES
            ? await $.fs.read(file.path, { offset: Math.max(HEAD_BYTES, file.size - TAIL_BYTES), length: TAIL_BYTES })
            : ''
        const found = readTranscript(head, tail)
        entry = {
          mtimeMs: file.mtimeMs,
          saved: found && { ...found, id: file.id, store: file.store, updatedAt: file.mtimeMs },
        }
      } catch {
        // Removed or replaced while it was read: the next scan sees it anew.
        continue
      }
      known.set(file.path, entry)
    }
    if (entry.saved) next.push(entry.saved)
  }
  saved = next
}

const show = ($: EngineInterface, filter: View['filter']) => update($, view, v => ({ ...v, filter }))

async function listLive($: EngineInterface): Promise<Session[]> {
  const ran = await $.process.run(['claude', 'agents', '--json', '--all'], { timeoutMs: 10_000 })
  if (ran.exitCode !== 0) throw new Error(ran.stderr.trim() || `claude agents exited ${ran.exitCode}`)
  return parseAgents(ran.stdout)
}

async function refresh($: EngineInterface, isForced = false): Promise<void> {
  if (isRefreshing) return
  isRefreshing = true
  try {
    if (!isForced && !(await $.ui.panes()).some(pane => pane.id === PANE && pane.isPlaced)) return
    home ||= (await $.env.get('HOME')) ?? ''
    const now = await $.clock.now()
    if (now - savedAt >= SAVED_MS) {
      await scan($).catch(() => undefined)
      savedAt = now
    }
    const list = merge(await listLive($), saved)
    const id = await $.session.id()
    if ((await read($, current)) !== id) await update($, current, () => id)
    const beneath = ((await $.store.get(hostKey(id))) as string | undefined) ?? ''
    if ((await read($, hostId)) !== beneath) await update($, hostId, () => beneath)
    if (JSON.stringify(await read($, sessions)) !== JSON.stringify(list)) await update($, sessions, () => list)
    failure = ''
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error)
    if (text !== failure) $.ui.toast(`Cannot list sessions: ${text}`)
    failure = text
  } finally {
    isRefreshing = false
  }
}

/** Closed, it opens with the keyboard; open, it takes the keyboard; holding it, it closes. */
async function toggle($: EngineInterface): Promise<void> {
  const pane = (await $.ui.panes()).find(one => one.id === PANE)
  if (pane?.isPlaced && pane.isFocused) {
    await $.ui.close({ id: PANE })
    return
  }
  await $.ui.open({ id: PANE, title: TITLE, columns: 38, backgroundColor: 'transparent', focus: true })
  void refresh($, true)
}

// Switching in place. The session the terminal was started in is the host: it
// hands the terminal to `claude attach`, one session at a time, and stays
// beneath. A pick made in the attached session is a request the host reads from
// the store all sessions share: it ends that attach and starts the next. Ending
// an attach ends the view alone; the session runs on in the daemon.
const hostKey = (id: string) => `host:${id}`
const requestKey = (id: string) => `request:${id}`

async function find($: EngineInterface, id: string): Promise<Session | undefined> {
  return (await listLive($)).find(one => one.id === id)
}

/**
 * Makes the session one the daemon runs and answers its short id. In a folder
 * that is not trusted (the home folder never is for good) Claude Code has to
 * ask first, which it can only do holding the terminal: `canAsk`.
 */
async function toBackground($: EngineInterface, target: Session, canAsk: boolean): Promise<string> {
  const live = await find($, target.id)
  if (live?.kind === 'background' && live.jobId) return live.jobId
  const argv = ['claude', '--bg', '--resume', target.id]
  const ran = await $.process.run(argv, { cwd: target.cwd, timeoutMs: 30_000 })
  let started = await find($, target.id)
  if (!started?.jobId && canAsk && /not trusted/i.test(ran.stderr + ran.stdout)) {
    await $.process.run(argv, { cwd: target.cwd, terminal: true })
    started = await find($, target.id)
    if (!started?.jobId) throw new Error('its folder was not trusted')
  }
  if (!started?.jobId) {
    throw new Error((ran.stderr || ran.stdout).trim().split('\n')[0] || 'the session did not start')
  }
  return started.jobId
}

/** Closes an idle session in its own terminal, once the person agrees. */
async function release($: EngineInterface, target: Session): Promise<boolean> {
  const move = 'Move it here'
  const answer = await $.ui
    .ask(`"${target.title}" is open in another terminal. Close it there and continue here?`, {
      header: 'Switch',
      options: [move, 'Cancel'],
    })
    .catch(() => 'Cancel')
  if (answer !== move) return false
  let isAsked = false
  for (let i = 0; i < 40; i++) {
    const live = await find($, target.id)
    if (live === undefined || live.kind === 'background') return true
    // Just after a turn it may read as busy for a moment: wait a little for that.
    if (!isAsked && live.status === 'idle' && live.pid) {
      await $.process.run(['kill', '-TERM', String(live.pid)])
      isAsked = true
    } else if (!isAsked && i >= 12) {
      throw new Error('it is busy in the other terminal')
    }
    await $.clock.sleep(250)
  }
  throw new Error('the other terminal did not close it')
}

/** Holds the terminal for one session after another, until one is left with no next. */
async function host($: EngineInterface, first: Session): Promise<void> {
  const me = await $.session.id()
  const pid = (await find($, me))?.pid
  let next: Session | undefined = first
  while (next !== undefined && next.id !== me) {
    const shown: Session = next
    next = undefined
    const jobId = await toBackground($, shown, true)
    await $.store.delete(requestKey(shown.id))
    await $.store.set(hostKey(shown.id), me)
    let isOpen = true
    const attached = $.process
      .run(['claude', 'attach', jobId], { cwd: shown.cwd, terminal: true })
      .finally(() => {
        isOpen = false
      })
    attached.catch(() => undefined)
    try {
      while (isOpen) {
        await $.clock.sleep(150)
        const request = (await $.store.get(requestKey(shown.id))) as Session | undefined
        if (request === undefined) continue
        await $.store.delete(requestKey(shown.id))
        // Start what comes next before leaving, so that a failure keeps this one.
        if (request.id !== me) await toBackground($, request, false).catch(() => undefined)
        next = request
        const { stdout } = await $.process.run(['ps', '-A', '-o', 'pid=,ppid=,args='])
        const viewer = pid === undefined ? undefined : descendant(stdout, pid, `claude attach ${jobId}`)
        if (viewer === undefined) throw new Error('the open view was not found')
        // INT, since a shell prints a word over the screen for the others.
        await $.process.run(['kill', '-INT', String(viewer)])
        break
      }
      await attached
    } finally {
      await $.store.delete(hostKey(shown.id))
    }
  }
}

async function open($: EngineInterface, picked: Session): Promise<void> {
  if (isSwitching) return
  isSwitching = true
  try {
    // The row may be seconds old: a saved session may have been opened since.
    const live = await listLive($)
    const target = { ...picked, ...live.find(one => one.id === picked.id) }
    const id = await $.session.id()
    const isAttached = live.some(one => one.id === id && one.kind === 'background')
    const owner = isAttached ? ((await $.store.get(hostKey(id))) as string | undefined) : undefined
    if (isAttached && owner === undefined) {
      $.ui.toast('Opened with claude attach. To switch here, open it from the Command Center of another session.')
      return
    }
    const step = plan(target, id)
    // The host waits beneath this session: going back to it moves nothing.
    if (target.id !== owner) {
      if (step.kind === 'none') return
      if (step.kind === 'refuse') {
        $.ui.toast(step.reason)
        return
      }
      if (step.kind === 'move' && !(await release($, target))) return
    }
    if (!isAttached) {
      await host($, target)
      return
    }
    await $.store.set(requestKey(id), target)
    for (let i = 0; i < 25; i++) {
      await $.clock.sleep(200)
      if ((await $.store.get(requestKey(id))) === undefined) return
    }
    await $.store.delete(requestKey(id))
    $.ui.toast('Not switched: the terminal this was opened from no longer answers.')
  } catch (error) {
    $.ui.toast(`Not switched: ${error instanceof Error ? error.message : String(error)}`)
  } finally {
    isSwitching = false
    savedAt = 0
    await refresh($, true)
  }
}

export const register: Register = (on, options) => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'center',
      description: 'Open or close the Command Center, the sidebar of all sessions',
      immediate: true,
      isTerminalOnly: true,
    })
    if (!isTicking) {
      isTicking = true
      $.clock.every(LIVE_MS, () => void refresh($))
    }
    if (options.autoOpen !== false) {
      void $.ui
        .open({ id: PANE, title: TITLE, columns: 38, backgroundColor: 'transparent' })
        .then(() => refresh($))
        .catch(() => undefined)
    }
    return next(e)
  })

  on('command.run', { command: 'center' }, async $ => {
    await toggle($)
    return {}
  })

  on('ui.key', { key: 'a', meta: true }, async $ => {
    await toggle($)
    return {}
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const all = await read($, sessions)
    const id = await read($, current)
    const beneath = await read($, hostId)
    const { filter, limit } = await read($, view)
    const now = await $.clock.now()
    const width = Math.max(16, e.props.bodyColumns)
    const waiting = all.filter(one => one.status === 'needs')
    const chosen = filter === 'needs' ? waiting : all
    let left = limit
    const groups = group(chosen, id)
      .map(one => {
        const shown = one.sessions.slice(0, left)
        left -= shown.length
        return { ...one, shown }
      })
      .filter(one => one.shown.length > 0)

    const tab = (name: View['filter'], hotkey: string, label: string) => (
      <Box {...(filter === name ? { backgroundColor: HIGHLIGHT } : {})}>
        <Button key={`filter-${name}`} hotkey={hotkey} label={label} plain onPress={() => show($, name)}>
          <Text bold={filter === name} dimColor={filter !== name}>{` ${label} `}</Text>
        </Button>
      </Box>
    )

    return (
      <Box flexDirection="column">
        <Text wrap="truncate-end">
          <Text bold>{TITLE}</Text>
          <Text dimColor>{'  by project'}</Text>
        </Text>
        <Box gap={2}>
          {tab('all', 'a', `All ${all.length}`)}
          {tab('needs', 'n', `Needs you ${waiting.length}`)}
        </Box>
        <Text color="promptBorder">{'─'.repeat(width)}</Text>
        <Box flexDirection="column" overflowY="scroll">
          {chosen.length === 0 && <Text dimColor>{filter === 'needs' ? 'Nothing needs you.' : 'Looking for sessions…'}</Text>}
          {groups.map(one => (
            <Box flexDirection="column" marginTop={1}>
              <Text dimColor wrap="truncate-start">{`${tilde(one.cwd, home)} ${one.sessions.length}`}</Text>
              {one.shown.map(row => {
                const look = LOOK[row.status]
                const isCurrent = row.id === id
                const note = row.kind !== 'interactive' || isCurrent ? '' : row.id === beneath ? ' · this terminal' : ' · other terminal'
                return (
                  <Box flexDirection="column" width={width} {...(isCurrent ? { backgroundColor: HIGHLIGHT } : {})}>
                    <Button key={row.id} plain {...(isCurrent ? { autoFocus: true as const } : {})} onPress={() => void open($, row)}>
                      <Text color={look.color} dimColor={!look.color}>{look.mark}</Text>
                      <Text bold={isCurrent} color={pick(TITLES, row.id)}>{` ${fit(row.title, width - 4)}`}</Text>
                    </Button>
                    <Text dimColor wrap="truncate-end">
                      {`  ${isCurrent ? 'Current · ' : ''}${look.label} · ${age(now - row.updatedAt)}${note}`}
                    </Text>
                  </Box>
                )
              })}
            </Box>
          ))}
          {chosen.length > limit && (
            <Box marginTop={1}>
              <Button key="more" hotkey="m" plain onPress={() => update($, view, v => ({ ...v, limit: v.limit + PAGE }))}>
                {`Show more (${chosen.length - limit})`}
              </Button>
            </Box>
          )}
        </Box>
      </Box>
    )
  })
}
