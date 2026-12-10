import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'

/**
 * Bring the tab JARVIS is working in to the front, so the user can watch.
 *
 * The extension can open tabs, navigate them and read them, but it has no way
 * to *show* one: every tool works on a tab whether or not it is the one on
 * screen, so JARVIS could be reading a search results page in a tab nobody can
 * see while the user stares at an empty one. Its tool set (tabs_context_mcp,
 * tabs_create_mcp, navigate, computer, javascript_tool and friends) has nothing
 * that activates a tab, and Chrome does not let a page activate itself.
 *
 * The operating system can, though. Chrome's tab strip is visible to the
 * platform's accessibility layer (UI Automation on Windows, AppleScript on
 * macOS), where every tab is an item named after its title. Titles are not
 * unique and pages rewrite them freely, so we do not match on the real one:
 * the tab is briefly renamed to carry a random marker, the OS is asked to
 * select whichever tab shows that marker, and the old title is put back.
 *
 * Everything here is best effort. A platform with no hook (Linux), a browser
 * that refuses, or a marker that is never found all end the same way: the work
 * carries on in a background tab, exactly as it did before this existed.
 * Nothing is thrown and nothing reaches the model.
 *
 * Turn it off with JARVIS_FOLLOW_TABS=0.
 */

export const FOLLOW_TABS = process.env.JARVIS_FOLLOW_TABS !== '0'

/** The whole OS step, including PowerShell's own start-up. */
const OS_TIMEOUT_MS = 8_000

/** Safety net: the page restores its own title even if we never get back. */
const SELF_RESTORE_MS = 10_000

/** A fresh, hex-only marker. Hex only, so it needs no quoting in any script. */
export function makeMarker() {
  return `[JARVIS ${randomBytes(3).toString('hex')}]`
}

/** Page script: prefix the title with the marker, and undo it on a timer. */
export function markScript(marker) {
  const m = JSON.stringify(marker)
  return `(() => {
  const m = ${m}
  if (!document.title.startsWith(m)) document.title = m + ' ' + document.title
  setTimeout(() => {
    if (document.title.startsWith(m)) document.title = document.title.slice(m.length + 1)
  }, ${SELF_RESTORE_MS})
  return 'marked'
})()`
}

/** Page script: take the marker back off, if the page has not already. */
export function unmarkScript(marker) {
  const m = JSON.stringify(marker)
  return `(() => {
  const m = ${m}
  if (document.title.startsWith(m)) document.title = document.title.slice(m.length + 1)
  return 'restored'
})()`
}

/**
 * Windows: find the tab item whose name carries the marker and select it.
 *
 * The extension works in a window of its own, so selecting the tab is not
 * enough when the user is looking at another Chrome window (the JARVIS page).
 * That window is raised too. All of it happens only when Chrome is already the
 * app in front: over anything else, a game say, nothing is touched at all,
 * since even selecting a tab activates Chrome's window. No keys are pressed and
 * the mouse is never touched.
 *
 * The walk skips Document elements, which are the web pages themselves. Asking
 * for every descendant of a Chrome window would switch on accessibility for
 * every page in it, which is slow for the search and costs the browser for as
 * long as it stays on. The tab strip is shallow; the pages are not.
 *
 * The extension keeps its tabs in a tab group, and when that group is collapsed
 * the tab is not in the strip at all: only the group's header carries its
 * title, cut short. Expanding it is tried, but Chrome refuses that from
 * outside (E_FAIL), so in practice the user has to expand the group once; the
 * bridge says so in its log.
 *
 * Selection goes through SelectionItemPattern, which Chrome's tabs implement
 * and which needs no focus, mouse or keyboard.
 */
export function windowsScript(marker) {
  return `$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -Namespace JarvisFocus -Name Win -MemberDefinition @'
[DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr h, out uint pid);
[DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
[DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool attach);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(System.IntPtr h);
[DllImport("user32.dll")] public static extern bool BringWindowToTop(System.IntPtr h);
[DllImport("user32.dll")] public static extern bool ShowWindow(System.IntPtr h, int n);
[DllImport("user32.dll")] public static extern bool IsIconic(System.IntPtr h);
'@
$Win = [JarvisFocus.Win]
# Raise Chrome's window, but only if Chrome is already the app in front: the
# user is looking at Chrome (the JARVIS page, usually) and JARVIS is working in
# another of its windows. Over any other app (a game) nothing is raised.
# Joining the foreground thread's input lets the raise through without a
# keypress or click.
# Read once, before anything is touched: selecting a tab activates Chrome's
# window by itself, so a later reading would always say Chrome is in front.
$fg = $Win::GetForegroundWindow()
$fgPid = [uint32]0
$fgThread = $Win::GetWindowThreadProcessId($fg, [ref]$fgPid)
function Chrome-InFront($w) { return $fgPid -eq [uint32]$w.Current.ProcessId }
function Raise-IfChromeInFront($w) {
  if (-not (Chrome-InFront $w)) { return $false }
  $h = [System.IntPtr]$w.Current.NativeWindowHandle
  if ($h -eq $fg) { return $true }
  if ($Win::IsIconic($h)) { [void]$Win::ShowWindow($h, 9) }
  $me = $Win::GetCurrentThreadId()
  [void]$Win::AttachThreadInput($me, $fgThread, $true)
  try {
    [void]$Win::BringWindowToTop($h)
    [void]$Win::SetForegroundWindow($h)
  } finally {
    [void]$Win::AttachThreadInput($me, $fgThread, $false)
  }
  return $true
}
$A = [System.Windows.Automation.AutomationElement]
$T = [System.Windows.Automation.ControlType]
# The marker without its brackets: a collapsed group's header shows a cut-off
# title, which loses the closing bracket.
$marker = '${marker.replace(/[[\]]/g, '')}'
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
# Every element in the window whose name carries the marker. A plain substring
# test: a wildcard match would read the marker's brackets as a character class and match
# nearly every tab.
function Find-Marked($el, $depth, $hits) {
  if ($depth -gt 14) { return }
  $c = $walker.GetFirstChild($el)
  while ($c -ne $null) {
    $name = $c.Current.Name
    if ($name -ne $null -and $name.Contains($marker)) { [void]$hits.Add($c) }
    if ($c.Current.ControlType -ne $T::Document) { Find-Marked $c ($depth + 1) $hits }
    $c = $walker.GetNextSibling($c)
  }
}
function Find-Tab($w) {
  $hits = New-Object System.Collections.ArrayList
  Find-Marked $w 0 $hits
  $EC = [System.Windows.Automation.ExpandCollapsePattern]::Pattern
  $header = $null
  foreach ($h in $hits) {
    # A group header can expand and collapse; a tab cannot.
    $isHeader = $h.GetSupportedPatterns() -contains $EC
    if ($isHeader) { if ($header -eq $null) { $header = $h } ; continue }
    if ($h.Current.ControlType -eq $T::TabItem -and -not $h.Current.IsOffscreen) { return @{ tab = $h } }
  }
  if ($header -ne $null) { return @{ header = $header } }
  if ($hits.Count -gt 0) { return @{ header = $hits[0] } }
  return $null
}
# The extension keeps its tabs in a tab group, which may be collapsed. Then the
# tab is not in the strip at all and only the group's header carries its
# title, so the group is opened first.
function Expand-Group($header) {
  $p = $null
  if ($header.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$p)) {
    try { $p.Expand(); return $true } catch {}
  }
  if ($header.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$p)) {
    try { $p.Invoke(); return $true } catch {}
  }
  return $false
}
$cls = New-Object System.Windows.Automation.PropertyCondition($A::ClassNameProperty, 'Chrome_WidgetWin_1')
$wins = $A::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, $cls)
foreach ($w in $wins) {
  $found = Find-Tab $w
  if ($found -eq $null) { continue }
  # Not looking at Chrome (a game, say): touch nothing, because even selecting
  # a tab would pull Chrome to the front.
  if (-not (Chrome-InFront $w)) { 'background'; exit 0 }
  if ($found.header -ne $null) {
    if (-not (Expand-Group $found.header)) { [void](Raise-IfChromeInFront $w); 'collapsed'; exit 0 }
    Start-Sleep -Milliseconds 300
    $found = Find-Tab $w
    if ($found -eq $null -or $found.tab -eq $null) { [void](Raise-IfChromeInFront $w); 'collapsed'; exit 0 }
  }
  $p = $null
  $selected = $false
  if ($found.tab.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$p)) {
    try { $p.Select(); Start-Sleep -Milliseconds 150; $selected = $p.Current.IsSelected } catch {}
  }
  $raised = Raise-IfChromeInFront $w
  if ($selected) { 'focused' } else { 'found' }
  if ($raised) { 'raised' }
  exit 0
}
'missing'`
}

/** macOS: Chrome's own scripting dictionary switches the tab directly. */
export function macScript(marker) {
  return `set marker to "${marker}"
repeat with appName in {"Google Chrome", "Microsoft Edge", "Chromium"}
  if application appName is running then
    tell application appName
      repeat with w in windows
        set i to 0
        repeat with t in tabs of w
          set i to i + 1
          if title of t contains marker then
            set active tab index of w to i
            return "focused"
          end if
        end repeat
      end repeat
    end tell
  end if
end repeat
return "missing"`
}

/** Under WSL Chrome is a Windows program, so the Windows route applies. */
function onWsl() {
  return process.platform === 'linux' && Boolean(process.env.WSL_DISTRO_NAME)
}

/** Which OS hook to use here, or null where there is none. */
export function osCommand(marker, platform = process.platform) {
  if (platform === 'win32' || (platform === 'linux' && onWsl())) {
    return {
      cmd: 'powershell.exe',
      args: ['-NoProfile', '-NonInteractive', '-STA', '-Command', windowsScript(marker)],
    }
  }
  if (platform === 'darwin') return { cmd: 'osascript', args: ['-e', macScript(marker)] }
  return null
}

/** Said once per run, so a collapsed group doesn't fill the log. */
let warnedCollapsed = false

/** Run the OS step. Resolves to what it printed, or '' on any failure. */
function runOs(command) {
  return new Promise((resolve) => {
    let out = ''
    let child
    try {
      child = spawn(command.cmd, command.args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    } catch {
      return resolve('')
    }
    const timer = setTimeout(() => child.kill(), OS_TIMEOUT_MS)
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => {
      if (process.env.JARVIS_DEBUG === '1') process.stderr.write(`[jarvis] focus: ${d}`)
    })
    child.on('error', () => {
      clearTimeout(timer)
      resolve('')
    })
    child.on('close', () => {
      clearTimeout(timer)
      resolve(out.trim())
    })
  })
}

/**
 * Bring `tab` to the front.
 *
 * @param {(name: string, args: object) => Promise<any>} call  one extension tool call
 * @param {number} tab
 * @returns {Promise<boolean>} whether the OS reported the tab shown
 */
export async function focusTab(call, tab) {
  if (!FOLLOW_TABS || typeof tab !== 'number') return false
  const command = osCommand('probe')
  if (!command) return false
  const marker = makeMarker()
  try {
    const marked = await call('javascript_tool', {
      action: 'javascript_exec',
      tabId: tab,
      text: markScript(marker),
    })
    if (!marked || marked.error) return false
    const said = await runOs(osCommand(marker))
    if (said.includes('collapsed') && !warnedCollapsed) {
      warnedCollapsed = true
      console.log(
        "[jarvis] can't show JARVIS's tab: its Claude tab group is collapsed in Chrome. " +
          'Click the group name in the tab strip once to expand it.',
      )
    }
    return said.includes('focused')
  } catch {
    return false
  } finally {
    // Put the title back now rather than waiting for the page's own timer, so
    // the marker is on screen for as short a time as possible.
    call('javascript_tool', { action: 'javascript_exec', tabId: tab, text: unmarkScript(marker) }).catch(
      () => {},
    )
  }
}
