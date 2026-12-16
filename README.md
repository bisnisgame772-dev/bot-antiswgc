# Bot AntiSWGC

Bot WhatsApp (Baileys) yang otomatis menghapus status grup (SWGC)
dari member biasa. Bot harus jadi admin grup.

## Mode

- Bawaan: **hapus saja**, orangnya tidak dikick.
- `.antiswgc kick` — mode hapus + kick (admin/owner)
- `.antiswgc hapus` — balik ke hapus saja
- `.antiswgc on` / `.antiswgc off` / `.antiswgc status`
- Admin grup, owner, dan bot sendiri bebas posting SWGC.

## Antibug

Pesan bug/virtex dari member biasa (teks raksasa, karakter rusak
massal, mention massal, struktur tidak wajar) otomatis dihapus.
Bawaan aktif, mode hapus saja. Atur dengan `.antibug on/off/status`,
`.antibug hapus`, atau `.antibug kick`. Admin/owner bebas.
Semua jalan di server pemilik bot, tanpa server pihak lain.

## Update tanpa restart

- Ketik `.update` (khusus owner): bot mengambil `antiswgc.cjs`
  terbaru dari repo ini lalu memuat ulang fiturnya, tanpa restart
  dan tanpa pairing ulang.
- Upload file `antiswgc.cjs` baru ke panel juga langsung dimuat
  ulang otomatis (hot-reload).

## Jalanin di panel

1. Upload semua file ke root server panel, extract kalau zip.
2. Edit `config.js`: isi `nomorBot` dan `nomorOwner`
   (format `628xxxxxxxxxx`, tanpa `+`/spasi).
3. Node 20 atau 22. Startup file `index.js`,
   atau start command `npm install && node index.js`.
4. Kode pairing muncul di console panel. Di HP nomor bot:
   WhatsApp > Perangkat Tertaut > Tautkan Perangkat >
   Tautkan dengan nomor telepon, masukkan kodenya.
   Jangan kasih kode pairing / folder `session` ke siapa pun.
5. Masukin bot ke grup, jadikan admin, tes pakai nomor
   member biasa posting status grup.

Perintah lain: `.ping`, `.menu`, `.swgc <teks>` (bot posting
status grup buat tes).
