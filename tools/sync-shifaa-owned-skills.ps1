[CmdletBinding()]
param(
  [string]$RepositoryRoot,
  [string]$RuntimeRoot,
  [ValidateSet('Apply','Check','Preview')][string]$Mode = 'Apply'
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Assert-PlainPath([string]$Path) {
  while ($Path) {
    try { $item = Get-Item -LiteralPath $Path -Force -ErrorAction Stop }
    catch [System.Management.Automation.ItemNotFoundException] { $item = $null }
    if ($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
      throw "Linked path refused: $Path"
    }
    $Path = [IO.Path]::GetDirectoryName($Path)
  }
}

function Get-SkillInventory([string]$Path) {
  Assert-PlainPath $Path
  if (-not (Test-Path -LiteralPath $Path)) { return '<missing>' }
  if (-not [IO.Directory]::Exists($Path)) { throw "Expected directory: $Path" }
  $queue = [Collections.Generic.Queue[string]]::new()
  $queue.Enqueue($Path)
  $rows = @(
    while ($queue.Count) {
      foreach ($entry in Get-ChildItem -LiteralPath $queue.Dequeue() -Force) {
        if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Linked entry: $entry" }
        $relative = $entry.FullName.Substring($Path.Length)
        if ($entry.PSIsContainer) {
          $queue.Enqueue($entry.FullName)
          "D $relative"
        } else {
          $algorithm = [Security.Cryptography.SHA256]::Create()
          try {
            $digest = $algorithm.ComputeHash([IO.File]::ReadAllBytes($entry.FullName))
            "F $([BitConverter]::ToString($digest).Replace('-','')) $relative"
          } finally { $algorithm.Dispose() }
        }
      }
    }
  )
  return (($rows | Sort-Object -CaseSensitive) -join [Environment]::NewLine)
}

$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if ($RepositoryRoot -and [IO.Path]::GetFullPath($RepositoryRoot).TrimEnd('\') -ne $root) {
  throw 'RepositoryRoot must own this script.'
}
$runtime = Join-Path $root '.agents\skills'
if ($RuntimeRoot) {
  $requested = [IO.Path]::GetFullPath($RuntimeRoot).TrimEnd('\')
  # Preserve the existing update-shifaa-skills.ps1 isolated self-test.
  $temporary = [regex]::Escape([IO.Path]::GetTempPath().TrimEnd('\'))
  if ($requested -ne $runtime -and $requested -notmatch "^$temporary\\shifaa-skills-selftest-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\\\.agents\\skills$") {
    throw 'Unexpected runtime destination.'
  }
  $runtime = $requested
}
$manifestPath = Join-Path $root '.shifaa\skills.json'
Assert-PlainPath $manifestPath
$manifest = Get-Content -Raw -LiteralPath $manifestPath | ConvertFrom-Json
$owners = @('shifaa-project-guardrails','shifaa-speckit-overlay','shifaa-third-party-skill-overlay','shifaa-ui-governor')
if ($manifest.schemaVersion -ne 1 -or $manifest.sourceRoot -cne '.shifaa/skills' -or
    $manifest.runtimeRoot -cne '.agents/skills' -or $manifest.skills.Count -ne $owners.Count -or
    (Compare-Object $owners $manifest.skills -CaseSensitive)) { throw 'Unexpected skill ownership.' }

$lock = [Threading.Mutex]::new($false, 'Global\SHIFAA-Owned-Skills-v1')
$held = $false
try {
  try { $held = $lock.WaitOne(0) } catch [Threading.AbandonedMutexException] { $held = $true }
  if (-not $held) { throw 'Another synchronization is running.' }
  $changes = @(
    foreach ($name in $owners) {
      $source = Join-Path $root ".shifaa\skills\$name"
      $dest = Join-Path $runtime $name
      $wanted = Get-SkillInventory $source
      if (-not [IO.File]::Exists((Join-Path $source 'SKILL.md'))) { throw "Missing source: $name" }
      $before = Get-SkillInventory $dest
      if ($before -ceq $wanted) { Write-Host "MATCH $name"; continue }
      Write-Host "DRIFT $name"
      if ($Mode -eq 'Preview') {
        Compare-Object ($before -split '\r?\n') ($wanted -split '\r?\n') -CaseSensitive |
          ForEach-Object { Write-Host "$($_.SideIndicator) $($_.InputObject)" }
      }
      [pscustomobject]@{ Name=$name; Source=$source; Dest=$dest; Before=$before; Wanted=$wanted }
    }
  )
  if ($Mode -eq 'Check' -and $changes.Count) { throw 'Owned skill drift detected.' }
  if ($Mode -ne 'Apply' -or !$changes.Count) { return }

  [IO.Directory]::CreateDirectory($runtime) | Out-Null
  $store = Join-Path (Split-Path $runtime) '.shifaa-sync'
  Assert-PlainPath $store
  $batch = Join-Path $store ([guid]::NewGuid().ToString('N'))
  [IO.Directory]::CreateDirectory($batch) | Out-Null
  Write-Host "Recovery directory: $batch"
  foreach ($change in $changes) {
    $stage = Join-Path $batch "new-$($change.Name)"
    Copy-Item -LiteralPath $change.Source -Destination $stage -Recurse -Force
    if ((Get-SkillInventory $stage) -cne $change.Wanted) { throw 'Stage verification failed.' }
  }

  # Same-volume renames keep original files (including local-only data) intact.
  $started = [Collections.Generic.Stack[object]]::new()
  try {
    foreach ($change in $changes) {
      $stage = Join-Path $batch "new-$($change.Name)"
      $old = Join-Path $batch "old-$($change.Name)"
      if ((Get-SkillInventory $change.Dest) -cne $change.Before -or
          (Get-SkillInventory $change.Source) -cne $change.Wanted) { throw 'Concurrent change detected.' }
      if ($change.Before -cne '<missing>') { [IO.Directory]::Move($change.Dest,$old) }
      $started.Push($change)
      if ((Get-SkillInventory $old) -cne $change.Before) { throw 'Original verification failed.' }
      [IO.Directory]::Move($stage,$change.Dest)
      if ((Get-SkillInventory $change.Dest) -cne $change.Wanted) { throw 'Installation verification failed.' }
    }
  } catch {
    $failure = $_
    while ($started.Count) {
      $change = $started.Pop()
      try {
        $old = Join-Path $batch "old-$($change.Name)"
        Assert-PlainPath $change.Dest
        if ([IO.Directory]::Exists($change.Dest)) {
          [IO.Directory]::Move($change.Dest,(Join-Path $batch "failed-$($change.Name)"))
        }
        if ($change.Before -cne '<missing>') { [IO.Directory]::Move($old,$change.Dest) }
        if ((Get-SkillInventory $change.Dest) -cne $change.Before) { throw 'Restore mismatch.' }
      } catch { Write-Warning "Manual recovery required in $batch for $($change.Name): $_" }
    }
    throw $failure
  }
} finally {
  if ($held) { $lock.ReleaseMutex() }
  $lock.Dispose()
}
