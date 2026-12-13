# Redesign Status / Profil Card — Rimuru MD

Ringkasan pekerjaan: canvas status pengguna (`app/utils/statuscard.js`) ditulis ulang
total mengikuti gambar referensi (anime dashboard 910×652), **tanpa** mengubah sistem
ekonomi, database, atau handler bot selain penambahan 1 field (`vtag`) pada payload.

---

## 1. Analisis implementasi sebelumnya

| Hal | Temuan |
| --- | --- |
| File renderer | `app/utils/statuscard.js` — `renderStatusCard(data)` → `Buffer` PNG |
| Pemanggil | `modules/user/profile.js` → `sendStatusCard()` (dipakai `.status` dan `.whois`) |
| Library | `@napi-rs/canvas` (`createCanvas`, `loadImage`, `GlobalFonts`) — **tetap dipakai** |
| Font lama | `Lato-*.ttf` dari `/usr/share/fonts/truetype/lato` (absolut) + `DejaVuSansMono` |
| Sumber data | `UserManager.getUser(jid)` (`user.json` via `StoreJson`), `economyManager.getRequiredExp()/formatNumber()`, `dbCore.get(...)` untuk jumlah achievement |
| Statistik tampil | name, userId (id stabil per akun, tersimpan di row `user.id`), race, level, xp, requiredExp, trust, yen, messages (`stats.conversation`), commands (`stats.commands`), achievements (COUNT dari tabel `achievements`), reincarnations, gacha_pulls, warn_count, flag |
| Fallback | Jika render gagal → `getProfileText()` (teks). Dipertahankan. |

Nomor identitas (`#442` di referensi) sudah tersedia sebagai `userId` (sejak v20 berupa id
stabil yang disimpan di row, bukan urutan index storage); *username kecil*
di bawah nomor identitas dipetakan ke `user.vtag` (sudah ada fiturnya di `.setv`), jadi
tidak ada kolom database baru.

## 2. Yang berubah

```
app/utils/statuscard.js          ← ditulis ulang (canvas baru, API tetap)
modules/user/profile.js          ← + `vtag: user.vtag || ""`, komentar skala
assets/fonts/Lato-{Light,Regular,Bold,Black}.ttf   ← font di-bundle ke repo
scripts/preview-status-card.mjs  ← script render contoh (tanpa menjalankan bot)
```

Tidak ada perubahan pada `app/manager/**`, `app/database/**`, modul ekonomi, atau handler
lain. Tanda tangan `renderStatusCard(data)` tetap sama; ditambah parameter opsional kedua
`{ scale, useAvatarAsBanner }` sehingga pemanggil lama tidak perlu diubah.

## 3. Pemetaan data → elemen canvas

| Elemen referensi | Sumber data | Catatan |
| --- | --- | --- |
| Banner lebar | `background` user (fallback: avatar; fallback akhir: prosedural) | `cover` + grade biru, border `#BBE7FF` |
| Avatar bulat | `avatar` (URL / foto profil WA) atau inisial nama | mask bulat + ring `#BCE3F0` |
| Pill negara + bendera | `flagCode` (`user.flag`, ISO) | bendera digambar vektor (13 negara + fallback) |
| Nama besar | `name` | auto-shrink 38→22px, maks 330px |
| Baris kedua | `race` (+ evolution tier dari data teks lama tetap ada di `.status legacy`) | |
| `#ID` (kanan atas) | `userId` | letter-spacing 2px, auto-shrink |
| `vtag` (kanan, kecil) | `user.vtag` | disembunyikan bila kosong |
| `Level N` | `level` | |
| Progress bar | `xp / requiredExp` | `minFill` supaya bar 0% tetap terlihat |
| `6,258 Experience Points` | `xp` (format `toLocaleString("en-US")`) | |
| Pocket Change | trust card (dekoratif, sama seperti versi lama) | label tetap |
| Trust Factor | `trust` 0..100 | **perimeter bar** = indikator trust (fungsi lama dipertahankan) |
| Kartu oranye | `¥ yen` | `user.yen.toFixed(2)` |
| Kartu biru | `messages` (`stats.conversation`) | |
| Kartu hijau | `commands` (`stats.commands`) | |
| Mini 1 (oranye) | `achievements` (COUNT DB) | trophy |
| Mini 2 (biru) | `reincarnations` | recycle; suffix `x` tidak dobel |
| Mini 3 (biru) | `gacha_pulls` | ticket |
| Mini 4 (merah) | `warn_count` | warning |

## 3b. Revisi 2 — posisi avatar, tema adaptif, gaya flat

### Avatar digeser ke tengah
Kolom kiri (tombol 45..264) dan kolom kanan (panel/kartu 285..906) menyisakan ruang
kosong selebar 264→285. Avatar sekarang **dipusatkan di ruang itu**:
`cx = 154` (sebelumnya 103), `cy = 320`, `r = 96`, ring 6. Jadi jarak avatar ke tombol
dan ke panel sama rata, persis seperti referensi.

### Tema mengikuti background
Palet tidak lagi hard-code biru. `buildTheme(bgImg, avImg, opts)` mengambil sampel
gambar (32×32), menghitung **hue dominan** dengan rata-rata sirkular berbobot
`saturasi²` (piksel abu-abu diabaikan supaya tidak semua gambar jatuh ke biru), lalu
menurunkan seluruh token warna:

| Token | Rumus |
| --- | --- |
| `backdrop[0..2]` | hue sama, lightness 0.80 / 0.58 / 0.40 |
| `rim`, `bannerBorder`, `avatarRing` | hue sama, lightness 0.88–0.90 |
| `panel` (level) | lightness otomatis 0.44–0.70 (makin terang wallpaper → makin gelap) |
| `barTrack` / `barFill` | hue sama, track gelap 0.30α0.42, fill terang 0.86 |
| `cardFill` (kartu statistik) | hue sama, lightness 0.16 α0.92 |
| `pocketFill`, `trustFill` | hue sama, lightness 0.22 α0.58–0.90 |
| `textShadow` | hue sama, lightness 0.16 α0.45 |
| aksen oranye/biru/hijau | tetap semantik (mata uang / pesan / command) |

Kalau wallpaper terlalu terang (`light > 0.36`), ditambah **flat shade** tipis
(α sampai 0.44) supaya teks putih tetap kontras — sudah diuji pada wallpaper pink,
merah gelap, hijau terang, dan krem.

Bila user tidak punya wallpaper, tema diambil dari **avatar**. Bila dua-duanya tidak ada,
dipakai palet bawaan (`DEFAULT_THEME`, sky blue seperti referensi).

Opsi baru pada `renderStatusCard(data, options)`:
- `keepAccents` (default `true`) — `false` membuat aksen ikut warna background.
- `theme` — override manual sebagian/seluruh token.
- `scale` — 1 / 1.5 (default).
- `useAvatarAsBanner` — pakai avatar sebagai banner bila background kosong.

### Lebih flat (menghindari kesan "AI slop")
Yang dihapus/diubah dari revisi 1: gloss & gradient di kartu mini, highlight putih di
exp bar, gradient bertumpuk di panel level, blob cahaya + speed lines di banner, dan glow
pada border banner. Sekarang: **solid fill, hairline outline, satu soft text shadow**.
Satu-satunya gradient yang tersisa adalah backdrop (3 stop, mengikuti konvensi referensi).
Tekstur (ring/sparkle/halftone) hanya muncul di banner prosedural saat user tidak punya
gambar, dan alpha-nya diturunkan ke 0.10.

Banner memakai `drawCover(..., focusY = 0.34)` sehingga wajah pada wallpaper potret tetap
terlihat (bukan terpotong ke tengah), avatar memakai `focusY = 0.42`.

## 4. Spesifikasi layout (design space 910×652)

Semua koordinat diambil dari pengukuran piksel gambar referensi, lalu digambar pada satu
`ctx.scale(scale)` sehingga proporsi identik di resolusi apa pun.

```
card        0,0 910x652  r20        banner      18,18 874x264 r17
avatar      cx154 cy320 r96 ring6   pill        285,307 22h
name        x285 baseline 367 (38px Lato Black)
id          right 866 baseline 340 (29px, tracking 2)
vtag        right 866 baseline 357 (14px, tracking 1.5)
button 1    45,459 219x38 r9        button 2    45,509 219x32 r9
panel       285,419 583x83 r13      level       307 bay 447 (26px)
bar         306,456 541x11 r5.5     xp label    306 bay 487 (16px)
big cards   285/481/677, y517 188x60 r11 (gap 10)
mini cards  285/433/581/729, y593 139x36 r9 (gap 9)
```

Warna aksen persis referensi: oranye `#FFB86A`, biru `#50A2FF`, hijau `#05DF72`,
merah `#FF4D58`, navy kartu `#1E2939`, bar `#B4E0FA`, border banner `#BBE7FF`.
Kartu statistik memakai fill navy ~92% (semi transparan, tekstur background masih tembus),
bukan gradient mencolok.

## 5. Font

Referensi memakai humanist sans bergaya Lato/Roboto dengan bobot sangat tebal. Setelah
membandingkan 12 kandidat (Baloo 2, Nunito, Quicksand, Poppins, Figtree, Manrope,
M PLUS Rounded, Rubik, Varela Round, Roboto, Inter, Lato) dengan mengukur lebar glyph
"Nama" pada gambar referensi, **Lato Black/Bold/Regular** paling dekat (bentuk `a`, `h`,
`R`, dan terminal datar sama).

Agar tidak bergantung pada font sistem, keempat file `.ttf` Lato (SIL OFL) sekarang
di-bundle di `assets/fonts/` dan didaftarkan sebagai family `StatusCardSans`.
Urutan pencarian: `assets/fonts` → `/usr/share/fonts/truetype/lato` → family sistem →
`Lato, "Segoe UI", Arial, sans-serif`. Bila semua gagal, canvas tetap render dengan font
default (tidak pernah throw).

## 6. Hasil pengujian

`node scripts/preview-status-card.mjs [kasus] [--bg <url>] [--av <url>]` →
kasus di `tmp/`. Tanpa argumen semua kasus dirender; `--bg-file/--av-file` untuk file lokal.

| Kasus | Hasil |
| --- | --- |
| `reference` (data referensi, tanpa gambar) | layout 1:1 dengan gambar acuan, 910×652, ~250 ms |
| `hd` (skala 1.5, avatar + background asli) | 1365×978, banner & avatar termuat benar |
| `long` (nama 22 char, level 9999, xp 9 digit, yen 13 digit, statistik 6 digit) | semua teks auto-shrink; tidak ada yang keluar kartu |
| `fallback` (buffer gambar rusak) | render sukses memakai banner prosedural + inisial avatar |
| `theme` (wallpaper + avatar Rimuru yang Anda kirim) | palet biru-violet diturunkan dari wallpaper, avatar di tengah, banner fokus wajah |
| wallpaper pink / merah gelap / hijau / krem (uji kontras) | teks tetap terbaca; panel otomatis menggelap pada wallpaper terang |
| `edge` (`requiredExp: 0`, `userId: ""`, flag tak dikenal) | tidak ada NaN/exception |

Pemeriksaan kode: `node --check` lolos; `biome check` (config proyek) **0 error / 0 warning**
untuk `statuscard.js` dan `scripts/preview-status-card.mjs`. `profile.js` hanya memiliki
peringatan lama yang sudah ada sebelumnya (bukan dari perubahan ini).

Perbandingan visual: `preview/compare-reference-vs-result.png`.

## 7. Catatan operasional

- **Skala**: default `STATUS_CARD_SCALE = 1.5` (1365×978, "sedikit lebih HD" sesuai
  permintaan, rasio tetap 910×652). Ubah konstanta tersebut atau kirim
  `renderStatusCard(data, { scale: 1 })`.
- **Trust Factor**: tetap indikator perimeter (bukan angka) seperti implementasi lama;
  warna progress `#D9F4FF` di atas track redup. Mudah diganti angka bila diinginkan:
  ganti satu baris `text(ctx, "Trust Factor", …)` menjadi
  `` `Trust Factor ${Math.round(trust * 100)}%` ``.
- **Banner** memakai `background` user bila ada, jika tidak memakai avatar (agar panel atas
  tidak kosong), dan jika keduanya tidak ada memakai banner prosedural bergaya referensi.
  Matikan fallback avatar dengan `renderStatusCard(data, { useAvatarAsBanner: false })`.
- **Compat**: `app/utils/statuscard.js` lama disimpan di `docs/statuscard.old.js` untuk
  rollback cepat (tinggal timpa balik).


---

# Revisi 3 — fix `.setav` / `.setbg` + background blur

## Kenapa `.setav` / `.setbg` tidak jalan

Dua bug terpisah:

1. **Hosting gambar mati.** `app/utils/upload.js` mengirim multipart ke
   `https://athars.space/upload.php`. Saat diuji, host itu membalas **HTTP 522**
   (Cloudflare: origin timeout) untuk semua request, jadi upload selalu gagal dan
   user hanya melihat "Failed to upload the image".
2. **Deteksi gambar rapuh.** Handler lama hanya melihat `c.quotedMessage.imageMessage`
   dan `c.type === "imageMessage"`, sehingga gambar yang dikirim sebagai *document*,
   *view-once*, atau foto ber-caption dianggap "tidak ada gambar". `downloadQuoted()`
   juga dipanggil tanpa `"buffer"`, padahal helper `ctx.download*` butuh argumen output
   eksplisit.

## Perbaikan

`app/utils/upload.js`
- Endpoint baru: **`https://cdn.zass.in/upload`** (bisa dioverride lewat env
  `UPLOAD_ENDPOINT`). API-nya: multipart field `file` → JSON
  `{ success, url, fileName, fileId, size }`. Parser menerima JSON **atau** teks URL
  biasa, dan menolak respons tanpa URL valid.
- `normalizeImage(buffer, mimetype)` baru: decode gambar, batasi sisi terpanjang ke
  **1280 px**, encode ulang JPEG q0.92 (base putih supaya PNG transparan tidak hitam).
  GIF dibiarkan apa adanya. Gagal decode → buffer asli dipakai (tidak pernah throw).
  Efeknya: `user.json` tidak menyimpan gambar 2–4 MB dan render berikutnya jauh lebih
  cepat.
- Timeout request 60 s (`AbortSignal.timeout`).

`modules/user/settings.js` (`.setav` / `.setbg`)
- Menerima gambar dari: pesan itu sendiri (caption/`imageMessage`), **atau** pesan yang
  di-reply, **atau** gambar yang dikirim sebagai **document** (`image/*`),
  **view-once** (`viewOnceMessage` / `viewOnceMessageV2`), dan
  `documentWithCaptionMessage`.
- `download()` / `downloadQuoted("buffer")` dipanggil dengan output eksplisit.
- Buffer divalidasi dengan `loadImage()` sebelum upload → file rusak dibalas pesan jelas,
  bukan error 500.
- Pesan sukses sekarang menyertakan URL hasil upload, dan pesan gagal menyertakan
  alasan aslinya.

Hasil uji upload nyata (4 kasus, semua `GET` balik `200`):

| Input | Sebelum normalisasi | Sesudah | Hasil |
| --- | --- | --- | --- |
| JPEG 3200×2400 | 46 KB | 8 KB (1280 px) | `cdn.zass.in/c7Mz3u8J88.jpg` |
| PNG 910×652 | 43 KB | 1,3 KB (JPEG) | `cdn.zass.in/m0ULSv5a5x.jpg` |
| JPEG kecil | 63 KB | 63 KB (tidak diubah) | `cdn.zass.in/WmODuYuoqp.jpg` |
| GIF | 35 B | 35 B (passthrough) | `cdn.zass.in/RpQcZa85sa.gif` |

Buffer kosong ditolak (`Empty image buffer.`).

## Background status = wallpaper user yang di-blur

Sebelumnya backdrop hanya mengambil *warna* wallpaper (gambar digambar dengan
`globalAlpha 0.55` + `blur(24px)` lalu ditimpa tint pekat 40%), sehingga hasilnya terlihat
seperti gradient warna saja.

Sekarang (`paintBackdrop`):
1. Wallpaper digambar **full-bleed** (`-60,-60 → W+120,H+120`, jadi tepi blur tidak
   memperlihatkan garis) dengan **`blur(28px)`**.
2. Diberi wash warna tipis (alpha **0.16**) hanya untuk menyatukan hue.
3. Ditambah shade datar bila wallpaper terang (α sampai 0.56) + shading bawah α0.16.

Hasilnya bodi card benar-benar terlihat sebagai wallpaper user yang out-of-focus, bukan
gradient. Diuji dengan wallpaper Rimuru (biru-violet), pink, hijau, krem, dan merah gelap —
semua tetap terbaca, termasuk teks putih di wallpaper terang.

Pipeline penuh juga diuji: upload → URL CDN → `renderStatusCard` membaca URL tersebut →
PNG; serta kasus `background: null` (fallback prosedural) — keduanya sukses.


---

# Revisi 4 — thumbnail gambar kosong

## Penyebab

Thumbnail (`jpegThumbnail`) pesan gambar **tidak pernah dibuat**. Di Baileys 7.x
(`lib/Utils/messages.js`), thumbnail hanya dihitung kalau `jpegThumbnail` belum ada:

```js
const requiresThumbnailComputation =
  (mediaType === 'image' || mediaType === 'video') &&
  typeof uploadData['jpegThumbnail'] === 'undefined';
```

lalu `generateThumbnail()` → `extractImageThumb()` yang isinya:

```js
const lib = await getImageProcessingLibrary();
if ('sharp' in lib) { ... }
else if ('jimp' in lib) { ... }
else { throw new Boom('No image processing library available'); }
```

Proyek ini **tidak memasang sharp maupun jimp** (sharp hanya `require` opsional di
`builder.js`), jadi:

1. `extractImageThumb()` melempar error,
2. error itu ditelan oleh `catch { logger?.warn('failed to obtain extra info') }`,
3. pesan tetap terkirim **tanpa** `jpegThumbnail` → di WhatsApp preview-nya kosong/blur
   sampai gambar penuh selesai diunduh.

Efek sampingnya: `uploadData.width/height` juga tidak terisi (diisi di blok yang sama).

## Perbaikan

File baru **`app/utils/thumbnail.js`**:

- `generateThumbnail(input, { width })` — pakai `@napi-rs/canvas` (dependency wajib,
  bukan opsional). Input: `Buffer`, `Uint8Array`, URL string, atau `{ url }`.
  - Rasio dipertahankan, sisi terlebar default **200 px**, tinggi maksimum 320 px,
    sumber kecil **tidak** di-upscale.
  - Dasar putih sebelum menggambar → PNG transparan tidak jadi hitam di JPEG.
  - Output **selalu JPEG valid** (FF D8 FF) dan **≤ 28 KB**; kalau kebesaran, kualitas
    diturunkan lalu ukuran diperkecil (maks 5 percobaan).
  - Gagal decode / buffer kosong / URL mati → `null` (tidak pernah throw).
- `attachThumbnail(content)` — dipanggil sekali di `Handler.sendMessage()`
  (`app/handler.js`), tepat sebelum `sock.sendMessage`. Ia:
  - hanya bekerja untuk `content.image` / `content.video`,
  - **menghormati** `jpegThumbnail` yang sudah diisi pemanggil,
  - menyimpan `jpegThumbnail` sebagai **base64 string** (persis format yang dipakai
    Baileys sendiri, `thumbnail.toString('base64')`),
  - mengisi `content.width` / `content.height` bila kosong (karena blok Baileys yang
    biasanya mengisi ikut terlewati),
  - tidak menyentuh pesan teks dan tidak melempar error (dibungkus try/catch di handler).

Karena Baileys melewati pembuatan thumbnail bila `jpegThumbnail` sudah ada, thumbnail
kita dipakai apa adanya.

`app/utils/builder.js`: dua tempat (`Button.toCard()` dan `AIRich.toExternalAdReply()`)
sebelumnya **hanya** membuat thumbnail kalau `sharp` ada → kartu interaktif & rich reply
juga tanpa gambar. Sekarang fallback ke `generateThumbnail()` (300 px) bila sharp tidak
terpasang. Diff kedua file sengaja minimal (11 dan 27 baris), bukan reformat seluruh file.

## Uji — `node scripts/test-thumbnail.mjs`

| Kasus | Hasil |
| --- | --- |
| PNG status card 1365×978 | 200×143, 1.0 KB, JPEG valid |
| JPEG potret 735×441 | 200×120, 1.1 KB |
| JPEG 640×640 | 200×200, 1.3 KB |
| PNG transparan 600×600 | 200×200 — area transparan jadi **putih**, subjek tetap gelap |
| PNG kecil 40×24 | 40×24 (tidak di-upscale) |
| Panorama 2400×300 | 200×25 |
| Buffer sampah / kosong | `null`, tanpa exception |
| `attachThumbnail({image})` | `jpegThumbnail` base64 JPEG, `width/height` terisi |
| thumbnail yang sudah ada | tidak ditimpa |
| pesan teks | tidak berubah sama sekali |
| `{ url }` sebagai sumber | didukung (735×441) |
| URL mati | tidak throw, field tidak ditambahkan |

Semua **ALL PASS** (exit code 0, bisa dipakai di CI).

Catatan: thumbnail **video** tetap belum dibuat karena butuh ffmpeg — mesin uji ini tidak
punya binary ffmpeg sehingga tidak bisa saya verifikasi. Kalau mau preview video juga,
cara termudah: `npm i sharp` (Baileys langsung memakainya untuk gambar **dan** video), atau
tambahkan ekstraksi frame via `fluent-ffmpeg` di host yang punya ffmpeg.


---

# Revisi 5 — thumbnail kualitas penuh + `.ping` canvas dashboard

## 1. Thumbnail tidak lagi diturunkan resolusinya

Revisi 4 memakai `width: 200` (meniru contoh teman). Di HP, WhatsApp **membesarkan**
thumbnail memenuhi bubble, jadi 200 px terlihat blok-blok ("glitch"). Sekarang:

| Parameter | Sebelum | Sekarang |
| --- | --- | --- |
| Lebar default | 200 px | **720 px** |
| Batas tinggi | 320 px | **1280 px** |
| Kualitas JPEG | 0.82 | **0.90** |
| Batas ukuran | 28 KB | **96 KB** |

Sumber yang lebih kecil dari batas **tidak** diperkecil lagi (`scale <= 1`). Kalau hasil
masih > 96 KB, kualitas diturunkan bertahap lalu ukuran, maksimal 5 percobaan.
Untuk kartu status 1365×978 hasilnya ~4 KB (720×516) — jauh lebih halus, ukuran pesan
tetap kecil. Semua kasus di `scripts/test-thumbnail.mjs` **ALL PASS**.

## 2. `.ping` sekarang canvas dashboard

File baru **`app/utils/pingcard.js`** — mengikuti komposisi `chart_refrence.jpg`:

- latar gradasi blur (5 blob radial + `ctx.filter = blur(...)`, tanpa `sharp`),
- header: glyph chart, judul tebal, subtitle huruf berjarak, garis rambut ke kanan,
- chart: frame tipis, grid putus-putus + label sumbu Y bulat (`niceStep` → 0/250/500 ms),
  garis rata-rata (AVG) putus-putus, area gradasi, titik + halo di titik terakhir,
  badge **H**/**L** bergaya tag hitam yang otomatis pindah sisi kalau mentok frame,
  label sumbu X menempel tepi frame,
- 5 kartu metrik (UPTIME, MEMORY, CPU, RUNTIME, MESSAGES) dengan accent bar,
- footer: nilai besar, delta berwarna semantik, meta `N pts • jam – jam`, pill status,
  "Updated HH:MM:SS".

Semua teks memakai `fitText()` (turun font-size → ellipsis) sehingga tidak pernah
terpotong; sudah diuji dengan judul 38 karakter dan angka `9,999,999,999`.

**Data di `.ping` benar-benar diukur**, tidak ada hiasan:

| Metrik | Sumber |
| --- | --- |
| API | `Date.now() − c.timestamp` (round-trip pesan masuk) |
| DB | satu `keys()` pada `msgStore` (di-`performance.now()`) |
| Render | durasi `renderPingCard()` |
| Respon | durasi `sendMessage` kartu |
| Uptime | `process.uptime()` |
| Memory | `process.memoryUsage()` (rss + heap) |
| CPU | `loadavg()[0] / jumlah core` |
| Runtime | versi Node, arch, pid |
| Messages | jumlah pesan tersimpan di `msgStore` |
| Chart | 6 latensi API terakhir (`HISTORY`, in-memory, tanpa ubah skema DB) |

Kalau riwayat masih < 2 titik, chart memplot komponen terukur (API, DB) dengan label
komponen — kartu tidak pernah kosong. Balasan teks lama (**Latensi** + **Respon**)
tetap ada, sekarang ditambah Database, Render, CPU, RAM, Uptime, Pesan, dan total waktu.

## 3. Uji

- `node scripts/preview-ping-card.mjs` → 7 kasus: `fast`, `slow`, `warn`, `single`,
  `six`, `empty`, `longTitle`. Semua dirender dan **diperiksa secara visual**;
  ditemukan & diperbaiki: delta menabrak meta, label sumbu `13333 ms`, judul menyentuh
  garis, badge H/L kembar pada 1 titik, badge menutupi titik terakhir, grid 3 ms.
- `node scripts/test-ping-command.mjs` → menjalankan `exec` asli 3× dengan konteks tiruan:
  3 kartu PNG terkirim (≈2,1 MB), 3 balasan teks lengkap, grafik riwayat terisi
  (`2 pts • 13:10:11 – 13:10:14`). **ALL PASS**.
- `node scripts/test-thumbnail.mjs` → **ALL PASS** (720 px, bukan 200 px).
- Biome check pada semua file baru: 0 error.

Catatan: `test-ping-command.mjs` butuh Node >= 22 karena proyek memakai `node:sqlite`.


---

# Revisi 6 — `.ping` disusun ulang jadi panel statistik (bukan chart)

Masukan: **tipografi & penyusunan kurang pas, highlight tidak boleh berbentuk chart,
tema sudah benar.** Tema dipertahankan 100%, tata letaknya dirombak mengikuti
`1765519066345.jpg`.

## Yang dibuang
- Chart garis, area gradasi, grid, badge H/L, garis AVG, sumbu Y/X.
- Angka besar di footer ("142 ms") sebagai highlight.
- Pill status + "Updated …" di footer, meta `N pts • jam – jam`.

## Yang dipakai sekarang (persis pola referensi)
- **Header**: glyph list, `Statistics` + subtitle kecil, status (`Online` / `Degraded`)
  di kanan atas, timestamp `21/10/2026, 13:10:14 GMT+7` di bawahnya.
- **Tiga kolom panel** berbingkai translucent, tiap data satu baris
  **label → nilai** (nilai rata kanan supaya digit lurus), hairline pemisah, dan band
  terang tipis pada baris ganjil.
- **Kolom 1** proses: Uptime, Memory RSS, Heap, Node | Core CPU, Load 1m, Platform.
- **Kolom 2** timing: Latensi API, Respon, Database, Render | Pesan Tersimpan, Puncak
  API, Jumlah Sampel, Perintah.
- **Kolom 3** bar pemakaian (CPU / Memori / Heap) + kotak catatan "Sampel Terakhir".
- Header dan kartu tidak lagi memakai `trackedText` — tipografi sekarang konsisten
  Lato Bold/Black seperti referensi.

## Kanvas
16:9 landscape **1366×768** (referensi 683×384 = 2×), dirender 1.5× → 2049×1152.

## Perbaikan yang ditemukan saat pengujian
1. **Bug nyata**: kolom "Respon" menampilkan `-1792588654254 ms` — `performance.now()`
   dikurangi `Date.now()`. Diperbaiki dengan satu basis waktu (`perfStart`).
2. **Bar memori** sebelumnya rasio karangan (`rss/(rss+external)`); sekarang RSS
   sebagai persentase RAM asli (`totalmem()`), jadi angkanya jujur.
3. **Panel melar berlebihan**: kolom dengan 2 baris jadi tinggi 250px. Pertumbuhan per
   baris sekarang dibatasi (`MAX_ROW_GROWTH = 24`), dan blok tidak dipaksa penuh kalau
   kontennya sedikit (`minimal` case).
4. **Catatan terpotong keluar panel**: URL panjang menembus bingkai. `wrapText` sekarang
   memotong per karakter untuk kata yang lebih lebar dari kotak, dan menandai
   pemotongan dengan `…`.
5. **Render 2× mahal** (≈1,2 s/pass karena blur): backdrop di-cache ke offscreen canvas,
   sekarang ≈300 ms untuk dua pass.

## Uji
- `node scripts/preview-ping-card.mjs` → 5 kasus (`normal`, `degraded`, `longValues`,
  `minimal`, `longTitle`) — semua dirender dan **diperiksa visual**, termasuk nama
  panjang, nilai 12 digit, bar 100%, catatan panjang.
- `node scripts/test-ping-command.mjs` → `exec` asli 3× dengan konteks tiruan:
  3 kartu PNG terkirim + 3 balasan teks lengkap. **ALL PASS**.
- `node scripts/test-thumbnail.mjs` → **ALL PASS**; `preview-status-card.mjs` → normal.
- Biome: 0 error pada semua file yang diubah.


---

# Revisi 7 — RIMU THEME, `.ping` vs `.dash`, tanpa caption, speedtest canvas

## 1. Theme disatukan: `app/utils/rimutheme.js`
Semua warna, font, backdrop, glyph, dan primitif (`glassPanel`, `fitText`, `wrapText`,
`trackedText`, `shadowedText`, `toneOfMs/Pct`, `createCardContext`) pindah ke satu file.
`pingcard.js` dan `dashcard.js` sekarang mengimpornya — tidak ada lagi duplikat palet.
Dokumentasi gaya: **`docs/RIMUTHEME.md`** (nama theme: **rimutheme**).

## 2. Dua fitur berbeda
| Perintah | Renderer | Layout |
| --- | --- | --- |
| `.ping` | `app/utils/pingcard.js` | **chart** garis latensi (kembali seperti contoh gambar), 5 kartu metrik, nilai besar + delta + pill |
| `.z` `.dash` `.dashboard` `.ru` | `app/utils/dashcard.js` | **panel statistik 3 kolom** (label → nilai) |
| `.speedtest` `.speed` | `app/utils/speedtestcard.js` | 2 tile besar unduh/unggah + 3 panel detail |

Modul: `modules/std/ping.js`, `modules/std/dash.js` (baru), `modules/net/speedtest.js`.

## 3. Tanpa caption, tanpa pesan susulan
`.ping` dan `.dash` mengirim **satu gambar tanpa caption** lalu berhenti — tidak ada teks
sesudahnya. `speedtest` tetap mengirim notice "dimulai…" **sebelum** pengukuran (karena
butuh beberapa detik), lalu kartu tanpa caption; tidak ada pesan penutup.

## 4. Speedtest diperbaiki
Dulu: `speedtest-cli --json` → gagal total kalau binary tidak ada.
Sekarang `app/utils/speedtest.js` mencoba berurutan:
1. Ookla `speedtest --format=json`
2. Python `speedtest-cli --json`
3. **built-in**: Cloudflare `__down` / `__up` lewat `fetch` (tanpa binary)

Built-in: 5 probe kecil untuk ping (median) + jitter (median delta), unduh 10 MB,
unggah 8 MB dengan **warm-up 256 KB** lebih dulu (tanpa warm-up angka upload terlalu
rendah karena DNS+TLS ikut terhitung). Info koneksi: Cloudflare `/meta` (sering 403)
→ fallback `ipinfo.io`. IP di kartu **di-mask** (`103.28.•••.•••`).
Hasil uji nyata di sandbox: 441,93 Mbps ↓ / 356,27 Mbps ↑ / 61 ms.

## 5. Uji
- `node scripts/preview-canvas-cards.mjs` → 7 gambar (`ping-fast/slow/history`,
  `dash-normal/long`, `speed-normal/slow`) — semua diperiksa visual.
- `node scripts/test-canvas-commands.mjs` (**baru**, butuh Node ≥ 22) → menjalankan `exec`
  asli `.ping`, `.dash`, `.speedtest` dengan konteks tiruan dan memeriksa kontrak:
  tepat 1 gambar, PNG valid, **caption tidak ada**, payload gambar hanya `image`,
  tidak ada teks susulan, ketiga kartu berbeda, alias `.dash` lengkap. **ALL PASS**.
- Biome: 0 error pada 10 file yang diubah/dibuat.

---

# Revisi 8 — leveling, trust factor, ekonomi

Revisi ini bukan soal tampilan: aturan mainnya yang diubah. Semua angka di bawah
berasal dari satu tempat supaya handler, `.stats`, `.dash` dan `.rein` tidak bisa
saling bertentangan.

## 1. Leveling seperti game, bukan gaji tetap

Dulu: tiap pesan menambah `stats.activity`; tiap **10** pesan dapat **0,01¥ + 1 EXP**
dengan jumlah yang selalu sama. Bisa ditebak, jadi tidak seru.

Sekarang — `app/utils/leveling.js` + `app/utils/progression.js`:

| hal | aturan |
|---|---|
| drop | 1 roll per **10 pesan** yang benar-benar dihitung sebagai chat |
| yen | roll berbobot: 0,005–0,01 (55), 0,01–0,02 (30), 0,02–0,05 (12), 0,05–0,08 (2,8), 0,08–0,20 (0,2) |
| exp | roll berbobot: 8–14 (46), 14–22 (32), 22–30 (16), 30–40 (6) |
| rata-rata | ≈ 0,015¥ dan ≈ 17 exp per drop → **sengaja tidak pasti** |
| kurva level | `100·L^1,8 + 50·L` → 150 di L1, ~2,1k di L5, ~23k di L20, ~403k di L100 |
| cap | level **100**, exp berhenti ditambah setelahnya |

Efeknya: level 5 tercapai dalam beberapa hari chat normal, level 50 proyek jangka
panjang, dan **tidak bisa ditamatkan dalam sehari** — persis yang diminta.

Notifikasi naik level memakai nama dari status card:

```
Congratulations ***<nickname>*** level <N>!
```

## 2. Yang tidak dihitung sebagai chat

`NON_CHAT_TYPES` di `leveling.js` menyaring: sticker, semua varian poll (creation,
update, snapshot), reaction, protocol, button/list/interactive response, album,
ptv, edited, keep-in-chat. Sticker dan pilihan polling **tidak menambah exp, yen,
maupun trust** — jadi tidak bisa dipakai farming.

Selain itu `progression.js` juga mengabaikan teks yang **sama persis dalam 30 detik**
(anti copy-paste) dan tidak memberi reward untuk pesan yang masuk saat burst spam.

## 3. Trust factor

`app/utils/trust.js`:

- mulai **80**, skala drop: 100% di ≥80, 85% di ≥60, 60% di ≥40, **0** di bawah 40.
- naik **+0,08** per pesan yang benar-benar chat (maks 100).
- **≥5 pesan dalam 1 detik** = burst → pesan kelebihannya tidak dapat reward dan
  trust dipotong **−6** (sekali per burst, bukan per pesan).
- **di bawah 40** → hanya `.daily` (dan perintah sistem seperti `.ping`) yang bisa
  dipakai. Gacha, `.status`, `.rein`, `.pay`, dan fitur lain diblokir dengan pesan
  yang menyebut trust sekarang. Owner/admin tidak pernah kena gate.

## 4. Reinkarnasi

`.rein` sekarang: **minimal level 5**, biaya **2¥** (dipotong walau hasil roll jelek),
level & exp direset ke 1/0, counter `reincarnations` naik. Luck =
`(level − 5) + 0,5 × reincarnations`; makin tinggi luck, bobot race langka
(Demon/Angel/Demigod) dikali naik dan race umum ditekan. Balasan menampilkan
peluang race yang didapat.

## 5. `.whois` dan `.pay` diperbaiki

- `.whois` dulu crash `...toLowerCase is not a function` karena `minimist` mengubah
  argumen angka (`2`) menjadi number di `argv._`. Sekarang argumen dibaca sebagai
  string lewat `app/utils/resolve.js`, dan target bisa dicari dengan **#ID, vtag,
  nomor WhatsApp, mention, atau reply**.
- `.pay <id> <jumlah>`: target juga bisa #ID/vtag/nomor, pajak **flat 15,5%**
  (dulu progresif 7–16%), minimal 1¥, tidak bisa transfer ke diri sendiri.
  100¥ → penerima dapat 84,50¥.

## 6. Tanpa emoji

Seluruh output bot dibersihkan dari emoji (±547 karakter di 45 file). Yang
dipertahankan hanya tipografi: panah `→`, kotak `─ │ ┌ ┐`, blok `█ ░ ▓`, `·`, `★`.
Reaction helper yang isinya cuma emoji (`safeReact` di `modules/wa/rcm.js` dan
`modules/down/amr.js`) dihapus, bukan diganti string kosong. `.status` kini
mengirim **canvas saja tanpa caption**.

## 7. Uji

- `node scripts/test-progression.mjs` — kurva level, cap 100, 4000 roll drop
  (rata-rata 0,015¥ / 17,5 exp), filter tipe pesan, drop hanya di kelipatan 10,
  anti duplikat, burst −6 trust, pemulihan trust, gate 40, luck `.rein`.
  **ALL PASS** (43 pemeriksaan).
- `node scripts/test-commands-lite.mjs` — `exec` asli `.whois` (angka, spasi, vtag,
  nomor), `.status` (canvas, **caption tidak ada**), `.pay` (pajak 15,5%, reply
  target, saldo kurang, ID tidak ada, transfer ke diri sendiri), `.rein`
  (level <5, uang kurang, reset level/exp, 2¥ terpotong). **ALL PASS** (34 pemeriksaan).
- Smoke test impor: 122 file `app/` + `modules/` diimpor satu per satu → tidak ada
  error sintaks/simbol yang tersisa dari pembersihan emoji.
- Biome: **0 error, 0 warning** pada 12 file yang diubah/dibuat.

---

# Revisi 9 — control panel `.c`, registrasi grup, suspend

## 1. `.c` — satu pintu untuk owner & moderator

`.c` disembunyikan dari menu (`.menu` dan `.help` menyaring semua command yang butuh
role moderator ke atas, jadi `role+`, `role-`, `defender` dan `.c` tidak pernah
muncul). Penemuan fitur lewat **`.c list`**, yang hanya mencetak sub-command sesuai
role pemanggil.

| Kapabilitas | Moderator | Admin | Owner |
|---|:--:|:--:|:--:|
| `.c ban` / `.c unban` | ya | ya | ya |
| `.c add trust` / `.c set trust` | ya | ya | ya |
| `.c regis` / `.c unreg` | ya | ya | ya |
| `.c add yen` / `.c set yen` | **tidak** | ya | ya |
| `.c add exp` / `.c set exp` | **tidak** | ya | ya |
| `.c set level` | **tidak** | ya | ya |
| `.c promote` / `.c demote` | **tidak** | ya | ya |
| `.c db user/group count·reset` | **tidak** | ya | ya |

User biasa yang mengetik `.c` (atau command admin lain) mendapat
`You do not have permission to use this command.` Aturan izin ada di satu tabel:
`app/utils/moderation.js` (`CAPS`, `MODERATOR_CAPS`, `can()`, `roleOf()`). Admin
diperlakukan sama dengan owner (full access).

### Tambah vs set

- `add` = menambah: yen 2 lalu `.c add yen 2 10` → **12**
- `set` = menimpa: yen 2 lalu `.c set yen 2 10` → **10** (tetap 10 walau diulang)

Itu yang dipakai untuk menghukum: `.c set yen 2 0`, `.c set level 2 1`,
`.c set exp 2 0`.

### Format

```
.c list                        .c ban   <id> <waktu> [alasan]
.c add yen  <id> <jumlah>      .c unban <id>
.c set yen  <id> <jumlah>      .c regis | .c regist | .c register
.c add exp  <id> <jumlah>      .c unreg
.c set exp  <id> <jumlah>      .c promote <id> [moderator|admin]
.c set level <id> <level>      .c demote  <id>
.c add trust <id> <jumlah>     .c db user  count|reset
.c set trust <id> <persen>     .c db group count|reset
```

Target menerima `#id`, vtag, nomor WhatsApp, @tag, atau reply pesan — semuanya
lewat `app/utils/resolve.js` yang sama dengan `.whois`/`.pay`. Jumlah menerima
`10`, `1.5`, `2k`, `1m`. Waktu ban: `30m`, `12h`, `7d`, `2w`, `perm`.

`.c db user reset` dan `.c db group reset` **selalu** minta konfirmasi
(`.c yes` / `.c no`, berlaku 90 detik) sebelum menyentuh database.

## 2. Suspend (ban)

`user.banned`, `bannedAt`, `bannedUntil`, `banReason`. Ban berwaktu dicabut
otomatis pada pesan berikutnya setelah waktunya habis.

Selama suspend:
- hanya `.status` yang bisa dipakai, semua command lain dijawab dengan sisa waktu,
- tidak dapat reward apa pun (chat, drop, level),
- kartu `.status` **berbeda**: seluruh kartu dijadikan abu-abu (luminance, tanpa
  glow) lalu diberi band gelap di tengah dengan teks **SUSPENDED** dan sisa waktu
  (`SISA 6 HARI`) atau `SUSPEND PERMANEN` untuk ban permanen.

Ban/unban hanya bisa lewat `.c ban` / `.c unban` (owner, admin, moderator).

## 3. Registrasi grup

Grup baru yang dimasukkan ke bot **tidak** langsung dilayani. Aturannya:

- grup harus di-`.c regis` (alias `.c regist`, `.c register`) oleh owner atau
  moderator di grup tersebut (bisa juga `.c regis <jid grup>`),
- selama belum terdaftar: bot **diam** total (tidak membalas command apa pun,
  termasuk `.status`), tidak ada reward yen/exp/trust, dan **tidak ada user dari
  grup itu yang masuk database**,
- `.c` tetap lolos agar grup punya cara untuk mendaftar,
- chat pribadi (DM) tidak butuh registrasi.

Data grup disimpan di `chat.json` (`registered`, `registeredAt`, `registeredBy`),
dikelola `ChatManager` (`isRegistered`, `registerChat`, `unregisterChat`,
`registeredChats`, `peekChat` — `peekChat` ada supaya pengecekan tidak menulis
baris baru untuk grup yang cuma lewat).

## 4. Database hanya bertambah saat memakai command

Dulu setiap pesan bisa membuat/menulis baris user. Sekarang:

- `processChatEvent()` memakai `getUser()` **tanpa** autoRegister dan berhenti
  kalau `hasUser()` false → chat biasa tidak pernah membuat baris,
- listener statistik (`modules/std/stats.js`) juga berhenti kalau user belum ada,
- baris baru hanya dibuat saat command benar-benar dipakai (`.daily`, `.status`,
  `.rein`, …) atau saat staff menargetkan user lewat `.c`,
- nomor bot sendiri tidak pernah disimpan: `UserManager.setBotJid()` dipanggil
  saat socket siap / context pertama, dan `getUser(jid, true)` / `updateUser()`
  menolak menulis jid bot.

Id user (`#1`, `#2`, …) tetap mengikuti urutan kunci di store, jadi reset database
akan mengubah penomoran — sesuai permintaanmu untuk reset dulu sebelum dipakai.

## 5. Uji

Semua lulus (dijalankan di sandbox tanpa dependency tambahan, `node:sqlite` dan
`baileys` di-shim lewat loader hanya untuk pengujian):

| Skrip | Isi | Hasil |
|---|---|---|
| `scripts/test-access.mjs` | gerbang suspend (aktif/kadaluarsa/permanen), pengecualian `.status`, grup belum terdaftar, `.c` lolos, DM bebas | **ALL PASS** (21) |
| `scripts/test-moderation.mjs` | matriks kapabilitas, `.c list` per role, ban/unban, add vs set (yen/exp/level/trust), promote/demote, regis/unreg, `.c db` + konfirmasi, pertumbuhan database, menu tersaring, kartu SUSPENDED | **ALL PASS** (95) |
| `scripts/test-progression.mjs` | leveling & trust (regresi revisi 8) | **ALL PASS** |
| `scripts/test-commands-lite.mjs` | `.whois` / `.status` / `.pay` / `.rein` (regresi revisi 8) | **ALL PASS** |

Catatan tambahan: `.status` sengaja **selalu** terbuka — baik untuk akun yang
trust-nya di bawah 40 maupun akun yang di-suspend, karena justru di kartu itu
status suspend terlihat. Yang dikunci adalah fitur yang bisa menghasilkan
reward/gacha.

---

# Revisi 10 — `.report <link grup>` (experimental)

**Melaporkan grup langsung ke WhatsApp**, bukan mencatatnya di database bot.

Alur:

1. link undangan dibaca (`chat.whatsapp.com/<kode>`, `/invite/<kode>`, atau kode saja),
2. bot **masuk** ke grup (`groupAcceptInvite`),
3. bot mengirim **stanza report** yang dipakai client resmi untuk grup
   (`GroupSpamReportRpc`, namespace SMAX `spam`), lalu
4. bot **keluar** lagi (sama seperti tombol "report + leave" di aplikasi),
5. balasan menulis hasilnya apa adanya.

```
.report https://chat.whatsapp.com/ABCdef123456
.report <link> stay      bot tetap di grup (tidak keluar)
.report <link> invite    sekalian aktifkan invite-link & edit group info
```

## Stanza yang dikirim

```
<iq type="set" id="n<hex>" to="s.whatsapp.net" xmlns="spam">
  <spam_list jid="<groupJid>" subject="<nama grup>" spam_flow="group_info_report"/>
</iq>
```

Bentuk ini diambil dari reverse-engineering client WhatsApp 2.26.41.6
(`app/utils/report.js` menyusunnya di `buildGroupReportNode`):

| Bagian | Keterangan |
|---|---|
| `xmlns="spam"` + `spam_list` | jalur laporan spam resmi client |
| `jid` | grup yang dilaporkan |
| `subject` | nama grup (boleh string kosong) |
| `spam_flow` | entry point; `group_info_report` = dari layar info grup |
| `source` | jid yang **menambahkan** pelapor ke grup (opsional, tidak dipakai karena bot tidak punya data itu) |
| `wi_trace_id` | telemetri opsional 24 karakter, tidak dikirim |
| `<message>` | 0..210 item isi pesan; **tidak dipakai**, karena butuh *reporting token* per pesan yang hanya disimpan client. Laporan di sini tentang **grupnya**, bukan isi pesan |

Kalau WhatsApp menjawab `<iq type="error">`, Baileys menolak promise-nya dan
balasan bot menulis **GAGAL + alasan aslinya** (`not-authorized`, timeout, dll).
Report ID hanya ditampilkan kalau server memang mengirimkannya.

## Pengaman

- kuota **3 laporan/jam** per akun (owner/admin/moderator bebas),
- link divalidasi dulu; link asing ditolak tanpa menyentuh WhatsApp,
- kalau join gagal (`invite-revoked` dll), **tidak ada** stanza report yang dikirim,
- kalau bot sudah ada di grup, tidak join ulang,
- grup yang ditinggal **tidak** di-set `registered` — bot bukan anggota, jadi tidak
  ikut melayani grup itu; hanya tercatat sebagai `reported` untuk arsip owner,
- owner dapat satu notifikasi untuk setiap laporan dari user biasa.

## Uji

`node scripts/test-report.mjs` → **ALL PASS** (88 pemeriksaan): 7 bentuk link,
susunan stanza (namespace `spam`, `to`, `type`, `spam_list`, `jid`, `subject`,
`spam_flow`, tanpa payload pesan), urutan join → report → leave, opsi `stay` dan
`invite`, penolakan WhatsApp, join gagal, socket tanpa `query()`, kuota, dan
pengecualian staff.

Catatan: sandbox tidak punya `baileys` / `node:sqlite`, jadi skrip dijalankan
dengan loader shim di luar project (`/home/user/shim/loader.mjs`, tidak ikut zip).

---

# v20 — perbaikan bug (2026-10-24)

Delapan laporan masuk sekaligus; semuanya diperbaiki di kode nyata dan ditutup dengan tes.

| # | Laporan | Akar masalah | Perbaikan |
| --- | --- | --- | --- |
| 1 | `.c regis` tidak bisa dipakai di grup | `chatManager` belum tentu siap, jid tidak divalidasi, hasil `registerChat` tidak dicek | `modules/std/control.js`: guard `registerChat`, regex `@g.us`, contoh jid, verifikasi `isRegistered` → teks `GRUP TERDAFTAR` / `GRUP GAGAL DIDAFTARKAN` |
| 2 | Owner kena gate "grup belum terdaftar" | `roleOf`/`isOwner` membandingkan jid apa adanya; di grup WhatsApp mengirim **LID**, bukan nomor | `app/utils/identity.js` (baru) + `app/manager/user.js`: owner dinormalkan ke `@s.whatsapp.net`, `linkIdentity(LID, PN)` menyatukan baris, `rowKeyForLid`, `canonicalJid` di semua lookup |
| 3 | Owner tidak bisa akses di grup baru walau `config.js` benar | sama seperti #2: `config.owners` berisi nomor, socket memberi LID | `linkIdentity` dipanggil dari `app/context.js` saat metadata grup/socket memberi pasangan LID↔PN; `LIDToPN`/`PNToLID` tidak lagi melempar |
| 4 | Gacha harus owner-only sementara | tidak ada flag | `config.gachaOwnerOnly` (default `true`) + `modules/gacha/arkn.js` `roles` |
| 5 | Sesi kadang bikin *internal error 500* | `JSON.parse` row sesi tanpa guard, `dbCore` gagal init mematikan alur, listener async tanpa `catch` | `app/manager/session.js` ditulis ulang (`safeParse`, row rusak dihapus, `pruneExpired`), `app/database/core.js` non-fatal + query berguard, guard `unhandledRejection`/`uncaughtException` di `index.js`, `try` di listener `CONNECTION_UPDATE` |
| 6 | `.whois` menampilkan ID orang lain | id = posisi jid di storage (bergeser saat ada yang dihapus); reply `@lid` tidak dipetakan; token 9 digit dianggap index | id stabil disimpan di row (`stableId`/`jidById`), reply memakai `participantJid` yang sudah dipetakan, token ≥7 digit = nomor (prefix hanya bila nomor ≥11 digit), nomor tak dikenal dijawab apa adanya |
| 7 | Info link saat `setav`/`setbg` | membocorkan URL CDN | balasan cukup `Your avatar has been updated.` |

## Multi owner

`config.owners` menerima berapa pun nomor:

```js
owners: [
  "6285279522326", // owner 1
  "088388888881",  // owner 2 — ditulis seperti di HP, dinormalkan otomatis
],
```

`app/utils/identity.js` → `phoneDigits()` mengubah semua bentuk (`0883…`, `+62 883…`,
`0883 8888 8881`, `62883…`) menjadi satu jid kanonik `6288388888881@s.whatsapp.net`,
dan `canonicalOwner()`/`ownerMatch()` memakainya untuk **semua** pengecekan owner —
termasuk saat WhatsApp mengirim LID di dalam grup. Jadi:

- semua owner setara: `.c`, `.arkn`, dan perintah owner-only lain terbuka untuk semuanya,
- notifikasi `.report` dikirim ke **setiap** owner,
- `addOwners()` saat runtime memakai normalisasi yang sama (tidak ada duplikat),
- nomor bot sendiri ikut jadi owner kalau belum ada di daftar.

Tambahan pengaman: `.clsesi` tidak lagi menghapus state Signal yang sedang dipakai
(dry run secara default, `force` + konfirmasi `yes`, `creds.json` tidak pernah disentuh).

## Uji v20

```bash
node scripts/test-access.mjs
node scripts/test-moderation.mjs
node scripts/test-progression.mjs
node scripts/test-report.mjs
node scripts/test-commands-lite.mjs
node scripts/test-canvas-commands.mjs
node scripts/test-thumbnail.mjs
node scripts/test-owner-access.mjs   # baru: owner/LID, gate, .c regis, gacha owner-only, setav
node scripts/test-resolve.mjs        # baru: id stabil, .whois, reply/mention, nomor vs index
node scripts/test-session.mjs        # baru: session manager tahan row rusak, .clsesi aman
```
---

# v20.1 — hotfix "semua fitur gabisa" (2026-10-24)

Gejala: `.ping`, `.z` tetap jalan, tetapi `.status`, `.whois`, `.c`, `.lb`, `.setv`
dan pendaftaran user baru tidak menjawab / menjawab dengan error.

## Akar masalah

`user.json` bisa berisi satu baris rusak (`null`, string, atau array) sisa tulisan
yang terpotong. Sejak id akun disimpan di row (v20), `ensureIds()` menyentuh
**setiap** baris:

```js
data[key].id = ++max;      // TypeError: Cannot set properties of null
```

Baris itu membuat tiga jalur mati sekaligus:

| Jalur | Dipakai oleh | Akibat |
| --- | --- | --- |
| `ensureIds()` dari `stableId()` | `.status`, `.whois`, `.c <aksi>` | `userIdOf()` melempar → command gagal |
| `ensureIds()` dari `getUser(jid, true)` | setiap pengirim **baru** | user baru tak pernah terdaftar → semua command diam |
| iterasi langsung `storage.data` | `.lb`, `.setv`, `.trade` | `u.stats` / `u.vtag` pada `null` → command gagal |

`.ping` dan `.z` tidak menyentuh salah satu jalur di atas, jadi keduanya tetap hidup —
persis seperti yang dilaporkan.

## Perbaikan

- `UserManager.repair()` — membuang baris yang bukan objek dan memberi id pada baris
  yang belum punya; dipanggil saat bot start (`index.js`) dan otomatis lewat
  `ensureIds()`.
- `ensureIds()`, `stableId()`, `jidById()` — tidak pernah melempar lagi.
- `getUser()` — baris rusak dianggap "belum punya akun", bukan crash.
- `userIdOf()` — `try/catch` dengan fallback `0` (id bersifat kosmetik).
- Role yang hilang dipulihkan saat row dibaca: `roles: []` → `USER`, dan nomor yang
  ada di `config.owners` selalu mendapat `OWNER` (kasus "owner tiba-tiba tidak bisa
  `.c`" setelah daftar owner diubah atau setelah demote).
- `modules/fun/lb.js`, `modules/user/settings.js` (`.setv`), `modules/economy/trade.js`
  — pakai optional chaining saat memindai store.
- `modules/std/control.js` — `#id` pada balasan memakai `userIdOf()` (id stabil),
  bukan lagi posisi baris di store.

## Alat baru: `.diag`

`.diag` (owner-only, hidden) mencetak: jid & role & id & trust kamu, status
pendaftaran chat, jumlah akun (termasuk hitungan baris rusak), status `dbCore` dan
message store, plugin yang gagal dimuat, status trust gate, dan **6 error terakhir**
yang dicatat `Pen.Error` (ring buffer 20 entri di `app/utils/logger.js`).

Kalau ada yang aneh lagi, jalankan `.diag` dan kirim isinya — tidak perlu buka konsol.

## Uji

`node scripts/test-store-repair.mjs` → **ALL PASS** (28 pemeriksaan) dengan store yang
sengaja dirusak: `getUser`/`userIdOf`/`#id` aman, role owner dipulihkan, `repair()`
melaporkan `{removed, assigned}`, serta `.c list`, `.c add yen`, `.lb`, `.setv`,
`.diag` tetap berfungsi.
