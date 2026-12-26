param(
  [switch]$ForceDownload,
  [switch]$SkipSelfExtract,
  [string]$OutputPath = "",
  [string]$LocalFfmpegRoot = "",
  [ValidateSet("all", "single-thread", "multi-thread")][string]$Threading = "all"
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
Set-StrictMode -Version Latest
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
if ($Threading -eq "all") {
  foreach ($variant in @("single-thread", "multi-thread")) {
    $arguments = @{ Threading = $variant; LocalFfmpegRoot = $LocalFfmpegRoot }
    if ($ForceDownload) { $arguments.ForceDownload = $true }
    if ($SkipSelfExtract) { $arguments.SkipSelfExtract = $true }
    if (-not [string]::IsNullOrWhiteSpace($OutputPath)) {
      $customOutput = if ([IO.Path]::IsPathRooted($OutputPath)) { $OutputPath } else { Join-Path $Root $OutputPath }
      $arguments.OutputPath = if ($variant -eq "single-thread") { $customOutput } else {
        Join-Path (Split-Path -Parent ([IO.Path]::GetFullPath($customOutput))) ([IO.Path]::GetFileNameWithoutExtension($customOutput) + ".mt.html")
      }
    }
    & $PSCommandPath @arguments
  }
  Copy-Item -Force -LiteralPath (Join-Path $Root "cloudflare\_headers") -Destination (Join-Path $Root "dist\_headers")
  return
}

$TemplatePath = Join-Path $Root "src\index.template.html"
$AppConfigPath = Join-Path $Root "app.config.json"
$DependenciesPath = Join-Path $Root "dependencies.json"
$VerifyPath = Join-Path $Root "scripts\verify-standalone.ps1"
$SelfExtractBuilderPath = Join-Path $Root "scripts\build-self-extract.ps1"
$CacheRoot = Join-Path $Root ".cache"
$DistRoot = Join-Path $Root "dist"

$OutputPathWasSpecified = -not [string]::IsNullOrWhiteSpace($OutputPath)
if ($OutputPathWasSpecified -and -not [System.IO.Path]::IsPathRooted($OutputPath)) {
  $OutputPath = Join-Path $Root $OutputPath
}

New-Item -ItemType Directory -Force -Path $CacheRoot, $DistRoot | Out-Null

function Write-Step([string]$Message) {
  Write-Host "[Single HTML] $Message" -ForegroundColor Cyan
}

function Get-Json([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path)) { throw "Required file not found: $Path" }
  return Get-Content -Raw -Encoding UTF8 -LiteralPath $Path | ConvertFrom-Json
}


function Get-FileSha256Hex([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path)) { throw "File not found for SHA-256: $Path" }
  $algorithm = [System.Security.Cryptography.SHA256]::Create()
  $stream = [System.IO.File]::OpenRead($Path)
  try {
    return (($algorithm.ComputeHash($stream) | ForEach-Object { $_.ToString("x2") }) -join "")
  } finally {
    $stream.Dispose()
    $algorithm.Dispose()
  }
}

function Get-SafeId([string]$Value) {
  if ([string]::IsNullOrWhiteSpace($Value)) { throw "Dependency id cannot be empty." }
  if ($Value -notmatch '^[a-z0-9][a-z0-9._-]*$') { throw "Dependency id '$Value' must use lowercase letters, numbers, dot, underscore, or hyphen." }
  return $Value
}

function Get-GitHubReleasePackage([object]$Dependency, [string]$PackageThreading) {
  $repository = [string]$Dependency.repository
  $version = [string]$Dependency.version
  if ([string]::IsNullOrWhiteSpace($version)) { throw "GitHub Release dependencies require version." }
  $tag = "v$version"
  $releaseAsset = ([string]$Dependency.releaseAsset).Replace("{version}", $version).Replace("{threading}", $PackageThreading)
  $checksumsAsset = [string]$Dependency.checksumsAsset
  $sourceAsset = ([string]$Dependency.sourceAsset).Replace("{version}", $version)
  if ([string]::IsNullOrWhiteSpace($repository) -or $repository -notmatch '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$') {
    throw "Dependency repository must be in owner/name form."
  }
  if ([string]::IsNullOrWhiteSpace($releaseAsset) -or [string]::IsNullOrWhiteSpace($checksumsAsset) -or [string]::IsNullOrWhiteSpace($sourceAsset)) {
    throw "GitHub Release dependencies require releaseAsset, checksumsAsset, and sourceAsset."
  }

  $cacheKey = (([string]$Dependency.id) + "-" + ($tag -replace '[^A-Za-z0-9._-]', '-') + "-" + $PackageThreading)
  $packageRoot = Join-Path $CacheRoot $cacheKey
  $extractRoot = Join-Path $packageRoot "extracted"
  $archivePath = Join-Path $packageRoot $releaseAsset
  $checksumsPath = Join-Path $packageRoot $checksumsAsset
  $baseUrl = "https://github.com/$repository/releases/download/$tag"
  $headers = @{ "User-Agent" = "htmlapps-video-compressor/$($appConfig.version)" }

  if ($ForceDownload -and (Test-Path -LiteralPath $packageRoot)) {
    Remove-Item -Recurse -Force -LiteralPath $packageRoot
  }
  New-Item -ItemType Directory -Force -Path $packageRoot | Out-Null

  if (-not (Test-Path -LiteralPath $checksumsPath)) {
    Write-Step "Downloading checksum list for $repository $tag"
    $partial = "$checksumsPath.part"
    Remove-Item -Force -ErrorAction SilentlyContinue -LiteralPath $partial
    Invoke-WebRequest -Uri "$baseUrl/$checksumsAsset" -OutFile $partial -UseBasicParsing -Headers $headers
    Move-Item -Force -LiteralPath $partial -Destination $checksumsPath
  }

  $expectedSha256 = $null
  $sourceSha256 = $null
  foreach ($line in Get-Content -Encoding UTF8 -LiteralPath $checksumsPath) {
    if ($line -match '^\s*([0-9A-Fa-f]{64})\s+\*?(.+?)\s*$') {
      $hash = $Matches[1].ToLowerInvariant()
      $name = $Matches[2]
      if ($name -eq $releaseAsset) { $expectedSha256 = $hash }
      if ($name -eq $sourceAsset) { $sourceSha256 = $hash }
    }
  }
  if ([string]::IsNullOrWhiteSpace([string]$expectedSha256)) {
    throw "SHA256SUMS.txt does not contain an entry for $releaseAsset"
  }
  if ([string]::IsNullOrWhiteSpace([string]$sourceSha256)) {
    throw "SHA256SUMS.txt does not contain an entry for corresponding source asset $sourceAsset"
  }

  $needsDownload = -not (Test-Path -LiteralPath $archivePath)
  if (-not $needsDownload) {
    $cachedSha256 = (Get-FileSha256Hex $archivePath)
    if ($cachedSha256 -ne $expectedSha256) {
      Write-Warning "Cached release asset checksum mismatch. Downloading it again."
      Remove-Item -Force -LiteralPath $archivePath
      $needsDownload = $true
    } else {
      Write-Step "Using verified cached release asset $releaseAsset"
    }
  }

  if ($needsDownload) {
    $partial = "$archivePath.part"
    Remove-Item -Force -ErrorAction SilentlyContinue -LiteralPath $partial
    Write-Step "Downloading $repository $tag / $releaseAsset"
    Invoke-WebRequest -Uri "$baseUrl/$releaseAsset" -OutFile $partial -UseBasicParsing -Headers $headers
    $actualSha256 = (Get-FileSha256Hex $partial)
    if ($actualSha256 -ne $expectedSha256) {
      Remove-Item -Force -ErrorAction SilentlyContinue -LiteralPath $partial
      throw "Release asset SHA-256 mismatch. Expected $expectedSha256 but got $actualSha256"
    }
    Move-Item -Force -LiteralPath $partial -Destination $archivePath
  }

  $archiveSha256 = (Get-FileSha256Hex $archivePath)
  if ($archiveSha256 -ne $expectedSha256) {
    throw "Verified archive checksum changed unexpectedly: $archivePath"
  }

  if (-not (Test-Path -LiteralPath $extractRoot)) {
    Write-Step "Extracting $releaseAsset"
    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue -LiteralPath $extractRoot
    New-Item -ItemType Directory -Force -Path $extractRoot | Out-Null
    Expand-Archive -LiteralPath $archivePath -DestinationPath $extractRoot -Force
  }

  return [ordered]@{
    Root = $extractRoot
    Archive = $archivePath
    ArchiveSha256 = $archiveSha256
    SourceSha256 = $sourceSha256
    ReleaseUrl = "https://github.com/$repository/releases/tag/$tag"
    CorrespondingSourceUrl = "$baseUrl/$sourceAsset"
    ResolvedVersion = $version
    ResolvedTag = $tag
    ResolvedReleaseAsset = $releaseAsset
    ResolvedSourceAsset = $sourceAsset
  }
}

function Get-LocalFfmpegPackage([object]$Dependency, [string]$ConfiguredRoot, [string]$PackageThreading) {
  if ([string]::IsNullOrWhiteSpace($ConfiguredRoot)) { throw "Local FFmpeg root cannot be empty." }
  $rootPath = if ([System.IO.Path]::IsPathRooted($ConfiguredRoot)) { $ConfiguredRoot } else { Join-Path $Root $ConfiguredRoot }
  $rootPath = [System.IO.Path]::GetFullPath($rootPath)
  $variantRoot = Join-Path $rootPath $PackageThreading
  if (Test-Path -LiteralPath $variantRoot -PathType Container) { $rootPath = $variantRoot }
  $manifestPath = Join-Path $rootPath "manifest.json"
  foreach ($required in @("ffmpeg.js", "ffmpeg.wasm", "manifest.json")) {
    if (-not (Test-Path -LiteralPath (Join-Path $rootPath $required))) { throw "Local FFmpeg build is missing $required under $rootPath" }
  }
  $localManifest = Get-Json $manifestPath
  if ([string]$localManifest.profile -ne "video-compressor") { throw "Local FFmpeg manifest profile must be video-compressor." }
  $expectedVersion = [string]$Dependency.version
  $actualVersion = [string]$localManifest.builderVersion
  if ([string]::IsNullOrWhiteSpace($actualVersion)) { throw "Local FFmpeg manifest does not contain builderVersion." }
  if ($actualVersion -ne $expectedVersion) { throw "Local FFmpeg Builder version mismatch. Expected $expectedVersion but got $actualVersion." }
  if ($localManifest.runtime -and ($localManifest.runtime.PSObject.Properties.Name -contains "workerFsInput") -and -not [bool]$localManifest.runtime.workerFsInput) {
    throw "Local FFmpeg build does not have WORKERFS input enabled."
  }
  Write-Step "Using local FFmpeg WASM build: $rootPath"
  return [ordered]@{
    Root = $rootPath
    Archive = ""
    ArchiveSha256 = ""
    SourceSha256 = ""
    ReleaseUrl = ""
    CorrespondingSourceUrl = ""
    ResolvedVersion = $actualVersion
    ResolvedTag = "local-v$actualVersion"
    ResolvedReleaseAsset = "local-build"
    ResolvedSourceAsset = ""
    IsLocal = $true
  }
}

function Get-MimeType([string]$Path) {
  switch ([System.IO.Path]::GetExtension($Path).ToLowerInvariant()) {
    ".js" { return "text/javascript" }
    ".mjs" { return "text/javascript" }
    ".css" { return "text/css" }
    ".json" { return "application/json" }
    ".wasm" { return "application/wasm" }
    ".svg" { return "image/svg+xml" }
    ".png" { return "image/png" }
    ".jpg" { return "image/jpeg" }
    ".jpeg" { return "image/jpeg" }
    ".webp" { return "image/webp" }
    ".woff" { return "font/woff" }
    ".woff2" { return "font/woff2" }
    ".txt" { return "text/plain" }
    default { return "application/octet-stream" }
  }
}

function Get-AssetBytes([string]$Path, [bool]$StripSourceMapComment) {
  if (-not (Test-Path -LiteralPath $Path)) { throw "Dependency asset not found: $Path" }
  if ($StripSourceMapComment -and [System.IO.Path]::GetExtension($Path) -in @(".js", ".mjs", ".css")) {
    $text = [System.IO.File]::ReadAllText($Path, [System.Text.Encoding]::UTF8)
    $text = [regex]::Replace($text, "(?m)^\s*//# sourceMappingURL=.*$", "")
    $text = [regex]::Replace($text, "(?m)^\s*/\*# sourceMappingURL=.*?\*/\s*$", "")
    return [System.Text.Encoding]::UTF8.GetBytes($text)
  }
  return [System.IO.File]::ReadAllBytes($Path)
}

function ConvertTo-SafeJson([object]$Value, [int]$Depth = 30) {
  return ($Value | ConvertTo-Json -Compress -Depth $Depth).Replace("<", "\u003c").Replace(">", "\u003e").Replace("&", "\u0026")
}

function Compress-GzipBytes([byte[]]$Bytes) {
  $output = New-Object System.IO.MemoryStream
  try {
    $gzip = New-Object System.IO.Compression.GZipStream($output, [System.IO.Compression.CompressionLevel]::Optimal, $true)
    try {
      $gzip.Write($Bytes, 0, $Bytes.Length)
    } finally {
      $gzip.Dispose()
    }
    return ,$output.ToArray()
  } finally {
    $output.Dispose()
  }
}

function Get-RelativeAssetPath([string]$PackageRoot, [string]$ConfiguredPath) {
  if ([string]::IsNullOrWhiteSpace($ConfiguredPath)) { throw "Dependency asset path cannot be empty." }
  $rootFull = [System.IO.Path]::GetFullPath($PackageRoot).TrimEnd([char[]]@([char]92, [char]47))
  $assetFull = [System.IO.Path]::GetFullPath((Join-Path $PackageRoot $ConfiguredPath))
  if (-not $assetFull.StartsWith($rootFull + [System.IO.Path]::DirectorySeparatorChar, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "Dependency asset path escapes the extracted release root: $ConfiguredPath"
  }
  return $assetFull
}

$appConfig = Get-Json $AppConfigPath
$dependencyConfig = Get-Json $DependenciesPath
if (-not $OutputPathWasSpecified) {
  $configuredOutput = if ($Threading -eq "multi-thread") { "dist/index.mt.html" } else { [string]$appConfig.build.output }
  if ([string]::IsNullOrWhiteSpace($configuredOutput)) { $configuredOutput = "dist/index.html" }
  $OutputPath = if ([System.IO.Path]::IsPathRooted($configuredOutput)) { $configuredOutput } else { Join-Path $Root $configuredOutput }
}
if (-not $dependencyConfig.dependencies) { $dependencies = @() } else { $dependencies = @($dependencyConfig.dependencies) }

$ids = @{}
$assetBundle = [ordered]@{ schemaVersion = 2; dependencies = [ordered]@{} }
$manifestDependencies = @()

# A packet scan does not need pthreads. Resolve the same verified ST archive for
# the MT inspector even when building MT alone, never from a previous dist file.
$bindings = foreach ($dependency in $dependencies) {
  [pscustomobject]@{ Definition = $dependency; Id = $dependency.id; Mode = $Threading }
  if ($Threading -eq "multi-thread" -and $dependency.id -eq "ffmpeg-wasm-builder") {
    [pscustomobject]@{ Definition = $dependency; Id = "ffmpeg-wasm-inspector"; Mode = "single-thread" }
  }
}

foreach ($binding in $bindings) {
  $dependency = $binding.Definition
  $mode = $binding.Mode
  $id = Get-SafeId ([string]$binding.Id)
  if ($ids.ContainsKey($id)) { throw "Duplicate dependency id: $id" }
  $ids[$id] = $true

  if ([string]$dependency.source -ne "github-release") {
    throw "Unsupported dependency source '$([string]$dependency.source)' for '$id'."
  }
  $useLocalFfmpeg = $dependency.id -eq "ffmpeg-wasm-builder" -and -not [string]::IsNullOrWhiteSpace($LocalFfmpegRoot)
  $package = if ($useLocalFfmpeg) { Get-LocalFfmpegPackage $dependency $LocalFfmpegRoot $mode } else { Get-GitHubReleasePackage $dependency $mode }
  $runtimeManifest = Get-Json (Join-Path $package.Root "manifest.json")
  if ([string]$runtimeManifest.profile -ne "video-compressor" -or [string]$runtimeManifest.runtime.threading -ne $mode) { throw "FFmpeg runtime profile/threading mismatch." }
  if ([string]$runtimeManifest.builderVersion -ne [string]$dependency.version -or -not [bool]$runtimeManifest.runtime.workerFsInput) { throw "FFmpeg runtime version/WORKERFS mismatch." }
  if ([bool]$runtimeManifest.runtime.requiresSharedArrayBuffer -ne ($mode -eq "multi-thread")) { throw "FFmpeg runtime SharedArrayBuffer requirement mismatch." }
  $resolvedSource = if ($useLocalFfmpeg) { "local-build" } else { "github-release" }
  $dependencyAssets = [ordered]@{}
  $manifestAssets = @()
  $assetKeys = @{}

  foreach ($asset in @($dependency.assets)) {
    $key = Get-SafeId ([string]$asset.key)
    if ($assetKeys.ContainsKey($key)) { throw "Duplicate asset key '$key' in dependency '$id'." }
    $assetKeys[$key] = $true

    $assetPath = Get-RelativeAssetPath $package.Root ([string]$asset.path)
    $strip = $false
    if ($asset.PSObject.Properties.Name -contains "stripSourceMapComment") { $strip = [bool]$asset.stripSourceMapComment }
    $bytes = Get-AssetBytes $assetPath $strip
    $configuredMime = ""
    if ($asset.PSObject.Properties.Name -contains "mime") { $configuredMime = [string]$asset.mime }
    $mime = if ([string]::IsNullOrWhiteSpace($configuredMime)) { Get-MimeType $assetPath } else { $configuredMime }
    $shaAlgorithm = [Security.Cryptography.SHA256]::Create()
    try { $hashBytes = $shaAlgorithm.ComputeHash($bytes) } finally { $shaAlgorithm.Dispose() }
    $sha = ($hashBytes | ForEach-Object { $_.ToString("x2") }) -join ""

    $embeddedBytes = $bytes
    $encoding = "base64"
    if ($dependency.id -eq "ffmpeg-wasm-builder" -and $key -eq "core-wasm") {
      Write-Step "Compressing $id/$key with gzip for embedded delivery"
      $embeddedBytes = Compress-GzipBytes $bytes
      $encoding = "gzip-base64"
    }

    $dependencyAssets[$key] = [ordered]@{ mime = $mime; encoding = $encoding; base64 = [Convert]::ToBase64String($embeddedBytes) }
    $manifestAssets += [ordered]@{ key = $key; path = [string]$asset.path; mime = $mime; bytes = $bytes.Length; sha256 = $sha; embeddedEncoding = $encoding; embeddedBytes = $embeddedBytes.Length }
  }

  $assetBundle.dependencies[$id] = [ordered]@{
    source = $resolvedSource
    repository = [string]$dependency.repository
    version = [string]$package.ResolvedVersion
    tag = [string]$package.ResolvedTag
    assets = $dependencyAssets
  }
  $manifestDependencies += [ordered]@{
    id = $id
    source = $resolvedSource
    repository = [string]$dependency.repository
    version = [string]$package.ResolvedVersion
    tag = [string]$package.ResolvedTag
    releaseAsset = [string]$package.ResolvedReleaseAsset
    checksumsAsset = [string]$dependency.checksumsAsset
    sourceAsset = [string]$package.ResolvedSourceAsset
    license = [string]$dependency.license
    homepage = [string]$dependency.homepage
    releaseUrl = [string]$package.ReleaseUrl
    correspondingSourceUrl = [string]$package.CorrespondingSourceUrl
    archiveSha256 = [string]$package.ArchiveSha256
    sourceSha256 = [string]$package.SourceSha256
    assets = $manifestAssets
  }
}

$manifest = [ordered]@{
  schemaVersion = 2
  builder = "htmlapps-video-compressor/$($appConfig.version)"
  threading = $Threading
  generatedAtUtc = [DateTime]::UtcNow.ToString("o")
  app = [ordered]@{ name = [string]$appConfig.name; slug = [string]$appConfig.slug; version = [string]$appConfig.version }
  dependencies = $manifestDependencies
}

Write-Step "Generating standalone HTML"
$template = [System.IO.File]::ReadAllText($TemplatePath, [System.Text.Encoding]::UTF8)
$template = & (Join-Path $Root 'scripts/expand-app-info.ps1') -Template $template -Timestamp $manifest.generatedAtUtc -Variant $Threading
$assetBundleJson = ConvertTo-SafeJson $assetBundle 50
$replacements = [ordered]@{
  "__APP_CONFIG_JSON__" = ConvertTo-SafeJson $appConfig 20
  "__BUILD_MANIFEST_JSON__" = ConvertTo-SafeJson $manifest 40
  "__EMBEDDED_ASSET_BUNDLE_JSON__" = $assetBundleJson
}
foreach ($entry in $replacements.GetEnumerator()) {
  $count = ([regex]::Matches($template, [regex]::Escape($entry.Key))).Count
  if ($count -ne 1) { throw "Template placeholder $($entry.Key) must occur exactly once; found $count." }
  $template = $template.Replace($entry.Key, [string]$entry.Value)
}

$outputDirectory = Split-Path -Parent $OutputPath
New-Item -ItemType Directory -Force -Path $outputDirectory | Out-Null
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($OutputPath, $template, $utf8NoBom)
[System.IO.File]::WriteAllText((Join-Path $outputDirectory $(if ($Threading -eq "multi-thread") { "dependency-manifest.mt.json" } else { "dependency-manifest.json" })), ($manifest | ConvertTo-Json -Depth 40), $utf8NoBom)
[System.IO.File]::WriteAllText((Join-Path $outputDirectory ".nojekyll"), "", $utf8NoBom)

& $VerifyPath -Path $OutputPath -RequireNetworkBlock ([bool]$appConfig.build.blockRuntimeNetwork)

$selfExtractEnabled = $false
$selfExtractOutputPath = ""
if (-not $SkipSelfExtract -and ($appConfig.build.PSObject.Properties.Name -contains "selfExtract")) {
  $selfExtractConfig = $appConfig.build.selfExtract
  if ($selfExtractConfig -and ($selfExtractConfig.PSObject.Properties.Name -contains "enabled")) { $selfExtractEnabled = [bool]$selfExtractConfig.enabled }
  if ($selfExtractEnabled) {
    if (-not ($selfExtractConfig.PSObject.Properties.Name -contains "output")) { throw "app.config.json: build.selfExtract.output is required when self-extract output is enabled." }
    if ($OutputPathWasSpecified) {
      $customDirectory = Split-Path -Parent $OutputPath
      $customBaseName = [System.IO.Path]::GetFileNameWithoutExtension($OutputPath)
      $selfExtractOutputPath = Join-Path $customDirectory ($customBaseName + ".self-extract.html")
    } else {
      $configuredSelfExtractOutput = if ($Threading -eq "multi-thread") { "dist/index.mt.self-extract.html" } else { [string]$selfExtractConfig.output }
      if ([string]::IsNullOrWhiteSpace($configuredSelfExtractOutput)) { throw "app.config.json: build.selfExtract.output cannot be empty." }
      $selfExtractOutputPath = if ([System.IO.Path]::IsPathRooted($configuredSelfExtractOutput)) { $configuredSelfExtractOutput } else { Join-Path $Root $configuredSelfExtractOutput }
    }
    Write-Step "Generating self-extracting HTML"
    & $SelfExtractBuilderPath -InputPath $OutputPath -OutputPath $selfExtractOutputPath -AppName ([string]$appConfig.name) -AppNameJa ([string]$appConfig.nameJa) -ManifestFileName $(if ($Threading -eq "multi-thread") { "self-extract-manifest.mt.json" } else { "self-extract-manifest.json" })
  }
}

# Keep the repository-root distribution file in sync for Browser Kitty and
# direct GitHub consumers.  A custom -OutputPath deliberately skips this copy.
if (-not $OutputPathWasSpecified) {
  $distributionPath = Join-Path $Root $(if ($Threading -eq "multi-thread") { "video-compressor.mt.html" } else { "video-compressor.html" })
  Copy-Item -Force -LiteralPath $OutputPath -Destination $distributionPath
  Write-Host "[OK] Repository distribution HTML: $distributionPath" -ForegroundColor Green
}

$outputHash = (Get-FileSha256Hex $OutputPath)
$outputSizeMb = [Math]::Round((Get-Item -LiteralPath $OutputPath).Length / 1MB, 2)
Write-Host ""
Write-Host "[OK] Standalone HTML: $OutputPath" -ForegroundColor Green
Write-Host "[OK] Size: $outputSizeMb MB"
Write-Host "[OK] SHA-256: $outputHash"
if ([string]::IsNullOrWhiteSpace($LocalFfmpegRoot)) { Write-Host "[OK] FFmpeg WASM Release checksum verified before embedding." } else { Write-Host "[OK] Local FFmpeg WASM build embedded for development verification." }
Write-Host "[OK] Runtime network access is blocked by CSP."
if ($selfExtractEnabled) { Write-Host "[OK] Self-extracting HTML: $selfExtractOutputPath" -ForegroundColor Green }
