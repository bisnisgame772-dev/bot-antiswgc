import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  generateWAMessageFromContent,
  proto,
} from '@whiskeysockets/baileys';
import { createRequire } from 'module';
import fs from 'fs';
import path from 'path';
import vm from 'vm';
import { fileURLToPath } from 'url';
import * as config from './config.js';

const { nomorBot, nomorOwner } = config;
const updateUrl = config.updateUrl || ''; // config lama tanpa updateUrl tetap jalan

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ANTISWGC_FILE = path.join(__dirname, 'antiswgc.cjs');

// ===== Fitur antiswgc dengan hot-reload =====
// Kalau file antiswgc.cjs berubah (upload baru / hasil .update),
// fiturnya langsung dimuat ulang tanpa restart bot.
let antiSwgc = null;

function muatAntiSwgc() {
  const resolved = require.resolve('./antiswgc.cjs');
  delete require.cache[resolved];
  const { createAntiSwgc } = require('./antiswgc.cjs');
  antiSwgc = createAntiSwgc({
    ownerNumbers: nomorOwner,
    defaultEnabled: true, // semua grup langsung aktif, matikan per grup pakai .antiswgc off
    defaultMode: 'hapus', // bawaan: status dihapus saja, orangnya TIDAK dikick
    exemptAdmin: true,
    notify: true,
    debug: true,
    buatList: async (sock, jid, sections, quotedMsg, opts = {}) => {
      // Cara yang sama seperti sc MD: InteractiveMessage dibuat pakai
      // proto, lalu relay dengan node 'biz' native_flow. Tanpa node
      // biz itu WhatsApp membuang tombol list-nya.
      const IM = proto.Message.InteractiveMessage;
      const interactiveMessage = IM.create({
        header: IM.Header.create({ hasMediaAttachment: false }),
        body: IM.Body.create({
          text: opts.isi || 'Penjaga grup WhatsApp. Ketuk tombol di bawah, pilih kategori, lalu pilih perintahnya.',
        }),
        footer: IM.Footer.create({ text: 'Bot harus jadi admin grup' }),
        nativeFlowMessage: IM.NativeFlowMessage.create({
          buttons: [
            {
              name: 'single_select',
              buttonParamsJson: JSON.stringify({ title: '📂 ' + (opts.judul || 'Buka Menu'), sections }),
            },
          ],
          messageParamsJson: '',
        }),
        contextInfo: { mentionedJid: [quotedMsg?.key?.participant || quotedMsg?.key?.remoteJid].filter(Boolean) },
      });
      const msg = generateWAMessageFromContent(
        jid,
        {
          viewOnceMessage: {
            message: {
              messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 },
              interactiveMessage,
            },
          },
        },
        { quoted: quotedMsg, userJid: sock.user.id }
      );
      await sock.relayMessage(jid, msg.message, {
        messageId: msg.key.id,
        additionalNodes: [
          {
            tag: 'biz',
            attrs: {},
            content: [
              {
                tag: 'interactive',
                attrs: { type: 'native_flow', v: '1' },
                content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }],
              },
            ],
          },
        ],
      });
    },
  });
  return antiSwgc;
}

muatAntiSwgc();

let reloadTimer = null;
fs.watchFile(ANTISWGC_FILE, { interval: 2000 }, () => {
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(() => {
    try {
      muatAntiSwgc();
      console.log('♻️ Fitur antiswgc diperbarui, bot tidak perlu restart.');
    } catch (e) {
      console.error('Gagal memuat ulang antiswgc.cjs, versi lama tetap dipakai:', e.message);
    }
  }, 500);
});

const nomorBotBersih = String(nomorBot).replace(/\D/g, '');
const ownerBersih = (nomorOwner || []).map((n) => String(n).replace(/\D/g, ''));

function teksPesan(msg) {
  const m = msg.message || {};
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    ''
  );
}

function dariOwner(msg) {
  if (msg.key.fromMe) return true;
  const pengirim = String(msg.key.participant || msg.key.participantAlt || '')
    .split('@')[0]
    .split(':')[0]
    .replace(/\D/g, '');
  return ownerBersih.includes(pengirim);
}

// ===== Perintah .update (khusus owner) =====
// Ambil antiswgc.cjs terbaru dari updateUrl di config.js, simpan,
// lalu hot-reload otomatis. Bot tidak restart, tidak pairing ulang.
async function perintahUpdate(sock, msg) {
  const jid = msg.key.remoteJid;
  if (!dariOwner(msg)) {
    await sock.sendMessage(jid, { text: 'Perintah .update khusus owner bot.' }, { quoted: msg });
    return;
  }
  if (!updateUrl) {
    await sock.sendMessage(jid, { text: 'Link update belum diisi di config.js.' }, { quoted: msg });
    return;
  }
  try {
    await sock.sendMessage(jid, { text: '⏳ Mengambil update...' }, { quoted: msg });
    const ambil = async (url) => {
      const res = await fetch(url + (url.includes('?') ? '&' : '?') + 't=' + Date.now());
      if (!res.ok) throw new Error(`server menjawab ${res.status}`);
      return res.text();
    };
    // 1) File fitur: hot-reload, tanpa restart
    const kodeFitur = await ambil(updateUrl);
    if (!kodeFitur.includes('createAntiSwgc') || kodeFitur.length < 1000) {
      throw new Error('file fitur tidak dikenali, dibatalkan');
    }
    new vm.Script(kodeFitur);
    fs.copyFileSync(ANTISWGC_FILE, ANTISWGC_FILE + '.bak');
    fs.writeFileSync(ANTISWGC_FILE, kodeFitur);

    // 2) File utama index.js: ikut diambil dari repo yang sama.
    // Kalau berubah, bot restart sendiri biar kepakai.
    let indexBerubah = false;
    try {
      const urlIndex = updateUrl.replace(/antiswgc\.cjs$/, 'index.js');
      if (urlIndex !== updateUrl) {
        const kodeIndex = await ambil(urlIndex);
        const indexPath = path.join(__dirname, 'index.js');
        const sekarang = fs.readFileSync(indexPath, 'utf8');
        if (kodeIndex.includes('startBot') && kodeIndex !== sekarang) {
          fs.copyFileSync(indexPath, indexPath + '.bak');
          fs.writeFileSync(indexPath, kodeIndex);
          indexBerubah = true;
        }
      }
    } catch (e) {
      console.error('Update index.js dilewati:', e.message);
    }

    if (indexBerubah) {
      await sock.sendMessage(
        jid,
        { text: '✅ Update terpasang. File utama ikut berubah, bot restart sendiri sekarang...' },
        { quoted: msg }
      );
      setTimeout(() => process.exit(0), 1500); // panel menjalankan ulang bot
    } else {
      await sock.sendMessage(
        jid,
        { text: '✅ Update terpasang. Fitur dimuat ulang tanpa restart bot.' },
        { quoted: msg }
      );
    }
  } catch (e) {
    await sock.sendMessage(jid, { text: `❌ Update gagal: ${e.message}` }, { quoted: msg });
  }
}

async function startBot() {
  if (!nomorBotBersih || nomorBotBersih.includes('x')) {
    console.log('====================================================');
    console.log('STOP: edit dulu file config.js');
    console.log('Isi nomorBot dan nomorOwner dengan nomor aslimu,');
    console.log('contoh: 6281234567890 lalu restart bot.');
    console.log('====================================================');
    return;
  }

  const { state, saveCreds } = await useMultiFileAuthState('session');
  const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: undefined }));

  const sock = makeWASocket({
    version,
    auth: state,
    printQRInTerminal: false,
    browser: ['Bot AntiSWGC', 'Chrome', '1.0.0'],
    markOnlineOnConnect: false,
  });

  sock.ev.on('creds.update', saveCreds);

  if (!sock.authState.creds.registered) {
    setTimeout(async () => {
      try {
        const code = await sock.requestPairingCode(nomorBotBersih);
        console.log('====================================================');
        console.log('KODE PAIRING BOT:', code);
        console.log('Di HP nomor bot: WhatsApp > Perangkat Tertaut >');
        console.log('Tautkan Perangkat > Tautkan dengan nomor telepon,');
        console.log('lalu masukkan kode di atas.');
        console.log('JANGAN kasih kode ini ke siapa pun.');
        console.log('====================================================');
      } catch (e) {
        console.error('Gagal minta kode pairing:', e.message);
        console.error('Cek nomorBot di config.js, lalu restart.');
      }
    }, 3000);
  }

  sock.ev.on('connection.update', (update) => {
    const { connection, lastDisconnect } = update;
    if (connection === 'open') {
      console.log('✅ Bot terhubung ke WhatsApp:', sock.user?.id);
      console.log('Anti SWGC aktif, mode bawaan: hapus saja (tidak kick).');
    }
    if (connection === 'close') {
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      console.log('Koneksi putus, kode:', statusCode);
      if (statusCode === DisconnectReason.loggedOut) {
        console.log('Bot ke-logout. Hapus folder session di panel, lalu restart dan pairing ulang.');
      } else {
        console.log('Mencoba nyambung lagi...');
        setTimeout(startBot, 3000);
      }
    }
  });

  sock.ev.on('group-participants.update', async (ev) => {
    try { await antiSwgc.handleParticipants(sock, ev); } catch (e) { console.error('Error participants:', e); }
  });
  sock.ev.on('messages.update', async (updates) => {
    try { await antiSwgc.handleMessagesUpdate(sock, updates); } catch (e) { console.error('Error messages.update:', e); }
  });

  sock.ev.on('messages.upsert', async (upsert) => {
    try {
      const sisa = await antiSwgc.handleUpsert(sock, upsert);
      for (const msg of sisa) {
        if (!msg.message) continue; // perintah dari nomor bot sendiri tetap dilayani
        const teks = teksPesan(msg).trim();
        if (!teks) continue;
        const jid = msg.key.remoteJid;
        if (/^[.!#/.]/.test(teks)) {
          console.log('Perintah masuk:', teks, '| dari:', msg.key.participant || jid, '| fromMe:', !!msg.key.fromMe);
        }

        if (/^[.!#/]update$/i.test(teks)) {
          await perintahUpdate(sock, msg);
          continue;
        }
        if (await antiSwgc.handleCommand(sock, msg, teks)) continue;

        if (/^[.!#/]ping$/i.test(teks)) {
          await sock.sendMessage(jid, { text: 'Pong! Bot AntiSWGC aktif ✅' }, { quoted: msg });
        } else if (/^[.!#/]menu$/i.test(teks)) {
          await sock.sendMessage(
            jid,
            {
              text:
                '*Bot AntiSWGC*\n\n' +
                '.ping — cek bot hidup\n' +
                '.antiswgc on/off/status — atur anti status grup\n' +
                '.antiswgc hapus — mode hapus saja, tidak kick (bawaan)\n' +
                '.antibug on/off/status/hapus/kick — anti pesan bug/virtex\n' +
                '.guard — daftar fitur guard grup (antilink, antiflood, welcome, dll)\n' +
                '.antiswgc kick — mode hapus + kick\n' +
                '.swgc <teks> — bot posting status grup (buat tes)\n' +
                '.update — update fitur tanpa restart (owner)\n\n' +
                'Member biasa yang posting status grup akan statusnya dihapus. Bot harus jadi admin grup.',
            },
            { quoted: msg }
          );
        } else if (/^[.!#/]swgc\s+/i.test(teks) && jid.endsWith('@g.us')) {
          const isi = teks.replace(/^[.!#/]swgc\s+/i, '');
          await sock.sendMessage(jid, { text: isi }, { groupStatus: true });
          await sock.sendMessage(jid, { text: 'Status grup terkirim, cek lingkaran di foto profil grup.' }, { quoted: msg });
        }
      }
    } catch (e) {
      console.error('Error handler:', e);
    }
  });
}

startBot().catch((e) => console.error('Gagal start bot:', e));
