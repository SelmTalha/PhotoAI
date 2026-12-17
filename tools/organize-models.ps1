# Photo AI — model klasörlerini tek, anlaşılır bir düzene taşır (tekrar çalıştırmak güvenlidir).
#
#   Photo AI\models\
#     sdxl\   Fooocus (SDXL): checkpoints, loras, embeddings, vae, vae_approx, inpaint, controlnet,
#             clip_vision, prompt_expansion, upscale_models, safety_checker, sam
#     flux\   FLUX: base, *.gguf, t5_nf4, loras
#   Photo AI\engines\fooocus\   Fooocus kodu + gömülü Python (eski adı Fooocus_win64)
#
# Aynı diskte taşıma anında biter (kopyalama yok). Hedefte aynı adlı dosya varsa kaynaktaki bırakılır, üzerine yazılmaz.
# Motorlar (Fooocus / FLUX) çalışırken dosyalar kilitli olabilir: önce uygulamayı tamamen kapatın.
param([string]$Root = (Split-Path -Parent $PSScriptRoot))

$ErrorActionPreference = 'Stop'
$models  = Join-Path $Root 'models'
$sdxl    = Join-Path $models 'sdxl'
$engine  = Join-Path $Root 'engines\fooocus'
$legacy  = Join-Path $Root 'Fooocus_win64'

# 0) Eski düzen: Photo AI\Fooocus_win64 -> Photo AI\engines\fooocus (kod + gömülü Python, tek seferde)
if ((Test-Path -LiteralPath $legacy) -and -not (Test-Path -LiteralPath $engine)) {
    New-Item -ItemType Directory -Force -Path (Join-Path $Root 'engines') | Out-Null
    Move-Item -LiteralPath $legacy -Destination $engine
    Write-Host "  Fooocus_win64 -> engines\fooocus taşındı"
}
$fModels = Join-Path $engine 'Fooocus\models'

function Move-Contents([string]$from, [string]$to) {
    if (-not (Test-Path -LiteralPath $from)) { return 0 }
    New-Item -ItemType Directory -Force -Path $to | Out-Null
    $n = 0
    foreach ($item in Get-ChildItem -LiteralPath $from -Force) {
        $dest = Join-Path $to $item.Name
        if ($item.PSIsContainer -and (Test-Path -LiteralPath $dest)) {
            $n += Move-Contents $item.FullName $dest   # klasörleri birleştir
            if (-not (Get-ChildItem -LiteralPath $item.FullName -Force)) { Remove-Item -LiteralPath $item.FullName -Force }
        } elseif (-not (Test-Path -LiteralPath $dest)) {
            Move-Item -LiteralPath $item.FullName -Destination $dest
            $n++
        } else {
            Write-Host "  atlandı (hedefte zaten var): $dest" -ForegroundColor DarkYellow
        }
    }
    return $n
}

# 1) Fooocus modelleri -> models\sdxl\<alt>
$subs = 'checkpoints','loras','embeddings','vae','vae_approx','inpaint','controlnet','clip_vision',
        'prompt_expansion','upscale_models','safety_checker','sam'
foreach ($s in $subs) {
    $n = Move-Contents (Join-Path $fModels $s) (Join-Path $sdxl $s)
    if ($n) { Write-Host ("  sdxl\{0,-17} {1} öğe taşındı" -f $s, $n) }
    else { New-Item -ItemType Directory -Force -Path (Join-Path $sdxl $s) | Out-Null }
}

# 2) FLUX LoRA'ları -> models\flux\loras
$n = Move-Contents (Join-Path $models 'flux_loras') (Join-Path $models 'flux\loras')
if ($n) { Write-Host "  flux\loras          $n öğe taşındı" }
$old = Join-Path $models 'flux_loras'
if ((Test-Path -LiteralPath $old) -and -not (Get-ChildItem -LiteralPath $old -Force)) { Remove-Item -LiteralPath $old -Force }

# 3) Fooocus'un boş kalan klasörleri: Fooocus açılışta yeniden oluşturur, içleri boş kalır.
#    Kullanıcı yanlışlıkla oraya model atarsa yine okunmaz; bu yüzden bir not bırakılır.
$note = Join-Path $fModels 'BURAYA_MODEL_KOYMAYIN.txt'
Set-Content -LiteralPath $note -Encoding UTF8 -Value @"
Photo AI modelleri artık şu klasörde: $sdxl
SDXL modelleri (checkpoint): models\sdxl\checkpoints
SDXL LoRA'ları             : models\sdxl\loras
FLUX LoRA'ları             : models\flux\loras
"@
Write-Host "Model düzeni hazır: $models" -ForegroundColor Green
