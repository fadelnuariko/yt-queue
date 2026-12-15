# Panduan Deploy ke `lagu.fadelnuariko.web.id`

## 1. DNS Record
Di DNS panel domain `fadelnuariko.web.id` (Cloudflare / registrar):
- Buat **A Record**:
  - **Name:** `lagu`
  - **Content / Value:** IP publik server VPS kamu
  - **Proxy:** Proxied (Cloudflare) atau DNS Only (jika pakai Let's Encrypt langsung)

---

## 2. Upload Project & Install Dependensi di Server
```bash
# Dari Mac kamu (upload tanpa node_modules, data lokal, & logs)
rsync -avz --exclude node_modules --exclude logs --exclude data --exclude .env \
  /Users/fadelnuariko/yt-queue/ user@SERVER_IP:/opt/yt-queue/
```

Lalu di server:
```bash
cd /opt/yt-queue
npm ci --omit=dev
cp .env.example .env
nano .env
```

Isi `.env` di server:
```env
PORT=3000
MAX_ROOMS=10
HOST_PIN=1234
YOUTUBE_API_KEY=ISI_API_KEY_KAMU
PUBLIC_URL=https://lagu.fadelnuariko.web.id
```

---

## 3. Jalankan sebagai Service Linux (`systemd`)
Pastikan `User=` dan path `node` di `deploy/yt-queue.service` sesuai server kamu (`which node`):
```bash
sudo cp /opt/yt-queue/deploy/yt-queue.service /etc/systemd/system/yt-queue.service
sudo systemctl daemon-reload
sudo systemctl enable --now yt-queue
sudo systemctl status yt-queue
```
*(Alternatif: pakai PM2 — `pm2 start server.js --name yt-queue && pm2 save`)*

---

## 4. Reverse Proxy + HTTPS

### Opsi A — Nginx + Certbot (Paling Umum)
```bash
sudo cp /opt/yt-queue/deploy/nginx-lagu.fadelnuariko.web.id.conf /etc/nginx/sites-available/lagu.fadelnuariko.web.id
sudo ln -s /etc/nginx/sites-available/lagu.fadelnuariko.web.id /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d lagu.fadelnuariko.web.id
```

### Opsi B — Caddy (Auto-HTTPS Tanpa Certbot)
Tambahkan isi `deploy/Caddyfile` ke `/etc/caddy/Caddyfile`, lalu `sudo systemctl reload caddy`.

### Opsi C — Cloudflare Tunnel (Tanpa Buka Port 80/443 di Server)
Di dashboard Cloudflare Zero Trust → Tunnels → Public Hostname:
- **Subdomain:** `lagu` | **Domain:** `fadelnuariko.web.id`
- **Service:** `http://127.0.0.1:3000`
