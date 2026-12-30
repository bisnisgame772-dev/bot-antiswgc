'use strict';
const assert = require('assert');
const { createAntiSwgc } = require('./antiswgc.cjs');

const OWNER = '6281111111111';
const MEMBER = '6282222222222';
const BOT = '6283333333333';
const GRUP = '120363000000000000@g.us';
let lolos = 0, gagal = 0;
async function tes(nama, fn) {
  try { await fn(); lolos++; console.log('✅', nama); }
  catch (e) { gagal++; console.log('❌', nama, '-', e.message); }
}

function buatBot() {
  const terkirim = [];
  const lists = [];
  const bot = createAntiSwgc({
    ownerNumbers: [OWNER], debug: false,
    buatList: async (sock, jid, sections, msg, opts) => { lists.push({ jid, sections, opts }); },
  });
  const sock = {
    user: { id: BOT + '@s.whatsapp.net' },
    groupMetadata: async () => ({ participants: [
      { id: BOT + '@s.whatsapp.net', admin: 'admin' },
      { id: OWNER + '@s.whatsapp.net', admin: 'admin' },
      { id: MEMBER + '@s.whatsapp.net' },
    ] }),
    sendMessage: async (jid, content, opts) => { terkirim.push({ jid, content }); return { key: { id: 'x' + terkirim.length } }; },
    groupParticipantsUpdate: async () => {},
    groupSettingUpdate: async () => {},
  };
  const msgGrup = (dari, teks) => ({
    key: { remoteJid: GRUP, participant: dari + '@s.whatsapp.net', id: 'm' + Math.random() },
    message: { conversation: teks }, pushName: 'Tester',
  });
  const teksTerakhir = () => terkirim.map((t) => t.content.text || t.content.caption || '').join('\n---\n');
  return { bot, sock, terkirim, lists, msgGrup, teksTerakhir };
}

// katalog palsu: diskon varian 10% + flash 20% dari Rp20.000 = Rp14.400
function katalogPalsu() {
  const now = Date.now();
  return {
    categories: [{ id: 'topup', name: 'Top Up Game' }],
    products: [
      { id: 'ml', name: 'Mobile Legends', category_id: 'topup', is_closed: false, image_url: 'https://contoh.id/ml.jpg', description: 'Diamond ML' },
      { id: 'tutup1', name: 'Produk Tutupku', category_id: 'topup', is_closed: true },
    ],
    items: [
      { id: 'i1', product_id: 'ml', name: '86 Diamond', price: 20000, discount_type: 'percent', discount_value: 10, enabled: true },
      { id: 'i2', product_id: 'ml', name: '172 Diamond', price: 40000, enabled: true },
      { id: 'i3', product_id: 'tutup1', name: 'Paket A', price: 5000, enabled: true },
    ],
    flash_sales: [{ product_id: 'ml', discount_percent: 20, starts_at: now - 1000, ends_at: now + 3600000 }],
    operators: [{ name: 'Admin', phone: '6289999999999', enabled: true }],
    settings: { admin_status: 'online' },
  };
}

// gambar produk diunduh bot sendiri jadi buffer: sajikan fixture gambarnya
const fetchAsliMerge = global.fetch;
global.fetch = async (url, opts) => {
  if (String(url).includes('contoh.id')) {
    const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(100)]);
    return { ok: true, status: 200, headers: { get: () => 'image/jpeg' }, arrayBuffer: async () => jpg.buffer.slice(jpg.byteOffset, jpg.byteOffset + jpg.length) };
  }
  return fetchAsliMerge(url, opts);
};

(async () => {
  const { bot, sock, terkirim, lists, msgGrup, teksTerakhir } = buatBot();
  bot._toko.state.data = katalogPalsu();
  bot._toko.state.diambilPada = Date.now();

  await tes('perintahDikenal toko + lama', async () => {
    for (const c of ['.list', '.produk', '.promo', '.flashsale', '.admin', '.ceksinkron', '.menu', '.ping', '.tesfitur', '.antilink'])
      assert.strictEqual(bot.perintahDikenal(c), true, c);
    assert.strictEqual(bot.perintahDikenal('.xyzqq'), false);
  });

  await tes('.menu step1 ada kategori Toko', async () => {
    await bot.handleGuardCommand(sock, msgGrup(MEMBER, '.menu'), '.menu');
    const l = lists[lists.length - 1];
    const rows = l.sections.flatMap((s) => s.rows);
    assert.ok(rows.some((r) => r.id === '.menu toko' && /Toko/.test(r.title)), JSON.stringify(rows));
    assert.ok(rows.some((r) => r.id === '.menu grup'));
    assert.ok(!l.opts.footer, 'menu tanpa footer basa-basi');
  });

  await tes('.menu toko step2 daftar fitur toko', async () => {
    terkirim.length = 0;
    await bot.handleGuardCommand(sock, msgGrup(MEMBER, '.menu toko'), '.menu toko');
    const t = teksTerakhir();
    for (const c of ['.list', '.produk', '.promo', '.ceksinkron']) assert.ok(t.includes(c), c);
    assert.ok(!t.includes('.admin'), 'menu toko tanpa .admin');
    assert.ok(!t.includes('.antilink'), 'tidak campur fitur grup');
  });

  await tes('kategori lama tetap jalan (.menu grup & download)', async () => {
    terkirim.length = 0;
    await bot.handleGuardCommand(sock, msgGrup(MEMBER, '.menu grup'), '.menu grup');
    assert.ok(teksTerakhir().includes('.antilink'));
    terkirim.length = 0;
    await bot.handleGuardCommand(sock, msgGrup(MEMBER, '.menu download'), '.menu download');
    assert.ok(teksTerakhir().includes('.tiktokdl'));
  });

  await tes('.list bullet + filter produk flat: produk -> detail', async () => {
    terkirim.length = 0; lists.length = 0;
    await bot.handleGuardCommand(sock, msgGrup(MEMBER, '.list'), '.list');
    assert.strictEqual(lists.length, 1, 'tepat satu bubble');
    assert.strictEqual(lists[0].opts.judul, 'Pilih Produk');
    assert.strictEqual(lists[0].opts.isi, 'LIST PRODUK — DIAMONDKU', 'body hanya judul, sisaan kategori B dibuang');
    assert.strictEqual(lists[0].opts.footer, [
      '𝗧𝗢𝗣 𝗨𝗣 𝗚𝗔𝗠𝗘',
      '\u00A0\u00A0\u00A0✎ • Mobile Legends',
      '\u00A0\u00A0\u00A0✎ • Produk Tutupku — tutup',
      '', '🌐 diamondku-store.my.id',
    ].join('\n'), 'footer kelompok produk gelap nama asli + URL');
    const isiA = lists[0].opts.isi + lists[0].opts.footer;
    assert.ok(!/╭|╰|│|```/.test(lists[0].opts.isi + lists[0].opts.footer), 'tanpa garis kotak/monospace');
    assert.strictEqual(lists[0].sections[0].title, '', 'picker tanpa judul kategori');
    assert.deepStrictEqual(lists[0].sections[0].rows, [
      { title: 'Mobile Legends', description: 'mulai Rp14.400', id: '.listproduk ml' },
      { title: 'Produk Tutupku', description: 'tutup sementara', id: '.listproduk tutup1' },
    ], 'filter langsung semua produk flat');
    assert.ok(!/Perintah|Langkah berikutnya|tutorial/i.test(isiA), isiA);
    // pelanggan ketuk kategori (listResponseMessage asli)
    const ketuk = (dari, rowId) => ({
      key: { remoteJid: GRUP, participant: dari + '@s.whatsapp.net', id: 'tap' + Math.random() },
      message: { listResponseMessage: { singleSelectReply: { selectedRowId: rowId } } },
      pushName: 'Tester',
    });
    // ketuk kategori -> sheet produk kategori itu
    await bot.handleGuard(sock, ketuk(MEMBER, '.listkat topup'));
    assert.strictEqual(lists[lists.length - 1].opts.judul, 'Pilih Produk');
    assert.deepStrictEqual(lists[lists.length - 1].sections[0].rows, [
      { title: 'Mobile Legends', description: 'mulai Rp14.400', id: '.listproduk ml' },
      { title: 'Produk Tutupku', description: 'tutup sementara', id: '.listproduk tutup1' },
    ]);
    // ketuk produk -> detail + harga varian + petunjuk .order
    terkirim.length = 0;
    await bot.handleGuard(sock, ketuk(MEMBER, '.listproduk ml'));
    const detail = lists[lists.length-1].opts.isi + '\n' + lists[lists.length-1].opts.footer;
    assert.ok(detail.includes('86 Diamond') && detail.includes('Rp14.400'), detail);
    assert.ok(detail.includes('.order ml'), detail);
    // produk tutup ditolak sopan
    terkirim.length = 0;
    await bot.handleGuard(sock, ketuk(OWNER, '.listproduk tutup1'));
    assert.ok(/tutup sementara/i.test(teksTerakhir()), teksTerakhir());
    // .list teks = fallback polos satu pesan berselang tanpa interaktif
    terkirim.length = 0; lists.length = 0;
    await bot.handleGuardCommand(sock, msgGrup(OWNER, '.list teks'), '.list teks');
    assert.strictEqual(lists.length, 0);
    assert.strictEqual(teksTerakhir(), [
      'LIST PRODUK — DIAMONDKU', '', '*TOP UP GAME*',
      '\u00A0\u00A0\u00A0✎ • Mobile Legends',
      '\u00A0\u00A0\u00A0✎ • Produk Tutupku — tutup',
      '', '🌐 diamondku-store.my.id',
    ].join('\n'), 'fallback teks satu pesan berselang, tanpa garis/monospace');
  });

  await tes('.produk detail harga coret diskon+flash + link order + gambar', async () => {
    terkirim.length = 0;
    await bot.handleGuardCommand(sock, msgGrup(OWNER, '.produk mobile legends'), '.produk mobile legends');
    const l = lists[lists.length-1];
    const t = l.opts.isi + '\n' + l.opts.footer;
    assert.ok(t.includes('~Rp20.000~ Rp14.400'), t);
    assert.ok(t.includes('FLASH SALE -20%'), t);
    assert.ok(t.includes('diamondku-store.my.id'), t);
    assert.ok(l.opts.gambarProduk, 'header foto produk');
  });

  await tes('.produk tutup berlabel tanpa link order', async () => {
    terkirim.length = 0;
    await bot.handleGuardCommand(sock, msgGrup(OWNER, '.produk produk tutupku'), '.produk produk tutupku');
    const t = teksTerakhir();
    assert.ok(/tutup sementara/i.test(t), t);
    assert.ok(!t.includes('?produk='), 'tanpa link order');
  });

  await tes('.promo flash sale + sisa waktu', async () => {
    terkirim.length = 0;
    await bot.handleGuardCommand(sock, msgGrup(OWNER, '.promo'), '.promo');
    const t = teksTerakhir();
    assert.ok(t.includes('Mobile Legends') && t.includes('Flash sale -20%') && t.includes('menit lagi'), t);
  });

  await tes('.admin redirect order grup/web, tanpa chat admin', async () => {
    terkirim.length = 0;
    await bot.handleGuardCommand(sock, msgGrup(OWNER, '.admin'), '.admin');
    const t = teksTerakhir();
    assert.ok(t.includes('.order') && t.includes('diamondku-store.my.id'), t);
    assert.ok(!/chat admin|wa\.me/i.test(t), t);
  });

  await tes('.ceksinkron non-owner ditolak', async () => {
    terkirim.length = 0;
    await bot.handleGuardCommand(sock, msgGrup(MEMBER, '.ceksinkron'), '.ceksinkron');
    assert.ok(teksTerakhir().includes('khusus owner'), teksTerakhir());
  });

  await tes('.produk di chat pribadi jalan', async () => {
    terkirim.length = 0; lists.length = 0;
    const dm = { key: { remoteJid: MEMBER + '@s.whatsapp.net', id: 'dm1' }, message: { conversation: '.produk' }, pushName: 'Tester' };
    await bot.handleGuardCommand(sock, dm, '.produk');
    assert.strictEqual(lists[lists.length - 1].opts.judul, 'Pilih Produk', 'filter produk flat di chat pribadi');
    assert.strictEqual(lists[lists.length - 1].opts.isi, 'LIST PRODUK — DIAMONDKU');
    assert.ok(lists[lists.length - 1].opts.footer.startsWith('𝗧𝗢𝗣 𝗨𝗣 𝗚𝗔𝗠𝗘\n\u00A0\u00A0\u00A0✎ • Mobile Legends'), lists[lists.length - 1].opts.footer);
  });

  await tes('guard antipromo: .promo member tidak dihapus, promo biasa dihapus', async () => {
    bot.setGuard(GRUP, 'antipromo', { on: true });
    let hapus = 0;
    const fake = { ...sock, sendMessage: async (j, c) => { if (c.delete) hapus++; return {}; } };
    const r1 = await bot.handleGuard(fake, msgGrup(MEMBER, '.promo'));
    assert.strictEqual(r1, false); assert.strictEqual(hapus, 0);
    await bot.handleGuard(fake, msgGrup(MEMBER, 'promo diskon order sekarang murah banget'));
    assert.ok(hapus > 0, 'promo member biasa tetap kena guard');
    bot.setGuard(GRUP, 'antipromo', { on: false });
  });

  await tes('cache 60 detik tidak fetch dobel + fallback stale', async () => {
    let fetchCount = 0;
    const state = { data: katalogPalsu(), diambilPada: Date.now(), terakhirGagal: '', sedangAmbil: null };
    const r = await bot._toko.ambil({ state, fetchFn: async () => { fetchCount++; throw new Error('x'); } });
    assert.strictEqual(fetchCount, 0); assert.strictEqual(r.stale, false);
    state.diambilPada = Date.now() - 999999;
    // SWR: katalog basi dibalas data terakhir langsung, refresh gagal di latar
    const r2 = await bot._toko.ambil({ state, fetchFn: async () => { throw new Error('web down'); } });
    assert.strictEqual(r2.data.products.length, 2);
    await new Promise((r) => setTimeout(r, 50));
    assert.strictEqual(state.data.products.length, 2, 'refresh gagal: data terakhir tetap');
  });

  await tes('.ping + .antilink status (step3 lama) tetap jalan', async () => {
    terkirim.length = 0;
    await bot.handleGuardCommand(sock, msgGrup(MEMBER, '.ping'), '.ping');
    assert.ok(teksTerakhir().includes('PONG'));
    terkirim.length = 0;
    await bot.handleGuardCommand(sock, msgGrup(OWNER, '.antilink'), '.antilink');
    assert.ok(/ANTILINK/.test(teksTerakhir()) && /\.antilink on/.test(teksTerakhir()), teksTerakhir());
  });

  await tes('.tesfitur owner mencakup cek toko live', async () => {
    terkirim.length = 0;
    await bot.handleGuardCommand(sock, msgGrup(OWNER, '.tesfitur'), '.tesfitur');
    const t = teksTerakhir();
    assert.ok(t.includes('toko sinkron web'), t.slice(-1200));
    assert.ok(t.includes('📋 toko'), 'jujur terdaftar saja');
    console.log(t.split('\n').filter((x) => x.includes('toko')).join('\n'));
  });

  await tes('live /api/store: produk terbaca + contoh harga', async () => {
    const hasil = await bot._toko.ambil({ paksa: true });
    const n = hasil.data.products.length;
    assert.ok(n > 0);
    const ml = hasil.data.products.find((p) => /mobile legends/i.test(p.name));
    console.log('live:', n, 'produk,', (hasil.data.items || []).length, 'varian, ML:', ml ? ml.name : '-');
    terkirim.length = 0;
    await bot.handleGuardCommand(sock, msgGrup(OWNER, '.ceksinkron'), '.ceksinkron');
    const t = teksTerakhir();
    assert.ok(t.includes(n + ' produk'), t);
    console.log(t);
  });

  console.log(`\nHasil: ${lolos} lolos, ${gagal} gagal`);
  process.exit(gagal ? 1 : 0);
})();
