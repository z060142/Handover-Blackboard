# Remove the autostart entry and stop the running Handover Blackboard service.
$root = Split-Path -Parent $PSScriptRoot
$vbs = Join-Path ([Environment]::GetFolderPath('Startup')) 'HandoverBlackboard.vbs'
if (Test-Path $vbs) { Remove-Item $vbs -Force; Write-Host "Removed $vbs" } else { Write-Host 'No autostart entry found.' }

$server = (Join-Path $root 'server\server.js')
Get-CimInstance Win32_Process -Filter "name='node.exe'" |
  Where-Object { $_.CommandLine -and $_.CommandLine.Contains($server) } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force; Write-Host "Stopped process $($_.ProcessId)" }
