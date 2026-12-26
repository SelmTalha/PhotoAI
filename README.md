<p align="center">
  <img src="docs/tanitim/logo.svg" width="96" height="96" alt="Photo AI logosu">
</p>

<h1 align="center">Photo AI</h1>

<p align="center">
  <b>Kendi ekran kartında çalışan, katmanlı yapay zekâ fotoğraf stüdyosu.</b><br>
  SDXL ile istemden görsel üret, katmanlarla düzenle, yüz değiştir, arka planı kaldır. Çevrimdışı, sınırsız, ücretsiz.
</p>

<p align="center">
  <a href="https://github.com/SelmTalha/PhotoAI/releases/latest"><img alt="Son sürüm" src="https://img.shields.io/github/v/release/SelmTalha/PhotoAI?color=8b7cff&label=s%C3%BCr%C3%BCm"></a>
  <img alt="Windows 10 / 11" src="https://img.shields.io/badge/Windows-10%20%C2%B7%2011-2b2d42">
  <img alt="NVIDIA" src="https://img.shields.io/badge/GPU-NVIDIA-76b900">
  <a href="LICENSE"><img alt="MIT" src="https://img.shields.io/badge/lisans-MIT-ffcf6b"></a>
</p>

<p align="center">
  <a href="https://github.com/SelmTalha/PhotoAI/releases/latest"><b>⬇ Kurulum dosyasını indir</b></a> ·
  <a href="https://selmtalha.github.io/photoai/"><b>Tanıtım sayfası</b></a> ·
  <a href="#model-yöneticisi">Model Yöneticisi</a> ·
  <a href="#özellikler">Tüm özellikler</a>
</p>

<p align="center"><sub>Geliştiren: <b>Selim Talha Çağlar</b> · © 2026</sub></p>

<p align="center">
  <img src="docs/tanitim/ornekler.jpg" alt="Photo AI ile üretilmiş örnek görseller: sisli göl, kütüphane, neon yağmurlu cadde" width="100%">
</p>

> Bu sayfadaki tüm görseller ve kayıtlar Photo AI'ın kendisiyle, varsayılan Juggernaut XL modeliyle üretildi. Videolarda yalnızca bekleme süreleri hızlandırıldı.

## Uygulamada

| Üret | Düzenle |
|---|---|
| ![İstemden görsel üretimi: adımlar tuvalde canlı önizlenir](docs/tanitim/generate.gif) | ![Katman ayarları: pozlama, kontrast, doygunluk, sıcaklık](docs/tanitim/edit.gif) |
| İstemi yaz, **Oluştur**'a bas; Fooocus her adımı tuvale çizer (gerçek hızın 12 katı). | Her katmanın kendi pozlama, kontrast, doygunluk ve sıcaklık ayarı var. |
| **Yüz değiştir** | **Galeri** |
| ![FaceFusion ile yüz bulma ve değiştirme, önce/sonra sürgüsü](docs/tanitim/faceswap.gif) | ![Modele göre düzenlenmiş galeri stüdyosu](docs/tanitim/gallery.gif) |
| Yüzleri bul, kaynağı seç; sonuç önce/sonra sürgüsüyle gelir, orijinal katman değişmez. | Üretilen görseller modele göre klasörlenir; ara, favorile, tuvale geri al. |

<p align="center">
  <img src="docs/tanitim/once-sonra.jpg" alt="Yüz değiştirme önce ve sonra: üretilmiş bir portrede yalnızca yüz değişir" width="80%"><br>
  <sub>Önce / sonra: iki portre de Photo AI ile üretildi, gerçek kişiler değil. Saç, kıyafet, ışık ve arka plan olduğu gibi kalır.</sub>
</p>

## Neler var?

- **Yerel SDXL üretimi** (Fooocus): internet yok, sınır yok, istem başına ücret yok. Türkçe istem otomatik çevrilir.
- **Kalite profilleri, LoRA stüdyosu, katmanlı üretim** (arka plan · gölge · özne ayrı katmanlar), şeffaf obje üretimi.
- **Yapay zekâ araçları:** arka planı kaldır, nesneyi ayır, seçili alanı yeniden üret, nesneyi sil ve doldur, büyüt, tuvali genişlet.
- **Yüz değiştirme** (FaceFusion 3.9): yüz bulma, değiştirme, iyileştirme; içerik güvenlik denetimi açık.
- **Elle düzenleme:** taşı, ölçekle, döndür, kement, fırça, silgi, maske, renk ve ışık ayarları; motor ya da anahtar gerekmez.
- **Galeri stüdyosu, görselden istem, `.pai` projeleri, kullanım/maliyet paneli, MCP sunucusu.**
- **İsteğe bağlı Gemini** (kendi anahtarınla Nano Banana modelleri).
- **Model Yöneticisi:** indir, sürükle-bırak ile içe aktar, güncelle, sorunları tek tıkla onar.

## Kurulum

[Releases](https://github.com/SelmTalha/PhotoAI/releases) sayfasından **`PhotoAI-Setup-<sürüm>.exe`** dosyasını indirip çalıştırın. Yönetici izni gerekmez; varsayılan konum `%LOCALAPPDATA%\Programs\PhotoAI` (modeller büyük olduğu için başka bir diske de kurabilirsiniz).

Koyu temalı sihirbaz şu bileşenleri sorar. **Tam kurulum** hepsini seçer ve uygulama kurulum biter bitmez görsel üretebilir:

| Bileşen | İndirme | Kaynak |
|---|---|---|
| Photo AI uygulaması + Model Yöneticisi | kurulum dosyasında | bu depo |
| Fooocus 2.5.5 (SDXL motoru, gömülü Python + PyTorch CUDA 12.1, görsel analiz modelleri) | ~3,5 GB | [lllyasviel/Fooocus](https://github.com/lllyasviel/Fooocus) |
| Varsayılan model: Juggernaut XL v8 | 6,6 GB | [huggingface.co/lllyasviel/fav_models](https://huggingface.co/lllyasviel/fav_models) |
| Standart LoRA'lar: SDXL Offset, LCM, Lightning, Hyper-SD | 1,6 GB | Stability AI, lllyasviel/misc, mashb1t/misc |
| FaceFusion 3.9.2 + varsayılan modelleri (yüz bulucu, hyperswap, GFPGAN…) | ~4 GB | [facefusion/facefusion](https://github.com/facefusion/facefusion) ve FaceFusion'ın kendi model deposu |
| Node.js 22 LTS · Python 3.13 (FaceFusion için) · FFmpeg · 7-Zip | ~150 MB | nodejs.org · nuget.org/packages/python (PSF) · BtbN/FFmpeg-Builds · 7-zip.org |

Seçilenler kurulumun sonunda indirilir; ilerleme, hız, kalan süre ve ayrıntılı günlük ayrı bir pencerede görünür (günlük dosyası: `<kurulum>\logs`). Yarıda kalan indirmeler sonra kaldığı yerden sürer. Hugging Face dosyaları SHA256 ile, Node.js `SHASUMS256.txt` ile, FaceFusion modelleri FaceFusion'ın kendi hash denetimiyle doğrulanır.

Kurulumdan sonra masaüstünde iki kısayol olur:

- **Photo AI** — uygulama (sunucu arka planda, sistem tepsisinde çalışır)
- **PhotoAI Model Yöneticisi** — modeller, güncellemeler ve onarım

`.pai` proje dosyaları Photo AI ile ilişkilendirilir. Kaldırırken indirilen motorlar her zaman silinir; modelleriniz ve ayarlarınız için kaldırıcı ayrıca sorar.

### İsteğe bağlı: gelişmiş görselden istem

Görselden istem, kurulumla gelen temel analizle çalışır. Pozu, kompozisyonu ve kişileri cümlelerle anlatması için **Görselden istem** penceresinden ya da Model Yöneticisi'nden bir betimleme modeli kurabilirsiniz; uygulama ekran kartınıza göre birini önerir:

| Model | İndirme | Önerilen donanım |
|---|---|---|
| Küçük: Qwen3-VL 2B | ~1,6 GB | 4 GB ekran kartı ya da işlemci |
| Büyük: Qwen3-VL 4B | ~3 GB | en az 6 GB ekran kartı |

Modeller [huggingface.co/Qwen](https://huggingface.co/Qwen) (Apache 2.0), çalıştırıcı [llama.cpp](https://github.com/ggml-org/llama.cpp) (MIT) kaynağından iner ve tamamen bilgisayarınızda çalışır.

## Model Yöneticisi

![Model Yöneticisi](docs/model-yoneticisi.png)

- **Modeller:** katalogdaki modelleri ve LoRA'ları resmi kaynaklarından indirir, yüklü dosyaları listeler, Geri Dönüşüm Kutusu'na siler. Bir Hugging Face (ya da başka) indirme bağlantısı yapıştırarak katalog dışı model de indirilebilir.
- **İçe aktar:** kendi dosyalarınızı sürükleyip bırakın ya da klasör seçin. Dosyanın türü içinden okunur (safetensors başlığı): SDXL modeli / LoRA / embedding / VAE, FLUX modeli / LoRA, FaceFusion ONNX modeli. SD 1.5 gibi uyumsuz dosyalar ayrılır. Kopyala ya da taşı.
- **Güncellemeler:** Fooocus, FaceFusion, Node.js, Python ve modeller için. Sürümler Photo AI ile denenmiş olanlardır ve depodaki [`manager/catalog.json`](manager/catalog.json) üzerinden gelir; böylece uygulamayı yeniden kurmadan yeni denenmiş sürümler alınır. Açılışta denetleme ve denenmiş güncellemeleri kendiliğinden kurma ayarlanabilir. Henüz denenmemiş yeni sürümler (ör. FaceFusion'ın en yenisi) ayrıca "Deneysel" olarak gösterilir.
- **Sağlık ve onarım:** eksik bileşen, eksik/bozuk/yarım dosya, yanlış klasöre konmuş model (ör. checkpoints içinde LoRA, SDXL klasöründe FLUX LoRA), uyumsuz model, Fooocus/FaceFusion sürüm uyumsuzluğu, onnxruntime-gpu/CUDA paket uyumsuzluğu, FaceFusion model klasörü bağlantısı, FFmpeg eksikliği… Her biri tek tıkla, ya da "Tümünü düzelt" ile düzeltilir.

Komut satırı (geliştirme ve test için): `python -m manager --cli setup|scan|updates [--root KLASÖR]`.

## Veriler nerede durur

Hiçbir model, motor ya da kişisel veri bu depoda ya da kurulum dosyasında yoktur (`.gitignore` bunu güvenceye alır). Kurulum klasöründe:

```
PhotoAI\
  PhotoAI.exe              başlatıcı
  ModelManager\            Model Yöneticisi
  server\  web\dist\       uygulama
  server\data\             ayarlarınız, geçmiş, oturum (yalnızca bu bilgisayarda)
  runtime\                 node · python · ffmpeg · 7zr.exe   (indirilir)
  engines\fooocus\         Fooocus kodu + gömülü Python        (indirilir)
  engines\facefusion\      FaceFusion + kendi sanal ortamı     (indirilir)
  models\sdxl\             checkpoints, loras, embeddings, vae, vae_approx, inpaint, sam, …
  models\flux\             FLUX modelleri ve loras
  models\facefusion\       FaceFusion modelleri
  logs\                    kurulum ve Model Yöneticisi günlükleri
```

Üretilen görseller `Resimler\PhotoAI`, projeler `Belgeler\Photo AI Projeleri` klasörüne kaydedilir.

## Kaynaktan derleme

Gerekenler: Windows 10/11, Python 3.11+, Node.js 20+, [Inno Setup 6.6+](https://jrsoftware.org/isinfo.php).

```powershell
packaging\build_release.bat
```

Arayüzü derler, sunucunun üretim paketlerini hazırlar, `PhotoAI.exe` başlatıcısını (.NET Framework `csc`) ve Model Yöneticisi'ni (PyInstaller) derler, ardından `release\PhotoAI-Setup-<sürüm>.exe` ve `SHA256SUMS.txt` dosyalarını üretir.

Geliştirici modu (motorlar ayrıca kurulu olmalı, ör. Model Yöneticisi ile `--root` verilerek):

```powershell
npm run setup      # ilk seferde: tüm bağımlılıklar
npm run dev        # arka uç (8787) + arayüz (5173) -> http://localhost:5173
```

## API anahtarı (isteğe bağlı, Gemini motoru için)

Anahtar koda yazılmaz. Uygulamada sağ üstteki **⚙ Ayarlar** penceresine yapıştırın ("Kalıcı olarak .env dosyasına kaydet" seçiliyse kurulum klasöründeki `.env` dosyasına yazılır) ya da `.env.example` dosyasını `.env` olarak kopyalayıp `GEMINI_API_KEY=` satırını doldurun. Anahtarı https://aistudio.google.com/apikey adresinden alabilirsiniz. Anahtar yalnızca yerel sunucuda tutulur ve tarayıcıya geri gönderilmez.

## Gemini modeli

Varsayılan model **`gemini-nano-banana-3`** (Nano Banana 3). Google bu modeli yeni projeler için öneriyor; şeffaf arka plan, nesne ayırma ve katmanlara ayırma da yalnızca bu modelde var.
Ayarlar penceresinden şu modellere geçebilir ya da özel bir model kimliği yazabilirsiniz:
`gemini-nano-banana-2.1`, `gemini-3.1-flash-image` (Nano Banana 2), `gemini-3.1-flash-lite-image`, `gemini-3-pro-image` (Pro), `gemini-2.5-flash-image`.

- **API modu:** Varsayılan olarak Google'ın önerdiği yeni **Interactions API** kullanılır. Sorun çıkarsa Ayarlar'dan **generateContent** (eski API) seçilebilir.
- **Şeffaflık:** Nano Banana 3 dışındaki modellerde "Nesneyi ayır" ve "Arka planı kaldır" yeşil arka planla üretilir. Uygulama bu yeşili kendisi saydamlaştırır.
- **Çıktı boyutu:** 1K, 2K, 4K veya 8K. Boyut büyüdükçe maliyet artar.

## Özellikler

![Editör: sağ tık menüsü](docs/ekran-goruntuleri/1-sag-tik-menusu.jpg)

### Katmanlar
- Ekle (dosya, sürükle-bırak veya **Ctrl+V**), boş katman, çoğalt, sil.
- Göster/gizle, opaklık, karışım modu.
- Listede sürükleyerek sıralama. Adı değiştirmek için katmanın adına çift tıklayın.

### Elle araçlar
| Araç | Kısayol | Ne yapar |
|---|---|---|
| Taşı / Dönüştür | V | Sürükleyerek taşır. Köşe tutamacı orantılı ölçekler (Shift ile serbest). Kenar tutamacı tek eksende ölçekler. Üstteki yuvarlak tutamaç döndürür (Shift ile 15° adım). |
| Kement | L | Nesnenin çevresini çizin. Sağ tık menüsünde "yeni katmana kopyala/kes" seçenekleri çıkar. **Delete** seçili pikselleri siler. |
| Fırça / Silgi | B / E | Seçili katmana boyar veya siler. Boyut ve sertlik üstteki çubuktan ayarlanır; `[` ve `]` boyutu değiştirir. |
| El | H veya Boşluk | Tuvali kaydırır. Fare tekerleği yakınlaştırır. |

**Ayarlar (katman başına):** pozlama, parlaklık, kontrast, doygunluk, sıcaklık (beyaz dengesi), renk tonu. Bir kaydırıcıyı sıfırlamak için üzerine çift tıklayın.

**Sağ tık menüsü:** Sil, Çoğalt, Öne/Arkaya getir, Yatay/Dikey çevir, Dönüşümü sıfırla, Gizle, Arka planı kaldır (AI), Katmanı PNG indir.

**Diğer kısayollar:**
- **Delete**: katmanı siler.
- **Ctrl+Z / Ctrl+Y**: geri al / yinele.
- **Ctrl+J**: çoğaltır.
- **Ctrl+D**: seçimi kaldırır.
- **Ctrl+0**: tuvali ekrana sığdırır.
- **Ctrl+S**: PNG olarak dışa aktarır.
- **Ok tuşları**: katmanı 1 piksel kaydırır (Shift ile 10 piksel).

### Yapay zekâ (sağ panel)
Kaynak olarak **Seçili katman** veya **Tüm tuval** seçilebilir. Her sonuç yeni katman olarak gelir.
- **Yeni katman üret:** İstemden sıfırdan görsel üretir.
- **Kaynağı düzenle:** Kaynak görseli istemle düzenler. Sonuç kaynağın üstüne yeni katman olarak eklenir ve kaynak gizlenir.
- **Nesneyi ayır:** Adını yazdığınız nesneyi ya da karakteri şeffaf arka planla ayrı bir katmana çıkarır. Katman aynı konumda, sıkı bir kutuyla gelir; hemen taşınabilir.
- **Arka planı kaldır.**
- **Katmanlara ayır:** Görseli bir arka plan katmanına ve her nesne için ayrı bir katmana böler. Yalnızca Nano Banana 3'te çalışır.

### Kullanım ve maliyet paneli
Üst çubuktaki token/$ düğmesiyle açılır. Token sayıları her API yanıtının kullanım bilgisinden okunur (`usage` veya `usageMetadata`).
- Toplam istek sayısı, başarı oranı ve ortalama süre.
- Giriş, çıkış ve toplam token; giriş/çıkış oranı.
- Düzenleme başına ortalama token.
- Tahmini maliyet ve görsel başına maliyet.
- Bütçeden kalan **kredi** çubuğu. Bütçeyi Ayarlar'dan belirlersiniz.
- İşleme göre döküm, son 30 isteğin grafiği ve tam istek geçmişi. MCP üzerinden yapılan istekler de burada görünür.

Maliyet, Google'ın yayımladığı token fiyatlarıyla (Aralık 2026) hesaplanan bir **tahmindir**. Gerçek fatura için Google AI Studio'ya bakın.
Kayıtlar `server/data/usage.json` dosyasında tutulur.

## MCP sunucusu

Gemini çağrılarını yapan arka uç ayrıca bir **MCP sunucusu** olarak da çalışır (stdio). Böylece Claude gibi MCP istemcileri bu araçları doğrudan kullanabilir:

`generate_layer`, `edit_layer`, `segment_object`, `remove_background`, `decompose_layers`, `get_usage`

Üretilen PNG dosyaları `output/` klasörüne kaydedilir. Kullanım istatistikleri, arayüzdeki panelle aynı kayda yazılır.

Claude Code'a eklemek için:

```powershell
claude mcp add photo-ai -- "%LOCALAPPDATA%\Programs\PhotoAI\runtime\node\node.exe" "%LOCALAPPDATA%\Programs\PhotoAI\server\mcp.mjs"
```

Claude Desktop için `claude_desktop_config.json` dosyasına:

```json
{ "mcpServers": { "photo-ai": { "command": "C:\\Users\\<siz>\\AppData\\Local\\Programs\\PhotoAI\\runtime\\node\\node.exe", "args": ["C:\\Users\\<siz>\\AppData\\Local\\Programs\\PhotoAI\\server\\mcp.mjs"] } } }
```


## Yüzleri bul / yüz değiştirme (FaceFusion)

Sol araç çubuğundaki yüz simgesi: görseldeki yüzleri bulur ve soldan sağa numaralar. Her yüz için **Maskele**, **Katmana ayır** veya bir kaynak fotoğraf seçip **Yüzü değiştir**. Sonuç ayrı yama katmanı olarak eklenir; orijinal katman değişmez. FaceFusion'ın içerik güvenlik denetimi açıktır. Yalnızca kendi fotoğraflarınızı veya izni olan kişilerin yüzlerini kullanın.

## Lisans

Photo AI'ın kendi kodu [MIT](LICENSE) lisanslıdır. Kurulumun indirdiği bileşenler kendi lisanslarıyla gelir: Fooocus (GPL-3.0), FaceFusion ([kendi lisansı](https://github.com/facefusion/facefusion/blob/master/LICENSE.md)), modeller (her birinin model kartındaki lisans), Node.js, Python, FFmpeg (LGPL), 7-Zip.

---

<p align="center"><sub>© 2026 <b>Selim Talha Çağlar</b> · Photo AI · <a href="LICENSE">MIT Lisansı</a> · <a href="https://selmtalha.github.io/photoai/">selmtalha.github.io/photoai</a></sub></p>
