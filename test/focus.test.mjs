// Bringing JARVIS's working tab to the front. Pure parts only: nothing here
// touches a real browser or a real window.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { makeMarker, markScript, unmarkScript, osCommand, windowsScript, macScript } from '../bridge/focus.mjs'
import { readCreatedTab } from '../bridge/chrome.mjs'

function page(title) {
  const timers = []
  const ctx = { document: { title }, setTimeout: (fn) => timers.push(fn) }
  vm.createContext(ctx)
  return { ctx, run: (code) => vm.runInContext(code, ctx), fire: () => timers.forEach((f) => f()) }
}

test('a marker is hex only, so it needs no quoting in any script', () => {
  assert.match(makeMarker(), /^\[JARVIS [0-9a-f]{6}\]$/)
  assert.notEqual(makeMarker(), makeMarker())
})

test('marking prefixes the title once and unmarking restores it', () => {
  const m = makeMarker()
  const p = page('Plumbers near me - Google Search')
  p.run(markScript(m))
  p.run(markScript(m))
  assert.equal(p.ctx.document.title, `${m} Plumbers near me - Google Search`)
  p.run(unmarkScript(m))
  assert.equal(p.ctx.document.title, 'Plumbers near me - Google Search')
})

test('the page restores its own title if the bridge never comes back', () => {
  const m = makeMarker()
  const p = page('Inbox')
  p.run(markScript(m))
  p.fire()
  assert.equal(p.ctx.document.title, 'Inbox')
})

test('a title the page rewrote in the meantime is left alone', () => {
  const m = makeMarker()
  const p = page('Inbox')
  p.run(markScript(m))
  p.ctx.document.title = 'Inbox (1)'
  p.run(unmarkScript(m))
  assert.equal(p.ctx.document.title, 'Inbox (1)')
})

test('each platform gets its own hook, and Linux has none', () => {
  assert.equal(osCommand('x', 'win32').cmd, 'powershell.exe')
  assert.equal(osCommand('x', 'darwin').cmd, 'osascript')
  assert.equal(osCommand('x', 'freebsd'), null)
})

test('the scripts look for the marker they were given', () => {
  const m = makeMarker()
  assert.ok(windowsScript(m).includes(`'${m}'`))
  assert.ok(macScript(m).includes(`"${m}"`))
})

test('the Windows walk does not descend into web pages', () => {
  assert.match(windowsScript('m'), /-ne \$T::Document/)
})

test('a new tab is read from the create reply, preferring the last id', () => {
  assert.equal(readCreatedTab({ content: [{ type: 'text', text: 'Created new tab. Tab ID: 1234567' }] }), 1234567)
  assert.equal(
    readCreatedTab({
      result: { content: [{ type: 'text', text: '{"availableTabs":[{"tabId":111111},{"tabId":222222}]}' }] },
    }),
    222222,
  )
  assert.equal(readCreatedTab({ content: [{ type: 'text', text: 'Done.' }] }), null)
})
