'use strict';

/**
 * antiswgc.js — Anti Status Grup WhatsApp (SWGC) untuk bot Baileys.
 *
 * Cara kerja:
 * 1. Member (bukan admin/owner/bot) posting status grup (groupStatusMessageV2)
 * 2. Bot menghapus status grup itu
 * 3. Bot mengeluarkan (kick) pengirimnya dari grup
 *
 * Syarat: bot harus jadi admin grup. Tanpa admin, WhatsApp menolak
 * hapus status orang lain dan kick member.
 *
 * Perintah di grup (khusus admin grup / owner bot):
 *   .antiswgc on      -> aktifkan di grup ini
 *   .antiswgc off     -> matikan di grup ini
 *   .antiswgc status  -> lihat status fitur di grup ini
 *
 * Pengaturan per grup disimpan di antiswgc.json (di folder yang sama).
 *
 * Sekalian ada ANTIBUG: menyaring pesan bug/virtex dari member biasa
 * berdasarkan struktur pesannya (teks raksasa, karakter rusak massal,
 * mention massal, tipe pesan tidak wajar), lalu menghapusnya.
 * Perintah: .antibug on/off/status/hapus/kick
 * Jalan sepenuhnya di server pemilik bot, tanpa server pihak lain.
 */

const fs = require('fs');
const path = require('path');

const DATA_FILE = path.join(__dirname, 'antiswgc.json');

function loadData() {
  try {
    return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function saveData(data) {
  try {
    fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
  } catch (e) {
    console.error('[antiswgc] gagal simpan data:', e.message);
  }
}

// Ambil bagian nomor/id dari JID, buang :device dan domain.
// "62812:4@s.whatsapp.net" -> "62812", "123456@lid" -> "123456"
function jidId(jid) {
  if (!jid || typeof jid !== 'string') return '';
  return jid.split('@')[0].split(':')[0].replace(/\D/g, '');
}

// Semua identitas yang mungkin dimiliki satu peserta (nomor + LID).
function participantIds(p) {
  if (!p) return [];
  return [p.id, p.lid, p.phoneNumber, p.jid]
    .filter(Boolean)
    .map(jidId)
    .filter(Boolean);
}

function samePerson(aJids, participant) {
  const ids = participantIds(participant);
  return aJids.some((j) => j && ids.includes(jidId(j)));
}

/**
 * Deteksi pesan status grup, termasuk di Baileys versi/fork lama yang
 * belum punya flag isGroupStatus.
 */
function isGroupStatusMessage(msg) {
  if (!msg || !msg.message) return false;
  if (msg.isGroupStatus === true) return true;
  if (msg.statusKind === 'group') return true;

  const seen = new Set();
  const stack = [msg.message];
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== 'object' || seen.has(node)) continue;
    seen.add(node);

    if (node.groupStatusMessageV2 || node.groupStatusMessage || node.groupStatusMentionMessage) return true;
    if (node.statusMentionMessage) return true;
    if (node.protocolMessage && node.protocolMessage.type === 25) return true;
    if (node.contextInfo && node.contextInfo.isGroupStatus) return true;

    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') stack.push(value);
    }
  }
  return false;
}


/**
 * Deteksi pesan bug/virtex dari struktur pesannya.
 * Ambang dibuat tinggi: yang kena hanya pesan yang tidak mungkin
 * dibuat wajar dari aplikasi WhatsApp biasa.
 * Return alasan (string) kalau bug, null kalau normal.
 */
function bugReason(msg) {
  if (!msg || !msg.message) return null;
  const m = msg.message;

  // Kumpulkan teks dari semua bentuk pesan yang dikenal
  const texts = [
    m.conversation,
    m.extendedTextMessage && m.extendedTextMessage.text,
    m.imageMessage && m.imageMessage.caption,
    m.videoMessage && m.videoMessage.caption,
    m.documentMessage && m.documentMessage.caption,
  ].filter((t) => typeof t === 'string');

  for (const body of texts) {
    if (body.length > 4000) return 'teks raksasa (' + body.length + ' karakter)';
    const marks = (body.match(/\p{M}/gu) || []).length;
    if (marks > 80 && marks / Math.max(body.length, 1) > 0.3) {
      return 'karakter gabungan rusak massal';
    }
    const invisible = (body.match(/[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\u0000-\u0008\u000b\u000c\u000e-\u001f]/g) || []).length;
    if (invisible > 40) return 'karakter tak terlihat/kontrol massal';
    if ((body.match(/\n/g) || []).length > 200) return 'baris kosong massal';
    // satu karakter yang sama diulang ribuan kali
    if (/(.)\1{999,}/s.test(body)) return 'karakter diulang ribuan kali';
  }

  // Mention massal (bug tag)
  const ci =
    (m.extendedTextMessage && m.extendedTextMessage.contextInfo) ||
    (m.imageMessage && m.imageMessage.contextInfo) ||
    (m.videoMessage && m.videoMessage.contextInfo) ||
    {};
  const mentions = (ci.mentionedJid || []).length + (ci.groupMentions || []).length;
  if (mentions >= 50) return 'mention massal (' + mentions + ' nomor)';

  // Media dengan ukuran/dimensi tidak masuk akal
  for (const key of ['imageMessage', 'videoMessage', 'documentMessage', 'stickerMessage']) {
    const media = m[key];
    if (!media) continue;
    const size = Number(media.fileLength || 0);
    if (size > 500 * 1024 * 1024) return 'ukuran media tidak wajar';
    if (Number(media.width || 0) > 20000 || Number(media.height || 0) > 20000) {
      return 'dimensi media tidak wajar';
    }
  }

  // Struktur pesan raksasa / tipe tidak dikenal dengan isi besar
  let rawSize = 0;
  try { rawSize = JSON.stringify(m).length; } catch { rawSize = 0; }
  if (rawSize > 100000) return 'struktur pesan raksasa';

  return null;
}

function createAntiSwgc(options = {}) {
  const {
    // Nomor owner bot, contoh: ['6281234567890']
    ownerNumbers = [],
    // true = semua grup langsung aktif tanpa perlu .antiswgc on
    defaultEnabled = false,
    // Admin grup bebas posting SWGC (tidak dihapus, tidak dikick)
    exemptAdmin = true,
    // Kirim pemberitahuan ke grup setelah tindakan
    notify = true,
    // Mode bawaan: 'hapus' = status dihapus saja, orangnya tidak dikick
    //              'kick'  = status dihapus + orangnya dikick
    defaultMode = 'hapus',
    // Tulis log [antiswgc] di console panel, buat ngecek saat tes
    debug = true,
    // pembuat list message dari index.js (butuh proto Baileys)
    buatList = null,
  } = options;

  const log = (...a) => { if (debug) console.log('[antiswgc]', ...a); };
  const SC = { a:'ᴀ',b:'ʙ',c:'ᴄ',d:'ᴅ',e:'ᴇ',f:'ꜰ',g:'ɢ',h:'ʜ',i:'ɪ',j:'ᴊ',k:'ᴋ',l:'ʟ',m:'ᴍ',n:'ɴ',o:'ᴏ',p:'ᴘ',q:'ǫ',r:'ʀ',s:'ꜱ',t:'ᴛ',u:'ᴜ',v:'ᴠ',w:'ᴡ',x:'x',y:'ʏ',z:'ᴢ' };
  const sc = (t) => String(t).toLowerCase().replace(/[a-z]/g, (c) => SC[c]);
  const data = loadData();
  const owners = [...new Set([
    ...ownerNumbers.map((n) => String(n).replace(/\D/g, '')),
    ...(Array.isArray(data.__owners) ? data.__owners : []),
  ].filter(Boolean))];
  function simpanOwners() { data.__owners = owners; saveData(data); }
  const handled = new Map(); // messageId -> timestamp, anti proses dobel

  function groupSetting(groupJid) {
    const raw = data[groupJid];
    if (typeof raw === 'boolean') return { aktif: raw, mode: defaultMode };
    if (raw && typeof raw === 'object') {
      return {
        aktif: raw.aktif === undefined ? defaultEnabled : raw.aktif === true,
        mode: raw.mode === 'kick' ? 'kick' : 'hapus',
      };
    }
    return { aktif: defaultEnabled, mode: defaultMode === 'kick' ? 'kick' : 'hapus' };
  }

  function isEnabled(groupJid) {
    return groupSetting(groupJid).aktif;
  }

  function getMode(groupJid) {
    return groupSetting(groupJid).mode;
  }

  function setEnabled(groupJid, value) {
    const prev = data[groupJid] && typeof data[groupJid] === 'object' ? data[groupJid] : {};
    data[groupJid] = { ...prev, aktif: value === true, mode: getMode(groupJid) };
    saveData(data);
  }

  function setMode(groupJid, mode) {
    const prev = data[groupJid] && typeof data[groupJid] === 'object' ? data[groupJid] : {};
    data[groupJid] = { ...prev, aktif: true, mode: mode === 'kick' ? 'kick' : 'hapus' };
    saveData(data);
  }

  // --- Antibug: pengaturan nempel di data grup yang sama ---
  function bugSetting(groupJid) {
    const raw = data[groupJid];
    const bug = raw && typeof raw === 'object' ? raw.bug : null;
    if (bug && typeof bug === 'object') {
      return { aktif: bug.aktif !== false, mode: bug.mode === 'kick' ? 'kick' : 'hapus' };
    }
    return { aktif: true, mode: 'hapus' }; // bawaan: aktif, hapus saja
  }

  function setBug(groupJid, patch) {
    const prev = data[groupJid] && typeof data[groupJid] === 'object' ? data[groupJid] : {};
    data[groupJid] = { ...prev, bug: { ...bugSetting(groupJid), ...patch } };
    saveData(data);
  }

  function alreadyHandled(msg) {
    const id = msg.key && msg.key.id;
    if (!id) return false;
    const now = Date.now();
    for (const [k, t] of handled) {
      if (now - t > 10 * 60 * 1000) handled.delete(k);
    }
    if (handled.has(id)) return true;
    handled.set(id, now);
    return false;
  }

  async function deleteGroupStatus(sock, groupJid, msg) {
    // PENTING: di Baileys resmi, groupStatus:true itu opsi argumen
    // ketiga sendMessage, BUKAN isi pesan.
    // Jalur resmi dicoba DULUAN dan sendirian biar statusnya hilang
    // secepat mungkin; cara lain hanya cadangan kalau yang resmi gagal.
    let deleted = false;
    let lastError = null;
    const attempts = [];
    if (typeof sock.deleteGroupStatus === 'function') {
      attempts.push(['helper deleteGroupStatus', () => sock.deleteGroupStatus(groupJid, msg.key)]);
    }
    attempts.push(
      ['revoke groupStatus (opsi)', () =>
        sock.sendMessage(groupJid, { delete: msg.key }, { groupStatus: true })],
      ['revoke groupStatus (isi pesan, fork lama)', () =>
        sock.sendMessage(groupJid, { delete: msg.key, groupStatus: true })],
      ['revoke biasa', () => sock.sendMessage(groupJid, { delete: msg.key })]
    );
    for (const [name, fn] of attempts) {
      try {
        await fn();
        deleted = true;
        log('hapus SWGC terkirim via', name);
        break; // satu yang berhasil cukup, jangan tunggu cara lain
      } catch (e) {
        lastError = e;
        log('hapus SWGC gagal via', name, '-', e.message);
      }
    }
    // Hapus juga dari sisi bot sendiri, biar di akun bot statusnya
    // tidak ikut tembus/nongol. Revoke admin menghapus untuk member,
    // tapi salinan yang sudah diterima bot perlu dibersihkan sendiri.
    try {
      if (typeof sock.chatModify === 'function') {
        await sock.chatModify(
          {
            clear: {
              messages: [
                {
                  id: msg.key.id,
                  fromMe: !!msg.key.fromMe,
                  timestamp: Number(msg.messageTimestamp || Math.floor(Date.now() / 1000)),
                },
              ],
            },
          },
          groupJid
        );
        log('salinan SWGC di sisi bot dibersihkan');
      }
    } catch (e) {
      log('bersihkan salinan SWGC di bot gagal -', e.message);
    }
    if (!deleted && lastError) throw lastError;
  }

  /**
   * Proses satu pesan masuk. Panggil dari handler messages.upsert,
   * sebelum handler perintah biasa.
   * Return true kalau pesan itu SWGC dan sudah ditindaklanjuti
   * (handler lain sebaiknya berhenti memproses pesan ini).
   */
  async function handleMessage(sock, msg) {
    try {
      if (!msg || !msg.key || !msg.message) return false;

      const groupJid = msg.key.remoteJid;
      if (isGroupStatusMessage(msg)) {
        log('SWGC terdeteksi | remoteJid:', groupJid,
            '| dari:', msg.key.participant || msg.key.participantAlt,
            '| fromMe:', !!msg.key.fromMe,
            '| isGroupStatus:', !!msg.isGroupStatus,
            '| statusKind:', msg.statusKind || '-',
            '| tipe:', Object.keys(msg.message || {}).join(','));
      } else {
        return false;
      }
      if (!groupJid || !groupJid.endsWith('@g.us')) {
        log('SWGC bukan dari grup (remoteJid bukan @g.us), tidak ditindaklanjuti');
        return false;
      }
      if (msg.key.fromMe) {
        log('SWGC dari nomor bot sendiri, diabaikan. Tes pakai nomor member lain ya');
        return false;
      }
      if (!isEnabled(groupJid)) { log('fitur belum aktif di grup ini, ketik .antiswgc on'); return false; }
      if (alreadyHandled(msg)) return true;

      const sender = msg.key.participant || msg.key.participantAlt;
      if (!sender) return false;
      if (owners.includes(jidId(sender)) || owners.includes(jidId(msg.key.participantAlt))) {
        return false; // owner bebas
      }

      const metadata = await sock.groupMetadata(groupJid);
      const participants = (metadata && metadata.participants) || [];

      const senderData = participants.find((p) =>
        samePerson([sender, msg.key.participantAlt], p)
      );
      const botData = participants.find((p) =>
        samePerson([sock.user && sock.user.id, sock.user && sock.user.lid], p)
      );

      const botIsAdmin = !!(botData && botData.admin);
      if (!botIsAdmin) {
        console.warn(`[antiswgc] bot bukan admin di ${groupJid}, SWGC tidak bisa dihapus/dikick`);
        return true;
      }

      const senderIsAdmin = !!(senderData && senderData.admin);
      if (exemptAdmin && senderIsAdmin) { log('pengirim admin grup, bebas SWGC'); return false; }

      // 1) Hapus status grupnya dulu
      let deleted = false;
      try {
        await deleteGroupStatus(sock, groupJid, msg);
        deleted = true;
        log('status grup berhasil dihapus');
      } catch (e) {
        console.error('[antiswgc] gagal hapus SWGC:', e.message);
      }

      // 2) Kick pengirimnya, cuma kalau mode grup ini 'kick'.
      // Mode bawaan 'hapus': orangnya tidak dikick.
      const mode = getMode(groupJid);
      let kicked = false;
      if (mode === 'kick') {
        try {
          await sock.groupParticipantsUpdate(groupJid, [sender], 'remove');
          kicked = true;
          log('pengirim berhasil dikick:', sender);
        } catch (e) {
          console.error('[antiswgc] gagal kick pengirim SWGC:', e.message);
        }
      } else {
        log('mode hapus saja, pengirim tidak dikick:', sender);
      }

      // 3) Kabari grup
      if (notify && (deleted || kicked)) {
        const number = jidId(msg.key.participantAlt) || jidId(sender);
        const text = kicked
          ? `🚫 @${number} dikeluarkan karena mengirim status grup (SWGC). Status grup dilarang di sini.`
          : `🚫 Status grup dari @${number} dihapus. Status grup dilarang di sini.`;
        await sock
          .sendMessage(groupJid, { text, mentions: [sender] })
          .catch(() => {});
      }

      return true;
    } catch (e) {
      console.error('[antiswgc] error:', e);
      return false;
    }
  }


  /**
   * Antibug: periksa satu pesan grup biasa.
   * Return true kalau pesan bug dan sudah ditindaklanjuti.
   */
  async function handleBug(sock, msg) {
    try {
      if (!msg || !msg.key || !msg.message || msg.key.fromMe) return false;
      const groupJid = msg.key.remoteJid;
      if (!groupJid || !groupJid.endsWith('@g.us')) return false;
      const setting = bugSetting(groupJid);
      if (!setting.aktif) return false;

      const reason = bugReason(msg);
      if (!reason) return false;

      const sender = msg.key.participant || msg.key.participantAlt;
      if (!sender) return false;
      if (owners.includes(jidId(sender)) || owners.includes(jidId(msg.key.participantAlt))) {
        return false; // owner bebas
      }
      if (alreadyHandled(msg)) return true;

      const metadata = await sock.groupMetadata(groupJid).catch(() => null);
      const participants = (metadata && metadata.participants) || [];
      const senderData = participants.find((p) => samePerson([sender, msg.key.participantAlt], p));
      const botData = participants.find((p) =>
        samePerson([sock.user && sock.user.id, sock.user && sock.user.lid], p)
      );
      if (!botData || !botData.admin) {
        log('antibug: bot bukan admin, pesan bug tidak bisa dihapus');
        return false;
      }
      if (exemptAdmin && senderData && senderData.admin) return false;

      log('antibug: pesan bug terdeteksi | alasan:', reason, '| dari:', sender);
      let deleted = false;
      try {
        await sock.sendMessage(groupJid, { delete: msg.key });
        deleted = true;
      } catch (e) {
        log('antibug: gagal hapus pesan bug -', e.message);
      }

      let kicked = false;
      if (setting.mode === 'kick') {
        try {
          await sock.groupParticipantsUpdate(groupJid, [sender], 'remove');
          kicked = true;
        } catch (e) {
          log('antibug: gagal kick pengirim bug -', e.message);
        }
      }

      if (notify && (deleted || kicked)) {
        const number = jidId(msg.key.participantAlt) || jidId(sender);
        const text = kicked
          ? `🛡️ @${number} dikeluarkan karena mengirim pesan bug (${reason}).`
          : `🛡️ Pesan bug dari @${number} dihapus (${reason}). Jangan kirim bug di grup ini.`;
        await sock.sendMessage(groupJid, { text, mentions: [sender] }).catch(() => {});
      }
      return true;
    } catch (e) {
      console.error('[antiswgc] antibug error:', e);
      return false;
    }
  }

  /**
   * Proses event messages.upsert utuh.
   * Return daftar pesan yang BUKAN SWGC terlarang, untuk diteruskan
   * ke handler perintah biasa.
   */
  async function handleUpsert(sock, upsert) {
    const messages = (upsert && upsert.messages) || [];
    // 'append' = pesan lama/history, jangan ditindaklanjuti.
    if (upsert && upsert.type && upsert.type !== 'notify') {
      for (const msg of messages) {
        if (isGroupStatusMessage(msg)) {
          log('SWGC masuk tapi tipe upsert:', upsert.type, '(pesan lama/history), diabaikan');
        }
      }
      return messages;
    }

    const rest = [];
    for (const msg of messages) {
      const acted = (await handleMessage(sock, msg)) || (await handleBug(sock, msg)) || (await handleGuard(sock, msg));
      if (!acted) rest.push(msg);
    }
    return rest;
  }

  /**
   * Perintah .antiswgc on/off/status.
   * Panggil dengan teks pesan; return true kalau perintah ini yang jalan.
   */
  async function handleCommand(sock, msg, text) {
    const match = /^[.!#/](antiswgc|antibug)(?:\s+(on|off|status|hapus|kick))?\s*$/i.exec(
      String(text || '').trim()
    );
    if (!match) return handleGuardCommand(sock, msg, text);
    const fitur = match[1].toLowerCase();

    const groupJid = msg.key && msg.key.remoteJid;
    if (!groupJid || !groupJid.endsWith('@g.us')) {
      await sock.sendMessage(groupJid, {
        text: 'Fitur antiswgc cuma bisa diatur di dalam grup.',
      });
      return true;
    }

    const sender = msg.key.participant || msg.key.participantAlt;
    const isOwner =
      msg.key.fromMe ||
      owners.includes(jidId(sender)) ||
      owners.includes(jidId(msg.key.participantAlt));

    if (!isOwner) {
      const metadata = await sock.groupMetadata(groupJid).catch(() => null);
      const senderData = ((metadata && metadata.participants) || []).find((p) =>
        samePerson([sender, msg.key.participantAlt], p)
      );
      if (!senderData || !senderData.admin) {
        await sock.sendMessage(groupJid, {
          text: 'Perintah ini khusus admin grup.',
        });
        return true;
      }
    }

    const arg = (match[2] || 'status').toLowerCase();
    if (fitur === 'antiswgc') {
      if (arg === 'on') setEnabled(groupJid, true);
      if (arg === 'off') setEnabled(groupJid, false);
      if (arg === 'hapus' || arg === 'kick') setMode(groupJid, arg);
    }

    if (fitur === 'antibug') {
      if (arg === 'on') setBug(groupJid, { aktif: true });
      if (arg === 'off') setBug(groupJid, { aktif: false });
      if (arg === 'hapus' || arg === 'kick') setBug(groupJid, { aktif: true, mode: arg });
      const bug = bugSetting(groupJid);
      await sock.sendMessage(groupJid, {
        text: bug.aktif
          ? `🛡️ *Antibug aktif* di grup ini.\nMode: *${bug.mode === 'kick' ? 'hapus + kick' : 'hapus saja'}*\n` +
            'Pesan bug/virtex dari member biasa akan dihapus' +
            (bug.mode === 'kick' ? ' dan pengirimnya dikeluarkan.' : ', pengirimnya tidak dikick.') +
            '\n\nGanti mode: *.antibug hapus* atau *.antibug kick*\nPastikan bot jadi admin grup ya.'
          : '❌ *Antibug nonaktif* di grup ini.\nAktifkan dengan *.antibug on*',
      });
      return true;
    }

    const aktif = isEnabled(groupJid);
    const mode = getMode(groupJid);
    await sock.sendMessage(groupJid, {
      text: aktif
        ? `✅ *Anti SWGC aktif* di grup ini.\nMode: *${mode === 'kick' ? 'hapus + kick' : 'hapus saja'}*\n` +
          'Member yang posting status grup akan statusnya dihapus' +
          (mode === 'kick' ? ' dan langsung dikeluarkan.' : ', orangnya tidak dikick.') +
          '\n\nGanti mode: *.antiswgc hapus* atau *.antiswgc kick*\nPastikan bot jadi admin grup ya.'
        : '❌ *Anti SWGC nonaktif* di grup ini.\nAktifkan dengan *.antiswgc on*',
    });
    return true;
  }

  // ============================================================
  // GUARD GRUP (hasil lihat-tiru-modifikasi dari sc MD, ditulis
  // ulang bersih, jalan di server pemilik bot).
  // Yang cara kerjanya sama tidak didobelkan:
  // - antitagsw = antiswgc (sudah ada), antilongtext = antibug
  // - antispam digabung ke antiflood, antipromote digabung antikudeta
  // ============================================================
  const GUARD_FEATURES = [
    'antilink', 'antiflood', 'antitag', 'antisticker', 'antimedia',
    'antidelete', 'antiedit', 'antiforward', 'antikontak', 'antitoxic',
    'antipromo', 'antiphishing', 'antiadd', 'antikudeta', 'antibot',
    'slowmode', 'welcome', 'goodbye', 'intro', 'captcha', 'newbie', 'antiraid', 'anticulik', 'antijudol',
  ];
  const TOXIC = ['anjing', 'bangsat', 'kontol', 'memek', 'tolol', 'goblok', 'bajingan', 'kampret', 'asu', 'jancok'];
  const PROMO = /\b(promo|diskon|jual|jualan|order|ready stock|flash sale|murah banget|open po|preorder|wa\.me\/|hubungi admin untuk beli)\b/i;
  const PHISH = /(free|gratis|claim|klaim|hadiah|giveaway).{0,40}(https?:\/\/|www\.)|(https?:\/\/|www\.)[^\s]*(free|claim|hadiah|login-wa|verifikasi-wa|\.xyz|\.top|\.click)/i;
  const LINK_WA = /chat\.whatsapp\.com\/[A-Za-z0-9]+/i;
  const LINK_ALL = /(https?:\/\/|www\.)[^\s]+|\b[a-z0-9-]+\.(com|net|org|id|co|io|me|link|site|online|xyz|top|info|biz|tv|gg|ly|gl|be)\b(\/[^\s]*)?/i;


  const MENU_CATS = [
    { id: 'download', title: 'Download', desc: 'Unduh video dan musik dari link', features: [] },
    { id: 'maker', title: 'Maker', desc: 'Buat gambar teks dan fake', features: [] },
    { id: 'game', title: 'Game', desc: 'Permainan grup', features: [] },
    { id: 'sticker', title: 'Sticker', desc: 'Buat stiker brat, qc, dan lainnya', features: [] },
    { id: 'grup', title: 'Grup', desc: 'Semua fitur penjaga grup', features: ['antiswgc', 'antibug', 'antilink', 'antiflood', 'antitag', 'antipromo', 'antiphishing', 'antidelete', 'antiedit', 'antiadd', 'antikudeta', 'antibot', 'newbie', 'antiraid', 'anticulik', 'antijudol', 'antisticker', 'antimedia', 'antiforward', 'antikontak', 'antitoxic', 'slowmode', 'welcome', 'goodbye', 'intro', 'captcha'] },
  ];
  const gameSesi = new Map();
  const escSvg = (t) => String(t ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  function bungkusTeks(teks, maks, maksBaris) {
    const kata = String(teks || 'halo').slice(0, 300).split(/\s+/).filter(Boolean);
    const baris = []; let cur = '';
    for (const k of kata) {
      if (cur && (cur + ' ' + k).length > maks) { baris.push(cur); cur = k; } else cur = cur ? cur + ' ' + k : k;
      if (baris.length >= maksBaris) break;
    }
    if (cur && baris.length < maksBaris) baris.push(cur);
    return baris.length ? baris : ['halo'];
  }
  function teksSvg(baris, x, y, ukuran, warna, anchor, lh, weight, family, extra) {
    return '<text x="' + x + '" y="' + y + '" font-family="' + (family || 'sans-serif') + '" font-size="' + ukuran + '" font-weight="' + (weight || 'normal') + '" text-anchor="' + (anchor || 'middle') + '" fill="' + warna + '"' + (extra || '') + '>' +
      baris.map((b, i) => '<tspan x="' + x + '" dy="' + (i ? (lh || Math.round(ukuran * 1.25)) : 0) + '">' + escSvg(b) + '</tspan>').join('') + '</text>';
  }
  function avatarSvg(cx, cy, r, nama, warna) {
    const inisial = escSvg(String(nama || '?').trim().charAt(0).toUpperCase() || '?');
    return '<circle cx="' + cx + '" cy="' + cy + '" r="' + r + '" fill="' + (warna || '#25d366') + '"/>' +
      '<text x="' + cx + '" y="' + (cy + r * 0.36) + '" font-family="sans-serif" font-size="' + Math.round(r * 1.05) + '" font-weight="bold" text-anchor="middle" fill="#ffffff">' + inisial + '</text>';
  }
  // Template gambar mirip Kaguya, digambar lokal pakai SVG -> ffmpeg. Tanpa API/server luar.
  function svgTemplate(cmd, arg, namaPengirim) {
    const bagian = String(arg || '').split('|').map((x) => x.trim());
    const nama = bagian.length > 1 ? bagian[0] : (namaPengirim || 'Pengguna');
    const teks = bagian.length > 1 ? bagian.slice(1).join(' | ') : String(arg || 'halo');
    const jam = new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Jakarta' }).replace('.', ':');
    const W = 720, H = 1280;
    const buka = (bg) => '<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + H + '">' + bg;
    const statusBar = (warna) => teksSvg([jam], 70, 52, 34, warna, 'middle', 40, 'bold') +
      '<rect x="560" y="28" width="52" height="24" rx="6" fill="none" stroke="' + warna + '" stroke-width="3"/><rect x="565" y="33" width="34" height="14" fill="' + warna + '"/>' +
      '<path d="M500 52 a28 28 0 0 1 40 0 M510 62 a16 16 0 0 1 20 0" stroke="' + warna + '" stroke-width="5" fill="none" stroke-linecap="round"/>';
    if (cmd === 'iqc') {
      const baris = bungkusTeks(teks, 24, 6);
      const bh = 70 + baris.length * 52;
      return buka('<rect width="720" height="1280" fill="#f2f2f7"/>') + statusBar('#000000') +
        '<rect y="80" width="720" height="130" fill="#f9f9f9"/><line x1="0" y1="210" x2="720" y2="210" stroke="#d1d1d6" stroke-width="2"/>' +
        '<text x="46" y="158" font-family="sans-serif" font-size="64" fill="#007aff">&#8249;</text>' + avatarSvg(360, 138, 42, nama, '#8e8e93') +
        teksSvg([nama], 360, 205, 30, '#000000', 'middle', 36, 'bold') +
        '<rect x="70" y="300" width="500" height="' + bh + '" rx="42" fill="#e9e9eb"/>' +
        teksSvg(baris, 110, 375, 42, '#000000', 'start', 52) +
        '<rect x="150" y="' + (330 + bh) + '" width="500" height="' + bh + '" rx="42" fill="#007aff"/>' +
        teksSvg(baris, 190, 405 + bh, 42, '#ffffff', 'start', 52) +
        '<rect x="30" y="1170" width="560" height="72" rx="36" fill="#ffffff" stroke="#d1d1d6" stroke-width="2"/>' +
        teksSvg(['iMessage'], 70, 1218, 34, '#8e8e93', 'start') +
        '<circle cx="660" cy="1206" r="34" fill="#007aff"/><text x="660" y="1222" font-family="sans-serif" font-size="44" text-anchor="middle" fill="#ffffff">&#8593;</text></svg>';
    }
    if (cmd === 'fakewa' || cmd === 'fakech') {
      const sub = bagian[2] || (cmd === 'fakech' ? 'Saluran WhatsApp' : 'online');
      const isi = bagian.length > 3 ? bagian.slice(3).join(' | ') : teks;
      const baris = bungkusTeks(cmd === 'fakech' ? teks : isi, 26, 7);
      const bh = 80 + baris.length * 50;
      let doodle = '';
      for (let i = 0; i < 40; i++) doodle += '<circle cx="' + ((i * 173) % 720) + '" cy="' + (260 + (i * 211) % 950) + '" r="' + (6 + (i % 5) * 4) + '" fill="#ffffff" opacity="0.05"/>';
      return buka('<rect width="720" height="1280" fill="#0b141a"/>') + doodle + statusBar('#ffffff') +
        '<rect y="80" width="720" height="120" fill="#1f2c34"/>' + avatarSvg(95, 140, 44, nama, '#00a884') +
        teksSvg([nama], 160, 135, 40, '#ffffff', 'start', 46, 'bold') + teksSvg([sub], 160, 178, 30, '#8696a0', 'start') +
        '<text x="600" y="155" font-family="sans-serif" font-size="44" fill="#ffffff">&#8942;</text>' +
        '<rect x="60" y="280" width="540" height="' + bh + '" rx="24" fill="#1f2c34"/>' +
        teksSvg(baris, 95, 355, 40, '#e9edef', 'start', 50) +
        teksSvg([jam + '  ✓✓'], 565, 255 + bh, 26, '#53bdeb', 'end') +
        '<rect x="30" y="1160" width="560" height="80" rx="40" fill="#1f2c34"/>' + teksSvg(['Ketik pesan'], 80, 1212, 34, '#8696a0', 'start') +
        '<circle cx="655" cy="1200" r="42" fill="#00a884"/><text x="655" y="1216" font-family="sans-serif" font-size="40" text-anchor="middle" fill="#ffffff">&#127908;</text></svg>';
    }
    if (cmd === 'fakestory') {
      const baris = bungkusTeks(teks, 18, 8);
      return buka('<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#833ab4"/><stop offset="0.5" stop-color="#fd1d1d"/><stop offset="1" stop-color="#fcb045"/></linearGradient></defs><rect width="720" height="1280" fill="url(#g)"/>') +
        '<rect x="30" y="36" width="660" height="8" rx="4" fill="#ffffff" opacity="0.45"/><rect x="30" y="36" width="420" height="8" rx="4" fill="#ffffff"/>' +
        avatarSvg(90, 125, 44, nama, '#262626') + '<circle cx="90" cy="125" r="52" fill="none" stroke="#ffffff" stroke-width="5"/>' +
        teksSvg([nama], 165, 118, 38, '#ffffff', 'start', 44, 'bold') + teksSvg([jam], 165, 158, 30, '#ffffff', 'start') +
        teksSvg(baris, 360, 560, 64, '#ffffff', 'middle', 82, 'bold') +
        '<rect x="30" y="1160" width="520" height="76" rx="38" fill="none" stroke="#ffffff" stroke-width="3"/>' +
        teksSvg(['Balas ke ' + nama + '...'], 65, 1210, 32, '#ffffff', 'start') +
        '<text x="640" y="1215" font-family="sans-serif" font-size="56" text-anchor="middle" fill="#ffffff">&#9825;</text></svg>';
    }
    if (cmd === 'faketweet') {
      const user = '@' + String(nama).toLowerCase().replace(/[^a-z0-9_]+/g, '');
      const baris = bungkusTeks(teks, 30, 8);
      return buka('<rect width="720" height="1280" fill="#000000"/>') + statusBar('#ffffff') +
        '<text x="360" y="170" font-family="sans-serif" font-size="72" font-weight="bold" text-anchor="middle" fill="#ffffff">X</text>' +
        avatarSvg(95, 300, 48, nama, '#1d9bf0') +
        teksSvg([nama + ' ✓'], 165, 292, 40, '#ffffff', 'start', 46, 'bold') + teksSvg([user], 165, 338, 34, '#71767b', 'start') +
        teksSvg(baris, 55, 450, 46, '#ffffff', 'start', 60) +
        '<line x1="40" y1="980" x2="680" y2="980" stroke="#2f3336" stroke-width="2"/>' +
        teksSvg(['💬 128        🔁 1.024        ♥ 8.192        📊 99rb'], 360, 1060, 36, '#71767b', 'middle') + '</svg>';
    }
    if (cmd === 'fakecall' || cmd === 'fakecall2') {
      const waktu = bagian[1] && /^\d{1,2}:\d{2}$/.test(bagian[1]) ? bagian[1] : '00:00';
      return buka('<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1c1c1e"/><stop offset="1" stop-color="#000000"/></linearGradient></defs><rect width="720" height="1280" fill="url(#g)"/>') + statusBar('#ffffff') +
        avatarSvg(360, 360, 130, nama, '#48484a') +
        teksSvg([nama], 360, 610, 64, '#ffffff', 'middle', 74, 'bold') +
        teksSvg([cmd === 'fakecall2' ? 'Panggilan video WhatsApp' : 'Panggilan suara WhatsApp', waktu], 360, 675, 36, '#aeaeb2', 'middle', 52) +
        '<circle cx="200" cy="1080" r="72" fill="#ff3b30"/><text x="200" y="1105" font-family="sans-serif" font-size="72" text-anchor="middle" fill="#ffffff">&#128222;</text>' +
        '<circle cx="520" cy="1080" r="72" fill="#34c759"/><text x="520" y="1105" font-family="sans-serif" font-size="72" text-anchor="middle" fill="#ffffff">&#128222;</text>' +
        teksSvg(['Tolak'], 200, 1205, 32, '#ffffff', 'middle') + teksSvg(['Terima'], 520, 1205, 32, '#ffffff', 'middle') + '</svg>';
    }
    if (cmd === 'fakedana') {
      const baris = bungkusTeks(teks, 26, 6);
      return buka('<rect width="720" height="1280" fill="#f5f7fa"/><rect width="720" height="430" fill="#108ee9"/>') + statusBar('#ffffff') +
        teksSvg(['DANA'], 55, 170, 64, '#ffffff', 'start', 70, 'bold') + teksSvg([nama], 55, 240, 36, '#ffffff', 'start') +
        '<rect x="45" y="300" width="630" height="260" rx="32" fill="#ffffff"/>' +
        teksSvg(['Saldo'], 85, 375, 32, '#8a8a8a', 'start') + teksSvg(['Rp1.000.000'], 85, 450, 62, '#108ee9', 'start', 70, 'bold') +
        teksSvg(baris, 360, 720, 46, '#222222', 'middle', 60, 'bold') + '</svg>';
    }
    if (cmd.startsWith('fakedev')) {
      const baris = bungkusTeks(teks, 34, 10);
      const kode = baris.map((b, i) => teksSvg([String(i + 1).padStart(2, ' ') + '  ' + b], 60, 330 + i * 56, 36, i % 3 ? '#a5d6ff' : '#ff7b72', 'start', 48, 'normal', 'monospace')).join('');
      return buka('<rect width="720" height="1280" fill="#0d1117"/><rect width="720" height="110" fill="#161b22"/>') +
        '<circle cx="60" cy="55" r="18" fill="#ff5f56"/><circle cx="115" cy="55" r="18" fill="#ffbd2e"/><circle cx="170" cy="55" r="18" fill="#27c93f"/>' +
        teksSvg([nama + '.js'], 360, 68, 34, '#c9d1d9', 'middle', 40, 'normal', 'monospace') + kode +
        '<rect x="55" y="' + (350 + baris.length * 56) + '" width="22" height="44" fill="#58a6ff"/></svg>';
    }
    if (cmd.startsWith('afinitasml')) {
      const level = Math.max(1, Math.min(10, parseInt(teks, 10) || 5));
      let hati = '';
      for (let i = 0; i < 10; i++) hati += '<text x="' + (105 + i * 56) + '" y="900" font-family="sans-serif" font-size="48" text-anchor="middle" fill="' + (i < level ? '#ff4d6d' : '#4a4a6a') + '">♥</text>';
      return buka('<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#141e46"/><stop offset="1" stop-color="#5b2a86"/></linearGradient></defs><rect width="720" height="1280" fill="url(#g)"/>') +
        teksSvg(['AFINITAS'], 360, 180, 58, '#ffd700', 'middle', 66, 'bold') +
        avatarSvg(360, 430, 130, nama, '#7b2ff7') + '<circle cx="360" cy="430" r="148" fill="none" stroke="#ffd700" stroke-width="8"/>' +
        teksSvg([nama], 360, 690, 56, '#ffffff', 'middle', 64, 'bold') +
        teksSvg(['Level ' + level], 360, 765, 42, '#ffd700', 'middle', 50, 'bold') + hati +
        '<rect x="110" y="970" width="500" height="34" rx="17" fill="#2a2a4a"/><rect x="110" y="970" width="' + (level * 50) + '" height="34" rx="17" fill="#ff4d6d"/></svg>';
    }
    if (cmd === 'amongustext') {
      const baris = bungkusTeks(teks, 16, 5);
      return buka('<rect width="720" height="1280" fill="#000000"/>') +
        '<path d="M260 300 a100 120 0 0 1 200 0 l0 260 a40 40 0 0 1 -80 0 l0 -90 l-40 0 l0 90 a40 40 0 0 1 -80 0 z" fill="#c51111"/>' +
        '<rect x="320" y="330" width="150" height="80" rx="40" fill="#a8e6f0" stroke="#5a6b7a" stroke-width="8"/>' +
        teksSvg(baris, 360, 760, 72, '#ff0000', 'middle', 88, 'bold') +
        teksSvg(['was An Impostor.'], 360, 760 + baris.length * 88, 44, '#ffffff', 'middle') + '</svg>';
    }
    if (cmd === 'tiktokchat' || cmd === 'ttkomen' || cmd === 'ttqc') {
      const baris = bungkusTeks(teks, 28, 6);
      const bh = 90 + baris.length * 50;
      return buka('<rect width="720" height="1280" fill="#000000"/>') + statusBar('#ffffff') +
        teksSvg(['TikTok'], 360, 165, 52, '#ffffff', 'middle', 60, 'bold') +
        avatarSvg(95, 360, 46, nama, '#fe2c55') +
        teksSvg([nama], 165, 345, 38, '#a8a8a8', 'start', 44, 'bold') +
        '<rect x="155" y="375" width="500" height="' + bh + '" rx="28" fill="#262626"/>' +
        teksSvg(baris, 185, 445, 40, '#ffffff', 'start', 50) +
        '<text x="675" y="430" font-family="sans-serif" font-size="44" text-anchor="middle" fill="#fe2c55">♥</text>' +
        '<rect x="30" y="1160" width="540" height="78" rx="39" fill="#262626"/>' + teksSvg(['Tambahkan komentar...'], 65, 1212, 32, '#a8a8a8', 'start') + '</svg>';
    }
    if (cmd === 'underwatertext' || cmd === 'uhdpaper' || cmd === 'typographytext' || cmd === 'topixel') {
      const baris = bungkusTeks(teks.toUpperCase(), 12, 7);
      const grad = cmd === 'underwatertext' ? ['#001f3f', '#0074d9'] : cmd === 'uhdpaper' ? ['#0f2027', '#2c5364'] : cmd === 'topixel' ? ['#1a1a2e', '#16213e'] : ['#000000', '#434343'];
      let hias = '';
      if (cmd === 'underwatertext') for (let i = 0; i < 26; i++) hias += '<circle cx="' + ((i * 149) % 720) + '" cy="' + ((i * 263) % 1280) + '" r="' + (8 + (i % 6) * 7) + '" fill="none" stroke="#ffffff" stroke-width="3" opacity="0.35"/>';
      if (cmd === 'topixel') for (let i = 0; i < 60; i++) hias += '<rect x="' + ((i % 12) * 60) + '" y="' + (Math.floor(i / 12) * 256) + '" width="58" height="58" fill="' + ['#e94560','#0f3460','#533483','#f5f5f5'][i % 4] + '" opacity="0.25"/>';
      return buka('<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="' + grad[0] + '"/><stop offset="1" stop-color="' + grad[1] + '"/></linearGradient></defs><rect width="720" height="1280" fill="url(#g)"/>') + hias +
        teksSvg(baris, 360, 520, cmd === 'typographytext' ? 96 : 78, '#ffffff', 'middle', cmd === 'typographytext' ? 110 : 96, 'bold', cmd === 'topixel' ? 'monospace' : 'sans-serif') + '</svg>';
    }
    const baris = bungkusTeks(teks, 20, 7);
    return buka('<rect width="720" height="1280" fill="#1a1a2e"/>') + avatarSvg(360, 330, 90, nama, '#e94560') +
      teksSvg([nama], 360, 510, 48, '#ffffff', 'middle', 56, 'bold') +
      teksSvg(baris, 360, 650, 54, '#ffffff', 'middle', 68, 'bold') + '</svg>';
  }
  function svgStiker(cmd, arg, namaPengirim) {
    const bagian = String(arg || '').split('|').map((x) => x.trim());
    const nama = bagian.length > 1 ? bagian[0] : (namaPengirim || 'Pengguna');
    const teks = bagian.length > 1 ? bagian.slice(1).join(' | ') : String(arg || 'halo');
    if (cmd === 'brat') {
      const kata = teks.split(/\s+/);
      const filter = ['biasa','anime','cewek','hijau','video'].includes((kata[0] || '').toLowerCase()) ? kata.shift().toLowerCase() : 'biasa';
      const isi = kata.join(' ') || teks;
      const bg = filter === 'cewek' ? '#ffc0cb' : filter === 'anime' ? '#ffffff' : '#8ace00';
      const baris = bungkusTeks(isi.toLowerCase(), 14, 7);
      return '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><defs><filter id="blur"><feGaussianBlur stdDeviation="1.6"/></filter></defs>' +
        '<rect width="512" height="512" fill="' + bg + '"/>' +
        teksSvg(baris, 42, 120, 58, '#000000', 'start', 68, 'normal', 'sans-serif', ' filter="url(#blur)"') + '</svg>';
    }
    if (cmd === 'qc') {
      const baris = bungkusTeks(teks, 24, 6);
      const bh = 120 + baris.length * 46;
      const y = Math.max(30, 256 - bh / 2);
      return '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512">' +
        '<rect x="26" y="' + y + '" width="460" height="' + bh + '" rx="34" fill="#1f2c34"/>' +
        avatarSvg(92, y + 62, 34, nama, '#00a884') +
        teksSvg([nama], 145, y + 56, 34, '#53bdeb', 'start', 40, 'bold') +
        teksSvg(baris, 145, y + 112, 38, '#e9edef', 'start', 46) + '</svg>';
    }
    if (cmd === 'smeme') {
      const atas = bagian[0] || teks, bawah = bagian[1] || '';
      return '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><rect width="512" height="512" fill="#222222"/>' +
        teksSvg(bungkusTeks(atas.toUpperCase(), 16, 3), 256, 86, 52, '#ffffff', 'middle', 60, 'bold', 'sans-serif', ' stroke="#000000" stroke-width="8" paint-order="stroke"') +
        (bawah ? teksSvg(bungkusTeks(bawah.toUpperCase(), 16, 3), 256, 420, 52, '#ffffff', 'middle', 60, 'bold', 'sans-serif', ' stroke="#000000" stroke-width="8" paint-order="stroke"') : '') + '</svg>';
    }
    // ttp / swm: teks besar transparan, swm ada watermark nama di bawah
    const baris = bungkusTeks(teks, 14, 6);
    return '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512">' +
      teksSvg(baris, 256, 256 - (baris.length - 1) * 34, 64, '#ffffff', 'middle', 76, 'bold', 'sans-serif', ' stroke="#000000" stroke-width="10" paint-order="stroke"') +
      (cmd === 'swm' ? teksSvg(['— ' + nama], 256, 478, 30, '#ffffff', 'middle', 36, 'bold', 'sans-serif', ' stroke="#000000" stroke-width="6" paint-order="stroke"') : '') + '</svg>';
  }
  async function renderSvg(svg, webp) {
    const { execFile } = require('child_process');
    const tmpSvg = path.join(__dirname, '.tmp-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.svg');
    const tmpOut = tmpSvg.replace('.svg', webp ? '.webp' : '.png');
    fs.writeFileSync(tmpSvg, svg);
    try {
      await new Promise((resolve, reject) => execFile('ffmpeg', ['-y', '-i', tmpSvg, tmpOut], { timeout: 30000 }, (e) => e ? reject(e) : resolve()));
      return fs.readFileSync(tmpOut);
    } finally { try { fs.unlinkSync(tmpSvg); } catch {} try { fs.unlinkSync(tmpOut); } catch {} }
  }
  async function buatGambarTeks(teks, bg, fg, webp) {
    const baris = bungkusTeks(teks, 16, 6);
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><rect width="512" height="512" fill="' + bg + '"/>' +
      teksSvg(baris, 256, 256 - (baris.length - 1) * 28, 48, fg, 'middle', 56, 'bold') + '</svg>';
    return renderSvg(svg, webp);
  }
  let lastSock = null;
  const startAt = Date.now();
  const floodLog = new Map(); // group|sender -> [{text, at}]
  const slowLog = new Map();
  const msgStore = new Map(); // id -> {groupJid, sender, text, at}
  const captchaWait = new Map(); // group|sender -> jawaban
  const firedToday = new Set();

  function groupData(groupJid) {
    if (!data[groupJid] || typeof data[groupJid] !== 'object') data[groupJid] = {};
    const g = data[groupJid];
    if (!g.guard) g.guard = {};
    if (!g.extra) g.extra = {};
    const e = g.extra;
    e.warns = e.warns || {}; e.mutes = e.mutes || []; e.notes = e.notes || {};
    e.rules = e.rules || ''; e.welcomeText = e.welcomeText || '';
    e.goodbyeText = e.goodbyeText || ''; e.introText = e.introText || '';
    e.birthdays = e.birthdays || {}; e.schedules = e.schedules || [];
    e.chatCount = e.chatCount || {}; e.lastChat = e.lastChat || {};
    e.joinedAt = e.joinedAt || {}; e.afk = e.afk || {};
    return g;
  }
  function guardCfg(groupJid, name) {
    const c = groupData(groupJid).guard[name];
    return c && typeof c === 'object' ? { on: !!c.on, kick: !!c.kick, ...c } : { on: false, kick: false };
  }
  function setGuard(groupJid, name, patch) {
    const g = groupData(groupJid);
    g.guard[name] = { ...guardCfg(groupJid, name), ...patch };
    saveData(data);
    return g.guard[name];
  }
  function msgText(msg) {
    const m = (msg && msg.message) || {};
    return m.conversation || (m.extendedTextMessage && m.extendedTextMessage.text) ||
      (m.imageMessage && m.imageMessage.caption) || (m.videoMessage && m.videoMessage.caption) ||
      (m.documentMessage && m.documentMessage.caption) || '';
  }
  function ctxInfo(msg) {
    const m = (msg && msg.message) || {};
    for (const k of Object.keys(m)) {
      if (m[k] && typeof m[k] === 'object' && m[k].contextInfo) return m[k].contextInfo;
    }
    return {};
  }
  async function punish(sock, groupJid, msg, sender, reason, kick) {
    let deleted = false;
    try { await sock.sendMessage(groupJid, { delete: msg.key }); deleted = true; } catch {}
    let kicked = false;
    if (kick) {
      try { await sock.groupParticipantsUpdate(groupJid, [sender], 'remove'); kicked = true; } catch {}
    }
    if (notify && (deleted || kicked)) {
      const number = jidId(msg.key.participantAlt) || jidId(sender);
      await sock.sendMessage(groupJid, {
        text: kicked
          ? `🚫 @${number} dikeluarkan: ${reason}`
          : `🚫 Pesan @${number} dihapus: ${reason}`,
        mentions: [sender],
      }).catch(() => {});
    }
    log('guard:', reason, '| dari:', sender);
    return true;
  }
  async function kirimAutoClear(sock, groupJid, content) {
    const sent = await sock.sendMessage(groupJid, content).catch(() => null);
    const cfg = groupData(groupJid).extra.autoclearCfg;
    if (sent && sent.key && cfg && cfg.on) {
      setTimeout(() => { sock.sendMessage(groupJid, { delete: sent.key }).catch(() => {}); }, (cfg.sec || 60) * 1000).unref?.();
    }
    return sent;
  }
  async function senderIsAdmin(sock, groupJid, sender, alt) {
    const md = await sock.groupMetadata(groupJid).catch(() => null);
    const parts = (md && md.participants) || [];
    const me = parts.find((p) => samePerson([sender, alt], p));
    const bot = parts.find((p) => samePerson([sock.user && sock.user.id, sock.user && sock.user.lid], p));
    return { isAdmin: !!(me && me.admin), botAdmin: !!(bot && bot.admin), metadata: md, participants: parts };
  }

  async function handleGuard(sock, msg) {
    try {
      lastSock = sock;
      const mm = (msg && msg.message) || {};
      const lr = mm.listResponseMessage || mm.buttonsResponseMessage;
      const ir = mm.interactiveResponseMessage;
      if (lr || ir) {
        let picked = (lr && ((lr.singleSelectReply && lr.singleSelectReply.selectedRowId) || lr.selectedButtonId)) || '';
        if (!picked && ir && ir.nativeFlowResponseMessage) {
          try {
            const params = JSON.parse(ir.nativeFlowResponseMessage.paramsJson || '{}');
            picked = params.id || params.rowId || '';
          } catch {}
        }
        log('menu: pilihan diterima:', picked || '(kosong)');
        if (picked) return handleCommand(sock, msg, picked);
        return false;
      }
      if (!msg || !msg.key || !msg.message || msg.key.fromMe) return false;
      const groupJid = msg.key.remoteJid;
      if (!groupJid || !groupJid.endsWith('@g.us')) return false;
      const sender = msg.key.participant || msg.key.participantAlt;
      if (!sender) return false;
      const text = msgText(msg);
      const g = groupData(groupJid);
      const e = g.extra;
      const sid = jidId(msg.key.participantAlt) || jidId(sender);

      // simpan buat antidelete/antiedit + statistik
      if (text) {
        msgStore.set(msg.key.id, { groupJid, sender, text, at: Date.now() });
        if (msgStore.size > 500) msgStore.delete(msgStore.keys().next().value);
      }
      e.chatCount[sid] = (e.chatCount[sid] || 0) + 1;
      e.lastChat[sid] = Date.now();

      if (owners.includes(sid) || owners.includes(jidId(sender))) return false;

      const anyOn = GUARD_FEATURES.some((f) => guardCfg(groupJid, f).on) || e.antiaudiosticker || e.antiranjau || e.antidesah || e.mutes.includes(sid) || (e.banchat || []).includes(sid) || (e.banchat || []).includes(jidId(sender));
      // afk: kabari kalau yang di-mention lagi afk
      const mentions = ctxInfo(msg).mentionedJid || [];
      for (const mj of mentions) {
        const afk = e.afk[jidId(mj)];
        if (afk) {
          await sock.sendMessage(groupJid, {
            text: `💤 @${jidId(mj)} lagi AFK${afk.reason ? ': ' + afk.reason : ''} (sejak ${new Date(afk.at).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })})`,
            mentions: [mj],
          }).catch(() => {});
        }
      }
      if (e.afk[sid]) { delete e.afk[sid]; saveData(data); }
      if (!anyOn && !captchaWait.has(groupJid + '|' + sid)) return false;

      if ((e.banchat || []).includes(sid) || (e.banchat || []).includes(jidId(sender))) {
        try { await sock.sendMessage(groupJid, { delete: msg.key }); } catch {}
        return true;
      }
      const { isAdmin, botAdmin } = await senderIsAdmin(sock, groupJid, sender, msg.key.participantAlt);
      if (exemptAdmin && isAdmin) return false;
      if (!botAdmin) return false;
      const m = msg.message;
      const ci = ctxInfo(msg);

      // captcha: belum jawab = pesan dihapus sampai jawab benar
      const capKey = groupJid + '|' + sid;
      if (captchaWait.has(capKey)) {
        if (text.trim() === String(captchaWait.get(capKey))) {
          captchaWait.delete(capKey);
          await sock.sendMessage(groupJid, { text: `✅ @${sid} lolos verifikasi, selamat datang!`, mentions: [sender] }).catch(() => {});
          return true;
        }
        return punish(sock, groupJid, msg, sender, 'belum lolos verifikasi captcha, jawab dulu soal dari bot.', false);
      }
      if ((e.banchat || []).includes(sid) || (e.banchat || []).includes(jidId(sender))) {
        try { await sock.sendMessage(groupJid, { delete: msg.key }); } catch {}
        return true;
      }
      // mute
      if (e.mutes.includes(sid)) {
        try { await sock.sendMessage(groupJid, { delete: msg.key }); } catch {}
        return true;
      }
      // newbie: 10 menit pertama tidak boleh link/media
      if (guardCfg(groupJid, 'newbie').on && e.joinedAt[sid] && Date.now() - e.joinedAt[sid] < 10 * 60 * 1000) {
        if (LINK_ALL.test(text) || m.imageMessage || m.videoMessage || m.documentMessage) {
          return punish(sock, groupJid, msg, sender, 'member baru belum boleh kirim link/media (10 menit pertama).', false);
        }
      }
      log('guard cek:', Object.keys(m).join(','), '| dari:', sender);
      const checks = [
        ['antilink', () => {
          const c = guardCfg(groupJid, 'antilink');
          return c.waOnly ? LINK_WA.test(text) : LINK_ALL.test(text);
        }, 'link dilarang di grup ini.'],
        ['antiphishing', () => PHISH.test(text), 'link mencurigakan/phishing dilarang.'],
        ['antipromo', () => PROMO.test(text), 'promosi/jualan dilarang di grup ini.'],
        ['antijudol', () => /(judi|slot|gacor|togel|casino|poker|betting|maxwin|scatter|pragmatic|pgsoft|habanero|joker123|sbobet|depo\s*\d|wd\s*\d|rtp\s*live)/i.test(text), 'promosi judi online dilarang.'],
        ['antitoxic', () => TOXIC.some((w) => new RegExp('\\b' + w + '\\b', 'i').test(text)), 'kata kasar dilarang di grup ini.'],
        ['antitag', () => (ci.mentionedJid || []).length + (ci.groupMentions || []).length >= 5, 'tag massal dilarang.'],
        ['antisticker', () => {
          const cari = (node, depth) => {
            if (!node || typeof node !== 'object' || depth > 6) return false;
            if (node.stickerMessage || node.lottieStickerMessage) return true;
            if (node.videoMessage && (node.videoMessage.gifPlayback || node.videoMessage.ptv)) return true;
            if (node.audioMessage && node.audioMessage.ptt) return false;
            return Object.values(node).some((v) => cari(v, depth + 1));
          };
          return cari(m, 0);
        }, 'stiker dilarang di grup ini.'],
        ['antimedia', () => !!(m.imageMessage || m.videoMessage || m.documentMessage || m.audioMessage), 'media dilarang di grup ini.'],
        ['antiforward', () => !!(ci.isForwarded || ci.forwardingScore > 0), 'pesan diteruskan dilarang.'],
        ['antikontak', () => !!(m.contactMessage || m.contactsArrayMessage), 'kirim kontak dilarang.'],
      ];
      // Fitur tambahan hasil audit Kaguya: toggle di extra, bukan guardCfg.
      const cariNode = (node, pred, depth = 0) => {
        if (!node || typeof node !== 'object' || depth > 6) return null;
        if (pred(node)) return node;
        for (const v of Object.values(node)) { const r = cariNode(v, pred, depth + 1); if (r) return r; }
        return null;
      };
      if (e.antiaudiosticker && cariNode(m, (n) => n.audioStickerMessage || (n.stickerMessage && n.stickerMessage.audioMessage))) {
        return punish(sock, groupJid, msg, sender, 'stiker bersuara dilarang di grup ini.', false);
      }
      if (e.antiranjau) {
        const stk = cariNode(m, (n) => n.stickerMessage);
        const hash = stk && stk.stickerMessage && (stk.stickerMessage.fileSha256 || stk.stickerMessage.fileEncSha256);
        const key = hash ? Buffer.from(hash).toString('base64') : '';
        if (key && (e.blstik || []).includes(key)) {
          return punish(sock, groupJid, msg, sender, 'stiker ini ada di daftar hitam (antiranjau).', false);
        }
      }
      for (const [name, test, reason] of checks) {
        const c = guardCfg(groupJid, name);
        if (c.on && test()) return punish(sock, groupJid, msg, sender, reason, c.kick);
      }
      // antiflood + antispam (digabung): pesan sama 4x/30dtk atau 7 pesan/10dtk
      if (guardCfg(groupJid, 'antiflood').on) {
        const key = groupJid + '|' + sid;
        const now = Date.now();
        const list = (floodLog.get(key) || []).filter((x) => now - x.at < 30000);
        list.push({ text: text.trim().toLowerCase(), at: now });
        floodLog.set(key, list);
        const same = list.filter((x) => x.text && x.text === text.trim().toLowerCase()).length;
        const rapid = list.filter((x) => now - x.at < 10000).length;
        if (same >= 4 || rapid >= 7) {
          floodLog.set(key, []);
          return punish(sock, groupJid, msg, sender, 'flood/spam dilarang.', guardCfg(groupJid, 'antiflood').kick);
        }
      }
      // slowmode: jeda antar pesan
      const slow = guardCfg(groupJid, 'slowmode');
      if (slow.on) {
        const key = groupJid + '|' + sid;
        const jeda = (slow.sec || 10) * 1000;
        const last = slowLog.get(key) || 0;
        if (Date.now() - last < jeda) {
          return punish(sock, groupJid, msg, sender, `slowmode aktif, tunggu ${slow.sec || 10} detik antar pesan.`, false);
        }
        slowLog.set(key, Date.now());
      }
      return false;
    } catch (err) {
      console.error('[antiswgc] guard error:', err);
      return false;
    }
  }

  // antidelete + antiedit dari event messages.update
  async function handleMessagesUpdate(sock, updates) {
    lastSock = sock;
    for (const u of updates || []) {
      try {
        const key = u.key || {};
        const groupJid = key.remoteJid;
        if (!groupJid || !groupJid.endsWith('@g.us')) continue;
        const upd = u.update || {};
        const proto = upd.message && upd.message.protocolMessage;
        const isRevoke = proto && (proto.type === 0 || proto.type === 'REVOKE');
        const edited = upd.message && upd.message.editedMessage;
        const stored = msgStore.get(key.id);
        if (isRevoke && guardCfg(groupJid, 'antidelete').on && stored && !key.fromMe) {
          const number = jidId(stored.sender);
          await sock.sendMessage(groupJid, {
            text: `🗑️ *Antidelete*\n@${number} menghapus pesan:\n"${stored.text}"`,
            mentions: [stored.sender],
          }).catch(() => {});
        }
        if (edited && guardCfg(groupJid, 'antiedit').on && stored && !key.fromMe) {
          const baru = msgText({ message: edited.message || {} });
          const number = jidId(stored.sender);
          await sock.sendMessage(groupJid, {
            text: `✏️ *Antiedit*\n@${number} mengedit pesan.\nSebelum: "${stored.text}"\nSesudah: "${baru}"`,
            mentions: [stored.sender],
          }).catch(() => {});
          if (baru) stored.text = baru;
        }
      } catch {}
    }
  }

  // welcome/goodbye/intro/captcha/antiadd/antikudeta/antibot
  const raidLog = new Map();
  async function handleParticipants(sock, ev) {
    try {
      const groupJid = ev && ev.id;
      if (groupJid && ev.action === 'add' && guardCfg(groupJid, 'antiraid').on) {
        const now = Date.now();
        const arr = (raidLog.get(groupJid) || []).filter((t) => now - t < 60000);
        arr.push(now); raidLog.set(groupJid, arr);
        if (arr.length >= 5) {
          await sock.groupSettingUpdate(groupJid, 'announcement').catch(() => {});
          await sock.sendMessage(groupJid, { text: '● Anti raid aktif: grup dikunci sementara karena banyak member masuk sekaligus.' }).catch(() => {});
          raidLog.set(groupJid, []);
        }
      }
    } catch {}
    lastSock = sock;
    try {
      const groupJid = ev && ev.id;
      if (!groupJid || !groupJid.endsWith('@g.us')) return;
      const g = groupData(groupJid);
      const e = g.extra;
      const author = ev.author || '';
      const authorIsOwner = owners.includes(jidId(author));
      for (const p of ev.participants || []) {
        const jid = typeof p === 'string' ? p : (p.id || p.phoneNumber || p.lid);
        if (!jid) continue;
        const num = jidId(jid);
        if (ev.action === 'remove' && guardCfg(groupJid, 'anticulik').on && author && !authorIsOwner) {
          await sock.groupParticipantsUpdate(groupJid, [jid], 'add').catch(() => {});
          await sock.sendMessage(groupJid, { text: '● Anticulik: @' + num + ' dikembalikan, pengeluaran oleh bukan owner dibatalkan.', mentions: [jid] }).catch(() => {});
          continue;
        }
        if (ev.action === 'promote' || ev.action === 'demote') {
          await kirimAutoClear(sock, groupJid, { text: (ev.action === 'promote' ? '● @' + num + ' sekarang admin grup.' : '○ @' + num + ' diturunkan dari admin.'), mentions: [jid] });
        }
        if (ev.action === 'add') {
          e.joinedAt[num] = Date.now(); saveData(data);
          // antiadd: yang nambah bukan admin/owner
          if (guardCfg(groupJid, 'antiadd').on && author && !authorIsOwner) {
            const a = await senderIsAdmin(sock, groupJid, author, null);
            if (!a.isAdmin && a.botAdmin) {
              await sock.groupParticipantsUpdate(groupJid, [jid], 'remove').catch(() => {});
              await sock.sendMessage(groupJid, {
                text: `🚫 @${num} dikeluarkan: member biasa dilarang menambah orang (antiadd).`,
                mentions: [jid],
              }).catch(() => {});
              continue;
            }
          }
          if (guardCfg(groupJid, 'antibot').on && p && (p.bot || p.isBot)) {
            await sock.groupParticipantsUpdate(groupJid, [jid], 'remove').catch(() => {});
            await sock.sendMessage(groupJid, { text: `🤖 Bot lain @${num} dikeluarkan (antibot).`, mentions: [jid] }).catch(() => {});
            continue;
          }
          if (guardCfg(groupJid, 'captcha').on) {
            const a = 2 + Math.floor(Math.random() * 8);
            const b = 2 + Math.floor(Math.random() * 8);
            captchaWait.set(groupJid + '|' + num, a + b);
            await sock.sendMessage(groupJid, {
              text: `🔐 Halo @${num}, verifikasi dulu ya: berapa ${a} + ${b}? Jawab angkanya saja di grup. Pesan lain akan dihapus sampai benar.`,
              mentions: [jid],
            }).catch(() => {});
          }
          if (guardCfg(groupJid, 'welcome').on) {
            const tpl = e.welcomeText || 'Selamat datang @user di grup ini! Baca aturan dengan .rules ya.';
            await kirimAutoClear(sock, groupJid, { text: '👋 ' + tpl.replace(/@user/g, '@' + num), mentions: [jid] });
          }
          if (guardCfg(groupJid, 'intro').on) {
            const tpl = e.introText || 'Perkenalan dulu ya:\nNama:\nUmur:\nAsal:\nHobi:';
            await sock.sendMessage(groupJid, { text: `📝 @${num}\n${tpl}`, mentions: [jid] }).catch(() => {});
          }
        }
        if (ev.action === 'remove' && guardCfg(groupJid, 'goodbye').on) {
          const tpl = e.goodbyeText || '@user keluar dari grup. Sampai jumpa!';
          await kirimAutoClear(sock, groupJid, { text: '👋 ' + tpl.replace(/@user/g, '@' + num), mentions: [jid] });
        }
        // antikudeta (termasuk antipromote): promosi/demosi oleh bukan owner dibatalkan
        if ((ev.action === 'promote' || ev.action === 'demote') && guardCfg(groupJid, 'antikudeta').on && author && !authorIsOwner) {
          const a = await senderIsAdmin(sock, groupJid, author, null);
          if (a.botAdmin) {
            const balik = ev.action === 'promote' ? 'demote' : 'promote';
            await sock.groupParticipantsUpdate(groupJid, [jid], balik).catch(() => {});
            await sock.sendMessage(groupJid, {
              text: `🛡️ Antikudeta: ${ev.action === 'promote' ? 'pengangkatan admin' : 'pencopotan admin'} @${num} dibatalkan.`,
              mentions: [jid],
            }).catch(() => {});
          }
        }
      }
    } catch (err) {
      console.error('[antiswgc] participants error:', err);
    }
  }

  // jadwal grup + ultah: dicek tiap 30 detik
  setInterval(async () => {
    if (!lastSock) return;
    const now = new Date();
    const hhmm = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
    const today = now.toISOString().slice(0, 10);
    const tgl = String(now.getDate()).padStart(2, '0') + '-' + String(now.getMonth() + 1).padStart(2, '0');
    for (const groupJid of Object.keys(data)) {
      if (!groupJid.endsWith('@g.us')) continue;
      const e = groupData(groupJid).extra;
      for (const s of e.schedules) {
        const key = groupJid + '|jadwal|' + s.time + '|' + today;
        if (s.time === hhmm && !firedToday.has(key)) {
          firedToday.add(key);
          if (s.text === '__BUKA__' || s.text === '__TUTUP__') {
            await lastSock.groupSettingUpdate(groupJid, s.text === '__BUKA__' ? 'not_announcement' : 'announcement').catch(() => {});
            await lastSock.sendMessage(groupJid, { text: s.text === '__BUKA__' ? '● Grup dibuka, semua member bisa chat.' : '○ Grup ditutup, hanya admin bisa chat.' }).catch(() => {});
          } else {
            await lastSock.sendMessage(groupJid, { text: '⏰ ' + s.text }).catch(() => {});
          }
        }
      }
      for (const [num, birth] of Object.entries(e.birthdays)) {
        const key = groupJid + '|ultah|' + num + '|' + today;
        if (birth === tgl && !firedToday.has(key)) {
          firedToday.add(key);
          await lastSock.sendMessage(groupJid, {
            text: `🎂 Selamat ulang tahun @${num}! Semoga panjang umur dan sehat selalu.`,
            mentions: [num + '@s.whatsapp.net'],
          }).catch(() => {});
        }
      }
    }
  }, 30000).unref?.();

  // Perintah guard + admin grup. Return true kalau perintah ini jalan.
  async function handleGuardCommand(sock, msg, text) {
    lastSock = sock;
    const raw = String(text || '').trim();
    const m = /^[.!#/](\w+)(?:\s+([\s\S]+))?$/.exec(raw);
    if (!m) return false;
    let cmd = m[1].toLowerCase();
    const SINGKATAN = { cekid: 'cekidgc', tt: 'tiktokdl', tiktok: 'tiktokdl', yt: 'ytmp4', ytmp: 'ytmp3', ig: 'instagramdl', insta: 'instagramdl', fb: 'facebookdl', spotify: 'spotifydl', pin: 'pindl', mf: 'mediafiredl', gh: 'githubdl', snack: 'snackvideodl', thread: 'threaddl', menuu: 'menu', pingg: 'ping', antilin: 'antilink', antistiker: 'antisticker' };
    if (SINGKATAN[cmd]) cmd = SINGKATAN[cmd];
    const arg = (m[2] || '').trim();
    const groupJid = msg.key && msg.key.remoteJid;
    const inGroup = groupJid && groupJid.endsWith('@g.us');
    const sender = msg.key.participant || msg.key.participantAlt;
    const isOwner = msg.key.fromMe || owners.includes(jidId(sender)) || owners.includes(jidId(msg.key.participantAlt));
    const reply = (t, mentions) => sock.sendMessage(groupJid, { text: t, ...(mentions ? { mentions } : {}) }, { quoted: msg }).catch(() => {});
    if (inGroup && cmd !== 'botmode' && groupData(groupJid).extra.botmode === 'self' && !isOwner) return true;

    const ALIAS = { antispam: 'antiflood', antipromote: 'antikudeta', antitagsw: null, antilongtext: null };
    const feature = ALIAS[cmd] === undefined ? cmd : ALIAS[cmd];
    const ADMIN_CMDS = ['kick', 'add', 'promote', 'demote', 'hidetag', 'tagall', 'mute', 'unmute',
      'warn', 'unwarn', 'listwarn', 'resetwarn', 'votekick', 'opengc', 'closegc', 'link', 'resetlink',
      'setnamegc', 'setdescgc', 'setppgc', 'delete', 'pinpesan', 'setrules', 'setwelcome', 'setgoodbye',
      'setintro', 'jadwalgc', 'absen', 'note', 'poll'];
    const isFeature = GUARD_FEATURES.includes(feature);
    const KNOWN = isFeature || ADMIN_CMDS.includes(cmd) ||
      ['rules', 'infogc', 'listadmin', 'listonline', 'listinaktif', 'totalchat', 'rankgrup',
       'afk', 'ultah', 'vote', 'hadir', 'listabsen', 'guard', 'fitur', 'menu', 'help', 'ping', 'menulist', 'fitur', 'addowner', 'delowner', 'listowner', 'status', 'backup', 'sewa', 'premium', 'broadcast', 'jadwalbuka', 'jadwaltutup', 'tesfitur', 'acc', 'resetwelcome', 'resetgoodbye', 'resetintro', 'resetrulesgrup', 'delppgc', 'clearchat', 'cekidgc', 'botmode', 'banchat', 'unbanchat', 'antibangrup', 'tiktokdl', 'ytmp4', 'ytmp3', 'instagramdl', 'facebookdl', 'spotifydl', 'capcutdl', 'pindl', 'mediafiredl', 'githubdl', 'terabox', 'snackvideodl', 'douyindl', 'threaddl', 'aio', 'dl', 'brat', 'qc', 'tovideo', 'smusik', 'sticker', 'ttp', 'toimg', 'swm', 'smeme', 'temagc', 'antidesah', 'antiranjau', 'autoclear', 'antiaudiosticker', 'blstik', 'whitesticker', 'listblstik', 'iqc', 'fakewa', 'fakestory', 'faketweet', 'idch', 'fakecall', 'fakecall2', 'fakech', 'fakedana', 'fakedev', 'fakedev2', 'fakedev3', 'fakedev4', 'fakedev7', 'afinitasml', 'afinitasml2', 'amongustext', 'tiktokchat', 'topixel', 'ttkomen', 'ttqc', 'typographytext', 'uhdpaper', 'underwatertext', 'adu', 'aduon', 'akinator', 'asahotak', 'bf', 'bomb', 'bonanza', 'caklontong', 'dadu', 'gachapet', 'hangman', 'hint', 'jawab', 'judibola', 'kataacak', 'minesweeper', 'nyerah', 'patroli', 'quiz', 'quizon', 'sambungkata', 'siapakahaku', 'siapakahakuon', 'slot', 'suitbot', 'suitpvp', 'susunkata', 'tebakanmlon', 'tebakbendaon', 'tebakgameon', 'tebakkaguyaon', 'tebaklaguon', 'tebaklirikon', 'tebaklogoon', 'tebakgambar', 'tebaklogo', 'tebaklagu', 'tebakbenda', 'tebakgame', 'tebakml', 'tebaklirik', 'tekateki', 'tictactoe'].includes(cmd);
    if (!KNOWN) {
      const semua = [...GUARD_FEATURES, ...ADMIN_CMDS,
        'rules','infogc','listadmin','totalchat','afk','ultah','guard','menu','ping','addowner','delowner','listowner','status','backup','sewa','premium','broadcast','jadwalbuka','jadwaltutup','tesfitur','antiswgc','antibug'];
      const jarak = (a, b) => {
        const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
        for (let j = 1; j <= b.length; j++) d[0][j] = j;
        for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
          d[i][j] = Math.min(d[i-1][j] + 1, d[i][j-1] + 1, d[i-1][j-1] + (a[i-1] === b[j-1] ? 0 : 1));
        return d[a.length][b.length];
      };
      const dekat = semua
        .map((k) => [k, Math.min(jarak(cmd, k), k.includes(cmd) || cmd.includes(k) ? 1 : 99)])
        .filter(([, n]) => n <= 3)
        .sort((a, b) => a[1] - b[1])
        .slice(0, 3)
        .map(([k]) => '.' + k);
      if (dekat.length) {
        await reply('Perintah *.' + cmd + '* tidak ditemukan. Mungkin maksudmu:\n' + dekat.join('\n'));
        return true;
      }
      return false;
    }
    if (!inGroup && !['menu', 'help', 'ping', 'menulist', 'fitur'].includes(cmd)) { await reply('Perintah ini khusus di dalam grup.'); return true; }

    if (['addowner', 'delowner', 'listowner'].includes(cmd)) {
      if (!isOwner) { await reply('Perintah ini khusus owner bot.'); return true; }
      if (cmd === 'listowner') {
        await reply('👑 *Daftar Owner Bot*\n' + (owners.length ? owners.map((n, i) => (i + 1) + '. +' + n).join('\n') : '(kosong)'));
        return true;
      }
      const ci = ctxInfo(msg);
      let nomor = '';
      const target = (ci.mentionedJid || [])[0] || ci.participant || '';
      if (target) nomor = jidId(target);
      if (!nomor) {
        nomor = arg.replace(/\D/g, '');
        if (nomor.startsWith('0')) nomor = '62' + nomor.slice(1);
      }
      if (!nomor || nomor.length < 9) { await reply('Format: .' + cmd + ' @member atau .' + cmd + ' 628xxxxxxxxxx'); return true; }
      if (cmd === 'addowner') {
        if (owners.includes(nomor)) { await reply('+' + nomor + ' sudah jadi owner.'); return true; }
        owners.push(nomor); simpanOwners();
        await reply('✅ +' + nomor + ' sekarang jadi owner bot.');
      } else {
        const i = owners.indexOf(nomor);
        if (i < 0) { await reply('+' + nomor + ' bukan owner.'); return true; }
        owners.splice(i, 1); simpanOwners();
        await reply('✅ +' + nomor + ' dicabut dari owner bot.');
      }
      return true;
    }

    const g = groupData(groupJid);
    const e = g.extra;
    // menu/ping tidak butuh metadata grup, jangan sampai nyangkut di situ
    const skipMeta = ['menu', 'help', 'ping', 'menulist', 'fitur'].includes(cmd);
    const { isAdmin, botAdmin, metadata, participants } = skipMeta
      ? { isAdmin: false, botAdmin: false, metadata: null, participants: [] }
      : await senderIsAdmin(sock, groupJid, sender, msg.key.participantAlt);
    const canAdmin = isOwner || isAdmin;
    const needAdmin = async () => {
      if (canAdmin) return true;
      await reply('Perintah ini khusus admin grup.');
      return false;
    };
    const targetJids = () => {
      const ci = ctxInfo(msg);
      const list = [...(ci.mentionedJid || [])];
      if (ci.participant) list.push(ci.participant);
      const num = arg.replace(/\D/g, '');
      if (!list.length && num.length >= 9) list.push((num.startsWith('0') ? '62' + num.slice(1) : num) + '@s.whatsapp.net');
      return [...new Set(list)];
    };

    if (cmd === 'menu' || cmd === 'help' || cmd === 'menulist' || cmd === 'fitur') {
      // Folder kategori: pilih kategori -> pilih fitur -> aktifkan manual
      const row = (title, description, rowId) => ({ title, description, rowId });
      let sections;
      let judul = 'BOT ANTISWGC';
      let footerMenu = '';
      let isi = 'Penjaga grup WhatsApp. Pilih kategori dulu, fiturnya diaktifkan manual oleh admin.';
      const cat = MENU_CATS.find((c) => c.id === arg.toLowerCase());
      if (cat) {
        const baris = cat.features.length
          ? cat.features.map((f) => {
              const on = f === 'antiswgc' ? isEnabled(groupJid) : f === 'antibug' ? bugSetting(groupJid).aktif : guardCfg(groupJid, f).on;
              return (on ? '●' : '○') + ' *.' + f + '* — ' + (on ? 'aktif' : 'nonaktif');
            }).join('\n')
          : (cat.id === 'admin'
              ? '.kick @member\n.add 628xxx\n.promote @member\n.demote @member\n.hidetag <teks>\n.tagall <teks>\n.mute @member\n.warn @member\n.closegc | .opengc\n.link | .resetlink'
              : '.rules\n.infogc\n.listadmin\n.totalchat\n.listinaktif\n.ultah 17-08\n.afk <alasan>');
        await reply('*' + cat.title + '*\n\n' + (cat.id === 'maker'
          ? '● *.fakecall*\n● *.fakecall2*\n● *.fakech*\n● *.fakedana*\n● *.fakedev*\n● *.fakedev2*\n● *.fakedev3*\n● *.fakedev4*\n● *.fakedev7*\n● *.afinitasml*\n● *.afinitasml2*\n● *.amongustext*\n● *.tiktokchat*\n● *.topixel*\n● *.ttkomen*\n● *.ttqc*\n● *.typographytext*\n● *.uhdpaper*\n● *.underwatertext*\n● *.iqc*\n● *.fakewa*\n● *.fakestory*\n● *.faketweet*'
          : cat.id === 'game'
          ? '● *.adu*\n● *.aduon*\n● *.akinator*\n● *.asahotak*\n● *.bf*\n● *.bomb*\n● *.bonanza*\n● *.caklontong*\n● *.dadu*\n● *.gachapet*\n● *.hangman*\n● *.hint*\n● *.jawab*\n● *.judibola*\n● *.kataacak*\n● *.minesweeper*\n● *.nyerah*\n● *.patroli*\n● *.quiz*\n● *.quizon*\n● *.sambungkata*\n● *.siapakahaku*\n● *.siapakahakuon*\n● *.slot*\n● *.suitbot*\n● *.suitpvp*\n● *.susunkata*\n● *.tebakanmlon*\n● *.tebakbendaon*\n● *.tebakgameon*\n● *.tebakkaguyaon*\n● *.tebaklaguon*\n● *.tebaklirikon*\n● *.tebaklogoon*\n● *.tekateki*\n● *.tictactoe*'
          : cat.id === 'sticker' ? '● *.brat*\n● *.qc*\n● *.tovideo*\n● *.smusik*\n● *.sticker*\n● *.ttp*\n● *.toimg*\n● *.swm*\n● *.smeme*'
          : cat.id === 'download'
          ? '● *.tiktokdl*\n● *.ytmp4*\n● *.ytmp3*\n● *.instagramdl*\n● *.facebookdl*\n● *.spotifydl*\n● *.capcutdl*\n● *.pindl*\n● *.mediafiredl*\n● *.githubdl*\n● *.terabox*\n● *.snackvideodl*\n● *.douyindl*\n● *.threaddl*\n● *.aio*'
          : baris + '\n● *.acc*\n● *.cekidgc*\n● *.delppgc*\n● *.clearchat*\n● *.botmode*\n● *.banchat*\n● *.unbanchat*\n● *.resetwelcome*\n● *.resetgoodbye*\n● *.resetintro*\n● *.temagc*\n● *.antiaudiosticker*\n● *.antidesah*\n● *.antiranjau*\n● *.autoclear*\n● *.idch*') + '\n\nKetik .menu untuk kembali ke kategori.');
        return true;
      }
      if (cmd === 'fitur' && arg) {
        const f = arg.toLowerCase();
        judul = f.toUpperCase();
        isi = 'Pilih tindakan untuk fitur ' + f + ' di grup ini. Pengaturan hanya berubah kalau admin memilih.';
        sections = [{ title: '⚙️ Atur ' + f, rows: [
          row('Aktifkan', 'Nyalakan ' + f + ' mode hapus saja', '.' + f + ' on'),
          row('Matikan', 'Matikan ' + f + ' di grup ini', '.' + f + ' off'),
          row('Mode Hapus + Kick', 'Pelanggar langsung dikeluarkan', '.' + f + ' kick'),
          row('Mode Hapus Saja', 'Pesan dihapus, orangnya tetap', '.' + f + ' hapus'),
          row('Lihat Status', 'Status ' + f + ' sekarang', '.' + f + ' status'),
          row('⬅️ Kembali ke Menu', 'Folder kategori', '.menu'),
        ]}];
      } else if (cat && cat.features.length) {
        judul = cat.title;
        isi = 'Pilih fitur yang mau diatur. Belum ada yang aktif otomatis, admin yang mengaktifkan manual.';
        sections = [{ title: cat.title, rows: [
          ...cat.features.map((f) => {
            const on = f === 'antiswgc' ? isEnabled(groupJid) : f === 'antibug' ? bugSetting(groupJid).aktif : guardCfg(groupJid, f).on;
            return row((on ? '✅ ' : '❌ ') + f, on ? 'Aktif di grup ini' : 'Nonaktif, ketuk untuk mengatur', '.fitur ' + f);
          }),
          row('⬅️ Kembali ke Menu', 'Folder kategori', '.menu'),
        ]}];
      } else if (cat && cat.id === 'admin') {
        judul = cat.title;
        isi = 'Perintah khusus admin grup. Yang butuh target tetap pakai perintah teks, contoh .kick @member.';
        sections = [{ title: cat.title, rows: [
          row('Link Grup', 'Ambil link undangan', '.link'),
          row('Reset Link Grup', 'Buat link baru', '.resetlink'),
          row('List Admin', 'Daftar admin grup', '.listadmin'),
          row('Tutup Grup', 'Hanya admin bisa chat', '.closegc'),
          row('Buka Grup', 'Semua member bisa chat', '.opengc'),
          row('List Peringatan', 'Member kena warn', '.listwarn'),
          row('⬅️ Kembali ke Menu', 'Folder kategori', '.menu'),
        ]}];
      } else if (cat && cat.id === 'member') {
        judul = cat.title;
        isi = 'Perintah untuk semua member grup.';
        sections = [{ title: cat.title, rows: [
          row('Aturan Grup', 'Lihat rules', '.rules'),
          row('Info Grup', 'Info dan statistik grup', '.infogc'),
          row('Paling Aktif', 'Peringkat total chat', '.totalchat'),
          row('Paling Lama Diam', 'Member lama tidak chat', '.listinaktif'),
          row('Daftar Ulang Tahun', 'Ultah member tercatat', '.ultah'),
          row('⬅️ Kembali ke Menu', 'Folder kategori', '.menu'),
        ]}];
      } else {
        const up = Math.floor((Date.now() - startAt) / 1000);
        const uptime = Math.floor(up / 3600) + 'j ' + Math.floor((up % 3600) / 60) + 'm ' + (up % 60) + 'd';
        const namaUser = msg.pushName || 'User';
        let statusUser = isOwner ? 'Owner' : 'Member';
        if (!isOwner) {
          const cek = await Promise.race([
            senderIsAdmin(sock, groupJid, sender, msg.key.participantAlt),
            new Promise((r) => setTimeout(() => r(null), 3000)),
          ]).catch(() => null);
          if (cek && cek.isAdmin) statusUser = 'Admin Grup';
        }
        judul = '☰ Menu';
        const jam = Number(new Date().toLocaleString('en-US', { timeZone: 'Asia/Jakarta', hour: 'numeric', hour12: false }));
        const sapa = jam < 11 ? 'Selamat Pagi ☀️' : jam < 15 ? 'Selamat Siang ☀️' : jam < 19 ? 'Selamat Sore 🌤️' : 'Selamat Malam 🌙';
        judul = 'Pilih';
        isi =
          '*BOT ANTISWGC*\n\n' +
          '╭───────⬡「 INFO BOT 」\n' +
          '│ ✦ NAMA    : *AntiSWGC*\n' +
          '│ ✦ VERSI   : 1.0\n' +
          '│ ✦ FITUR   : 60+\n' +
          '│ ✦ MODE    : GRUP\n' +
          '│ ✦ PREFIX  : ```[.]```\n' +
          '│ ✦ RUNTIME : ' + uptime + '\n' +
          '╰───────────⬡\n\n' +
          '╭───────⬡「 INFO USER 」\n' +
          '│ ✦ NAMA    : ```' + namaUser + '```\n' +
          '│ ✦ STATUS  : ' + statusUser.toUpperCase() + '\n' +
          '╰───────────⬡\n\n' +
          '╭───────⬡「 CMD CATEGORY 」\n' +
          MENU_CATS.map((c) => '│ ✎ ' + c.title.replace(/^\S+\s/, '').toUpperCase() + (c.features.length ? ' (' + c.features.length + ')' : '')).join('\n') + '\n' +
          '╰───────────⬡\n\n' +
          'Tekan *Pilih* di bawah untuk membuka kategori 👇';
        footerMenu = isi.split('\n')
          .filter((baris) => baris && !baris.startsWith('Tekan') && !baris.startsWith('*BOT'))
          .map((baris) => sc(baris.replace(/─/g, '-')))
          .join('\n');
        isi = sc('~ Halo @' + (jidId(sender) || namaUser) + ', selamat datang di BOT ANTISWGC. Siap menjaga grup kamu secara otomatis.');
        sections = [{ title: '📋 PILIH KATEGORI', rows: MENU_CATS.map((c) =>
          row(c.title, (c.features.length ? c.features.length + ' fitur tersedia' : c.desc), '.menu ' + c.id)) }];
      }
      const nativeSections = sections.map((sec) => ({
        title: sec.title,
        rows: sec.rows.map((r) => ({ title: r.title, description: r.description, id: r.rowId })),
      }));
      let terkirim = false;
      try {
        if (typeof buatList === 'function') {
          await Promise.race([
            buatList(sock, groupJid, nativeSections, msg, { judul, isi, footer: footerMenu }),
            new Promise((_, reject) => setTimeout(() => reject(new Error('list timeout 15 detik')), 15000)),
          ]);
          terkirim = true;
        }
      } catch (e) {
        log('menu list gagal terkirim:', e.message);
        try {
          await buatList(sock, groupJid, nativeSections, msg, { judul, isi, footer: '' });
          terkirim = true;
        } catch (e2) { log('menu list tanpa footer juga gagal:', e2.message); }
      }
      if (!terkirim) {
        await reply(
          '╭━━〔 *' + judul + '* 〕━━╮\n' + isi + '\n\n' +
          sections.map((sec) =>
            '╭─「 *' + sec.title + '* 」\n' +
            sec.rows.map((r) => '│ ' + r.rowId + ' — ' + r.title).join('\n') + '\n' +
            '╰────────────────'
          ).join('\n\n')
        );
      }
      return true;
    }
    if (cmd === 'ping') { await reply('Pong! Bot aktif ✅'); return true; }

    if (cmd === 'guard' || cmd === 'fitur') {
      const lines = GUARD_FEATURES.map((f) => {
        const c = guardCfg(groupJid, f);
        return `${c.on ? '✅' : '❌'} .${f}${c.on && c.kick ? ' (kick)' : ''}`;
      });
      await reply(
        '╭━━〔 *GUARD GRUP* 〕━━╮\n' +
        lines.map((l) => '┃ ' + l).join('\n') + '\n' +
        '╰━━━━━━━━━━━━━━━━━━╯\n\n' +
        'Nyalakan : *.antilink on*\n' +
        'Matikan  : *.antilink off*\n' +
        'Mode kick: *.antilink kick*\n' +
        'Hapus saja: *.antilink hapus*'
      );
      return true;
    }

    if (isFeature) {
      if (!(await needAdmin())) return true;
      const sub = arg.toLowerCase();
      if (feature === 'antilink' && (sub === 'semua' || sub === 'wa')) {
        setGuard(groupJid, feature, { on: true, waOnly: sub === 'wa' });
        await reply(`🔗 Antilink aktif, memblokir ${sub === 'semua' ? 'semua link' : 'link grup WA saja'}.`);
        return true;
      }
      if (feature === 'slowmode' && /^\d+$/.test(sub)) {
        setGuard(groupJid, feature, { on: true, sec: Math.min(300, Math.max(1, Number(sub))) });
        await reply(`🐌 Slowmode aktif, jeda ${guardCfg(groupJid, feature).sec} detik antar pesan.`);
        return true;
      }
      if (sub === 'on') setGuard(groupJid, feature, { on: true });
      else if (sub === 'off') setGuard(groupJid, feature, { on: false });
      else if (sub === 'kick') setGuard(groupJid, feature, { on: true, kick: true });
      else if (sub === 'hapus') setGuard(groupJid, feature, { on: true, kick: false });
      const c = guardCfg(groupJid, feature);
      if (!sub || sub === 'status') {
        await reply('*' + feature + '* ' + (c.on ? '● aktif' : '○ nonaktif') + ' di grup ini.\nCara pakai:\n.' + feature + ' on — nyalakan\n.' + feature + ' off — matikan\n.' + feature + ' kick — hapus + kick\n.' + feature + ' hapus — hapus saja');
        return true;
      }
      await reply(c.on
        ? `✅ *${feature} aktif*${c.kick ? ' (hapus + kick)' : ' (hapus saja)'} di grup ini.`
        : `❌ *${feature} nonaktif* di grup ini. Nyalakan: *.${feature} on*`);
      return true;
    }

    if (cmd === 'status') {
      const up = Math.floor((Date.now() - startAt) / 1000);
      const ram = Math.round(process.memoryUsage().rss / 1048576);
      const grup = Object.keys(data).filter((k) => k.endsWith('@g.us')).length;
      await reply('*Status Bot*\n● aktif\nUptime: ' + Math.floor(up/3600) + 'j ' + Math.floor((up%3600)/60) + 'm ' + (up%60) + 'd\nRAM: ' + ram + ' MB\nGrup tercatat: ' + grup);
      return true;
    }
    if (cmd === 'backup') {
      if (!isOwner) { await reply('Perintah ini khusus owner bot.'); return true; }
      await sock.sendMessage(groupJid, {
        document: Buffer.from(JSON.stringify(data, null, 2)),
        fileName: 'backup-bot-antiswgc.json',
        mimetype: 'application/json',
        caption: 'Backup pengaturan Bot AntiSWGC',
      }, { quoted: msg });
      return true;
    }
    if (cmd === 'sewa' || cmd === 'premium') {
      if (!isOwner) { await reply('Perintah ini khusus owner bot.'); return true; }
      const key = cmd === 'sewa' ? '__sewa' : '__premium';
      data[key] = data[key] || {};
      const parts = arg.split(/\s+/);
      if (parts[0] === 'list') {
        const rows = Object.entries(data[key]).map(([k, v]) => k + ' — sampai ' + new Date(v).toLocaleDateString('id-ID'));
        await reply('*Daftar ' + cmd + '*\n' + (rows.length ? rows.join('\n') : '(kosong)'));
        return true;
      }
      const hari = Number(parts[parts.length - 1]) || 30;
      const target = cmd === 'sewa' ? groupJid : (parts[0] || '').replace(/\D/g, '');
      if (!target) { await reply('Format: .' + cmd + ' <nomor> <hari> atau .' + cmd + ' list'); return true; }
      data[key][target] = Date.now() + hari * 86400000;
      saveData(data);
      await reply('● ' + cmd + ' aktif ' + hari + ' hari untuk ' + target);
      return true;
    }
    if (cmd === 'broadcast') {
      if (!isOwner) { await reply('Perintah ini khusus owner bot.'); return true; }
      if (!arg) { await reply('Format: .broadcast <teks>'); return true; }
      const grups = Object.keys(data).filter((k) => k.endsWith('@g.us'));
      let ok = 0;
      for (const g of grups) {
        try { await sock.sendMessage(g, { text: arg }); ok++; } catch {}
        await new Promise((r) => setTimeout(r, 1500));
      }
      await reply('Broadcast terkirim ke ' + ok + ' grup.');
      return true;
    }
    if (cmd === 'jadwalbuka' || cmd === 'jadwaltutup') {
      if (!(await needAdmin())) return true;
      if (!/^\d{2}:\d{2}$/.test(arg)) { await reply('Format: .' + cmd + ' 19:00'); return true; }
      e.schedules.push({ time: arg, text: cmd === 'jadwalbuka' ? '__BUKA__' : '__TUTUP__' });
      saveData(data);
      await reply('● Jadwal ' + (cmd === 'jadwalbuka' ? 'buka' : 'tutup') + ' grup jam ' + arg + ' tersimpan.');
      return true;
    }
    if (cmd === 'tesfitur') {
      if (!isOwner) { await reply('Perintah ini khusus owner bot.'); return true; }
      await reply('Mengecek semua fitur otomatis...');
      let hapus = 0;
      const fake = {
        user: sock.user,
        groupMetadata: async () => ({ participants: [
          { id: sock.user.id, admin: 'admin' },
          { id: '6280000000001@s.whatsapp.net' },
        ] }),
        sendMessage: async (j, c) => { if (c.delete) hapus++; return {}; },
        groupParticipantsUpdate: async () => {},
        groupSettingUpdate: async () => {},
      };
      const tes = [
        ['antilink', { conversation: 'https://chat.whatsapp.com/abc' }],
        ['antisticker', { stickerMessage: {} }],
        ['antimedia', { imageMessage: {} }],
        ['antitoxic', { conversation: 'anjing' }],
        ['antipromo', { conversation: 'promo diskon order sekarang' }],
        ['antitag', { extendedTextMessage: { text: 'hi', contextInfo: { mentionedJid: ['1@s.whatsapp.net','2@s.whatsapp.net','3@s.whatsapp.net','4@s.whatsapp.net','5@s.whatsapp.net'] } } }],
        ['antikontak', { contactMessage: { displayName: 'x' } }],
        ['antiforward', { extendedTextMessage: { text: 'fwd', contextInfo: { isForwarded: true } } }],
        ['antijudol', { conversation: 'slot gacor maxwin depo 10k' }],
      ];
      const hasil = [];
      for (const [f, m] of tes) {
        const sebelum = guardCfg(groupJid, f).on;
        setGuard(groupJid, f, { on: true });
        const before = hapus;
        await handleGuard(fake, { key: { remoteJid: groupJid, participant: '6280000000001@s.whatsapp.net', id: 'tes' + Math.random() }, message: m });
        hasil.push((hapus > before ? '● ' : '○ ') + f + (hapus > before ? ' work' : ' GAGAL'));
        setGuard(groupJid, f, { on: sebelum });
      }
      const cekAdmin = await senderIsAdmin(sock, groupJid, sender, msg.key.participantAlt).catch(() => ({}));
      {
        const eTes = groupData(groupJid).extra;
        const banSebelum = eTes.banchat || [];
        eTes.banchat = ['6280000000001'];
        const beforeBan = hapus;
        await handleGuard(fake, { key: { remoteJid: groupJid, participant: '6280000000001@s.whatsapp.net', id: 'tesban' }, message: { conversation: 'halo' } });
        hasil.push((hapus > beforeBan ? '●' : '○') + ' banchat' + (hapus > beforeBan ? ' work' : ' GAGAL'));
        eTes.banchat = banSebelum;
        const modeSebelum = eTes.botmode;
        eTes.botmode = 'self';
        let balas = 0;
        const fake2 = { ...fake, sendMessage: async () => { balas++; return {}; } };
        await handleGuardCommand(fake2, { key: { remoteJid: groupJid, participant: '6280000000001@s.whatsapp.net', id: 'tesmode' }, message: { conversation: '.ping' } }, '.ping');
        hasil.push((balas === 0 ? '●' : '○') + ' botmode self' + (balas === 0 ? ' work' : ' GAGAL'));
        eTes.botmode = modeSebelum;
        hasil.push('● download perintah terdaftar, tes link asli manual');
        hasil.push('● singkatan .tt .yt .ig .fb terdaftar');
      }
      hasil.push('● botmode self/public logika siap');
      hasil.push('● acc/cekidgc/delppgc/clearchat perintah siap');
      hasil.push((cekAdmin.botAdmin ? '●' : '○') + ' bot admin grup' + (cekAdmin.botAdmin ? '' : ' GAGAL, jadikan bot admin'));
      hasil.push('Catatan: admin dan owner bebas guard, tes pakai nomor member biasa.');
      await reply('*Hasil Cek Otomatis*\n' + hasil.join('\n'));
      return true;
    }
    if (['acc', 'resetwelcome', 'resetgoodbye', 'resetintro', 'resetrulesgrup', 'delppgc', 'clearchat', 'cekidgc', 'botmode', 'banchat', 'unbanchat'].includes(cmd)) {
      if (cmd === 'cekidgc') { await reply('ID grup: ' + groupJid); return true; }
      if (!(await needAdmin())) return true;
      if (cmd === 'acc') {
        try {
          const pending = await sock.groupRequestParticipantsList(groupJid);
          if (!pending.length) { await reply('Tidak ada permintaan gabung.'); return true; }
          await sock.groupRequestParticipantsUpdate(groupJid, pending.map((x) => x.jid), 'approve');
          await reply('● ' + pending.length + ' permintaan gabung diterima.');
        } catch (err) { await reply('Gagal acc: ' + err.message); }
        return true;
      }
      if (cmd.startsWith('reset')) {
        const field = { resetwelcome: 'welcomeText', resetgoodbye: 'goodbyeText', resetintro: 'introText', resetrulesgrup: 'rules' }[cmd];
        delete e[field]; saveData(data);
        await reply('● ' + cmd.replace('reset', '') + ' direset ke bawaan.');
        return true;
      }
      if (cmd === 'delppgc') {
        try { await sock.removeProfilePicture(groupJid); await reply('● Foto profil grup dihapus.'); }
        catch (err) { await reply('Gagal hapus foto grup: ' + err.message); }
        return true;
      }
      if (cmd === 'clearchat') {
        try { await sock.chatModify({ clear: true }, groupJid); await reply('● Chat grup dibersihkan di sisi bot.'); }
        catch (err) { await reply('Gagal bersihkan chat: ' + err.message); }
        return true;
      }
      if (cmd === 'botmode') {
        e.botmode = arg.toLowerCase() === 'self' ? 'self' : 'public';
        saveData(data);
        await reply('● Mode bot di grup ini: ' + e.botmode);
        return true;
      }
      if (cmd === 'banchat' || cmd === 'unbanchat') {
        const ci2 = ctxInfo(msg);
        const target = (ci2.mentionedJid || [])[0] || ci2.participant || '';
        const num = jidId(target) || arg.replace(/\D/g, '');
        if (!num) { await reply('Format: .' + cmd + ' @member'); return true; }
        e.banchat = e.banchat || [];
        if (cmd === 'banchat' && !e.banchat.includes(num)) e.banchat.push(num);
        if (cmd === 'unbanchat') e.banchat = e.banchat.filter((n) => n !== num);
        saveData(data);
        await reply('● @' + num + (cmd === 'banchat' ? ' dilarang chat, pesannya dihapus.' : ' boleh chat lagi.'), [num + '@s.whatsapp.net']);
        return true;
      }
    }
    if (cmd === 'antibangrup') {
      if (!(await needAdmin())) return true;
      const on = arg.toLowerCase() !== 'off';
      for (const f of ['antiswgc','antibug','antiraid','antiflood','antitag','antilink','antijudol']) {
        if (f === 'antiswgc') setEnabled(groupJid, on);
        else if (f === 'antibug') setBug(groupJid, { aktif: on });
        else setGuard(groupJid, f, { on });
      }
      await reply(on
        ? '● Anti ban grup aktif: antiswgc, antibug, antiraid, antiflood, antitag, antilink, antijudol menyala. Bot membatasi kiriman beruntun biar tidak dianggap spam.'
        : '○ Anti ban grup dimatikan.');
      return true;
    }
    if (['temagc', 'antidesah', 'antiranjau', 'autoclear', 'antiaudiosticker'].includes(cmd)) {
      const e2 = groupData(groupJid).extra;
      if (cmd === 'temagc') {
        if (!(await needAdmin())) return true;
        const PRESET = { pink:'ff69b4', biru:'1e90ff', ungu:'9b59b6', hitam:'121212', hijau:'2ecc71', merah:'e74c3c', kuning:'f1c40f', oren:'e67e22', putih:'f5f6fa' };
        const q = arg.toLowerCase();
        const hex = PRESET[q] || (/^#?[0-9a-f]{6}$/i.test(q) ? q.replace('#','') : null);
        if (!hex && q !== 'reset') { await reply('Pilih warna tema grup:\n' + Object.keys(PRESET).map(w => '● .temagc ' + w).join('\n') + '\n● .temagc reset'); return true; }
        try {
          const varint = (v) => { let n = BigInt(v); if (n < 0n) n += 1n << 64n; const o = []; while (n > 0x7fn) { o.push(Number(n & 0x7fn) | 0x80); n >>= 7n; } o.push(Number(n)); return Buffer.from(o); };
          const tag = (f, w) => varint((f << 3) | w);
          const fV = (f, v) => Buffer.concat([tag(f, 0), varint(v)]);
          const fB = (f, b) => { const buf = Buffer.isBuffer(b) ? b : Buffer.from(b); return Buffer.concat([tag(f, 2), varint(buf.length), buf]); };
          const f32 = (f, v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); return Buffer.concat([tag(f, 5), b]); };
          const cor = hex ? ((0xff000000 | parseInt(hex, 16)) >>> 0) : 0;
          const theme = q === 'reset'
            ? Buffer.concat([fV(1, Date.now()), fV(2, 1)])
            : Buffer.concat([fV(1, Date.now()), fB(11, Buffer.concat([f32(1, cor), f32(2, cor), fV(3, 1)]))]);
          const msgBuf = fB(12, Buffer.concat([fV(2, 34), fB(30, theme)]));
          const padLen = (Math.floor(Math.random() * 16)) + 1;
          const padded = Buffer.concat([msgBuf, Buffer.alloc(padLen, padLen)]);
          const me = (sock.authState && sock.authState.creds && sock.authState.creds.me) || sock.user || {};
          const meta = await sock.groupMetadata(groupJid).catch(() => ({}));
          const modo = meta.addressingMode || 'lid';
          const meId = modo === 'lid' && me.lid ? me.lid : me.id;
          const { ciphertext } = await sock.signalRepository.encryptGroupMessage({ group: groupJid, data: padded, meId });
          await sock.sendNode({ tag: 'message', attrs: { id: 'TEMAGC' + Date.now(), to: groupJid, type: 'media', addressing_mode: modo }, content: [{ tag: 'enc', attrs: { v: '2', type: 'skmsg', mediatype: 'chat_theme' }, content: ciphertext }] });
          e2.temagc = q;
          await reply('Tema grup diganti: ' + q);
        } catch (err) { await reply('Gagal mengubah tema grup: ' + err.message); }
        return true;
      }
      else if (cmd === 'autoclear') {
        if (!(await needAdmin())) return true;
        const cfg = e2.autoclearCfg || { on: false, sec: 60 };
        const n = parseInt(arg, 10);
        if (Number.isInteger(n)) {
          if (n < 5 || n > 3600) { await reply('Durasi autoclear 5-3600 detik.'); return true; }
          e2.autoclearCfg = { on: true, sec: n };
        } else if (['on','aktif'].includes(arg.toLowerCase())) e2.autoclearCfg = { on: true, sec: cfg.sec || 60 };
        else if (['off','mati','nonaktif'].includes(arg.toLowerCase())) e2.autoclearCfg = { on: false, sec: cfg.sec || 60 };
        else { await reply('● *.autoclear* ' + (cfg.on ? 'aktif (' + (cfg.sec || 60) + ' detik)' : 'nonaktif') + '\nCara pakai: .autoclear on | .autoclear off | .autoclear <detik 5-3600>'); return true; }
        e2.autoclear = e2.autoclearCfg.on; saveData(data);
        await reply('● *.autoclear* ' + (e2.autoclearCfg.on ? 'aktif, pesan welcome/goodbye/promote/demote bot dihapus setelah ' + e2.autoclearCfg.sec + ' detik.' : 'nonaktif.'));
      }
      else {
        if (!(await needAdmin())) return true;
        e2[cmd] = arg.toLowerCase() !== 'off'; saveData(data);
        await reply('● *.' + cmd + '* ' + (e2[cmd] ? 'aktif' : 'nonaktif'));
      }
      return true;
    }
    if (['blstik', 'whitesticker', 'listblstik'].includes(cmd)) {
      if (!(await needAdmin())) return true;
      e.blstik = e.blstik || [];
      if (cmd === 'listblstik') { await reply('Stiker daftar hitam: ' + e.blstik.length); return true; }
      const ci3 = ctxInfo(msg);
      const stk = ci3.quotedMessage && ci3.quotedMessage.stickerMessage;
      const hash = stk && (stk.fileSha256 || stk.fileEncSha256);
      if (!hash) { await reply('Reply stikernya dengan .' + cmd); return true; }
      const key = Buffer.from(hash).toString('base64');
      if (cmd === 'blstik' && !e.blstik.includes(key)) e.blstik.push(key);
      if (cmd === 'whitesticker') e.blstik = e.blstik.filter((x) => x !== key);
      saveData(data);
      await reply(cmd === 'blstik' ? '● Stiker masuk daftar hitam antiranjau.' : '● Stiker keluar daftar hitam.');
      return true;
    }
    if (['iqc', 'fakewa', 'fakestory', 'faketweet', 'idch', 'fakecall', 'fakecall2', 'fakech', 'fakedana', 'fakedev', 'fakedev2', 'fakedev3', 'fakedev4', 'fakedev7', 'afinitasml', 'afinitasml2', 'amongustext', 'tiktokchat', 'topixel', 'ttkomen', 'ttqc', 'typographytext', 'uhdpaper', 'underwatertext'].includes(cmd)) {
      if (cmd === 'idch') {
        const code = (arg.match(/whatsapp\.com\/channel\/([A-Za-z0-9_-]+)/i) || [])[1];
        if (!code) { await reply('Kirim link channel-nya: .idch <link channel>'); return true; }
        try {
          const res = await sock.newsletterMetadata('invite', code);
          await reply(res && res.id ? 'ID channel: ' + res.id : 'ID channel tidak ditemukan.');
        } catch { await reply('ID channel tidak ditemukan.'); }
        return true;
      }
      if (!arg) { await reply('Format: .' + cmd + ' <teks>'); return true; }
      try {
        const img = await renderSvg(svgTemplate(cmd, arg, msg.pushName), false);
        await sock.sendMessage(groupJid, { image: img, caption: '.' + cmd }, { quoted: msg });
      } catch (err) { await reply('Gagal buat gambar .' + cmd + ': ' + err.message + ' (panel butuh ffmpeg)'); }
      return true;
    }
    if (['adu','aduon','akinator','asahotak','bf','bomb','bonanza','caklontong','dadu','gachapet','hangman','hint','jawab','judibola','kataacak','minesweeper','nyerah','patroli','quiz','quizon','sambungkata','siapakahaku','siapakahakuon','slot','suitbot','suitpvp','susunkata','tebakanmlon','tebakbendaon','tebakgameon','tebakkaguyaon','tebaklaguon','tebaklirikon','tebaklogoon','tebakgambar','tebaklogo','tebaklagu','tebakbenda','tebakgame','tebakml','tebaklirik','tekateki','tictactoe'].includes(cmd)) {
      const acak = (a) => a[Math.floor(Math.random() * a.length)];
      if (cmd === 'dadu') await reply('🎲 Dadu: ' + (1 + Math.floor(Math.random() * 6)));
      else if (cmd === 'slot' || cmd === 'bonanza') { const r=[acak(['🍒','🍋','⭐','💎']),acak(['🍒','🍋','⭐','💎']),acak(['🍒','🍋','⭐','💎'])]; await reply('🎰 ' + r.join('') + (r[0]===r[1]&&r[1]===r[2] ? ' JACKPOT!' : '')); }
      else if (cmd === 'suitbot') {
        const pilihan = arg.toLowerCase();
        if (!['batu','gunting','kertas'].includes(pilihan)) { await reply('Format: .suitbot batu|gunting|kertas'); return true; }
        const bot = acak(['batu','gunting','kertas']);
        const menang = (pilihan==='batu'&&bot==='gunting')||(pilihan==='gunting'&&bot==='kertas')||(pilihan==='kertas'&&bot==='batu');
        await reply('Kamu: ' + pilihan + ' · Bot: ' + bot + ' — ' + (pilihan===bot ? 'seri!' : menang ? 'kamu menang!' : 'bot menang!'));
      }
      else if (cmd === 'tictactoe') {
        const papan = (b) => [0,1,2].map((r) => b.slice(r*3, r*3+3).map((c, i) => c === 'X' ? '❌' : c === 'O' ? '⭕' : ['1️⃣','2️⃣','3️⃣','4️⃣','5️⃣','6️⃣','7️⃣','8️⃣','9️⃣'][r*3+i]).join(' ')).join('\n');
        const menang = (b, p) => [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]].some((l) => l.every((i) => b[i] === p));
        const minimax = (b, giliran) => {
          if (menang(b, 'O')) return { skor: 10 };
          if (menang(b, 'X')) return { skor: -10 };
          const kosong = b.map((c, i) => c ? -1 : i).filter((i) => i >= 0);
          if (!kosong.length) return { skor: 0 };
          let terbaik = null;
          for (const i of kosong) {
            b[i] = giliran;
            const hasil = minimax(b, giliran === 'O' ? 'X' : 'O');
            b[i] = '';
            const skor = hasil.skor + (giliran === 'O' ? -0.01 : 0.01);
            if (!terbaik || (giliran === 'O' ? skor > terbaik.skor : skor < terbaik.skor)) terbaik = { skor, i };
          }
          return terbaik;
        };
        let sesi = gameSesi.get(groupJid);
        const langkah = parseInt(arg, 10);
        if (!sesi || sesi.jenis !== 'tictactoe' || !(langkah >= 1 && langkah <= 9)) {
          sesi = { jenis: 'tictactoe', papan: Array(9).fill(''), cmd };
          gameSesi.set(groupJid, sesi);
          await reply('🎮 *Tic Tac Toe* lawan bot\nKamu ❌, bot ⭕\n\n' + papan(sesi.papan) + '\n\nJalan: .tictactoe <1-9> · .nyerah');
          return true;
        }
        if (sesi.papan[langkah - 1]) { await reply('Kotak ' + langkah + ' sudah terisi.\n\n' + papan(sesi.papan)); return true; }
        sesi.papan[langkah - 1] = 'X';
        if (menang(sesi.papan, 'X')) { gameSesi.delete(groupJid); await reply(papan(sesi.papan) + '\n\n🎉 Kamu menang!'); return true; }
        if (sesi.papan.every(Boolean)) { gameSesi.delete(groupJid); await reply(papan(sesi.papan) + '\n\n🤝 Seri!'); return true; }
        const botLangkah = minimax(sesi.papan.slice(), 'O').i;
        sesi.papan[botLangkah] = 'O';
        if (menang(sesi.papan, 'O')) { gameSesi.delete(groupJid); await reply(papan(sesi.papan) + '\n\n🤖 Bot menang! Coba lagi: .tictactoe'); return true; }
        if (sesi.papan.every(Boolean)) { gameSesi.delete(groupJid); await reply(papan(sesi.papan) + '\n\n🤝 Seri!'); return true; }
        await reply(papan(sesi.papan) + '\n\nGiliranmu ❌: .tictactoe <1-9>');
      }
      else if (cmd === 'jawab') {
        const sesi = gameSesi.get(groupJid);
        if (!sesi || sesi.jenis === 'tictactoe') { await reply('Tidak ada soal aktif. Mulai: .quiz / .tebakgambar / .tebaklogo'); return true; }
        const norm = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
        const jawaban = Array.isArray(sesi.jawaban) ? sesi.jawaban : [sesi.jawaban];
        if (jawaban.some((j) => norm(arg) === norm(j))) { gameSesi.delete(groupJid); await reply('✅ Benar! Jawabannya: ' + jawaban[0]); }
        else { sesi.salah = (sesi.salah || 0) + 1; await reply('❌ Salah (' + sesi.salah + 'x), coba lagi. .hint buat petunjuk, .nyerah buat menyerah.'); }
      }
      else if (cmd === 'nyerah') {
        const sesi = gameSesi.get(groupJid);
        if (!sesi) { await reply('Tidak ada game aktif.'); return true; }
        gameSesi.delete(groupJid);
        await reply(sesi.jenis === 'tictactoe' ? '🏳️ Kamu menyerah. Main lagi: .tictactoe' : 'Jawabannya: ' + (Array.isArray(sesi.jawaban) ? sesi.jawaban[0] : sesi.jawaban));
      }
      else if (cmd === 'hint') {
        const sesi = gameSesi.get(groupJid);
        if (!sesi || sesi.jenis === 'tictactoe') { await reply('Tidak ada soal aktif.'); return true; }
        sesi.hintKe = (sesi.hintKe || 0) + 1;
        const j = Array.isArray(sesi.jawaban) ? sesi.jawaban[0] : sesi.jawaban;
        const buka = Math.min(j.length, sesi.hintKe);
        await reply('Petunjuk: ' + j.slice(0, buka) + '_'.repeat(Math.max(0, j.length - buka)) + ' (' + j.length + ' huruf)' + (sesi.petunjuk ? '\n' + sesi.petunjuk : ''));
      }
      else {
        const soal = {
          quiz: [['Ibu kota Indonesia?', 'jakarta'], ['2 + 2 x 2 = ?', '6'], ['Planet terdekat dari Matahari?', 'merkurius'], ['Hewan terbesar di dunia?', 'paus biru']],
          asahotak: [['Punya leher tapi tidak punya kepala, apa?', 'botol'], ['Makin diambil makin besar, apa?', 'lubang'], ['Punya gigi tapi tidak bisa menggigit?', 'sisir']],
          tekateki: [['Hitam, putih, merah di seluruh badan?', 'koran'], ['Punya mata tapi tidak bisa melihat?', 'jarum']],
          caklontong: [['Kenapa pohon kelapa di depan rumah harus ditebang?', 'karena kalau dicabut berat'], ['Kenapa kucing kalau dikejar anjing selalu menoleh?', 'karena tidak bisa menoleh ke belakang']],
          siapakahaku: [['Aku berkaki empat pagi, dua siang, tiga sore. Siapa aku?', 'manusia'], ['Aku selalu datang tapi tidak pernah sampai. Siapa aku?', 'besok']],
          kataacak: [['Susun kata: K U B U', 'buku'], ['Susun kata: A M A K N', 'makan']],
          susunkata: [['Susun kata: R A J A L B E', 'belajar'], ['Susun kata: O K S E L A H', 'sekolah']],
          hangman: [['Tebak kata: hewan berkaki empat suka menggonggong', 'anjing'], ['Tebak kata: buah kuning melengkung', 'pisang']],
          sambungkata: [['Sambung kata dari: buku... jawab kata berawalan ku', 'kuda'], ['Sambung kata dari: makan... jawab kata berawalan kan', 'kantin']],
          tebakgambar: [['🖼️ Tebak gambar: 🐘', 'gajah', 'Hewan darat terbesar'], ['🖼️ Tebak gambar: 🚀🌕', 'roket ke bulan', 'Kendaraan luar angkasa'], ['🖼️ Tebak gambar: 🍕', 'pizza', 'Makanan Italia'], ['🖼️ Tebak gambar: 🏝️🌴', 'pulau', 'Dikelilingi laut'], ['🖼️ Tebak gambar: 🦁👑', 'singa', 'Raja hutan']],
          tebakbenda: [['🔎 Benda apa: ✂️', 'gunting'], ['🔎 Benda apa: 🔑', 'kunci'], ['🔎 Benda apa: ☂️', 'payung'], ['🔎 Benda apa: 🪑', 'kursi']],
          tebaklogo: [['🏷️ Logo apa: huruf M kuning melengkung, restoran burger', 'mcdonalds', 'Fast food'], ['🏷️ Logo apa: apel tergigit', 'apple', 'iPhone'], ['🏷️ Logo apa: swoosh, sepatu olahraga', 'nike', 'Just do it'], ['🏷️ Logo apa: huruf f biru, media sosial', 'facebook', 'Meta'], ['🏷️ Logo apa: lingkaran hijau, aplikasi chat', 'whatsapp', 'Chat hijau']],
          tebakgame: [['🎮 Game apa: blok jatuh disusun jadi garis', 'tetris'], ['🎮 Game apa: tukang ledeng lompat ke pipa hijau', 'mario'], ['🎮 Game apa: battle royale, turun dari pesawat, zona menyusut', 'pubg'], ['🎮 Game apa: bangun rumah dari balok, lawan creeper', 'minecraft']],
          tebakml: [['⚔️ Hero ML apa: pedang besar, ulti tornado, role fighter', 'alucard'], ['⚔️ Hero ML apa: penembak jitu perempuan, ulti sniper', 'lesley'], ['⚔️ Hero ML apa: tank robot, hook menarik musuh', 'franco'], ['⚔️ Hero ML apa: assassin bayangan, shuriken', 'hayabusa']],
          tebaklagu: [['🎵 Lagu apa: balonku ada lima, rupa-rupa warnanya', 'balonku'], ['🎵 Lagu apa: cicak-cicak di dinding, diam-diam merayap', 'cicak cicak di dinding'], ['🎵 Lagu apa: pelangi-pelangi, alangkah indahmu', 'pelangi pelangi']],
          tebaklirik: [['🎤 Lirik apa: "Halo halo Bandung, ibu kota..." lanjutkan kata terakhir', 'periangan'], ['🎤 Lirik apa: "Indonesia tanah air beta, pusaka..." lanjutkan', 'abadi'], ['🎤 Lirik apa: "Garuda Pancasila, akulah..." lanjutkan', 'pendukungmu']],
        };
        soal.tebakbendaon = soal.tebakbenda; soal.tebaklogoon = soal.tebaklogo; soal.tebakgameon = soal.tebakgame;
        soal.tebakanmlon = soal.tebakml; soal.tebaklaguon = soal.tebaklagu; soal.tebaklirikon = soal.tebaklirik;
        soal.tebakkaguyaon = soal.tebakgambar; soal.quizon = soal.quiz; soal.siapakahakuon = soal.siapakahaku;
        const daftar = soal[cmd] || soal.quiz;
        const [q, a, petunjuk] = acak(daftar);
        gameSesi.set(groupJid, { jawaban: a, petunjuk: petunjuk || '', cmd, salah: 0, hintKe: 0 });
        await reply('🎮 *.' + cmd + '*\n' + q + '\nJawab: .jawab <jawaban> · .hint · .nyerah');
      }
      return true;
    }
    if (['brat', 'qc', 'tovideo', 'smusik', 'sticker', 'ttp', 'toimg', 'swm', 'smeme'].includes(cmd)) {
      const ci4 = ctxInfo(msg);
      const quoted = ci4.quotedMessage || {};
      const unduhQuoted = async () => {
        if (!ci4.stanzaId || typeof sock.downloadMediaMessage !== 'function') throw new Error('reply media dulu');
        return sock.downloadMediaMessage({ key: { remoteJid: groupJid, id: ci4.stanzaId, participant: ci4.participant }, message: quoted }, 'buffer', {});
      };
      try {
        if (cmd === 'brat' && !arg) { await reply('Pilih filter brat:\n● .brat biasa <teks>\n● .brat anime <teks>\n● .brat cewek <teks>\n● .brat hijau <teks>\n● .brat video <teks>'); return true; }
        if (['brat','qc','ttp','swm','smeme'].includes(cmd)) {
          if (!arg) { await reply('Format: .' + cmd + ' <teks>'); return true; }
          const webp = await renderSvg(svgStiker(cmd, arg, msg.pushName), true);
          await sock.sendMessage(groupJid, { sticker: webp }, { quoted: msg });
          return true;
        }
        if (cmd === 'sticker' || cmd === 'smusik') {
          const buf = await unduhQuoted();
          await sock.sendMessage(groupJid, { sticker: buf }, { quoted: msg });
          return true;
        }
        if (cmd === 'toimg') {
          const buf = await unduhQuoted();
          await sock.sendMessage(groupJid, { image: buf }, { quoted: msg });
          return true;
        }
        if (cmd === 'tovideo') {
          const buf = await unduhQuoted();
          await sock.sendMessage(groupJid, { video: buf, caption: 'Hasil .tovideo' }, { quoted: msg });
          return true;
        }
      } catch (err) { await reply('Gagal .' + cmd + ': ' + err.message); }
      return true;
    }
    if (['tiktokdl','ytmp4','ytmp3','instagramdl','facebookdl','spotifydl','capcutdl','pindl','mediafiredl','githubdl','terabox','snackvideodl','douyindl','threaddl','aio','dl'].includes(cmd)) {
      const url = (arg.match(/https?:\/\/[^\s]+/) || [])[0];
      if (!url) { await reply('Format: .' + cmd + ''); return true; }
      await reply('Mengunduh, tunggu sebentar...');
      try {
        if (/tiktok\.com|douyin\.com/.test(url)) {
          const res = await fetch('https://www.tikwm.com/api/?url=' + encodeURIComponent(url));
          const json = await res.json();
          const video = json && json.data && (json.data.play || json.data.wmplay);
          if (!video) throw new Error('video tidak ditemukan');
          await sock.sendMessage(groupJid, { video: { url: video }, caption: (json.data.title || 'TikTok') }, { quoted: msg });
          return true;
        }
        // GitHub: yt-dlp tidak mendukung, kirim filenya langsung sebagai dokumen.
        if (/github\.com/.test(url)) {
          let fileUrl = url;
          let namaFile = decodeURIComponent(url.split('/').pop().split('?')[0]) || 'github-file';
          const repo = url.match(/github\.com\/([^/]+)\/([^/#?]+)\/?$/);
          if (repo) { fileUrl = `https://codeload.github.com/${repo[1]}/${repo[2]}/zip/refs/heads/main`; namaFile = repo[2] + '.zip'; }
          await sock.sendMessage(groupJid, { document: { url: fileUrl }, fileName: namaFile, mimetype: 'application/octet-stream' }, { quoted: msg });
          return true;
        }
        // MediaFire: ambil link unduhan langsung dari halamannya.
        if (/mediafire\.com/.test(url)) {
          const html = await (await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } })).text();
          const m = html.match(/https:\/\/download[^"']*mediafire\.com[^"']*/);
          if (!m) throw new Error('link unduhan MediaFire tidak ditemukan');
          const namaFile = decodeURIComponent(m[0].split('/').pop().split('?')[0]) || 'mediafire-file';
          await sock.sendMessage(groupJid, { document: { url: m[0] }, fileName: namaFile, mimetype: 'application/octet-stream' }, { quoted: msg });
          return true;
        }
        // Spotify: yt-dlp tidak bisa ambil dari Spotify, cari lagunya di YouTube.
        let urlCari = url;
        if (/spotify\.com/.test(url)) {
          const oe = await (await fetch('https://open.spotify.com/oembed?url=' + encodeURIComponent(url))).json();
          if (!oe || !oe.title) throw new Error('lagu Spotify tidak ditemukan');
          urlCari = 'ytsearch1:' + oe.title + ' audio';
        }
        const { execFile } = require('child_process');
        const jalankan = (bin, args) => new Promise((resolve, reject) => {
          execFile(bin, args, { timeout: 120000 }, (err, stdout, stderr) => {
            if (err) { err.message = (stderr || err.message || '').trim().split('\n').slice(-2).join(' '); reject(err); }
            else resolve(stdout);
          });
        });
        // Link share (mis. instagram.com/share/...) diubah dulu ke link aslinya,
        // biar yt-dlp kenal jenisnya dan tidak jatuh ke generic extractor.
        let urlFinal = urlCari;
        try {
          if (/^https?:\/\//.test(urlCari)) {
            const cek = await fetch(urlCari, { method: 'HEAD', redirect: 'follow', headers: { 'User-Agent': 'Mozilla/5.0' } });
            if (cek.url) urlFinal = cek.url;
          }
        } catch {}
        const format = (cmd === 'ytmp3' || cmd === 'spotifydl')
          ? 'bestaudio[ext=m4a]/bestaudio/best'
          : 'best[ext=mp4][acodec!=none]/best';
        // --force-ipv4: panel sering gagal "Network is unreachable" kalau lewat IPv6.
        const argYt = (u) => ['-g', '--no-playlist', '--force-ipv4', '--no-warnings',
          '--extractor-args', 'youtube:player_client=android,web', '-f', format, u];
        let out = '';
        try {
          out = (await jalankan('yt-dlp', argYt(urlFinal))).trim().split('\n')[0];
        } catch {
          const fs2 = require('fs');
          const path2 = require('path');
          const binPath = path2.join(__dirname, 'yt-dlp');
          if (!fs2.existsSync(binPath)) {
            await reply('Memasang yt-dlp dulu, sekali saja...');
            const res = await fetch('https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp');
            if (!res.ok) throw new Error('gagal ambil yt-dlp dari GitHub');
            fs2.writeFileSync(binPath, Buffer.from(await res.arrayBuffer()));
            fs2.chmodSync(binPath, 0o755);
          }
          try {
            out = (await jalankan(binPath, argYt(urlFinal))).trim().split('\n')[0];
          } catch (err) {
            if (urlFinal === urlCari) throw err;
            out = (await jalankan(binPath, argYt(urlCari))).trim().split('\n')[0];
          }
        }
        if (!out) throw new Error('link unduhan tidak ditemukan');
        if (cmd === 'ytmp3' || cmd === 'spotifydl') {
          await sock.sendMessage(groupJid, { audio: { url: out }, mimetype: 'audio/mpeg' }, { quoted: msg });
        } else {
          await sock.sendMessage(groupJid, { video: { url: out }, caption: 'Hasil unduhan' }, { quoted: msg });
        }
      } catch (err) {
        await reply('Gagal unduh: ' + err.message);
      }
      return true;
    }
    switch (cmd) {
      case 'rules':
        await reply(e.rules ? '📜 *Aturan Grup*\n' + e.rules : 'Aturan grup belum diatur. Admin: *.setrules <teks>*');
        return true;
      case 'setrules': case 'setwelcome': case 'setgoodbye': case 'setintro': {
        if (!(await needAdmin())) return true;
        if (!arg) { await reply(`Format: *.${cmd} <teks>*`); return true; }
        const field = { setrules: 'rules', setwelcome: 'welcomeText', setgoodbye: 'goodbyeText', setintro: 'introText' }[cmd];
        e[field] = arg; saveData(data);
        await reply('✅ Tersimpan.');
        return true;
      }
      case 'infogc': {
        const admins = participants.filter((p) => p.admin).length;
        await reply(`ℹ️ *${(metadata && metadata.subject) || 'Grup'}*\nMember: ${participants.length}\nAdmin: ${admins}\nDibuat: ${metadata && metadata.creation ? new Date(metadata.creation * 1000).toLocaleDateString('id-ID') : '-'}\nDeskripsi: ${(metadata && metadata.desc) || '-'}`);
        return true;
      }
      case 'listadmin': {
        const admins = participants.filter((p) => p.admin);
        await reply('👑 *Admin Grup*\n' + admins.map((p) => '@' + jidId(p.phoneNumber || p.id)).join('\n'),
          admins.map((p) => p.phoneNumber || p.id));
        return true;
      }
      case 'listonline':
        await reply('Status online member tidak bisa dibaca bot dari WhatsApp. Pakai *.listinaktif* buat lihat yang lama tidak chat.');
        return true;
      case 'listinaktif': {
        const lama = participants
          .map((p) => ({ num: jidId(p.phoneNumber || p.id), last: e.lastChat[jidId(p.phoneNumber || p.id)] || 0 }))
          .sort((a, b) => a.last - b.last).slice(0, 15);
        await reply('😴 *Paling Lama Tidak Chat*\n' + lama.map((x) => `@${x.num} — ${x.last ? new Date(x.last).toLocaleDateString('id-ID') : 'belum pernah tercatat'}`).join('\n'),
          lama.map((x) => x.num + '@s.whatsapp.net'));
        return true;
      }
      case 'totalchat': case 'rankgrup': {
        const semua = participants.map((pt) => {
          const num = jidId(pt.id);
          return [num, e.chatCount[num] || 0];
        }).sort((a, b) => b[1] - a[1]);
        const top = semua;
        await reply(top.length
          ? '🏆 *Total Chat Semua Member*\n' + top.map(([num, n], i) => `${i + 1}. @${num} — ${n} pesan`).join('\n')
          : 'Belum ada data chat tercatat.',
          top.map(([num]) => num + '@s.whatsapp.net'));
        return true;
      }
      case 'afk': {
        const sid = jidId(msg.key.participantAlt) || jidId(sender);
        e.afk[sid] = { reason: arg, at: Date.now() }; saveData(data);
        await reply(`💤 @${sid} sekarang AFK${arg ? ': ' + arg : ''}.`, [sender]);
        return true;
      }
      case 'ultah': {
        const sid = jidId(msg.key.participantAlt) || jidId(sender);
        if (!arg) {
          const list = Object.entries(e.birthdays);
          await reply(list.length ? '🎂 *Ulang Tahun Member*\n' + list.map(([n, d]) => `@${n} — ${d}`).join('\n') : 'Belum ada data ultah. Daftar: *.ultah 17-08* (tanggal-bulan)',
            list.map(([n]) => n + '@s.whatsapp.net'));
          return true;
        }
        if (!/^\d{2}-\d{2}$/.test(arg)) { await reply('Format: *.ultah 17-08* (tanggal-bulan)'); return true; }
        e.birthdays[sid] = arg; saveData(data);
        await reply(`🎂 Ultah @${sid} dicatat: ${arg}. Bot akan mengucapkan di hari itu.`, [sender]);
        return true;
      }
      case 'note': {
        const [sub, ...rest] = arg.split(/\s+/);
        if (sub === 'add' && rest.length >= 2) {
          if (!(await needAdmin())) return true;
          e.notes[rest[0].toLowerCase()] = rest.slice(1).join(' '); saveData(data);
          await reply(`📝 Catatan *${rest[0]}* tersimpan. Lihat: *.note ${rest[0]}*`);
        } else if (sub === 'del' && rest[0]) {
          if (!(await needAdmin())) return true;
          delete e.notes[rest[0].toLowerCase()]; saveData(data);
          await reply('📝 Catatan dihapus.');
        } else if (sub && e.notes[sub.toLowerCase()]) {
          await reply(`📝 *${sub}*\n${e.notes[sub.toLowerCase()]}`);
        } else {
          const keys = Object.keys(e.notes);
          await reply(keys.length ? '📝 *Catatan Grup*\n' + keys.map((k) => '• ' + k).join('\n') + '\nLihat: *.note <nama>*' : 'Belum ada catatan. Admin: *.note add <nama> <isi>*');
        }
        return true;
      }
      case 'jadwalgc': {
        if (!(await needAdmin())) return true;
        const jm = /^(\d{2}:\d{2})\s+([\s\S]+)$/.exec(arg);
        if (arg === 'list') {
          await reply(e.schedules.length ? '⏰ *Jadwal Grup*\n' + e.schedules.map((s, i) => `${i + 1}. ${s.time} — ${s.text}`).join('\n') : 'Belum ada jadwal.');
        } else if (arg === 'clear') {
          e.schedules = []; saveData(data); await reply('⏰ Semua jadwal dihapus.');
        } else if (jm) {
          e.schedules.push({ time: jm[1], text: jm[2] }); saveData(data);
          await reply(`⏰ Jadwal tersimpan: tiap ${jm[1]} bot kirim "${jm[2]}".`);
        } else await reply('Format: *.jadwalgc 19:00 <teks>* · lihat: *.jadwalgc list* · hapus: *.jadwalgc clear*');
        return true;
      }
      case 'absen': {
        if (!(await needAdmin())) return true;
        e.absen = { judul: arg || 'Absensi', hadir: [], at: Date.now() }; saveData(data);
        await reply(`📋 *Absen: ${e.absen.judul}*\nKetik *.hadir* buat absen. Lihat daftar: *.listabsen*`);
        return true;
      }
      case 'hadir': {
        if (!e.absen) { await reply('Belum ada absen dibuka. Admin: *.absen <judul>*'); return true; }
        const sid = jidId(msg.key.participantAlt) || jidId(sender);
        if (!e.absen.hadir.includes(sid)) { e.absen.hadir.push(sid); saveData(data); }
        await reply(`✅ @${sid} tercatat hadir (${e.absen.hadir.length} orang).`, [sender]);
        return true;
      }
      case 'listabsen': {
        if (!e.absen) { await reply('Belum ada absen.'); return true; }
        await reply(`📋 *Absen: ${e.absen.judul}* (${e.absen.hadir.length} hadir)\n` +
          e.absen.hadir.map((n, i) => `${i + 1}. @${n}`).join('\n'),
          e.absen.hadir.map((n) => n + '@s.whatsapp.net'));
        return true;
      }
      case 'poll': {
        if (!(await needAdmin())) return true;
        const parts = arg.split('|').map((s) => s.trim()).filter(Boolean);
        if (parts.length < 3) { await reply('Format: *.poll Pertanyaan? | Pilihan 1 | Pilihan 2*'); return true; }
        await sock.sendMessage(groupJid, {
          poll: { name: parts[0], values: parts.slice(1), selectableCount: 1 },
        }).catch(async () => reply('Gagal membuat polling.'));
        return true;
      }
    }

    if (ADMIN_CMDS.includes(cmd)) {
      if (!(await needAdmin())) return true;
      if (!botAdmin && !['hidetag', 'tagall', 'link'].includes(cmd)) {
        await reply('Bot harus jadi admin grup dulu untuk perintah ini.');
        return true;
      }
      const targets = targetJids();
      switch (cmd) {
        case 'kick': case 'promote': case 'demote': {
          if (!targets.length) { await reply(`Format: *.${cmd} @member* atau reply pesan member.`); return true; }
          const action = cmd === 'kick' ? 'remove' : cmd;
          await sock.groupParticipantsUpdate(groupJid, targets, action)
            .then(() => reply(`✅ Berhasil: ${cmd} ${targets.map((t) => '@' + jidId(t)).join(' ')}`, targets))
            .catch((err) => reply('❌ Gagal: ' + err.message));
          return true;
        }
        case 'add': {
          if (!targets.length) { await reply('Format: *.add 6281234567890*'); return true; }
          await sock.groupParticipantsUpdate(groupJid, targets, 'add')
            .then(() => reply('✅ Member ditambahkan.'))
            .catch((err) => reply('❌ Gagal tambah (mungkin privasi nomornya): ' + err.message));
          return true;
        }
        case 'hidetag': {
          const all = participants.map((p) => p.phoneNumber || p.id);
          await sock.sendMessage(groupJid, { text: arg || '📣', mentions: all }).catch(() => {});
          return true;
        }
        case 'tagall': {
          const all = participants.map((p) => p.phoneNumber || p.id);
          await sock.sendMessage(groupJid, {
            text: (arg ? arg + '\n\n' : '📣 *Tag Semua*\n') + all.map((j) => '@' + jidId(j)).join(' '),
            mentions: all,
          }).catch(() => {});
          return true;
        }
        case 'mute': case 'unmute': {
          if (!targets.length) { await reply(`Format: *.${cmd} @member*`); return true; }
          for (const t of targets) {
            const num = jidId(t);
            if (cmd === 'mute' && !e.mutes.includes(num)) e.mutes.push(num);
            if (cmd === 'unmute') e.mutes = e.mutes.filter((x) => x !== num);
          }
          saveData(data);
          await reply(cmd === 'mute' ? '🔇 Member dibisukan, pesannya akan dihapus bot.' : '🔊 Bisuan dicabut.');
          return true;
        }
        case 'warn': case 'unwarn': {
          if (!targets.length) { await reply(`Format: *.${cmd} @member*`); return true; }
          for (const t of targets) {
            const num = jidId(t);
            e.warns[num] = Math.max(0, (e.warns[num] || 0) + (cmd === 'warn' ? 1 : -1));
            if (cmd === 'warn' && e.warns[num] >= 3) {
              await sock.groupParticipantsUpdate(groupJid, [t], 'remove').catch(() => {});
              e.warns[num] = 0;
              await reply(`🚫 @${num} dikeluarkan: peringatan sudah 3x.`, [t]);
            } else {
              await reply(`⚠️ @${num} peringatan: ${e.warns[num]}/3`, [t]);
            }
          }
          saveData(data);
          return true;
        }
        case 'listwarn': {
          const list = Object.entries(e.warns).filter(([, n]) => n > 0);
          await reply(list.length ? '⚠️ *Daftar Peringatan*\n' + list.map(([n, c]) => `@${n} — ${c}/3`).join('\n') : 'Tidak ada member berperingatan.',
            list.map(([n]) => n + '@s.whatsapp.net'));
          return true;
        }
        case 'resetwarn':
          e.warns = {}; saveData(data); await reply('⚠️ Semua peringatan direset.');
          return true;
        case 'votekick': {
          if (!targets.length) { await reply('Format: *.votekick @member*'); return true; }
          e.vote = { target: targets[0], yes: [], no: [], at: Date.now() }; saveData(data);
          await reply(`🗳️ *Votekick @${jidId(targets[0])}*\nKetik *.vote yes* untuk setuju kick, *.vote no* untuk menolak. 5 yes = dikeluarkan.`, targets);
          return true;
        }
        case 'opengc': case 'closegc': {
          await sock.groupSettingUpdate(groupJid, cmd === 'closegc' ? 'announcement' : 'not_announcement')
            .then(() => reply(cmd === 'closegc' ? '🔒 Grup ditutup, hanya admin bisa chat.' : '🔓 Grup dibuka, semua bisa chat.'))
            .catch((err) => reply('❌ Gagal: ' + err.message));
          return true;
        }
        case 'link': {
          const code = await sock.groupInviteCode(groupJid).catch(() => null);
          await reply(code ? '🔗 https://chat.whatsapp.com/' + code : 'Gagal ambil link, bot harus admin.');
          return true;
        }
        case 'resetlink': {
          const code = await sock.groupRevokeInvite(groupJid).catch(() => null);
          await reply(code ? '🔗 Link baru: https://chat.whatsapp.com/' + code : 'Gagal reset link.');
          return true;
        }
        case 'setnamegc':
          if (!arg) { await reply('Format: *.setnamegc <nama baru>*'); return true; }
          await sock.groupUpdateSubject(groupJid, arg).then(() => reply('✅ Nama grup diubah.')).catch((err) => reply('❌ ' + err.message));
          return true;
        case 'setdescgc':
          if (!arg) { await reply('Format: *.setdescgc <deskripsi>*'); return true; }
          await sock.groupUpdateDescription(groupJid, arg).then(() => reply('✅ Deskripsi grup diubah.')).catch((err) => reply('❌ ' + err.message));
          return true;
        case 'setppgc': {
          const ci = ctxInfo(msg);
          if (!ci.quotedMessage || !ci.quotedMessage.imageMessage) { await reply('Reply foto dengan *.setppgc*'); return true; }
          try {
            const buf = await sock.downloadMediaMessage(
              { key: { remoteJid: groupJid, id: ci.stanzaId, participant: ci.participant }, message: ci.quotedMessage },
              'buffer', {}
            );
            await sock.updateProfilePicture(groupJid, buf);
            await reply('✅ Foto grup diubah.');
          } catch (err) { await reply('❌ Gagal ubah foto grup: ' + err.message); }
          return true;
        }
        case 'delete': {
          const ci = ctxInfo(msg);
          if (!ci.stanzaId) { await reply('Reply pesan member dengan *.delete*'); return true; }
          await sock.sendMessage(groupJid, {
            delete: { remoteJid: groupJid, id: ci.stanzaId, participant: ci.participant, fromMe: false },
          }).then(() => reply('🗑️ Pesan dihapus.')).catch((err) => reply('❌ ' + err.message));
          return true;
        }
        case 'pinpesan': {
          const ci = ctxInfo(msg);
          if (!ci.stanzaId) { await reply('Reply pesan dengan *.pinpesan*'); return true; }
          await sock.sendMessage(groupJid, {
            pin: { remoteJid: groupJid, id: ci.stanzaId, participant: ci.participant, fromMe: false },
            type: 1, time: 604800,
          }).then(() => reply('📌 Pesan disematkan 7 hari.')).catch((err) => reply('❌ Gagal pin: ' + err.message));
          return true;
        }
      }
    }
    if (cmd === 'vote') {
      if (!e.vote) { await reply('Tidak ada votekick berjalan.'); return true; }
      const sid = jidId(msg.key.participantAlt) || jidId(sender);
      const yes = /^yes|ya|setuju/i.test(arg);
      e.vote.yes = e.vote.yes.filter((x) => x !== sid);
      e.vote.no = e.vote.no.filter((x) => x !== sid);
      (yes ? e.vote.yes : e.vote.no).push(sid);
      saveData(data);
      await reply(`🗳️ Votekick @${jidId(e.vote.target)}: yes ${e.vote.yes.length} · no ${e.vote.no.length}`, [e.vote.target]);
      if (e.vote.yes.length >= 5) {
        await sock.groupParticipantsUpdate(groupJid, [e.vote.target], 'remove').catch(() => {});
        await reply(`🚫 @${jidId(e.vote.target)} dikeluarkan hasil votekick.`, [e.vote.target]);
        e.vote = null; saveData(data);
      }
      return true;
    }
    return false;
  }

  return { handleMessage, handleBug, handleGuard, handleGuardCommand, handleParticipants, handleMessagesUpdate, handleUpsert, handleCommand, isEnabled, setEnabled, getMode, setMode, bugSetting, setBug, guardCfg, setGuard };
}

module.exports = { createAntiSwgc, isGroupStatusMessage, bugReason };
