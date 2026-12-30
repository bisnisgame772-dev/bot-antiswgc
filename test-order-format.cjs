'use strict';
// Tes koreksi .order: tanpa chat admin/link web, .order ff format varian
// kosong isi manual, .order ff 140 dm varian otomatis terisi + harga live.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const DATA = path.join(__dirname, 'antiswgc.json');
const snapshot = fs.existsSync(DATA) ? fs.readFileSync(DATA, 'utf8') : null;
const { createAntiSwgc } = require('./antiswgc.cjs');

const OWNER = '6281111111111', ADMIN = '6284444444444', MEMBER = '6282222222222', BOT = '6283333333333';
const GRUP = '120363000000000000@g.us';
let lolos = 0, gagal = 0;
async function tes(nama, fn) {
  try { await fn(); lolos++; console.log('✅', nama); }
  catch (e) { gagal++; console.log('❌', nama, '-', e.message); }
}
const sekarang = Date.now();
const KATALOG = {
  categories: [{ id: 'c1', name: 'Top Up Game' }],
  products: [
    { id: 'ff', category_id: 'c1', name: 'Free Fire', is_closed: false,
      form_fields: [{ id:'player_id', label: 'Player ID', placeholder: '123456789', required: true, type:'text' }] },
    { id: 'ml', category_id: 'c1', name: 'Mobile Legends', is_closed: false,
      form_fields: [{ id:'id', label: 'ID', placeholder: '123456789', required: true, type:'number' }, { id:'server', label: 'server', placeholder: '1234', required: true, type:'number' }] },
    { id: 'tutup', category_id: 'c1', name: 'Produk Tutup', is_closed: true },
    { id: 'am', category_id: 'c1', name: 'alight motion', is_closed: false,
      form_fields: [{ id:'p', label: 'angka bebas', placeholder: 'isi angka', required: true, type:'number' }] },
    { id: 'netflix', category_id: 'c1', name: 'Netflix', is_closed: false,
      form_fields: [
        { id:'d', label: 'device', placeholder: 'isi device yg mau di pakek', required: true, type:'text' },
        { id:'l', label: 'lokasi', placeholder: 'isi lokasi hp kamu sekarang', required: true, type:'text' },
        { id:'w', label: 'WhatsApp', placeholder: 'isi nomer wa yg aktif', required: true, type:'text' }] },
    { id: 'tanpaform', category_id: 'c1', name: 'FC MOBILE', is_closed: false, form_fields: [] },
  ],
  items: [
    { id: 'i1', product_id: 'ff', name: '140 Diamonds', price: 20000, discount_type: 'percent', discount_value: 10, enabled: true },
    { id: 'i2', product_id: 'ff', name: '70 Diamonds', price: 10000, enabled: true },
    { id: 'i3', product_id: 'ml', name: '86 Diamonds', price: 20000, enabled: true },
  ],
  operators: [{ name: 'Admin', phone: '6289999999999', enabled: true }],
  payments: [{ name: 'QRIS', description: 'QRIS akan dikirim via WhatsApp.', enabled: true }],
  socials: [], settings: {},
  flash_sales: [{ product_id: 'ff', discount_percent: 20, starts_at: sekarang - 60000, ends_at: sekarang + 3600000 }],
};

const terkirim = [];
const lists = [];
const bot = createAntiSwgc({ ownerNumbers: [OWNER], debug: false,
  buatList: async (sock, jid, sections, msg, opts) => { lists.push({ sections, opts }); } });
bot._toko.state.data = JSON.parse(JSON.stringify(KATALOG));
bot._toko.state.diambilPada = Date.now();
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
const teks = () => terkirim.map((t) => t.content.text || t.content.caption || '').join('\n---\n');
let urutPengirim = 0;
async function perintah(cmd) {
  terkirim.length = 0; lists.length = 0;
  // pengirim beda tiap perintah biar tidak kena cooldown anti-spam toko
  const dari = '62822222222' + String(10 + (urutPengirim++));
  await bot.handleGuardCommand(sock, msgGrup(dari, cmd), cmd);
  // .list sekarang filter interaktif: isi list ikut diaudit
  return [teks(), ...lists.map((l) => l.opts.isi || '')].filter(Boolean).join('\n---\n');
}
const bersih = (t) => !/chat admin|wa\.me|\?produk=|diamondku-store\.my\.id/i.test(t);

(async () => {
  try {
    await tes('.order ff: format muncul, varian kosong isi manual, tanpa chat admin/link', async () => {
      const t = await perintah('.order ff');
      assert.ok(t.includes('FORMAT ORDER'), t);
      assert.ok(t.includes('Produk: Free Fire'), t);
      assert.ok(/Item:\s*\n/.test(t), 'item harus kosong: ' + JSON.stringify(t));
      assert.ok(t.includes('🔹 Player ID *: (123456789)'), t);
      assert.ok(t.indexOf('Player ID') < t.indexOf('Item:'), 'field web harus sebelum Item: ' + t);
      assert.ok(t.includes('🔢 Jumlah: 1') && /Metode Pembayaran \*:\s*\n/.test(t) && t.includes('🎟️ Kode promo (opsional):'), t);
      assert.ok(!t.includes('Catatan:') && !/Admin\s*:/.test(t), 'tanpa Catatan/Admin: ' + t);
      assert.ok(t.includes('kirim di grup ini'), t);
      assert.ok(bersih(t), 'masih ada chat admin/link: ' + t);
      assert.ok(!t.includes('Harga'), 'tanpa nominal jangan ada harga: ' + t);
    });
    await tes('.order ff 140 dm: varian otomatis terisi + harga diskon/flash', async () => {
      const t = await perintah('.order ff 140 dm');
      assert.ok(t.includes('Item: 140 Diamonds'), t);
      assert.ok(t.includes('Rp14.400'), '20000-10%-20% harus Rp14.400: ' + t);
      assert.ok(bersih(t), t);
    });
    await tes('.order ff 140 (angka polos) + .order ff 140 diamond sama-sama nyambung', async () => {
      assert.ok((await perintah('.order ff 140')).includes('Item: 140 Diamonds'));
      assert.ok((await perintah('.order ff 140 diamond')).includes('Item: 140 Diamonds'));
      assert.ok((await perintah('.order ff 140 diamonds')).includes('Item: 140 Diamonds'));
    });
    await tes('.order ml 86 dm: produk lain juga otomatis terisi', async () => {
      const t = await perintah('.order ml 86 dm');
      assert.ok(t.includes('Produk: Mobile Legends') && t.includes('Item: 86 Diamonds'), t);
      assert.ok(t.includes('Rp20.000'), t);
      assert.ok(bersih(t), t);
    });
    await tes('nominal ngawur: format tetap, varian sesuai ketikan, tanpa harga karangan', async () => {
      const t = await perintah('.order ff 999 dm');
      assert.ok(t.includes('FORMAT ORDER') && t.includes('Item: 999 dm'), t);
      assert.ok(t.includes('tidak ditemukan di list item') && t.includes('.ff'), t);
      assert.ok(!/Harga .*Rp/.test(t), 'jangan karang harga: ' + t);
      assert.ok(bersih(t), t);
    });
    await tes('produk tutup tetap ditolak, tanpa chat admin/link', async () => {
      const t = await perintah('.order produk tutup');
      assert.ok(/tutup sementara/i.test(t) && !t.includes('FORMAT ORDER'), t);
      assert.ok(bersih(t), t);
    });
    await tes('audit toko: tidak ada chat admin/wa.me di semua balasan, .admin redirect', async () => {
      for (const cmd of ['.menu toko', '.list', '.ff', '.produk produk tutup', '.promo',
        '.bayar', '.caraorder', '.garansi', '.testimoni', '.cekorder', '.order']) {
        const t = await perintah(cmd);
        assert.ok(t.length > 0, cmd + ' tidak membalas');
        assert.ok(!/chat admin|wa\.me/i.test(t), cmd + ' masih ada chat admin: ' + t);
      }
      const menu = await perintah('.menu toko');
      assert.ok(!menu.includes('.admin'), 'menu toko masih ada .admin: ' + menu);
      const sambutan = bot._toko.teksSambutanOrder(['6282222222222@s.whatsapp.net']);
      assert.ok(sambutan.includes('.list') && sambutan.includes('.order') && sambutan.includes('.bayar'), sambutan);
      assert.ok(!/\.admin|chat admin|wa\.me/i.test(sambutan), sambutan);
      const tAdmin = await perintah('.admin');
      assert.ok(tAdmin.includes('.order') && tAdmin.includes('diamondku-store.my.id'), tAdmin);
      assert.ok(!/chat admin|wa\.me/i.test(tAdmin), tAdmin);
      const toko = bot._toko.MENU_CATS.find((c) => c.id === 'toko');
      assert.strictEqual(toko.features.length, 17);
      assert.ok(!toko.features.includes('admin'));
    });
    await tes('.order AM/ML/Netflix: field persis form web masing-masing, urutan web', async () => {
      const am = await perintah('.order am');
      assert.ok(am.includes('Produk: alight motion') && am.includes('🔹 angka bebas *: (isi angka)'), am);
      assert.ok(am.indexOf('angka bebas') < am.indexOf('Item:') && am.indexOf('Item:') < am.indexOf('Jumlah:') &&
        am.indexOf('Jumlah:') < am.indexOf('Metode Pembayaran') && am.indexOf('Metode Pembayaran') < am.indexOf('Kode promo'), am);
      const ml = await perintah('.order ml');
      assert.ok(ml.includes('🔹 ID *: (123456789)') && ml.includes('🔹 server *: (1234)'), ml);
      assert.ok(ml.indexOf('🔹 ID') < ml.indexOf('🔹 server') && ml.indexOf('🔹 server') < ml.indexOf('Item:'), ml);
      const nf = await perintah('.order netflix');
      for (const f of ['device *: (isi device yg mau di pakek)','lokasi *: (isi lokasi hp kamu sekarang)','WhatsApp *: (isi nomer wa yg aktif)'])
        assert.ok(nf.includes('🔹 ' + f), nf);
      assert.ok(nf.indexOf('device') < nf.indexOf('lokasi') && nf.indexOf('lokasi') < nf.indexOf('WhatsApp'), nf);
      for (const t of [am, ml, nf]) assert.ok(!t.includes('Catatan:') && !/Admin\s*:/.test(t), t);
    });
    await tes('produk tanpa form_fields web: tanpa field karangan', async () => {
      const t = await perintah('.order fc mobile');
      assert.ok(t.includes('Produk: FC MOBILE') && t.includes('Item:') && t.includes('Jumlah: 1'), t);
      assert.ok(!t.includes('🔹') && !t.includes('Nickname'), t);
    });
    await tes('live: .order ff kosong + .order ff 140 dm harga katalog asli', async () => {
      const hasil = await bot._toko.ambil({ paksa: true });
      const p0 = bot._toko.parseOrder(hasil.data, 'ff');
      const t0 = bot._toko.teksOrder(hasil.data, p0.produk, p0.sisa);
      assert.ok(/Item:\s*\n/.test(t0) && bersih(t0), t0);
      const p1 = bot._toko.parseOrder(hasil.data, 'ff 140 dm');
      const t1 = bot._toko.teksOrder(hasil.data, p1.produk, p1.sisa);
      assert.ok(/Item: 140/.test(t1), t1);
      assert.ok(/Harga .*Rp[\d.]+/.test(t1), t1);
      assert.ok(bersih(t1), t1);
      console.log('   live:', t1.split('\n').find((b) => b.includes('Harga')));
      const p2 = bot._toko.parseOrder(hasil.data, 'ml 86 dm');
      const t2 = bot._toko.teksOrder(hasil.data, p2.produk, p2.sisa);
      assert.ok(/Item: 86/.test(t2) && bersih(t2), t2);
      console.log('   live:', t2.split('\n').find((b) => b.includes('Harga')));
      // audit SEMUA produk live: field persis form web + urutan web
      let diaudit = 0;
      for (const produk of hasil.data.products) {
        if (produk.is_closed) continue;
        const t = bot._toko.teksOrder(hasil.data, produk, '');
        assert.ok(t.includes('Produk: ' + produk.name), produk.name + ': ' + t);
        let pos = -1;
        for (const f of (produk.form_fields || [])) {
          const baris = '🔹 ' + f.label + (f.required ? ' *' : ' (opsional)') + ': ' +
            (f.placeholder ? '(' + f.placeholder + ')' : '');
          const i = t.indexOf(baris);
          assert.ok(i > pos, produk.name + ' field/urutan salah: ' + baris + '\n' + t);
          pos = i;
        }
        assert.ok(t.indexOf('Item:') > pos, produk.name + ' Item harus sesudah field: ' + t);
        assert.ok(t.indexOf('Jumlah: 1') > t.indexOf('Item:') &&
          t.indexOf('Metode Pembayaran *:') > t.indexOf('Jumlah: 1') &&
          t.indexOf('Kode promo (opsional):') > t.indexOf('Metode Pembayaran *:'), produk.name + ': ' + t);
        assert.ok(!t.includes('Catatan:') && !/Admin\s*:/.test(t), produk.name + ': ' + t);
        diaudit++;
      }
      console.log('   live audit format order:', diaudit, 'produk terbuka persis form web');
      assert.ok(diaudit >= 30, 'produk diaudit terlalu sedikit: ' + diaudit);
    });
  } finally {
    if (snapshot !== null) fs.writeFileSync(DATA, snapshot);
  }
  console.log('\nHasil: ' + lolos + ' lolos, ' + gagal + ' gagal');
  process.exit(gagal ? 1 : 0);
})();
