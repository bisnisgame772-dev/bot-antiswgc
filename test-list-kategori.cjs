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
  // 31 produk, urutan kategori web acak: filter produk flat harus
  // urut Top Up Game (6) -> Aplikasi Premium (13) -> Lainnya (12).
  const kats = [
    { id: 'lain', name: 'Lainnya', n: 12 },
    { id: 'prem', name: 'Aplikasi Premium', n: 13 },
    { id: 'topup', name: 'Top Up Game', n: 6 },
  ];
  const products = [], items = [];
  for (const k of kats) for (let i = 1; i <= k.n; i++) {
    const id = k.id + i;
    products.push({ id, name: k.name + ' ' + i, category_id: k.id, is_closed: id === 'prem13' });
    items.push({ id: 'i-' + id, product_id: id, name: 'Paket', price: 1000 * i, enabled: true });
  }
  bot._toko.state.data = { categories: kats.map(({ id, name }) => ({ id, name })), products, items, flash_sales: [], operators: [], settings: {} };
  bot._toko.state.diambilPada = Date.now();
  const msg = (teks, dari = MEMBER) => ({ key: { remoteJid: GRUP, participant: dari + '@s.whatsapp.net', id: 'm' + Math.random() }, message: { conversation: teks }, pushName: 'T' });
  let gilir = 0;
  const ketuk = (rowId) => ({ key: { remoteJid: GRUP, participant: '62822222222' + String(10 + (gilir++)) + '@s.whatsapp.net', id: 't' + Math.random() }, message: { listResponseMessage: { singleSelectReply: { selectedRowId: rowId } } }, pushName: 'T' });

  await tes('.list: satu bubble body hanya judul, produk gelap berkelompok, filter produk flat tanpa kategori/sesi', async () => {
    lists.length = 0;
    await bot.handleGuardCommand(sock, msg('.list'), '.list');
    assert.strictEqual(lists.length, 1, 'tepat satu bubble, tidak dipecah per kategori');
    assert.strictEqual(lists[0].opts.isi, 'LIST PRODUK — DIAMONDKU', 'body hanya judul, sisaan kategori B dibuang');
    assert.ok(lists[0].opts.footer.startsWith('𝗧𝗢𝗣 𝗨𝗣 𝗚𝗔𝗠𝗘\n'), lists[0].opts.footer);
    assert.ok(lists[0].opts.footer.endsWith('🌐 diamondku-store.my.id'), 'URL di akhir footer');
    assert.ok(!lists[0].opts.footer.includes('Ketik .order <produk>'), '.list awal tanpa petunjuk order');
    const l = lists[0];
    assert.strictEqual(l.opts.judul, 'Pilih Produk');
    assert.strictEqual(l.sections.length, 1, 'satu section flat');
    assert.strictEqual(l.sections[0].title, '', 'tanpa judul/section kategori di picker');
    assert.strictEqual(l.sections[0].rows.length, 31, 'semua produk satu daftar panjang, tanpa sesi');
    assert.deepStrictEqual(l.sections[0].rows.map((r) => r.title), [
      ...Array.from({ length: 6 }, (_, i) => 'Top Up Game ' + (i + 1)),
      ...Array.from({ length: 13 }, (_, i) => 'Aplikasi Premium ' + (i + 1)),
      ...Array.from({ length: 12 }, (_, i) => 'Lainnya ' + (i + 1)),
    ], 'urutan baris persis urutan kategori di footer');
    assert.ok(!l.sections[0].rows.some((r) => /berikutnya|sesi|halaman/i.test(r.title + ' ' + r.description)), 'tanpa baris sesi/berikutnya');
    assert.strictEqual(l.sections[0].rows[30].description, 'mulai Rp12.000');
    assert.strictEqual(l.sections[0].rows.find((r) => r.title === 'Aplikasi Premium 13').description, 'tutup sementara');
    assert.ok(l.opts.footer.includes('𝗧𝗢𝗣 𝗨𝗣 𝗚𝗔𝗠𝗘\n\u00A0\u00A0\u00A0✎ • Top Up Game 1'), l.opts.footer);
    assert.ok(l.opts.footer.includes('𝗔𝗣𝗟𝗜𝗞𝗔𝗦𝗜 𝗣𝗥𝗘𝗠𝗜𝗨𝗠\n\u00A0\u00A0\u00A0✎ • Aplikasi Premium 1'), l.opts.footer);
    assert.ok(l.opts.footer.indexOf('𝗧𝗢𝗣') < l.opts.footer.indexOf('𝗔𝗣𝗟𝗜𝗞𝗔𝗦𝗜') &&
      l.opts.footer.indexOf('𝗔𝗣𝗟𝗜𝗞𝗔𝗦𝗜') < l.opts.footer.indexOf('𝗟𝗔𝗜𝗡𝗡𝗬𝗔'), 'kelompok footer urut');
    assert.ok(!/╭|╰|│|```|ᴛᴏᴘ|ᴀᴘʟ/.test(l.opts.isi + l.opts.footer), 'tanpa garis/monospace/small-caps produk');
    assert.ok(l.opts.footer.includes('\u00A0\u00A0\u00A0✎ • Aplikasi Premium 13 — tutup'), 'produk tutup ditandai, nama asli');
    assert.strictEqual(l.opts.footer.split('\n').filter((x) => x.includes('✎ •')).length, 31, 'total produk sama, tidak hilang/dobel');
  });

  await tes('ketuk Aplikasi Premium: 9 produk + Produk berikutnya', async () => {
    await bot.handleGuard(sock, ketuk('.listkat prem'));
    const l = lists[lists.length - 1];
    assert.strictEqual(l.opts.judul, 'Pilih Produk');
    assert.strictEqual(l.sections[0].title, 'Aplikasi Premium • halaman 1 dari 2');
    assert.strictEqual(l.sections[0].rows.length, 10);
    assert.deepStrictEqual(l.sections[0].rows.slice(0, 9).map((r) => r.title),
      Array.from({ length: 9 }, (_, i) => 'Aplikasi Premium ' + (i + 1)));
    assert.deepStrictEqual(l.sections[0].rows[9],
      { title: 'Produk berikutnya', description: 'halaman 2 dari 2', id: '.listkat prem 2' });
    assert.strictEqual(l.opts.isi, 'LIST PRODUK — DIAMONDKU\n\n*APLIKASI PREMIUM*', 'body judul + kategori tebal putih');
    assert.ok(l.opts.footer.startsWith('\u00A0\u00A0\u00A0✎ • Aplikasi Premium 1'), l.opts.footer);
    assert.ok(!l.opts.footer.includes('𝗔𝗣𝗟𝗜𝗞𝗔𝗦𝗜'), 'ketuk kategori: nama kategori tidak diulang di footer');
    assert.ok(l.opts.footer.endsWith('🌐 diamondku-store.my.id\nKetik .order <produk> buat order'), 'petunjuk order baris paling bawah sesudah pilih kategori');
    assert.strictEqual(lists.length, 2, 'ketuk kategori tepat satu bubble baru');
    assert.ok(!/╭|╰|│|```/.test(l.opts.isi + l.opts.footer));
  });

  await tes('halaman 2 premium: sisa 4 produk, tutup berlabel, tanpa lanjut', async () => {
    await bot.handleGuard(sock, ketuk('.listkat prem 2'));
    const l = lists[lists.length - 1];
    assert.strictEqual(l.sections[0].title, 'Aplikasi Premium • halaman 2 dari 2');
    assert.deepStrictEqual(l.sections[0].rows.map((r) => r.title),
      ['Aplikasi Premium 10', 'Aplikasi Premium 11', 'Aplikasi Premium 12', 'Aplikasi Premium 13']);
    assert.strictEqual(l.sections[0].rows[3].description, 'tutup sementara');
  });

  await tes('kategori <=10 produk: semua tampil satu halaman', async () => {
    await bot.handleGuard(sock, ketuk('.listkat topup'));
    const l = lists[lists.length - 1];
    assert.strictEqual(l.sections[0].title, 'Top Up Game');
    assert.strictEqual(l.sections[0].rows.length, 6);
  });

  await tes('ketuk produk -> detail + .order; tutup ditolak sopan', async () => {
    terkirim.length = 0;
    await bot.handleGuard(sock, ketuk('.listproduk prem10'));
    let t = lists[lists.length-1].opts.isi + '\n' + lists[lists.length-1].opts.footer;
    assert.ok(t.includes('Aplikasi Premium 10') && t.includes('.order'), t);
    assert.ok(t.trimEnd().endsWith('Ketik .order <produk> buat order'), 'detail produk: petunjuk order baris paling bawah: ' + t);
    terkirim.length = 0;
    await bot.handleGuard(sock, ketuk('.listproduk prem13'));
    t = terkirim.map((c) => c.text || c.caption || '').join('\n');
    assert.ok(/tutup sementara/i.test(t), t);
  });

  await tes('.produk polos: filter produk flat sama + teks bullet nama saja', async () => {
    lists.length = 0;
    await bot.handleGuardCommand(sock, msg('.produk', OWNER), '.produk');
    assert.strictEqual(lists.length, 1, '.produk tepat satu bubble');
    const l = lists[0];
    assert.strictEqual(l.opts.judul, 'Pilih Produk');
    assert.strictEqual(l.sections[0].title, '', 'picker tanpa kategori');
    assert.strictEqual(l.sections[0].rows.length, 31, 'semua produk flat');
    assert.strictEqual(l.sections[0].rows[0].title, 'Top Up Game 1');
    assert.strictEqual(l.sections[0].rows[30].title, 'Lainnya 12');
    assert.strictEqual(l.opts.isi, 'LIST PRODUK — DIAMONDKU', 'body hanya judul');
    assert.ok(l.opts.footer.includes('𝗧𝗢𝗣 𝗨𝗣 𝗚𝗔𝗠𝗘\n\u00A0\u00A0\u00A0✎ • Top Up Game 1'), l.opts.footer);
    assert.ok(!/╭|╰|│|```|ᴛᴏᴘ/.test(l.opts.isi + l.opts.footer), 'tanpa garis kotak/monospace/small-caps');
    assert.ok(!/Rp[0-9]/.test(l.opts.isi + l.opts.footer), 'teks .produk nama saja tanpa harga');
  });

  await tes('.list teks & .produk teks: teks saja tanpa interaktif', async () => {
    lists.length = 0; terkirim.length = 0;
    await bot.handleGuardCommand(sock, msg('.list teks', OWNER), '.list teks');
    assert.strictEqual(lists.length, 0);
    assert.ok(terkirim.map((c) => c.text || '').join('\n').includes('*TOP UP GAME*\n\u00A0\u00A0\u00A0✎ • Top Up Game 1')); assert.ok(!/╭|╰|│|```/.test(terkirim.map((c) => c.text || '').join('\n')), 'fallback teks tanpa garis/monospace');
    assert.ok(terkirim.map((c) => c.text || '').join('\n').includes('*TOP UP GAME*'), 'fallback teks kategori bold markdown');
    assert.ok(!terkirim.map((c) => c.text || '').join('\n').includes('𝗧𝗢𝗣'), 'fallback teks tanpa bold unicode footer');
    lists.length = 0; terkirim.length = 0;
    await bot.handleGuardCommand(sock, msg('.produk teks'), '.produk teks');
    assert.strictEqual(lists.length, 0);
    assert.ok(terkirim.map((c) => c.text || '').join('\n').includes('*APLIKASI PREMIUM*\n\u00A0\u00A0\u00A0✎ • Aplikasi Premium 1'));
  });

  console.log('\n' + lolos + ' lolos, ' + gagal + ' gagal');
  process.exit(gagal ? 1 : 0);
})();
