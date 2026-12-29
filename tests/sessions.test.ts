import { expect, test } from 'claude-code/testing'

import { descendant, fit, group, merge, parseAgents, plan, readTranscript, tilde } from '../hooks/sessions'
import type { Session } from '../types'

const make = (over: Partial<Session>): Session => ({
  id: 'a', title: 'A', cwd: '/p', status: 'inactive', kind: 'saved', updatedAt: 0, store: '/s', ...over,
})

test('agents output becomes sessions with a status', () => {
  const list = parseAgents(JSON.stringify([
    { sessionId: '1', cwd: '/p', kind: 'interactive', name: 'one', status: 'busy' },
    { sessionId: '2', cwd: '/p', kind: 'background', id: 'j2', name: 'two', status: 'idle', state: 'blocked' },
    { sessionId: '3', cwd: '/p', kind: 'background', id: 'j3', state: 'done' },
    { sessionId: '4', cwd: '/p', kind: 'interactive', status: 'idle' },
    { cwd: '/no-id' },
  ]))
  expect(list.map(s => s.status)).toEqual(['working', 'needs', 'done', 'idle'])
  expect(list[1]?.jobId).toBe('j2')
})

test('a transcript gives its first folder and latest title, cut lines ignored', () => {
  const head = '{"type":"user","cwd":"/p"}\n{"cut'
  const tail = 'off"}\n{"aiTitle":"old"}\n{"aiTitle":"new","cwd":"/p/sub"}\n'
  expect(readTranscript(head, tail)).toEqual({ title: 'new', cwd: '/p' })
  expect(readTranscript('{"cwd":"/p","entrypoint":"sdk-cli","lastPrompt":"x"}', '')).toBeUndefined()
  expect(readTranscript('{"cwd":"/p"}', '')).toBeUndefined()
})

test('a live session is listed once, over its transcript', () => {
  const live = [make({ id: '1', kind: 'interactive', status: 'working', updatedAt: 1, store: undefined })]
  const list = merge(live, [
    { id: '1', title: 'old', cwd: '/p', updatedAt: 9, store: '/s' },
    { id: '2', title: 'two', cwd: '/p', updatedAt: 5, store: '/s' },
  ])
  expect(list.map(s => [s.id, s.status, s.updatedAt])).toEqual([['1', 'working', 9], ['2', 'inactive', 5]])
})

test('the current project comes first, and what needs you leads it', () => {
  const groups = group([
    make({ id: 'x', cwd: '/q', updatedAt: 99 }),
    make({ id: 'me', updatedAt: 1 }),
    make({ id: 'ask', status: 'needs' }),
  ], 'me')
  expect(groups.map(g => g.sessions.map(s => s.id))).toEqual([['ask', 'me'], ['x']])
})

test('each kind of session is reached its own way', () => {
  expect(plan(make({ id: 'me' }), 'me').kind).toBe('none')
  expect(plan(make({}), 'me').kind).toBe('resume')
  expect(plan(make({ kind: 'background', jobId: 'j' }), 'me').kind).toBe('attach')
  expect(plan(make({ kind: 'interactive', status: 'idle' }), 'me').kind).toBe('move')
  expect(plan(make({ kind: 'interactive', status: 'working' }), 'me').kind).toBe('refuse')
  expect(plan(make({ kind: 'interactive', status: 'idle', store: undefined }), 'me').kind).toBe('refuse')
})

test('a session resumed and not prompted keeps its title and needs nobody', () => {
  const file = { id: '1', title: 'Real title', cwd: '/p', updatedAt: 5, store: '/s' }
  const row = make({ id: '1', kind: 'background', jobId: 'j1', title: 'j1', status: 'needs' })
  expect(merge([row], [file]).map(s => [s.title, s.status])).toEqual([['Real title', 'idle']])
  expect(merge([{ ...row, title: 'Named' }], [file]).map(s => [s.title, s.status])).toEqual([['Named', 'needs']])
})

test('text fits by terminal cells', () => {
  expect(fit('会话列表', 8)).toBe('会话列表')
  expect(fit('会话列表', 7)).toBe('会话列…')
  expect(tilde('/srv/example/x', '/srv/example')).toBe('~/x')
  expect(tilde('/srv/example-other', '/srv/example')).toBe('/srv/example-other')
})

test('the view to end is the one under this terminal', () => {
  const ps = [
    '  10   1 claude',
    '  11  10 /bin/sh -c trap … "$@" claude attach j1',
    '  12  11 claude attach j1',
    '  20   1 claude',
    '  21  20 claude attach j1',
  ].join('\n')
  expect(descendant(ps, 10, 'claude attach j1')).toBe(12)
  expect(descendant(ps, 20, 'claude attach j1')).toBe(21)
  expect(descendant(ps, 10, 'claude attach j2')).toBeUndefined()
})
