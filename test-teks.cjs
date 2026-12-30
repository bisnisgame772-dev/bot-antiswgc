'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const DATA = path.join(__dirname, 'antiswgc.json');
const snapshot = fs.existsSync(DATA) ? fs.readFileSync(DATA, 'utf8') : null;
const { createAntiSwgc } = require('./antiswgc.cjs');

const OWNER = '6281111111111';
const ADMIN = '6284444444444';
const MEMBER = '6282222222222';
const MEMBER2 = '6285555555555';
const BOT = '6283333333333';
const GRUP = '120363987654321098@g.us';
const GARIS = '━━━━━━━━━━━━━━━';
let lolos = 0;
let gagal = 0;
const hitungKelompok = {};

async function tes(nama, fn) {
  try { await fn(); lolos++; console.log('✅', nama); }
  catch (e) { gagal++; console.log('❌', nama, '-', e.message); }
}

function katalogPalsu() {
  const now = Date.now();
  return {
    // Aplikasi Premium sengaja duluan di urutan web: .list harus tetap
    // menaruh Top Up Game paling atas.
    categories: [{ id: 'c2', name: 'Aplikasi Premium' }, { id: 'c1', name: 'Top Up Game' }],
    products: [
      { id: 'ff', category_id: 'c1', name: 'Free Fire', is_closed: false, note: 'Catatan FF dari web', form_fields: [{ label: 'ID' }, { label: 'Nickname' }] },
      { id: 'ml', category_id: 'c1', name: 'Mobile Legends', is_closed: false, form_fields: [{ label: 'ID' }, { label: 'server' }] },
      { id: 'netflix', category_id: 'c2', name: 'Netflix', is_closed: true },
      { id: 'canva', category_id: 'c2', name: 'canva', is_closed: false },
    ],
    items: [
      { id: 'i1', product_id: 'ff', name: '140 Diamonds', price: 20000, discount_type: 'percent', discount_value: 10, enabled: true },
      { id: 'i2', product_id: 'ml', name: '86 Diamonds', price: 20000, enabled: true },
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
    flash_sales: [{ product_id: 'ff', discount_percent: 20, starts_at: now - 60000, ends_at: now + 3600000 }],
  };
}

function buatBot() {
  const terkirim = [];
  const lists = [];
  const salin = [];
  const bot = createAntiSwgc({
    ownerNumbers: [OWNER],
    debug: false,
    buatList: async (sock, jid, sections, msg, opts) => { lists.push({ jid, sections, opts }); },
    buatTombolSalin: async (sock, jid, msg, opts) => { salin.push({ jid, opts }); },
  });
  bot._toko.state.data = katalogPalsu();
  bot._toko.state.diambilPada = Date.now();
  const sock = {
    user: { id: BOT + '@s.whatsapp.net' },
    groupMetadata: async () => ({
      subject: 'Grup Tes Teks',
      creation: 1700000000,
      desc: 'Grup contoh',
      participants: [
        { id: BOT + '@s.whatsapp.net', admin: 'admin' },
        { id: OWNER + '@s.whatsapp.net', admin: 'admin' },
        { id: ADMIN + '@s.whatsapp.net', admin: 'admin' },
        { id: MEMBER + '@s.whatsapp.net' },
        { id: MEMBER2 + '@s.whatsapp.net' },
      ],
    }),
    sendMessage: async (jid, content, opts) => {
      terkirim.push({ jid, content, opts });
      return { key: { id: 'x' + terkirim.length } };
    },
    groupParticipantsUpdate: async () => {},
    groupSettingUpdate: async () => {},
    groupRequestParticipantsList: async () => [],
    groupRequestParticipantsUpdate: async () => {},
    removeProfilePicture: async () => {},
    chatModify: async () => {},
    groupInviteCode: async () => 'kode-contoh',
    groupRevokeInvite: async () => 'kode-baru-contoh',
    updateBlockStatus: async () => {},
    downloadMediaMessage: async () => Buffer.from('media-palsu'),
  };
  let seq = 0;
  const msgGrup = (dari, teks, ci) => ({
    key: { remoteJid: GRUP, participant: dari + '@s.whatsapp.net', id: 'm' + (++seq) + Math.random() },
    message: ci ? { extendedTextMessage: { text: teks, contextInfo: ci } } : { conversation: teks },
    pushName: 'Tester',
  });
  const msgDm = (dari, teks) => ({
    key: { remoteJid: dari + '@s.whatsapp.net', id: 'd' + (++seq) + Math.random() },
    message: { conversation: teks },
    pushName: 'Tester',
  });
  return { bot, sock, terkirim, lists, salin, msgGrup, msgDm };
}

function semuaTeks(terkirim) {
  return terkirim.map((t) => t.content.text || t.content.caption || '').filter(Boolean);
}

function pastikanSimpel(kelompok, terkirim, lists = [], salin = []) {
  const teks = semuaTeks(terkirim);
  hitungKelompok[kelompok] = (hitungKelompok[kelompok] || 0) + teks.length + lists.length + salin.length;
  assert.ok(teks.length + lists.length + salin.length > 0, kelompok + ': tidak ada balasan untuk dicek');
  for (const t of teks) {
    // Teks simpel: tanpa garis kartu, tanpa label small caps
    // status/berlaku/akibat/bebas/syarat, tanpa Langkah berikutnya.
    assert.ok(!t.includes(GARIS), kelompok + ': masih ada garis kartu:\n' + t);
    assert.ok(!/Langkah berikutnya/i.test(t), kelompok + ': masih basa-basi langkah:\n' + t);
    assert.ok(!/(ꜱᴛᴀᴛᴜꜱ|ʙᴇʀʟᴀᴋᴜ|ᴀᴋɪʙᴀᴛ|ʙᴇʙᴀꜱ|ꜱʏᴀʀᴀᴛ)\s*:/.test(t), kelompok + ': masih label small caps:\n' + t);
  }
  for (const l of lists) {
    // .list/.produk toko sengaja simpel bullet tanpa tutorial (acc user).
    const isiList = String(l.opts.isi || '');
    if (!isiList.startsWith('LIST PRODUK — DIAMONDKU')) {
      assert.ok(!isiList.includes(GARIS), kelompok + ': isi list masih kartu:\n' + isiList);
      assert.ok(!/Langkah berikutnya/i.test(isiList), kelompok + ': isi list masih basa-basi');
    }
    for (const sec of l.sections) {
      assert.ok(sec.title !== undefined && sec.rows.length, kelompok + ': section list kosong'); // title '' = picker flat tanpa judul kategori (toko)
      for (const row of sec.rows) assert.ok(row.title && row.description && row.id, kelompok + ': row list belum lengkap');
    }
  }
  for (const s of salin) {
    assert.ok(!String(s.opts.isi || '').includes(GARIS), kelompok + ': body salin ID masih kartu');
    assert.ok(s.opts.id, kelompok + ': ID salin kosong');
  }
  return teks.join('\n---\n');
}

(async () => {
  const { bot, sock, terkirim, lists, salin, msgGrup, msgDm } = buatBot();
  const jalan = async (kelompok, dari, teks, ci) => {
    terkirim.length = 0; lists.length = 0; salin.length = 0;
    const msg = msgGrup(dari, teks, ci);
    if (/^\.(antiswgc|antibug|antivirtex)\b/.test(teks)) await bot.handleCommand(sock, msg, teks);
    else await bot.handleGuardCommand(sock, msg, teks);
    return pastikanSimpel(kelompok, terkirim, lists, salin);
  };

  try {
    await tes('antiswgc/antivirtex status-on-off satu gaya', async () => {
      let t = await jalan('guard-antiswgc', ADMIN, '.antiswgc on');
      // Snapshot persis preview 68/69: judul emoji tebal, garis 13,
      // label small caps, cara pakai saja.
      assert.strictEqual(t, [
        '🛡️ *ANTI SWGC — AKTIF*',
        '─────────────',
        'ꜱᴛᴀᴛᴜꜱ ɢʀᴜᴘ: dihapus',
        'ᴍᴏᴅᴇ: hapus saja',
        '➜ Ganti mode:',
        '*.antiswgc hapus*',
        '*.antiswgc warning*',
        '*.antiswgc kick*',
      ].join('\n'));
      t = await jalan('guard-antiswgc', ADMIN, '.antiswgc status');
      assert.ok(/ANTI SWGC/.test(t), t);
      t = await jalan('guard-antivirtex', ADMIN, '.antivirtex on');
      assert.ok(/ANTI VIRTEX — AKTIF/.test(t) && /warning 3x/.test(t) && t.includes('➜ Ganti mode:\n*.antivirtex hapus*\n*.antivirtex warning*\n*.antivirtex kick*') && !/hapus\* \//.test(t), t);
      await jalan('guard-antivirtex', ADMIN, '.antivirtex off');
      await jalan('guard-antiswgc', ADMIN, '.antiswgc off');
    });

    await tes('menu/kategori/list/owner/ping/status/guard satu gaya', async () => {
      let t = await jalan('menu', MEMBER, '.menu');
      assert.ok(lists.length === 1, 'menu utama harus list');
      for (const c of ['.menu toko', '.menu grup', '.menu download', '.menu maker', '.menu game', '.menu sticker']) {
        t = await jalan('menu-kategori', MEMBER, c);
        assert.ok(t.length > 40, c);
      }
      t = await jalan('owner', OWNER, '.listowner');
      assert.ok(/DAFTAR OWNER BOT/.test(t), t);
      await jalan('owner', OWNER, '.addowner');
      await jalan('owner', MEMBER, '.addowner @' + MEMBER2);
      t = await jalan('ping-status', MEMBER, '.ping');
      assert.ok(/PONG ✓/.test(t) && t.includes('─────────────'), t);
      await jalan('ping-status', MEMBER, '.status');
      t = await jalan('guard', ADMIN, '.guard');
      assert.ok(/GUARD GRUP/.test(t) && /\.antilink/.test(t), t);
      await jalan('tidak-dikenal', MEMBER, '.perintahaneh');
      terkirim.length = 0;
      await bot.handleGuardCommand(sock, msgDm(MEMBER, '.antilink on'), '.antilink on');
      pastikanSimpel('khusus-grup', terkirim);
    });

    await tes('guard umum/antibot/antilink/slowmode/antidesah/antiporno satu gaya', async () => {
      await jalan('guard-umum', MEMBER, '.antilink on');
      let t = await jalan('guard-umum', ADMIN, '.antilink status');
      assert.ok(/ANTILINK/.test(t) && /\.antilink on/.test(t), t);
      await jalan('guard-umum', ADMIN, '.antilink semua');
      await jalan('guard-umum', ADMIN, '.antilink off');
      await jalan('slowmode', ADMIN, '.slowmode 10');
      await jalan('slowmode', ADMIN, '.slowmode off');
      t = await jalan('antibot', ADMIN, '.antibot on');
      assert.ok(/ANTI BOT — AKTIF/.test(t), t);
      await jalan('antibot', ADMIN, '.antibot off');
      t = await jalan('antidesah', ADMIN, '.antidesah status');
      assert.ok(/ANTI DESAH/.test(t) && /ᴍᴏᴅᴇʟ:/.test(t) && !/AI lokal/.test(t), t);
      await jalan('antidesah', ADMIN, '.antidesah off');
      t = await jalan('antiporno', ADMIN, '.antiporno status');
      assert.ok(/ANTI PORNO/.test(t) && !/AI lokal/.test(t), t);
      await jalan('antiporno', ADMIN, '.antiporno off');
    });

    await tes('warning guard + welcome/goodbye/captcha/intro satu gaya', async () => {
      bot.setGuard(GRUP, 'antilink', { on: true, kick: false, mode: 'warning' });
      terkirim.length = 0;
      await bot.handleGuard(sock, msgGrup(MEMBER, 'cek https://chat.whatsapp.com/contoh'));
      let t = pastikanSimpel('warning', terkirim);
      assert.ok(/DIHAPUS/.test(t) && t.split('\n').length <= 5, t);
      bot.setGuard(GRUP, 'antilink', { on: false });

      for (const f of ['welcome', 'goodbye', 'captcha', 'intro']) bot.setGuard(GRUP, f, { on: true });
      terkirim.length = 0;
      await bot.handleParticipants(sock, { id: GRUP, action: 'add', participants: [MEMBER2 + '@s.whatsapp.net'], author: ADMIN + '@s.whatsapp.net' });
      t = pastikanSimpel('welcome-captcha-intro', terkirim);
      assert.ok(/SELAMAT DATANG/.test(t) && /VERIFIKASI/i.test(t) && /INTRO/i.test(t), t);
      terkirim.length = 0;
      await bot.handleParticipants(sock, { id: GRUP, action: 'remove', participants: [MEMBER2 + '@s.whatsapp.net'], author: ADMIN + '@s.whatsapp.net' });
      t = pastikanSimpel('goodbye', terkirim);
      assert.ok(/SAMPAI JUMPA/.test(t), t);
      for (const f of ['welcome', 'goodbye', 'captcha', 'intro']) bot.setGuard(GRUP, f, { on: false });
    });

    await tes('toko semua kelompok satu gaya + format order bersih', async () => {
      // .list final acc user: body hanya judul, produk bullet
      // berkelompok di footer, tanpa tutorial, filter produk flat.
      // Urutan 1 Top Up Game 2 Aplikasi Premium walau urutan web beda.
      // Snapshot persis preview 48-list-bullet.png.
      terkirim.length = 0; lists.length = 0; salin.length = 0;
      await bot.handleGuardCommand(sock, msgGrup(MEMBER, '.list'), '.list');
      hitungKelompok.toko = (hitungKelompok.toko || 0) + 1;
      assert.strictEqual(lists.length, 1, '.list tepat satu bubble');
      assert.strictEqual(lists[0].opts.judul, 'Pilih Produk', 'filter produk flat di bubble itu');
      assert.strictEqual(lists[0].opts.isi, 'LIST PRODUK — DIAMONDKU', 'body hanya judul');
      assert.strictEqual(lists[0].opts.footer, [
        '𝗧𝗢𝗣 𝗨𝗣 𝗚𝗔𝗠𝗘',
        '\u00A0\u00A0\u00A0✎ • Free Fire',
        '\u00A0\u00A0\u00A0✎ • Mobile Legends', '',
        '𝗔𝗣𝗟𝗜𝗞𝗔𝗦𝗜 𝗣𝗥𝗘𝗠𝗜𝗨𝗠',
        '\u00A0\u00A0\u00A0✎ • Netflix — tutup',
        '\u00A0\u00A0\u00A0✎ • canva', '',
        '🌐 diamondku-store.my.id',
      ].join('\n'), 'footer kelompok produk gelap nama asli + URL');
      const tList = lists[0].opts.isi + '\n\n' + lists[0].opts.footer;
      assert.ok(!/╭|╰|│|```/.test(tList), 'tanpa garis kotak/monospace');
      assert.ok(!/Perintah|Langkah berikutnya|tutorial/i.test(tList), tList);
      assert.strictEqual(lists[0].sections[0].title, '', 'picker tanpa judul kategori');
      assert.deepStrictEqual(lists[0].sections[0].rows.map((r) => r.title),
        ['Free Fire', 'Mobile Legends', 'Netflix', 'canva'],
        'filter produk flat urut kategori di luar: Top Up Game lalu Aplikasi Premium');
      assert.ok(!lists[0].sections[0].rows.some((r) => /berikutnya|sesi/i.test(r.title)), 'tanpa sesi');
      // Pengirim diganti-ganti karena toko memang punya anti-spam 2,5 detik
      // untuk perintah yang sama dari orang yang sama.
      for (const [dari, c] of [[MEMBER2, '.produk'], [ADMIN, '.produk ff'], [OWNER, '.promo'], [MEMBER, '.bayar'], [MEMBER2, '.testimoni'], [ADMIN, '.caraorder'], [OWNER, '.garansi'], [MEMBER, '.admin']]) {
        await jalan('toko', dari, c);
      }
      let t = await jalan('toko-order', MEMBER, '.order ff');
      assert.ok(/Produk: Free Fire/.test(t) && /Varian:\s*\n/.test(t), t);
      assert.ok(!/chat admin|wa\.me/i.test(t), t);
      t = await jalan('toko-order', MEMBER2, '.order ff 140 dm');
      assert.ok(/Varian: 140 Diamonds/.test(t), t);
      await jalan('toko-order', ADMIN, '.cekorder');
      await jalan('toko-proses', ADMIN, '.proses help');
      await jalan('toko-proses', ADMIN, '.done help');
      const ci = { stanzaId: 'order-teks', participant: MEMBER + '@s.whatsapp.net', quotedMessage: { conversation: 'order 86 diamond' } };
      t = await jalan('toko-proses', ADMIN, '.proses 86 Diamond ML', ci);
      assert.ok(/DIPROSES,/.test(t), t);
      await jalan('toko-proses', ADMIN, '.cekproses');
      await jalan('toko-proses', ADMIN, '.cekproses proses');
      t = await jalan('toko-proses', ADMIN, '.done 86 Diamond ML', ci);
      assert.ok(/SELESAI,/.test(t), t);
      await jalan('toko-rekap', ADMIN, '.rekap');
      await jalan('toko-setting', ADMIN, '.notifpromo status');
      await jalan('toko-setting', ADMIN, '.sambutanorder status');
      await jalan('toko-setting', OWNER, '.ceksinkron');
    });

    await tes('backup/autoblock/sewa/premium/broadcast/jadwal satu gaya', async () => {
      await jalan('autoblock', OWNER, '.autoblockpm status');
      await jalan('autoblock', OWNER, '.autoblockpm list');
      await jalan('autoblock', OWNER, '.unblock');
      await jalan('backup', OWNER, '.backupauto status');
      await jalan('backup', OWNER, '.restorebackup');
      await jalan('sewa-premium', OWNER, '.sewa list');
      await jalan('sewa-premium', OWNER, '.premium list');
      await jalan('broadcast', OWNER, '.broadcast');
      await jalan('jadwal', ADMIN, '.jadwalbuka 25:99');
      await jalan('jadwal', ADMIN, '.jadwalbuka 19:00');
    });

    await tes('admin grup/ban/slowmode/botmode/acc/reset/id satu gaya', async () => {
      await jalan('admin-grup', ADMIN, '.acc');
      await jalan('admin-grup', ADMIN, '.resetwelcome');
      await jalan('admin-grup', ADMIN, '.delppgc');
      await jalan('admin-grup', ADMIN, '.clearchat');
      await jalan('admin-grup', ADMIN, '.botmode public');
      await jalan('ban-unban', ADMIN, '.banchat @' + MEMBER2, { mentionedJid: [MEMBER2 + '@s.whatsapp.net'] });
      await jalan('ban-unban', ADMIN, '.unbanchat @' + MEMBER2, { mentionedJid: [MEMBER2 + '@s.whatsapp.net'] });
      await jalan('admin-grup', ADMIN, '.antibangrup off');
      await jalan('admin-grup', ADMIN, '.autoclear');
      await jalan('admin-grup', ADMIN, '.listblstik');
      await jalan('admin-grup', ADMIN, '.idch');
      await jalan('admin-grup', MEMBER, '.cekidgc');
      assert.ok(salin.length === 1 && salin[0].opts.id === GRUP, 'ID grup siap salin persis');
      await jalan('admin-grup', ADMIN, '.kick');
      await jalan('admin-grup', ADMIN, '.mute');
      await jalan('admin-grup', ADMIN, '.warn @' + MEMBER2, { mentionedJid: [MEMBER2 + '@s.whatsapp.net'] });
      await jalan('admin-grup', ADMIN, '.listwarn');
      await jalan('admin-grup', ADMIN, '.resetwarn');
      await jalan('admin-grup', ADMIN, '.votekick');
      await jalan('admin-grup', ADMIN, '.link');
      await jalan('admin-grup', ADMIN, '.setnamegc');
      await jalan('admin-grup', ADMIN, '.delete');
      await jalan('admin-grup', ADMIN, '.pinpesan');
      await jalan('admin-grup', MEMBER, '.vote yes');
    });

    await tes('download/maker/game/sticker format-proses-hasil pendek satu gaya', async () => {
      await jalan('maker', MEMBER, '.iqc');
      await jalan('game', MEMBER, '.dadu');
      await jalan('game', MEMBER, '.slot');
      await jalan('game', MEMBER, '.suitbot');
      await jalan('game', MEMBER, '.tictactoe');
      await jalan('game', MEMBER, '.quiz');
      await jalan('game', MEMBER, '.hint');
      await jalan('game', MEMBER, '.nyerah');
      await jalan('sticker', MEMBER, '.brat');
      await jalan('sticker', MEMBER, '.sticker');
      await jalan('sticker', MEMBER, '.toimg');
      await jalan('download', MEMBER, '.tiktokdl');
      await jalan('download', MEMBER, '.ytmp3');
    });

    await tes('info/member/rules/absen/poll/note/afk/ultah satu gaya', async () => {
      for (const c of ['.rules', '.infogc', '.listadmin', '.listonline', '.listinaktif', '.totalchat', '.ultah', '.note', '.jadwalgc list', '.poll']) {
        await jalan('info-member', MEMBER, c);
      }
      await jalan('info-member', MEMBER, '.afk istirahat');
      await jalan('absen', ADMIN, '.absen Tes Teks');
      await jalan('absen', MEMBER, '.hadir');
      await jalan('absen', MEMBER, '.listabsen');
    });

    await tes('banner balasan utama + fallback teks', async () => {
      const bannerPath = path.join(__dirname, 'banner.jpg');
      const adaBanner = fs.existsSync(bannerPath);
      if (!adaBanner) fs.writeFileSync(bannerPath, Buffer.alloc(500, 7));
      try {
        const b2 = buatBot();
        await b2.bot.handleGuardCommand(b2.sock, b2.msgGrup(MEMBER, '.ping'), '.ping');
        const isi = b2.terkirim[b2.terkirim.length - 1].content;
        const kartu = isi.contextInfo && isi.contextInfo.externalAdReply;
        assert.ok(!isi.image && /PONG/.test(isi.text || ''), 'teks di bawah, bukan gambar besar: ' + JSON.stringify(Object.keys(isi)));
        assert.ok(!kartu, 'tanpa kartu externalAdReply (ditolak WA diam-diam): ' + JSON.stringify(kartu && Object.keys(kartu)));
        // warning tetap teks tanpa gambar
        b2.bot.setGuard(GRUP, 'antilink', { on: true, kick: false, mode: 'warning' });
        b2.terkirim.length = 0;
        await b2.bot.handleGuard(b2.sock, b2.msgGrup(MEMBER, 'cek https://chat.whatsapp.com/contoh'));
        assert.ok(b2.terkirim.length && b2.terkirim.every((x) => !x.content.image &&
          !(x.content.contextInfo && x.content.contextInfo.externalAdReply)), 'warning tidak pakai gambar/kartu');
        b2.bot.setGuard(GRUP, 'antilink', { on: false });
      } finally {
        if (!adaBanner) { try { fs.unlinkSync(bannerPath); } catch {} }
      }
    });

    await tes('audit statis cjs+index: console/helper/wrapper tidak ada jalur datar', async () => {
      const cjs = fs.readFileSync(path.join(__dirname, 'antiswgc.cjs'), 'utf8');
      const idx = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
      const hitung = (s, re) => s.split('\n').filter((l) => re.test(l)).length;
      const audit = {
        cjsReply: hitung(cjs, /\breply\(/),
        cjsSendMessage: hitung(cjs, /\bsendMessage\b/),
        cjsCaption: hitung(cjs, /\bcaption\s*:/),
        cjsText: hitung(cjs, /\btext\s*:/),
        cjsKartu: hitung(cjs, /kartuTeks\(/),
        cjsHelper: hitung(cjs, /teks(Ditolak|FormatSalah|Proses|Selesai|Error)\(/),
        indexSendMessage: hitung(idx, /\bsendMessage\b/),
        indexKartuWA: hitung(idx, /kartuWA\(/),
        indexKartuConsole: hitung(idx, /kartuConsole\(/),
      };
      console.log('AUDIT_TEKS', JSON.stringify({ ...audit, kelompok: hitungKelompok }));
      assert.ok(audit.cjsReply >= 300 && audit.cjsSendMessage >= 70 && audit.cjsCaption >= 10);
      assert.ok(audit.cjsKartu >= 70 && audit.cjsHelper >= 50);
      assert.ok(audit.indexKartuWA >= 9 && audit.indexKartuConsole >= 27);

      const consoleCjs = cjs.split('\n').map((l, i) => [i + 1, l]).filter(([, l]) => /console\.(log|error|warn)/.test(l));
      assert.ok(consoleCjs.length <= 3, 'console cjs hanya mesin log');
      const consoleIdx = idx.split('\n').map((l, i) => [i + 1, l]).filter(([, l]) => /console\.(log|error|warn)/.test(l));
      assert.deepStrictEqual(consoleIdx.map(([n]) => n), [28, 29, 30, 31, 32], 'console index hanya mesin kartu');

      for (const fn of ['handleMessage', 'handleBug', 'handleUpsert', 'handleCommand', 'tokoCekNotifPromo', 'tokoTangani', 'jawabGamePolos', 'selesaikanSmusik', 'kirimBackupKe', 'cekBackupAuto', 'tanganiPmMasuk', 'punish', 'kirimAutoClear', 'handleGuard', 'handleMessagesUpdate', 'handleParticipants', 'handleGuardCommand']) {
        const pos = cjs.indexOf('function ' + fn);
        assert.ok(pos >= 0, fn + ' tidak ditemukan');
        assert.ok(cjs.slice(pos, pos + 500).includes('bungkusSock(sock)'), fn + ' belum membungkus sock');
      }
      assert.ok(cjs.includes('isi.text = rapikanTeksKeluar'), 'wrapper text hilang');
      assert.ok(cjs.includes('isi.caption = rapikanTeksKeluar'), 'wrapper caption hilang');
      assert.ok(idx.includes('PAIRING BOT') && idx.includes('CONFIG BELUM ADA') && idx.includes('UPDATE BOT'));
      for (const lama of ["reply('Pong! Bot aktif", "reply('Perintah ini khusus admin grup.')", "reply('Perintah ini khusus di dalam grup.')", "reply('Mengunduh, tunggu sebentar...')", "reply('Mengecek semua fitur otomatis...')"]) {
        assert.ok(!cjs.includes(lama), 'sisa teks datar: ' + lama);
      }
    });
  } finally {
    if (snapshot === null) { try { fs.unlinkSync(DATA); } catch {} }
    else fs.writeFileSync(DATA, snapshot);
  }

  console.log('\nHasil test-teks: ' + lolos + ' lolos, ' + gagal + ' gagal');
  if (gagal) process.exitCode = 1;
})();
