/**
 * One command to run JARVIS: the bridge (brain) and the Vite dev server (face)
 * together, so a student types `npm start` and nothing else.
 *
 * Two long-running processes normally mean two terminals. This launcher spawns
 * both as children, tags their output so you can tell them apart, and shuts
 * them down together on Ctrl-C — no extra dependency, just Node.
 *
 * Pass --writes to allow JARVIS to take real actions (drive the phone, the
 * browser, send things): `npm start -- --writes`.
 *
 * Pass --phone to also open JARVIS to your own phone through Tailscale:
 * `npm start -- --writes --phone`. See "Use it from your phone" in the README.
 */

import { spawn, spawnSync } from 'node:child_process'
import process from 'node:process'
import { cpSync, existsSync, mkdirSync } from 'node:fs'

/**
 * Put MediaPipe's WebAssembly where the page can actually load it.
 *
 * Hand tracking needs a WASM runtime, and the usual recipe fetches it from a
 * CDN. That fails here twice over. The page's CSP names no CDN in `script-src`,
 * and the runtime arrives as a script — so it is blocked, and the failure
 * surfaces as gesture control simply never starting. And a CDN import is a live
 * supply-chain dependency: executable code, re-resolved on every load, that we
 * do not control and cannot pin against being changed under us.
 *
 * Copying it out of node_modules solves both. It is served from our own origin,
 * so `'self'` covers it; and it is the exact bytes of the version in the
 * lockfile. It stays out of git — 34 MB of build output does not belong in a
 * repository — and is re-copied whenever it is missing, which costs nothing
 * after the first run.
 */
function vendorWasm() {
  const from = 'node_modules/@mediapipe/tasks-vision/wasm'
  const to = 'public/mediapipe'
  if (!existsSync(from)) return // gesture control is optional; carry on without it
  if (existsSync(`${to}/vision_wasm_internal.wasm`)) return
  try {
    mkdirSync(to, { recursive: true })
    cpSync(from, to, { recursive: true })
    console.log('  vendored the hand-tracking runtime into public/mediapipe.')
  } catch (err) {
    console.warn(`  could not vendor the hand-tracking runtime: ${err.message}`)
  }
}

const writes = process.argv.includes('--writes')
const phone = process.argv.includes('--phone')

/**
 * Find the Tailscale command line. The Windows installer does not always put
 * it on PATH, so its default install folder is tried as well.
 */
function findTailscale() {
  const candidates = ['tailscale']
  if (process.platform === 'win32') {
    candidates.push(`${process.env.ProgramFiles || 'C:\\Program Files'}\\Tailscale\\tailscale.exe`)
  } else if (process.platform === 'darwin') {
    candidates.push('/Applications/Tailscale.app/Contents/MacOS/Tailscale')
  }
  for (const c of candidates) {
    const r = spawnSync(c, ['version'], { encoding: 'utf8' })
    if (r.status === 0) return c
  }
  return null
}

/**
 * Share the face with your own devices over Tailscale, privately.
 *
 * `tailscale serve` (not `funnel`) gives this PC an https address that only
 * devices signed in to your own Tailscale account can open; nothing is put on
 * the public internet. Https matters because a phone's browser only allows the
 * microphone on a secure page. The bridge and the face still listen on
 * loopback only; Tailscale is what carries the phone's traffic to them.
 *
 * Returns the phone address, or null (with the reason printed) if it could not
 * be set up, in which case JARVIS still starts normally on this PC.
 */
function setUpPhone() {
  const ts = findTailscale()
  if (!ts) {
    console.log(
      '  --phone: Tailscale is not installed. Get it from https://tailscale.com/download,\n' +
        '  sign in, then run this again. Starting for this PC only.\n',
    )
    return null
  }
  const status = spawnSync(ts, ['status', '--json'], { encoding: 'utf8' })
  let name = ''
  try {
    name = String(JSON.parse(status.stdout).Self?.DNSName ?? '').replace(/\.$/, '').toLowerCase()
  } catch {
    /* reported below */
  }
  if (status.status !== 0 || !name) {
    console.log(
      '  --phone: Tailscale is installed but not signed in. Open Tailscale, sign in,\n' +
        '  then run this again. Starting for this PC only.\n',
    )
    return null
  }
  console.log(`  --phone: sharing JARVIS with your Tailscale devices as https://${name}`)
  // Persistent (--bg) and idempotent: running it again just re-applies it.
  // stdio inherited so that, the first time, Tailscale's "enable HTTPS" link
  // shows up right here for you to open.
  const serve = spawnSync(ts, ['serve', '--bg', '--yes', '--https=443', 'http://127.0.0.1:5173'], {
    stdio: 'inherit',
    timeout: 120_000,
  })
  if (serve.status !== 0) {
    console.log(
      '  --phone: Tailscale could not share it (see the message above). If it\n' +
        '  gave you a link to enable HTTPS, open it, then run this again.\n' +
        '  Starting for this PC only.\n',
    )
    return null
  }
  return name
}

// A dim label per process, so the interleaved logs stay readable.
const paint = (tag, colour) => (line) =>
  line
    .toString()
    .split('\n')
    .filter((l) => l.length)
    .map((l) => `\x1b[${colour}m${tag}\x1b[0m ${l}`)
    .join('\n')

const children = []

function run(name, command, args, colour, env) {
  const label = paint(name, colour)
  const child = spawn(command, args, {
    env: { ...process.env, ...env },
    shell: false,
  })
  child.stdout.on('data', (d) => process.stdout.write(label(d) + '\n'))
  child.stderr.on('data', (d) => process.stderr.write(label(d) + '\n'))
  child.on('exit', (code) => {
    // If either half dies the other is useless, so take the whole thing down
    // rather than leave a half-running app that looks alive but cannot answer.
    console.log(`\x1b[${colour}m${name}\x1b[0m exited (${code}); stopping the rest.`)
    shutdown(code ?? 0)
  })
  children.push(child)
  return child
}

let stopping = false
function shutdown(code) {
  if (stopping) return
  stopping = true
  for (const c of children) {
    try {
      c.kill('SIGTERM')
    } catch {
      /* already gone */
    }
  }
  setTimeout(() => process.exit(code), 300)
}

process.on('SIGINT', () => shutdown(0))
process.on('SIGTERM', () => shutdown(0))

/**
 * Tell the bridge which port the face will actually be on.
 *
 * The bridge only trusts WebSocket origins on localhost:5173-5199 and
 * 4173-4199, which is the right default — a socket that any local page can open
 * is a socket that drives every MCP server on the machine. But a launcher that
 * assigns a port outside that range produces the single most confusing failure
 * this project has: the interface loads, the reactor spins, the microphone
 * hears you, and the brain answers nothing, because the handshake is being 403'd
 * somewhere neither half reports. Passing the port through closes that gap
 * without widening what the bridge trusts by default.
 */
const port = process.env.PORT
const bridgeEnv = writes ? { JARVIS_ALLOW_WRITES: '1' } : {}
const faceEnv = {}
const faceArgs = ['node_modules/vite/bin/vite.js']
/** Comma lists from the environment plus our own additions, without blanks. */
const join = (existing, ...more) =>
  [...(existing ?? '').split(','), ...more].map((s) => s.trim()).filter(Boolean).join(',')
const origins = []
if (port) {
  origins.push(`http://localhost:${port}`, `http://127.0.0.1:${port}`)
  console.log(`  serving the face on port ${port}; the bridge will accept it.\n`)
}

let phoneName = null
if (phone) {
  if (port && port !== '5173') {
    console.log('  --phone only works on the default port 5173; starting for this PC only.\n')
  } else {
    phoneName = setUpPhone()
  }
}
if (phoneName) {
  origins.push(`https://${phoneName}`)
  const hosts = join(process.env.JARVIS_ALLOWED_HOSTS, phoneName)
  bridgeEnv.JARVIS_ALLOWED_HOSTS = hosts
  faceEnv.JARVIS_ALLOWED_HOSTS = hosts
  // Tailscale forwards to 127.0.0.1. Vite's "localhost" can be IPv6-only on
  // Windows, which Tailscale would then find closed. Pin it, and fail rather
  // than drift to another port Tailscale is not pointed at.
  faceArgs.push('--host', '127.0.0.1', '--port', '5173', '--strictPort')
}
if (origins.length) bridgeEnv.JARVIS_ALLOWED_ORIGINS = join(process.env.JARVIS_ALLOWED_ORIGINS, ...origins)

vendorWasm()

console.log('\nJ.A.R.V.I.S. starting — the brain and the face.\n')
run('bridge', 'node', ['bridge/server.mjs'], '36', bridgeEnv)
// npm is a shell script on most systems; call the vite binary directly so we do
// not need shell:true (which would break the argument handling above).
run('face', process.execPath, faceArgs, '35', faceEnv)

console.log(
  '\nWhen it says the dev server is ready, open the URL it prints in Chrome,\n' +
    'click INITIALISE, and say "Hey Jarvis". Ctrl-C stops everything.\n',
)
if (phoneName) {
  console.log(
    `On your phone (with Tailscale on), open  https://${phoneName}  in Safari,\n` +
      'tap INITIALISE, allow the microphone, then tap TALK and speak.\n',
  )
}
