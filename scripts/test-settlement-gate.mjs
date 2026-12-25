import assert from 'node:assert/strict'
import { apply } from '../index.js'

const listeners = {}
const ctx = {
  inject(deps, callback) {
    if (deps.length === 1 && deps[0] === 'agents') {
      const scoped = {
        effect(fn) { fn() },
        on(event, handler, options) {
          listeners[event] = { handler, options }
          return () => {}
        },
      }
      callback(scoped)
    }
  },
}
apply(ctx)
assert.ok(listeners['agent/pre-step'], 'pre-step listener captured')
assert.ok(listeners['agent/inbox/inserted'], 'inbox listener captured')
assert.equal(listeners['agent/pre-step'].options?.prepend, true, 'registered outermost')
const handler = listeners['agent/pre-step'].handler
const inserted = listeners['agent/inbox/inserted'].handler

const text = (value, source) => ({
  id: Math.random().toString(36).slice(2),
  role: 'user',
  source,
  content: [{ type: 'text', text: value }],
})
const settlement = text('Background subagent answer-deadbeef finished. Its closing message: hi', { kind: 'subagent-settled' })
const otherSettled = text('Background subagent agent-1 finished.', { kind: 'subagent-settled' })
const user = text('real prompt', { kind: 'user' })
const runtime = text('runtime snapshot', { kind: 'runtime-context' })
const todo = text('todo reminder', { kind: 'repeat-tool-reminder' })
const enter = (messages) => ({ kind: 'enter', messages })

// Ordinary steps pass through untouched.
{
  let calls = 0
  const payload = { messages: [user], step: 1 }
  const expected = enter([user, runtime])
  const result = await handler(payload, async () => { calls += 1; return expected })
  assert.equal(calls, 1)
  assert.equal(result, expected)
}
// Other subagents' settlement notices are not ours and stay untouched.
{
  const payload = { messages: [otherSettled], step: 2 }
  const expected = enter([otherSettled])
  const result = await handler(payload, async () => expected)
  assert.equal(result, expected)
}
// Idle wake: a new Turn's first proposed step must be rejected outright.
// Returning empty enter lets an outer prepended listener (time-context) append
// a snapshot after our decision, which rc4 turns into a model request with no
// user prompt. Reject short-circuits every outer listener; rc4 records a
// harmless zero-step blocked Turn and makes no model request.
{
  let calls = 0
  const payload = { messages: [settlement], step: 1 }
  const result = await handler(payload, async () => { calls += 1; return enter([settlement, runtime]) })
  assert.deepEqual(result, { kind: 'reject' })
  assert.equal(calls, 0)
}
// Running turn continued after tools: all other context additions are removed
// too, so the loop gets the documented empty "enter" continuation.
{
  const payload = { messages: [settlement], step: 5 }
  const result = await handler(payload, async () => enter([settlement, runtime, todo]))
  assert.deepEqual(result, enter([]))
}
// Mixed batch: keep the real prompt and plugin context, drop only the notice.
{
  const payload = { messages: [settlement, user], step: 4 }
  const result = await handler(payload, async () => enter([settlement, user, runtime, todo]))
  assert.deepEqual(result.messages, [user, runtime, todo])
  assert.equal(result.kind, 'enter')
}
// A first step carrying both a notice and a real user prompt is not rejected:
// the user message must still reach the model, with only the notice removed.
{
  const payload = { messages: [settlement, user], step: 1 }
  const result = await handler(payload, async () => enter([settlement, user, runtime]))
  assert.equal(result.kind, 'enter')
  assert.deepEqual(result.messages, [user, runtime])
}
// Downstream rejection is still propagated (other gates keep their authority).
{
  const payload = { messages: [settlement], step: 2 }
  const result = await handler(payload, async () => ({ kind: 'reject' }))
  assert.deepEqual(result, { kind: 'reject' })
}
console.log('gate tests passed: 7 cases')

// A running parent's steered notice is removed synchronously from its inbox.
{
  const removed = []
  const running = { status: 'running', inbox: { remove(id) { removed.push(id); return true } } }
  inserted({ agent: running, message: settlement })
  assert.deepEqual(removed, [settlement.id])
}
// An idle parent is left alone: its wake is handled by the step-1 reject above.
{
  const removed = []
  const idle = { status: 'idle', inbox: { remove(id) { removed.push(id); return true } } }
  inserted({ agent: idle, message: settlement })
  assert.deepEqual(removed, [])
}
// Only our own answer-child notices are removed from a running parent.
{
  const removed = []
  const running = { status: 'running', inbox: { remove(id) { removed.push(id); return true } } }
  inserted({ agent: running, message: otherSettled })
  inserted({ agent: running, message: user })
  assert.deepEqual(removed, [])
}
// A missing/removed inbox or a throwing removal never breaks message delivery.
{
  assert.doesNotThrow(() => inserted({ agent: { status: 'running' }, message: settlement }))
  assert.doesNotThrow(() => inserted({ agent: { status: 'running', inbox: { remove() { throw new Error('gone') } } }, message: settlement }))
}
console.log('inbox tests passed: 4 cases')
