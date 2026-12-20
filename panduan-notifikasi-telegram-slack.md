# Panduan Notifikasi DBackup: Telegram dan Slack

**Ditinjau: 19 Desember 2026.** Panduan global untuk menghubungkan Telegram/Slack ke DBackup dan menerima pemberitahuan hasil backup. Contoh memakai aplikasi `RESTful-API`, job `appdb-daily`, serta nama channel/credential ilustratif. Ganti sesuai lingkungan Anda.

Instalasi tersedia di [README](README.md). Untuk sumber database, Google Drive, jadwal, dan retensi, baca [panduan auto backup](panduan-auto-backup-dbackup-google-drive.md). Nama menu mengikuti dokumentasi resmi saat ditinjau; versi lama dapat menampilkan **Notifications → Add Notification** alih-alih **Connections → Channels → New channel**.

## 1. Alur dan persiapan

```mermaid
flowchart LR
    J[Job backup] --> R[Hasil: berhasil / parsial / gagal]
    R --> T[Aturan notifikasi job atau template]
    T --> A[Channel Telegram]
    T --> B[Channel Slack]
    A --> G[Chat / grup / channel Telegram]
    B --> S[Channel workspace Slack]
```

| Kebutuhan | Telegram | Slack |
| --- | --- | --- |
| Kredensial | Bot Token dari BotFather | Incoming Webhook URL dari Slack App |
| Tujuan | Chat ID, grup, atau channel; Thread ID bila memakai topic | Channel yang dipilih saat membuat webhook |
| Profil kredensial DBackup | `TOKEN` | `WEBHOOK` |
| Domain/callback publik DBackup | Tidak diperlukan untuk alur kirim notifikasi ini | Tidak diperlukan untuk alur Incoming Webhook ini |

Server/container DBackup memerlukan koneksi HTTPS keluar ke `api.telegram.org` dan `hooks.slack.com`. Konfigurasi notifikasi disimpan melalui dashboard/Vault; tidak perlu menambahkan token Telegram atau webhook Slack ke `.env` Docker Compose maupun melakukan rebuild container.

Bedakan **channel DBackup** (konfigurasi koneksi notifikasi) dengan channel percakapan di Telegram/Slack. Membuat koneksi saja belum memasangnya pada job. [Rujukan channel DBackup](https://docs.dbackup.app/user-guide/notifications/).

## 2. Telegram

### 2.1 Membuat bot

1. Buka akun resmi [@BotFather](https://t.me/BotFather) di Telegram.
2. Kirim `/newbot`.
3. Isi nama tampilan, misalnya `Ops Notifications`.
4. Isi username unik berakhiran `bot`, misalnya `ops_notify_example_bot`; gunakan nama lain jika sudah terpakai.
5. Simpan **Bot Token** yang diterbitkan. Token berbeda dari username bot dan berbeda dari Chat ID.

Anda tidak perlu membuat aplikasi bot tambahan: DBackup bertindak sebagai pengirim pesan menggunakan token tersebut. Simpan token seperti password. [Panduan pembuatan bot resmi Telegram](https://core.telegram.org/bots/tutorial#obtain-your-bot-token).

### 2.2 Memilih tujuan pesan

| Tujuan | Persiapan | Chat ID yang digunakan |
| --- | --- | --- |
| Chat pribadi | Buka bot, tekan **Start**, lalu kirim pesan dari akun penerima | Angka ID chat pribadi dari update |
| Grup | Tambahkan bot; pastikan tidak dilarang mengirim pesan | ID grup, biasanya angka negatif |
| Channel Telegram | Tambahkan bot sebagai administrator dengan izin posting pesan | `@username_channel` untuk channel publik atau ID numerik channel |
| Topic pada grup forum | Tambahkan bot ke grup dan tentukan topic tujuan | ID grup **dan** Thread ID topic yang berbeda |

Untuk notifikasi tim, gunakan grup/channel khusus agar pesan tidak bercampur dengan percakapan lain. Channel privat cocok bila nama database/job hanya boleh dilihat operator. Pada channel, berikan izin posting yang diperlukan tanpa menambahkan hak administrasi lain yang tidak digunakan.

### 2.3 Mendapatkan Chat ID dan Thread ID

Untuk memunculkan update yang dapat diperiksa:

- **Pribadi:** kirim `/start` kepada bot.
- **Grup:** kirim command yang ditujukan ke bot, misalnya `/status@ops_notify_example_bot`, dari akun manusia. Tidak perlu ada balasan dari bot.
- **Channel:** setelah bot menjadi admin, buat satu posting percobaan.
- **Topic:** kirim command ke bot di dalam topic yang dipilih.

Command yang ditujukan ke bot membantu saat privacy mode grup aktif; tidak perlu langsung mematikan privacy mode. Gunakan bot khusus notifikasi agar update tidak diambil aplikasi lain. [Perilaku pesan dan privacy mode](https://core.telegram.org/bots/faq#what-messages-will-my-bot-get).

Jalankan contoh **Python 3** berikut di terminal. Token dimasukkan melalui prompt tersembunyi, bukan ditulis dalam URL browser atau command history. Script hanya mengambil update dan mencetak identitas chat/topic; tidak mengirim pesan.

```bash
python3 - <<'PY'
import getpass
import json
import urllib.error
import urllib.parse
import urllib.request

bot_token = getpass.getpass('Telegram Bot Token: ').strip()
if not bot_token:
    raise SystemExit('Token belum diisi.')
request = urllib.request.Request(
    'https://api.telegram.org/bot' + bot_token + '/getUpdates',
    data=urllib.parse.urlencode({'timeout': 0}).encode(),
)
try:
    with urllib.request.urlopen(request, timeout=20) as response:
        payload = json.load(response)
except urllib.error.HTTPError as error:
    raise SystemExit(f'HTTP {error.code}; lihat troubleshooting Telegram.') from None
except (urllib.error.URLError, TimeoutError):
    raise SystemExit('Koneksi ke Telegram gagal; periksa jaringan/DNS.') from None
if not payload.get('ok'):
    raise SystemExit('Telegram menolak request; periksa token dan konfigurasi bot.')
found = False
for update in payload.get('result', []):
    for field in ('message', 'channel_post', 'my_chat_member'):
        item = update.get(field, {})
        chat = item.get('chat')
        if chat:
            found = True
            print(json.dumps({
                'chat_id': chat['id'],
                'type': chat.get('type'),
                'title': chat.get('title') or chat.get('username') or '(private)',
                'thread_id': item.get('message_thread_id'),
            }, ensure_ascii=False))
if not found:
    print('Belum ada update chat. Kirim pesan/command baru, lalu ulangi.')
PY
```

Contoh hasil ilustratif:

```json
{"chat_id": -1001234567890, "type": "supergroup", "title": "Ops Alerts", "thread_id": 42}
```

Gunakan `-1001234567890` sebagai **Chat ID**, termasuk tanda minus. `42` adalah **Thread ID**, hanya jika notifikasi harus masuk topic tersebut. Jangan menyalin angka contoh sebagai ID Anda sendiri.

Jika hasil kosong, kirim pesan baru lalu ulangi. Update tidak disimpan tanpa batas. Bot dengan webhook aktif tidak dapat memakai getUpdates bersamaan; jangan menghapus webhook bot yang dipakai layanan lain hanya untuk mendapatkan ID. Gunakan bot khusus atau ID dari pengelola bot tersebut. [API getUpdates](https://core.telegram.org/bots/api#getupdates).

### 2.4 Menyimpan Bot Token di Vault

Di DBackup, buka **Vault → Credentials → New profile**, atau gunakan **New** pada pemilih kredensial form channel:

| Field | Contoh pengisian |
| --- | --- |
| Type | `TOKEN` / API token |
| Name | `telegram-ops-prod` |
| Description | `Bot notifikasi operasional production` |
| Token / Secret | Bot Token asli dari BotFather |

Simpan profil. Name adalah label internal DBackup, **bukan** username bot. Jangan mengisi token pada field Name. Profil bertipe username/password tidak digunakan untuk koneksi ini. [Rujukan Credential Profiles](https://docs.dbackup.app/user-guide/security/credential-profiles).

### 2.5 Membuat channel Telegram di DBackup

Buka **Connections → Channels → New channel → Telegram**. Isi:

| Field | Contoh | Keterangan |
| --- | --- | --- |
| Name | `telegram-ops-production` | Nama koneksi di DBackup |
| Bot token | Pilih `telegram-ops-prod` | Profil `TOKEN` yang disimpan sebelumnya |
| Chat ID | ID chat Anda | Sertakan tanda minus untuk ID grup/channel yang negatif |
| Thread ID | Kosong atau ID topic Anda | Kosong untuk tujuan tanpa topic |
| Parse mode | `HTML` | Gunakan default terlebih dahulu |
| Send silently | Nonaktif | Pilih jika memang tidak ingin suara notifikasi |

Klik **Send test**, periksa Telegram, lalu **Create channel / Save**. Jika versi lama menyediakan token langsung, isi pada field secret tersebut. Setelah tes berhasil, lanjutkan ke [pemasangan pada job](#4-memasang-telegram-dan-slack-pada-job).

Rujukan field dan form: [Telegram di DBackup](https://docs.dbackup.app/user-guide/notifications/telegram).

## 3. Slack

### 3.1 Menyiapkan workspace dan Slack App

1. Masuk ke workspace Slack yang akan menerima pemberitahuan.
2. Siapkan channel tujuan, misalnya `#ops-alerts`. Untuk channel privat, pastikan akun yang memasang app sudah menjadi anggotanya.
3. Buka [Your Apps](https://api.slack.com/apps), lalu **Create New App**.
4. Pilih pembuatan app dari awal, misalnya **From scratch** atau **Pick features**, sesuai UI yang ditampilkan.
5. Isi **App Name** dengan `Ops Notifications`, pilih workspace tujuan, lalu buat app.
6. Buka **Incoming Webhooks**, aktifkan **Activate Incoming Webhooks**.
7. Pilih **Add New Webhook to Workspace**, tentukan channel tujuan, lalu setujui instalasi. Jika workspace mewajibkan persetujuan admin, selesaikan persetujuan tersebut dahulu.
8. Salin URL webhook yang diterbitkan untuk channel tersebut.

Bentuk URL berikut hanya ilustrasi, bukan webhook yang dapat digunakan:

```text
https://hooks.slack.com/services/WORKSPACE_ID/WEBHOOK_ID/SECRET
```

Alur ini memakai **Incoming Webhook URL**, bukan Client Secret, Signing Secret, App ID, atau bot token `xoxb-...`. Anda tidak perlu mengisi callback DBackup untuk membuat webhook ini. [Panduan Incoming Webhooks Slack](https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks/).

### 3.2 Menyimpan webhook di Vault

Buat profil kredensial pada **Vault → Credentials → New profile**, atau dari form channel:

| Field | Contoh pengisian |
| --- | --- |
| Type | `WEBHOOK` |
| Name | `slack-ops-prod` |
| Description | `Incoming webhook workspace operasional, channel ops-alerts` |
| URL | URL webhook lengkap yang diterbitkan Slack |
| Auth Header, bila ditampilkan | Kosong untuk Incoming Webhook Slack biasa |

URL webhook sudah mengandung rahasia untuk mengirim pesan. Jangan menaruhnya pada Description atau `.env` contoh. [Tipe profil WEBHOOK](https://docs.dbackup.app/user-guide/security/credential-profiles#credential-types).

### 3.3 Membuat channel Slack di DBackup

1. Buka **Connections → Channels → New channel** dan pilih **Slack / Slack Webhook**.
2. Isi nama koneksi, misalnya `slack-ops-production`.
3. Pada pemilih Webhook, pilih profil `slack-ops-prod`. Versi lama dapat menampilkan **Webhook URL** langsung; tempel URL lengkap pada field tersebut.
4. Biarkan override Channel, Username, atau Icon Emoji kosong/default bila ditampilkan.
5. Klik **Send test / Test**, pastikan pesan muncul di channel Slack yang benar.
6. Simpan dengan **Create channel / Save**.

**Tujuan pesan ditentukan webhook.** Incoming Webhook Slack modern tidak mendukung penggantian channel, username, atau icon melalui payload. Untuk channel Slack lain, buat webhook baru untuk tujuan tersebut dan koneksi DBackup yang sesuai. Mengisi `#channel-lain` pada form atau menambahkan izin `chat:write` saja tidak mengubah perilaku Incoming Webhook. [Ketentuan resmi Slack](https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks/#making-it-fancy-with-advanced-formatting).

Dokumentasi adapter DBackup tersedia di [Slack di DBackup](https://docs.dbackup.app/user-guide/notifications/slack). Bila petunjuk override pada dokumentasi adapter berbeda, gunakan batasan Incoming Webhooks yang ditetapkan Slack.

## 4. Memasang Telegram dan Slack pada job

Channel yang berhasil dites belum otomatis menerima hasil semua job. Pasang aturan pada job yang diperlukan.

### 4.1 Versi yang menggunakan notification template

1. Buka **Jobs**, edit job, misalnya `appdb-daily`.
2. Masuk bagian **Notifications**.
3. Pilih **Add a template**, atau **New** untuk membuat template khusus.
4. Beri nama, misalnya `production-backup-alerts`.
5. Tambahkan `telegram-ops-production` dan `slack-ops-production` sebagai penerima.
6. Pada pilihan hasil/run setiap channel, aktifkan **Succeeded**, **Partial**, dan **Failed** untuk awal pengoperasian.
7. Simpan template dan job. Periksa daftar **Who hears about a run** jika tersedia.

Satu template dapat dipakai beberapa job; perubahan template akan memengaruhi job yang menggunakannya. Hindari mengedit template bersama jika perubahan hanya dimaksudkan untuk satu job. [Rujukan template](https://docs.dbackup.app/user-guide/features/templates).

### 4.2 Versi lama dengan channel langsung pada job

Jika tidak ada pemilih template, pilih kedua channel pada bagian Notifications job dan aktifkan kejadian berhasil, parsial, dan gagal yang tersedia. Simpan job. Bila UI menawarkan konversi channel lama menjadi template, ikuti alur tersebut dan tinjau penerimanya setelah konversi. [Konfigurasi job DBackup](https://docs.dbackup.app/user-guide/jobs/#notifications).

### 4.3 Pilihan hasil yang disarankan

| Hasil | Arti | Saran |
| --- | --- | --- |
| Succeeded | Seluruh destination menerima backup | Aktifkan untuk bukti harian pada masa awal |
| Partial | Sebagian destination berhasil, sebagian gagal | Aktifkan |
| Failed | Job backup gagal | Aktifkan |

Contoh kebutuhan: dump lokal selesai, tetapi pengiriman ke Google Drive gagal. Periksa status job dan destination; jangan hanya mengandalkan keberhasilan tahap dump. Aktifkan Partial dan Failed agar kegagalan salinan di luar server ikut diperhatikan.

Jika pesan muncul dua kali, periksa apakah channel yang sama terdaftar melalui beberapa template pada job yang sama. [Rujukan notifikasi per job](https://docs.dbackup.app/user-guide/features/notifications#per-job-notifications).

## 5. Menguji alur dari job sampai pesan

Lakukan pemeriksaan berurutan:

1. **Send test** pada Telegram dan Slack; pastikan penerima dan channel tepat.
2. Pastikan job yang akan diuji memakai channel/template tersebut.
3. Jalankan **Run now** pada job uji yang memang boleh dijalankan. Periksa source, destination, dan retensinya sebelum mulai.
4. Setelah selesai, cocokkan status, waktu, dan nama job pada **History** dengan pesan yang diterima.
5. Periksa file backup benar-benar tersedia pada destination. Pesan tes bukan bukti bahwa upload backup berhasil.
6. Bila perlu menguji notifikasi gagal, gunakan job/sumber uji yang terisolasi. Jangan merusak kredensial atau koneksi produksi untuk membuat kegagalan buatan.
7. Tinjau hasil run terjadwal berikutnya, termasuk ketika operator tidak sedang membuka dashboard.

Contoh pemeriksaan operasional yang dapat dicatat:

| Pemeriksaan | Hasil yang dicatat |
| --- | --- |
| Koneksi Telegram | Chat/topic yang menerima tes |
| Koneksi Slack | Workspace/channel yang menerima tes |
| Job dan aturan | Nama job, template, hasil yang diaktifkan |
| Run | Waktu, status, destination yang berhasil/gagal |
| Pesan | Diterima pada kedua tujuan dan cocok dengan run |

Tidak ada pesan dapat berarti aturan tidak terpasang, pengiriman gagal, **atau job tidak pernah berjalan**. Jika server/DBackup mati, aplikasi itu tidak dapat mengirim pemberitahuan sendiri. Untuk mendeteksi backup yang tidak berjalan, gunakan pemantauan heartbeat/jadwal dari sistem lain selain notifikasi hasil job.

## 6. Notifikasi sistem tambahan

Notifikasi login, restore, dan kejadian sistem diatur terpisah pada **Settings → Notifications**. Pilih default channel yang diperlukan dan tinjau kejadian yang aktif; channel/template job tidak otomatis menggantikan konfigurasi ini.

Mulai dari kejadian yang berguna bagi operator, misalnya restore gagal atau tugas sistem gagal. Batasi penerima sesuai informasi yang muncul. Untuk hasil backup individual, tetap gunakan aturan pada job agar penerima jelas. [Rujukan system notifications](https://docs.dbackup.app/user-guide/features/notifications#system-notifications).

## 7. Troubleshooting

### 7.1 Telegram

| Gejala | Pemeriksaan / tindakan |
| --- | --- |
| `401 Unauthorized` | Token lengkap, tidak salah salin; buat ulang melalui BotFather bila sudah dicabut |
| `400 chat not found` | Chat ID benar dan bot sudah mendapat akses; chat pribadi sudah menekan Start |
| `403 bot was blocked` | Penerima perlu membuka blokir bot |
| Bot bukan anggota / tidak bisa posting | Tambahkan ke grup; pada channel periksa status admin dan izin posting |
| GetUpdates kosong | Kirim pesan baru dari manusia, gunakan command yang ditujukan ke bot di grup, dan periksa apakah aplikasi lain mengambil update |
| GetUpdates memberi konflik `409` | Periksa webhook/poller bot yang aktif; jangan mengubah bot layanan lain tanpa rencana |
| Pesan masuk grup, bukan topic | Chat ID dan Thread ID berbeda; isi ID topic yang benar dan pastikan topic masih tersedia |
| `can't parse entities` | Periksa format pesan custom terhadap Parse mode; mulai dari pesan/template bawaan |
| `429 Too Many Requests` | Kurangi pesan berulang dan ikuti waktu retry yang diberikan layanan |

Rujukan: [troubleshooting DBackup Telegram](https://docs.dbackup.app/user-guide/notifications/telegram#troubleshooting) dan [Telegram Bot API](https://core.telegram.org/bots/api).

### 7.2 Slack

| Gejala | Pemeriksaan / tindakan |
| --- | --- |
| Tidak dapat membuat/memasang app | Periksa izin anggota dan proses persetujuan app pada workspace |
| `invalid_token`, `no_service`, atau `no_active_hooks` | Webhook salah, dicabut, atau nonaktif; periksa app dan buat pengganti bila perlu |
| `channel_is_archived` | Tujuan diarsipkan; gunakan channel aktif dengan webhook yang sesuai |
| `channel_not_found` | Periksa tujuan webhook dan instalasi app; jangan mengandalkan override nama channel |
| `invalid_payload` | Periksa pesan custom/JSON; coba template standar terlebih dahulu |
| `action_prohibited` | Administrator workspace membatasi pengiriman/app |
| `team_disabled` | Periksa status workspace Slack |
| Pesan tetap masuk channel lama | Webhook masih terikat tujuan lama; buat/pilih webhook tujuan baru |

Periksa kode HTTP dan pesan error, bukan hanya status “Connection failed”. [Rujukan error Incoming Webhooks](https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks/#handling-errors).

### 7.3 Send test berhasil, tetapi hasil backup tidak dikirim

Periksa job yang benar, template/channel terpasang, kategori hasil aktif, serta waktu run terakhir. Lalu periksa **History** dan log aplikasi dari folder deployment:

```bash
docker compose ps
docker compose logs --tail=100 dbackup
```

Hasil log dapat memuat detail operasional; periksa lokal dan redaksi rahasia sebelum membagikannya. Jika ada timeout/DNS/TLS error, periksa akses keluar dari server/container, firewall, proxy, waktu server, dan sertifikat CA. Keberhasilan dari laptop tidak membuktikan container server dapat menjangkau layanan yang sama.

## 8. Pemeliharaan kredensial dan penerima

- Simpan Bot Token dan webhook hanya pada field secret/Vault. Batasi anggota grup/channel karena pesan dapat memuat nama database, job, destination, dan error.
- Jangan memasukkan dump database, password, kunci enkripsi, atau URL akses backup bertanda tangan ke pesan/template.
- Jika token Telegram bocor, cabut/ganti melalui BotFather, perbarui profil `TOKEN`, lalu uji ulang.
- Jika webhook Slack bocor, cabut/ganti webhook pada Slack App, perbarui profil `WEBHOOK`, lalu uji ulang.
- Setelah rotasi, periksa job/template yang menggunakan profil tersebut dan jalankan tes sesuai kebutuhan. Mengganti secret di Vault tidak memerlukan restart Docker.

Panduan ini tidak membuat bot/app, memasang koneksi, atau mengirim pesan pada akun Anda. Penyiapan dan **Send test** dilakukan administrator melalui langkah di atas.
