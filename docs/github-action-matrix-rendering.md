Pendekatan paling proper untuk merender video **HyperFrames** (by HeyGen) via **GitHub Actions Matrix** adalah memisahkan pipeline menjadi **2 tahap (Validate & Discover -> Parallel Matrix Render)** dengan memanfaatkan `data-composition-variables` dan flag `--strict` agar setiap runner mengeksekusi render secara deterministik dan paralel.

---

### Arsitektur Pipeline yang Direkomendasikan

1. **Job 1 — Lint, Check & Generate Matrix (`prepare`)**
* Jalankan `npx hyperframes doctor --json`, `npx hyperframes lint`, dan `npx hyperframes check --json` satu kali di awal sebelum memicu banyak runner. Jika ada error layout, runtime, atau lint, workflow langsung gagal tanpa membuang menit CI.
* Bangun daftar job secara dinamis menggunakan `fromJSON(...)` dari file manifest (misalnya `renders.json` berisi daftar variasi `--variables` atau daftar file komposisi `-c`).


2. **Job 2 — Parallel Render (`render`)**
* Gunakan `fail-fast: false` pada `strategy.matrix` agar kegagalan satu varian video tidak membatalkan proses render varian lainnya.
* Pastikan setiap runner menyediakan **Node.js 22+**, **FFmpeg**, dan **Google Chrome / Chromium** (atau gunakan `--docker` untuk konsistensi font dan subpixel lintas environment).
* Verifikasi hasil akhir setiap worker menggunakan `[ -s output.mp4 ]` dan `ffprobe` untuk memastikan durasi serta resolusi tidak korup sebelum diunggah ke GitHub Artifacts atau S3/R2.



---

### Contoh Implementasi Workflow

#### 1. Struktur Manifest (`matrix-config.json`)

Pisahkan konfigurasi render dari file YAML agar mudah diperbarui oleh script atau AI agent:

```json
[
  {
    "id": "promo-id",
    "composition": "./index.html",
    "variables": { "title": "Rilis v2.0", "lang": "id" }
  },
  {
    "id": "promo-en",
    "composition": "./index.html",
    "variables": { "title": "Release v2.0", "lang": "en" }
  }
]

```

#### 2. GitHub Actions Workflow (`.github/workflows/hyperframes-render.yml`)

```yaml
name: Render HyperFrames Videos

on:
  workflow_dispatch:
  push:
    paths:
      - 'src/**'
      - 'index.html'
      - 'matrix-config.json'

jobs:
  prepare:
    runs-on: ubuntu-latest
    outputs:
      matrix: ${{ steps.set-matrix.outputs.matrix }}
    steps:
      - uses: actions/checkout@v4

      - uses: actions/setup-node@v4
        with:
          node-version: '22'
          cache: 'npm'

      - name: Install dependencies
        run: npm ci

      - name: Install FFmpeg & jq
        run: sudo apt-get update && sudo apt-get install -y ffmpeg jq

      - name: Preflight Doctor & Composition Check
        run: |
          npx hyperframes doctor --json | jq -e '.ok' > /dev/null
          npx hyperframes lint
          npx hyperframes check --json

      - name: Load Matrix Config
        id: set-matrix
        run: |
          MATRIX=$(jq -c '.' matrix-config.json)
          echo "matrix=$MATRIX" >> "$GITHUB_OUTPUT"

  render:
    needs: prepare
    runs-on: ubuntu-latest
    strategy:
      fail-fast: false
      max-parallel: 4
      matrix:
        include: ${{ fromJSON(needs.prepare.outputs.matrix) }}

    steps:
      - uses: actions/checkout@v4

      - uses: actions/setup-node@v4
        with:
          node-version: '22'
          cache: 'npm'

      - name: Install dependencies
        run: npm ci

      - name: Install System Dependencies (FFmpeg & Chromium)
        run: |
          sudo apt-get update
          sudo apt-get install -y ffmpeg chromium-browser fonts-noto-color-emoji fonts-inter

      - name: Render Composition (${{ matrix.id }})
        env:
          VARS_JSON: ${{ toJson(matrix.variables) }}
        run: |
          mkdir -p dist
          npx hyperframes render \
            -c "${{ matrix.composition }}" \
            --variables "$VARS_JSON" \
            --strict \
            --strict-variables \
            --quality delivery \
            -o "dist/${{ matrix.id }}.mp4"

      - name: Verify Output Integrity
        run: |
          FILE="dist/${{ matrix.id }}.mp4"
          test -s "$FILE"
          ffprobe -v error -show_entries format=duration,size -of default=noprint_wrappers=1 "$FILE"

      - name: Upload Rendered Video
        uses: actions/upload-artifact@v4
        with:
          name: video-${{ matrix.id }}
          path: dist/${{ matrix.id }}.mp4
          retention-days: 7

```

---

### Praktik Terbaik Tambahan untuk Produksi

* **Konsistensi Font & Pixel (`--docker` vs Native):** Runner Ubuntu standar sering kekurangan font custom sehingga menyebabkan pergeseran *line-wrap* pada teks HTML. Pasang paket font secara eksplisit di runner (`fonts-inter`, `fonts-noto-cjk`, dll.) atau gunakan flag `npx hyperframes render --docker --strict` jika ingin lingkungan container yang identik 100% dengan mesin lokal.
* **Kunci Skema Variabel (`--strict-variables`):** Selalu deklarasikan `data-composition-variables` di elemen root HTML komposisi dan aktifkan `--strict-variables` di CI. Ini mencegah render menghasilkan video dengan teks *fallback* default akibat typo key JSON pada matrix.
* **Cache Aset & Browser:** Jika proyek menggunakan asset berat atau custom Playwright/Chromium binary, tambahkan `actions/cache` untuk `~/.cache` agar waktu *cold-start* setiap worker matrix terpangkas signifikan.
* **Batas Skala:** Untuk puluhan variasi pendek (1080p30), GitHub Actions matrix sangat ideal. Jika durasi video panjang (>2–3 menit) atau ratusan varian sekaligus, pertimbangkan offloading ke `npx hyperframes lambda render` atau HeyGen Cloud Render API (`POST /v3/hyperframes/renders`) dari dalam step CI.