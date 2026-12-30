'use strict';
const assert = require('assert');
const { createAntiSwgc } = require('./antiswgc.cjs');

const OWNER = '6281111111111';
const ADMIN = '6284444444444';
const MEMBER = '6282222222222';
const BOT = '6283333333333';
const GRUP = '120363000000000000@g.us';
let lolos = 0, gagal = 0;
async function tes(nama, fn) {
  try { await fn(); lolos++; console.log('✅', nama); }
  catch (e) { gagal++; console.log('❌', nama, '-', e.message); }
}

const ML = '20000000-0000-4000-8000-000000000001';
const AM = '6366925d-3157-4f2c-bf03-0b3200cd9ff5';
const AMI = '771418ef-3714-4482-af97-0a556e365d60';
const katalog = {
  categories: [{ id: 'c1', name: 'Top Up Game' }, { id: 'c2', name: 'Aplikasi Premium' }],
  products: [
    { id: ML, category_id: 'c1', name: 'Mobile Legends', enabled: true },
    { id: AM, category_id: 'c2', name: 'alight motion', enabled: true },
  ],
  item_groups: [],
  items: [
    { id: 'da3961a0-2a91-49b8-9561-c84f740ce790', product_id: ML, name: '28 (25 + 3) Diamonds', price: 9236, discount_type: 'none', discount_value: 0, enabled: true, sort_order: 19, stock_enabled: false, stock_quantity: 0 },
    { id: '33401337-4d1d-43b5-8c61-43c59027d664', product_id: ML, name: '30 (28 + 2) Diamonds', price: 10285, discount_type: 'none', discount_value: 0, enabled: true, sort_order: 20, stock_enabled: false, stock_quantity: 0 },
    { id: 'ad8c0785-553e-4d2a-b595-a9ce8f705a24', product_id: ML, name: '128 (117 + 11) Diamonds', price: 40312, discount_type: 'none', discount_value: 0, enabled: true, sort_order: 50, stock_enabled: false, stock_quantity: 0 },
    { id: AMI, product_id: AM, name: 'alight motion 1 tahun', price: 1000, discount_type: 'none', discount_value: 0, enabled: true, sort_order: 1, featured: true, stock_enabled: true, stock_quantity: 9 },
    { id: '07704339-109b-41d4-9b18-3c5c730c1330', product_id: AM, name: '1tahun shering', price: 500, discount_type: 'none', discount_value: 0, enabled: true, sort_order: 0, stock_enabled: true, stock_quantity: 0 },
    { id: 'ff0d438f-cf53-4d8b-b38c-c2fe3bedf22b', product_id: AM, name: 'alight motion 1 tahun privat', price: 3000, discount_type: 'none', discount_value: 0, enabled: true, sort_order: 0, stock_enabled: false, stock_quantity: 0 },
  ],
  operators: [], payments: [], socials: [], banners: [],
  flash_sales: [{ id: 'f1', product_id: AM, item_id: AMI, discount_percent: 50, starts_at: Date.now() - 1000, ends_at: Date.now() + 86400000 }],
  settings: {}, recent_purchases: [],
};

function buatBot() {
  const terkirim = [];
  const panggilan = [];
  let stokAm = 9, orderSeq = 100;
  const kunci = new Map();
  global.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.endsWith('/api/store')) {
      const data = JSON.parse(JSON.stringify(katalog));
      data.items.find((i) => i.id === AMI).stock_quantity = stokAm;
      return { ok: true, status: 200, json: async () => data };
    }
    if (u.endsWith('/api/order/bot-proses')) {
      const body = JSON.parse(opts.body);
      panggilan.push({ path: 'bot-proses', body });
      if (kunci.has(body.idempotency_key)) {
        return { ok: true, status: 200, json: async () => ({ ...kunci.get(body.idempotency_key), dobel: true }) };
      }
      const item = katalog.items.find((i) => i.id === body.item_id);
      const produk = katalog.products.find((p) => p.id === item.product_id);
      let total = item.price, remaining = null;
      if (item.id === AMI) { total = 500; stokAm -= 1; remaining = stokAm; }
      const hasil = { ok: true, order_id: ++orderSeq, status: 'diproses', source: 'bot_wa',
        product_name: produk.name, item_name: item.name, total,
        stock_enabled: item.id === AMI, remaining, dobel: false };
      kunci.set(body.idempotency_key, hasil);
      return { ok: true, status: 200, json: async () => hasil };
    }
    if (u.endsWith('/api/order/bot-done')) {
      const body = JSON.parse(opts.body);
      panggilan.push({ path: 'bot-done', body });
      return { ok: true, status: 200, json: async () => ({ ok: true, order_id: body.order_id, status: 'selesai', dobel: false }) };
    }
    throw new Error('fetch tidak dikenal: ' + u);
  };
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
  const msgGrup = (dari, teks, ci) => ({
    key: { remoteJid: GRUP, participant: dari + '@s.whatsapp.net', id: 'm' + Math.random() },
    message: ci ? { extendedTextMessage: { text: teks, contextInfo: ci } } : { conversation: teks },
    pushName: 'Tester',
  });
  const teks = () => terkirim.map((t) => t.content.text || '').join('\n---\n');
  return { bot, sock, terkirim, panggilan, msgGrup, teks, stok: () => stokAm };
}

(async () => {
  const { bot, sock, terkirim, panggilan, msgGrup, teks, stok } = buatBot();

  await tes('parse .proses ML, 28 diamond -> item 28 persis, bukan 30/128', async () => {
    const parse = bot._toko.parseProses(katalog, 'ML, 28 diamond');
    assert.strictEqual(parse.produk.name, 'Mobile Legends');
    const cari = bot._toko.cariVarianProses(katalog, parse.produk, parse.sisa);
    assert.strictEqual(cari.varian.name, '28 (25 + 3) Diamonds');
    assert.strictEqual(cari.varian.price, 9236);
  });

  await tes('parse .proses AM, 1 tahun -> item stok 9, bukan privat', async () => {
    const parse = bot._toko.parseProses(katalog, 'AM, 1 tahun');
    assert.strictEqual(parse.produk.name, 'alight motion');
    const cari = bot._toko.cariVarianProses(katalog, parse.produk, parse.sisa);
    assert.strictEqual(cari.varian.id, AMI);
    assert.strictEqual(cari.varian.stock_quantity, 9);
  });

  await tes('parse .proses am, 1tahun (tanpa spasi) -> item stok 9, bukan 1tahun shering stok 0', async () => {
    for (const ketik of ['am, 1tahun', 'am,1tahun', 'AM, 1 thn']) {
      const parse = bot._toko.parseProses(katalog, ketik);
      const cari = bot._toko.cariVarianProses(katalog, parse.produk, parse.sisa);
      assert.strictEqual(cari.varian.id, AMI, ketik + ' -> ' + cari.varian?.name);
    }
    const produkAm = katalog.products.find((p) => p.id === AM);
    const format = bot._toko.teksOrder(katalog, produkAm, '1tahun');
    assert.ok(format.includes('Item: alight motion 1 tahun'), format);
    assert.ok(!format.includes('Item: 1tahun shering'), format);
  });

  await tes('parse .proses AM, 1 tahun shering/sharing/privat -> item itu persis', async () => {
    const kasus = [
      ['AM, 1 tahun shering', '1tahun shering'],
      ['AM, 1tahun sharing', '1tahun shering'],
      ['AM, 1 tahun privat', 'alight motion 1 tahun privat'],
    ];
    for (const [ketik, nama] of kasus) {
      const parse = bot._toko.parseProses(katalog, ketik);
      const cari = bot._toko.cariVarianProses(katalog, parse.produk, parse.sisa);
      assert.strictEqual(cari.varian.name, nama, ketik);
    }
  });

  await tes('handler .proses ML, 28 diamond connect web harga persis', async () => {
    terkirim.length = 0;
    const m = msgGrup(ADMIN, '.proses ML, 28 diamond', {
      stanzaId: 'order-ml', participant: MEMBER + '@s.whatsapp.net',
      quotedMessage: { conversation: 'order ml 28 diamond' },
    });
    await bot.handleGuardCommand(sock, m, '.proses ML, 28 diamond');
    const t = teks();
    assert.ok(t.includes('DIPROSES, @' + MEMBER), t);
    assert.ok(t.includes('Mobile Legends — 28 (25 + 3) Diamonds'), t);
    assert.ok(t.includes('Rp9.236'), t);
    assert.ok(t.includes('Connect web ✓ order #101 DIPROSES'), t);
    assert.strictEqual(panggilan.filter((x) => x.path === 'bot-proses').length, 1);
    console.log(t);
  });

  await tes('handler .proses AM, 1 tahun shering -> stok habis, tidak connect', async () => {
    terkirim.length = 0;
    const sebelum = panggilan.length;
    await bot.handleGuardCommand(sock, msgGrup(ADMIN, '.proses AM, 1 tahun shering'), '.proses AM, 1 tahun shering');
    assert.ok(teks().includes('Stok habis'), teks());
    assert.ok(teks().includes('1tahun shering'), teks());
    assert.strictEqual(panggilan.length, sebelum);
    assert.strictEqual(stok(), 9);
  });

  await tes('handler .proses am, 1tahun stok berkurang 9->8 harga flash Rp500, bukan shering', async () => {
    terkirim.length = 0;
    await bot.handleGuardCommand(sock, msgGrup(ADMIN, '.proses am, 1tahun'), '.proses am, 1tahun');
    const t = teks();
    assert.ok(t.includes('alight motion — alight motion 1 tahun'), t);
    assert.ok(t.includes('Rp500'), t);
    assert.ok(t.includes('Stok tersisa 8'), t);
    assert.strictEqual(stok(), 8);
    console.log(t);
  });

  await tes('.proses AM sama lagi tanpa target = order baru stok 8->7', async () => {
    terkirim.length = 0;
    await bot.handleGuardCommand(sock, msgGrup(ADMIN, '.proses AM, 1 tahun'), '.proses AM, 1 tahun');
    assert.ok(teks().includes('Stok tersisa 7'), teks());
    assert.strictEqual(stok(), 7);
  });

  await tes('item tidak ketemu: tidak dicatat, tidak connect', async () => {
    terkirim.length = 0;
    const sebelum = panggilan.length;
    await bot.handleGuardCommand(sock, msgGrup(ADMIN, '.proses ML, 999 diamond'), '.proses ML, 999 diamond');
    assert.ok(teks().includes('tidak ketemu'), teks());
    assert.ok(teks().includes('stok tidak berkurang'), teks());
    assert.strictEqual(panggilan.length, sebelum);
  });

  await tes('.done nomor update status web SELESAI', async () => {
    const orders = bot._toko.orderStore().orders.filter((o) => o.webOrderId && !o.webDone);
    assert.ok(orders.length >= 3);
    const target = orders[orders.length - 1];
    terkirim.length = 0;
    await bot.handleGuardCommand(sock, msgGrup(ADMIN, '.done ' + target.id), '.done ' + target.id);
    assert.ok(teks().includes('SELESAI'), teks());
    assert.ok(teks().includes('Status web #' + target.webOrderId + ' SELESAI'), teks());
    assert.ok(panggilan.some((x) => x.path === 'bot-done' && x.body.order_id === target.webOrderId));
  });

  await tes('catatan bebas tanpa koma/target tetap lokal, tidak connect', async () => {
    terkirim.length = 0;
    const sebelum = panggilan.length;
    await bot.handleGuardCommand(sock, msgGrup(ADMIN, '.proses Netflix 1 bulan'), '.proses Netflix 1 bulan');
    assert.ok(teks().includes('Netflix 1 bulan'), teks());
    assert.strictEqual(panggilan.length, sebelum);
  });

  console.log(`\nHasil: ${lolos} lolos, ${gagal} gagal`);
  process.exit(gagal ? 1 : 0);
})();
