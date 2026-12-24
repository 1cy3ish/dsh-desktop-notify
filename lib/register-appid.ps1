#requires -Version 5.1
# Give the plugin's AppUserModelID a Start-menu identity.
#
# Windows renders toasts for any AppUserModelID, but it only delivers toast
# ACTIVATION (a click) to an id backed by a Start-menu shortcut. Without this file's
# shortcut, clicking the notification silently does nothing — the protocol handler
# never runs.
#
# The shortcut carries its own name ("DeepSeek Harness Notify") and never touches an
# existing app shortcut: the desktop app's "DeepSeek Harness.lnk" keeps its identity.
#
# Target: explorer.exe with `dsh://open` as its argument. An earlier revision pointed
# the shortcut at `powershell.exe -WindowStyle Hidden -Command "Start-Process
# 'dsh://open'"`, which several antivirus products flag as a heuristic LNK trojan
# (HEUR:Trojan/LNK.Agent.b) purely because of the hidden PowerShell launch. Explorer
# starts the same protocol with no hidden shell and no script.

param(
    [string] $AppId = 'DeepSeek.Harness.Notify',
    [string] $DisplayName = 'DeepSeek Harness Notify'
)

$ErrorActionPreference = 'Continue'

$programs = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
$shortcutPath = Join-Path $programs ($DisplayName + '.lnk')
$tracePath = Join-Path ([System.IO.Path]::GetTempPath()) 'dsh-desktop-notify-appid.log'

function Write-Trace([string] $line) {
    try {
        Add-Content -LiteralPath $tracePath -Value ((Get-Date).ToString('o') + ' ' + $line) -Encoding UTF8
    } catch { }
}

$source = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'aumid.cs') -Raw -Encoding UTF8

try {
    Add-Type -TypeDefinition $source -Language CSharp -ErrorAction Stop
} catch {
    Write-Trace ('add-type-failed ' + $_.Exception.Message)
    exit 1
}

try {
    if (-not (Test-Path -LiteralPath $programs)) { New-Item -ItemType Directory -Path $programs -Force | Out-Null }

    $shell = New-Object -ComObject WScript.Shell
    $explorer = Join-Path $env:SystemRoot 'explorer.exe'

    # Refuse to take over a shortcut that belongs to another program. The two targets
    # this script has ever written (explorer.exe and the old powershell.exe launcher)
    # are ours; anything else is left alone.
    if (Test-Path -LiteralPath $shortcutPath) {
        $existing = $shell.CreateShortcut($shortcutPath)
        $ours = $existing.TargetPath -eq '' -or
            $existing.TargetPath -like '*powershell*' -or
            $existing.TargetPath -like '*explorer.exe'
        if (-not $ours) {
            Write-Trace ('kept-foreign-shortcut ' + $shortcutPath)
            exit 3
        }
    }

    $shortcut = $shell.CreateShortcut($shortcutPath)
    $shortcut.TargetPath = $explorer
    # Clicking the Start-menu entry brings the app forward instead of opening a shell.
    $shortcut.Arguments = 'dsh://open'
    $shortcut.Description = $DisplayName
    $shortcut.WorkingDirectory = $env:SystemRoot
    # Clear any icon override an earlier revision may have written; this identity
    # shortcut is never meant to be a user-facing launcher. `,0` means the target's
    # own default icon (explorer.exe).
    $shortcut.IconLocation = ',0'
    $shortcut.Save()

    [DshAumid]::Set($shortcutPath, $AppId)
    $readBack = [DshAumid]::Get($shortcutPath)
    Write-Trace ('shortcut=' + $shortcutPath + ' aumid=' + $readBack)
    if ($readBack -ne $AppId) { exit 2 }
    exit 0
} catch {
    Write-Trace ('register-failed ' + $_.Exception.Message)
    exit 1
}
