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
