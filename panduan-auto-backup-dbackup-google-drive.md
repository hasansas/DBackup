# Auto Backup PostgreSQL dengan DBackup dan Google Drive

**Ditinjau:** 18 Desember 2026

**Acuan:** [DBackup v5.1.0](https://github.com/Skyfay/DBackup/tree/v5.1.0) dan [konfigurasi deployment DBackup](README.md)

**Tujuan:** backup terjadwal, upload arsip terkompresi ke Google Drive, dan penghapusan backup lama dengan masa simpan `X` hari, misalnya 7 hari.

Instalasi dijelaskan singkat di sini. Konfigurasi Docker, `.env`, port, kunci, dan pembaruan manual tersedia di [README.md](README.md). Panduan ini berfokus pada penggunaan dashboard dan pengelolaan file backup.

Panduan berlaku untuk aplikasi Anda, dengan contoh konsisten berikut:

| Pengaturan | Nilai contoh |
| --- | --- |
| Nama aplikasi | `RESTful-API` |
| Database PostgreSQL | `appdb` |
| Role khusus dump | `app_dump` |
| Folder deployment DBackup | `/srv/DBackup` |
| Folder dasar Google Drive | `Backups/RESTful-API` |
| Nama job | `appdb-daily` |
| Prefix nama file | `appdb_daily_` |

Ganti nilai contoh sesuai deployment Anda. Nama profil Vault, source, destination, dan OAuth app adalah label di dashboard; label tidak membuat database atau akun baru. Untuk aplikasi lain, buat koneksi/job yang sesuai dan gunakan folder/prefix retensi terpisah. Script cleanup dalam panduan ini khusus **FULL backup PostgreSQL**, bukan seluruh jenis backup yang didukung DBackup.

## 1. Alur dan keputusan awal

```mermaid
flowchart TD
    A[Scheduler DBackup] --> B[Dump PostgreSQL]
    B --> C[Kompresi dan enkripsi bila diaktifkan]
    C --> D[Upload arsip dan metadata ke Google Drive]
    D --> E[Periksa hasil dan notifikasi]
    E --> F[Retensi bawaan atau satu pembersih eksternal]
    F --> G[Backup lama dihapus sesuai kebijakan]
```

[DBackup](https://docs.dbackup.app/) sudah memiliki [retensi otomatis](#6-penghapusan-otomatis-bawaan-dbackup). Jika yang dibutuhkan adalah menyimpan **7 backup sukses terbaru**, gunakan fitur bawaan. Jika persyaratannya adalah menghapus berdasarkan **umur lebih dari 7 × 24 jam**, gunakan salah satu dari dua opsi eksternal di [bagian 7](#7-dua-opsi-eksternal-untuk-batas-umur-x-hari): [Google Apps Script](#71-opsi-1--google-apps-script) atau [rclone](#72-opsi-2--rclone). Jangan mengaktifkan keduanya pada folder yang sama.

### 1.1 Perbedaan format `.tar.gz` dan hasil DBackup

Pada v5.1.0, hasil backup berupa `.tar` dengan dump atau entri yang dikompresi di dalamnya. PostgreSQL menggunakan custom dump `pg_dump -Fc`, yang bisa dikompresi langsung oleh PostgreSQL. Karena itu memilih Gzip tidak selalu menghasilkan nama file `.tar.gz`. Mengaktifkan enkripsi juga tidak berarti nama arsip harus berakhir `.enc`.

Kebutuhan arsip terkompresi tetap dapat dipenuhi dengan format ini. **Jika ekstensi `.tar.gz` merupakan persyaratan wajib dari sistem lain, alur standar DBackup belum memenuhi persyaratan tersebut secara langsung.** Mengganti nama `.tar` menjadi `.tar.gz` tidak mengubah format. Konversi tambahan di luar DBackup perlu dirancang dan diuji terpisah; panduan ini mempertahankan format asli agar restore tetap kompatibel. [Kompresi DBackup](https://docs.dbackup.app/user-guide/security/compression), [format arsip pada source v5.1.0](https://github.com/Skyfay/DBackup/blob/v5.1.0/src/lib/archive/format.ts).

### 1.2 Bedakan jumlah backup dari umur backup

| Kebijakan | Arti | Ketika backup harian gagal beberapa hari |
| --- | --- | --- |
| Simple: 7 | Menyimpan 7 backup terbaru yang memenuhi kebijakan | Backup berumur lebih dari 7 hari bisa tetap ada |
| Smart: Daily 7, tier lain 0 | Rotasi satu backup per bucket hari yang memiliki backup | Bukan batas umur kalender yang ketat |
| Umur: 7 hari | Kandidat dihapus jika timestamp backup lebih tua dari sekarang dikurangi 168 jam | Bisa menghapus seluruh backup jika tidak ada backup baru selama lebih dari 7 hari |

Contoh kebijakan umur: jika pemeriksaan dilakukan 17 Desember 2026 pukul 03.30 WIB, batasnya 10 Desember 2026 pukul 03.30 WIB. Backup yang lebih tua dari batas tersebut menjadi kandidat. Penghapusan terjadi saat pembersih berjalan, bukan tepat pada detik backup mencapai usia 7 hari.

## 2. Ringkasan instalasi

1. Siapkan [Docker](https://docs.docker.com/get-started/get-docker/) dan [Docker Compose](https://docs.docker.com/compose/install/) pada server yang selalu aktif.
2. Ikuti [README DBackup](README.md) untuk membuat `.env`, mengisi kunci, memilih Docker context, dan memilih host/port.
3. Jalankan dari direktori instalasi:

   ```bash
   docker compose config --quiet
   docker compose up -d
   docker compose ps
   ```

4. Buka alamat yang sama persis dengan `BETTER_AUTH_URL`, lalu login atau buat akun pertama. Contoh lokal dapat berupa `http://localhost:3377` jika `DISABLE_HTTPS=true`, atau HTTPS jika TLS langsung diaktifkan. Gunakan HTTPS/VPN/SSH tunnel untuk akses server sesuai deployment.
5. Simpan cadangan konfigurasi dan kunci di tempat aman. Jangan membuat ulang kunci setiap kali container dijalankan.

Database internal SQLite DBackup berbeda dari database PostgreSQL yang akan dicadangkan. Koneksi PostgreSQL sumber dibuat melalui dashboard.

## 3. Siapkan sumber PostgreSQL

### 3.1 Buat akun khusus dump

Gunakan akun seperti `app_dump` dengan `CONNECT`, `USAGE` schema, dan `SELECT` pada tabel/sequences yang dibutuhkan. Sertakan [default privileges](https://www.postgresql.org/docs/current/sql-alterdefaultprivileges.html) untuk objek baru dan periksa [RLS](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)/[large objects](https://www.postgresql.org/docs/current/largeobjects.html). Minta administrator PostgreSQL membuat role dan memberikan [hak akses yang sesuai melalui GRANT](https://www.postgresql.org/docs/current/sql-grant.html) pada database serta schema sumber.

Akun dump tidak perlu diberi izin menulis hanya untuk backup normal. Gunakan akun lain untuk restore ke database uji.

### 3.2 Tambahkan credentials dan source

**Jika error yang muncul adalah `connection to server at "localhost" ... port 5432 failed: Connection refused`:** pada mode Direct dalam Docker, `localhost` menunjuk ke container DBackup sendiri. Tidak ada PostgreSQL yang menerima koneksi pada alamat tersebut. Pilih Host sesuai lokasi PostgreSQL pada [bagian C](#c-tentukan-host-dan-port-berdasarkan-lokasi-postgresql). Error ini terjadi sebelum pemeriksaan username/password, sehingga mengganti password atau nama profil belum menyelesaikannya.

Contoh berikut memakai database `appdb` dan akun PostgreSQL `app_dump`. Ganti keduanya dengan nama yang benar pada server Anda. Nama profil Vault dan nama koneksi boleh ditentukan sendiri; keduanya tidak membuat database atau akun PostgreSQL baru.

#### A. Bedakan nama profil, username, dan nama database

| Istilah | Contoh | Artinya |
| --- | --- | --- |
| Name di Vault | `RESTful-API dump login` | Label untuk mengenali profil credentials di dashboard |
| Username di Vault | `app_dump` | Nama role PostgreSQL yang sudah dibuat pada [langkah 3.1](#31-buat-akun-khusus-dump) |
| Password di Vault | Password PostgreSQL milik `app_dump` | Password yang ditetapkan ketika role dibuat atau diubah |
| Name / Connection name di source | `RESTful-API PostgreSQL Local` | Label koneksi yang nanti dipilih ketika membuat job |
| Nama database | `appdb` | Database yang akan dicadangkan; dipilih pada pengaturan job |

Contoh: profil Vault bernama `RESTful-API dump login` menyimpan username `app_dump`. Source bernama `RESTful-API PostgreSQL Local` menggunakan profil itu untuk menghubungi server PostgreSQL. Job kemudian memilih source tersebut dan database `appdb`.

#### B. Buat profil credentials di Vault

1. Login ke dashboard DBackup.
2. Buka **Vault → Credentials**, lalu pilih pembuatan credential baru. Jika diminta tipe, pilih **Username / Password** (`USERNAME_PASSWORD`).
3. Isi form berikut:

   | Field | Isi contoh | Penjelasan |
   | --- | --- | --- |
   | Name | `RESTful-API dump login` | Bebas; gunakan label yang mudah dibedakan dari aplikasi lain |
   | Description | `Akun PostgreSQL untuk backup database RESTful-API` | Opsional |
   | Username | `app_dump` | Harus sama persis dengan role pada PostgreSQL |
   | Password | Password PostgreSQL akun `app_dump` | Masukkan nilai aslinya, tanpa menambahkan tanda kutip SQL |

4. Simpan profil. Pastikan `RESTful-API dump login` muncul dalam daftar credentials.

**Username/Password ini adalah login PostgreSQL.** Email/password untuk masuk dashboard DBackup, username Linux/SSH, Google OAuth, `BETTER_AUTH_SECRET`, dan `ENCRYPTION_KEY` memiliki fungsi berbeda. Jangan mengisinya ke profil ini. Jika role yang Anda buat bernama `dbackup`, isi Username dengan `dbackup`, bukan mengikuti contoh `app_dump` secara otomatis.

Jika mengedit profil yang sudah ada, isian secret dapat tampil kosong karena nilainya tidak dibaca kembali ke form. Pada v5.1.0, jika mengganti secret, masukkan kembali pasangan Username dan Password secara lengkap. [Form credentials v5.1.0](https://github.com/Skyfay/DBackup/blob/v5.1.0/src/components/settings/credential-profile-dialog.tsx), [field Username / Password](https://github.com/Skyfay/DBackup/blob/v5.1.0/src/components/settings/credential-type-fields.tsx).

#### C. Tentukan Host dan Port berdasarkan lokasi PostgreSQL

Untuk mode **Direct**, alamat berikut dilihat dari container DBackup, bukan dari browser atau komputer tempat Anda membuka dashboard.

| Lokasi PostgreSQL | Host pada source DBackup | Port | Syarat |
| --- | --- | --- | --- |
| Terpasang langsung di komputer yang menjalankan Docker Desktop | `host.docker.internal` | Port PostgreSQL pada host, biasanya `5432` | PostgreSQL menerima koneksi dari Docker Desktop |
| Terpasang langsung di host Docker Engine Linux | `host.docker.internal` setelah menambahkan mapping di bawah | Port PostgreSQL pada host | PostgreSQL listen pada alamat yang dapat dicapai container |
| Container lain pada jaringan Docker yang sama | Nama service, misalnya `postgres` | Port internal PostgreSQL, biasanya `5432` | Kedua container berada di jaringan Docker yang sama |
| Server/VPS lain | IP atau DNS server PostgreSQL yang dapat dijangkau | Port PostgreSQL yang dibuka pada server itu | Routing/VPN, firewall, dan `pg_hba.conf` mengizinkan koneksi |
| Container PostgreSQL pada jaringan terpisah, diakses melalui published port host Docker Desktop | `host.docker.internal` | Published port PostgreSQL pada host | Misalnya mapping `5433:5432` berarti isi Port `5433` |

Host diisi hostname/IP saja, misalnya `host.docker.internal` atau `db.internal.example.com`; jangan tambahkan `http://`, `https://`, path, atau `:5432`. Port diisi pada field terpisah. `3377` pada `http://localhost:3377` adalah port dashboard DBackup, bukan port PostgreSQL.

**Contoh untuk PostgreSQL yang terpasang langsung di komputer Anda dan DBackup pada Docker Desktop:**

```text
How DBackup connects: Direct
Host:                 host.docker.internal
Port:                 5432
Login:                RESTful-API dump login
```

Khusus **Docker Engine Linux** yang belum mengenali `host.docker.internal`, tambahkan konfigurasi berikut di bawah service `dbackup` pada [docker-compose.yml](docker-compose.yml), lalu jalankan ulang `docker compose up -d` dari folder instalasi:

```yaml
services:
  dbackup:
    # Pertahankan pengaturan service yang sudah ada.
    extra_hosts:
      - "host.docker.internal:host-gateway"
```

Ini adalah potongan tambahan, bukan pengganti seluruh file Compose. Docker Desktop menyediakan nama host tersebut. Mapping hostname tidak otomatis mengubah pengaturan listen, firewall, atau izin PostgreSQL. [Jaringan Docker Desktop](https://docs.docker.com/desktop/features/networking/networking-how-tos/), [jaringan PostgreSQL pada DBackup](https://docs.dbackup.app/user-guide/sources/postgresql#_3-docker-network).

#### D. Buat source PostgreSQL

1. Buka **Connections → Databases → New database**, lalu pilih **PostgreSQL**. Pada versi dengan label menu berbeda, cari daftar Sources/Databases di Connections.
2. Isi bagian koneksi:

   | Field | Isi contoh | Penjelasan |
   | --- | --- | --- |
   | Name / Connection name | `RESTful-API PostgreSQL Local` | Label bebas; gunakan `RESTful-API PostgreSQL Production` jika source memang server produksi |
   | How DBackup connects | `Direct` | DBackup menghubungi port PostgreSQL melalui jaringan |
   | Host | `host.docker.internal` | Contoh untuk PostgreSQL di host Docker Desktop; sesuaikan [tabel bagian C](#c-tentukan-host-dan-port-berdasarkan-lokasi-postgresql) |
   | Port | `5432` | Sesuaikan port PostgreSQL sebenarnya |
   | Login | Pilih `RESTful-API dump login` | Profil Vault dari [bagian B](#b-buat-profil-credentials-di-vault), bukan mengetik username pada nama koneksi |
   | Extra options | Kosongkan untuk pengujian awal | Opsi tambahan untuk `pg_dump`; tidak dipakai untuk memperbaiki host/password pada Test connection |
   | Health alerts, jika ditampilkan | Aktifkan jika ingin notifikasi | Tidak menambah hak akses PostgreSQL |
   | Restore target, jika ditampilkan | Matikan untuk source khusus backup | Menghindari source ditawarkan sebagai tujuan restore; restore memakai akun/target terpisah |

3. Klik **Test connection**.
4. Jika berhasil, dashboard menampilkan pesan sukses dan versi PostgreSQL. Klik **Create database** atau tombol simpan yang tersedia. Istilah tombol ini menyimpan konfigurasi source di DBackup, bukan menjalankan `CREATE DATABASE` pada PostgreSQL.
5. Saat membuat job pada [bagian 5](#5-buat-job-harian-dan-jalankan-backup-pertama), pilih source `RESTful-API PostgreSQL Local`, lalu pilih database `appdb` secara eksplisit. Form source PostgreSQL pada v5.1.0 tidak memiliki field pemilihan database; pemilihan tersebut dilakukan di job.

Jika ingin **Over SSH**, gunakan profil database `USERNAME_PASSWORD` yang sama dan profil `SSH_KEY` tambahan untuk login server. Host PostgreSQL pada mode itu dilihat dari server SSH: `127.0.0.1` benar jika PostgreSQL berjalan langsung pada server SSH tersebut. Jalankan **Test SSH** dahulu; setelah berhasil, jalankan **Test connection** database. Perintah diagnosis container pada [bagian E](#e-jika-test-connection-gagal) ditujukan untuk mode Direct. [Pengaturan koneksi dan mode SSH](https://docs.dbackup.app/user-guide/sources/postgresql#configuration), [form source v5.1.0](https://github.com/Skyfay/DBackup/blob/v5.1.0/src/components/adapter/database-form-sections.tsx).

#### E. Jika Test connection gagal

**1. Baca bagian error setelah `Connection failed`.** Arti beberapa pesan yang umum:

| Pesan | Arti dan tindakan |
| --- | --- |
| `localhost (::1)` / `127.0.0.1`, lalu `Connection refused` | DBackup mencoba PostgreSQL di dalam container sendiri. Ubah Host berdasarkan [bagian C](#c-tentukan-host-dan-port-berdasarkan-lokasi-postgresql) |
| `could not translate host name` / `Name or service not known` | Hostname tidak dikenali. Periksa ejaan, mapping host Linux, atau jaringan bersama untuk nama service Docker |
| `Connection refused` pada IP/host yang sudah benar | Tidak ada listener yang dapat menerima koneksi pada port itu, atau koneksi ditolak. Periksa service PostgreSQL, port, `listen_addresses`, published port, dan firewall |
| `Connection timed out` / `No route to host` | Jalur jaringan, VPN, routing, atau firewall bermasalah. Periksa akses dari container DBackup ke server PostgreSQL |
| `password authentication failed for user` | Server sudah terjangkau. Periksa Username dan Password pada profil Vault yang benar-benar dipilih source |
| `role ... does not exist` | Username tidak ada pada server PostgreSQL yang dituju; periksa akun dan apakah source mengarah ke server yang benar |
| `no pg_hba.conf entry for host ...` | Server sudah terjangkau, tetapi belum mengizinkan kombinasi IP klien, role, database, atau jenis koneksi SSL. Gunakan IP yang ditampilkan error saat meninjau aturan |
| `permission denied for database postgres` atau `template1` | Periksa akses database untuk pengujian pada langkah 3 di bawah |
| Error sertifikat / SSL required | Cocokkan koneksi dengan kebijakan TLS server; periksa CA/sertifikat atau jalur koneksi yang diwajibkan penyedia database |
| `permission denied for schema/table/sequence` ketika dump berjalan | Koneksi berhasil, tetapi hak baca objek belum lengkap. Kembali ke [langkah 3.1](#31-buat-akun-khusus-dump) |

**2. Uji dari container yang sama dengan DBackup.** Berhasil terhubung melalui DBeaver pada komputer host belum membuktikan container dapat terhubung. Untuk contoh PostgreSQL di host Docker Desktop:

```bash
cd /srv/DBackup
docker compose ps
docker compose exec -e PGCONNECT_TIMEOUT=10 dbackup psql -h host.docker.internal -p 5432 -U app_dump -d appdb -W -c 'SELECT current_database(), current_user, version();'
```

Ganti Host, Port, Username, dan nama database sesuai source Anda. Ketik password PostgreSQL ketika diminta; karakter password tidak ditampilkan. Perintah `SELECT` ini hanya membaca informasi koneksi. Jika berhasil, hasilnya harus menunjukkan database dan role yang diharapkan. Jika gagal, perbaiki error jaringan/autentikasi yang ditampilkan sebelum mengulangi pengujian di dashboard.

Jika masih `Connection refused`, periksa PostgreSQL pada **server tempat PostgreSQL berjalan**, bukan pada container DBackup. Pada instalasi Ubuntu, `pg_lsclusters` membantu memastikan cluster, port, dan status yang benar. Periksa nilai `SHOW listen_addresses;` dan `SHOW port;` melalui sesi admin PostgreSQL. Setelah perubahan, restart/reload sesuai jenis pengaturan; periksa [aturan autentikasi jaringan PostgreSQL](https://www.postgresql.org/docs/current/auth-pg-hba-conf.html). Batasi akses ke alamat/jaringan DBackup yang diperlukan.

**3. Jika database aplikasi bisa diakses tetapi Test connection DBackup masih gagal, uji database `postgres`.** Pada source v5.1.0, pengujian mencoba `postgres`, kemudian `template1`; database aplikasi belum dipilih dalam form source. Karena error terakhir bisa menyebut `template1`, periksa juga hasil akses ke `postgres`. [Pemilihan database untuk pengujian v5.1.0](https://github.com/Skyfay/DBackup/blob/v5.1.0/src/lib/adapters/database/postgres/args.ts), [implementasi Test connection](https://github.com/Skyfay/DBackup/blob/v5.1.0/src/lib/adapters/database/postgres/connection.ts).

```bash
docker compose exec -e PGCONNECT_TIMEOUT=10 dbackup psql -h host.docker.internal -p 5432 -U app_dump -d postgres -W -c 'SELECT current_database(), current_user;'
```

Sesuaikan alamat dan port seperti pada pengujian sebelumnya. Jika akses ke `postgres` memang ditolak, minta admin PostgreSQL memberikan hak koneksi berikut, dari sesi admin yang terhubung ke cluster yang benar:

```sql
GRANT CONNECT ON DATABASE postgres TO app_dump;
```

Grant ini hanya memberi izin terhubung ke database `postgres`; tidak memberi izin membaca seluruh tabel atau menjadikan akun superuser. Pada banyak instalasi, izin ini sudah tersedia melalui `PUBLIC` sehingga tidak perlu ditambahkan lagi. Aturan `pg_hba.conf` tetap berlaku. Jika aturan saat ini hanya mengizinkan database `appdb`, tambahkan izin khusus database `postgres` untuk role dan IP klien DBackup yang sama. Contoh untuk server yang menggunakan TLS:

```conf
# Ganti DBACKUP_CLIENT_IP dengan alamat IPv4 sumber yang dilihat PostgreSQL.
hostssl    postgres    app_dump    DBACKUP_CLIENT_IP/32    scram-sha-256
```

Sesuaikan jenis `host`/`hostssl` dengan kebijakan jaringan/TLS server dan perhatikan urutan aturan karena PostgreSQL memakai aturan pertama yang cocok. Setelah perubahan `pg_hba.conf`, admin dapat menjalankan `SELECT pg_reload_conf();`, lalu menguji ulang. Tidak perlu memberi `SUPERUSER`, akses tulis, atau akses ke semua database untuk mengatasi pengujian ini.

**4. Ulangi dari UI dan verifikasi backup.** Bila kedua perintah `psql` berhasil, periksa kembali bahwa source memakai host/port yang sama dan profil Vault dengan Username/Password yang sama. Jalankan **Test connection**, simpan source, lalu jalankan satu job manual untuk database aplikasi. Test connection yang berhasil belum memastikan semua tabel dapat di-dump; verifikasi hasil backup dan restore uji sebagaimana [bagian 5.3](#53-jalankan-manual-dan-verifikasi).

Jika pesan UI masih kurang jelas, periksa `docker compose logs --tail=100 dbackup`. Detail kegagalan `psql` juga dapat berada pada pesan hasil Test connection di browser dan tidak selalu tercetak di log container. Saat meminta bantuan, sertakan pesan lengkap, mode Direct/SSH, lokasi PostgreSQL, serta host/port yang dipakai; jangan sertakan password, secret Vault, atau isi `.env`.

## 4. Hubungkan Google Drive

### 4.1 Siapkan folder dan akun

Gunakan akun Google khusus backup jika memungkinkan. Buka [Google Drive](https://drive.google.com/), lalu buat folder dasar, misalnya `Backups/RESTful-API`. Tujuan DBackup menunjuk ke folder dasar ini; DBackup membuat subfolder sesuai nama job.

Jangan mencampur backup beberapa aplikasi dengan dokumen pribadi di folder yang sama. Akun pembersih harus dapat menghapus file yang dibuat DBackup. Contoh skrip Google Apps Script di panduan ini ditujukan untuk folder **My Drive** yang dimiliki akun pelaksana; Shared Drive membutuhkan pengujian dan penyesuaian tersendiri.

### 4.2 Buat OAuth untuk DBackup

1. Buka [Google Cloud Console](https://console.cloud.google.com/) dan [buat/pilih project](https://developers.google.com/workspace/guides/create-project).
2. Aktifkan [Google Drive API](https://console.cloud.google.com/apis/library/drive.googleapis.com) pada project yang dipilih.
3. Konfigurasikan [consent screen / Google Auth Platform](https://console.cloud.google.com/auth/overview) dan tipe pengguna yang sesuai. Jalur menu dan contoh isian dijelaskan pada [bagian 4.2.1](#421-masuk-ke-pengaturan-consent-di-google-cloud-console).
4. Buka [Google Auth Platform → Clients](https://console.cloud.google.com/auth/clients), lalu buat OAuth client tipe **Web application**. Lihat [panduan OAuth untuk aplikasi web](https://developers.google.com/identity/protocols/oauth2/web-server).
5. Tambahkan redirect URI sesuai URL DBackup. Contoh lokal HTTP:

   ```text
   http://localhost:3377/api/adapters/google-drive/callback
   ```

   Untuk domain HTTPS, gunakan alamat domain yang sama dengan `BETTER_AUTH_URL`. URL, skema, port, dan path harus cocok.
6. Simpan Client ID dan Client Secret secara aman.
7. Periksa izin saat layar persetujuan Google muncul setelah menekan **Authorize** di DBackup, sebagaimana [bagian 4.2.2](#422-menampilkan-dan-memeriksa-layar-persetujuan-google-dari-dbackup). Source v5.1.0 meminta `drive.file` dan `drive.readonly`; izin baca ini lebih luas daripada file yang dibuat DBackup saja. Ikuti kebutuhan scope versi yang digunakan. [Source OAuth Google Drive](https://github.com/Skyfay/DBackup/blob/v5.1.0/src/app/api/adapters/google-drive/auth/route.ts).

Jika consent screen External masih **Testing**, tambahkan akun sebagai test user pada [Google Auth Platform → Audience](https://console.cloud.google.com/auth/audience). Refresh token untuk akses Drive dapat kedaluwarsa setelah tujuh hari pada mode ini. Tinjau publishing/verifikasi yang berlaku sebelum mengandalkan backup tanpa pengawasan. [Kebijakan token Google](https://developers.google.com/identity/protocols/oauth2#expiration).

#### 4.2.1 Masuk ke pengaturan consent di Google Cloud Console

**Pengaturan consent** dikelola di Google Cloud Console oleh pengelola project. **Layar consent** adalah halaman persetujuan yang dilihat pemilik akun Google saat DBackup meminta akses. Berikut cara membuka pengaturannya:

1. Buka [Google Cloud Console](https://console.cloud.google.com/), lalu pilih project yang menyimpan OAuth Client ID DBackup pada pemilih project di bagian atas.
2. Klik **☰ → Google Auth Platform → Branding** atau buka [Branding](https://console.cloud.google.com/auth/branding). Pada tampilan lama, jalurnya **☰ → APIs & Services → OAuth consent screen**; halaman tersebut dapat mengarahkan Anda ke Google Auth Platform.
3. Jika belum dikonfigurasi, klik **Get started**. Contoh isian:

   | Isian | Contoh / pilihan |
   | --- | --- |
   | App name | `DBackup RESTful-API` — nama yang nanti terlihat pada layar persetujuan Google |
   | User support email | Email pengelola backup yang dapat dihubungi |
   | Audience | `External` untuk akun Gmail pribadi; `Internal` jika tersedia dan hanya dipakai dalam organisasi Google Workspace terkait |
   | Contact information | Email pengelola project yang menerima pemberitahuan Google |

   Selesaikan tahapan **Next**, tinjau persyaratan Google, lalu **Create**. Jika project sudah dikonfigurasi, tinjau data pada **Branding** dan **Audience** tanpa membuat project baru.
4. Buka [Audience](https://console.cloud.google.com/auth/audience). Untuk **External → Testing**, cari **Test users → Add users**, masukkan email akun Google yang menyimpan backup, lalu **Save**. Ini adalah akun yang nanti dipilih saat Authorize.
5. Buka **Google Auth Platform → Data Access** atau langsung [Data Access](https://console.cloud.google.com/auth/scopes). Klik **Add or remove scopes**, lalu tambahkan kedua scope untuk DBackup v5.1.0 berikut. Cari nama/URI scope; jika tidak muncul, gunakan kolom penambahan scope manual apabila tersedia.

   | Scope yang dicari / ditambahkan | Arti akses |
   | --- | --- |
   | `https://www.googleapis.com/auth/drive.file` | Membuat file dan mengelola file yang dibuat atau diberi akses kepada aplikasi |
   | `https://www.googleapis.com/auth/drive.readonly` | Melihat dan mengunduh semua file Google Drive yang dapat diakses akun, termasuk file di luar yang dibuat DBackup |

6. Klik **Update** jika ditampilkan, lalu **Save**. Pastikan kedua scope tercantum pada Data Access; kategori scope bisa berbeda karena luas izinnya.
7. Buka [Clients](https://console.cloud.google.com/auth/clients). Pastikan Client ID yang dipakai di Vault DBackup berasal dari project ini; pada client tipe **Web application**, periksa **Authorized redirect URIs** sesuai langkah 5 di atas.

Jalur menu resmi dijelaskan pada [konfigurasi OAuth consent Google](https://developers.google.com/workspace/guides/configure-oauth-consent); arti scope tersedia pada [cakupan izin Google Drive](https://developers.google.com/workspace/drive/api/guides/api-specific-auth). Menambahkan scope di Data Access tidak langsung menghubungkan akun Google atau memberikan izin ke DBackup; akun tetap harus menyetujui permintaan melalui **Authorize**.

#### 4.2.2 Menampilkan dan memeriksa layar persetujuan Google dari DBackup

Alurnya: **isi destination → buat/pilih OAuth app → Authorize → setujui di Google → pilih folder → Test connection → simpan destination**. Membuat OAuth app hanya menyimpan credentials; akun Google baru terhubung setelah Authorize selesai.

##### A. Siapkan Client ID dan Client secret dari Google

1. Buka [Google Cloud Console → Google Auth Platform → Clients](https://console.cloud.google.com/auth/clients) dan pilih project DBackup.
2. Klik client tipe **Web application** yang sudah dibuat pada [bagian 4.2](#42-buat-oauth-untuk-dbackup).
3. Siapkan **Client ID** dan **Client secret** milik client yang sama. Jika secret tidak ditampilkan kembali, gunakan salinan yang disimpan saat pembuatan client atau ikuti pengelolaan secret pada halaman client.
4. Periksa **Authorized redirect URIs**. Untuk contoh instalasi lokal dengan `BETTER_AUTH_URL=http://localhost:3377`, nilainya:

   ```text
   http://localhost:3377/api/adapters/google-drive/callback
   ```

Client ID bukan Project ID, Project number, atau API key. Client secret bukan password Gmail atau password login DBackup. [Credentials OAuth aplikasi web Google](https://developers.google.com/identity/protocols/oauth2/web-server#creatingcred).

##### B. Buka form destination Google Drive

1. Di dashboard DBackup, buka **Connections → Destinations → New destination → Google Drive**. Jika destination sudah ada, buka untuk mengeditnya.
2. Pada bagian **Connection**, isi:

   | Field / kontrol | Contoh pengisian | Penjelasan |
   | --- | --- | --- |
   | Name | `Google Drive RESTful-API` | Nama tujuan penyimpanan di DBackup; bebas ditentukan |
   | OAuth app | Pilih `Google OAuth DBackup RESTful-API` jika sudah tersedia | Ini profil credentials Vault, bukan pilihan akun Gmail |
   | New di sebelah OAuth app | Klik jika profil belum ada | Membuka form **New OAuth app** pada langkah C |

3. Jika profil yang benar sudah tersedia, langsung lanjutkan ke langkah D. Jika belum, buat profil berikut terlebih dahulu. [Form destination v5.1.0](https://github.com/Skyfay/DBackup/blob/v5.1.0/src/components/adapter/storage-form-sections.tsx), [tombol New dan pemilihan profil](https://github.com/Skyfay/DBackup/blob/v5.1.0/src/components/adapter/credential-picker.tsx).

##### C. Isi form New OAuth app

Klik **New** di sebelah field **OAuth app**. Form yang terbuka menyimpan profil Vault tipe `OAUTH`; tipe sudah ditentukan otomatis jika dibuka dari destination Google Drive.

| Field pada New OAuth app | Contoh pengisian | Diambil dari / artinya |
| --- | --- | --- |
| Name | `Google OAuth DBackup RESTful-API` | Label profil credentials di Vault; bebas ditentukan |
| Description | `OAuth Google Drive untuk backup RESTful-API` | Keterangan opsional agar profil mudah dikenali |
| Client ID | `123456789012-contoh.apps.googleusercontent.com` | **Contoh format saja**; ganti dengan Client ID asli dari client Web application di Google Cloud Console |
| Client secret | `GOCSPX-CONTOH_BUKAN_SECRET_ASLI` | **Contoh format saja**; ganti dengan Client secret asli dari client Google yang sama |

Contoh susunan form:

```text
New OAuth app

Name:          Google OAuth DBackup RESTful-API
Description:   OAuth Google Drive untuk backup RESTful-API
Client ID:     [tempel Client ID asli dari Google Cloud Console]
Client secret: [tempel Client secret asli dari client yang sama]

[Cancel]  [Create OAuth app]
```

1. Tempel nilai asli Client ID dan Client secret tanpa menambahkan tanda kutip atau spasi di awal/akhir. Nilai contoh di atas tidak dapat digunakan untuk login.
2. Klik **Create OAuth app**. Pada v5.1.0, profil baru otomatis dipilih pada field **OAuth app** di form destination. Pastikan yang tampil adalah `Google OAuth DBackup RESTful-API`.
3. Form ini tidak meminta email, password Gmail, Folder ID, scope, redirect URI, atau refresh token. Email dipilih di halaman Google, Folder ID di form destination, sedangkan scope dan redirect URI disiapkan sebagaimana [bagian 4.2](#42-buat-oauth-untuk-dbackup). Refresh token ditambahkan otomatis setelah otorisasi berhasil.

Profil yang dibuat juga tersimpan di **Vault → Credentials**. Alternatifnya, buat credential tipe `OAUTH` dari Vault, lalu pilih profil tersebut pada destination. Jika membuat dari Vault, judul dialog dapat berbeda, tetapi field Client ID dan Client secret tetap sama. [Field form OAuth v5.1.0](https://github.com/Skyfay/DBackup/blob/v5.1.0/src/components/settings/credential-type-fields.tsx), [form dan tombol penyimpanan profil](https://github.com/Skyfay/DBackup/blob/v5.1.0/src/components/settings/credential-profile-dialog.tsx).

##### D. Klik Authorize dan periksa persetujuan Google

1. Kembali ke form destination dan pastikan **OAuth app = Google OAuth DBackup RESTful-API**.
2. Klik **Authorize** pada kotak status di bawah pilihan OAuth app. DBackup membuka jendela Google. Jika tidak muncul, izinkan popup dari alamat dashboard DBackup, lalu coba lagi.
3. Pilih akun Google yang menyimpan folder backup. Contoh `backup@example.com` hanya ilustrasi; gunakan akun Anda sendiri. Pada mode External Testing, akun itu harus terdaftar sebagai test user di [Google Auth Platform → Audience](https://console.cloud.google.com/auth/audience).
4. Periksa informasi di halaman Google:

   | Yang diperiksa | Contoh yang diharapkan |
   | --- | --- |
   | Nama aplikasi | `DBackup RESTful-API`, mengikuti App name pada [Branding](https://console.cloud.google.com/auth/branding) |
   | Akun Google | Akun pemilik folder backup yang Anda pilih |
   | Izin mengelola file aplikasi | Sesuai cakupan `drive.file` |
   | Izin melihat/mengunduh file Drive | Sesuai cakupan `drive.readonly`; mencakup akses baca yang lebih luas |

   Teks Google dapat diterjemahkan atau dikelompokkan dan tidak selalu menampilkan nama scope secara literal. Lihat [tabel scope pada bagian 4.2.1](#421-masuk-ke-pengaturan-consent-di-google-cloud-console) untuk arti aksesnya. Nama aplikasi di Google berbeda fungsinya dari label profil Vault `Google OAuth DBackup RESTful-API` dan nama destination `Google Drive RESTful-API`.
5. Jika aplikasi dan izinnya sesuai, selesaikan persetujuan menggunakan **Continue / Allow / Izinkan** yang ditampilkan. Jika tersedia pilihan izin, pastikan kedua akses yang dibutuhkan disetujui.
6. Setelah callback selesai, jendela Google biasanya tertutup dan status pada form DBackup berubah menjadi **Authorized**. Status ini menandakan otorisasi akun berhasil; destination tetap perlu diuji dan disimpan. Jika sebelumnya sudah terhubung tetapi scope berubah, klik **Authorize again** untuk memperbarui persetujuan.

##### E. Pilih folder, uji, lalu simpan destination

1. Buka bagian **Location** pada form destination. Pada **Folder ID**, tempel ID folder dasar backup atau gunakan tombol pemilih folder setelah Authorized.
2. Contoh folder dasar `Backups/RESTful-API` di [Google Drive](https://drive.google.com/) mempunyai URL ilustrasi berikut:

   ```text
   https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUvWxYz
   ```

   Maka contoh isian **Folder ID** adalah `1AbCdEfGhIjKlMnOpQrStUvWxYz`. Ganti dengan ID folder Anda sendiri; jangan memasukkan URL lengkap atau nama `Backups/RESTful-API`. Untuk destination DBackup, gunakan folder dasar; DBackup membuat subfolder job. Folder job untuk skrip retensi dipilih terpisah pada [bagian 7](#7-dua-opsi-eksternal-untuk-batas-umur-x-hari).
3. Periksa ringkasan form sebelum menyimpan:

   ```text
   Name:        Google Drive RESTful-API
   OAuth app:   Google OAuth DBackup RESTful-API
   Status:      Authorized
   Folder ID:   [ID folder dasar backup Anda]
   ```

4. Klik **Test connection**. Jika berhasil, klik **Create destination** untuk destination baru, atau tombol simpan untuk perubahan destination yang sudah ada.
5. Pastikan `Google Drive RESTful-API` muncul pada daftar Destinations. Berikutnya pilih destination ini pada [job backup harian](#52-isi-job).

##### F. Jika proses tidak berhasil

| Gejala | Yang diperiksa |
| --- | --- |
| `No OAuth app picked yet` | Pilih profil pada OAuth app atau buat melalui New; mengisi Name destination saja belum cukup |
| Tombol New tidak tersedia | Akun DBackup memerlukan izin membuat credentials di Vault; gunakan akun dengan kewenangan tersebut atau profil yang sudah disediakan admin |
| `invalid_client` / Client ID atau secret ditolak | Pastikan memakai Client ID dan Client secret asli dari client Web application yang sama, bukan nilai contoh, API key, atau client rclone |
| `redirect_uri_mismatch` | Cocokkan Authorized redirect URIs pada client Google dengan `BETTER_AUTH_URL` ditambah `/api/adapters/google-drive/callback`, termasuk skema dan port |
| `access_denied` / akun tidak dapat mengotorisasi | Periksa test user, audience, dan kebijakan Google Workspace jika digunakan |
| Authorized tetapi folder tidak ditemukan / Test connection gagal | Periksa Folder ID, akun yang dipilih, akses akun ke folder, serta izin Drive yang disetujui |

Alur destination mengikuti [panduan Google Drive DBackup](https://docs.dbackup.app/user-guide/destinations/google-drive#setup-guide); status otorisasi dapat diperiksa pada [implementasi UI OAuth v5.1.0](https://github.com/Skyfay/DBackup/blob/v5.1.0/src/components/adapter/oauth-authorization.tsx).

Scope yang benar-benar diminta ditentukan oleh kode DBackup saat membuat URL otorisasi. Menghapus `drive.readonly` dari daftar Data Access saja tidak mengubah permintaan pada source v5.1.0. [Source scope dan proses consent v5.1.0](https://github.com/Skyfay/DBackup/blob/v5.1.0/src/app/api/adapters/google-drive/auth/route.ts), [alur Authorize destination Google Drive](https://docs.dbackup.app/user-guide/destinations/google-drive#setup-guide).

### 4.3 Buat destination di dashboard

1. Buka **Connections → Destinations → New destination → Google Drive**.
2. Beri nama, misalnya `Google Drive RESTful-API`.
3. Buat/pilih profil **OAUTH** yang menyimpan Client ID dan Client Secret.
4. Klik **Authorize**, pilih akun Google, dan setujui akses yang sesuai. Ikuti [langkah pemeriksaan layar consent](#422-menampilkan-dan-memeriksa-layar-persetujuan-google-dari-dbackup) jika belum jelas dari mana proses ini dimulai.
5. Pastikan status **Authorized**.
6. Pilih folder dasar atau isi **Folder ID**. ID adalah bagian setelah `/folders/` pada URL folder Google Drive.
7. Klik **Test connection**, lalu simpan destination.

Jangan memakai nama folder sebagai Folder ID. [Panduan destination Google Drive](https://docs.dbackup.app/user-guide/destinations/google-drive).

## 5. Buat job harian dan jalankan backup pertama

### 5.1 Atur waktu scheduler

Pada **Settings → General**, pilih **Scheduler Timezone / Time zone** `Asia/Jakarta`. Pengaturan `TZ` di Docker mengatur proses/log; jadwal DBackup mengikuti pengaturan scheduler di UI. [Panduan timezone](https://docs.dbackup.app/user-guide/features/timezones).

### 5.2 Isi job

Buka **Jobs → New job**. Contoh konfigurasi yang disarankan:

| Bagian | Nilai contoh |
| --- | --- |
| Name | `appdb-daily` |
| Source | `RESTful-API PostgreSQL Local`, atau source yang sesuai |
| Databases | Pilih database `appdb` secara eksplisit; ganti sesuai database aplikasi |
| Schedule | Daily 02.00, atau cron `0 2 * * *` |
| Runs on its schedule | Matikan sementara saat pengujian |
| Backup mode | Full; jangan gunakan incremental untuk skrip cleanup contoh |
| Destination | `Google Drive RESTful-API` |
| Compression | Gzip pada bagian dump PostgreSQL, tingkat default |
| Encryption | Pilih kunci vault bila data harus terenkripsi |
| File names / Advanced | `{job_name}_yyyy-MM-dd_HH-mm-ss` |
| Retention destination | [Kebijakan bawaan bagian 6](#6-penghapusan-otomatis-bawaan-dbackup), atau Everything/None jika memakai [satu pembersih eksternal](#7-dua-opsi-eksternal-untuk-batas-umur-x-hari) |
| Notifications | Pilih channel/template untuk hasil berhasil, parsial, dan gagal; lihat [panduan Telegram dan Slack](panduan-notifikasi-telegram-slack.md) untuk pembuatan koneksi dan pemasangannya pada job |

Nama job menjadi nama folder; pola `{job_name}` pada filename mengubah karakter selain huruf/angka menjadi underscore. Karena itu job `appdb-daily` menghasilkan prefix file `appdb_daily_`. Gunakan waktu hingga detik agar run manual pada hari yang sama tidak menimpa nama backup harian. [Pembuatan job](https://docs.dbackup.app/user-guide/jobs/).

### 5.3 Jalankan manual dan verifikasi

1. Simpan job, lalu klik **Run now**.
2. Buka detail run pada **History**. Pastikan dump dan upload ke Google Drive berhasil; jika ada banyak destination, periksa hasil destination Google Drive secara khusus.
3. Di [Google Drive](https://drive.google.com/), periksa subfolder job. Contoh struktur:

   ```text
   Backups/RESTful-API/
   └── appdb-daily/
       ├── appdb_daily_2026-12-17_02-00-00.tar
       ├── appdb_daily_2026-12-17_02-00-00.tar.index
       └── appdb_daily_2026-12-17_02-00-00.tar.meta.json
   ```

4. Pertahankan file `.index` dan `.meta.json` bersama arsip. Keduanya membantu browsing, restore, dan retensi; jangan menghapus metadata dengan aturan umur file yang terpisah.
5. [Unduh/restore satu backup](https://docs.dbackup.app/user-guide/features/restore) ke database uji terpisah. Periksa tabel, data, dan query aplikasi. Jika terenkripsi, pastikan [recovery kit](https://docs.dbackup.app/user-guide/security/recovery-kit) tersedia di tempat terpisah.
6. Setelah uji berhasil, aktifkan **Runs on its schedule**. Periksa **Next run** dan hasil eksekusi terjadwal berikutnya.

## 6. Penghapusan otomatis bawaan DBackup

**Fitur ini tersedia untuk destination Google Drive.** Retensi berjalan setelah upload sukses pada destination tersebut dan menghapus arsip beserta sidecar. Jika upload gagal, retensi destination itu dilewati. Backup terkunci dan chain tertentu dapat dipertahankan lebih lama. File dari job lain atau metadata yang tidak cocok dapat dibiarkan. [Alur retensi v5.1.0](https://github.com/Skyfay/DBackup/blob/v5.1.0/src/lib/runner/steps/05-retention.ts).

### 6.1 Menyimpan tujuh backup terbaru

1. Buka **Administration → Templates → Retention policies**.
2. Buat policy baru, misalnya `Keep last 7 RESTful-API`.
3. Pilih **The last few / Simple** dan isi **Backups / Keep Count = 7**.
4. Buka job `appdb-daily` → **Destinations**.
5. Pada destination Google Drive, pilih policy tersebut secara eksplisit, lalu simpan.
6. Uji dengan job/folder percobaan: policy 2, jalankan tiga backup dengan nama unik, dan periksa bahwa backup tertua beserta sidecar terhapus setelah upload ketiga berhasil.

Setelah diuji, gunakan nilai produksi 7. Ini menjaga jumlah backup; tidak menjamin tidak ada backup yang berumur lebih dari tujuh hari. [Retensi DBackup](https://docs.dbackup.app/user-guide/jobs/retention).

### 6.2 Jika memakai Smart rotation

Set **Daily = 7**, sedangkan Hourly, Weekly, Monthly, dan Yearly = 0 jika tidak ingin tier tambahan. Mode ini memilih backup per bucket yang memiliki backup; ia tetap bukan TTL umur tujuh hari yang ketat. Tinjau preview policy dan log. [Implementasi policy](https://github.com/Skyfay/DBackup/blob/v5.1.0/src/services/backup/retention-service.ts).

### 6.3 Perilaku penghapusan Google Drive

Adapter v5.1.0 menggunakan API `files.delete`, sehingga perlakukan penghapusan retensi bawaan sebagai **penghapusan permanen**, bukan pemindahan ke Trash. Uji policy pada folder percobaan sebelum menerapkan nilai produksi. [Source penghapusan Google Drive](https://github.com/Skyfay/DBackup/blob/v5.1.0/src/lib/adapters/storage/google-drive.ts).

Untuk kebutuhan sederhana satu backup per hari dan tujuh salinan terbaru, fitur ini paling sedikit memerlukan komponen tambahan. Jika batas umur harus ketat, lanjutkan ke salah satu opsi berikut.

## 7. Dua opsi eksternal untuk batas umur X hari

| Aspek | [Google Apps Script](https://script.google.com/) | [rclone](https://rclone.org/) |
| --- | --- | --- |
| Pelaksana | Google Apps Script | Server Linux/mesin yang menjalankan scheduler |
| Penjadwalan | [Time-driven trigger](https://developers.google.com/apps-script/guides/triggers/installable#time-driven_triggers) | [Cron](https://manpages.ubuntu.com/manpages/noble/en/man5/crontab.5.html) |
| Server DBackup boleh mati saat cleanup | Ya | Ya, jika server cleanup berbeda dan tetap aktif |
| Contoh siap pakai | [google-drive-retention.gs](retention/google-drive-retention.gs) | [rclone-retention.py](retention/rclone-retention.py), memakai Python 3 untuk membaca metadata |
| Penghapusan contoh | Move to Trash | Move to Trash secara eksplisit |
| Preview | `DRY_RUN=true` | Tanpa `--apply` |

Kedua skrip memakai timestamp dalam `.meta.json`, bukan tanggal nama file atau waktu file terakhir dipindahkan. Mereka membatasi folder, prefix, dan job ID, menghormati `locked`, serta hanya menangani backup FULL PostgreSQL tanpa chain. Backup tanpa metadata, incremental, file asing, dan job lain tidak menjadi kandidat. Backup lama dari format/versi berbeda memerlukan penyesuaian dan pengujian.

Untuk folder yang dikelola pembersih eksternal, pilih **Everything / None** pada retensi destination DBackup. Gunakan satu pembersih sebagai pemilik kebijakan agar tidak ada dua proses yang menghapus file yang sama. Jadwalkan cleanup setelah perkiraan waktu selesai backup dan hindari perubahan Lock pada saat cleanup berjalan; pemeriksaan ulang metadata tidak membuat operasi di Google Drive menjadi transaksi atomik.

Contoh memakai umur `timestamp` backup lebih dari `7 × 24 jam`. Backup yang dikunci sengaja dikecualikan; jika kebijakan organisasi menuntut penghapusan tanpa pengecualian, evaluasi dan lepas Lock sebelum menjalankan aturan tersebut.

### 7.1 Opsi 1 — Google Apps Script

#### A. Siapkan script properties

1. Login sebagai pemilik file backup, lalu buka [Google Apps Script](https://script.google.com/).
2. Buat project, misalnya `RESTful-API Backup Retention`.
3. Salin isi [google-drive-retention.gs](retention/google-drive-retention.gs) ke editor dan simpan. Tidak perlu deploy sebagai web app.
4. Buka **Project Settings → Script properties**, tambahkan:

   | Property | Nilai contoh |
   | --- | --- |
   | `FOLDER_ID` | ID folder **job** `appdb-daily`, bukan folder dasar `Backups/RESTful-API` dan bukan seluruh My Drive |
   | `JOB_ID` | Nilai `jobId` dari salah satu `.meta.json` job tersebut |
   | `FILE_PREFIX` | `appdb_daily_` |
   | `RETENTION_DAYS` | `7` |
   | `DRY_RUN` | `true` |

5. Pastikan folder memang berisi hanya job yang dimaksud. Jangan memasukkan ID source, ID user, atau nama job sebagai `JOB_ID`.

Properties menyimpan konfigurasi project, sedangkan otorisasi Drive memakai akun pelaksana. [PropertiesService](https://developers.google.com/apps-script/reference/properties/properties-service).

#### B. Jalankan preview

1. Pilih fungsi **cleanupDBackup**, lalu klik **Run**.
2. Selesaikan otorisasi Google untuk script milik Anda. Periksa project, akun, dan akses yang diminta.
3. Periksa execution log. Baris `WOULD_TRASH` menunjukkan kandidat; belum ada file dipindahkan.
4. Uji minimal dengan folder percobaan yang berisi arsip FULL dan sidecar valid: satu lama, satu baru, serta satu backup terkunci. Pastikan hanya backup lama non-lock yang dipilih.
5. Untuk mengubah retensi, ubah `RETENTION_DAYS` menjadi bilangan hari yang dibutuhkan.

#### C. Aktifkan penghapusan dan jadwal

1. Setelah preview benar, ubah `DRY_RUN` menjadi `false`.
2. Jalankan sekali dan periksa bahwa **arsip, index, dan metadata** kandidat pindah ke Trash. Arsip adalah file backup utama; sidecar bukan backup tambahan.
3. Buka **Triggers → Add trigger**.
4. Pilih fungsi `cleanupDBackup`, event source **Time-driven**, lalu **Day timer**, misalnya rentang pukul 03.00–04.00 WIB setelah backup 02.00 selesai.
5. Atur timezone project ke `Asia/Jakarta`. Waktu trigger dapat sedikit diacak dalam rentang pilihan; bukan jaminan eksekusi tepat pukul 03.00.
6. Pantau **Executions** dan notifikasi kegagalan trigger. Trigger berjalan dengan akun pembuatnya dan tunduk pada [quota Apps Script](https://developers.google.com/apps-script/guides/services/quotas). [Installable triggers](https://developers.google.com/apps-script/guides/triggers/installable).

Script membatasi preview/penghapusan menjadi maksimal 30 backup per run dan folder maksimal 1.000 file. Jika melewati batas, ia berhenti sebelum menghapus; tinjau folder dan ubah batas hanya setelah memeriksa preview. Jangan menghapus penjagaan metadata agar file asing ikut terpilih.

### 7.2 Opsi 2 — rclone

#### A. Instal dan hubungkan remote

##### A.1 Instal rclone di Ubuntu

Gunakan versi rclone yang sesuai untuk server dan komputer lokal yang dipakai untuk otorisasi. Berikut instalasi melalui script resmi; unduh dahulu agar dapat diperiksa sebelum dijalankan:

```bash
sudo apt update
sudo apt install curl unzip python3 -y
curl --fail --show-error --location https://rclone.org/install.sh --output /tmp/install-rclone.sh
less /tmp/install-rclone.sh
sudo bash /tmp/install-rclone.sh
rclone version
command -v rclone
```

Jika `curl` gagal, jangan menjalankan file installer yang tidak lengkap. Paket Ubuntu `sudo apt install rclone` juga dapat digunakan jika versinya memenuhi kebutuhan; jangan menganggap versinya selalu sama dengan rilis terbaru upstream. [Instalasi resmi rclone](https://rclone.org/install/).

Untuk VPS tanpa browser, siapkan rclone juga pada komputer lokal yang mempunyai browser. Gunakan versi yang sama bila memungkinkan untuk memudahkan pertukaran hasil otorisasi. Instalasi di komputer lokal mengikuti sistem operasinya, tidak harus memakai perintah Ubuntu.

##### A.2 Buat OAuth client khusus rclone

OAuth client untuk rclone terpisah dari client tipe Web application milik DBackup:

1. Buka [Google Cloud Console](https://console.cloud.google.com/), [buat/pilih project](https://developers.google.com/workspace/guides/create-project) dan aktifkan [Google Drive API](https://console.cloud.google.com/apis/library/drive.googleapis.com).
2. Konfigurasikan [Google Auth Platform / OAuth consent screen](https://console.cloud.google.com/auth/overview): nama aplikasi, email dukungan, audience, serta scope yang diperlukan. Tambahkan akun backup sebagai test user pada [Audience](https://console.cloud.google.com/auth/audience) ketika External masih Testing. Lihat [panduan OAuth consent](https://developers.google.com/workspace/guides/configure-oauth-consent).
3. Buka [Google Auth Platform → Clients](https://console.cloud.google.com/auth/clients), lalu buat **OAuth client ID** tipe **Desktop app** sesuai [panduan rclone](https://rclone.org/drive/#making-your-own-client-id).
4. Simpan Client ID dan Client Secret untuk wizard. Jangan memasukkan redirect URI DBackup ke client Desktop ini; alur rclone menggunakan callback lokalnya sendiri.
5. Untuk menghapus backup yang dibuat DBackup, pilih scope **drive** pada wizard rclone. Scope **drive.file** milik client rclone berbeda dari akses DBackup dan tidak otomatis memberi akses ke semua backup yang dibuat client lain. Lihat [cakupan izin Google Drive](https://developers.google.com/workspace/drive/api/guides/api-specific-auth).
6. Gunakan akun Google khusus backup dan tinjau publishing/verifikasi yang diminta Google. Status In production tidak sama dengan verifikasi dan bukan jaminan token tidak pernah kedaluwarsa. Jangan membiarkan pekerjaan rutin bergantung pada token External Testing yang dapat berakhir setelah tujuh hari.

[Client ID rclone](https://rclone.org/drive/#making-your-own-client-id), [alur Desktop OAuth Google](https://developers.google.com/identity/protocols/oauth2/native-app).

##### A.3 Jalankan wizard remote

Jalankan sebagai user Linux yang nantinya menjalankan cron, misalnya `backupops`:

```bash
rclone config
```

| Pertanyaan wizard | Jawaban |
| --- | --- |
| New remote | `n` |
| Name | `gdrive-retention` |
| Storage | Ketik `drive`; nomor pilihan bisa berubah |
| client_id | Client ID milik Anda |
| client_secret | Client Secret milik Anda |
| scope | Pilih Full access / `drive`, biasanya opsi `1` |
| service_account_file | Kosong untuk login Google pengguna biasa |
| Edit advanced config | `y`, agar dapat mengatur root_folder_id |
| root_folder_id | ID folder **job** `appdb-daily` |
| Opsi advanced lain | Pertahankan default kecuali perlu diubah |
| Use web browser to automatically authenticate | `y` pada komputer dengan browser; `n` pada VPS headless |
| Configure as Shared Drive | `n` untuk contoh folder My Drive di panduan ini |
| Keep/save remote | Konfirmasi `y`, lalu `q` untuk keluar |

Folder ID diambil dari URL `https://drive.google.com/drive/folders/ID_FOLDER`. Pilih folder yang langsung berisi `.tar`, `.index`, dan `.meta.json` job, bukan folder dasar seluruh aplikasi. `root_folder_id` membatasi root operasi remote; ia tidak mempersempit izin OAuth akun secara keseluruhan. [Konfigurasi backend Drive](https://rclone.org/drive/).

##### A.4 Otorisasi komputer lokal atau VPS

**Komputer dengan browser:** jawab `y`, login sebagai akun pemilik backup, periksa akses yang diminta, dan selesaikan consent. Jika browser tidak terbuka otomatis, ikuti URL lokal yang ditampilkan wizard.

**VPS tanpa browser:** jawab `n`. Wizard menampilkan perintah untuk dijalankan di komputer lokal, misalnya:

```bash
rclone authorize "drive" "ENCODED_CONFIG_FROM_SERVER"
```

Gunakan **seluruh perintah asli dari wizard**, bukan placeholder contoh di atas. Jalankan pada komputer lokal yang sudah terpasang rclone, login di browser, kemudian salin hasil JSON token ke prompt `config_token` pada VPS. Konfirmasi remote sampai tersimpan. Encoded config dan token dapat memuat rahasia; jangan menaruhnya pada chat, screenshot, atau repositori. [Headless setup](https://rclone.org/remote_setup/).

##### A.5 Verifikasi konfigurasi

```bash
rclone listremotes
rclone config file
rclone lsf gdrive-retention: --max-depth 1
```

`listremotes` harus memuat `gdrive-retention:`. Karena root folder sudah dibatasi ke job, `lsf` menampilkan file dalam folder itu. `rclone lsd` hanya menampilkan direktori: jika folder job hanya berisi file, output `lsd` bisa kosong meskipun koneksi berhasil.

Lindungi file konfigurasi yang ditunjukkan `rclone config file`, misalnya:

```bash
chmod 600 /home/backupops/.config/rclone/rclone.conf
```

Gunakan path milik user sebenarnya. Rclone harus dapat memperbarui konfigurasi ketika token diperbarui. Jangan memakai `sudo rclone config` jika cron berjalan sebagai user biasa dengan konfigurasi berbeda.

#### B. Periksa folder dan preview

Contoh berikut menganggap folder deployment beserta subfolder `retention` ditempatkan pada `/srv/DBackup` dan konfigurasi dimiliki user `backupops`. Script [rclone-retention.py](retention/rclone-retention.py) disertakan dalam folder ini. Sesuaikan path instalasi dan home user saat dipasang pada server lain; contoh cron harus memakai path absolut yang benar.

```bash
rclone --config /home/backupops/.config/rclone/rclone.conf \
  lsf gdrive-retention: --max-depth 1
```

Karena remote sudah dibatasi ke folder job, `gdrive-retention:` harus menampilkan arsip dan sidecar job, bukan folder pribadi lain.

```bash
python3 /srv/DBackup/retention/rclone-retention.py \
  --config /home/backupops/.config/rclone/rclone.conf \
  --target 'gdrive-retention:' \
  --job-id 'REPLACE_WITH_JOB_ID' \
  --prefix 'appdb_daily_' \
  --days 7
```

Tanpa `--apply`, script hanya membaca listing/metadata dan menampilkan kandidat `WOULD_TRASH`. Tinjau hasilnya sebelum menambahkan flag penghapusan. Script tidak mengunduh arsip database untuk memilih kandidat.

#### C. Terapkan penghapusan

```bash
python3 /srv/DBackup/retention/rclone-retention.py \
  --config /home/backupops/.config/rclone/rclone.conf \
  --target 'gdrive-retention:' \
  --job-id 'REPLACE_WITH_JOB_ID' \
  --prefix 'appdb_daily_' \
  --days 7 \
  --apply
```

Script memakai `rclone deletefile` untuk setiap file dalam grup dengan `--drive-use-trash=true`; metadata tidak dihapus hanya karena umurnya sendiri. Batas 30 kandidat mencegah lonjakan penghapusan tanpa peninjauan. Jika terjadi kegagalan sebagian, periksa arsip dan sidecar yang tersisa sebelum retry; penghapusan beberapa file bukan transaksi atomik.

#### D. Jadwalkan cron

Jalankan cron sebagai user yang mempunyai konfigurasi rclone dan izin membaca script. Pastikan timezone server/scheduler adalah `Asia/Jakarta` agar contoh 03.30 berikut berarti WIB. `crontab` tidak otomatis mengikuti timezone container DBackup.

```bash
crontab -e
```

Contoh satu baris untuk diterapkan **setelah preview dan uji penghapusan benar**:

```cron
30 3 * * * /usr/bin/flock -n /home/backupops/.dbackup-retention.lock /usr/bin/python3 /srv/DBackup/retention/rclone-retention.py --config /home/backupops/.config/rclone/rclone.conf --target gdrive-retention: --job-id REPLACE_WITH_JOB_ID --prefix appdb_daily_ --days 7 --apply >> /home/backupops/dbackup-retention.log 2>&1
```

Periksa lokasi `rclone`, `python3`, dan `flock` serta [PATH cron](https://manpages.ubuntu.com/manpages/noble/en/man5/crontab.5.html). Pantau exit status/log, batasi pertumbuhan log, dan jangan membiarkan cleanup bertumpang tindih dengan upload yang masih berjalan. [`flock`](https://manpages.ubuntu.com/manpages/noble/en/man1/flock.1.html) mencegah dua run cleanup ini saling tumpang tindih; ia tidak mengunci job DBackup.

#### E. Mengapa tidak langsung memakai `rclone delete --min-age 7d`?

rclone memang menyediakan perintah ini. Untuk **preview umum**, bukan penghapusan produksi DBackup:

```bash
rclone delete gdrive-retention: --min-age 7d --dry-run
```

Filter `--min-age` secara default memakai ModTime, bukan tanggal pembuatan di Drive dan bukan `timestamp` metadata DBackup. Perintah langsung juga tidak memahami Lock, chain incremental, job ID, atau pasangan arsip dan sidecar. Karena itu contoh produksi di atas memakai rclone dengan pembacaan metadata, bukan menghapus semua file folder berdasarkan umur masing-masing. Jangan memakai `purge`, `sync`, atau pengosongan Trash sebagai pengganti aturan retensi. [rclone delete](https://rclone.org/commands/rclone_delete/), [filter umur](https://rclone.org/filtering/).

Untuk **folder umum yang bukan arsip DBackup**, jika kriterianya benar-benar tanggal dibuat di Google Drive, gunakan `--drive-use-created-date`. Contoh berikut hanya preview file langsung di folder yang lebih tua dari 72 jam:

```bash
rclone delete gdrive-retention: --drive-use-created-date --min-age 3d --max-depth 1 --dry-run -v
```

`--max-depth 1` membatasi ke isi langsung folder, sedangkan tanpa batas tersebut rclone dapat memindai subfolder. Untuk folder umum yang sudah diverifikasi, menghapus `--dry-run` menerapkan penghapusan dengan perilaku Trash backend; menambahkan `--drive-use-trash=false` berarti penghapusan permanen. Jangan menerapkan contoh umum ini pada folder DBackup: metadata dan arsip harus diperlakukan sebagai satu grup oleh script pendamping. [Created date di rclone](https://rclone.org/drive/#drive-use-created-date).

## 8. Trash, kapasitas, dan arti “hanya tujuh hari”

Dua contoh eksternal memindahkan kandidat ke Trash agar kesalahan masih dapat dipulihkan. File di Trash tetap memakan kapasitas dan biasanya dihapus permanen oleh Google setelah 30 hari. Jadi folder aktif bisa berisi hanya backup dalam rentang tujuh hari, tetapi datanya masih ada di Trash lebih lama. Ini belum memenuhi persyaratan **penghapusan permanen setelah tujuh hari**. [Perilaku Trash Google Drive](https://support.google.com/drive/answer/2375102).

Jika penghapusan permanen adalah syarat kebijakan, prosesnya perlu dirancang dan diuji secara terpisah pada file yang terpilih secara spesifik. Panduan ini tidak mengosongkan seluruh Trash karena dapat menghapus file lain yang tidak terkait backup. Retensi bawaan DBackup berbeda: adapter v5.1.0 menghapus permanen, tetapi kriterianya tetap jumlah/bucket, bukan TTL ketat.

## 9. Pemeriksaan operasional

| Pemeriksaan | Kapan | Tindakan bila bermasalah |
| --- | --- | --- |
| Backup terbaru selesai dan ada di Google Drive | Setiap hari | Periksa History, koneksi database, token Google, disk sementara, dan quota |
| Cleanup memilih job/folder yang benar | Sebelum aktivasi dan setelah perubahan nama/path | Jalankan preview ulang |
| Umur backup yang tertinggal | Setelah cleanup | Periksa Lock, metadata, job ID, error, dan rentang waktu |
| Uji restore terpisah | Setelah setup, perubahan versi, dan secara berkala | Jangan menganggap upload sukses membuktikan restore sukses |
| Kunci vault dan recovery kit tersedia | Setelah membuat/merotasi key | Simpan salinan di lokasi aman terpisah |
| Cron/Apps Script berjalan | Setiap hari | Periksa akun pelaksana, otorisasi, timezone, quota, dan log |

Untuk kebijakan umur ketat, kegagalan backup selama lebih dari `X` hari dapat membuat semua backup non-lock menjadi kandidat penghapusan. Tentukan sejak awal apakah batas umur atau mempertahankan salinan terakhir lebih penting; contoh cleanup ini mengikuti batas umur dan tidak menambahkan aturan “selalu simpan satu”. Backup harian juga dapat kehilangan perubahan sejak backup sukses terakhir, sehingga kebutuhan pemulihan lebih pendek perlu rencana PostgreSQL tambahan.

## 10. Troubleshooting

| Masalah | Pemeriksaan |
| --- | --- |
| Backup tidak berjalan sesuai jam | Runs on its schedule, scheduler timezone di UI, Next run, dan server/container aktif |
| OAuth `redirect_uri_mismatch` | Samakan URL browser, `BETTER_AUTH_URL`, dan redirect URI Google |
| Google Drive tiba-tiba Unauthorized | Refresh token, status Testing, izin yang dicabut, atau perubahan OAuth client |
| Retensi bawaan tidak menghapus | Policy pada destination, upload destination sukses, Lock, metadata/job ID, dan chain |
| Masih ada backup lebih tua dari tujuh hari | Simple/Smart bukan TTL ketat; periksa apakah memakai pembersih umur dan ada pengecualian Lock |
| Script preview nol kandidat | Folder job yang tepat, prefix, jobId, timestamp, backupType full, sourceType postgres, dan umur |
| Script gagal karena nama file duplikat | Google Drive dapat menyimpan nama duplikat; identifikasi arsip dan sidecar yang benar sebelum memperbaiki |
| Kuota Drive tidak berkurang | Kandidat ada di Trash; jangan otomatis mengosongkan semua Trash |
| Restore tidak menemukan metadata | Pastikan arsip, `.index`, dan `.meta.json` tetap satu grup; tinjau kegagalan penghapusan sebagian |

## 11. Cakupan dan verifikasi sebelum digunakan

Panduan mencakup retensi bawaan serta dua opsi eksternal: Google Apps Script dan rclone. Script pendamping dibuat untuk alur FULL PostgreSQL dan struktur sidecar v5.1.0. Dasar umur adalah `timestamp` backup pada metadata, bukan waktu file dipindah, tanggal nama file, atau tanggal setiap sidecar.

Sebelum dipakai pada produksi, uji kompatibilitas versi DBackup, akses Google, OAuth, cron/trigger, quota, serta pemilihan dan penghapusan kandidat pada folder percobaan. Mulai dengan preview, lalu uji restore dari backup yang dipertahankan. Mengikuti atau menyalin dokumentasi ini tidak otomatis mengaktifkan job maupun penghapusan di Google Drive.
