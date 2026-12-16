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
    if (node.contextInfo && node.contextInfo.isGroupStatus) return true;

    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') stack.push(value);
    }
  }
  return false;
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
  } = options;

  const log = (...a) => { if (debug) console.log('[antiswgc]', ...a); };
  const owners = ownerNumbers.map((n) => String(n).replace(/\D/g, ''));
  const data = loadData();
  const handled = new Map(); // messageId -> timestamp, anti proses dobel

  function groupSetting(groupJid) {
    const raw = data[groupJid];
    if (typeof raw === 'boolean') return { aktif: raw, mode: defaultMode };
    if (raw && typeof raw === 'object') {
      return {
        aktif: raw.aktif === true,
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
    data[groupJid] = { aktif: value === true, mode: getMode(groupJid) };
    saveData(data);
  }

  function setMode(groupJid, mode) {
    data[groupJid] = { aktif: true, mode: mode === 'kick' ? 'kick' : 'hapus' };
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
    // ketiga sendMessage, BUKAN isi pesan. Kalau ditaruh di isi pesan,
    // flag-nya diabaikan dan status grupnya tetap tembus.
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

    let lastError = null;
    let sent = 0;
    for (const [name, fn] of attempts) {
      try {
        await fn();
        sent++;
        log('hapus SWGC terkirim via', name);
      } catch (e) {
        lastError = e;
        log('hapus SWGC gagal via', name, '-', e.message);
      }
      // jeda kecil biar revoke-nya sempat diproses WhatsApp
      await new Promise((r) => setTimeout(r, 400));
    }
    if (!sent && lastError) throw lastError;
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
      const acted = await handleMessage(sock, msg);
      if (!acted) rest.push(msg);
    }
    return rest;
  }

  /**
   * Perintah .antiswgc on/off/status.
   * Panggil dengan teks pesan; return true kalau perintah ini yang jalan.
   */
  async function handleCommand(sock, msg, text) {
    const match = /^[.!#/]antiswgc(?:\s+(on|off|status|hapus|kick))?\s*$/i.exec(
      String(text || '').trim()
    );
    if (!match) return false;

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

    const arg = (match[1] || 'status').toLowerCase();
    if (arg === 'on') setEnabled(groupJid, true);
    if (arg === 'off') setEnabled(groupJid, false);
    if (arg === 'hapus' || arg === 'kick') setMode(groupJid, arg);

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

  return { handleMessage, handleUpsert, handleCommand, isEnabled, setEnabled, getMode, setMode };
}

module.exports = { createAntiSwgc, isGroupStatusMessage };
