#requires -Version 5.1
# Remove one dsh-desktop-notify toast by its Tag / Group / AppUserModelID.
# All inputs arrive through the environment, like lib/toast.ps1.

$ErrorActionPreference = 'Stop'

$tracePath = Join-Path ([System.IO.Path]::GetTempPath()) 'dsh-desktop-notify-script.log'
function Write-Trace([string] $line) {
    try {
        Add-Content -LiteralPath $tracePath -Value ((Get-Date).ToString('o') + ' ' + $line) -Encoding UTF8
    } catch { }
}

$appId = [System.Environment]::GetEnvironmentVariable('DSH_NOTIFY_APPID')
$tag = [System.Environment]::GetEnvironmentVariable('DSH_NOTIFY_TAG')
$group = [System.Environment]::GetEnvironmentVariable('DSH_NOTIFY_GROUP')
if ([string]::IsNullOrWhiteSpace($appId) -or [string]::IsNullOrWhiteSpace($tag)) {
    Write-Trace 'dismiss skipped (missing appId/tag)'
    exit 0
}

try {
    [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
    [Windows.UI.Notifications.ToastNotificationManager]::History.Remove($tag, $group, $appId) | Out-Null
    Write-Trace ("dismissed tag=$tag")
} catch {
    Write-Trace ('dismiss-failed ' + $_.Exception.Message)
    exit 0
}
exit 0
