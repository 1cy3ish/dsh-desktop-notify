' DeepSeek Harness notification click handler.
'
' Windows runs this when a notification button carrying the `dshnotify:` protocol is
' pressed, passing the launch URI as the single argument.
'
' It is VBScript on purpose: wscript.exe is a GUI-subsystem host, so no console
' window flashes when the button is pressed. The PowerShell handler this replaces
' showed a black box for a split second before -WindowStyle Hidden took effect.
'
' The script tells the running host which session was asked for, then brings the
' desktop app forward. The page picks the pending jump up on its next poll.

Option Explicit

Dim shell, fso, tracePath, uri, sessionId, origin, token, url, http, status, marker, rest, amp, targetText

Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

tracePath = shell.ExpandEnvironmentStrings("%TEMP%") & "\dsh-desktop-notify-click.log"

Sub Trace(message)
    On Error Resume Next
    Dim log
    Set log = fso.OpenTextFile(tracePath, 8, True)
    log.WriteLine Now & " " & message
    log.Close
    On Error GoTo 0
End Sub

' The host's per-mount target file. It has been written as JSON and as a two-line
' ini over its lifetime; this reads either shape so an older host still works.
Function ReadTarget()
    Dim candidates, index, path, text
    candidates = Array( _
        shell.ExpandEnvironmentStrings("%TEMP%") & "\dsh-desktop-notify-click.ini", _
        shell.ExpandEnvironmentStrings("%TEMP%") & "\dsh-desktop-notify-click.json")
    ReadTarget = ""
    For index = 0 To UBound(candidates)
        path = candidates(index)
        If fso.FileExists(path) Then
            On Error Resume Next
            text = fso.OpenTextFile(path, 1, False).ReadAll
            If Err.Number = 0 Then
                ReadTarget = text
                Exit Function
            End If
            Err.Clear
            On Error GoTo 0
        End If
    Next
End Function

' Value after `key`, accepting `key=value`, `key: value` and `"key":"value"`.
Function ValueOf(text, key)
    Dim at, tail, result, ch
    ValueOf = ""
    at = InStr(text, key)
    If at = 0 Then Exit Function
    tail = Mid(text, at + Len(key))
    Do While Len(tail) > 0
        ch = Left(tail, 1)
        If ch = "=" Or ch = ":" Or ch = """" Or ch = " " Then
            tail = Mid(tail, 2)
        Else
            Exit Do
        End If
    Loop
    result = ""
    Do While Len(tail) > 0
        ch = Left(tail, 1)
        If ch = """" Or ch = "," Or ch = "}" Or ch = vbCr Or ch = vbLf Or ch = "&" Then Exit Do
        result = result & ch
        tail = Mid(tail, 2)
    Loop
    ValueOf = result
End Function

uri = ""
If WScript.Arguments.Count > 0 Then uri = WScript.Arguments(0)
Trace "click " & uri

' session=<id> out of the launch URI (the only parameter this scheme carries).
sessionId = ""
marker = InStr(uri, "session=")
If marker > 0 Then
    rest = Mid(uri, marker + 8)
    amp = InStr(rest, "&")
    If amp > 0 Then rest = Left(rest, amp - 1)
    sessionId = rest
End If

targetText = ReadTarget()
origin = ValueOf(targetText, "origin")
token = ValueOf(targetText, "token")

If origin <> "" And token <> "" And sessionId <> "" Then
    url = origin & "/dsh-desktop-notify/jump?token=" & token & "&session=" & sessionId
    On Error Resume Next
    Set http = CreateObject("MSXML2.XMLHTTP")
    http.Open "GET", url, False
    http.Send
    status = http.Status
    If Err.Number <> 0 Then
        Trace "post-failed " & Err.Description
        Err.Clear
    Else
        Trace "posted status=" & status
    End If
    On Error GoTo 0
Else
    Trace "no-session-or-target"
End If

' Bring the app forward. The desktop app's own `dsh://open` protocol handler focuses
' the existing window (second-instance) instead of starting a second one.
On Error Resume Next
shell.Run "dsh://open", 0, False
If Err.Number <> 0 Then
    Trace "focus-failed " & Err.Description
    Err.Clear
Else
    Trace "focused"
End If
On Error GoTo 0
