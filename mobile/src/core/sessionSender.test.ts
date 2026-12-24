import { expect, test } from 'bun:test'
import { memberQuestion, registerSessionSender, sendToSession, sessionDecisions, watchSessionDecisions } from './sessionSender'

const stop = { type: 'stop_background_task', taskId: 'same-task' } as const

test('member answers stay with the exact leader, incarnation, worker session and pending request', () => {
  const calls: unknown[] = []
  const registration = registerSessionSender('A', 'lead', message => { calls.push(message); return true })
  let changed = 0
  const unsubscribe = watchSessionDecisions('A', 'lead', () => { changed++ })
  const request = { requestId: 'ask', type: 'permission_request', toolName: 'AskUserQuestion', input: {} } as const
  const worker = { id: 'W', name: 'W', sessionId: 'worker', requestIds: ['ask'], state: 'waiting_approval', selectable: false }
  const payload = { incarnationId: 'current', members: [worker], requests: [request], ready: true }
  const answer = { type: 'permission_response', requestId: 'ask', allowed: true, updatedInput: { answers: { Q: 'A' } } } as const
  try {
    registration.publish(payload)
    expect(changed).toBe(1)
    const record = sessionDecisions('A', 'lead')
    expect(sessionDecisions('B', 'lead')).toBeUndefined()
    expect(memberQuestion(record, 'old', 'worker')).toBeUndefined()
    expect(memberQuestion(record, 'current', 'other')).toBeUndefined()
    const question = memberQuestion(record, 'current', 'worker')!
    expect(question.request).toBe(request)
    expect(question.send(stop)).toBe(false)
    expect(question.send({ ...answer, requestId: 'somebody' })).toBe(false)
    expect(question.send({ ...answer, rule: 'always' })).toBe(false)
    expect(question.send({ ...answer, permissionUpdates: [] })).toBe(false)
    expect(question.send({ ...answer, updatedInput: undefined })).toBe(false)
    expect(question.send({ ...answer, allowed: false })).toBe(false)
    expect(question.send(answer)).toBe(true)
    registration.publish({ ...payload, requests: [] })
    expect(question.send(answer)).toBe(false)
    registration.publish({ ...payload, members: [worker, { ...worker, sessionId: 'other' }] })
    expect(memberQuestion(sessionDecisions('A', 'lead'), 'current', 'worker')).toBeUndefined()
    registration.publish({ ...payload, members: [{ ...worker, state: 'stopped' }] })
    expect(memberQuestion(sessionDecisions('A', 'lead'), 'current', 'worker')).toBeUndefined()
    registration.publish(payload)
    const oldQuestion = memberQuestion(sessionDecisions('A', 'lead'), 'current', 'worker')!
    const next = registerSessionSender('A', 'lead', () => true)
    try {
      registration.publish(payload)
      expect(oldQuestion.send(answer)).toBe(false)
      expect(sessionDecisions('A', 'lead')).toBeUndefined()
    } finally { next() }
    expect(calls).toEqual([answer])
  } finally {
    registration()
    unsubscribe()
  }
})

test('re-registering the same callback gives the new registration its own lifetime', () => {
  const send = () => true
  const old = registerSessionSender('desk', 'session', send)
  const current = registerSessionSender('desk', 'session', send)
  try {
    old()
    expect(sendToSession('desk', 'session', stop)).toBe(true)
  } finally {
    current()
  }
})

test('stop targets exactly one host and session, even when the other host remains online', () => {
  const calls: string[] = []
  const unregisterA = registerSessionSender('a', 'same', () => {
    calls.push('a')
    return false
  })
  const unregisterB = registerSessionSender('b', 'same', () => {
    calls.push('b')
    return true
  })
  try {
    expect(sendToSession('a', 'same', stop)).toBe(false)
    unregisterA()
    expect(sendToSession('a', 'same', stop)).toBe(false)
    expect(sendToSession('b', 'other', stop)).toBe(false)
    expect(sendToSession('b', 'same', stop)).toBe(true)
    expect(calls).toEqual(['a', 'b'])
  } finally {
    unregisterA()
    unregisterB()
  }
})

test('late cleanup cannot unregister a replacement or a different host/session pair', () => {
  const old = registerSessionSender('a:b', 'c', () => false)
  const current = registerSessionSender('a:b', 'c', message => message === stop)
  const other = registerSessionSender('a', 'b:c', () => false)
  try {
    old()
    expect(sendToSession('a:b', 'c', stop)).toBe(true)
    expect(sendToSession('a', 'b:c', stop)).toBe(false)
    current()
    expect(sendToSession('a:b', 'c', stop)).toBe(false)
  } finally {
    old()
    current()
    other()
  }
})
