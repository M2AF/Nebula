# Closes the running Nebula cleanly (WM_CLOSE to its own top-level windows), the same as clicking the window's X.
# It never kills the process: if Nebula is still running after the wait, it says so and exits with code 1.
# Usage: & .\scripts\close-nebula.ps1 [-TimeoutSeconds 60]
param([int]$TimeoutSeconds = 60)

$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class NebulaWindows {
  delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hWnd, StringBuilder name, int max);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr w, IntPtr l);
  // Posts WM_CLOSE to every Chromium top-level window (visible, hidden or minimized) owned by the given processes.
  public static int Close(HashSet<uint> pids) {
    int sent = 0;
    EnumWindows((hWnd, _) => {
      uint pid; GetWindowThreadProcessId(hWnd, out pid);
      if (!pids.Contains(pid)) return true;
      var name = new StringBuilder(64); GetClassName(hWnd, name, name.Capacity);
      if (name.ToString() == "Chrome_WidgetWin_1" && PostMessage(hWnd, 0x0010, IntPtr.Zero, IntPtr.Zero)) sent++;
      return true;
    }, IntPtr.Zero);
    return sent;
  }
}
'@

$running = @(Get-Process -Name Nebula -ErrorAction SilentlyContinue)
if ($running.Count -eq 0) { Write-Output 'Nebula is not running.'; exit 0 }

$pids = [System.Collections.Generic.HashSet[uint32]]::new()
foreach ($process in $running) { [void]$pids.Add([uint32]$process.Id) }
$sent = [NebulaWindows]::Close($pids)
Write-Output "Sent WM_CLOSE to $sent Nebula window(s); waiting up to $TimeoutSeconds s for it to exit..."

$deadline = (Get-Date).AddSeconds($TimeoutSeconds)
while ((Get-Date) -lt $deadline) {
  if (@(Get-Process -Name Nebula -ErrorAction SilentlyContinue).Count -eq 0) { Write-Output 'Nebula closed.'; exit 0 }
  Start-Sleep -Milliseconds 500
}
Write-Output 'Nebula is still running. Close it from its window (it was not killed).'
exit 1
