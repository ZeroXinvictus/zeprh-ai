# Zeprh

Agen coding yang hidup di terminal. Zeprh membaca kode, menjalankan perintah, mengedit file, dan memverifikasi hasilnya sendiri sampai tugasnya selesai. Tanpa dependency runtime: satu file JavaScript, UI terminal dibuat dari nol.

## Instalasi

Butuh Node.js 20 atau lebih baru.

Cara tercepat (global, dari npm registry):

```bash
npm install -g zeprh-cli-agent
```

Ini memasang perintah `zeprh`. Langsung pakai:

```bash
cd proyek-kamu
zeprh
```

Alternatif dari source / git:

```bash
git clone https://github.com/ZeroXinvictus/zeprh.git
cd zeprh
./install.sh
```

atau langsung dari git tanpa build tools:

```bash
npm install -g github:ZeroXinvictus/zeprh
```

## Pemakaian

```bash
cd proyek-kamu
zeprh
```

Saat pertama kali jalan, Zeprh membuka wizard singkat: pilih provider, tempel API key, pilih model. Koneksi dites langsung, lalu konfigurasi disimpan di `~/.zeprh/config.json` dengan izin hanya untuk pemilik. Kalau variabel lingkungan seperti `ANTHROPIC_API_KEY` sudah ada, wizard memakainya.

```bash
zeprh "perbaiki test yang gagal"        sesi interaktif dengan tugas pertama
zeprh run "jelaskan folder src"         sekali jalan, cetak jawaban, keluar
cat error.log | zeprh run "cari akar masalahnya"
zeprh run --json "ringkas repo ini"     keluaran JSON untuk skrip
zeprh -c                                lanjutkan sesi terakhir di folder ini
zeprh -r <id>                           lanjutkan sesi tertentu
zeprh sessions                          daftar sesi tersimpan
zeprh sessions delete <id> hapus satu sesi tersimpan
zeprh sessions clear hapus semua sesi tersimpan
zeprh provider key list lihat provider mana yang menyimpan key
zeprh provider key clear <provider> hapus key yang tersimpan
zeprh jobs daftar log job latar belakang
zeprh docs buka panduan lokal
zeprh setup                             ganti provider, key, atau model
```

## Di dalam sesi

| Input | Fungsi |
| --- | --- |
| `enter` | kirim |
| `\` lalu `enter`, `alt+enter`, `ctrl+j` | baris baru |
| `shift+tab` | ganti mode izin |
| `esc` | hentikan agen yang sedang bekerja, atau kosongkan input |
| `@path/file` | sisipkan isi file atau daftar folder ke pesan |
| `!perintah` | jalankan perintah shell sendiri, hasilnya ikut jadi konteks |
| `/` | menu perintah |
| `ctrl+c` dua kali | keluar |

Perintah slash: `/help` `/clear` `/model` `/provider` `/mode` `/compact` `/sessions` `/cost` `/tools` `/mcp` `/init` `/undo` `/diff` `/export` `/config` `/exit`.

## Mode izin

| Mode | Perilaku |
| --- | --- |
| `ask` | setiap edit file dan perintah shell diminta persetujuan. Perintah baca-saja seperti `ls`, `git status`, `grep` langsung jalan. |
| `edit` | edit file di dalam proyek otomatis, perintah shell tetap tanya |
| `plan` | hanya baca. Agen menyusun rencana tanpa mengubah apa pun |
| `auto` | semua otomatis. Sama dengan `--yolo` |

Di prompt izin, `a` (always) mengingat aturan untuk sesi itu. Aturan permanen ditulis di config:

```json
{
  "permissions": {
    "allow": ["bash:npm test*", "bash:git commit*", "edit:/home/aku/proyek/*"],
    "deny": ["bash:rm -rf*"]
  }
}
```

Aturan deny selalu menang, termasuk di mode `auto`. Mode non-interaktif (`zeprh run`) menolak aksi yang butuh persetujuan kecuali ada `--yolo` atau aturan allow.

## Yang bisa dilakukan agen

- Tool (20): `read`, `edit` (pencocokan toleran terhadap indentasi), `write`, `patch` (terapkan unified-diff multi-hunk), `diff` (bandingkan dua file atau dua state git), `diagnostics` (cek sintaks & tipe otomatis: TypeScript/Python/Go/Rust), `bash` (direktori kerja bertahan antar perintah), `job` (proses latar belakang seperti dev server), `grep` (ripgrep bila ada), `glob`, `ls`, `webfetch` (HTML→teks/markdown), `websearch` (9 mesin: web, youtube, spotify, tiktok, pinterest, dll), `ocr` (teks dari gambar/screenshot), `browser` (baca halaman lewat gethtml apixzz), `plan` (strategi multi-langkah yang persisten), `skill`, `todo`, `ask`, `task`.
- Pemanggilan tool yang saling bebas berjalan paralel.
- `task` menjalankan sub-agen dengan konteks sendiri. Sub-agen `explore` bersifat baca-saja dan beberapa bisa jalan bersamaan.
- Konteks dikompresi otomatis saat mendekati 80 persen jendela model, atau manual lewat `/compact`.
- `/undo` mengembalikan semua file yang diubah pada giliran terakhir; `/undo N` mengembalikan N giliran.
- Sesi tersimpan otomatis dan bisa dilanjutkan.
- Instruksi proyek dibaca dari `ZEPRH.md`, `AGENTS.md`, atau `CLAUDE.md` di folder kerja dan folder induknya, ditambah `~/.zeprh/ZEPRH.md` untuk preferensi global. `/init` meminta agen menulis `ZEPRH.md` untuk proyekmu.
- Skill: bundle kemampuan yang auto-discover dari `.zeprh/skills/` (proyek) dan `~/.zeprh/skills/` (global). Tiap skill satu folder berisi `SKILL.md` (atau file `.md`). Ringkasan skill di-inject ke system prompt; agen memuat isi lengkapnya lewat tool `skill <nama>`. `/skills` melihat daftar, `/skills <nama>` membuka isinya.
- Event per-giliran: setiap putaran model menampilkan `in N · out N` (token input/output) dan penghitung `turn N`. Tool menampilkan baris meta `status · latensi · ukuran` untuk `webfetch`, `websearch`, `ocr`, `bash`.

## Skala UI

Terminal bisa di-zoom dengan `ZEPRH_ZOOM=2` atau `3` (glyph dan spasi diperbesar). Default rapat; set `ZEPRH_ZOOM` lebih besar di terminal lebar.

## Provider

Anthropic (API asli), OpenAI, OpenRouter, Google Gemini, DeepSeek, Groq, Ollama (lokal), dan endpoint kustom apa pun yang kompatibel dengan OpenAI. Ganti kapan saja dengan `/provider` dan `/model`, atau per jalan dengan `--provider` dan `--model`.

Variabel lingkungan: `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `GEMINI_API_KEY`, `DEEPSEEK_API_KEY`, `GROQ_API_KEY`, serta `ZEPRH_BASE_URL` dan `ZEPRH_MODEL` untuk menimpa endpoint dan model.

## MCP

```bash
zeprh mcp add files npx -y @modelcontextprotocol/server-filesystem /path
zeprh mcp add remote --url https://example.com/mcp
zeprh mcp list
zeprh mcp remove files
```

Server stdio dan HTTP didukung. Tool-nya muncul sebagai `mcp__<server>__<tool>` dan selalu meminta persetujuan di mode `ask`. Server MCP hanya dibaca dari config pengguna, tidak pernah dari folder proyek.

## Tool web dan OCR

Zeprh membawa `websearch` (9 mesin lewat apixzz: web, youtube, spotify, tiktok, pinterest, apple-music, capcut, lyrics, sticker), `webfetch` (HTML → teks/markdown), `browser` (baca halaman lewat endpoint `gethtml` apixzz), dan `ocr` (teks dari gambar/screenshot). Semuanya berjalan lewat `apixzz.my-website.eu.cc` dan tidak butuh key. Untuk mengganti host tanpa build ulang, set `ZEPRH_APILX_BASE` (default `https://apixzz.my-website.eu.cc/api/v1`).

## Setup cepat (endpoint kustom)

Zeprh bisa memakai endpoint OpenAI-compatibel apa pun. Set:

```bash
export ZEPRH_BASE_URL="https://endpoint-mu/v1"
export ZEPRH_MODEL="nama-model-mu"
export ZEPRH_API_KEY="key-mu"   # opsional bila endpoint tidak butuh key
zeprh
```

Atau lewat `zeprh setup` / `config.json`. Endpoint `apixzz.my-website.eu.cc` sendiri sudah didukung sebagai provider OpenAI-compatibel bila mau dipakai buat chat.

## Struktur kode

```
src/
  cli.ts            entry dan argumen
  app.ts            REPL, sesi, giliran agen
  commands.ts       perintah slash
  core/             loop agen, izin, sesi, kompaksi, MCP, shell, setup
  providers/        Anthropic dan OpenAI-compatible, streaming SSE, retry
  tools/            semua tool
  ui/               tema, editor input, markdown streaming, diff, spinner
```

Pengembangan: `npm run dev` (watch), `npm run typecheck`.
