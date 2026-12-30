$ErrorActionPreference = "Stop"
$file = Get-Item "dist/SpeakNatural-v*-Windows-x64.exe"
$installer = Start-Process -FilePath $file.FullName -ArgumentList '/S' -PassThru -Wait
if ($installer.ExitCode -ne 0) { throw "安装失败" }
$version = (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\SpeakNatural').DisplayVersion
$env:SN_INSTALL_DIR = "$env:LOCALAPPDATA\Programs\SpeakNatural\v$version"
node .github/check-package.cjs
exit $LASTEXITCODE
