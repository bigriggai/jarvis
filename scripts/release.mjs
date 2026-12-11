#!/usr/bin/env node
/**
 * Cut a JARVIS release: bump the version, tag it, push, and publish a GitHub
 * Release (through the Composio CLI) with notes GitHub writes from the commits.
 *
 *   npm run release -- minor --dry-run   # show what would happen
 *   npm run release -- patch|minor|major|x.y.z
 *   npm run release -- --publish-only v0.1.0   # retry just the GitHub Release
 *
 * Needs: `composio login` and `composio link github` done once.
 */

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const TOOL = process.env.COMPOSIO_RELEASE_TOOL ?? 'GITHUB_CREATE_A_RELEASE'
const COMPOSIO = existsSync(join(homedir(), '.composio', 'composio.exe'))
  ? join(homedir(), '.composio', 'composio.exe')
  : 'composio'

const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const publishOnly = args.includes('--publish-only')
const target = args.find((a) => !a.startsWith('--'))

const git = (...a) => execFileSync('git', a, { encoding: 'utf8' }).trim()
const fail = (msg) => {
  console.error(`release: ${msg}`)
  process.exit(1)
}

function repoSlug() {
  const m = /github\.com[/:]([^/]+)\/(.+?)(?:\.git)?$/.exec(git('remote', 'get-url', 'origin'))
  if (!m) fail('origin is not a GitHub remote')
  return { owner: m[1], repo: m[2] }
}

function nextVersion(current, bump) {
  if (/^\d+\.\d+\.\d+$/.test(bump)) return bump
  const [maj, min, pat] = current.split('.').map(Number)
  if (bump === 'major') return `${maj + 1}.0.0`
  if (bump === 'minor') return `${maj}.${min + 1}.0`
  if (bump === 'patch') return `${maj}.${min}.${pat + 1}`
  fail('say which release: patch, minor, major or x.y.z')
}

function publish(tag) {
  const input = { ...repoSlug(), tag_name: tag, name: tag, generate_release_notes: true }
  const flags = dryRun ? ['--dry-run'] : []
  console.log(`\nGitHub Release via composio ${TOOL}:`, JSON.stringify(input))
  try {
    const out = execFileSync(COMPOSIO, ['execute', TOOL, ...flags, '-d', '-'], {
      input: JSON.stringify(input),
      encoding: 'utf8',
    })
    console.log(out.trim())
  } catch (err) {
    console.error(err.stdout || err.message)
    if (dryRun) fail('composio could not check the release call (see above)')
    fail(`the tag is pushed but the GitHub Release was not made. Retry: npm run release -- --publish-only ${tag}`)
  }
}

if (publishOnly) {
  if (!target?.startsWith('v')) fail('give the tag to publish, e.g. --publish-only v0.1.0')
  publish(target)
  process.exit(0)
}

// Release only what GitHub already has, from a clean main.
if (git('rev-parse', '--abbrev-ref', 'HEAD') !== 'main') fail('switch to main first')
const check = (bad, msg) => bad && (dryRun ? console.warn(`warning: ${msg}`) : fail(msg))
check(git('status', '--porcelain'), 'commit or stash your changes first')
git('fetch', '--quiet', 'origin', 'main')
check(git('rev-parse', 'HEAD') !== git('rev-parse', 'origin/main'), 'main and origin/main differ: pull or push first')

const current = JSON.parse(readFileSync('package.json', 'utf8')).version
const version = nextVersion(current, target)
const tag = `v${version}`
let lastTag = ''
try { lastTag = git('describe', '--tags', '--abbrev=0') } catch { /* first release */ }
const commits = git('log', '--no-merges', '--format=  %h %s', ...(lastTag ? [`${lastTag}..HEAD`] : []))

console.log(`${current} -> ${version} (${tag}), since ${lastTag || 'the first commit'}:`)
console.log(commits || '  (no new commits)')
if (!commits) fail('nothing to release')

if (dryRun) {
  console.log(`\nWould run: npm version ${version}, then git push origin main --follow-tags`)
  publish(tag)
  process.exit(0)
}

if (!process.env.npm_execpath) fail("run it with: npm run release -- <version>")
// npm version updates package.json and the lockfile, commits, and makes an annotated tag.
execFileSync(process.execPath, [process.env.npm_execpath, 'version', version, '-m', 'Release v%s'], { stdio: 'inherit' })
execFileSync('git', ['push', 'origin', 'main', '--follow-tags'], { stdio: 'inherit' })
publish(tag)
console.log(`\nReleased ${tag}: https://github.com/${repoSlug().owner}/${repoSlug().repo}/releases/tag/${tag}`)
