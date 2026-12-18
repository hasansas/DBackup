# Pemulihan akun langsung melalui SQLite

Gunakan ini untuk pemulihan lokal oleh operator server saat akses melalui UI tidak tersedia. Cara normal melalui administrator lain tetap tersedia di Users & Groups. Skrip ini dibuat untuk konfigurasi DBackup di folder ini; bukan utilitas resmi upstream. Prosedur tidak menghapus volume dan tidak mengubah kunci `.env`.

Skrip memperbarui tabel `User` untuk email dan `Account` dengan `providerId=credential` untuk password. Password harus berupa hash scrypt Better Auth, bukan plaintext, MD5, SHA-256, atau bcrypt. Referensi: [skema DBackup](https://github.com/Skyfay/DBackup/blob/main/prisma/schema.prisma) dan [implementasi hash Better Auth](https://github.com/better-auth/utils/blob/main/src/password.node.ts).

## 1. Temukan email yang terdaftar

Jalankan dari folder deployment yang berisi `docker-compose.yml`. Path `/srv/DBackup` berikut adalah contoh; ganti sesuai lokasi instalasi Anda. Pilih Docker context deployment sesuai [README](README.md#docker-context) sebelum menjalankan perintah.

```bash
cd /srv/DBackup
docker compose exec -T dbackup sqlite3 /data/db/dbackup.db 'SELECT name, email FROM User;'
```

Jika `DATABASE_URL` Anda menggunakan lokasi lain, sesuaikan path SQLite pada perintah baca tersebut.

## 2. Salin skrip ke container

```bash
docker compose cp scripts/recover-account.cjs dbackup:/tmp/recover-account.cjs
```

## 3. Jalankan sesuai kebutuhan

Ganti email contoh dengan akun yang benar. Untuk mengganti password saja:

```bash
docker compose exec dbackup node /tmp/recover-account.cjs --email 'admin@example.com' --password
```

Password diminta dua kali tanpa ditampilkan dan tidak ditulis sebagai argumen shell. Gunakan minimal 12 karakter, huruf besar, huruf kecil, dan angka; penuhi juga kebijakan password organisasi. Skrip mengubah database langsung sehingga tidak menjalankan semua kebijakan dan audit aplikasi.

Untuk mengganti email saja:

```bash
docker compose exec dbackup node /tmp/recover-account.cjs --email 'admin@example.com' --new-email 'new-admin@example.com'
```

Untuk mengganti keduanya:

```bash
docker compose exec dbackup node /tmp/recover-account.cjs --email 'admin@example.com' --new-email 'new-admin@example.com' --password
```

Sebelum perubahan, skrip membuat snapshot SQLite konsisten di subfolder `account-recovery` di sebelah database dan menampilkan path-nya setelah berhasil. Lindungi snapshot karena memuat data konfigurasi dan hash akun. Perubahan dilakukan dalam transaksi dan sesi browser akun dicabut. API keys, 2FA, dan passkeys tidak direset. Skrip menolak reset password akun SSO-only; pemulihan tersebut perlu prosedur lain.

## 4. Masuk ulang

Buka URL yang sesuai dengan `BETTER_AUTH_URL` dan login dengan email serta password yang baru. Hapus salinan skrip sementara jika sudah selesai:

```bash
docker compose exec -T dbackup rm /tmp/recover-account.cjs
```

Jangan menghapus volume atau mengganti `ENCRYPTION_KEY` / `BETTER_AUTH_SECRET` untuk mereset login. Setelah pembaruan versi DBackup, periksa ulang skema dan format hash sebelum memakai skrip ini.
