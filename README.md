# Office Jukebox (`yt-queue`)

Aplikasi antrian YouTube sederhana bergaya **Mode Jukebox** untuk kantor:
- **1 layar/PC utama (`/host`)** bertindak sebagai pemutar video & kontrol admin (dilindungi PIN).
- **Rekan kantor (`/`)** cukup buka dari browser HP/laptop untuk paste link YouTube, lihat antrian real-time, upvote lagu favorit, vote-to-skip, dan queue ulang dari history.
- Siap jalan di **Wi-Fi LAN kantor** dan **Cloudflare Tunnel** tanpa perlu database eksternal (state tersimpan otomatis di `data/state.json`).

---

## Fitur Utama

- **Multi-Host / Multi-Room (Maks. 10 Ruangan)**:
  - Setiap ruangan memiliki antrian, player, history, PIN Host, **Passcode**, dan **URL Link / QR Code** terpisah (`/r/<room-id>` & `/host/<room-id>`).
  - Rekan kantor bisa bergabung lewat halaman Lobby (`/`) dengan memasukkan **Passcode**, atau langsung buka **URL Link / scan QR Code** ruangan.
  - Ruangan juga bisa dibuat tanpa passcode (akses bebas via link langsung).
- **Cari Musik YouTube & Paste Link**:
  - Smart input mendukung pencarian judul lagu/artis (hybrid **YouTube Data API v3** via `YOUTUBE_API_KEY` + cache 30 menit + fallback `yt-search`) maupun paste link `youtube.com`, `youtu.be`, `music.youtube.com`, `shorts`, dan `live`.
- **Nama Pengirim**: Setiap rekan cukup isi nama sekali (tersimpan di browser) agar terlihat siapa yang request.
- **Kontrol Khusus Host/Admin (PIN per Ruangan)**:
  - Rekan di halaman Remote hanya bisa menambah antrian, upvote, vote-to-skip, dan re-queue dari history.
  - Host (`/host/<room-id>`) bisa Play/Pause, Ulangi, Skip, Putar Sekarang, Naikkan ke #1, Hapus lagu, Kosongkan antrian, ubah Passcode/PIN, atau hapus ruangan.
- **Upvote & Vote-to-Skip**:
  - Lagu bisa di-upvote untuk naik ke atas antrian (auto-sort bisa di-toggle oleh Host).
  - Vote-to-skip otomatis melewati lagu saat mencapai batas suara (tetap atau 50% rekan online di ruangan tersebut).
- **History Lagu**: Menyimpan hingga 100 lagu terakhir per ruangan dengan tombol 1-klik **+ Antrikan**.
- **QR Code per Ruangan (LAN & Cloudflare Tunnel)**: Tombol **QR & Passcode** di setiap layar Host otomatis mengarah ke link ruangan tersebut di Cloudflare Tunnel atau IP LAN.

---

## Cara Menjalankan sebagai Service (Rekomendasi)

Command global **`yt-queue`** sudah terpasang dan terhubung dengan macOS LaunchAgent (`com.fadel.yt-queue.app` & `com.fadel.yt-queue.tunnel`) sehingga aplikasi dan Cloudflare Tunnel berjalan di background serta otomatis menghasilkan link tunnel + QR Code.

```bash
# Jalankan aplikasi + generate link Cloudflare Tunnel
yt-queue

# Perintah lainnya
yt-queue status     # Cek status service & tampilkan link aktif
yt-queue url        # Cetak hanya URL tunnel aktif
yt-queue open       # Buka layar Host Player (/host) di browser
yt-queue new-link   # Generate link tunnel baru tanpa menghentikan lagu
yt-queue restart    # Restart app & tunnel
yt-queue stop       # Matikan service app & tunnel
yt-queue logs       # Lihat live log app & tunnel
```

> URL tunnel yang dihasilkan otomatis terbaca oleh halaman `/host`, sehingga tombol **QR & Share Link** langsung menampilkan QR Code ke link Cloudflare Tunnel aktif.

---

## Cara Menjalankan Manual (Lokal / LAN)

1. Masuk ke folder project:
   ```bash
   cd /Users/fadelnuariko/yt-queue
   ```
2. (Opsional) Salin `.env.example` menjadi `.env` untuk mengganti PIN Host atau port:
   ```bash
   cp .env.example .env
   ```
   Default: `PORT=3000`, `HOST_PIN=1234`.
3. Jalankan server:
   ```bash
   npm start
   ```
4. Buka di PC/TV speaker kantor:
   - **Host Player**: `http://localhost:3000/host` (masukkan PIN Host, lalu klik tombol **Mulai Putar Audio**).
5. Bagikan alamat Remote ke rekan kantor:
   - Klik tombol **QR & Share Link** di halaman Host agar rekan kantor tinggal scan.

---

## Cara Expose dengan Cloudflare Tunnel

Aplikasi berjalan di 1 port tunggal (`http://localhost:3000`) untuk HTTP dan WebSocket (Socket.IO), sehingga langsung kompatibel dengan `cloudflared`.

### Opsi A — Quick Tunnel (langsung jalan tanpa domain)
```bash
cloudflared tunnel --url http://localhost:3000
```
Salin URL `https://xxxx.trycloudflare.com` yang muncul, lalu tempel di menu **Pengaturan Jukebox & Tunnel → URL Publik Cloudflare Tunnel** pada halaman `/host` agar QR Code di layar kantor langsung mengarah ke URL tunnel tersebut.

### Opsi B — Named Tunnel (domain tetap kantor)
Arahkan hostname di konfigurasi Cloudflare Tunnel kamu ke:
```
http://localhost:3000
```
Kamu juga bisa mengisi `PUBLIC_URL=https://musik.kantor-kamu.com` di file `.env`.

---

## Struktur Project

```
yt-queue/
├── server.js          # Express + Socket.IO server, REST API, & auth Host
├── lib/
│   ├── youtube.js     # Parser berbagai format URL YouTube & oEmbed fetcher
│   └── store.js       # Manajemen antrian, sorting upvote, vote-skip, & persistensi JSON
├── public/
│   ├── index.html     # Halaman Remote rekan kantor
│   ├── remote.js      # Logika real-time Remote
│   ├── host.html      # Halaman Host Player (TV/speaker kantor)
│   ├── host.js        # YouTube IFrame Player, kontrol Host, & QR modal
│   └── styles.css     # UI modern dark theme responsif
├── .env.example
└── package.json
```
