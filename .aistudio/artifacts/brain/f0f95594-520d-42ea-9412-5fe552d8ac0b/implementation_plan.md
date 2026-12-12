# Sistem Penyimpanan Permanen & Audit Aktivitas HomeExa

Mengubah penyimpanan HomeExa dari file JSON lokal menjadi sistem database relasional permanen yang terhubung ke server database eksternal Anda, sehingga seluruh akun, sesi login, transaksi, chat, file upload terkompresi, dan riwayat perubahan tersimpan aman secara persisten.

## User Review & Critical Decisions

> [!IMPORTANT]
> Seluruh keputusan utama berikut telah dikonfirmasi dan menjadi acuan arsitektur:
> - **Database Permanen**: Menggunakan database eksternal pada server Anda sendiri (mendukung **PostgreSQL** maupun **MySQL/MariaDB** melalui konfigurasi `DATABASE_URL` di environment server, dengan fallback database lokal otomatis saat dijalankan di lingkungan pratinjau tanpa koneksi database eksternal).
> - **Penyimpanan File Upload**: Semua dokumen verifikasi (KTP/sertifikat/PDF), foto profil, gambar layanan, bukti penyelesaian kerja, dan foto ulasan dikompresi lalu disimpan di tabel khusus dalam database.
> - **Autentikasi & Sesi Login**: Tetap memakai sistem login HomeExa (email/username + kata sandi terenkripsi) dengan token sesi dan kode reset kata sandi tersimpan permanen di database.
> - **Data Awal & Log Aktivitas**: Data demo awal dimigrasikan secara aman saat database masih kosong, disertai tabel **Log Aktivitas** untuk mencatat setiap perubahan yang terjadi di website.

- **Dialek Database Eksternal**: Sistem akan mendukung `PostgreSQL` (`pg`) dan `MySQL/MariaDB` (`mysql2`) melalui satu konfigurasi `DATABASE_URL` di `.env` agar kompatibel dengan VPS maupun cPanel hosting.
- **Privasi Dokumen Mitra**: File upload publik (foto profil, galeri, layanan, ulasan) dapat diakses via endpoint media, sedangkan dokumen identitas/sertifikat mitra hanya dapat diakses oleh pemilik akun terkait dan Admin.

## 1. Overview & Core Concept

- **What It Does**: Menggantikan penyimpanan berbasis file tunggal menjadi arsitektur database transaksional dengan normalisasi entitas bisnis, penyimpanan biner terkompresi untuk file unggahan, manajemen sesi persisten, serta pencatatan riwayat perubahan otomatis (*audit trail*).
- **Target Audience / Persona**:
  - **Pelanggan (Customer)**: Akun, alamat, riwayat pesanan, pembayaran, ulasan, dan notifikasi tidak pernah hilang meski server restart atau berpindah container.
  - **Penyedia Jasa (Provider)**: Dokumen pendaftaran, profil, daftar layanan, chat dengan Admin, dan foto dokumentasi kerja tersimpan permanen.
  - **Administrator (Admin)**: Dapat memantau operasional sekaligus melihat rekam jejak seluruh perubahan melalui tab **Log Aktivitas** di Dashboard Admin.
- **Key Value**: Menghilangkan risiko kehilangan data pada disk sementara (*ephemeral filesystem*) maupun kerusakan file JSON akibat penulisan bersamaan (*race condition*), sekaligus mempercepat pemuatan katalog karena file gambar/dokumen dipisahkan ke tabel media terindeks.

## 2. User Experience & Visual Design

- **Key User Flows**:
  1. **Registrasi & Upload Dokumen**: Pengguna mendaftar sebagai Customer atau Provider -> gambar/dokumen dikompresi di browser -> server memvalidasi ukuran & format, mengompresi payload (gzip) bila perlu, menyimpannya ke tabel `media_files`, dan menyimpan referensi URL `/api/files/:id` pada profil -> mencatat entri `AUTH_REGISTER` di Log Aktivitas.
  2. **Login & Sesi Persisten**: Pengguna masuk -> sesi dibuat di tabel `sessions` -> meskipun server di-restart, cookie `HttpOnly` maupun token Bearer tetap dikenali dan tidak memaksa pengguna login ulang.
  3. **Siklus Transaksi & Bukti Kerja**: Customer memesan & membayar -> Provider menerima, mengerjakan, dan mengunggah foto bukti selesai (tersimpan di `media_files` dan otomatis masuk galeri) -> Customer memberi ulasan & foto -> setiap perubahan status langsung tercatat di database dan Log Aktivitas.
  4. **Pemantauan Admin (Log Aktivitas)**: Admin membuka Dashboard Admin -> memilih tab baru **Log Aktivitas** -> melihat kronologi perubahan (aktor, peran, jenis aksi, entitas terdampak, ringkasan, dan waktu) lengkap dengan filter peran/aksi dan pencarian.
- **Visual Identity & Theme**:
  - *Aesthetic Direction*: Mempertahankan desain modern HomeExa yang bersih, cerah, dan profesional tanpa mengubah identitas visual yang sudah ada.
  - *Color Palette & Mood*: Permukaan `#F8FCFF` dan putih bersih (`#fcfdff`), aksen utama `#00b4f0` dan `#6cddff`, teks kontras tinggi `slate-950`/`slate-700`, serta badge warna status (`emerald`, `amber`, `red`, `sky`) untuk tipe aksi di Log Aktivitas.
  - *Typography & Hierarchy*: Menggunakan `Plus Jakarta Sans` dengan angka `tabular-nums` untuk timestamp, ID transaksi, dan metrik audit.
  - *Component Styling & Layout*: Tab **Log Aktivitas** mengikuti pola navigasi tab beranimasi (`layoutId`) di Dashboard Admin dengan kartu daftar kronologis yang responsif di layar mobile maupun desktop.
- **Interactive Feedback & Motion**: Indikator loading saat memuat data database atau log, tombol muat ulang instan, pesan error ramah jika koneksi database eksternal bermasalah, serta animasi transisi tab yang halus.

## 3. Key Product Decisions & Trade-Offs

- **Decision 1: Adapter SQL Multi-Dialek (PostgreSQL & MySQL) dengan Fallback Pratinjau**
  - *Chosen Approach*: Membuat lapisan abstraksi repository database yang mendukung koneksi eksternal PostgreSQL dan MySQL via `DATABASE_URL`, serta otomatis menggunakan database lokal tertanam saat `DATABASE_URL` belum diisi.
  - *Why*: Website tetap dapat langsung berjalan dan diuji di lingkungan pratinjau tanpa setup server eksternal terlebih dahulu, namun langsung siap beralih ke database server Anda (cPanel/VPS/Cloud) hanya dengan mengisi variabel lingkungan.
  - *Alternatives Considered*: Mengunci hanya ke satu vendor atau langsung menghapus mode lokal—ditolak karena akan mematahkan pratinjau sebelum kredensial server eksternal dimasukkan.

- **Decision 2: Tabel `media_files` Terkompresi dengan Endpoint `/api/files/:id`**
  - *Chosen Approach*: Memisahkan konten biner/base64 file unggahan dari data utama (`users`, `providers`, `orders`, `services`, `gallery_items`) ke tabel `media_files` terkompresi, lalu menyimpan URL `/api/files/:id` pada masing-masing entitas.
  - *Why*: Menjaga respon API katalog dan dashboard tetap ringan dan cepat, mencegah pembengkakan payload JSON, dan memungkinkan kontrol akses ketat pada dokumen sensitif (KTP/sertifikat).
  - *Alternatives Considered*: Menyimpan string base64 langsung di dalam kolom JSON/teks tabel transaksi—ditolak karena memperlambat query daftar pesanan dan membebani memori.

- **Decision 3: Sesi & Tantangan Reset Password Berbasis Database**
  - *Chosen Approach*: Menyimpan token sesi aktif dan kode verifikasi lupa kata sandi di tabel database beserta waktu kedaluwarsanya, bukan di variabel memori server.
  - *Why*: Sesi pengguna dan proses reset kata sandi tetap valid meski proses Node.js di-restart oleh cPanel atau server hosting.
  - *Alternatives Considered*: Menyimpan sesi di file JSON lokal atau JWT stateless tanpa tabel—ditolak karena sulit mencabut sesi tertentu saat pengguna logout atau mengubah kata sandi.

- **Decision 4: Migrasi Data Awal Idempoten + Log Aktivitas Otomatis**
  - *Chosen Approach*: Menjalankan inisialisasi skema (`CREATE TABLE IF NOT EXISTS`) dan pengisian data demo hanya jika tabel inti masih kosong, serta mencatat setiap operasi tulis melalui helper `recordActivity()`.
  - *Why*: Data pengguna nyata di server produksi tidak akan pernah tertimpa saat restart, dan seluruh riwayat perubahan dapat ditelusuri oleh Admin.

## 4. Technical Architecture & Data Strategy *(Technical Reference)*

- **Architecture & Component Diagram**:

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                        Browser Client (React SPA)                       │
│  ┌──────────────┐  ┌───────────────────┐  ┌──────────────────────────┐  │
│  │ Auth & Akun  │  │ Booking, Provider │  │ Admin Workspace          │  │
│  │ (Upload Foto)│  │ & Chat Panel      │  │ [+ Tab Log Aktivitas]    │  │
│  └──────┬───────┘  └─────────┬─────────┘  └────────────┬─────────────┘  │
└─────────┼────────────────────┼─────────────────────────┼────────────────┘
          │                    │ HTTP/JSON + Bearer/Cookie │
          ▼                    ▼                         ▼
┌─────────────────────────────────────────────────────────────────────────┐
│                    Express API Server & Media Gateway                   │
│  ┌───────────────────────────────────────────────────────────────────┐  │
│  │ Auth Middleware, Role Guard & Input Validator                     │  │
│  ├─────────────────────────────┬─────────────────────────────────────┤  │
│  │ Marketplace & Auth Routes   │ Media Routes (/api/files/:id)       │  │
│  │ (Transaksi, Chat, Admin)    │ (Kompresi Gzip + Kontrol Akses)     │  │
│  └──────────────┬──────────────┴─────────────────┬───────────────────┘  │
│                 │         Activity Logger        │                      │
│                 ▼         [recordActivity()]     ▼                      │
│  ┌───────────────────────────────────────────────────────────────────┐  │
│  │        Database Persistence Layer (Repository & Pool)             │  │
│  │   [External PostgreSQL / MySQL via DATABASE_URL | Local Fallback] │  │
│  └───────────────────────────────────────────────────────────────────┘  │
└───────────────────────────────────┬─────────────────────────────────────┘
                                    │ Parameterized SQL Queries
                                    ▼
┌─────────────────────────────────────────────────────────────────────────┐
│                     Relational Database Tables                          │
│  users · admin_credentials · sessions · password_reset_challenges       │
│  providers · categories · services · orders · provider_chats            │
│  notifications · gallery_items · media_files · activity_logs            │
└─────────────────────────────────────────────────────────────────────────┘
```

- **Data Model & State**:
  - **Identitas & Autentikasi**: `users` (data akun, hash kata sandi bcrypt, avatar URL), `admin_credentials` & `admin_profiles` (kredensial admin terklaim dan profil admin), `sessions` (token sesi, peran, waktu kedaluwarsa), `password_reset_challenges` (hash OTP 6 digit, batas percobaan, kedaluwarsa).
  - **Marketplace & Operasional**: `categories`, `providers` (status verifikasi, area, tarif, referensi dokumen), `services` (beserta daftar add-on terstruktur), `orders` (snapshot harga, koordinat lokasi, status alur kerja, bukti selesai, ulasan), `provider_chats`, `notifications`, dan `gallery_items`.
  - **Media & Audit**: `media_files` (ID unik, pemilik, kategori akses `public` atau `restricted`, tipe MIME, ukuran asli vs terkompresi, data biner terkompresi gzip), serta `activity_logs` (ID log, aktor, peran, kode aksi, tipe entitas, ID entitas, ringkasan terbaca manusia, metadata perubahan, timestamp).

- **Interactive Component & State Mapping**:
  - **Upload Media (Profil, Registrasi Provider, Layanan, Bukti Kerja, Ulasan)**: Validasi ukuran/tipe di sisi klien -> kompresi gambar -> dikirim ke endpoint mutasi -> server menyimpan ke `media_files` dan mengembalikan URL `/api/files/:id` yang langsung diperbarui pada state UI.
  - **Mutasi Transaksi & Verifikasi**: Setiap aksi (`POST /api/bookings`, `POST /api/bookings/:id/pay`, `PATCH /api/provider/orders/:id`, `PATCH /api/admin/providers/:id/verify`, dll.) dijalankan dalam unit database yang konsisten, memperbarui tabel target, menambah notifikasi terkait, dan menulis baris baru ke `activity_logs`.
  - **Admin Log Aktivitas**: Mengambil data terpaginasi dari `GET /api/admin/activity-logs` dengan filter `role`, `action`, dan kata kunci pencarian, lalu menampilkannya sebagai linimasa interaktif yang dapat dimuat ulang kapan saja.

- **Security Safeguards**:
  - Seluruh query SQL menggunakan *parameterized queries* / *prepared statements* untuk mencegah injeksi SQL, serta kredensial koneksi database (`DATABASE_URL`) hanya dibaca dari variabel lingkungan server (`process.env`) dan dicantumkan sebagai placeholder di `.env.example`.
  - Dokumen sensitif mitra (KTP/sertifikat di `media_files`) dilindungi pengecekan sesi & kepemilikan di server sehingga hanya dapat dibuka oleh Admin atau pemilik file tersebut.
  - Token sesi tetap diverifikasi di server (`Authorization: Bearer` di memori React serta cookie `HttpOnly; SameSite=None; Secure` dengan validasi origin pada request mutasi).
