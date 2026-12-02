' Launches Csnister with no console window.
Option Explicit
Dim fso, sh, here, pyw, args
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh  = CreateObject("WScript.Shell")

here = fso.GetParentFolderName(WScript.ScriptFullName)
pyw  = here & "\.venv\Scripts\pythonw.exe"

If Not fso.FileExists(pyw) Then
    MsgBox "Setup hasn't been run yet." & vbCrLf & vbCrLf & _
           "Double-click setup.bat first.", 48, "Csnister"
    WScript.Quit 1
End If

If Not fso.FileExists(here & "\.env") Then
    MsgBox "No .env file found." & vbCrLf & vbCrLf & _
           "Copy .env.example to .env and paste your Gemini key into it.", _
           48, "Csnister"
    WScript.Quit 1
End If

args = ""
If WScript.Arguments.Count > 0 Then args = " " & WScript.Arguments(0)

sh.CurrentDirectory = here
sh.Run """" & pyw & """ """ & here & "\app.py""" & args, 0, False
