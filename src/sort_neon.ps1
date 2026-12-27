$downloads = "$env:USERPROFILE\Downloads"
$targetSrc = $PSScriptRoot

New-Item -ItemType Directory -Force -Path "$targetSrc\components" | Out-Null
New-Item -ItemType Directory -Force -Path "$targetSrc\lib" | Out-Null

# Берем файлы из Загрузок за последние 20 минут
$recentFiles = Get-ChildItem -Path $downloads -File | Where-Object { $_.LastWriteTime -gt (Get-Date).AddMinutes(-20) } | Sort-Object LastWriteTime

$map = @{
    "index.css"      = "$targetSrc\index.css"
    "app.jsx"        = "$targetSrc\App.jsx"
    "volumebar.jsx"  = "$targetSrc\components\VolumeBar.jsx"
    "sidebar.jsx"    = "$targetSrc\components\Sidebar.jsx"
    "tracklist.jsx"  = "$targetSrc\components\TrackList.jsx"
    "playerbar.jsx"  = "$targetSrc\components\PlayerBar.jsx"
    "lyricsview.jsx" = "$targetSrc\components\LyricsView.jsx"
    "lyrics.js"      = "$targetSrc\lib\lyrics.js"
    "mediacache.js"  = "$targetSrc\lib\mediaCache.js"
    "supabase.js"    = "$targetSrc\lib\supabase.js"
}

$count = 0
foreach ($file in $recentFiles) {
    $name = $file.Name.ToLower()
    # Убираем дубликат .tsx/.js в конце, приставки src_components_ / src_lib_ / src_, суффиксы _1 / (1) и восстанавливаем точку перед jsx/js/css
    $name = $name -replace '\.(tsx|ts|js)$', ''
    $name = $name -replace '^src_(components|lib)_', '' -replace '^src_', ''
    $name = $name -replace '(_\d+|\s*\(\d+\))$', ''
    $name = $name -replace '_(jsx|js|css)$', '.$1'

    if ($map.ContainsKey($name)) {
        Move-Item -Path $file.FullName -Destination $map[$name] -Force
        Write-Host "OK: $($file.Name) -> $($map[$name])" -ForegroundColor Green
        $count++
    }
}

Write-Host "`nГотово! Разложено файлов: $count" -ForegroundColor Cyan
Read-Host "Нажмите Enter для выхода"
