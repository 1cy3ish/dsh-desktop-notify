' DeepSeek Harness notification click handler.
'
' Windows runs this when a notification button or body carrying the `dshnotify:`
' protocol is pressed, passing the launch URI as the single argument.
'
' It is VBScript on purpose: wscript.exe is a GUI-subsystem host, so no console
' window flashes when the button is pressed.
'
' Two URI shapes are handled:
'   dshnotify:jump?session=<id>                                  (ordinary toast)
'   dshnotify:action?req=<id>&choice=allow|deny|optN|open&session=<id>
'
' For an action, the choice is posted to the host, which resolves the pending
' approval/question. Only `open` (and the ordinary jump) also raises the app.

Option Explicit

Dim shell, fso, tracePath, uri, origin, token, url, http, status, targetText
Dim requestId, choice, sessionId

Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

tracePath = shell.ExpandEnvironmentStrings("%TEMP%") & "\dsh-desktop-notify-click.log"

Sub Trace(message)
    On Error Resume Next
    Dim log
    Set log = fso.OpenTextFile(tracePath, 8, True)
    log.WriteLine Now & "." & Right("000" & CStr(Int((Timer - Int(Timer)) * 1000)), 3) & " " & message
    log.Close
    On Error GoTo 0
End Sub

' The host's per-mount target file, in its current ini or old JSON shape.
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

' One query parameter from a dshnotify: URI.
Function ParamOf(text, key)
    Dim marker, rest, amp
    ParamOf = ""
    marker = InStr(1, text, key & "=", vbTextCompare)
    If marker = 0 Then Exit Function
    rest = Mid(text, marker + Len(key) + 1)
    amp = InStr(rest, "&")
    If amp > 0 Then rest = Left(rest, amp - 1)
    ParamOf = rest
End Function

Sub FocusApp()
    On Error Resume Next
    ' The desktop app's own `dsh://open` protocol handler focuses the existing
    ' window (second-instance) instead of starting a second one.
    shell.Run "dsh://open", 0, False
    If Err.Number <> 0 Then
        Trace "focus-failed " & Err.Description
        Err.Clear
    Else
        Trace "focused"
    End If
    On Error GoTo 0
End Sub

Sub PostUrl(address, label)
    On Error Resume Next
    Set http = CreateObject("MSXML2.XMLHTTP")
    http.Open "GET", address, False
    http.Send
    status = http.Status
    If Err.Number <> 0 Then
        Trace label & "-failed " & Err.Description
        Err.Clear
    Else
        Trace label & " status=" & status
    End If
    On Error GoTo 0
End Sub

uri = ""
If WScript.Arguments.Count > 0 Then uri = WScript.Arguments(0)
Trace "click " & uri

sessionId = ParamOf(uri, "session")
requestId = ParamOf(uri, "req")
choice = ParamOf(uri, "choice")

targetText = ReadTarget()
origin = ValueOf(targetText, "origin")
token = ValueOf(targetText, "token")

If origin <> "" And token <> "" And requestId <> "" And choice <> "" Then
    url = origin & "/dsh-desktop-notify/action?token=" & token & "&req=" & requestId & "&choice=" & choice
    If sessionId <> "" Then url = url & "&session=" & sessionId
    PostUrl url, "action-posted"
    ' Only explicit "open" raises the app; allow / deny / option picks stay silent.
    If LCase(choice) = "open" Then FocusApp
ElseIf origin <> "" And token <> "" And sessionId <> "" Then
    url = origin & "/dsh-desktop-notify/jump?token=" & token & "&session=" & sessionId
    PostUrl url, "posted"
    FocusApp
Else
    Trace "no-session-or-target"
End If
