# BY AI icon generator.
#
# Turns the project's real logo (logo/*.png) into the Windows icon set the app
# needs: a multi-resolution .ico for the installer/shortcuts plus PNGs for the
# window and tray at runtime. Nothing is invented here - every size is a
# resample of the existing artwork.
#
# Usage: powershell -File scripts\make-icons.ps1 [-Source <png>] [-OutDir <dir>]
param(
  [string]$Source = '',
  [string]$OutDir = (Join-Path $PSScriptRoot '..\build')
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

# Sizes Windows actually asks for: shortcuts, taskbar, Alt-Tab, tray, installer.
$sizes = @(16, 24, 32, 48, 64, 128, 256)

# Default to the project's real logo: the largest PNG in the repo's logo/
# folder, so the artwork is found even if the file is renamed. The existing
# image is always reused - BY AI never invents a replacement logo.
$logoDir = Join-Path $PSScriptRoot '..\..\..\logo'
if ([string]::IsNullOrWhiteSpace($Source)) {
  if (-not (Test-Path -LiteralPath $logoDir)) {
    throw "BY AI logo folder not found: $logoDir"
  }
  $candidates = @(Get-ChildItem -LiteralPath $logoDir -Filter '*.png' -File |
    Sort-Object -Property Length -Descending)
  if ($candidates.Count -eq 0) {
    throw "No .png logo found in $logoDir - refusing to invent one."
  }
  $Source = $candidates[0].FullName
  Write-Output "Using BY AI logo: $Source"
}

if (-not (Test-Path -LiteralPath $Source)) {
  throw "BY AI logo not found: $Source"
}
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$OutDir = (Resolve-Path -LiteralPath $OutDir).Path

$src = [System.Drawing.Image]::FromFile($Source)
try {
  # Render each size once and keep both the PNG bytes and the ICO payload.
  $pngBytes = @{}
  foreach ($s in $sizes) {
    $bmp = New-Object System.Drawing.Bitmap($s, $s)
    try {
      $bmp.SetResolution(96, 96)
      $g = [System.Drawing.Graphics]::FromImage($bmp)
      try {
        $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
        $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
        $g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
        $g.Clear([System.Drawing.Color]::Transparent)
        $g.DrawImage($src, 0, 0, $s, $s)
      } finally { $g.Dispose() }

      $png = New-Object System.Drawing.Bitmap($bmp)
      try {
        $ms = New-Object System.IO.MemoryStream
        $png.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
        $bytes = $ms.ToArray()
        $ms.Dispose()
      } finally { $png.Dispose() }

      $pngBytes[$s] = $bytes
      [System.IO.File]::WriteAllBytes((Join-Path $OutDir "icon-$s.png"), $bytes)
    } finally { $bmp.Dispose() }
  }
} finally { $src.Dispose() }

# --- Pack the PNGs into a Windows .ico (Vista+ PNG-compressed entries) -------
$icoPath = Join-Path $OutDir 'icon.ico'
$count = $sizes.Count
$fs = [System.IO.File]::Create($icoPath)
$bw = New-Object System.IO.BinaryWriter($fs)
try {
  $bw.Write([UInt16]0)              # reserved
  $bw.Write([UInt16]1)              # type: icon
  $bw.Write([UInt16]$count)         # image count
  $offset = 6 + (16 * $count)
  foreach ($s in $sizes) {
    $data = $pngBytes[$s]
    $dim = if ($s -ge 256) { [byte]0 } else { [byte]$s }   # 0 means 256
    $bw.Write([byte]$dim)           # width
    $bw.Write([byte]$dim)           # height
    $bw.Write([byte]0)              # palette size
    $bw.Write([byte]0)              # reserved
    $bw.Write([UInt16]1)            # color planes
    $bw.Write([UInt16]32)           # bits per pixel
    $bw.Write([UInt32]$data.Length) # compressed size
    $bw.Write([UInt32]$offset)      # offset of image data
    $offset += $data.Length
  }
  foreach ($s in $sizes) { $bw.Write($pngBytes[$s], 0, $pngBytes[$s].Length) }
} finally {
  $bw.Dispose()
  $fs.Dispose()
}

Write-Output "BY AI icons written to $OutDir"
Get-ChildItem $OutDir -Filter 'icon*' | ForEach-Object {
  "  $($_.Name)  $([math]::Round($_.Length/1kb,1)) kB"
}
