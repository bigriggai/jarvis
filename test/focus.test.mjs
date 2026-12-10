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
  assert.ok(windowsScript(m).includes(`'${m.slice(1, -1)}'`))
  assert.ok(macScript(m).includes(`"${m}"`))
})

test('the Windows match is a plain substring, not a wildcard', () => {
  // -like reads "[JARVIS ab12cd]" as a character class and matches almost any
  // title, which selected the wrong tab on a real machine.
  const script = windowsScript('[JARVIS ab12cd]')
  // Brackets dropped: a collapsed group's header cuts the title short.
  assert.ok(script.includes("$marker = 'JARVIS ab12cd'"))
  assert.match(script, /\.Contains\(\$marker\)/)
  assert.doesNotMatch(script, /-like/)
})

test('the Windows step never moves the mouse or presses keys', () => {
  assert.doesNotMatch(windowsScript('m'), /keybd_event|mouse_event|SetCursorPos|SendInput/)
})

test('a window is raised only when Chrome is already the app in front', () => {
  const script = windowsScript('m')
  const raise = script.slice(script.indexOf('function Raise-IfChromeInFront'))
  const guard = raise.indexOf('if (-not (Chrome-InFront $w)) { return $false }')
  assert.ok(guard > 0)
  assert.ok(guard < raise.indexOf('SetForegroundWindow($h)'))
})

test('the foreground app is read before any tab is selected', () => {
  // Selecting a Chrome tab activates its window, so reading the foreground
  // afterwards always says Chrome and the guard would never hold.
  const script = windowsScript('m')
  const read = script.indexOf('$fg = $Win::GetForegroundWindow()')
  assert.ok(read > 0 && read < script.indexOf('.Select()'))
  assert.ok(script.indexOf("'background'; exit 0") < script.indexOf('.Select()'))
})

test('no PowerShell variable collides with another by case', () => {
  // PowerShell names ignore case: $W and $w were the same variable.
  const names = new Map()
  for (const [, v] of windowsScript('m').matchAll(/\$([A-Za-z_][A-Za-z0-9_]*)/g)) {
    const k = v.toLowerCase()
    if (!names.has(k)) names.set(k, new Set())
    names.get(k).add(v)
  }
  const clashes = [...names.values()].filter((set) => set.size > 1).map((set) => [...set].join('/'))
  assert.deepEqual(clashes, [])
})

test('a collapsed tab group is expanded before selecting', () => {
  assert.match(windowsScript('m'), /ExpandCollapsePattern/)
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
