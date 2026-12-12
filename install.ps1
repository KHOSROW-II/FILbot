[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
# StrictMode treats LASTEXITCODE as undefined until the first native process runs.
$global:LASTEXITCODE = 0
$Root = $PSScriptRoot
Set-Location -LiteralPath $Root

function Write-Step([string]$Message) {
    Write-Host ''
    Write-Host "[ FILbot installer ] $Message" -ForegroundColor Cyan
}
function Stop-Install([string]$Message) {
    Write-Host "[ ERROR ] $Message" -ForegroundColor Red
    exit 1
}
function Refresh-ProcessPath {
    $MachinePath = [Environment]::GetEnvironmentVariable('Path', 'Machine')
    $UserPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    $env:Path = (@($MachinePath, $UserPath) -join ';')
}
function Get-NodeVersion {
    if (-not (Get-Command node.exe -ErrorAction SilentlyContinue)) { return $null }
    $RawVersion = (& node.exe -p "process.versions.node" 2>$null | Select-Object -First 1)
    if ($LASTEXITCODE -ne 0 -or -not $RawVersion) { return $null }
    try { return [version]::Parse(([string]$RawVersion).Trim()) }
    catch { return $null }
}
function Ensure-Winget {
    if (-not (Get-Command winget.exe -ErrorAction SilentlyContinue)) {
        Stop-Install 'winget was not found. Install Git for Windows and Node.js 22.13+ manually, reopen PowerShell, and run install.ps1 again. Git: https://git-scm.com/download/win  Node.js: https://nodejs.org/en/download'
    }
}
function Install-WingetPackage([string]$PackageId, [string]$DisplayName) {
    Write-Step "Installing $DisplayName with Windows Package Manager."
    & winget.exe install --id $PackageId --exact --source winget --accept-package-agreements --accept-source-agreements
    if ($LASTEXITCODE -ne 0) { Stop-Install "winget could not install $DisplayName. Install it manually and rerun install.ps1." }
    Refresh-ProcessPath
}

if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) {
    Stop-Install 'This installer is for Windows only.'
}
if (-not (Test-Path -LiteralPath (Join-Path $Root 'package.json')) -or
    -not (Test-Path -LiteralPath (Join-Path $Root 'package-lock.json'))) {
    Stop-Install 'Run this installer from the FILbot repository folder. package.json and package-lock.json must be present.'
}

if (-not (Get-Command git.exe -ErrorAction SilentlyContinue)) {
    Ensure-Winget
    Install-WingetPackage 'Git.Git' 'Git for Windows'
}
if (-not (Get-Command git.exe -ErrorAction SilentlyContinue)) {
    Stop-Install 'Git is still unavailable. Reopen PowerShell after installing Git for Windows and rerun install.ps1.'
}

$NodeVersion = Get-NodeVersion
if (-not $NodeVersion -or $NodeVersion -lt [version]'22.13.0') {
    Ensure-Winget
    Install-WingetPackage 'OpenJS.NodeJS.LTS' 'Node.js LTS'
    $NodeVersion = Get-NodeVersion
}
if (-not $NodeVersion -or $NodeVersion -lt [version]'22.13.0') {
    Stop-Install 'Node.js 22.13.0 or newer is required. Install a supported release from https://nodejs.org/en/download, reopen PowerShell, and rerun install.ps1.'
}
if (-not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) {
    Stop-Install 'npm.cmd was not found. Repair the Node.js installation and rerun install.ps1.'
}

Write-Host "Git:     $((& git.exe --version) -join '')"
Write-Host "Node.js: v$NodeVersion"
Write-Host "npm:     $((& npm.cmd --version) -join '')"

Write-Step 'Installing exact dependency versions from package-lock.json.'
# The lockfile pins prismarine-physics with a public GitHub SSH URL. Rewrite it
# to HTTPS for this process only, so an SSH key is not required and the
# operator's global Git configuration remains untouched.
$SavedGitConfig = @{}
foreach ($Name in @('GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0', 'GIT_CONFIG_KEY_1', 'GIT_CONFIG_VALUE_1')) {
    $SavedGitConfig[$Name] = [Environment]::GetEnvironmentVariable($Name, 'Process')
}
try {
    $env:GIT_CONFIG_COUNT = '2'
    $env:GIT_CONFIG_KEY_0 = 'url.https://github.com/.insteadOf'
    $env:GIT_CONFIG_VALUE_0 = 'git@github.com:'
    $env:GIT_CONFIG_KEY_1 = 'url.https://github.com/.insteadOf'
    $env:GIT_CONFIG_VALUE_1 = 'ssh://git@github.com/'
    & npm.cmd ci --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) {
        Stop-Install "npm ci failed with exit code $LASTEXITCODE. Check the network connection and npm output above."
    }
}
finally {
    foreach ($Name in @('GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0', 'GIT_CONFIG_KEY_1', 'GIT_CONFIG_VALUE_1')) {
        $OldValue = $SavedGitConfig[$Name]
        if ($null -eq $OldValue) { Remove-Item -Path ("Env:" + $Name) -ErrorAction SilentlyContinue }
        else { [Environment]::SetEnvironmentVariable($Name, $OldValue, 'Process') }
    }
}

Write-Step 'Checking JavaScript syntax and required Minecraft runtime modules.'
$SyntaxFiles = @(
    'src/scripts/connect.js', 'src/bootstrap/environment.js',
    'src/behavior/direct-server-connection.js', 'src/behavior/server-authorization.js',
    'tools/apply-pathfinder-patch.js', 'tools/check-data-policy.js', 'tools/diagnose.js'
)
foreach ($File in $SyntaxFiles) {
    & node.exe --check $File
    if ($LASTEXITCODE -ne 0) { Stop-Install "JavaScript syntax check failed: $File" }
}
$RuntimeCheck = "const mf=require('mineflayer');const blessed=require('blessed');const data=require('minecraft-data')('1.20.4');if(typeof mf.createBot!=='function'||typeof blessed.screen!=='function'||!data){console.error('A required runtime module or Minecraft 1.20.4 data set is missing.');process.exit(1)}console.log('Mineflayer, Blessed, and Minecraft 1.20.4 data: OK')"
& node.exe -e $RuntimeCheck
if ($LASTEXITCODE -ne 0) { Stop-Install 'Required runtime module verification failed.' }

New-Item -ItemType Directory -Path (Join-Path $Root 'files') -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $Root 'logs') -Force | Out-Null
$EnvFile = Join-Path $Root '.env'
$EnvTemplate = Join-Path $Root '.env.example'
if (-not (Test-Path -LiteralPath $EnvFile) -and (Test-Path -LiteralPath $EnvTemplate)) {
    Copy-Item -LiteralPath $EnvTemplate -Destination $EnvFile
    Write-Host 'Created .env from .env.example. Edit its example server allowlist and AI credentials before starting.' -ForegroundColor Yellow
}
elseif (Test-Path -LiteralPath $EnvFile) {
    Write-Host 'Existing .env was preserved.'
}

Write-Step 'Installation completed.'
Write-Host 'Next steps:'
Write-Host '  1. Edit .env and replace FILBOT_ALLOWED_SERVERS with the exact server host:port.'
Write-Host '  2. Configure a valid AI endpoint and its API key, or choose another supported provider.'
Write-Host '  3. Read DATA_POLICY.txt and replace [REPLACE WITH TRUE] with a standalone TRUE line only after accepting it.'
Write-Host '  4. Publish SERVER_NOTICE.txt for players before collecting player data.'
Write-Host '  5. Run: powershell -NoProfile -ExecutionPolicy Bypass -File .\start.ps1 --help'
Write-Host 'The installer never accepts the data policy on your behalf.' -ForegroundColor Yellow
