// Local websites on a blade: path handling and the response policy.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { localSiteUrl, sitePath, siteExt, siteHeaders, isLoopbackUrl, SITE_TYPES } from '../bridge/site.mjs'

test('a Windows path round-trips through the /site/ URL', () => {
  const url = localSiteUrl('C:\\Users\\Admin\\.jarvis\\workspace\\my site\\index.html', 'win32')
  assert.equal(url, '/site/C:/Users/Admin/.jarvis/workspace/my%20site/index.html')
  assert.equal(sitePath(url, 'win32'), 'C:\\Users\\Admin\\.jarvis\\workspace\\my site\\index.html')
})

test('a relative link resolves to a sibling file', () => {
  const base = 'http://localhost:8787' + localSiteUrl('C:\\site\\index.html', 'win32')
  const css = new URL('css/style.css', base)
  assert.equal(sitePath(css.pathname, 'win32'), 'C:\\site\\css\\style.css')
})

test('POSIX paths and file:// URLs work', () => {
  assert.equal(localSiteUrl('/home/b/site/index.html', 'linux'), '/site//home/b/site/index.html')
  assert.equal(sitePath('/site//home/b/site/index.html', 'linux'), '/home/b/site/index.html')
  assert.equal(sitePath('/site/home/b/site/index.html', 'linux'), '/home/b/site/index.html')
  assert.equal(localSiteUrl('file:///C:/site/index.html', 'win32'), '/site/C:/site/index.html')
})

test('dot-dot cannot climb out of the path it names', () => {
  // URL parsing resolves the dots first, which climbs out of /site/ entirely.
  assert.equal(sitePath('/site/C:/site/../../Windows/win.ini', 'win32'), null)
  // Encoded dots survive URL parsing; normalising them here is what lets the
  // server's root check judge the real target.
  assert.equal(sitePath('/site/C:/site/%2e%2e/Windows/win.ini', 'win32'), 'C:\\Windows\\win.ini')
})

test('web URLs and relative paths are not local sites', () => {
  assert.equal(localSiteUrl('https://example.com/', 'win32'), null)
  assert.equal(localSiteUrl('site/index.html', 'win32'), null)
  assert.equal(localSiteUrl('/etc/x', 'win32'), null)
})

test('loopback dev servers are recognised', () => {
  for (const u of ['http://localhost:3000', 'http://127.0.0.1:8080/x', 'http://[::1]:5000', 'http://app.localhost/'])
    assert.ok(isLoopbackUrl(u), u)
  assert.ok(!isLoopbackUrl('https://example.com'))
})

test('only static-site file types are served', () => {
  assert.equal(siteExt('C:\\a\\Index.HTML'), '.html')
  for (const ext of ['.json', '.txt', '.env', '.pem', '.key', '.md', '.csv', ''])
    assert.ok(!Object.hasOwn(SITE_TYPES, ext), ext)
})

test('every site response is sandboxed and cannot connect to this machine', () => {
  const csp = siteHeaders('.html')['content-security-policy']
  assert.match(csp, /^sandbox allow-scripts;/)
  assert.doesNotMatch(csp, /allow-same-origin/)
  assert.match(csp, /connect-src https:;/)
})
