[CmdletBinding()]
param(
    [string]$BuildDirectory = (Join-Path $PSScriptRoot '..\..\windows-build'),
    [string]$OutputDirectory = (Join-Path $PSScriptRoot '..\..\..\outputs'),
    [ValidateSet('standard', 'auto', 'all')]
    [string]$Edition = 'all',
    [string]$Version = '1.3.0',
    [string]$UpdateBaseUrl = 'https://update.fossradar.com',
    [switch]$ReuseDependencies,
    [switch]$ReuseBuild,
    [switch]$PrepareOnly
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$build = [IO.Path]::GetFullPath($BuildDirectory)
$out = [IO.Path]::GetFullPath($OutputDirectory)
$null = New-Item -ItemType Directory -Force $build, $out
$env:npm_config_cache = Join-Path $build 'npm-cache'
$env:ELECTRON_CACHE = Join-Path $build 'electron-cache'
$env:ELECTRON_BUILDER_CACHE = Join-Path $build 'electron-builder-cache'
$env:CSC_IDENTITY_AUTO_DISCOVERY = 'false'
$env:ELECTRON_BUILDER_COMPRESSION_LEVEL = '1'

function Invoke-BuildCommand([string]$Command, [string[]]$CommandArguments) {
    & $Command @CommandArguments
    if ($LASTEXITCODE -ne 0) { throw "$Command failed ($LASTEXITCODE)" }
}

$editionsToBuild = if ($Edition -eq 'all') { @('standard', 'auto') } else { @($Edition) }

Push-Location $root
try {
    if (-not $ReuseDependencies) {
        Invoke-BuildCommand 'npx.cmd' @('--yes', 'pnpm@10.15.1', 'install', '--frozen-lockfile', '--store-dir', (Join-Path $build 'pnpm-store'), '--package-import-method=copy')
        Invoke-BuildCommand 'npm.cmd' @('ci', '--prefix', 'desktop', '--no-audit', '--no-fund')
        Invoke-BuildCommand 'node' @('desktop/node_modules/electron/install.js')
    }
    if (-not $ReuseBuild) {
        Invoke-BuildCommand 'npx.cmd' @('--yes', 'pnpm@10.15.1', 'build')
    }

    $runtime = Join-Path $PSScriptRoot 'node_modules\electron\dist'
    if (!(Test-Path (Join-Path $runtime 'electron.exe'))) { throw 'Electron Windows runtime is missing.' }

    foreach ($ed in $editionsToBuild) {
        Write-Host "=== Packaging Yanzhou Studio $Version ($ed) ===" -ForegroundColor Cyan
        $stage = Join-Path $build ("app-$ed-" + [guid]::NewGuid().ToString('n').Substring(0, 8))
        $updateUrlForEd = if ($ed -eq 'auto') { $UpdateBaseUrl } else { '' }
        Invoke-BuildCommand 'node' @('desktop/prepare-package.cjs', $stage, $ed, $Version, $updateUrlForEd)

        $appDirectory = Join-Path $build ("Yanzhou-$ed-" + [guid]::NewGuid().ToString('n').Substring(0, 8))
        Copy-Item -LiteralPath $runtime -Destination $appDirectory -Recurse
        Rename-Item -LiteralPath (Join-Path $appDirectory 'electron.exe') -NewName 'Yanzhou Studio.exe'
        $resources = Join-Path $appDirectory 'resources'
        foreach ($name in '快速上手.txt', 'LICENSE', 'THIRD-PARTY-NOTICES.txt', 'icon.ico', 'edition.json') {
            Copy-Item -LiteralPath (Join-Path $stage $name) -Destination $resources
        }
        Invoke-BuildCommand 'node' @('desktop/node_modules/@electron/asar/bin/asar.js', 'pack', $stage, (Join-Path $resources 'app.asar'))

        if (!$PrepareOnly) {
            Push-Location $PSScriptRoot
            try {
                Invoke-BuildCommand 'node' @(
                    'run-builder.cjs',
                    '--win', '--x64',
                    '--prepackaged', $appDirectory,
                    '--config', 'builder.yml',
                    "--config.directories.app=$stage",
                    "--config.directories.output=$out",
                    "--config.nsis.artifactName=Yanzhou-Studio-${Version}-${ed}-win-x64-setup.`${ext}",
                    "--config.portable.artifactName=Yanzhou-Studio-${Version}-${ed}-win-x64-portable.`${ext}"
                )
            } finally {
                Pop-Location
            }
        }
        Write-Output "APP_${ed}=$appDirectory"
    }
} finally {
    Pop-Location
}
