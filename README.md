# DBackup: Setup Global dengan Docker Compose

Panduan ini berlaku untuk deployment DBackup yang digunakan mencadangkan database berbagai aplikasi. Contoh penggunaan memakai nama aplikasi `RESTful-API`, database PostgreSQL `appdb`, dan akun dump `app_dump`; ganti sesuai lingkungan Anda. Koneksi sumber dan job ditambahkan melalui dashboard sehingga deployment tidak terikat pada satu aplikasi.

| Kebutuhan | Dokumentasi |
| --- | --- |
| Instalasi, `.env`, Docker Compose, update, dan penyimpanan | README ini |
| Menghentikan dan menjalankan kembali aplikasi | [Stop, start, dan down](#menghentikan-dan-menjalankan-kembali) |
| Koneksi PostgreSQL, Google OAuth, jadwal, dan retensi | [Panduan auto backup dan Google Drive](panduan-auto-backup-dbackup-google-drive.md) |
| Restore backup PostgreSQL dari arsip DBackup | [Panduan restore PostgreSQL](panduan-restore-postgresql.md) |
| Koneksi notifikasi Telegram/Slack, pengisian form, dan pemasangan pada job | [Panduan notifikasi Telegram dan Slack](panduan-notifikasi-telegram-slack.md) |
| Pemulihan email/password akun lokal DBackup | [ACCOUNT-RECOVERY.md](ACCOUNT-RECOVERY.md) |
| Pembersih berdasarkan umur backup | [Google Apps Script](retention/google-drive-retention.gs) atau [rclone/Python](retention/rclone-retention.py) |

Panduan penggunaan dan script retensi pendamping mengacu pada FULL backup PostgreSQL serta format metadata DBackup v5.1.0. Untuk sumber atau versi lain, sesuaikan konfigurasi dan uji kompatibilitas; script retensi tidak otomatis berlaku untuk semua jenis backup. [Dokumentasi DBackup](https://docs.dbackup.app/).

Pengaturan deployment ada di `.env`, termasuk host, port, kunci, image, volume, HTTPS, proxy, timezone, dan log. Compose menghentikan validasi jika variabel wajib belum diisi. Nama layanan `dbackup` dan lokasi mount internal `/data` serta `/backups` mengikuti struktur aplikasi.

## Instalasi baru

Siapkan Docker, Docker Compose v2, dan OpenSSL. Salin folder deployment ke lokasi pilihan Anda, misalnya `/srv/DBackup`, lalu jalankan dari folder yang berisi `docker-compose.yml`:

```bash
cp -n .env.example .env
chmod 600 .env
openssl rand -hex 32
openssl rand -base64 32
```

Isi `ENCRYPTION_KEY` dengan hasil perintah OpenSSL pertama dan `BETTER_AUTH_SECRET` dengan hasil kedua. Jangan mengganti kunci instalasi yang sudah digunakan. `cp -n` mempertahankan `.env` yang sudah ada; jika memperbarui konfigurasi lama, tambahkan variabel yang kurang dari `.env.example`.

Simpan `.env` di tempat aman terpisah dari server. Jika enkripsi file backup diaktifkan, simpan juga kunci vault dan recovery kit. `.gitignore` mengecualikan file environment pribadi serta direktori data dan backup.

## Pengaturan environment

| Variabel | Fungsi |
| --- | --- |
| `DBACKUP_IMAGE`, `DBACKUP_VERSION` | Repositori image dan tag. Contoh memakai `latest`; tetapkan versi yang diuji untuk produksi. |
| `DBACKUP_CONTAINER_NAME`, `DBACKUP_RESTART_POLICY` | Nama container dan kebijakan restart. |
| `DBACKUP_STOP_GRACE_PERIOD` | Waktu tunggu sebelum container dihentikan paksa; awalnya `10m`, sesuaikan dengan durasi backup. |
| `DBACKUP_HOST` | Alamat bind di host; `127.0.0.1` membatasi akses ke komputer server. |
| `DBACKUP_PORT`, `PORT` | Port host (`3377`) dan port aplikasi di container (`3000`). `PORT` digunakan untuk listener sekaligus target pemetaan Docker. |
| `BETTER_AUTH_URL`, `TRUSTED_ORIGINS` | URL utama yang dibuka browser dan URL tambahan yang diizinkan, dipisah koma. |
| `ENCRYPTION_KEY`, `BETTER_AUTH_SECRET` | Kunci enkripsi kredensial aplikasi dan rahasia autentikasi. |
| `DISABLE_HTTPS`, `TRUSTED_PROXIES`, `TRUSTED_PROXY_HEADER` | Pengaturan TLS dan proxy. |
| `TZ`, `LOG_LEVEL` | Zona waktu proses/log dan tingkat log (`debug`, `info`, `warn`, `error`). |
| `PUID`, `PGID` | Identitas pengguna dan grup dalam container; gunakan nilai non-root yang sesuai. |
| `DBACKUP_DATA_VOLUME`, `DBACKUP_BACKUPS_VOLUME` | Nama volume Docker yang menyimpan data aplikasi dan backup lokal. |
| `DATABASE_URL`, `SQLITE_WAL_MODE` | Lokasi SQLite milik DBackup dan mode WAL. Pertahankan database dalam `/data` agar tersimpan di volume. |
| `DBACKUP_LOG_DRIVER`, `DBACKUP_LOG_MAX_SIZE`, `DBACKUP_LOG_MAX_FILES` | Driver dan rotasi log container; opsi Compose ini ditujukan untuk `json-file` atau `local`. |

`DATABASE_URL` bukan koneksi PostgreSQL yang akan dicadangkan. Koneksi database sumber, OAuth Google Drive, jadwal, dan retensi diatur melalui dashboard. `TZ` tidak menentukan jadwal: atur **Scheduler Timezone** ke `Asia/Jakarta` di UI.

Nama database, username, dan nama aplikasi contoh tidak perlu ditambahkan ke `.env` deployment. Tambahkan source, profil Vault, destination, dan job untuk setiap aplikasi melalui dashboard. Gunakan nama yang membedakan aplikasi/lingkungan serta folder tujuan dan kebijakan retensi yang sesuai; jangan mengarahkan pembersih satu job ke seluruh folder backup aplikasi lain.

### Docker context

Semua perintah operasional memakai `docker compose` langsung. Periksa engine tujuan sebelum startup, backup konfigurasi, atau update:

```bash
docker context show
docker context ls
```

Jika deployment berada pada Docker Engine native, pilih context untuk terminal tersebut:

```bash
export DOCKER_CONTEXT=default
```

Untuk Docker Desktop di Linux, gunakan `export DOCKER_CONTEXT=desktop-linux` jika context tersebut tersedia. Sesuaikan nama berdasarkan `docker context ls`. Jalankan `export` pada terminal baru bila diperlukan; menulis `DOCKER_CONTEXT` hanya dalam `.env` Compose tidak memilih engine Docker CLI. Named volume berada pada engine yang dipilih; memilih engine lain tidak memindahkan data deployment lama.

## Jalankan dan terapkan perubahan

```bash
docker compose config --quiet
docker compose up -d
docker compose ps
docker compose logs --tail=100 dbackup
```

Dengan contoh environment, buka `https://localhost:3377`, periksa sertifikat self-signed, dan buat akun administrator. Setelah mengubah `.env`, gunakan `docker compose up -d` untuk membuat ulang container jika diperlukan; tombol Start untuk container lama tidak menerapkan konfigurasi baru. `docker compose config` tanpa `--quiet` dapat menampilkan rahasia, jadi gunakan opsi quiet saat memeriksa konfigurasi.

Untuk server jarak jauh dengan port contoh, buka tunnel dari komputer lokal:

```bash
ssh -L 3377:127.0.0.1:3377 pengguna@alamat-server
```

Biarkan SSH terhubung lalu buka alamat browser yang sama. Jika port host diubah, sesuaikan `BETTER_AUTH_URL`, SSH tunnel, dan redirect URI Google. Jika memakai domain dengan reverse proxy yang mengakhiri TLS, gunakan URL HTTPS domain sebagai `BETTER_AUTH_URL`, set `DISABLE_HTTPS=true`, dan isi `TRUSTED_PROXIES` dengan alamat proxy yang sebenarnya. Pastikan jaringan proxy dapat menjangkau DBackup. Lihat [panduan instalasi resmi](https://docs.dbackup.app/user-guide/installation).

## Menghentikan dan menjalankan kembali

Jalankan dari folder yang berisi `docker-compose.yml` dan gunakan [Docker context](#docker-context) yang sama dengan deployment. Aplikasi yang dijalankan dengan `docker compose up -d` tetap berjalan setelah terminal ditutup.

Untuk menghentikan aplikasi sementara tanpa menghapus container:

```bash
docker compose stop
```

Untuk menjalankan kembali container yang dihentikan dengan `stop`:

```bash
docker compose start
```

Untuk menghentikan sekaligus menghapus container dan jaringan yang dikelola Compose:

```bash
docker compose down
```

Setelah `down`, buat dan jalankan kembali container dengan:

```bash
docker compose up -d
```

Periksa status, termasuk container yang berhenti:

```bash
docker compose ps -a
```

| Perintah | Efek |
| --- | --- |
| `docker compose stop` | Menghentikan container; container dan volume tetap ada |
| `docker compose start` | Menjalankan kembali container yang sudah ada; tidak menerapkan perubahan `.env` |
| `docker compose down` | Menghentikan dan menghapus container/jaringan Compose; named volume tetap ada tanpa opsi `-v` |
| `docker compose up -d` | Membuat/menjalankan container dan menerapkan perubahan konfigurasi jika diperlukan |

Data DBackup pada named volume tetap tersimpan dengan `stop` atau `down` biasa. **Jangan menambahkan `-v` pada `down` untuk penghentian rutin**, karena opsi itu menghapus volume Compose, termasuk database konfigurasi dan backup lokal pada volume tersebut. Pertahankan nama volume yang sama saat menjalankan kembali aplikasi.

Untuk penghentian terencana, tunggu job backup selesai. Selama DBackup berhenti, job terjadwal tidak dapat dijalankan. `DBACKUP_STOP_GRACE_PERIOD` mengatur batas waktu penghentian normal; batas ini bukan jaminan bahwa semua backup yang sedang berjalan akan selesai.

## Pembaruan manual

Cadangkan data konfigurasi DBackup dan `.env` sebelum memperbarui. Jalankan dari direktori ini:

```bash
docker compose pull
docker compose up -d
docker compose ps
docker compose logs --tail=100 dbackup
```

`pull` mengunduh image sesuai `DBACKUP_IMAGE` dan `DBACKUP_VERSION` di `.env`; `up -d` menerapkan image tersebut. Jika memakai tag versi tertentu, ubah `DBACKUP_VERSION` ke versi tujuan terlebih dahulu. Tag `latest` sendiri tidak mengaktifkan pembaruan otomatis. Tunggu proses migrasi selesai dan pastikan dashboard dapat diakses setelah pembaruan.

## Pesan Invalid origin saat membuat akun

Alamat browser harus sama persis dengan `BETTER_AUTH_URL`, termasuk `http` atau `https`, hostname, dan port. Untuk akses HTTP lokal tanpa proxy, gunakan keduanya:

```dotenv
BETTER_AUTH_URL=http://localhost:3377
DISABLE_HTTPS=true
```

Untuk HTTPS langsung, gunakan `BETTER_AUTH_URL=https://localhost:3377` dan `DISABLE_HTTPS=false`. Terapkan dengan `docker compose up -d`, lalu buka ulang alamat yang sesuai. Jangan hanya menambahkan HTTP sebagai trusted origin ketika URL utama masih HTTPS: cookie autentikasi juga mengikuti URL utama. Jika menggunakan HTTPS melalui reverse proxy, URL utama tetap HTTPS dan `DISABLE_HTTPS=true` hanya mengatur koneksi internal dari proxy ke container.

## Penyimpanan dan pemulihan

Untuk akun administrator yang terkunci, lihat [pemulihan akun langsung melalui SQLite](ACCOUNT-RECOVERY.md). Prosedur menyediakan skrip lokal dengan snapshot database sebelum perubahan; jangan mengganti kunci `.env` untuk mereset password.

Named volume menghindari kebutuhan File Sharing direktori host pada Docker Desktop. Volume `dbackup_backups` pada contoh hanya menyediakan lokasi `/backups`; buat tujuan backup lokal di dashboard jika ingin menggunakannya. Jangan mengubah nama volume atau menjalankan `docker compose down -v` sebelum mencadangkan data: volume baru tidak otomatis mengimpor data lama, dan opsi `-v` menghapus volume Compose. Cadangkan data konfigurasi DBackup dan kuncinya selain file hasil backup database.

Ikuti [panduan auto backup DBackup dan Google Drive](panduan-auto-backup-dbackup-google-drive.md) untuk menambahkan PostgreSQL, mengotorisasi Google Drive, membuat jadwal, menguji restore, dan mengatur masa simpan. Panduan mencakup retensi bawaan serta dua opsi tambahan: Google Apps Script dan rclone.

## Struktur folder

```text
DBackup/
├── docker-compose.yml
├── .env.example
├── .env                       # Konfigurasi pribadi; diabaikan Git
├── README.md
├── panduan-auto-backup-dbackup-google-drive.md
├── panduan-restore-postgresql.md
├── panduan-notifikasi-telegram-slack.md
├── ACCOUNT-RECOVERY.md
├── scripts/
│   └── recover-account.cjs
└── retention/
    ├── google-drive-retention.gs
    └── rclone-retention.py
```

Path `/srv/DBackup`, user Linux `backupops`, URL lokal, nama aplikasi, dan nama database pada contoh adalah nilai ilustrasi. Sesuaikan dengan server Anda sebelum menjalankan perintah atau memasang cron.
