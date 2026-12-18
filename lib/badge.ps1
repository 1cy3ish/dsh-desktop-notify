#requires -Version 5.1
# Persistent taskbar-badge helper for dsh-desktop-notify.
#
# The host spawns this once and writes one integer per line to stdin:
#
#   0   -> remove the overlay icon
#   1-99 -> black circle with the white number
#   >99 -> "99+"
#
# A persistent process (rather than "start, set, exit") is required because the
# taskbar uses the HICON passed to ITaskbarList3::SetOverlayIcon; the handle must
# stay alive for as long as the badge is shown. Running under -STA lets the COM
# taskbar object work correctly.

$ErrorActionPreference = 'Stop'

try {
    Add-Type -AssemblyName System.Drawing -ErrorAction Stop
    Add-Type -TypeDefinition (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'badge.cs') -Raw -Encoding UTF8) -ReferencedAssemblies System.Drawing -ErrorAction Stop
    [DshTaskbarBadge]::Initialize() | Out-Null
} catch {
    [Console]::Out.WriteLine('init-error ' + $_.Exception.Message)
    [Console]::Out.Flush()
    exit 1
}

[Console]::Out.WriteLine('ready')
[Console]::Out.Flush()

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    $trimmed = $line.Trim()
    if ($trimmed -eq '') { continue }

    $count = 0
    if (-not [int]::TryParse($trimmed, [ref]$count)) { continue }
    try {
        $result = [DshTaskbarBadge]::SetBadge([Math]::Max(0, [Math]::Min(9999, $count)))
        [Console]::Out.WriteLine($result)
        [Console]::Out.Flush()
    } catch {
        [Console]::Out.WriteLine('error ' + $_.Exception.Message)
        [Console]::Out.Flush()
    }
}

try { [DshTaskbarBadge]::Clear() | Out-Null } catch { }
