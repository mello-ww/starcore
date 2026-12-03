# Answers the system's file dialog of one process, for tests/e2e/save.mjs: waits for the dialog,
# puts a path in its name field, presses its default button, and says yes if the system then
# asks whether to replace a file. The dialog's controls are found by their ids, which do not
# depend on the system's language, and driven with plain window messages.
param([int]$ProcessId, [string]$Path, [int]$TimeoutSeconds = 30)

Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -Namespace StarCoreCheck -Name Native -MemberDefinition @'
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr window, uint message, IntPtr wide, string text);
[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, uint message, IntPtr wide, IntPtr lparam);
'@

$A = [System.Windows.Automation.AutomationElement]
$T = [System.Windows.Automation.TreeScope]
$P = [System.Windows.Automation.PropertyCondition]
$isDialog = New-Object $P($A::ClassNameProperty, "#32770")
$ofProcess = New-Object $P($A::ProcessIdProperty, $ProcessId)

# The process's file dialog: a window of its own, or one owned by a window of the app.
function Find-Dialog {
    foreach ($window in $A::RootElement.FindAll($T::Children, $ofProcess)) {
        if ($window.Current.ClassName -eq "#32770") { return $window }
        $owned = $window.FindFirst($T::Children, $isDialog)
        if ($owned) { return $owned }
    }
    return $null
}

function Find-Control($root, $scope, $id, $seconds) {
    $condition = New-Object $P($A::AutomationIdProperty, $id)
    $end = (Get-Date).AddSeconds($seconds)
    do {
        foreach ($found in $root.FindAll($scope, $condition)) {
            $class = $found.Current.ClassName
            if (($class -eq "Edit" -or $class -eq "Button") -and $found.Current.NativeWindowHandle -ne 0) {
                return [IntPtr]$found.Current.NativeWindowHandle
            }
        }
        Start-Sleep -Milliseconds 250
    } while ((Get-Date) -lt $end)
    return [IntPtr]::Zero
}

$deadline = (Get-Date).AddSeconds($TimeoutSeconds)
$dialog = $null
while (-not $dialog -and (Get-Date) -lt $deadline) {
    $dialog = Find-Dialog
    if (-not $dialog) { Start-Sleep -Milliseconds 250 }
}
if (-not $dialog) { Write-Output "no dialog"; exit 1 }

# the name field: 1001 in a save dialog, 1148 in an open dialog, 1152 in a folder dialog
$edit = [IntPtr]::Zero
foreach ($id in @("1001", "1148", "1152")) {
    $edit = Find-Control $dialog $T::Descendants $id 2
    if ($edit -ne [IntPtr]::Zero) { break }
}
if ($edit -eq [IntPtr]::Zero) { Write-Output "the dialog has no name field"; exit 1 }
Start-Sleep -Milliseconds 400
[void][StarCoreCheck.Native]::SendMessage($edit, 0x000C, [IntPtr]::Zero, $Path)   # WM_SETTEXT
Start-Sleep -Milliseconds 300
$button = Find-Control $dialog $T::Children "1" 3
if ($button -eq [IntPtr]::Zero) { Write-Output "the dialog has no default button"; exit 1 }
[void][StarCoreCheck.Native]::PostMessage($button, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero)   # BM_CLICK

# "This file already exists. Replace it?": yes, for as long as the dialog stays
$end = (Get-Date).AddSeconds(4)
while ((Get-Date) -lt $end) {
    Start-Sleep -Milliseconds 300
    $still = Find-Dialog
    if (-not $still) { break }
    foreach ($id in @("CommandButton_6", "6")) {
        foreach ($found in $still.FindAll($T::Descendants, (New-Object $P($A::AutomationIdProperty, $id)))) {
            if ($found.Current.NativeWindowHandle -ne 0) {
                [void][StarCoreCheck.Native]::PostMessage([IntPtr]$found.Current.NativeWindowHandle, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero)
            }
        }
    }
}
Write-Output "answered"
