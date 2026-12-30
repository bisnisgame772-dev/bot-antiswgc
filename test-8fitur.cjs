'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const DATA = path.join(__dirname, 'antiswgc.json');
const snapshot = fs.existsSync(DATA) ? fs.readFileSync(DATA, 'utf8') : null;
const { createAntiSwgc } = require('./antiswgc.cjs');

const OWNER = '6281111111111', ADMIN = '6284444444444', MEMBER = '6282222222222', BOT = '6283333333333';
const GRUP = '120363000000000000@g.us';
const P1 = '6287770000011', P2 = '6287770000012';
let lolos = 0, gagal = 0;
async function tes(nama, fn) {
  try { await fn(); lolos++; console.log('✅', nama); }
  catch (e) { gagal++; console.log('❌', nama, '-', e.message); }
}
const sekarang = Date.now();
const KATALOG = {
  categories: [{ id: 'c1', name: 'Top Up Game' }],
  products: [
    { id: 'ff', category_id: 'c1', name: 'Free Fire', is_closed: false, note: 'Catatan FF dari web',
      form_fields: [{ id:'player_id', label: 'Player ID', placeholder: '123456789', required: true, type:'text' }] },
    { id: 'ml', category_id: 'c1', name: 'Mobile Legends', is_closed: false,
      form_fields: [{ id:'id', label: 'ID', placeholder: '123456789', required: true, type:'number' }, { id:'server', label: 'server', placeholder: '1234', required: true, type:'number' }] },
    { id: 'tutup', category_id: 'c1', name: 'Produk Tutup', is_closed: true },
  ],
  items: [
    { id: 'i1', product_id: 'ff', name: '140 Diamonds', price: 20000, discount_type: 'percent', discount_value: 10, enabled: true },
    { id: 'i2', product_id: 'ff', name: '70 Diamonds', price: 10000, enabled: true },
    { id: 'i3', product_id: 'ml', name: '86 Diamonds', price: 20000, enabled: true },
  ],
  operators: [{ name: 'Admin', phone: '6289999999999', enabled: true }],
  payments: [
    { name: 'QRIS', description: 'QRIS akan dikirim via WhatsApp.', enabled: true },
    { name: 'DANA', description: 'Petunjuk diberikan oleh admin.', enabled: true },
  ],
  socials: [
    { title: 'Testimoni', url: 'https://whatsapp.com/channel/testimoni-contoh', enabled: true },
    { title: 'Tutorial Order', url: 'https://contoh.id/tutorial.mp4', enabled: true },
  ],
  settings: {},
  flash_sales: [{ product_id: 'ff', discount_percent: 20, starts_at: sekarang - 60000, ends_at: sekarang + 3600000 }],
};

function buatBot() {
  const terkirim = [];
  const bot = createAntiSwgc({ ownerNumbers: [OWNER], debug: false, buatList: async () => {} });
  bot._toko.state.data = JSON.parse(JSON.stringify(KATALOG));
  bot._toko.state.diambilPada = Date.now();
  const sock = {
    user: { id: BOT + '@s.whatsapp.net' },
    groupMetadata: async () => ({ participants: [
      { id: BOT + '@s.whatsapp.net', admin: 'admin' },
      { id: OWNER + '@s.whatsapp.net', admin: 'admin' },
      { id: ADMIN + '@s.whatsapp.net', admin: 'admin' },
      { id: MEMBER + '@s.whatsapp.net' },
      { id: P1 + '@s.whatsapp.net' }, { id: P2 + '@s.whatsapp.net' },
    ] }),
    sendMessage: async (jid, content, opts) => { terkirim.push({ jid, content, opts }); return { key: { id: 'x' + terkirim.length } }; },
    groupParticipantsUpdate: async () => {},
    groupSettingUpdate: async () => {},
    downloadMediaMessage: async () => Buffer.from('gambar-qris-palsu'),
  };
  const msgGrup = (dari, teks, ci) => ({
    key: { remoteJid: GRUP, participant: dari + '@s.whatsapp.net', id: 'm' + Math.random() },
    message: ci ? { extendedTextMessage: { text: teks, contextInfo: ci } } : { conversation: teks },
    pushName: 'Tester',
  });
  const msgDm = (dari, teks, ci) => ({
    key: { remoteJid: dari + '@s.whatsapp.net', id: 'd' + Math.random() },
    message: ci ? { extendedTextMessage: { text: teks, contextInfo: ci } } : { conversation: teks },
    pushName: 'Tester',
  });
  const teks = () => terkirim.map((t) => t.content.text || t.content.caption || '').join('\n---\n');
  const terakhir = () => terkirim[terkirim.length - 1];
  return { bot, sock, terkirim, msgGrup, msgDm, teks, terakhir };
}

(async () => {
  try {
    const { bot, sock, terkirim, msgGrup, msgDm, teks, terakhir } = buatBot();
    const st = bot._toko.orderStore();
    st.orders = st.orders.filter((o) => ![P1, P2].includes(String(o.pelanggan || '').split('@')[0]));
    const setting = bot._toko.settingStore();
    const settingAwal = JSON.stringify(setting);

    await tes('perintah baru dikenal + kategori Toko 17 fitur', async () => {
      for (const c of ['.order', '.cekorder', '.rekap', '.bayar', '.setbayar', '.testimoni', '.settestimoni',
        '.caraorder', '.garansi', '.setgaransi', '.notifpromo', '.sambutanorder']) {
        assert.strictEqual(bot.perintahDikenal(c), true, c);
      }
      const toko = bot._toko.MENU_CATS.find((c) => c.id === 'toko');
      assert.strictEqual(toko.features.length, 17);
      terkirim.length = 0;
      await bot.handleGuardCommand(sock, msgGrup(MEMBER, '.menu toko'), '.menu toko');
      for (const f of ['.order', '.cekorder', '.rekap', '.bayar', '.testimoni', '.caraorder', '.garansi', '.notifpromo', '.sambutanorder']) {
        assert.ok(teks().includes(f), f + ' tidak ada di menu toko');
      }
    });

    await tes('1 .order ff 140 diamond: format + field web + harga diskon/flash', async () => {
      terkirim.length = 0;
      await bot.handleGuardCommand(sock, msgGrup(MEMBER, '.order ff 140 diamond'), '.order ff 140 diamond');
      const t = teks();
      assert.ok(t.includes('FORMAT ORDER'), t);
      assert.ok(t.includes('Produk: Free Fire'), t);
      assert.ok(t.includes('Item: 140 Diamonds'), t);
      assert.ok(t.includes('🔹 Player ID *: (123456789)') && t.includes('Jumlah: 1') && t.includes('Kode promo (opsional):') && !t.includes('Catatan:'), t);
      assert.ok(t.includes('Rp14.400'), 'harga 20000-10%-20% harus Rp14.400: ' + t);
      assert.ok(t.includes('QRIS'), t);
    });
    await tes('1 .order polos cara pakai, produk tutup ditolak', async () => {
      terkirim.length = 0;
      await bot.handleGuardCommand(sock, msgDm(MEMBER, '.order'), '.order');
      assert.ok(teks().includes('.order ff'), teks());
      terkirim.length = 0;
      await bot.handleGuardCommand(sock, msgGrup(P1, '.order produk tutup'), '.order produk tutup');
      assert.ok(/tutup sementara/i.test(teks()) && !teks().includes('FORMAT ORDER'), teks());
    });

    // siapkan antrian: P1 proses, P2 done, P1 done lama
    const r1 = bot._toko.orderCatatProses({ pelanggan: P1 + '@s.whatsapp.net', catatan: '140 Diamond FF', chat: GRUP, admin: ADMIN, stanzaId: 'ord8-p1', sekarang: Date.now() - 20 * 60000 });
    bot._toko.orderCatatProses({ pelanggan: P2 + '@s.whatsapp.net', catatan: '86 Diamond ML', chat: GRUP, admin: ADMIN, stanzaId: 'ord8-p2', sekarang: Date.now() - 3600000 });
    bot._toko.orderTandaiDone({ pelanggan: P2 + '@s.whatsapp.net', catatan: '86 Diamond ML', chat: GRUP, admin: ADMIN, stanzaId: 'ord8-p2' });

    await tes('2 .cekorder pelanggan hanya order miliknya', async () => {
      terkirim.length = 0;
      await bot.handleGuardCommand(sock, msgGrup(P1, '.cekorder'), '.cekorder');
      const t = teks();
      assert.ok(t.includes('#' + r1.order.id) && t.includes('lagi diproses'), t);
      assert.ok(!t.includes('86 Diamond ML'), 'order orang lain bocor: ' + t);
      terkirim.length = 0;
      await bot.handleGuardCommand(sock, msgDm(MEMBER, '.cekorder'), '.cekorder');
      assert.ok(/belum ada order/i.test(teks()), teks());
    });
    await tes('2 .cekorder @tag khusus owner', async () => {
      terkirim.length = 0;
      const ci = { mentionedJid: [P2 + '@s.whatsapp.net'] };
      await bot.handleGuardCommand(sock, msgGrup(OWNER, '.cekorder @' + P2, ci), '.cekorder @' + P2);
      assert.ok(teks().includes('sudah done'), teks());
      terkirim.length = 0;
      await bot.handleGuardCommand(sock, msgGrup(MEMBER, '.cekorder @' + P2, ci), '.cekorder @' + P2);
      assert.ok(!teks().includes('sudah done'), 'member tidak boleh intip order orang: ' + teks());
    });

    await tes('3 .rekap owner/admin, member ditolak', async () => {
      terkirim.length = 0;
      await bot.handleGuardCommand(sock, msgGrup(ADMIN, '.rekap'), '.rekap');
      const t = teks();
      assert.ok(t.includes('REKAP') && t.includes('ᴛᴇʀʟᴀʀɪꜱ'), t);
      assert.ok(/ᴅᴏɴᴇ: \d+ order/.test(t), t);
      terkirim.length = 0;
      await bot.handleGuardCommand(sock, msgGrup(MEMBER, '.rekap'), '.rekap');
      assert.ok(/KHUSUS ADMIN/.test(teks()), teks());
      terkirim.length = 0;
      await bot.handleGuardCommand(sock, msgGrup(OWNER, '.rekap 7'), '.rekap 7');
      assert.ok(teks().includes('7 HARI'), teks());
    });

    await tes('4 .bayar metode dari web, tanpa karang nomor', async () => {
      terkirim.length = 0;
      await bot.handleGuardCommand(sock, msgGrup(MEMBER, '.bayar'), '.bayar');
      const t = teks();
      assert.ok(t.includes('QRIS') && t.includes('DANA') && t.includes('Bukti bayar'), t);
    });
    await tes('4 .setbayar teks + link + gambar reply, member ditolak', async () => {
      terkirim.length = 0;
      await bot.handleGuardCommand(sock, msgGrup(MEMBER, '.setbayar DANA 08123'), '.setbayar DANA 08123');
      assert.ok(teks().includes('khusus owner'), teks());
      await bot.handleGuardCommand(sock, msgDm(OWNER, '.setbayar DANA: 0812-0000 a.n. Contoh'), '.setbayar DANA: 0812-0000 a.n. Contoh');
      terkirim.length = 0;
      await bot.handleGuardCommand(sock, msgGrup(P1, '.bayar'), '.bayar');
      assert.ok(teks().includes('0812-0000'), teks());
      const ci = { stanzaId: 'qris1', participant: OWNER + '@s.whatsapp.net', quotedMessage: { imageMessage: { mimetype: 'image/jpeg' } } };
      await bot.handleGuardCommand(sock, msgDm(OWNER, '.setbayar', ci), '.setbayar');
      assert.ok(setting.bayarGambarData, 'gambar QRIS harus tersimpan');
      terkirim.length = 0;
      await bot.handleGuardCommand(sock, msgGrup(P2, '.bayar'), '.bayar');
      assert.ok(Buffer.isBuffer(terakhir().content.image), 'bayar harus kirim gambar QRIS tersimpan');
      await bot.handleGuardCommand(sock, msgDm(OWNER, '.setbayar hapus'), '.setbayar hapus');
      assert.ok(!setting.bayarGambarData && !setting.bayarTeks);
    });

    await tes('5 notifpromo default off, on seed flash jalan, baru sekali', async () => {
      terkirim.length = 0;
      await bot.handleGuardCommand(sock, msgGrup(ADMIN, '.notifpromo status'), '.notifpromo status');
      assert.ok(teks().includes('MATI'), teks());
      await bot.handleGuardCommand(sock, msgGrup(ADMIN, '.notifpromo on'), '.notifpromo on');
      assert.ok(setting.notifPromoGrup[GRUP].on);
      bot._toko.flashSeedGrup(GRUP, KATALOG); // katalog fixture tes
      // flash FF yang sudah jalan tidak diumumkan (sudah di-seed)
      assert.strictEqual(bot._toko.flashBaruGrup(GRUP, KATALOG).length, 0);
      // flash baru ML muncul -> terdeteksi sekali saja
      const katalog2 = JSON.parse(JSON.stringify(KATALOG));
      katalog2.flash_sales.push({ product_id: 'ml', discount_percent: 30, starts_at: Date.now() - 1000, ends_at: Date.now() + 3600000 });
      const baru = bot._toko.flashBaruGrup(GRUP, katalog2);
      assert.strictEqual(baru.length, 1);
      assert.ok(bot._toko.teksNotifFlash(katalog2, baru[0]).includes('Mobile Legends'));
      assert.strictEqual(bot._toko.flashBaruGrup(GRUP, katalog2).length, 0, 'tidak boleh dobel');
      await bot.handleGuardCommand(sock, msgGrup(ADMIN, '.notifpromo off'), '.notifpromo off');
      assert.strictEqual(bot._toko.flashBaruGrup(GRUP, katalog2).length, 0, 'grup off diam');
      terkirim.length = 0;
      await bot.handleGuardCommand(sock, msgGrup(MEMBER, '.notifpromo on'), '.notifpromo on');
      assert.ok(/KHUSUS ADMIN/.test(teks()), teks());
    });

    bot._toko.state.data = JSON.parse(JSON.stringify(KATALOG)); bot._toko.state.diambilPada = Date.now();
    await tes('6 .testimoni link web + settestimoni owner + done ajakan', async () => {
      terkirim.length = 0;
      await bot.handleGuardCommand(sock, msgGrup(MEMBER, '.testimoni'), '.testimoni');
      assert.ok(teks().includes('whatsapp.com/channel/testimoni-contoh'), teks());
      const ci = { stanzaId: 'ord8-p1', participant: P1 + '@s.whatsapp.net', quotedMessage: { conversation: 'order ff' } };
      terkirim.length = 0;
      await bot.handleGuardCommand(sock, msgGrup(ADMIN, '.done 140 Diamond FF', ci), '.done 140 Diamond FF');
      assert.ok(teks().includes('testimoni') && teks().includes('whatsapp.com/channel'), teks());
    });

    await tes('7 sambutanorder on: member join disapa gabungan, welcome lama anti dobel', async () => {
      await bot.handleGuardCommand(sock, msgGrup(ADMIN, '.sambutanorder on'), '.sambutanorder on');
      terkirim.length = 0;
      await bot.handleParticipants(sock, { id: GRUP, action: 'add', participants: [P1 + '@s.whatsapp.net', P2 + '@s.whatsapp.net'] });
      const sapa = terkirim.filter((t) => (t.content.text || '').includes('buat order'));
      assert.strictEqual(sapa.length, 1, 'harus satu pesan gabungan: ' + teks());
      assert.ok(sapa[0].content.text.includes('.order'));
      assert.strictEqual(sapa[0].content.mentions.length, 2);
      await bot.handleGuardCommand(sock, msgGrup(ADMIN, '.sambutanorder off'), '.sambutanorder off');
      terkirim.length = 0;
      await bot.handleParticipants(sock, { id: GRUP, action: 'add', participants: [P1 + '@s.whatsapp.net'] });
      assert.ok(!teks().includes('buat order'), 'off harus diam');
    });

    await tes('8 .caraorder + .garansi + setgaransi', async () => {
      terkirim.length = 0;
      await bot.handleGuardCommand(sock, msgGrup(MEMBER, '.caraorder'), '.caraorder');
      assert.ok(teks().includes('.order') && teks().includes('tutorial'), teks());
      terkirim.length = 0;
      await bot.handleGuardCommand(sock, msgGrup(MEMBER, '.garansi ff'), '.garansi ff');
      assert.ok(teks().includes('GARANSI') && teks().includes('Catatan FF dari web'), teks());
      await bot.handleGuardCommand(sock, msgDm(OWNER, '.setgaransi Garansi 1x24 jam, wajib bukti order.'), '.setgaransi Garansi 1x24 jam, wajib bukti order.');
      terkirim.length = 0;
      await bot.handleGuardCommand(sock, msgGrup(P1, '.garansi'), '.garansi');
      assert.ok(teks().includes('Garansi 1x24 jam'), teks());
      await bot.handleGuardCommand(sock, msgDm(OWNER, '.setgaransi hapus'), '.setgaransi hapus');
    });

    await tes('guard tidak menghapus perintah toko baru member', async () => {
      bot.setGuard(GRUP, 'antipromo', { on: true });
      bot.setGuard(GRUP, 'antilink', { on: true });
      let hapus = 0;
      const sockGuard = { ...sock, sendMessage: async (j, c) => { if (c.delete) hapus++; return {}; } };
      for (const cmd of ['.order ff', '.bayar', '.testimoni', '.caraorder', '.garansi', '.cekorder']) {
        await bot.handleGuard(sockGuard, msgGrup(MEMBER, cmd));
      }
      assert.strictEqual(hapus, 0, 'perintah toko kena guard');
      bot.setGuard(GRUP, 'antipromo', { on: false });
      bot.setGuard(GRUP, 'antilink', { on: false });
    });

    await tes('persistensi setting muat ulang dari antiswgc.json', async () => {
      setting.testimoni = 'https://chat.whatsapp.com/contoh-tes';
      const fs2 = require('fs');
      fs2.writeFileSync(DATA, JSON.stringify(JSON.parse(fs2.readFileSync(DATA, 'utf8')), null, 2));
      // simpan lewat jalur bot: settestimoni lalu baca file
      await bot.handleGuardCommand(sock, msgDm(OWNER, '.settestimoni https://chat.whatsapp.com/contoh-tes'), '.settestimoni https://chat.whatsapp.com/contoh-tes');
      const diFile = JSON.parse(fs.readFileSync(DATA, 'utf8'));
      assert.strictEqual(diFile.__tokoSetting.testimoni, 'https://chat.whatsapp.com/contoh-tes');
      const bot2 = createAntiSwgc({ ownerNumbers: [OWNER], debug: false });
      assert.strictEqual(bot2._toko.settingStore().testimoni, 'https://chat.whatsapp.com/contoh-tes');
      await bot.handleGuardCommand(sock, msgDm(OWNER, '.settestimoni hapus'), '.settestimoni hapus');
    });

    await tes('live: .order ff harga dari web asli', async () => {
      const hasil = await bot._toko.ambil({ paksa: true });
      const parsed = bot._toko.parseOrder(hasil.data, 'ff');
      assert.ok(parsed.produk && /free fire/i.test(parsed.produk.name), 'ff harus Free Fire live');
      const t = bot._toko.teksOrder(hasil.data, parsed.produk, parsed.sisa);
      assert.ok(t.includes('FORMAT ORDER') && t.includes('Free Fire'), t.slice(0, 300));
      console.log('   live produk:', hasil.data.products.length, '| pembayaran:', (hasil.data.payments || []).map((p) => p.name).join('/'));
    });

    // kembalikan setting seperti awal tes
    for (const k of Object.keys(setting)) delete setting[k];
    Object.assign(setting, JSON.parse(settingAwal));
  } finally {
    if (snapshot !== null) fs.writeFileSync(DATA, snapshot);
  }
  console.log('\nHasil: ' + lolos + ' lolos, ' + gagal + ' gagal');
  process.exit(gagal ? 1 : 0);
})();
