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
 * Windows: find the tab item whose name carries the marker, raise its window,
 * and select it.
 *
 * The walk skips Document elements, which are the web pages themselves. Asking
 * for every descendant of a Chrome window would switch on accessibility for
 * every page in it, which is slow for the search and costs the browser for as
 * long as it stays on. The tab strip is shallow; the pages are not.
 *
 * Selection goes through SelectionItemPattern, which Chrome's tabs implement.
 * If that is missing or does not take, the tab is clicked instead and the mouse
 * is put back where it was.
 */
export function windowsScript(marker) {
  return `$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -Namespace JarvisFocus -Name Win -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(System.IntPtr h);
[DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern bool ShowWindow(System.IntPtr h, int n);
[DllImport("user32.dll")] public static extern bool IsIconic(System.IntPtr h);
[DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, System.UIntPtr e);
[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
[DllImport("user32.dll")] public static extern bool GetCursorPos(out System.Drawing.Point p);
[DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, uint d, System.UIntPtr e);
'@ -ReferencedAssemblies System.Drawing
$A = [System.Windows.Automation.AutomationElement]
$T = [System.Windows.Automation.ControlType]
$marker = '${marker}'
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
function Find-Tab($el, $depth) {
  if ($depth -gt 14) { return $null }
  $c = $walker.GetFirstChild($el)
  while ($c -ne $null) {
    $ct = $c.Current.ControlType
    if ($ct -eq $T::TabItem -and $c.Current.Name -like "*$marker*") { return $c }
    if ($ct -ne $T::Document) {
      $hit = Find-Tab $c ($depth + 1)
      if ($hit -ne $null) { return $hit }
    }
    $c = $walker.GetNextSibling($c)
  }
  return $null
}
$cls = New-Object System.Windows.Automation.PropertyCondition($A::ClassNameProperty, 'Chrome_WidgetWin_1')
$wins = $A::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, $cls)
foreach ($w in $wins) {
  $tab = Find-Tab $w 0
  if ($tab -eq $null) { continue }
  $h = [System.IntPtr]$w.Current.NativeWindowHandle
  if ([JarvisFocus.Win]::IsIconic($h)) { [void][JarvisFocus.Win]::ShowWindow($h, 9) }
  if ([JarvisFocus.Win]::GetForegroundWindow() -ne $h) {
    # Windows only lets the foreground app hand focus away. A tapped Alt key
    # counts as user input, which lifts that lock for the next call.
    [JarvisFocus.Win]::keybd_event(0x12, 0, 0, [System.UIntPtr]::Zero)
    [JarvisFocus.Win]::keybd_event(0x12, 0, 2, [System.UIntPtr]::Zero)
    [void][JarvisFocus.Win]::SetForegroundWindow($h)
  }
  $p = $null
  $selected = $false
  if ($tab.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$p)) {
    try { $p.Select(); Start-Sleep -Milliseconds 150; $selected = $p.Current.IsSelected } catch {}
  }
  if (-not $selected) {
    $r = $tab.Current.BoundingRectangle
    if (-not $r.IsEmpty) {
      $old = New-Object System.Drawing.Point
      [void][JarvisFocus.Win]::GetCursorPos([ref]$old)
      [void][JarvisFocus.Win]::SetCursorPos([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2))
      [JarvisFocus.Win]::mouse_event(2, 0, 0, 0, [System.UIntPtr]::Zero)
      [JarvisFocus.Win]::mouse_event(4, 0, 0, 0, [System.UIntPtr]::Zero)
      [void][JarvisFocus.Win]::SetCursorPos($old.X, $old.Y)
      $selected = $true
    }
  }
  if ($selected) { 'focused' } else { 'found' }
  exit 0
}
'missing'`
}

/** macOS: Chrome's own scripting dictionary does all of it directly. */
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
            set index of w to 1
            activate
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
