import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Session, Status, View } from '../types'
import { age, fit, group, merge, parseAgents, pick, plan, readTranscript, tilde } from './sessions'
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

const parent = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))

// Caches alone: a reload that loses them reads the files again.
const known = new Map<string, Known>()
let saved: Saved[] = []
let savedAt = 0
let home = ''
let isRefreshing = false
let failure = ''
let isTicking = false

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

async function open($: EngineInterface, picked: Session): Promise<void> {
  try {
    // The row may be seconds old: a saved session may have been opened since.
    const live = await listLive($)
    const target = { ...picked, ...live.find(one => one.id === picked.id) }
    const id = await $.session.id()
    const info = await $.session.info()
    const step = plan(target, {
      id,
      store: parent(info.transcriptPath),
      isBusy: info.state?.status === 'busy',
      isBackground: live.some(one => one.id === id && one.kind === 'background'),
    })
    switch (step.kind) {
      case 'none':
        return
      case 'refuse':
        $.ui.toast(step.reason)
        return
      case 'load': {
        const { skip } = await $.session.load({ id: step.id })
        if (skip !== undefined) $.ui.toast(`Not switched: ${skip}`)
        break
      }
      case 'terminal': {
        const { exitCode } = await $.process.run(step.argv, { cwd: step.cwd, terminal: true })
        if (exitCode !== 0) $.ui.toast(`${step.argv.slice(0, 2).join(' ')} exited ${exitCode}`)
        break
      }
    }
  } catch (error) {
    $.ui.toast(`Not switched: ${error instanceof Error ? error.message : String(error)}`)
  }
  savedAt = 0
  await refresh($, true)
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
                const note = row.kind === 'interactive' && !isCurrent ? ' · other terminal' : ''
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
