#requires -Version 5.1
# DeepSeek Harness desktop toast.
#
# Raises one Windows toast notification and exits. All input arrives through the
# environment, which carries Unicode across CreateProcessW without quoting or
# code-page trouble:
#
#   DSH_NOTIFY_TITLE     headline text (required)
#   DSH_NOTIFY_BODY      body line, may be empty
#   DSH_NOTIFY_FOOTER    small attribution line, may be empty
#   DSH_NOTIFY_ICON      absolute path to a PNG shown in the toast
#   DSH_NOTIFY_APPID     AppUserModelID the toast is attributed to
#   DSH_NOTIFY_APPNAME   display name registered for that AppUserModelID
#   DSH_NOTIFY_TAG       up to 16 characters; repeats replace the previous toast
#   DSH_NOTIFY_GROUP     up to 16 characters; groups related toasts
#   DSH_NOTIFY_SOUND     "0" raises the toast silently
#   DSH_NOTIFY_LONG      "1" keeps the toast on screen longer
#   DSH_NOTIFY_ACTIONS   base64 UTF-8 JSON array of { label, uri } buttons
#
# Exit codes: 0 toast shown, 3 toast infrastructure unavailable, 4 bad input.

$ErrorActionPreference = 'Stop'

# One line per run in the temp directory. A toast leaves no trace when the caller
# cannot see the screen, so this is what turns "nothing happened" into an answer:
# did the script run, and did the platform accept the toast?
$tracePath = Join-Path ([System.IO.Path]::GetTempPath()) 'dsh-desktop-notify-script.log'
function Write-Trace([string] $line) {
    try {
        Add-Content -LiteralPath $tracePath -Value ((Get-Date).ToString('o') + ' ' + $line) -Encoding UTF8
    } catch { }
}

function Get-EnvText([string] $name) {
    return [System.Environment]::GetEnvironmentVariable($name)
}

function ConvertTo-XmlText([string] $value) {
    if ([string]::IsNullOrEmpty($value)) { return '' }
    return $value.Replace('&', '&amp;').Replace('<', '&lt;').Replace('>', '&gt;').Replace('"', '&quot;').Replace("'", '&apos;')
}

function Limit-Text([string] $value, [int] $max) {
    if ([string]::IsNullOrEmpty($value)) { return '' }
    $flat = ($value -replace '\s+', ' ').Trim()
    if ($flat.Length -le $max) { return $flat }
    return $flat.Substring(0, $max - 1).TrimEnd() + [char]0x2026
}

function Initialize-AppIdentity([string] $appId, [string] $displayName, [string] $iconPath) {
    # Windows attributes an unpackaged toast to an AppUserModelID. Writing the
    # per-user registration gives the toast its real name and icon instead of the
    # generic "Windows PowerShell" label; a failure here is not fatal.
    #
    # An id that already belongs to a registered Start-menu app must be left alone:
    # that app owns its own name/icon, and rewriting them would change its toasts.
    if ([string]::IsNullOrWhiteSpace($appId)) { return }
    if ($appId -eq 'com.deepseek.dsh') { return }
    try {
        $key = 'HKCU:\Software\Classes\AppUserModelId\' + $appId
        if (-not (Test-Path -LiteralPath $key)) {
            New-Item -Path $key -Force | Out-Null
        }
        if (-not [string]::IsNullOrWhiteSpace($displayName)) {
            $current = (Get-ItemProperty -Path $key -Name 'DisplayName' -ErrorAction SilentlyContinue).DisplayName
            if ($current -ne $displayName) {
                New-ItemProperty -Path $key -Name 'DisplayName' -Value $displayName -PropertyType String -Force | Out-Null
            }
        }
        if (-not [string]::IsNullOrWhiteSpace($iconPath) -and (Test-Path -LiteralPath $iconPath)) {
            $currentIcon = (Get-ItemProperty -Path $key -Name 'IconUri' -ErrorAction SilentlyContinue).IconUri
            if ($currentIcon -ne $iconPath) {
                New-ItemProperty -Path $key -Name 'IconUri' -Value $iconPath -PropertyType String -Force | Out-Null
            }
        }
    } catch {
        # Registration is cosmetic; delivery does not depend on it.
    }
}

$title = Limit-Text (Get-EnvText 'DSH_NOTIFY_TITLE') 120
if ([string]::IsNullOrWhiteSpace($title)) { $title = 'DeepSeek Harness' }
$body = Limit-Text (Get-EnvText 'DSH_NOTIFY_BODY') 320
$footer = Limit-Text (Get-EnvText 'DSH_NOTIFY_FOOTER') 80
$icon = Get-EnvText 'DSH_NOTIFY_ICON'
$appId = Get-EnvText 'DSH_NOTIFY_APPID'
$appName = Get-EnvText 'DSH_NOTIFY_APPNAME'
$tag = Get-EnvText 'DSH_NOTIFY_TAG'
$group = Get-EnvText 'DSH_NOTIFY_GROUP'
$silent = (Get-EnvText 'DSH_NOTIFY_SOUND') -eq '0'
$long = (Get-EnvText 'DSH_NOTIFY_LONG') -eq '1'
# A protocol URI such as `dshnotify:jump?session=…`: clicking the toast body (and the
# button below) hands it to the shell, which runs the handler registered for that
# scheme. Absent, the toast stays informational.
$launch = Get-EnvText 'DSH_NOTIFY_LAUNCH'
$actionLabel = Get-EnvText 'DSH_NOTIFY_ACTION_LABEL'
$actionsBase64 = Get-EnvText 'DSH_NOTIFY_ACTIONS'
$actionItems = @()
if (-not [string]::IsNullOrWhiteSpace($actionsBase64)) {
    try {
        $actionsJson = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($actionsBase64))
        $parsedActions = $actionsJson | ConvertFrom-Json
        foreach ($item in @($parsedActions)) {
            if ($null -eq $item) { continue }
            $label = Limit-Text ([string]$item.label) 60
            $uri = [string]$item.uri
            if ([string]::IsNullOrWhiteSpace($uri)) { continue }
            $actionItems += [pscustomobject]@{ Label = $label; Uri = $uri }
            if ($actionItems.Count -ge 5) { break }
        }
    } catch {
        Write-Trace ('bad-actions ' + $_.Exception.Message)
        $actionItems = @()
    }
}

if ([string]::IsNullOrWhiteSpace($appId)) {
    $appId = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'
}

Write-Trace ("start pid=$PID appId=$appId title=" + ([string]$title).Substring(0, [Math]::Min(40, ([string]$title).Length)))

Initialize-AppIdentity $appId $appName $icon

try {
    [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
    [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
} catch {
    Write-Trace ('winrt-unavailable ' + $_.Exception.Message)
    [Console]::Error.WriteLine('toast unavailable: ' + $_.Exception.Message)
    exit 3
}

$parts = New-Object System.Collections.Generic.List[string]
$parts.Add('<text>' + (ConvertTo-XmlText $title) + '</text>')
if (-not [string]::IsNullOrWhiteSpace($body)) {
    $parts.Add('<text>' + (ConvertTo-XmlText $body) + '</text>')
}
if (-not [string]::IsNullOrWhiteSpace($footer)) {
    $parts.Add('<text placement="attribution">' + (ConvertTo-XmlText $footer) + '</text>')
}
if (-not [string]::IsNullOrWhiteSpace($icon) -and (Test-Path -LiteralPath $icon)) {
    $uri = ([System.Uri]$icon).AbsoluteUri
    $parts.Add('<image placement="appLogoOverride" hint-crop="circle" src="' + (ConvertTo-XmlText $uri) + '" />')
}

$audio = ''
if ($silent) { $audio = '<audio silent="true" />' }
$duration = 'short'
if ($long) { $duration = 'long' }

$activation = ''
$actions = ''
if (-not [string]::IsNullOrWhiteSpace($launch)) {
    $escapedLaunch = ConvertTo-XmlText $launch
    # `<toast>` carries its launch target in `launch`; an `<action>` carries it in
    # `arguments`. Using `launch` on the action made Windows reject the whole
    # binding and display its fallback card (app name + "新通知") instead of our
    # title and body — measured, with the full payload still stored in the database.
    #
    # Both levels are declared: the button is the reliable path, and the toast-level
    # `activationType` lets a click on the card body itself reach the same handler
    # instead of merely focusing the window.
    $activation = ' activationType="protocol" launch="' + $escapedLaunch + '"'
}
if ($actionItems.Count -gt 0) {
    $buttons = New-Object System.Collections.Generic.List[string]
    foreach ($item in $actionItems) {
        $buttons.Add('<action content="' + (ConvertTo-XmlText $item.Label) +
            '" activationType="protocol" arguments="' + (ConvertTo-XmlText $item.Uri) + '" />')
    }
    $actions = '<actions>' + ($buttons -join '') + '</actions>'
} elseif (-not [string]::IsNullOrWhiteSpace($launch)) {
    $label = '打开会话'
    if (-not [string]::IsNullOrWhiteSpace($actionLabel)) { $label = $actionLabel }
    $actions = '<actions><action content="' + (ConvertTo-XmlText $label) +
        '" activationType="protocol" arguments="' + (ConvertTo-XmlText $launch) + '" /></actions>'
}

$xmlText = '<toast duration="' + $duration + '"' + $activation + '><visual><binding template="ToastGeneric">' +
    ($parts -join '') +
    '</binding></visual>' + $actions + $audio + '</toast>'

$document = New-Object Windows.Data.Xml.Dom.XmlDocument
$document.LoadXml($xmlText)

$toast = New-Object Windows.UI.Notifications.ToastNotification $document
if (-not [string]::IsNullOrWhiteSpace($tag)) {
    try { $toast.Tag = $tag } catch { }
}
if (-not [string]::IsNullOrWhiteSpace($group)) {
    try { $toast.Group = $group } catch { }
}

try {
    $notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId)
    $notifier.Show($toast)
    Write-Trace 'shown'
} catch {
    Write-Trace ('failed ' + $_.Exception.Message)
    [Console]::Error.WriteLine('toast failed: ' + $_.Exception.Message)
    exit 3
}

exit 0
