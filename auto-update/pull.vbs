' מושך עדכונים מ-GitHub ברקע, בלי חלון. מופעל אוטומטית כל 10 דקות ע"י המשימה המתוזמנת.
' התוצאה האחרונה נשמרת ב-auto-update\update.log
Set fso = CreateObject("Scripting.FileSystemObject")
here = fso.GetParentFolderName(WScript.ScriptFullName)
repo = fso.GetParentFolderName(here)
Set sh = CreateObject("WScript.Shell")
sh.Run "cmd /c cd /d """ & repo & """ && (echo %date% %time% & git pull --ff-only) > """ & here & "\update.log"" 2>&1", 0, True
