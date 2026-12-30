'use strict';
// Flash sale web per item (item_id) vs per produk (item_id kosong),
// persis store-live.js flashFor/flashCheapest. Kasus 30 Des 2026:
// AM 1 tahun Rp1.000 flash -50% jadi Rp500 di web, bot lama
// memotong semua varian sehingga item Rp500 ikut jadi Rp250 dan
// pengumuman .notifpromo menulis mulai Rp250, terkirim 4x karena
// interval instance lama sesudah .update tidak mati.
const assert = require('assert');
const { createAntiSwgc } = require('./antiswgc.cjs');
let lolos = 0, gagal = 0;
async function tes(nama, fn) {
  try { await fn(); lolos++; console.log('✅', nama); }
  catch (e) { gagal++; console.log('❌', nama, '-', e.message); }
}
(async () => {
  const bot = createAntiSwgc({ ownerNumbers: ['6281111111111'], debug: false });
  const T = bot._toko;
  const skrg = Date.now();
  const katalog = {
    categories: [{ id: 'c1', name: 'Aplikasi Premium' }],
    products: [{ id: 'am', category_id: 'c1', name: 'alight motion', is_closed: false, enabled: true }],
    items: [
      { id: 'am1', product_id: 'am', name: 'alight motion 1 tahun', price: 1000, discount_type: 'none', discount_value: 0, enabled: true, featured: true, sort_order: 1, stock_enabled: true, stock_quantity: 9 },
      { id: 'am2', product_id: 'am', name: '1tahun shering', price: 500, discount_type: 'none', discount_value: 0, enabled: true, sort_order: 2, stock_enabled: true, stock_quantity: 0 },
      { id: 'am3', product_id: 'am', name: 'alight motion 1 tahun privat', price: 3000, discount_type: 'none', discount_value: 0, enabled: true, sort_order: 3 },
    ],
    item_groups: [],
    flash_sales: [{ id: 'f1', product_id: 'am', item_id: 'am1', discount_percent: 50, starts_at: skrg - 60000, ends_at: skrg + 41 * 24 * 3600000 }],
  };
  const produk = katalog.products[0];

  await tes('flash per item hanya memotong item itu (1000->500, 500 tetap, 3000 tetap)', () => {
    const flash = T.flash(katalog, 'am', skrg, 'am1');
    assert.strictEqual(T.hargaVarian(katalog.items[0], flash).total, 500);
    assert.strictEqual(T.hargaVarian(katalog.items[1], flash).total, 500);
    assert.strictEqual(T.hargaVarian(katalog.items[2], flash).total, 3000);
    assert.strictEqual(T.flash(katalog, 'am', skrg, 'am2'), null);
  });

  await tes('detail produk harga persis web, tidak ada Rp250', () => {
    const teks = T.teksDetail(katalog, produk, skrg);
    assert.ok(teks.includes('~Rp1.000~ Rp500'), teks);
    assert.ok(!teks.includes('Rp250'), teks);
    assert.ok(teks.includes('1tahun shering — Rp500'), teks);
    assert.ok(teks.includes('privat — Rp3.000'), teks);
  });

  await tes('pengumuman notifpromo format preview 78 harga sebelum/sesudah persis web', () => {
    const list = T.flashAktifList(katalog, skrg);
    assert.strictEqual(list.length, 1);
    const teks = T.teksNotifFlash(katalog, list[0], skrg);
    assert.strictEqual(teks,
      '🔥 *Flash sale -50%*\n*alight motion*\n~Rp1.000~ *-50%*\n*Rp500* (stok 9)\n' +
      'berakhir 41 hari 0 jam lagi\nOrder: *.order alight motion*');
  });

  await tes('flash per produk (item_id kosong) kena semua item, termurah yang diumumkan', () => {
    const kat2 = JSON.parse(JSON.stringify(katalog));
    kat2.flash_sales = [{ id: 'f2', product_id: 'am', item_id: null, discount_percent: 50, starts_at: skrg - 60000, ends_at: skrg + 3600000 }];
    const teks = T.teksNotifFlash(kat2, T.flashAktifList(kat2, skrg)[0], skrg);
    assert.ok(teks.includes('~Rp500~ *-50%*\n*Rp250* (stok habis)'), teks);
    assert.strictEqual(T.hargaVarian(kat2.items[2], T.flash(kat2, 'am', skrg, 'am3')).total, 1500);
  });

  await tes('flash per item menang atas flash per produk buat item itu', () => {
    const kat3 = JSON.parse(JSON.stringify(katalog));
    kat3.flash_sales.push({ id: 'f3', product_id: 'am', item_id: null, discount_percent: 90, starts_at: skrg - 60000, ends_at: skrg + 3600000 });
    assert.strictEqual(T.flash(kat3, 'am', skrg, 'am1').discount_percent, 50);
    assert.strictEqual(T.flash(kat3, 'am', skrg, 'am3').discount_percent, 90);
  });

  await tes('diskon varian dulu baru flash, coretan = harga sebelum flash persis web', () => {
    const kat4 = JSON.parse(JSON.stringify(katalog));
    kat4.items[0].price = 20000;
    kat4.items[0].discount_type = 'percent';
    kat4.items[0].discount_value = 10;
    kat4.flash_sales[0].discount_percent = 20;
    const teks = T.teksNotifFlash(kat4, T.flashAktifList(kat4, skrg)[0], skrg);
    assert.ok(teks.includes('~Rp18.000~ *-20%*\n*Rp14.400* (stok 9)'), teks);
  });

  await tes('.promo pelanggan: 1 flash bernomor 1. persis preview 79', () => {
    const teks = T.teksPromo(katalog, skrg);
    assert.ok(teks.startsWith('🏷️ *PROMO LAGI JALAN*\n'), teks);
    assert.ok(teks.includes('\n\n1. 🔥 *Flash sale -50%*\n*alight motion*\n~Rp1.000~ *-50%*\n*Rp500* (stok 9)'), teks);
    assert.ok(!teks.includes('2. 🔥'), teks);
    assert.ok(!teks.includes('Rp250'), teks);
  });

  await tes('.promo 3 flash bernomor 1. 2. 3. jarak baris kosong antar promo', () => {
    const kat6 = JSON.parse(JSON.stringify(katalog));
    kat6.products.push(
      { id: 'vc', category_id: 'c1', name: 'villain crash', is_closed: false, enabled: true },
      { id: 'ml', category_id: 'c1', name: 'Mobile Legends', is_closed: false, enabled: true });
    kat6.items.push(
      { id: 'vc1', product_id: 'vc', name: 'villain crash 1 bulan', price: 12857, discount_type: 'none', discount_value: 0, enabled: true, sort_order: 1 },
      { id: 'ml1', product_id: 'ml', name: '3 Diamond', price: 2163, discount_type: 'none', discount_value: 0, enabled: true, sort_order: 1 });
    kat6.flash_sales.push(
      { id: 'f-vc', product_id: 'vc', item_id: null, discount_percent: 30, starts_at: skrg - 60000, ends_at: skrg + 2 * 24 * 3600000 },
      { id: 'f-ml', product_id: 'ml', item_id: null, discount_percent: 20, starts_at: skrg - 60000, ends_at: skrg + 5 * 3600000 });
    const teks = T.teksPromo(kat6, skrg);
    assert.ok(teks.includes('1. 🔥 *Flash sale -50%*'), teks);
    assert.ok(teks.includes('\n\n2. 🔥 *Flash sale -30%*\n*villain crash*'), teks);
    assert.ok(teks.includes('\n\n3. 🔥 *Flash sale -20%*\n*Mobile Legends*'), teks);
  });

  await tes('.promo khusus flash sale: diskon varian biasa tidak ikut', () => {
    const kat5 = JSON.parse(JSON.stringify(katalog));
    kat5.flash_sales = [];
    kat5.items[2].discount_type = 'percent';
    kat5.items[2].discount_value = 10;
    assert.strictEqual(T.teksPromo(kat5, skrg), null);
    // flash jalan + produk lain cuma diskon varian: yang tampil flash saja
    const kat7 = JSON.parse(JSON.stringify(katalog));
    kat7.products.push({ id: 'vc', category_id: 'c1', name: 'villain crash', is_closed: false, enabled: true });
    kat7.items.push({ id: 'vc1', product_id: 'vc', name: 'villain crash 1 bulan', price: 10000, discount_type: 'percent', discount_value: 10, enabled: true, sort_order: 1 });
    const teks = T.teksPromo(kat7, skrg);
    assert.ok(teks.includes('1. 🔥 *Flash sale -50%*'), teks);
    assert.ok(!teks.includes('villain crash'), teks);
    assert.ok(!teks.includes('lagi diskon'), teks);
  });

  await tes('stok item flash tampil di pengumuman + .promo, tanpa stock_enabled tidak ditulisi', () => {
    const teks = T.teksNotifFlash(katalog, T.flashAktifList(katalog, skrg)[0], skrg);
    assert.ok(teks.includes('*Rp500* (stok 9)'), teks);
    assert.ok(T.teksPromo(katalog, skrg).includes('(stok 9)'));
    const kat8 = JSON.parse(JSON.stringify(katalog));
    delete kat8.items[0].stock_enabled; delete kat8.items[0].stock_quantity;
    const tanpa = T.teksNotifFlash(kat8, T.flashAktifList(kat8, skrg)[0], skrg);
    assert.ok(tanpa.includes('*Rp500*\nberakhir'), tanpa);
    assert.ok(!tanpa.includes('stok'), tanpa);
    const kat9 = JSON.parse(JSON.stringify(katalog));
    kat9.items[0].stock_quantity = 0;
    assert.ok(T.teksNotifFlash(kat9, T.flashAktifList(kat9, skrg)[0], skrg).includes('*Rp500* (stok habis)'));
  });

  await tes('anti dobel: kunci lama tanpa item_id tidak diumumkan ulang sesudah update', () => {
    const grup = '120363999999999998@g.us';
    const st = T.settingStore();
    const simpan = st.notifPromoGrup[grup];
    st.notifPromoGrup[grup] = { on: true, seen: { ['am|50|' + katalog.flash_sales[0].ends_at]: skrg } };
    assert.strictEqual(T.flashBaruGrup(grup, katalog, skrg).length, 0);
    st.notifPromoGrup[grup] = { on: true, seen: {} };
    assert.strictEqual(T.flashBaruGrup(grup, katalog, skrg).length, 1);
    assert.strictEqual(T.flashBaruGrup(grup, katalog, skrg).length, 0);
    if (simpan) st.notifPromoGrup[grup] = simpan; else delete st.notifPromoGrup[grup];
  });

  await tes('interval latar instance baru mematikan interval instance lama (.update)', () => {
    const reg1 = { ...globalThis.__antiswgcIntervalLatar };
    createAntiSwgc({ ownerNumbers: ['6281111111111'], debug: false });
    const reg2 = globalThis.__antiswgcIntervalLatar;
    for (const kunci of ['notifpromo-order', 'jadwal-ultah', 'backupauto']) {
      assert.ok(reg2[kunci], kunci + ' tidak terpasang');
      assert.notStrictEqual(reg2[kunci], reg1[kunci], kunci + ' masih interval lama');
    }
  });

  console.log('\n' + lolos + ' lolos, ' + gagal + ' gagal');
  process.exit(gagal ? 1 : 0);
})();
