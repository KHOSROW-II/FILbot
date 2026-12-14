[CmdletBinding()]
param(
    [Parameter(Position = 0, ValueFromRemainingArguments = $true)]
    [string[]]$LauncherArgs
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
# StrictMode treats LASTEXITCODE as undefined until the first native process runs.
$global:LASTEXITCODE = 0
$Root = $PSScriptRoot
Set-Location -LiteralPath $Root

function Show-Usage {
@'
FILbot Windows launcher

Usage:
  powershell -NoProfile -ExecutionPolicy Bypass -File .\start.ps1 --host HOST[:PORT] [options]
  powershell -NoProfile -ExecutionPolicy Bypass -File .\start.ps1 --check
  powershell -NoProfile -ExecutionPolicy Bypass -File .\start.ps1 --diagnose --host HOST [--port PORT]
  powershell -NoProfile -ExecutionPolicy Bypass -File .\start.ps1 --dashboard-base
  powershell -NoProfile -ExecutionPolicy Bypass -File .\start.ps1 --help

Connection options:
  --host HOST[:PORT]      Minecraft server hostname/IP (required for live run)
  --port PORT             Server port (default: 25565)
  --username NAME         Bot username (default: FILbot)
  --version VERSION       Minecraft version (default: 1.20.4)
  --dashboard-base        Start the web dashboard without a primary Minecraft bot
  --spaces N              Compatibility argument (default: 0)
  --auto-auth [N]         Enable auth automation; registration password count defaults to 2
  --auto-login [N]        Alias for --auto-auth
  --force-auth login|register
                          Force one auth command five seconds after first spawn
  --auth-password PASS    One-run auth password; requires --auto-auth and --force-auth
  --post-login-commands LIST
                          Semicolon-separated commands after confirmed login
  --post-login-delay SEC  Delay before first command (default: 5)
  --post-login-interval SEC
                          Delay between commands (default: 3)

Agent options (same configuration options as the cross-platform launcher):
  --agent MODE            default, llm, hybrid, or assisted
  --goal GOAL             auto, collect_logs, obtain_wooden_pickaxe, follow:PLAYER,
                          craft:stick:N, or craft:crafting_table:N
  --profile ID            default, boy, cool-girl, man, cool-boy, russian-man, or custom
  --profile-dir DIR       Additional validated JSON profiles
  --chat-mode MODE        off, canned, or ai
  --chat-cooldown MS      Per-player outbound reply cooldown (10000-600000)
  --chat-max-requests-per-minute N
  --chat-max-concurrent-requests N
  --chat-send-interval MS Global spacing between outgoing chat packets
  --social-mode MODE      off, quiet, balanced, or active
  --owner-only            Only process messages from the authenticated Owner
  --allow-world-changes   Permit automated block breaking and placement
  --allow-creative-follow-flight
  --ai-provider ID        ollama or openai-compatible
  --ai-model MODEL
  --ai-base-url URL
  --ai-api-key-env NAME   Name of the environment variable containing the key
  --ai-endpoints JSON
  --ai-model-limits JSON
  --ai-rate-limits JSON
  --ai-timeout MS
  --ai-queue-timeout MS
  --ai-turn-timeout MS
  --ai-budget-mode MODE
  --agent-config FILE
  -h, --help              Show this help

Required before connecting:
  .env must contain an exact FILBOT_ALLOWED_SERVERS entry for the target.
  DATA_POLICY.txt must be reviewed and accepted by the operator.

Legacy positional form:
  .\start.ps1 HOST[:PORT] [PORT USERNAME VERSION SPACES]
'@
}

function Get-RequiredValue([string]$Option, [int]$Index) {
    if ($Index + 1 -ge $LauncherArgs.Count) { throw "Missing value for $Option." }
    return [string]$LauncherArgs[$Index + 1]
}

try {
    if ($null -eq $LauncherArgs) { $LauncherArgs = @() }

    $HostName = ''
    $Port = '25565'
    $PortExplicit = $false
    $Username = 'FILbot'
    $McVersion = '1.20.4'
    $Spaces = '0'
    $AutoAuth = '0'
    $ForceAuth = ''
    $AuthPassword = ''
    $PostLoginCommands = ''
    $PostLoginDelay = '5'
    $PostLoginInterval = '3'
    $Mode = 'run'
    $DashboardBase = $false
    $AgentArgs = New-Object 'System.Collections.Generic.List[string]'

    $AgentValueOptions = @(
        '--agent', '--goal', '--profile', '--profile-dir',
        '--chat-cooldown', '--chat-max-requests-per-minute', '--chat-max-concurrent-requests',
        '--chat-send-interval', '--schedule-online-time', '--schedule-offline-time',
        '--schedule-timezone', '--chat-mode', '--social-identity-policy', '--chat-control-users',
        '--social-mode', '--memory-shutdown-timeout', '--social-memory-dir', '--agent-config',
        '--ai-provider', '--ai-model', '--ai-base-url', '--ai-api-key-env',
        '--ai-secondary-provider', '--ai-secondary-model', '--ai-secondary-base-url',
        '--ai-secondary-api-key-env', '--ai-endpoints', '--ai-profile-analysis-endpoint',
        '--ai-timeout', '--ai-queue-timeout', '--ai-turn-timeout', '--ai-reasoning-effort',
        '--ai-max-queued', '--ai-max-active', '--ai-max-per-model', '--ai-max-per-category',
        '--ai-chat-max-output-tokens', '--ai-tool-max-output-tokens', '--ai-model-limits',
        '--ai-rate-limits', '--ai-budget-mode', '--ai-usage-dir', '--decision-interval'
    )
    $AgentFlagOptions = @('--allow-world-changes', '--allow-creative-follow-flight', '--owner-only')

    # Preserve the launcher's legacy positional syntax.
    if ($LauncherArgs.Count -gt 0 -and -not $LauncherArgs[0].StartsWith('-')) {
        $HostName = [string]$LauncherArgs[0]
        if ($LauncherArgs.Count -ge 2) { $Port = [string]$LauncherArgs[1]; $PortExplicit = $true }
        if ($LauncherArgs.Count -ge 3) { $Username = [string]$LauncherArgs[2] }
        if ($LauncherArgs.Count -ge 4) { $McVersion = [string]$LauncherArgs[3] }
        if ($LauncherArgs.Count -ge 5) { $Spaces = [string]$LauncherArgs[4] }
    }
    else {
        $Index = 0
        while ($Index -lt $LauncherArgs.Count) {
            $OptionRaw = [string]$LauncherArgs[$Index]
            $Option = $OptionRaw.ToLowerInvariant()

            if ($Option -eq '--host') {
                $HostName = Get-RequiredValue $OptionRaw $Index; $Index += 2; continue
            }
            elseif ($Option -eq '--port') {
                $Port = Get-RequiredValue $OptionRaw $Index; $PortExplicit = $true; $Index += 2; continue
            }
            elseif ($Option -eq '--username') {
                $Username = Get-RequiredValue $OptionRaw $Index; $Index += 2; continue
            }
            elseif ($Option -eq '--version') {
                $McVersion = Get-RequiredValue $OptionRaw $Index; $Index += 2; continue
            }
            elseif ($Option -eq '--spaces') {
                $Spaces = Get-RequiredValue $OptionRaw $Index; $Index += 2; continue
            }
            elseif ($Option -in @('--auto-auth', '--auto-login')) {
                $AutoAuth = '2'
                if ($Index + 1 -lt $LauncherArgs.Count -and [string]$LauncherArgs[$Index + 1] -match '^\d+$') {
                    $AutoAuth = [string]$LauncherArgs[$Index + 1]; $Index += 2
                }
                else { $Index++ }
                continue
            }
            elseif ($Option -eq '--force-auth') {
                $ForceAuth = Get-RequiredValue $OptionRaw $Index; $Index += 2; continue
            }
            elseif ($Option -eq '--auth-password') {
                $AuthPassword = Get-RequiredValue $OptionRaw $Index; $Index += 2; continue
            }
            elseif ($Option -eq '--post-login-commands') {
                $PostLoginCommands = Get-RequiredValue $OptionRaw $Index; $Index += 2; continue
            }
            elseif ($Option -eq '--post-login-delay') {
                $PostLoginDelay = Get-RequiredValue $OptionRaw $Index; $Index += 2; continue
            }
            elseif ($Option -eq '--post-login-interval') {
                $PostLoginInterval = Get-RequiredValue $OptionRaw $Index; $Index += 2; continue
            }
            elseif ($Option -eq '--check') {
                $Mode = 'check'; $Index++; continue
            }
            elseif ($Option -eq '--diagnose') {
                $Mode = 'diagnose'; $Index++; continue
            }
            elseif ($Option -eq '--dashboard-base') {
                $DashboardBase = $true; $Index++; continue
            }
            elseif ($Option -in @('-h', '--help')) {
                Show-Usage
                exit 0
            }
            elseif ($AgentFlagOptions -contains $Option) {
                $AgentArgs.Add($Option); $Index++; continue
            }
            elseif ($AgentValueOptions -contains $Option) {
                $Value = Get-RequiredValue $OptionRaw $Index
                if ($Value.StartsWith('--')) { throw "Missing value for $OptionRaw." }
                $AgentArgs.Add($Option)
                $AgentArgs.Add($Value)
                $Index += 2
                continue
            }
            else {
                throw "Unknown option: $OptionRaw"
            }
        }
    }

    if ($AutoAuth -notmatch '^\d+$' -or [int]$AutoAuth -lt 0 -or [int]$AutoAuth -gt 10) {
        throw "Invalid --auto-auth count '$AutoAuth'. Use 1-10, or omit the number for 2."
    }
    if ($ForceAuth -and $ForceAuth -notin @('login', 'register')) { throw "Invalid --force-auth mode '$ForceAuth'. Use login or register." }
    if ($ForceAuth -and [int]$AutoAuth -eq 0) { throw '--force-auth requires --auto-auth.' }
    if ($AuthPassword -and ([int]$AutoAuth -eq 0 -or -not $ForceAuth)) { throw '--auth-password requires both --auto-auth and --force-auth.' }
    if ([System.Text.Encoding]::UTF8.GetByteCount($AuthPassword) -gt 256) { throw '--auth-password must not exceed 256 bytes.' }

    if ($PostLoginCommands) {
        $DelayValue = 0.0
        $IntervalValue = 0.0
        if (-not [double]::TryParse($PostLoginDelay, [System.Globalization.NumberStyles]::Float, [System.Globalization.CultureInfo]::InvariantCulture, [ref]$DelayValue) -or $DelayValue -lt 0 -or $DelayValue -gt 3600) {
            throw '--post-login-delay must be 0-3600 seconds.'
        }
        if (-not [double]::TryParse($PostLoginInterval, [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$IntervalValue) -or $IntervalValue -lt 0.1 -or $IntervalValue -gt 3600) {
            throw '--post-login-interval must be 0.1-3600 seconds.'
        }
    }

    # Accept HOST:PORT and bracketed IPv6 endpoints.
    if ($HostName -match '^\[(?<host>[^]]+)\]:(?<port>\d{1,5})$') {
        $EmbeddedHost = $Matches['host']; $EmbeddedPort = $Matches['port']
        if ($PortExplicit -and $Port -ne $EmbeddedPort) { throw "Conflicting ports: host contains $EmbeddedPort but --port is $Port." }
        $HostName = $EmbeddedHost; $Port = $EmbeddedPort
    }
    elseif ($HostName -match '^(?<host>[^:]+):(?<port>\d{1,5})$') {
        $EmbeddedHost = $Matches['host']; $EmbeddedPort = $Matches['port']
        if ($PortExplicit -and $Port -ne $EmbeddedPort) { throw "Conflicting ports: host contains $EmbeddedPort but --port is $Port." }
        $HostName = $EmbeddedHost; $Port = $EmbeddedPort
    }
    if ($Port -notmatch '^\d+$' -or [int]$Port -lt 1 -or [int]$Port -gt 65535) { throw "Invalid server port: $Port." }

    if (-not (Get-Command node.exe -ErrorAction SilentlyContinue)) { throw 'Node.js is missing. Run install.ps1 first.' }
    $NodeVersionText = (& node.exe -p "process.versions.node" 2>$null | Select-Object -First 1)
    if ($LASTEXITCODE -ne 0) { throw 'Could not determine the installed Node.js version.' }
    $NodeVersion = [version]::Parse(([string]$NodeVersionText).Trim())
    if ($NodeVersion -lt [version]'22.13.0') { throw "Node.js 22.13.0 or newer is required; found v$NodeVersion. Run install.ps1." }
    if (-not (Test-Path -LiteralPath (Join-Path $Root 'node_modules\mineflayer')) -or
        -not (Test-Path -LiteralPath (Join-Path $Root 'node_modules\blessed'))) {
        throw 'Project dependencies are missing. Run install.ps1 first.'
    }

    if ($Mode -eq 'check') {
        foreach ($File in @('src/scripts/connect.js', 'src/behavior/direct-server-connection.js', 'src/behavior/server-authorization.js', 'tools/diagnose.js')) {
            & node.exe --check $File
            if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
        }
        $RuntimeCheck = "const mf=require('mineflayer');const blessed=require('blessed');const data=require('minecraft-data')('1.20.4');if(typeof mf.createBot!=='function'||typeof blessed.screen!=='function'||!data)process.exit(1);console.log('FILbot checks passed; Minecraft 1.20.4 data is available.')"
        & node.exe -e $RuntimeCheck
        exit $LASTEXITCODE
    }

    if ($Mode -eq 'diagnose') {
        if (-not $HostName) { throw '--host is required for --diagnose.' }
        & node.exe tools/diagnose.js $HostName $Port
        exit $LASTEXITCODE
    }

    if ($DashboardBase) {
        & node.exe src/scripts/dashboard-base.js
        exit $LASTEXITCODE
    }

    if (-not $HostName) {
        Show-Usage
        throw '--host is required for a live bot connection.'
    }

    # One-run credentials are passed through environment variables, not the Node command line.
    $env:FILBOT_AUTH_PASSWORD = $AuthPassword
    $env:FILBOT_POST_LOGIN_COMMANDS = $PostLoginCommands
    $env:FILBOT_POST_LOGIN_DELAY = $PostLoginDelay
    $env:FILBOT_POST_LOGIN_INTERVAL = $PostLoginInterval

    & node.exe tools/check-data-policy.js (Join-Path $Root 'DATA_POLICY.txt')
    if ($LASTEXITCODE -ne 0) {
        Write-Host 'FILbot cannot start a live session until DATA_POLICY.txt has been reviewed and accepted.' -ForegroundColor Yellow
        exit $LASTEXITCODE
    }

    New-Item -ItemType Directory -Path (Join-Path $Root 'logs') -Force | Out-Null
    $NodeArgs = New-Object 'System.Collections.Generic.List[string]'
    $WarningPath = Join-Path $Root 'logs\node-warnings.log'
    $NodeArgs.Add("--redirect-warnings=$WarningPath")
    $NodeArgs.Add('src/scripts/connect.js')
    $NodeArgs.Add($HostName)
    $NodeArgs.Add($Port)
    $NodeArgs.Add($Username)
    $NodeArgs.Add($McVersion)
    $NodeArgs.Add($Spaces)
    $NodeArgs.Add($AutoAuth)
    $NodeArgs.Add($ForceAuth)
    foreach ($Argument in $AgentArgs) { $NodeArgs.Add($Argument) }

    $FinalNodeArgs = $NodeArgs.ToArray()
    & node.exe @FinalNodeArgs
    exit $LASTEXITCODE
}
catch {
    Write-Host ("[ FILbot ] " + $_.Exception.Message) -ForegroundColor Red
    exit 2
}
