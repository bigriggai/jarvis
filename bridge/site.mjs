import { posix, win32 } from 'node:path'

/**
 * Websites JARVIS builds, shown on a blade.
 *
 * Asked to "make a website", JARVIS writes the files to disk and then wants to
 * show them. The article blade could only open public web pages, through the
 * page proxy's SSRF gate, so a local file or a dev server on localhost came
 * back as "blocked host". That gate is right for addresses found on the web;
 * it is the wrong tool for files JARVIS itself just wrote.
 *
 * So local sites get their own route, /site/<absolute path>. The path stays in
 * the URL's path rather than a query string so that relative links inside the
 * site (style.css, img/logo.png) resolve to sibling files without any rewrite.
 *
 * What keeps this from being a file server for whoever asks:
 *   - only files under the same roots the image endpoint uses, after symlinks
 *     are resolved (the caller checks that with withinRoots);
 *   - only the file types a static site is made of;
 *   - every response carries a CSP sandbox, and the blade's iframe is sandboxed
 *     too, so the page runs in an opaque origin. It cannot open the agent
 *     socket (an Origin of "null" is refused there), read anything of the
 *     bridge's through fetch (connect-src excludes it), or reach the parent.
 */

export const SITE_PREFIX = '/site/'

/** The file types a static website is made of. Nothing that holds data. */
export const SITE_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  // Safe here, unlike on /file: this route is sandboxed into an opaque origin.
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
}

export const MAX_SITE_BYTES = 25 * 1024 * 1024

/**
 * The absolute file path a /site/ request names, or null.
 *
 * Windows paths arrive as /site/C:/Users/..., POSIX ones as /site//home/...
 * (or /site/home/... once a browser has collapsed the slashes).
 */
export function sitePath(reqUrl, platform = process.platform) {
  let pathname
  try {
    pathname = new URL(reqUrl, 'http://x').pathname
  } catch {
    return null
  }
  if (!pathname.startsWith(SITE_PREFIX)) return null
  let rest
  try {
    rest = decodeURIComponent(pathname.slice(SITE_PREFIX.length))
  } catch {
    return null
  }
  if (!rest || rest.includes('\0')) return null
  if (platform === 'win32') {
    const p = win32.normalize(rest.replace(/^\/+/, ''))
    return /^[a-zA-Z]:\\/.test(p) ? p : null
  }
  return posix.normalize('/' + rest.replace(/^\/+/, ''))
}

/** Extension of a path, lower-cased, with its dot. */
export function siteExt(path) {
  const m = /\.[^./\\]+$/.exec(path)
  return m ? m[0].toLowerCase() : ''
}

/**
 * Turn what the model passed as a blade url into a /site/ path, or null when
 * it is not a local file. Accepts an absolute path or a file:// URL.
 */
export function localSiteUrl(raw, platform = process.platform) {
  let s = String(raw ?? '').trim()
  if (!s) return null
  if (/^file:/i.test(s)) {
    try {
      s = decodeURIComponent(new URL(s).pathname)
    } catch {
      return null
    }
    // file:///C:/x arrives as /C:/x
    if (platform === 'win32') s = s.replace(/^\/([a-zA-Z]:)/, '$1')
  }
  const isWinAbs = /^[a-zA-Z]:[\\/]/.test(s)
  const isPosixAbs = s.startsWith('/')
  if (!(platform === 'win32' ? isWinAbs : isPosixAbs)) return null
  const forward = s.replace(/\\/g, '/')
  const encoded = forward
    .split('/')
    .map((seg) => (/^[a-zA-Z]:$/.test(seg) ? seg : encodeURIComponent(seg)))
    .join('/')
  return SITE_PREFIX + encoded.replace(/^\/+/, isPosixAbs ? '/' : '')
}

/** A localhost / loopback http(s) URL: a dev server, which a blade can't open. */
export function isLoopbackUrl(raw) {
  try {
    const u = new URL(String(raw ?? ''))
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
    const h = u.hostname.replace(/^\[|\]$/g, '')
    return h === 'localhost' || h.endsWith('.localhost') || h === '::1' || /^127\./.test(h) || h === '0.0.0.0'
  } catch {
    return false
  }
}

/**
 * Module scripts and web fonts are CORS loads even from a sibling file, and the
 * sandboxed page's origin is "null". Those types, and only those, say so; the
 * page's own CSP still keeps fetch() away from this machine.
 */
const CORS_TYPES = new Set(['.js', '.mjs', '.woff', '.woff2', '.ttf'])

/** Response headers for a served site file. */
export function siteHeaders(ext) {
  return {
    ...(CORS_TYPES.has(ext) ? { 'access-control-allow-origin': 'null' } : {}),
    'content-type': SITE_TYPES[ext],
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    // Opaque origin whatever frames it. Sibling files load as subresources;
    // the public web is allowed for the CDN fonts and libraries sites use, but
    // nothing on this machine can be fetched or connected to.
    'content-security-policy':
      'sandbox allow-scripts; ' +
      "default-src 'self' http://localhost:* http://127.0.0.1:* https: data: blob: 'unsafe-inline' 'unsafe-eval'; " +
      'connect-src https:; ' +
      "frame-ancestors http://localhost:* http://127.0.0.1:*; form-action 'none'",
  }
}
