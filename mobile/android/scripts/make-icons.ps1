# BY AI Android launcher icons — generated from the EXISTING BY AI logo
# (logo/ChatGPT Image Sep 25, 2026, 08_59_26 PM.png). Nothing is invented:
# the same square, dark-background, gold-mark brand asset is resized to the
# Android density buckets.
#
# Run from the project root:  powershell -File mobile\android\scripts\make-icons.ps1

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$root = $PSScriptRoot | Split-Path -Parent                        # mobile/android
$projectRoot = $root | Split-Path -Parent | Split-Path -Parent    # BY AI project root
$logo = Join-Path $projectRoot 'logo\ChatGPT Image Sep 25, 2026, 08_59_26 PM.png'

if (-not (Test-Path $logo)) {
    Write-Output "LOGO NOT FOUND at $logo - icons NOT generated."
    exit 1
}

$sizes = @{
    'mipmap-mdpi'    = 48
    'mipmap-hdpi'    = 72
    'mipmap-xhdpi'   = 96
    'mipmap-xxhdpi'  = 144
    'mipmap-xxxhdpi' = 192
}

$src = [System.Drawing.Image]::FromFile($logo)
try {
    foreach ($entry in $sizes.GetEnumerator()) {
        $dir = Join-Path $root "app\src\main\res\$($entry.Key)"
        New-Item -ItemType Directory -Force -Path $dir | Out-Null
        $side = [Math]::Min($src.Width, $src.Height)
        $cropX = ($src.Width - $side) / 2
        $cropY = ($src.Height - $side) / 2
        $bmp = New-Object System.Drawing.Bitmap($entry.Value, $entry.Value)
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $g.DrawImage($src, (New-Object System.Drawing.Rectangle(0, 0, $entry.Value, $entry.Value)),
            (New-Object System.Drawing.Rectangle([int]$cropX, [int]$cropY, [int]$side, [int]$side)),
            [System.Drawing.GraphicsUnit]::Pixel)
        $g.Dispose()
        $bmp.Save((Join-Path $dir 'ic_launcher.png'), [System.Drawing.Imaging.ImageFormat]::Png)
        $bmp.Dispose()
        Write-Output "ic_launcher.png -> $($entry.Key) ($($entry.Value)px)"
    }
}
finally {
    $src.Dispose()
}
Write-Output 'DONE'
