'use strict';
process.env.ANTISWGC_TANPA_PEMANASAN = '1';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const DATA = path.join(__dirname, 'antiswgc.json');
const snapshot = fs.existsSync(DATA) ? fs.readFileSync(DATA, 'utf8') : null;
const { createAntiSwgc } = require('./antiswgc.cjs');
const OWNER = '6281111111111', ADMIN = '6284444444444', MEMBER = '6282222222222', BOT = '6283333333333';
const GRUP = '120363000000000099@g.us';
let lolos = 0, gagal = 0;
async function tes(nama, fn) {
  try { await fn(); lolos++; console.log('✅', nama); }
  catch (e) { gagal++; console.log('❌', nama, '-', e.message); }
}
const terkirim = [];
const bot = createAntiSwgc({ ownerNumbers: [OWNER], debug: false, buatList: async () => {} });
const sock = {
  user: { id: BOT + '@s.whatsapp.net' },
  groupMetadata: async () => ({ participants: [
    { id: BOT + '@s.whatsapp.net', admin: 'admin' },
    { id: OWNER + '@s.whatsapp.net', admin: 'admin' },
    { id: ADMIN + '@s.whatsapp.net', admin: 'admin' },
    { id: MEMBER + '@s.whatsapp.net' },
  ] }),
  sendMessage: async (jid, content, opts) => { terkirim.push({ jid, content, opts }); return { key: { id: 'x' + terkirim.length } }; },
  groupParticipantsUpdate: async () => {},
  groupSettingUpdate: async () => {},
};
const msgGrup = (dari, teks) => ({
  key: { remoteJid: GRUP, participant: dari + '@s.whatsapp.net', id: 'm' + Math.random() },
  message: { conversation: teks }, pushName: 'Tester',
});
const msgDm = (dari, teks) => ({
  key: { remoteJid: dari + '@s.whatsapp.net', id: 'd' + Math.random() },
  message: { conversation: teks }, pushName: 'Tester',
});
const teks = () => terkirim.map((t) => t.content.text || '').join('\n---\n');
const T = bot._toko;
const sekarang = Date.now();
const lama = { recent_purchases: [
  { item_name: '120 Diamonds', product_name: 'Free Fire', created_at: sekarang - 3600000 },
] };
const baru1 = { recent_purchases: [...lama.recent_purchases,
  { item_name: '86 Diamonds', product_name: 'Mobile Legends', created_at: sekarang - 60000 }] };

(async () => {
  try {
    const setting = T.settingStore();
    delete setting.notifOrderGrup[GRUP];

    await tes('dikenal + masuk menu Toko', async () => {
      assert.strictEqual(bot.perintahDikenal('.notiforder'), true);
      assert.ok(T.MENU_CATS.find((c) => c.id === 'toko').features.includes('notiforder'));
      assert.ok(T.daftarFitur().includes('*.notiforder*'));
      terkirim.length = 0;
      await bot.handleGuardCommand(sock, msgGrup(MEMBER, '.menu toko'), '.menu toko');
      assert.ok(teks().includes('.notiforder'), teks());
    });

    await tes('default OFF: status nonaktif, polling diam', async () => {
      terkirim.length = 0;
      await bot.handleGuardCommand(sock, msgGrup(ADMIN, '.notiforder status'), '.notiforder status');
      assert.ok(/MATI/.test(teks()), teks());
      assert.strictEqual(await T.cekNotifOrder(sock, baru1), 0);
      assert.ok(!teks().includes('Order web baru'), teks());
    });

    await tes('member biasa + DM ditolak', async () => {
      terkirim.length = 0;
      await bot.handleGuardCommand(sock, msgGrup(MEMBER, '.notiforder on'), '.notiforder on');
      assert.ok(/KHUSUS ADMIN/.test(teks()), teks());
      assert.ok(!setting.notifOrderGrup[GRUP]?.on);
      terkirim.length = 0;
      await bot.handleGuardCommand(sock, msgDm(OWNER, '.notiforder on'), '.notiforder on');
      assert.ok(/KHUSUS GRUP/.test(teks()), teks());
    });

    await tes('admin on: aktif + seed, order lama tidak diumumkan', async () => {
      // katalog cache fixture biar on tidak tergantung web live
      T.state.data = { categories: [], products: [], items: [], recent_purchases: lama.recent_purchases };
      T.state.diambilPada = Date.now();
      terkirim.length = 0;
      await bot.handleGuardCommand(sock, msgGrup(ADMIN, '.notiforder on'), '.notiforder on');
      assert.ok(/AKTIF/.test(teks()), teks());
      assert.strictEqual(setting.notifOrderGrup[GRUP].on, true);
      // paksa seed fixture (on tadi fetch paksa web live)
      T.orderWebSeedGrup(GRUP, lama, sekarang);
      setting.notifOrderGrup[GRUP].on = true;
      terkirim.length = 0;
      assert.strictEqual(await T.cekNotifOrder(sock, lama), 0);
      assert.strictEqual(terkirim.length, 0);
    });

    await tes('polling: order baru terkirim sekali, anti dobel persisten', async () => {
      terkirim.length = 0;
      assert.strictEqual(await T.cekNotifOrder(sock, baru1), 1);
      const t = teks();
      console.log(t);
      assert.ok(t.includes('Order web baru!') && t.includes('Mobile Legends — 86 Diamonds') && t.includes('WIB'), t);
      assert.ok(!/628\d{8,}/.test(t), 'tanpa data pelanggan: ' + t);
      assert.strictEqual(terkirim[0].jid, GRUP);
      terkirim.length = 0;
      assert.strictEqual(await T.cekNotifOrder(sock, baru1), 0, 'polling ulang tidak dobel');
      const diFile = JSON.parse(fs.readFileSync(DATA, 'utf8'));
      assert.ok(Object.keys(diFile.__tokoSetting.notifOrderGrup[GRUP].seen).length >= 2, 'seen persisten di file');
    });

    await tes('order kembar persis terhitung, burst >3 satu pesan gabungan', async () => {
      const kembar = { recent_purchases: [...baru1.recent_purchases,
        { item_name: '86 Diamonds', product_name: 'Mobile Legends', created_at: sekarang - 60000 }] };
      terkirim.length = 0;
      assert.strictEqual(await T.cekNotifOrder(sock, kembar), 1, 'kembar kedua tetap diumumkan');
      const burst = { recent_purchases: [...kembar.recent_purchases,
        ...[1, 2, 3, 4, 5].map((i) => ({ item_name: 'Item ' + i, product_name: 'Produk ' + i, created_at: sekarang + i * 1000 }))] };
      terkirim.length = 0;
      assert.strictEqual(await T.cekNotifOrder(sock, burst), 5);
      assert.strictEqual(terkirim.length, 1, 'burst satu pesan');
      assert.ok(teks().includes('5 order web baru!'), teks());
    });

    await tes('seed gagal (perluSeed): lama diam, sesudah on diumumkan', async () => {
      T.orderWebSeedGrup(GRUP, null, sekarang, true);
      setting.notifOrderGrup[GRUP].on = true;
      const kat = { recent_purchases: [
        { item_name: 'Lama', product_name: 'Free Fire', created_at: sekarang - 1000 },
        { item_name: 'Baru', product_name: 'Free Fire', created_at: sekarang + 5000 },
      ] };
      terkirim.length = 0;
      assert.strictEqual(await T.cekNotifOrder(sock, kat), 1);
      assert.ok(teks().includes('Free Fire — Baru') && !teks().includes('— Lama'), teks());
    });

    await tes('.notiforder tes = contoh berlabel, tidak mengubah seen', async () => {
      const seenSebelum = JSON.stringify(setting.notifOrderGrup[GRUP].seen);
      terkirim.length = 0;
      await bot.handleGuardCommand(sock, msgGrup(ADMIN, '.notiforder tes'), '.notiforder tes');
      assert.ok(teks().includes('Order web baru!') && teks().includes('contoh'), teks());
      assert.strictEqual(JSON.stringify(setting.notifOrderGrup[GRUP].seen), seenSebelum);
    });

    await tes('off: polling diam lagi', async () => {
      terkirim.length = 0;
      await bot.handleGuardCommand(sock, msgGrup(ADMIN, '.notiforder off'), '.notiforder off');
      assert.ok(/MATI/.test(teks()), teks());
      terkirim.length = 0;
      assert.strictEqual(await T.cekNotifOrder(sock, { recent_purchases: [
        { item_name: 'X', product_name: 'Y', created_at: sekarang + 99999 }] }), 0);
      assert.strictEqual(terkirim.length, 0);
    });

    await tes('guard antipromo tidak menghapus .notiforder', async () => {
      bot.setGuard(GRUP, 'antipromo', { on: true });
      terkirim.length = 0;
      const kena = await bot.handleGuard(sock, msgGrup(MEMBER, '.notiforder on'));
      assert.strictEqual(kena, false);
      assert.ok(!terkirim.some((t) => t.content.delete), JSON.stringify(terkirim));
      bot.setGuard(GRUP, 'antipromo', { on: false });
    });

    await tes('data web rusak/aneh disaring, format dibersihkan', async () => {
      const list = T.orderWebList({ recent_purchases: [
        { item_name: '*jahat*\nbaris', product_name: 'FF', created_at: sekarang },
        { item_name: '', product_name: 'FF', created_at: sekarang },
        { item_name: 'A', product_name: 'B', created_at: 'bukan-tanggal' },
        null, 'x',
      ] });
      assert.strictEqual(list.length, 1);
      assert.ok(!list[0].item.includes('*') && !list[0].item.includes('\n'), list[0].item);
      assert.strictEqual(T.orderWebList(null).length, 0);
      assert.strictEqual(T.orderWebList({}).length, 0);
    });
    await tes('instance basi .update: 4 instance, order baru terkirim tepat sekali', async () => {
      // Simulasi spam 4x 30 Des: beberapa instance hasil .update
      // hidup bersamaan, snapshot seen-nya sama-sama basi.
      const GRUP2 = '120363000000000098@g.us';
      setting.notifOrderGrup[GRUP2] = { on: true, seen: {} };
      T.orderWebSeedGrup(GRUP2, lama, sekarang);
      setting.notifOrderGrup[GRUP2].on = true;
      // persist seed ke file biar instance baru memuat keadaan sama
      const diFile = JSON.parse(fs.readFileSync(DATA, 'utf8'));
      diFile.__tokoSetting = diFile.__tokoSetting || {};
      diFile.__tokoSetting.notifOrderGrup = diFile.__tokoSetting.notifOrderGrup || {};
      diFile.__tokoSetting.notifOrderGrup[GRUP2] =
        JSON.parse(JSON.stringify(setting.notifOrderGrup[GRUP2]));
      fs.writeFileSync(DATA, JSON.stringify(diFile, null, 2));
      const basi = [2, 3, 4].map(() =>
        createAntiSwgc({ ownerNumbers: [OWNER], debug: false, buatList: async () => {} }));
      // penjaga generasi: instance lama inert, yang terbaru aktif
      assert.strictEqual(T.latarMasihBaru(), false, 'instance lama harus inert');
      assert.strictEqual(basi[2]._toko.latarMasihBaru(), true, 'instance terbaru aktif');
      terkirim.length = 0;
      assert.strictEqual(await T.cekNotifOrder(sock, baru1), 1, 'instance pertama mengumumkan');
      for (const b of basi) {
        assert.strictEqual(await b._toko.cekNotifOrder(sock, baru1), 0,
          'instance basi tidak mengumumkan ulang (seen sinkron dari file)');
      }
      assert.strictEqual(terkirim.filter((t) => (t.content.text || '').includes('Order web baru')).length, 1,
        'tepat satu pengumuman dari 4 instance');
      // polling bersamaan order berikutnya: kunci global, tetap sekali
      const baru2 = { recent_purchases: [...baru1.recent_purchases,
        { item_name: '140 Diamonds', product_name: 'Free Fire', created_at: sekarang - 30000 }] };
      terkirim.length = 0;
      const hasil = await Promise.all([bot, ...basi].map((b) => b._toko.cekNotifOrder(sock, baru2)));
      assert.strictEqual(hasil.reduce((a, n) => a + n, 0), 1, 'bersamaan tetap sekali: ' + hasil);
      assert.strictEqual(terkirim.filter((t) => (t.content.text || '').includes('Order web baru')).length, 1);
      delete setting.notifOrderGrup[GRUP2];
    });
  } finally {
    if (snapshot !== null) fs.writeFileSync(DATA, snapshot);
  }
  console.log('\nHasil: ' + lolos + ' lolos, ' + gagal + ' gagal');
  process.exit(gagal ? 1 : 0);
})();
