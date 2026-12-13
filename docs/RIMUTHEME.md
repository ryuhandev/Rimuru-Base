# RIMU THEME

Theme canvas untuk bot Rimuru MD. **Satu sumber kebenaran: `app/utils/rimutheme.js`.**
Dokumen ini catatan manusianya — kalau salah satu diubah, ubah dua-duanya.

Dipakai oleh tiga kartu:

| Perintah | Renderer | Layout |
| --- | --- | --- |
| `.ping` | `app/utils/pingcard.js` | chart garis latensi + 5 kartu metrik + nilai besar |
| `.z` / `.dash` / `.dashboard` / `.ru` | `app/utils/dashcard.js` | panel statistik 3 kolom (label → nilai) |
| `.speedtest` / `.speed` | `app/utils/speedtestcard.js` | 2 tile besar (unduh/unggah) + 3 panel detail |

Ketiganya **tidak** mengirim caption dan tidak mengirim pesan susulan setelah kartu.

---

## 1. Konsep

Defocused dark gradient (teal → purple → navy) di belakang panel **frosted glass**:
isi panel translusen tipis, satu rim hairline, angka putih 900, label 700 yang diredupkan,
dan **satu aksen semantik per elemen**. Tanpa neon glow, tanpa grain, tanpa drop shadow
selain satu bayangan lembut di bawah angka utama.

## 2. Palet (`THEME`)

### Backdrop
```js
backdrop: ["#20303a", "#241f3c", "#14192b"]   // gradient linear, kiri-atas → kanan-bawah
blur: 0.06                                    // radius blur = 6% lebar kanvas
```

Blob yang di-blur (koordinat & radius relatif terhadap lebar/tinggi kanvas):

| x | y | r | warna |
| --- | --- | --- | --- |
| 0.06 | 0.10 | 0.42 | `rgba(58, 138, 118, 0.55)` teal |
| 0.62 | 0.02 | 0.40 | `rgba(92, 74, 168, 0.50)` purple |
| 0.94 | 0.52 | 0.36 | `rgba(58, 52, 132, 0.45)` indigo |
| 0.30 | 0.78 | 0.44 | `rgba(46, 96, 132, 0.40)` blue |
| 0.72 | 0.96 | 0.30 | `rgba(120, 88, 140, 0.32)` mauve |

Plus vignette radial: transparan di tengah → `rgba(0,0,0,0.38)` di tepi.

Backdrop **di-cache** per ukuran kanvas (`paintBackdrop`), karena blur adalah langkah
paling mahal dan kartu dirender dua kali (untuk menuliskan waktu render ke dirinya sendiri).

### Teks
| Token | Nilai | Dipakai untuk |
| --- | --- | --- |
| `text` | `#FFFFFF` | angka & nilai |
| `label` | `rgba(255,255,255,0.80)` | label baris |
| `dim` | `rgba(255,255,255,0.60)` | subtitle, label sumbu, catatan |
| `faint` | `rgba(255,255,255,0.40)` | keterangan paling kecil ("Updated …") |

Jangan turunkan di bawah `0.40` — di layar HP sudah tidak terbaca.

### Permukaan kaca
| Token | Nilai | Dipakai untuk |
| --- | --- | --- |
| `panel` | `rgba(255,255,255,0.055)` | isi panel |
| `panelRim` | `rgba(255,255,255,0.16)` | border 1px panel |
| `hairline` | `rgba(255,255,255,0.075)` | garis pemisah antar baris |
| `band` | `rgba(255,255,255,0.028)` | band terang baris ganjil |
| `track` | `rgba(255,255,255,0.14)` | track bar pemakaian |
| `stack` | `rgba(0,0,0,0.78)` | tag H/L di chart |
| `radius` | `10` (tile 14) | sudut panel |

### Aksen semantik (`TONES`)
| Nama | Hex | Arti |
| --- | --- | --- |
| `good` | `#37D67A` | sehat / online / cepat |
| `warn` | `#E3A63C` | sedang / lambat |
| `bad` | `#F0606F` | buruk / degraded / offline |
| `info` | `#63B8FF` | netral (bukan penilaian) |

Aturan: **satu warna per makna**. Hijau hanya untuk sehat, merah hanya untuk buruk.
Jangan pakai warna sebagai dekorasi.

## 3. Tipografi

- Family: **Lato** yang dibundel di `assets/fonts/` (`Lato-Light/Regular/Bold/Black.ttf`),
  didaftarkan sebagai `RimuThemeSans`; fallback `Lato → Segoe UI → Arial → sans-serif`.
- Bobot: 900 untuk angka & judul, 700 untuk label/tombol, 400/300 untuk catatan panjang.
- `trackedText()` = huruf berjarak, **hanya** untuk kicker kecil (`R I M U R U  M D`,
  judul tile `D O W N L O A D`, label kartu metrik). Jangan untuk teks isi.

Ukuran acuan (design px, sebelum `RIMU_SCALE`):

| Elemen | Size |
| --- | --- |
| Judul kartu | 42–56 |
| Angka utama `.ping` | 66 |
| Angka utama `.speedtest` | 74 |
| Nilai baris / kartu | 19–32 |
| Label baris | 18–21 |
| Kicker berjarak | 16–21 (spacing 3.4–7) |
| Catatan | 17 |

Semua teks dinamis **wajib** lewat `fitText()` (turun font-size → ellipsis) atau
`wrapText()` (untuk paragraf). Jangan pernah `fillText` mentah untuk nilai dari DB/api.

## 4. Geometri

- Skala render: `RIMU_SCALE = 1.5`. Ukuran kanvas:
  - `.ping` 1366×1150 → 2049×1725
  - `.dash` 1366×768 → 2049×1152
  - `.speedtest` 1366×620 → 2049×930
- Padding luar `56`, jarak antar balok `14–18`, radius panel `10` (tile `14`).
- Baris daftar: tinggi 26–44, label kiri, nilai **rata kanan** supaya digit lurus.
- Header: glyph 46–56 px, judul, subtitle di bawahnya, status + timestamp rata kanan.

## 5. Primitif (pakai ini, jangan bikin sendiri)

```js
import {
  THEME, TONES, FONT_STACK, WEIGHTS, RIMU_SCALE,
  createCardContext, glassPanel, roundRect,
  fitText, wrapText, trackedText, shadowedText,
  drawListGlyph, drawChartGlyph, drawGaugeGlyph,
  toneOfMs, toneOfPct, group,
} from "../app/utils/rimutheme.js";
```

| Fungsi | Kegunaan |
| --- | --- |
| `createCardContext(w, h, {scale})` | daftarkan font, buat kanvas, `ctx.scale()`, gambar backdrop, kembalikan `{canvas, ctx}` |
| `paintBackdrop(ctx, w, h)` | backdrop (cached) |
| `glassPanel(ctx, {x,y,w,h,r,accent})` | isi translusen + rim + accent bar 3px opsional |
| `fitText(ctx, str, {weight,size,min,maxWidth})` | `{text, font, width}` sudah dipaskan |
| `wrapText(ctx, str, maxWidth, maxLines)` | array baris; kata kepanjangan dipotong per karakter + `…` |
| `trackedText(ctx, str, x, y, opts)` | huruf berjarak |
| `shadowedText(ctx, str, x, y)` | satu bayangan lembut untuk angka utama |
| `drawListGlyph` / `drawChartGlyph` / `drawGaugeGlyph` | ikon header (`dash` / `ping` / `speedtest`) |
| `toneOfMs(ms)` | <250 good, <800 warn, sisanya bad |
| `toneOfPct(pct)` | <60 good, <85 warn, sisanya bad |
| `group(n)` | `1204331` → `1,204,331` |

## 6. Menambah kartu baru

1. Import `rimutheme.js`, jangan menyalin warna/font.
2. `const { canvas, ctx } = createCardContext(W, H, options);` lalu gambar.
3. Semua teks lewat `fitText`/`wrapText`, semua panel lewat `glassPanel`.
4. Kirim sebagai `{ image: png }` **tanpa caption**, dan jangan kirim pesan susulan.
5. Tambahkan kasus preview di `scripts/preview-canvas-cards.mjs` dan jalankan —
   periksa hasilnya secara visual sebelum mengaku selesai.

## 7. Perintah uji

```bash
# gambar semua kartu (per kasus) → src/tmp/card-*.png
node scripts/preview-canvas-cards.mjs            # atau: ping | dash | speedtest

# kontrak pengiriman: 1 gambar, tanpa caption, tanpa pesan susulan
node scripts/test-canvas-commands.mjs            # butuh Node >= 22 (node:sqlite)
```

## 8. Jangan

- Jangan pakai `ctx.scale()` untuk mengecilkan font (tidak berpengaruh di
  `@napi-rs/canvas`) — pakai `fitText`.
- Jangan menaruh angka besar sebagai "highlight" di kartu panel (keputusan desain:
  panelnya sendiri yang jadi highlight).
- Jangan mengubah palet satu kartu saja; kalau perlu tema baru, buat token baru di sini.
- Jangan hapus cache backdrop; dua kali render per perintah jadi lambat tanpanya.
