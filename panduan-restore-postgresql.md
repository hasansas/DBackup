# Restore PostgreSQL dari Backup DBackup

Contoh untuk arsip DBackup `.tar` yang berisi `databases/example_db.dump` dalam format PostgreSQL custom. Ganti nama file, database, host, port, dan user sesuai lingkungan. Jalankan dari folder tempat file backup berada.

## 1. Periksa isi dan ekstrak

```bash
tar -tf backup_example_db_2026-12-24_00-00-00.tar
```

```bash
mkdir -p restore-example
tar -xf backup_example_db_2026-12-24_00-00-00.tar \
  -C restore-example \
  databases/example_db.dump
```

Jika nama file dalam arsip berbeda, gunakan nama persis dari hasil `tar -tf`. Untuk backup yang dienkripsi atau dump yang masih terkompresi, lakukan dekripsi/dekompresi terlebih dahulu sesuai format backup.

## 2. Periksa dan konversi dump ke SQL

Gunakan `pg_restore` yang dapat membaca format dump. Path berikut adalah contoh PostgreSQL client 17.

```bash
/usr/lib/postgresql/17/bin/pg_restore --version
/usr/lib/postgresql/17/bin/pg_restore \
  --list restore-example/databases/example_db.dump
```

```bash
/usr/lib/postgresql/17/bin/pg_restore \
  --no-owner --no-acl \
  --file=restore-example/databases/example_db.sql \
  restore-example/databases/example_db.dump
```

## 3. Siapkan database kosong

Contoh berikut membuat **database uji baru**. Gunakan akun yang memiliki izin membuat database dan objek untuk restore.

```bash
createdb -h 127.0.0.1 -p 5432 -U sasdev \
  --template=template0 example_db_restore
```

Jika nama tersebut sudah dipakai, gunakan nama database uji lain dan sesuaikan perintah berikut. Jangan me-restore ke database berisi data tanpa rencana penggantian dan backup yang sudah diperiksa.

## 4. Restore SQL

```bash
psql -h 127.0.0.1 -p 5432 -U sasdev \
  -d example_db_restore \
  --set=ON_ERROR_STOP=1 \
  --single-transaction \
  --file=restore-example/databases/example_db.sql
```

## 5. Jika muncul error `transaction_timeout`

Jika target PostgreSQL tidak mengenali `SET transaction_timeout = 0;`, buat file baru tanpa kemunculan pertama baris tersebut, lalu restore kembali ke database uji yang tetap kosong.

```bash
head -n 100 restore-example/databases/example_db.sql | \
  grep -Fx 'SET transaction_timeout = 0;' && \
  sed '0,/^SET transaction_timeout = 0;$/ { /^SET transaction_timeout = 0;$/d; }' \
    restore-example/databases/example_db.sql \
    > restore-example/databases/example_db_fixed.sql
```

```bash
psql -h 127.0.0.1 -p 5432 -U sasdev \
  -d example_db_restore \
  --set=ON_ERROR_STOP=1 \
  --single-transaction \
  --file=restore-example/databases/example_db_fixed.sql
```

Penghapusan baris ini hanya mengatasi error tersebut; kompatibilitas fitur lain tetap perlu diuji. Opsi `--single-transaction` berlaku untuk SQL tanpa `CREATE DATABASE`, `\connect`, atau pengaturan transaksi tersendiri.

## 6. Periksa hasil

```bash
psql -h 127.0.0.1 -p 5432 -U sasdev \
  -d example_db_restore \
  -c 'SELECT current_database(), current_user, version();' \
  -c '\dt public.*'
```

Periksa data dan akses dengan akun aplikasi. Opsi `--no-owner --no-acl` tidak memulihkan ownership dan grants asli; atur hak akses yang diperlukan setelah restore. Untuk mengganti database produksi, siapkan backup terbaru dan hentikan penulisan aplikasi terlebih dahulu.
