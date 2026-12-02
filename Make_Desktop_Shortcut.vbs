' Creates a Csnister shortcut on your Desktop.
Option Explicit
Dim fso, sh, here, lnk
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh  = CreateObject("WScript.Shell")
here = fso.GetParentFolderName(WScript.ScriptFullName)

Set lnk = sh.CreateShortcut(sh.SpecialFolders("Desktop") & "\Csnister.lnk")
lnk.TargetPath       = here & "\Csnister.vbs"
lnk.WorkingDirectory = here
lnk.Description      = "Csnister - FL Studio AI Producer"
lnk.IconLocation     = "%SystemRoot%\System32\imageres.dll,166"
lnk.Save

MsgBox "Done. 'Csnister' is on your Desktop." & vbCrLf & vbCrLf & _
       "Right-click it and choose 'Pin to taskbar' to keep it handy.", _
       64, "Csnister"
