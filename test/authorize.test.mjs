import { test } from 'node:test'
import assert from 'node:assert/strict'
import { APPROVAL, outwardAction } from '../bridge/policy.mjs'

test('outward actions are recognised, reads are not', () => {
  assert.equal(outwardAction('mcp__claude_ai_Gmail__send_message', {}), 'send_message')
  assert.equal(outwardAction('mcp__claude_ai_Gmail__get_message', {}), null)
  assert.equal(outwardAction('mcp__x__get_page_text', {}), null)
  assert.equal(outwardAction('mcp__elevenlabs__make_outbound_call', {}), 'make_outbound_call')
  assert.equal(
    outwardAction('mcp__composio__COMPOSIO_MULTI_EXECUTE_TOOL', {
      tools: [{ tool_slug: 'GMAIL_FETCH_EMAILS' }, { tool_slug: 'TWILIO_SEND_SMS' }],
    }),
    'TWILIO_SEND_SMS',
  )
  assert.equal(
    outwardAction('mcp__composio__COMPOSIO_MULTI_EXECUTE_TOOL', { tools: [{ tool_slug: 'GMAIL_FETCH_EMAILS' }] }),
    null,
  )
  assert.equal(outwardAction('Read', { file_path: 'x' }), null)
})

test('only a clear yes authorizes', () => {
  for (const y of ['yes', 'Yes, send it', 'go ahead', 'do it', 'authorized']) assert.ok(APPROVAL.test(y), y)
  for (const n of ['no', 'wait', 'who is it to?', 'yesterday was fine']) assert.ok(!APPROVAL.test(n), n)
})

test('only the weekly update to the user skips authorization', async () => {
  const { isWeeklyUpdate } = await import('../bridge/policy.mjs')
  const me = 'me@example.com'
  const multi = (args, slug = 'GMAIL_SEND_EMAIL') => ({ tools: [{ tool_slug: slug, arguments: args }] })
  const C = 'mcp__composio__COMPOSIO_MULTI_EXECUTE_TOOL'
  const ok = { recipient_email: 'Me@Example.com', subject: 'Weekly Update — Dec 11', body: 'x' }
  assert.equal(isWeeklyUpdate(C, multi(ok), me), true)
  assert.equal(isWeeklyUpdate(C, multi(ok), undefined), false, 'off when not configured')
  assert.equal(isWeeklyUpdate(C, multi({ ...ok, recipient_email: 'other@x.com' }), me), false)
  assert.equal(isWeeklyUpdate(C, multi({ ...ok, bcc: ['other@x.com'] }), me), false)
  assert.equal(isWeeklyUpdate(C, multi({ ...ok, subject: 'Hello' }), me), false)
  assert.equal(isWeeklyUpdate(C, multi({ to: me, body: 'hi' }, 'TWILIO_SEND_SMS'), me), false)
  assert.equal(
    isWeeklyUpdate(C, { tools: [{ tool_slug: 'GMAIL_SEND_EMAIL', arguments: ok }, { tool_slug: 'SLACK_SEND_MESSAGE', arguments: {} }] }, me),
    false,
    'a weekly update cannot carry another send with it',
  )
  assert.equal(isWeeklyUpdate('mcp__claude_ai_Gmail__send_message', { to: [me], subject: 'Weekly update' }, me), true)
})
