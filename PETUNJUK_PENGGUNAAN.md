# 📘 PETUNJUK PENGGUNAAN LENGKAP BOT BPJS KESEHATAN
*(Panduan Khusus Orang Awam - Dari Awal Sampai Akhir)*

Dokumen ini dibuat secara khusus untuk membantu Anda yang belum pernah menggunakan pemrograman agar dapat menjalankan **Bot BPJS Kesehatan (Cek Status & Auto Submit Skrining)** dengan sangat mudah.

---

## 📋 DAFTAR ISI
1. [Langkah 1: Download & Install Node.js](#-langkah-1-download--install-nodejs)
2. [Langkah 2: Menyiapkan API Key 2Captcha](#-langkah-2-menyiapkan-api-key-2captcha-pemecah-captcha-otomatis)
3. [Langkah 3: Menyiapkan File CSV (Daftar Banyak NIK)](#-langkah-3-menyiapkan-file-csv-daftar-banyak-nik)
4. [Langkah 4: Cara Menjalankan Bot](#-langkah-4-cara-menjalankan-bot)
5. [Langkah 5: Memahami Hasil Laporan (`sukses.txt` & CSV)](#-langkah-5-memahami-hasil-laporan)
6. [💡 Fitur Otomatis & Pertanyaan Umum (FAQ)](#-fitur-otomatis--pertanyaan-umum-faq)

---

## 📥 LANGKAH 1: Download & Install Node.js

Node.js adalah program utama yang dibutuhkan agar bot ini bisa berjalan di komputer Anda.

### 💻 Untuk Pengguna Windows:
1. Buka situs resmi Node.js di browser Anda: **[https://nodejs.org](https://nodejs.org)**
2. Klik tombol download yang bertuliskan **"LTS (Recommended For Most Users)"**.
3. Buka file `.msi` yang telah didownload.
4. Klik **Next** -> **I accept...** -> **Next** -> **Next** hingga tombol **Install** muncul.
5. Setelah instalasi selesai, klik **Finish**.

### 🍎 Untuk Pengguna Mac (macOS):
1. Buka situs **[https://nodejs.org](https://nodejs.org)**
2. Download versi **LTS**.
3. Buka file `.pkg` yang terunduh dan ikuti petunjuk pemasangan hingga selesai.

---

## 🔑 LANGKAH 2: Menyiapkan API Key 2Captcha (Pemecah Captcha Otomatis)

Agar Anda tidak perlu mengetik kode Captcha BPJS secara manual satu per satu, bot menggunakan layanan **2Captcha**.

1. Buat akun di situs 2Captcha: **[https://2captcha.com](https://2captcha.com)**
2. Setelah masuk, cari **API Key** di halaman Dashboard Anda (berupa 32 karakter acak).
3. Buka folder bot di komputer Anda.
4. Cari file bernama **`config.json`**. Buka file tersebut dengan **Notepad / TextEdit**.
5. Masukkan API Key Anda di dalam file tersebut seperti contoh ini:

```json
{
  "twoCaptchaKey": "a2dcf363aff6fc9aa8fd1b427ec3c015"
}
```

6. Simpan file `config.json`.

*(Catatan: Bot ini juga akan otomatis menampilkan saldo akun 2Captcha Anda setiap kali dijalankan).*

---

## 📊 LANGKAH 3: Menyiapkan File CSV (Daftar Banyak NIK)

Jika Anda ingin memproses ratusan hingga ribuan NIK sekaligus:

1. Buat file Excel baru.
2. Buat kolom header pada baris pertama:
   - Kolom 1: `NIK`
   - Kolom 2: `Nama`
   - Kolom 3: `Tgl Lahir` (Format: `DD-MM-YYYY`, contoh: `17-05-2000`)
3. Simpan file tersebut dengan format **CSV (Comma delimited) (*.csv)** di dalam folder yang sama dengan file `index.js`.  
   *Contoh nama file:* `peserta.csv`

---

## 🚀 LANGKAH 4: Cara Menjalankan Bot

1. Buka **Terminal** (Mac) atau **Command Prompt / PowerShell** (Windows).
2. Masuk ke folder bot Anda.
3. Jalankan perintah berikut:

```bash
node index.js
```

4. Bot akan otomatis memeriksa dependencies (seperti `puppeteer`). **Anda tidak perlu menginstall apa-apa lagi!**
5. Di layar terminal, Anda akan disajikan **Menu Pilihan Interaktif**:

```text
=======================================================
  BPJS KESEHATAN - CEK STATUS & SUBMIT SKRINING
=======================================================

  Pilih Menu Modus Operasi:
  1. Cek per 1 NIK
  2. Cek Banyak NIK dari File CSV
  3. Hapus File Laporan TXT (sukses.txt & gagal.txt)
================================================-------
Pilih menu (1/2/3) [Default: 1]:
```

- Tekan **`1`** lalu Enter jika hanya ingin mengecek 1 NIK.
- Tekan **`2`** lalu Enter jika ingin memproses file CSV secara otomatis.

---

## 📄 LANGKAH 5: Memahami Hasil Laporan

Setiap kali bot berjalan, hasil pemrosesan akan otomatis disimpan secara **Real-Time (Langsung Per Peserta)**:

### 1. File `sukses.txt`
Berisi daftar semua NIK yang berhasil diproses atau yang sudah pernah melakukan skrining tahun ini.  
Format file sangat bersih & rapi:
```text
3374031012140002 | NATHANIEL PUTRA SIANDRA | 10-12-2014 | SUDAH_SKRINING | 21/01/2026 | Peserta sudah pernah skrining
0002210538262 | TAJUL ARIFIN SIRAJUDIN | 17-05-2000 | SUDAH_SKRINING | 27/08/2026 | Anda tidak memiliki risiko penyakit
```

### 2. File `gagal.txt`
Berisi NIK yang gagal diproses beserta alasan kegagalan server BPJS (misal NIK tidak ditemukan).

### 3. File Laporan CSV (`hasil_skrining_YYYY-MM-DD.csv`)
Laporan lengkap dalam format CSV yang dapat langsung Anda buka di Microsoft Excel.

---

## 💡 FITUR OTOMATIS & PERTANYAAN UMUM (FAQ)

### ❓ Apakah kalau bot mati di tengah jalan, proses akan mengulang dari awal?
**TIDAK.** Bot dilengkapi fitur **Auto-Skip Pintar**. Setiap NIK yang sudah sukses tersimpan di file `sukses.txt` akan **otomatis di-skip** saat bot dijalankan kembali.

### ❓ Apa arti pesan `[!] Server BPJS: "Proses terlalu cepat"`?
Itu adalah batasan *Rate-Limit* keamanan dari server BPJS. Bot secara otomatis akan menangani hal ini dengan memberi jeda waktu 30 detik atau beralih ke UI browser agar proses tetap aman & sukses.

### ❓ Bagaimana jika Captcha yang dihasilkan 2Captcha ditolak oleh BPJS?
Bot secara otomatis akan mengirimkan **Auto-Refund POST Request** ke 2Captcha (`https://api.2captcha.com/reportIncorrect`). Saldo kredit 2Captcha Anda akan di-refund otomatis!

---
*Dibuat dengan ❤️ untuk kemudahan dan kenyamanan pengguna.*
