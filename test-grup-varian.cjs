'use strict';
const assert = require('assert');
const { createAntiSwgc } = require('./antiswgc.cjs');
const OWNER = '6281111111111', MEMBER = '6282222222222', BOT = '6283333333333';
const GRUP = '120363000000000000@g.us';
let lolos = 0, gagal = 0;
async function tes(nama, fn) {
  try { await fn(); lolos++; console.log('✅', nama); }
  catch (e) { gagal++; console.log('❌', nama, '-', e.message); }
}
(async () => {
  const terkirim = [], lists = [];
  const bot = createAntiSwgc({
    ownerNumbers: [OWNER], debug: false,
    buatList: async (sock, jid, sections, msg, opts) => { lists.push({ sections, opts }); },
  });
  const sock = {
    user: { id: BOT + '@s.whatsapp.net' },
    groupMetadata: async () => ({ participants: [
      { id: BOT + '@s.whatsapp.net', admin: 'admin' },
      { id: OWNER + '@s.whatsapp.net', admin: 'admin' },
      { id: MEMBER + '@s.whatsapp.net' },
    ] }),
    sendMessage: async (jid, content) => { terkirim.push(content); return { key: { id: 'x' + terkirim.length } }; },
    groupParticipantsUpdate: async () => {}, groupSettingUpdate: async () => {},
  };
  // ML persis preview 54: Pilihan Spesial featured 3 -> grup web
  // WDP 5 -> Item Normal 108 (termasuk Russia + Twilight), urutan
  // item featured lalu harga akhir terkecil seperti render web.
  // Input sengaja diacak biar terbukti bot mengurutkan persis web.
  const items = [];
  items.push(
    { id: 'wdp2', product_id: 'ml', name: 'Weekly Diamond Pass x2', price: 66957, sort_order: 4, group_id: 'g-wdp', enabled: true },
    { id: 'wdp3', product_id: 'ml', name: 'Weekly Diamond Pass x3', price: 100435, sort_order: 6, group_id: 'g-wdp', enabled: true },
    { id: 'wdp4', product_id: 'ml', name: 'Weekly Diamond Pass x4', price: 133914, sort_order: 7, group_id: 'g-wdp', enabled: true },
    { id: 'wdp5', product_id: 'ml', name: 'Weekly Diamond Pass x5', price: 167392, sort_order: 9, group_id: 'g-wdp', enabled: true },
    { id: 'wdp1', product_id: 'ml', name: 'Weekly Diamond Pass⚡', price: 34423, sort_order: 116, group_id: 'g-wdp', enabled: true },
  );
  const nominalMl = [3,5,10,12,14,15,17,18,19,20,22,28,30,33,36,42,44,45,46,50,54,56,59,64,66,67,71,74,78,80,83,85,86,88,89,92,98,100];
  for (let n = 110; nominalMl.length < 106; n += 37) nominalMl.push(n);
  nominalMl.forEach((n, i) => items.push({
    id: n === 86 ? 'v86' : 'dm' + n, product_id: 'ml',
    name: n === 86 ? '86 Diamond' : n + ' (' + Math.max(0, n - 3) + ' + 3) Diamonds',
    price: n === 86 ? 24000 : n === 3 ? 1741 : n === 5 ? 1730 : Math.round(n * 320),
    sort_order: 200 - i, group_id: null, enabled: true,
    ...(n === 110 ? { discount_type: 'percent', discount_value: 10 } : {}),
    ...(n === 12 ? { stock_enabled: true, stock_quantity: 0 } : {}),
    ...(n === 14 ? { stock_enabled: true, stock_quantity: 9 } : {}),
    ...(n === 15 ? { stock_enabled: false, stock_quantity: 5 } : {}),
  }));
  items.push(
    { id: 'rus35', product_id: 'ml', name: '35 (32+3) Diamonds (Russia)', price: 12094, sort_order: 22, group_id: null, enabled: true },
    { id: 'pass1', product_id: 'ml', name: 'Weekly Elite Bundle (55 + 20)', price: 17448, sort_order: 114, group_id: null, enabled: true, featured: true },
    { id: 'pass2', product_id: 'ml', name: 'Weekly Diamond Pass - MURAH', price: 23111, sort_order: 115, group_id: null, enabled: true, featured: true },
    { id: 'pass3', product_id: 'ml', name: 'Monthly Epic Bundle (275 + 180)', price: 86560, sort_order: 117, group_id: null, enabled: true, featured: true },
    { id: 'pass4', product_id: 'ml', name: 'MOBILE LEGENDS Twilight Pass', price: 176773, sort_order: 118, group_id: null, enabled: true },
  );
  // FF persis preview 55: Pilihan Spesial membership murah featured
  // -> grup web MEMBERSHIP -> Item Normal diamond harga naik.
  items.push(
    { id: 'ffm1', product_id: 'ff', name: 'Membership bulanan', price: 87000, sort_order: 0, group_id: 'g-member', enabled: true },
    { id: 'ffm2', product_id: 'ff', name: 'Membership mingguan', price: 31000, sort_order: 131, group_id: 'g-member', enabled: true },
    { id: 'ff140', product_id: 'ff', name: '140 Diamonds', price: 17384, sort_order: 19, group_id: null, enabled: true },
    { id: 'ff5', product_id: 'ff', name: '5 Diamonds', price: 803, sort_order: 0, group_id: null, enabled: true },
    { id: 'ff50b', product_id: 'ff', name: 'Diamond 50', price: 6606, sort_order: 9, group_id: null, enabled: true },
    { id: 'ff50', product_id: 'ff', name: '50 Diamonds', price: 6374, sort_order: 8, group_id: null, enabled: true },
    { id: 'ff210', product_id: 'ff', name: 'a210 Diamond', price: 26070, sort_order: 26, group_id: null, enabled: true },
    { id: 'ffp1', product_id: 'ff', name: 'Membership minggu murah', price: 25000, sort_order: 132, group_id: null, enabled: true, featured: true },
    { id: 'ffp2', product_id: 'ff', name: 'Membership bulan murah', price: 75000, sort_order: 133, group_id: null, enabled: true, featured: true },
  );
  // FC: dua grup web urutan array web, isi harga akhir naik,
  // 1 tanpa grup -> Item Normal sesudah grup.
  items.push(
    { id: 'fc1', product_id: 'fc', name: '100 FC Points', price: 16168, sort_order: 1, group_id: 'g-fcp', enabled: true },
    { id: 'fc2', product_id: 'fc', name: '40 FC Points', price: 6570, sort_order: 0, group_id: 'g-fcp', enabled: true },
    { id: 'sv1', product_id: 'fc', name: '99 Silver', price: 16168, sort_order: 8, group_id: 'g-silver', enabled: true },
    { id: 'sv2', product_id: 'fc', name: '- 39 Silver', price: 6570, sort_order: 7, group_id: 'g-silver', enabled: true },
    { id: 'fcx', product_id: 'fc', name: 'Bonus Acak', price: 1000, sort_order: 0, group_id: null, enabled: true },
  );
  const data = {
    categories: [{ id: 'topup', name: 'Top Up Game' }],
    products: [
      { id: 'ml', name: 'Mobile Legends', category_id: 'topup', image_url: 'https://contoh.id/ml.jpg', description: 'Top up MLBB mudah dan cepat.', form_fields: [{ label: 'ID' }, { label: 'server' }] },
      { id: 'fc', name: 'FC MOBILE', category_id: 'topup', form_fields: [{ label: 'ID' }] },
      { id: 'ff', name: 'Free Fire', category_id: 'topup', form_fields: [{ label: 'Player ID' }] },
    ],
    items: items.slice().reverse(),
    item_groups: [
      { id: 'g-wdp', product_id: 'ml', name: 'wdp', sort_order: 0, enabled: true },
      { id: 'g-member', product_id: 'ff', name: 'MEMBERSHIP', sort_order: 0, enabled: true },
      { id: 'g-fcp', product_id: 'fc', name: 'FC POINTS', sort_order: 0, enabled: true },
      { id: 'g-silver', product_id: 'fc', name: 'SILVER', sort_order: 1, enabled: true },
    ],
    flash_sales: [], operators: [], settings: {},
    payments: [{ name: 'QRIS', enabled: true }],
  };
  bot._toko.state.data = data;
  bot._toko.state.diambilPada = Date.now();
  const msg = (teks, dari = OWNER) => ({ key: { remoteJid: GRUP, participant: dari + '@s.whatsapp.net', id: 'm' + Math.random() }, message: { conversation: teks }, pushName: 'T' });
  let gilir = 0;
  const ketuk = (rowId) => ({ key: { remoteJid: GRUP, participant: '62822222222' + String(10 + (gilir++)) + '@s.whatsapp.net', id: 't' + Math.random() }, message: { listResponseMessage: { singleSelectReply: { selectedRowId: rowId } } }, pushName: 'T' });
  const teksTerkirim = () => terkirim.map((c) => c.text || c.caption || '').join('\n');

  await tes('unit section ML persis preview 54: Spesial, WDP, Item Normal', async () => {
    const grup = bot._toko.grupVarian(data, data.products[0]);
    assert.deepStrictEqual(grup.map((g) => [g.nama, g.varian.length]),
      [['Pilihan Spesial', 3], ['wdp', 5], ['Item Normal', 108]]);
    assert.deepStrictEqual(grup[0].varian.map((v) => v.name),
      ['Weekly Elite Bundle (55 + 20)', 'Weekly Diamond Pass - MURAH', 'Monthly Epic Bundle (275 + 180)']);
    assert.deepStrictEqual(grup[1].varian.map((v) => v.name),
      ['Weekly Diamond Pass⚡', 'Weekly Diamond Pass x2', 'Weekly Diamond Pass x3',
       'Weekly Diamond Pass x4', 'Weekly Diamond Pass x5']);
    assert.deepStrictEqual(grup[2].varian.slice(0, 4).map((v) => v.name),
      ['5 (2 + 3) Diamonds', '3 (0 + 3) Diamonds', '10 (7 + 3) Diamonds', '12 (9 + 3) Diamonds']);
    const namaNormal = grup[2].varian.map((v) => v.name);
    assert.ok(namaNormal.indexOf('36 (33 + 3) Diamonds') < namaNormal.indexOf('35 (32+3) Diamonds (Russia)'), 'Russia di posisi harga web');
    assert.ok(namaNormal.indexOf('35 (32+3) Diamonds (Russia)') < namaNormal.indexOf('42 (39 + 3) Diamonds'));
    assert.ok(namaNormal.includes('MOBILE LEGENDS Twilight Pass'), 'Twilight masuk Item Normal');
    const semuaId = grup.flatMap((g) => g.varian.map((v) => v.id));
    assert.strictEqual(new Set(semuaId).size, 116, 'tidak ada varian dobel/hilang');
  });

  await tes('detail .ml: section persis web, lengkap, teks ke dalam', async () => {
    const t = bot._toko.teksDetail(data, data.products[0], Date.now());
    assert.ok(t.includes('𝗣𝗜𝗟𝗜𝗛𝗔𝗡 𝗦𝗣𝗘𝗦𝗜𝗔𝗟'), t);
    assert.ok(t.includes('𝗪𝗗𝗣'), t);
    assert.ok(t.includes('𝗜𝗧𝗘𝗠 𝗡𝗢𝗥𝗠𝗔𝗟'), t);
    assert.ok(t.indexOf('𝗣𝗜𝗟𝗜𝗛𝗔𝗡 𝗦𝗣𝗘𝗦𝗜𝗔𝗟') < t.indexOf('𝗪𝗗𝗣'));
    assert.ok(t.indexOf('𝗪𝗗𝗣') < t.indexOf('𝗜𝗧𝗘𝗠 𝗡𝗢𝗥𝗠𝗔𝗟'));
    assert.ok(!t.includes('*DIAMOND ('), 'tidak ada kelompok Diamond buatan bot');
    assert.ok(!t.includes('*DIAMOND RUSSIA'), 'tidak ada kelompok Russia buatan bot');
    assert.ok(!t.includes('*PASS & BUNDLE'), 'tidak ada kelompok Pass buatan bot');
    assert.ok(t.indexOf('✎ • 5 (2 + 3) Diamonds') < t.indexOf('✎ • 3 (0 + 3) Diamonds'), 'Item Normal mulai 5 lalu 3 seperti web');
    assert.ok(t.indexOf('✎ • 3 (0 + 3) Diamonds') < t.indexOf('✎ • 10 (7 + 3) Diamonds'));
    assert.ok(t.includes('✎ • 86 Diamond — Rp24.000'));
    assert.ok(!t.includes('…dan'), 'daftar lengkap tanpa ringkasan sisa');
    assert.strictEqual(t.split('\n').filter((b) => b.includes('✎ • ')).length, 116, 'semua 116 varian tampil');
    assert.ok(!t.includes('Pilih Grup'), 'detail tanpa filter');
    assert.ok(t.length > 980, 'teks lengkap memang panjang, bukan caption foto');
    assert.ok(!t.includes('─'), 'tanpa garis pemisah');
    assert.ok(t.includes('*.order ml 86 dm*'), 'petunjuk order: ' + t);
    assert.ok(t.includes('~Rp35.200~ Rp31.680'), 'harga coret diskon tampil: ' + t);
    assert.ok(t.includes('(stok habis)'), 'stok habis ditandai');
    assert.ok(t.includes('(stok 9)'), 'sisa stok item stock_enabled tampil: ' + t);
    assert.ok(!t.includes('(stok 5)'), 'item tanpa hitungan stok tidak ditulisi stok');
    const grupNormal = bot._toko.grupVarian(data, data.products[0]).find((g) => g.nama === 'Item Normal');
    const rowsStok = bot._toko.sectionsVarian(data, data.products[0], grupNormal, 1, Date.now())[0].rows;
    assert.ok(rowsStok.some((r) => r.description.includes('stok habis')), 'Cek Item: stok habis tampil');
    const semuaRows = [1, 2].flatMap((h) => bot._toko.sectionsVarian(data, data.products[0], grupNormal, h, Date.now())[0].rows);
    assert.ok(semuaRows.some((r) => r.description.includes('stok 9')), 'Cek Item: sisa stok tampil');
    assert.ok(!semuaRows.some((r) => r.description.includes('stok 5')), 'Cek Item: tanpa hitungan stok tidak tampil');
  });

  await tes('.ml sesi1 semaksimal batas footer, sesi2 sisa saja', async () => {
    terkirim.length = 0; lists.length = 0;
    const b = bot._toko.detailBagian(data, data.products[0], Date.now());
    assert.ok(b.footer1.length <= 8192, 'footer1 muat batas aman: ' + b.footer1.length); assert.strictEqual(b.sisa, 0, 'ML 116 full satu sesi');
    assert.strictEqual(b.tampil + b.sisa, 116); console.log('ML sesi1', b.tampil, 'item footer', b.footer1.length, 'sesi2', b.sisa);
    await bot.handleGuardCommand(sock, msg('.ml'), '.ml');
    assert.strictEqual(lists.length, 1, 'sesi1 satu bubble');
    assert.strictEqual(terkirim.length, 0, 'sesi2 belum keluar sebelum klik');
    const l = lists[0];
    assert.strictEqual(l.opts.gambarProduk, 'https://contoh.id/ml.jpg', 'header foto produk, bukan banner');
    assert.ok(l.opts.isi.startsWith('*Mobile Legends*'), l.opts.isi);
    assert.ok(l.opts.footer.includes('𝗣𝗜𝗟𝗜𝗛𝗔𝗡 𝗦𝗣𝗘𝗦𝗜𝗔𝗟') && l.opts.footer.includes('𝗪𝗗𝗣'), l.opts.footer);
    if (b.sisa > 0) {
      assert.strictEqual(l.opts.judul, 'Lihat Lanjutannya');
      assert.ok(new RegExp('Masih ada ' + b.sisa + ' item lagi').test(l.opts.footer), l.opts.footer);
      assert.strictEqual(l.sections[0].rows[0].title, 'Lanjut Item 2');
      await bot.handleGuard(sock, ketuk(l.sections[0].rows[0].id));
      assert.strictEqual(lists.length, 2, 'sesi2 satu bubble');
      const l2 = lists[1];
      assert.ok(l2.opts.isi.startsWith('*Mobile Legends — Item Normal (lanjutan)*'), l2.opts.isi);
      const totalBullet = (l.opts.footer + '\n' + l2.opts.footer).split('\n').filter((x) => x.includes('✎ • ')).length;
      assert.strictEqual(totalBullet, 116, 'sesi1+sesi2 lengkap 116 varian');
      assert.ok((l.opts.footer + l2.opts.footer).includes('MOBILE LEGENDS Twilight Pass'), 'Twilight ikut'); console.log('ML sesi1', b.tampil, 'item footer', b.footer1.length, 'sesi2', b.sisa, 'item footer', b.footer2.length);
      assert.ok(l2.opts.footer.trimEnd().endsWith('Ketik .order <produk> buat order'), 'petunjuk order paling bawah sesi2');
    } else {
      assert.strictEqual(l.opts.judul, 'Cek Item', 'muat semua: tanpa tombol lanjut');
      assert.strictEqual(l.opts.footer.split('\n').filter((x) => x.includes('✎ • ')).length, 116);
    }
  });

  await tes('pilih kelompok: langsung variannya, tanpa filter lagi', async () => {
    terkirim.length = 0; lists.length = 0;
    await bot.handleGuard(sock, ketuk('.listgrup ml pilihan-spesial'));
    assert.strictEqual(lists.length, 0, 'tidak ada filter/tombol lagi');
    assert.strictEqual(terkirim.length, 1, 'tepat satu pesan');
    const t = teksTerkirim();
    assert.ok(t.startsWith('*Mobile Legends — Pilihan Spesial*'), t);
    assert.strictEqual(t.split('\n').filter((b) => b.includes('✎ • ')).length, 3, '3 varian langsung tampil');
    assert.ok(!t.includes('ketuk Cek Item') && !t.includes('Cek Item di bawah'), t);
    assert.ok(t.trimEnd().endsWith('Ketik .order <produk> buat order'), 'petunjuk order paling bawah');
    // Kelompok besar juga langsung full, tanpa filter/sesi halaman.
    terkirim.length = 0; lists.length = 0;
    await bot.handleGuard(sock, ketuk('.listgrup ml item-normal'));
    assert.strictEqual(lists.length, 0, 'Item Normal tanpa filter lagi');
    assert.strictEqual(terkirim.length, 1, 'Item Normal satu pesan full');
    const tn = teksTerkirim();
    assert.strictEqual(tn.split('\n').filter((b) => b.includes('✎ • ')).length, 108, '108 varian langsung tampil');
    assert.ok(tn.indexOf('5 (2 + 3)') < tn.indexOf('3 (0 + 3)'), 'urutan web');
    assert.ok(!tn.includes('Varian berikutnya') && !tn.includes('ketuk Cek Item'), tn);
    assert.ok(tn.trimEnd().endsWith('Ketik .order <produk> buat order'));
  });

  await tes('ketuk varian -> format order terisi varian + harga', async () => {
    terkirim.length = 0;
    await bot.handleGuard(sock, ketuk('.listvarian ml v86'));
    const t = teksTerkirim();
    assert.ok(t.includes('📦 Produk: Mobile Legends'), t);
    assert.ok(t.includes('💎 Varian: 86 Diamond'), t);
    assert.ok(t.includes('💰 Harga 86 Diamond: *Rp24.000*'), t);
    terkirim.length = 0; lists.length = 0;
    await bot.handleGuard(sock, ketuk('.listgrup ml g-wdp'));
    assert.strictEqual(lists.length, 0, 'WDP tanpa filter lagi');
    assert.strictEqual(terkirim.length, 1, 'WDP satu pesan');
    assert.strictEqual(teksTerkirim().split('\n').filter((b) => b.includes('✎ • ')).length, 5, '5 varian WDP langsung tampil');
    assert.ok(!teksTerkirim().includes('ketuk Cek Item'), teksTerkirim());
  });

  await tes('FF persis preview 55 + FC grup web lalu Item Normal', async () => {
    const grupFf = bot._toko.grupVarian(data, data.products[2]);
    assert.deepStrictEqual(grupFf.map((g) => [g.nama, g.varian.length]),
      [['Pilihan Spesial', 2], ['Membership', 2], ['Item Normal', 5]]);
    assert.deepStrictEqual(grupFf[0].varian.map((v) => v.name),
      ['Membership minggu murah', 'Membership bulan murah']);
    assert.deepStrictEqual(grupFf[1].varian.map((v) => v.name),
      ['Membership mingguan', 'Membership bulanan']);
    assert.deepStrictEqual(grupFf[2].varian.map((v) => v.name),
      ['5 Diamonds', '50 Diamonds', 'Diamond 50', '140 Diamonds', 'a210 Diamond']);
    const tff = bot._toko.teksDetail(data, data.products[2], Date.now());
    assert.ok(tff.indexOf('𝗣𝗜𝗟𝗜𝗛𝗔𝗡 𝗦𝗣𝗘𝗦𝗜𝗔𝗟') < tff.indexOf('𝗠𝗘𝗠𝗕𝗘𝗥𝗦𝗛𝗜𝗣'), tff);
    assert.ok(tff.indexOf('𝗠𝗘𝗠𝗕𝗘𝗥𝗦𝗛𝗜𝗣') < tff.indexOf('𝗜𝗧𝗘𝗠 𝗡𝗢𝗥𝗠𝗔𝗟'), tff);
    assert.ok(!tff.includes('*PASS & BUNDLE'), 'membership murah tidak nyangkut bawah');
    const t = bot._toko.teksDetail(data, data.products[1], Date.now());
    const iFcp = t.indexOf('𝗙𝗖 𝗣𝗢𝗜𝗡𝗧𝗦');
    const iSilver = t.indexOf('𝗦𝗜𝗟𝗩𝗘𝗥');
    const iNormal = t.indexOf('𝗜𝗧𝗘𝗠 𝗡𝗢𝗥𝗠𝗔𝗟');
    assert.ok(iFcp > -1 && iSilver > iFcp && iNormal > iSilver, t);
    assert.ok(t.indexOf('40 FC Points') < t.indexOf('100 FC Points'), 'FC Points harga naik');
    assert.ok(t.indexOf('- 39 Silver') < t.indexOf('99 Silver'), 'Silver harga naik');
    assert.ok(!t.includes('…dan'), 'grup kecil tampil lengkap tanpa sisa');
    lists.length = 0;
    await bot.handleGuardCommand(sock, msg('.fc'), '.fc');
    assert.strictEqual(lists.length, 1, 'produk kecil satu sesi'); assert.strictEqual(lists[0].opts.judul, 'Cek Item', 'tanpa tombol lanjut');
  });

  await tes('.order ml 86 dm pencocokan varian tetap jalan', async () => {
    terkirim.length = 0;
    await bot.handleGuardCommand(sock, msg('.order ml 86 dm'), '.order ml 86 dm');
    const t = teksTerkirim();
    assert.ok(t.includes('💎 Varian: 86 Diamond') && t.includes('*Rp24.000*'), t);
  });

  console.log('\n' + lolos + ' lolos, ' + gagal + ' gagal');
  process.exit(gagal ? 1 : 0);
})();
