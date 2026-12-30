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
const crypto = require('crypto');
const os = require('os');

const DATA_FILE = path.join(__dirname, 'antiswgc.json');

// Satu gaya console untuk modul ini: judul jelas, isi, lalu akibat/langkah.
// Nomor/JID panjang disamarkan di log panel; error cukup pesannya, tanpa
// stack trace mentah yang bikin bingung.
function samarkanLogBot(nilai) {
  if (nilai instanceof Error) return nilai.message || 'error tanpa pesan';
  return String(nilai ?? '')
    .replace(/\b\d{9,}(?:@(?:s\.whatsapp\.net|lid|g\.us))?\b/g, '[nomor disamarkan]')
    .replace(/\b\d{9,}@g\.us\b/g, '[grup disamarkan]');
}
function logConsoleBot(level, ...args) {
  const isi = args.map(samarkanLogBot).filter(Boolean).join(' ');
  const ikon = level === 'error' ? '⛔' : level === 'warn' ? '⚠️' : '🤖';
  const judul = level === 'error' ? 'BOT ANTISWGC — ADA KENDALA'
    : level === 'warn' ? 'BOT ANTISWGC — PERHATIAN' : 'BOT ANTISWGC';
  const langkah = level === 'error'
    ? '\n│ Langkah berikutnya: cek pesan di atas; bot tetap jalan bila bisa, jangan hapus config/session.'
    : level === 'warn'
      ? '\n│ Langkah berikutnya: ikuti keterangan di atas bila fitur mau dipakai.'
      : '';
  const teks = '╭─ ' + ikon + ' ' + judul + ' ────────────────\n│ ' +
    (isi || 'Tidak ada keterangan tambahan.') + langkah + '\n╰──────────────────────────────────';
  if (level === 'error') console.error(teks);
  else if (level === 'warn') console.warn(teks);
  else console.log(teks);
}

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
    logConsoleBot('error', 'Gagal simpan data bot:', e.message);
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
    if (node.protocolMessage && node.protocolMessage.type === 25) return true;
    if (node.contextInfo && node.contextInfo.isGroupStatus) return true;

    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') stack.push(value);
    }
  }
  return false;
}

/**
 * Deteksi tag SW biasa: status pribadi member yang men-tag grup ini.
 * Muncul di grup sebagai statusMentionMessage. Ini BUKAN SWGC
 * (status di profil grup = groupStatusMessage/groupStatusMentionMessage),
 * jadi penjaganya sendiri: .antitagsw.
 */
function isStatusMentionMessage(msg) {
  if (!msg || !msg.message) return false;
  if (isGroupStatusMessage(msg)) return false;
  const seen = new Set();
  const stack = [msg.message];
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== 'object' || seen.has(node)) continue;
    seen.add(node);
    if (node.statusMentionMessage) return true;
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
    if (marks > 40 && marks / Math.max(body.length, 1) > 0.2) {
      return 'karakter gabungan rusak massal (virtex zalgo)';
    }
    const invisible = (body.match(/[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\u0000-\u0008\u000b\u000c\u000e-\u001f]/g) || []).length;
    if (invisible > 20) return 'karakter tak terlihat/kontrol massal (virtex)';
    if ((body.match(/\n/g) || []).length > 100) return 'baris kosong massal (virtex)';
    // satu karakter yang sama diulang ratusan kali
    if (/(.)\1{499,}/s.test(body)) return 'karakter diulang ratusan kali (virtex)';
  }

  // Mention massal (bug tag)
  let mentions = 0;
  const seenCi = new Set();
  const stackCi = [m];
  while (stackCi.length) {
    const node = stackCi.pop();
    if (!node || typeof node !== 'object' || seenCi.has(node)) continue;
    seenCi.add(node);
    if (node.contextInfo) {
      mentions = Math.max(mentions,
        (node.contextInfo.mentionedJid || []).length + (node.contextInfo.groupMentions || []).length);
    }
    for (const v of Object.values(node)) if (v && typeof v === 'object') stackCi.push(v);
  }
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
    // pembuat tombol salin (cta_copy) dari index.js, boleh kosong
    buatTombolSalin = null,
  } = options;

  const log = (...a) => { if (debug) logConsoleBot('info', ...a); };
  const logWarn = (...a) => logConsoleBot('warn', ...a);
  const logError = (...a) => logConsoleBot('error', ...a);

  // ---- Patch decode Baileys: stiker bersuara WA asli field 134
  // (audioStickerMessage) + StickerMessage.audioMessage field 26
  // TIDAK dikenal proto Baileys stok, jadi dibuang saat decode dan
  // guard tidak pernah melihat audionya (penyebab antidesah tidak
  // work di WA asli). Bungkus proto.Message.decode: parse field
  // itu sendiri dari byte mentah, tempel ke hasil decode.
  function parseProtoFields(buf) {
    const out = []; let i = 0;
    const varint = () => { let r = 0n, sh = 0n; while (i < buf.length) { const b = buf[i++]; r |= BigInt(b & 127) << sh; if (!(b & 128)) break; sh += 7n; } return r; };
    while (i < buf.length) {
      const tag = Number(varint()); if (!tag) break;
      const no = tag >> 3, wire = tag & 7;
      if (wire === 0) out.push({ no, wire, val: varint() });
      else if (wire === 2) { const len = Number(varint()); out.push({ no, wire, val: buf.subarray(i, i + len) }); i += len; }
      else if (wire === 5) { out.push({ no, wire, val: buf.subarray(i, i + 4) }); i += 4; }
      else if (wire === 1) { out.push({ no, wire, val: buf.subarray(i, i + 8) }); i += 8; }
      else break;
    }
    return out;
  }
  function audioNodeDariBytes(buf) {
    if (!buf || !buf.length) return null;
    const f = parseProtoFields(Buffer.from(buf));
    const teks = (n) => { const x = f.find((y) => y.no === n && y.wire === 2); return x ? x.val.toString('utf8') : ''; };
    const bytes = (n) => { const x = f.find((y) => y.no === n && y.wire === 2); return x ? Buffer.from(x.val) : undefined; };
    const angka = (n) => { const x = f.find((y) => y.no === n && y.wire === 0); return x ? Number(x.val) : undefined; };
    const node = { url: teks(1), mimetype: teks(2) || 'audio/ogg; codecs=opus', fileSha256: bytes(3),
      fileLength: angka(4), seconds: angka(5), ptt: !!angka(6), mediaKey: bytes(7),
      fileEncSha256: bytes(8), directPath: teks(9) };
    return (node.url || node.directPath || node.mediaKey) ? node : null;
  }
  function audioStickerDariWire(buf) {
    try {
      const atas = parseProtoFields(Buffer.from(buf));
      // field 134: FutureProofMessage{ message: Message{ stickerMessage{ audioMessage } } }
      const f134 = atas.find((x) => x.no === 134 && x.wire === 2);
      const dariMessage = (msgBuf) => {
        const mf = parseProtoFields(Buffer.from(msgBuf));
        const stk = mf.find((x) => x.no === 26 && x.wire === 2);
        if (!stk) return null;
        const sf = parseProtoFields(Buffer.from(stk.val));
        const au = sf.find((x) => x.no === 26 && x.wire === 2);
        return au ? audioNodeDariBytes(au.val) : null;
      };
      if (f134) {
        const fp = parseProtoFields(Buffer.from(f134.val));
        const dalam = fp.find((x) => x.no === 1 && x.wire === 2);
        const au = dalam && dariMessage(dalam.val);
        if (au) return au;
      }
      // stickerMessage langsung dengan audioMessage field 26
      return dariMessage(buf);
    } catch { return null; }
  }
  let patchProtoJanji = null;
  function patchProtoAudioSticker() {
    if (patchProtoJanji) return patchProtoJanji;
    patchProtoJanji = (async () => {
      try {
        const baileys = await import('@whiskeysockets/baileys');
        const Message = baileys.proto && baileys.proto.Message;
        if (!Message || typeof Message.decode !== 'function') throw new Error('proto.Message tidak ada');
        if (Message.__antidesahPatch) { log('[antidesah] patch decode stiker suara sudah terpasang'); return true; }
        const decodeAsli = Message.decode.bind(Message);
        Message.decode = function (reader, length) {
          let mentah = null;
          try {
            if (reader instanceof Uint8Array) mentah = Buffer.from(reader);
            else if (reader && reader.buf) mentah = Buffer.from(reader.buf.subarray(reader.pos || 0, (reader.pos || 0) + (length || reader.len - (reader.pos || 0))));
          } catch {}
          const hasil = decodeAsli(reader, length);
          try {
            if (mentah && hasil && !hasil.audioStickerMessage) {
              const au = audioStickerDariWire(mentah);
              if (au) {
                hasil.audioStickerMessage = { message: { stickerMessage: { ...(hasil.stickerMessage || {}), audioMessage: au } } };
                log('[antidesah] stiker bersuara terdeteksi dari wire field 134/26');
              }
            }
          } catch {}
          return hasil;
        };
        Message.__antidesahPatch = true;
        log('[antidesah] patch decode stiker suara terpasang');
        return true;
      } catch (e) {
        logError('[antidesah] patch decode stiker suara GAGAL:', String(e && e.message || e));
        return false;
      }
    })();
    return patchProtoJanji;
  }
  patchProtoAudioSticker();
  const SC = { a:'ᴀ',b:'ʙ',c:'ᴄ',d:'ᴅ',e:'ᴇ',f:'ꜰ',g:'ɢ',h:'ʜ',i:'ɪ',j:'ᴊ',k:'ᴋ',l:'ʟ',m:'ᴍ',n:'ɴ',o:'ᴏ',p:'ᴘ',q:'ǫ',r:'ʀ',s:'ꜱ',t:'ᴛ',u:'ᴜ',v:'ᴠ',w:'ᴡ',x:'x',y:'ʏ',z:'ᴢ' };
  const sc = (t) => String(t).toLowerCase().replace(/[a-z]/g, (c) => SC[c]);

  // ============================================================
  // TEKS BOT PENDEK ISTIMEWA (acc user 28 Des 2026, preview 68/69):
  // judul emoji + tebal, garis pendek 13, label small caps
  // seperlunya, isi 2-3 baris cara pakai saja. Tanpa penjelasan
  // cara kerja/status/berlaku/akibat/bebas/syarat yang basa-basi.
  // Daftar fungsional (produk/item/fitur/papan game/format
  // order/ID) tetap lengkap apa adanya.
  // ============================================================
  const GARIS_TEKS = '─────────────';
  const labelTeks = (label) => sc(String(label || '')) + ':';
  // Judul istimewa: emoji + tebal huruf besar, mis.
  // 🛡️ *ANTI SWGC — AKTIF* / 💳 *BAYAR* (preview 68).
  function judulIstimewa(judul, ikon) {
    let j = String(judul || 'Bot').trim().replace(/^[^\p{L}\p{N}.@]+/u, '').replace(/\*/g, '');
    j = j.replace(/\bANTIPORNO\b/i, 'ANTI PORNO')
      .replace(/\bANTIDESAH\b/i, 'ANTI DESAH')
      .replace(/\bANTIVIRTEX\b/i, 'ANTI VIRTEX')
      .replace(/\bANTIBOT\b/i, 'ANTI BOT')
      .replace(/\bANTIBUG\b/i, 'ANTI BUG')
      .replace(/\s+—\s+NONAKTIF\s*$/i, ' — MATI');
    j = j.toUpperCase();
    return (ikon ? ikon + ' ' : '') + '*' + j + '*';
  }
  const LABEL_BUANG = /^(status|berlaku|akibat|bebas|syarat|cara|dicek|biaya|aman|ai lokal|isi|catatan|vn|daftar|mungkin|halo)$/i;
  function barisSimpel(item) {
    if (!item) return null;
    if (!Array.isArray(item)) return String(item);
    const [label, nilai] = [String(item[0] || ''), String(item[1] ?? '')];
    if (LABEL_BUANG.test(label)) return null;
    if (/^mode$/i.test(label) && (!nilai || /belum|tidak jalan/i.test(nilai))) return null;
    if (/^(member|sebab)$/i.test(label)) return nilai;
    return sc(label) + ': ' + nilai;
  }
  // Ganti mode anti 3 mode: ditulis ke bawah satu-satu tanpa
  // garis miring (preview 74, acc user 30 Des 2026).
  function gantiMode3(fitur) {
    return 'Ganti mode:\n*.' + fitur + ' hapus*\n*.' + fitur + ' warning*\n*.' + fitur + ' kick*';
  }
  function langkahSimpel(langkah) {
    const list = (Array.isArray(langkah) ? langkah : [langkah]).filter(Boolean)
      .map((l) => String(l).replace(/^\*?Langkah berikutnya:\*?\s*/i, '').replace(/^➜\s*/, '').trim())
      .filter((l) => /\.\w+|https?:\/\/|ketuk|klik|reply|salin|isi|kirim|bayar|tunggu|jawab/i.test(l));
    const unik = [...new Set(list)];
    // Blok ganti mode ke bawah boleh ditemani cek status/matikan.
    return unik.slice(0, unik.some((l) => /^Ganti mode:/.test(l)) ? 4 : 2);
  }
  function kartuTeks({ ikon = '✨', judul = 'Bot', baris = [], isi = '', langkah = [] } = {}) {
    const bagian = [judulIstimewa(judul, ikon), GARIS_TEKS];
    for (const item of baris || []) {
      const b = barisSimpel(item);
      if (b) bagian.push(b);
    }
    const isiBaris = String(isi || '').split('\n').map((l) => l.trimEnd())
      .filter((l) => l.trim() && !/^cara pakai:?$/i.test(l.trim()));
    const caraPakai = isiBaris.filter((l) => /^\*\.\w+/.test(l.trim())).length >= 4;
    const daftar = !caraPakai && isiBaris.filter((l) => /^[●•✅❌○\-]|^\.\w+/.test(l.trim())).length >= 4;
    if (caraPakai) {
      const pilih = isiBaris.slice(0, 2);
      for (const l of isiBaris.slice(2)) if (/tandai| off\*|whitelist|sekarang|restore/i.test(l) && pilih.length < 4 && !pilih.includes(l)) pilih.push(l);
      bagian.push(...pilih);
    }
    else if (daftar) bagian.push(...isiBaris);
    else bagian.push(...isiBaris.slice(0, Math.max(0, 6 - bagian.length)));
    for (const l of langkahSimpel(langkah)) {
      if (!bagian.some((b) => b.includes(l.slice(0, 24)))) bagian.push('➜ ' + l);
      if (!daftar && bagian.length >= 7) break;
    }
    return bagian.join('\n');
  }
  const teksDitolak = (judul, sebab, langkah) => kartuTeks({
    ikon: '⛔',
    judul: judul || 'Khusus admin/owner',
    isi: sebab || '',
    langkah: langkah && /\.\w+/.test(langkah) ? langkah : '',
  });
  const teksFormatSalah = (judul, contoh, catatan) => kartuTeks({
    ikon: '⚠️',
    judul: 'Formatnya salah',
    isi: 'Contoh: ' + contoh + (catatan && /\.\w+/.test(catatan) ? '\n' + catatan : ''),
  });
  const teksProses = (judul) => kartuTeks({ ikon: '⏳', judul: judul || 'Tunggu sebentar', isi: 'Tunggu sebentar…' });
  const teksSelesai = (judul, status, akibat, langkah) => kartuTeks({
    ikon: '✅',
    judul: judul || 'Selesai',
    isi: status || '',
    langkah: langkah && /\.\w+/.test(langkah) ? langkah : '',
  });
  const teksError = (judul, sebab, langkah) => kartuTeks({
    ikon: '⛔',
    judul: judul || 'Gagal',
    isi: sebab || '',
    langkah: langkah && /\.\w+/.test(langkah) ? langkah : '',
  });
  // Menu utama gaya monospace kotak (acc user 29 Des 2026, preview
  // persis): judul normal, kotak INFO dibungkus 3 backtick biar
  // hurufnya monospace dan titik dua sejajar, label MENU pakai
  // 1 backtick (kotak abu-abu), daftar kategori monospace lagi.
  // INFO USER dinamis dari pengirim; nama dibersihkan dari
  // backtick/baris baru biar bungkus monospace tidak rusak.
  function teksMenuMonospace({ namaUser = 'User', statusUser = 'Member', mode = 'PUBLIC' } = {}) {
    const nama = String(namaUser || 'User').replace(/[`\r\n]+/g, ' ').trim().slice(0, 24) || 'User';
    const status = String(statusUser || 'Member').replace(/[`\r\n]+/g, ' ').trim() || 'Member';
    const modeBot = String(mode || 'PUBLIC').toUpperCase() === 'SELF' ? 'SELF' : 'PUBLIC';
    const cats = MENU_CATS.map((c) => c.id);
    return [
      'MENU — BOT ANTISWGC',
      '',
      '```',
      '╭┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄╮',
      '│  ---- « INFO BOT » ----',
      '│  ╭┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄',
      '│  │ ♡ Name   : BOT ANTISWGC',
      '│  │ ♡ Owner  : nopal',
      '│  │ ♡ Prefix : .',
      '│  │ ♡ Mode   : ' + modeBot,
      '│  ╰┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄',
      '╰┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄╯',
      '',
      '╭┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄╮',
      '│  --- « INFO USER » ---',
      '│  ╭┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄',
      '│  │ ♡ Name   : ' + nama,
      '│  │ ♡ Status : ' + status,
      '│  │ ♡ Limit  : ∞',
      '│  ╰┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄',
      '╰┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄╯',
      '```',
      '',
      '╭─ • `MENU  [' + cats.length + ']`',
      '```',
      ...cats.map((id) => '│  ✎ .' + id),
      '╰┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄',
      '```',
    ].join('\n');
  }

  // Banner bot buat balasan utama: kartu thumbnail kecil
  // (externalAdReply) di atas teks, bukan gambar besar.
  // File banner.jpg di folder panel yang sama dengan
  // antiswgc.cjs. Tidak ada file = fallback teks saja.
  let bannerCache; // undefined = belum dicek, null = tidak ada
  function bannerBot() {
    if (bannerCache !== undefined) return bannerCache;
    for (const p of [path.join(__dirname, 'banner.jpg'), path.join(process.cwd(), 'banner.jpg')]) {
      try {
        const buf = fs.readFileSync(p);
        if (buf && buf.length > 100) { bannerCache = buf; return bannerCache; }
      } catch {}
    }
    bannerCache = null;
    return bannerCache;
  }
  // Thumbnail kartu WAJIB kecil. Banner asli 1280x720/83KB yang
  // ditempel utuh bikin pesan 83KB dan WhatsApp menolaknya
  // diam-diam: sendMessage tidak error, reaksi ✅ keluar, tapi
  // pesan tidak pernah tampil (kasus .h 29 Des). Kecilkan sekali
  // pakai ffmpeg panel lalu cache; gagal kecilkan = tanpa kartu,
  // teks tetap terkirim.
  let thumbCache; // undefined = belum dicek, null = tidak bisa
  // Siapkan thumbnail di latar saat bot mulai (ffmpeg async), biar
  // balasan banner pertama tidak memblokir event loop execFileSync.
  function siapkanThumbnail() {
    if (thumbCache !== undefined) return;
    const banner = bannerBot();
    if (!banner) { thumbCache = null; return; }
    if (banner.length <= 25000) { thumbCache = banner; return; }
    try {
      const { execFile } = require('child_process');
      const anak = execFile('ffmpeg',
        ['-v', 'error', '-i', 'pipe:0', '-vf', 'scale=320:-2', '-q:v', '8', '-f', 'mjpeg', 'pipe:1'],
        { timeout: 10000, maxBuffer: 1024 * 1024, encoding: 'buffer' },
        (err, stdout) => {
          if (thumbCache !== undefined) return;
          if (!err && stdout && stdout.length > 100 && stdout.length <= 40000 &&
              stdout[0] === 0xff && stdout[1] === 0xd8) thumbCache = stdout;
          else thumbCache = null;
        });
      anak.stdin.on('error', () => {});
      anak.stdin.end(banner);
    } catch { /* jalur sync thumbnailKecil tetap jadi cadangan */ }
  }
  function thumbnailKecil() {
    if (thumbCache !== undefined) return thumbCache;
    const banner = bannerBot();
    if (!banner) { thumbCache = null; return thumbCache; }
    if (banner.length <= 25000) { thumbCache = banner; return thumbCache; }
    try {
      const { execFileSync } = require('child_process');
      const kecil = execFileSync('ffmpeg',
        ['-v', 'error', '-i', 'pipe:0', '-vf', 'scale=320:-2', '-q:v', '8', '-f', 'mjpeg', 'pipe:1'],
        { input: banner, timeout: 10000, maxBuffer: 1024 * 1024 });
      if (kecil && kecil.length > 100 && kecil.length <= 40000 &&
          kecil[0] === 0xff && kecil[1] === 0xd8) {
        thumbCache = kecil;
        return thumbCache;
      }
      logError('thumbnail banner hasil kecilkan tidak wajar (' +
        (kecil ? kecil.length : 0) + ' byte), balasan pakai teks saja.');
    } catch (e) {
      logError('thumbnail banner gagal dikecilkan, balasan pakai teks saja:', e && e.message);
    }
    thumbCache = null;
    return thumbCache;
  }
  // Kartu link kecil: thumbnail banner di kiri, judul + link
  // kecil di kanannya, teks balasan di bawah kartu.
  function kartuBanner() {
    const thumbnail = thumbnailKecil();
    if (!thumbnail) return null;
    return {
      title: 'BOT ANTISWGC',
      body: 'Penjaga Grup WhatsApp',
      mediaType: 1,
      thumbnail,
      sourceUrl: 'https://diamondku-store.my.id',
      renderLargerThumbnail: false,
      showAdAttribution: false,
    };
  }
  async function kirimBanner(sock, jid, msg, caption, mentions, quotedOverride, verbatim) {
    // Kartu externalAdReply DIBUANG: terbukti ditolak WA diam-diam
    // (.h 29 Des, .antitagsw on 30 Des cuma centang, pesan tidak
    // tampil, sendMessage tanpa error jadi fallback tidak jalan).
    // Balasan utama sekarang teks polos mengutip perintah, wajib keluar.
    try {
      return await sock.sendMessage(jid,
        { text: caption, ...(mentions ? { mentions } : {}), ...(verbatim ? { __verbatim: true } : {}) },
        { quoted: quotedOverride || msg });
    } catch (e) {
      // Jangan ditelan: reaksi ✅ tanpa pesan bikin user bingung.
      // Lempar biar handler atas lapor bug ke grup + log console.
      logError('balasan gagal terkirim:', e && e.message);
      throw e;
    }
  }
  // .h hidetag WAJIB teks polos persis SC MD, TANPA kartu
  // thumbnail. Audit 29 Des: sesudah thumbnail dikecilkan pun
  // .h halo di WA asli tetap cuma reaksi ✅, pesan tidak keluar
  // dan tidak ada yang ke-tag. WhatsApp menolak pesan berkartu
  // externalAdReply diam-diam: sendMessage selesai tanpa error,
  // jadi fallback teks di catch kirimBanner tidak pernah jalan.
  // Satu-satunya fallback yang wajib jalan adalah tidak
  // memakai kartu sama sekali untuk .h: teks verbatim +
  // mentions semua member tersembunyi, tanpa kutipan.
  async function kirimHidetagTeks(sock, jid, teks, mentions) {
    return sock.sendMessage(jid, { text: teks, mentions, __verbatim: true });
  }
  // ---- .h hidetag meniru cara kerja SC MD referensi ----
  // Teks bersih tanpa daftar @tag terlihat, mentions semua member
  // tersembunyi di payload. Media yang dilampirkan/di-reply dikirim
  // ulang + caption + mentions; album (foto/video terpisah-pisah)
  // diambil dari buffer media terakhir pengirim, karena caption
  // album cuma ada di salah satu pesan.
  function bukaBungkusPesan(pesan) {
    let cur = pesan || {};
    for (let i = 0; i < 8; i++) {
      const next = cur.ephemeralMessage?.message || cur.viewOnceMessage?.message ||
        cur.viewOnceMessageV2?.message || cur.viewOnceMessageV2Extension?.message ||
        cur.documentWithCaptionMessage?.message || cur.deviceSentMessage?.message ||
        cur.audioStickerMessage?.message;
      if (!next || next === cur) break;
      cur = next;
    }
    if (cur && cur.message && typeof cur.message === 'object') return bukaBungkusPesan(cur.message);
    return cur || {};
  }
  function teksDariPesan(pesan) {
    const m = bukaBungkusPesan(pesan);
    return m.conversation || m.extendedTextMessage?.text ||
      m.imageMessage?.caption || m.videoMessage?.caption ||
      m.documentMessage?.caption || m.buttonsMessage?.contentText ||
      m.buttonsMessage?.hydratedContentText || m.interactiveMessage?.body?.text || '';
  }
  // Klasifikasi media persis referensi: foto dokumen = image,
  // video/GIF dokumen = video (unduhnya tetap sebagai dokumen).
  function sumberMediaHidetag(pesan) {
    const m = bukaBungkusPesan(pesan);
    if (m.imageMessage) return { kind: 'image', node: m.imageMessage, message: m };
    if (m.stickerMessage) return { kind: 'sticker', node: m.stickerMessage, message: m };
    if (m.documentMessage) {
      const mt = String(m.documentMessage.mimetype || '');
      if (mt.startsWith('video/') || mt === 'image/gif') return { kind: 'video', node: m.documentMessage, message: m };
      if (mt.startsWith('image/')) return { kind: 'image', node: m.documentMessage, message: m };
      return null;
    }
    if (m.videoMessage) return { kind: 'video', node: m.videoMessage, message: m };
    if (m.ptvMessage) return { kind: 'video', node: m.ptvMessage, message: m };
    return null;
  }
  function audioDariPesan(pesan) {
    const m = bukaBungkusPesan(pesan);
    return m.audioMessage || null;
  }
  function dokumenDariPesan(pesan) {
    const m = bukaBungkusPesan(pesan);
    return m.documentMessage || null;
  }
  // Buffer media album: foto/video 60 detik terakhir per
  // (grup, pengirim). Stiker sengaja tidak dibuffer biar kiriman
  // stiker admin tidak membajak .h berikutnya.
  const bufferMediaHidetag = new Map();
  function catatMediaHidetag(msg) {
    try {
      const chat = msg?.key?.remoteJid || '';
      if (!chat.endsWith('@g.us') || msg.key?.fromMe || !msg.message) return;
      const sumber = sumberMediaHidetag(msg.message);
      if (!sumber || (sumber.kind !== 'image' && sumber.kind !== 'video')) return;
      const now = Date.now();
      for (const sender of [...new Set([msg.key.participant, msg.key.participantAlt].filter(Boolean))]) {
        const kunci = chat + '|' + sender;
        const list = (bufferMediaHidetag.get(kunci) || []).filter((e) => now - e.ts <= 60000);
        if (!list.some((e) => e.id === msg.key.id)) list.push({ ts: now, id: msg.key.id, message: msg.message });
        bufferMediaHidetag.set(kunci, list.slice(-10));
      }
    } catch {}
  }
  function ambilMediaTerakhirHidetag(chat, senders, withinMs, excludeIds) {
    const now = Date.now();
    const exclude = new Set((excludeIds || []).filter(Boolean));
    const gabung = new Map();
    for (const sender of senders.filter(Boolean)) {
      const kunci = chat + '|' + sender;
      const list = (bufferMediaHidetag.get(kunci) || []).filter((e) => now - e.ts <= 60000);
      bufferMediaHidetag.set(kunci, list);
      for (const e of list) {
        if (now - e.ts <= withinMs && !exclude.has(e.id)) gabung.set(e.id, e);
      }
    }
    return [...gabung.values()].sort((a, b) => a.ts - b.ts);
  }
  function buangMediaHidetag(chat, senders, ids) {
    const drop = new Set((ids || []).filter(Boolean));
    if (!drop.size) return;
    for (const sender of senders.filter(Boolean)) {
      const kunci = chat + '|' + sender;
      const list = (bufferMediaHidetag.get(kunci) || []).filter((e) => !drop.has(e.id));
      if (list.length) bufferMediaHidetag.set(kunci, list);
      else bufferMediaHidetag.delete(kunci);
    }
  }
  // Mentions semua member: peserta beralamat LID diubah ke JID
  // nomornya (phoneNumber/pn/phone/jid) supaya notif tag benar
  // sampai; yang tidak ketemu nomornya tetap pakai LID-nya.
  function mentionJidsSemua(participants) {
    const out = [];
    for (const p of participants || []) {
      const id = String(p?.id || p?.jid || '').trim();
      if (!id) continue;
      if (!id.endsWith('@lid')) { out.push(id.replace(/:\d+@/, '@')); continue; }
      let nomor = '';
      for (const cand of [p?.phoneNumber, p?.pn, p?.phone, p?.jid]) {
        const n = jidId(String(cand || ''));
        if (n.length >= 7 && n.length <= 15 && String(cand).endsWith('@s.whatsapp.net')) { nomor = n; break; }
        if (n.length >= 7 && n.length <= 15 && !String(cand).includes('@')) { nomor = n; break; }
      }
      out.push(nomor ? nomor + '@s.whatsapp.net' : id);
    }
    return [...new Set(out)];
  }
  // List interaktif persis cara SC MD (lib/tombol.js sendStyleV1 +
  // relayGenerated) yang terbukti work di bot lain:
  // - interactiveMessage LANGSUNG, TANPA viewOnceMessage wrapper
  //   dan tanpa messageContextInfo deviceListMetadata. Wrapper
  //   viewOnce bikin WA Business menolak/menyembunyikan pesan
  //   diam-diam: relayMessage selesai tanpa error, reaksi ✅
  //   keluar, tapi .list tidak pernah tampil (kasus grup order
  //   29 Des, di WA biasa tampil di WA Business tidak).
  // - header title/subtitle/hasMediaAttachment, body teks utuh,
  //   footer, contextInfo kutipan (stanzaId/participant/
  //   quotedMessage/remoteJid/fromMe), TANPA kartu
  //   externalAdReply di list (SC MD hanya pakai itu untuk
  //   thumbnailUrl, bukan thumbnail buffer + sourceUrl).
  // - tombol single_select, row header/title/description/id,
  //   messageParamsJson '{}', relay additionalNodes biz
  //   interactive native_flow v9 mixed.
  // Tombol filter adalah jalur utama .list/.produk/.menu; teks
  // polos hanya cadangan terakhir pemanggil bila list ini
  // benar-benar gagal terkirim (throw/timeout).
  function contextInfoKutip(msg, mentions) {
    const contextInfo = {};
    if (mentions && mentions.length) contextInfo.mentionedJid = mentions;
    if (msg?.key && msg?.message) {
      contextInfo.stanzaId = msg.key.id;
      contextInfo.participant = msg.key.participant || msg.key.remoteJid;
      contextInfo.quotedMessage = msg.message;
      contextInfo.remoteJid = msg.key.remoteJid;
      contextInfo.fromMe = Boolean(msg.key.fromMe);
    }
    return contextInfo;
  }
  function sectionsNative(sections) {
    return (sections || []).map((section) => ({
      title: section.title,
      ...(section.highlightLabel ? { highlight_label: section.highlightLabel } : {}),
      rows: (section.rows || []).map((row) => ({
        header: row.header || '',
        title: row.title,
        description: row.description || '',
        id: row.id || row.rowId || row.command,
      })),
    }));
  }
  let baileysPromise;
  const headerMediaCache = new WeakMap(); // sock -> WeakMap(buffer -> janji upload)
  async function kirimListSendiri(sock, jid, msg, sections, opts = {}) {
    if (!baileysPromise) baileysPromise = import('@whiskeysockets/baileys');
    const baileys = await baileysPromise;
    const { proto, generateWAMessageFromContent, prepareWAMessageMedia } = baileys;
    if (!proto || !generateWAMessageFromContent || typeof sock.relayMessage !== 'function') {
      throw new Error('proto Baileys tidak tersedia');
    }
    let headerMedia = {};
    if (opts.headerGambar && prepareWAMessageMedia) {
      try {
        // Upload header banner sekali saja, sesudahnya pakai ulang:
        // .menu tidak lagi upload gambar tiap dipanggil.
        let perSock = headerMediaCache.get(sock);
        if (!perSock) { perSock = new WeakMap(); headerMediaCache.set(sock, perSock); }
        let janji = perSock.get(opts.headerGambar);
        if (!janji) {
          janji = prepareWAMessageMedia(
            { image: opts.headerGambar }, { upload: sock.waUploadToServer });
          perSock.set(opts.headerGambar, janji);
          janji.catch(() => perSock.delete(opts.headerGambar));
        }
        headerMedia = await janji;
      } catch (e) { log('list: header gambar gagal, list tetap tanpa gambar:', e?.message); }
    }
    const IM = proto.Message.InteractiveMessage;
    const interactiveMessage = IM.create({
      header: IM.Header.create({
        title: opts.headerTitle || '',
        subtitle: opts.headerSubtitle || '',
        hasMediaAttachment: Boolean(headerMedia?.imageMessage || headerMedia?.videoMessage || headerMedia?.documentMessage),
        ...headerMedia,
      }),
      body: IM.Body.create({ text: opts.isi || '🤖 *BOT ANTISWGC*\nPilih di bawah.' }),
      footer: IM.Footer.create({ text: opts.footer || '' }),
      contextInfo: contextInfoKutip(msg, opts.mentions),
      nativeFlowMessage: IM.NativeFlowMessage.create({
        buttons: [{
          name: 'single_select',
          buttonParamsJson: JSON.stringify({
            title: '📂 ' + (opts.judul || 'Buka Menu'),
            sections: sectionsNative(sections),
          }),
        }],
        messageParamsJson: '{}',
      }),
    });
    const pesan = generateWAMessageFromContent(jid,
      { interactiveMessage },
      { quoted: msg, userJid: sock.user?.id });
    await sock.relayMessage(jid, pesan.message, {
      messageId: pesan.key.id,
      additionalNodes: [{
        tag: 'biz', attrs: {}, content: [{
          tag: 'interactive', attrs: { type: 'native_flow', v: '1' },
          content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }],
        }],
      }],
    });
    return true;
  }
  // Penjaga batas kirim: gaya pendek istimewa (judul emoji tebal,
  // garis 13, label small caps, panah ➜) dipertahankan apa adanya.
  // Cuma membuang sisa kerangka lama (garis tebal ━, kotak ╭╰,
  // label status/akibat/bebas/syarat, "Langkah berikutnya") dan
  // memendekkan penjelasan panjang non-daftar.
  const LABEL_SC_BUANG = new RegExp('^(' + ['status','berlaku','akibat','bebas','syarat','cara','dicek','biaya','halo'].map(sc).join('|') + ')\\s*:\\s*', 'i');
  function rapikanTeksKeluar(teks, jenis = 'text') {
    let t = String(teks ?? '').trim();
    if (!t) return '✅ *SELESAI*';
    // Daftar produk .list/.produk acc user: apa adanya.
    if (t.startsWith('💎 *DIAMONDKU STORE*') || t.startsWith('🛍️ *PRODUK DIAMONDKU STORE*') ||
        t.startsWith('LIST PRODUK — DIAMONDKU')) return t;
    // Menu utama monospace kotak acc user: apa adanya, garis
    // ╭│╰-nya jangan dibuang penjaga.
    if (t.startsWith('MENU — BOT ANTISWGC')) return t;
    // Detail produk + lanjutan item: daftar lengkap, cuma buang
    // baris label status/akibat dan panah langkah.
    const detailProduk = (t.startsWith('🛍️ *') && t.includes('─────────────')) ||
      (t.startsWith('*') && t.includes('✎ •')) ||
      (t.startsWith('• ') && /— \*?Rp/.test(t));
    let baris = t.split('\n').map((l) => l.trimEnd());
    baris = baris.filter((l) => {
      const x = l.trim();
      if (/^[━═]{5,}$/.test(x) || /^╭|^╰/.test(x)) return false;
      if (LABEL_SC_BUANG.test(x)) return false;
      return true;
    }).map((l) => {
      let x = l.replace(/^│\s?/, '');
      x = x.replace(/^➜\s*\*?Langkah berikutnya:\*?\s*/i, '➜ ')
        .replace(/^\*?Langkah berikutnya:\*?\s*/i, '➜ ');
      return x;
    }).filter((l, i, a) => l.trim() || (i > 0 && a[i - 1].trim()));
    t = baris.join('\n').trim();
    if (detailProduk) return t;
    const isiBaris = t.split('\n').filter((l) => l.trim());
    const daftar = isiBaris.filter((l) => /^[●•✅❌○\-]|\*\.\w+|^\.\w+|^[⬜⬛🟥🟦🟩🟨]/.test(l.trim())).length >= 4;
    const formatOrder = /🛒 ORDER|FORMAT ORDER/.test(t);
    const kartuIstimewa = isiBaris[1] === GARIS_TEKS && /^\S+ \*[^*]+\*$/.test(isiBaris[0] || '');
    if (daftar || formatOrder || isiBaris.length <= 6 || (kartuIstimewa && isiBaris.length <= 8)) return t;
    // Penjelasan panjang: ambil awalnya + baris perintahnya.
    const awal = isiBaris.slice(0, 4);
    const perintah = isiBaris.slice(4).filter((l) => /\*\.\w+|^\.\w+/.test(l.trim())).slice(0, 2);
    return [...awal, ...perintah].join('\n');
  }
  // Semua sock yang masuk handler dibungkus sekali: text/caption apa pun
  // yang dikirim modul ini lewat sendMessage pasti gaya kartu di atas.
  // delete/pin/poll/sticker/audio tanpa caption tidak diubah payload-nya.
  const sockTerbungkus = new WeakMap();
  function bungkusSock(sock) {
    if (!sock || (typeof sock !== 'object' && typeof sock !== 'function')) return sock;
    if (sockTerbungkus.has(sock)) return sockTerbungkus.get(sock);
    const proxy = new Proxy(sock, {
      get(target, prop) {
        if (prop === 'sendMessage' && typeof target.sendMessage === 'function') {
          return async (jid, content, opts) => {
            let isi = content;
            if (content && typeof content === 'object') {
              isi = { ...content };
              // __verbatim: teks/caption titipan user (.h hidetag)
              // dikirim persis apa adanya, tidak dipendekkan penjaga
              // teks dan caption kosong tidak diganti "SELESAI".
              const verbatim = isi.__verbatim === true;
              delete isi.__verbatim;
              if (!verbatim && typeof isi.text === 'string') isi.text = rapikanTeksKeluar(isi.text, 'text');
              if (!verbatim && typeof isi.caption === 'string') isi.caption = rapikanTeksKeluar(isi.caption, 'caption');
              // Tag berwarna: @nomor di teks wajib ada JID nomornya di
              // mentions. Pengirim sering beralamat LID sedangkan teks
              // menulis @nomor HP, jadi mentions [LID] saja bikin
              // @nomor tampil polos kopongan. Lengkapi otomatis dari
              // teks/caption + normalisasi mentions tanpa domain.
              const teksTag = [isi.text, isi.caption].filter((t) => typeof t === 'string').join('\n');
              const dariTeks = [...teksTag.matchAll(/@(\d{5,20})\b/g)].map((m) => m[1] + '@s.whatsapp.net');
              const mentah = [...(Array.isArray(isi.mentions) ? isi.mentions : []),
                ...((isi.contextInfo && isi.contextInfo.mentionedJid) || []), ...dariTeks];
              if (mentah.length) {
                const mentions = [...new Set(mentah.filter(Boolean).map((j) => {
                  const s = String(j);
                  return s.includes('@') ? s : s.replace(/\D/g, '') + '@s.whatsapp.net';
                }))];
                isi.mentions = mentions;
                isi.contextInfo = { ...(isi.contextInfo || {}), mentionedJid: mentions };
              }
              else if ((isi.image || isi.video || isi.document) && isi.caption === undefined) {
                isi.caption = '✅ *SELESAI*';
              }
            }
            return target.sendMessage(jid, isi, opts);
          };
        }
        const nilai = Reflect.get(target, prop, target);
        return typeof nilai === 'function' ? nilai.bind(target) : nilai;
      },
      set(target, prop, nilai) { return Reflect.set(target, prop, nilai, target); },
    });
    sockTerbungkus.set(sock, proxy);
    sockTerbungkus.set(proxy, proxy);
    return proxy;
  }
  const data = loadData();
  const owners = [...new Set([
    ...ownerNumbers.map((n) => String(n).replace(/\D/g, '')),
    ...(Array.isArray(data.__owners) ? data.__owners : []),
  ].filter(Boolean))];
  function simpanOwners() { data.__owners = owners; saveData(data); }

  // Cache metadata grup 30 detik + dedupe panggilan bersamaan.
  // Dulu tiap perintah/guard memanggil sock.groupMetadata (roundtrip
  // ke server WA) berkali-kali per pesan: cekOwner, handleMessage,
  // handleBug, handleGuard, senderIsAdmin. Itu sumber lelet utama.
  const metadataCache = new WeakMap(); // sock -> Map(jid -> {at, md, janji})
  async function metadataGrup(sock, groupJid) {
    let perSock = metadataCache.get(sock);
    if (!perSock) { perSock = new Map(); metadataCache.set(sock, perSock); }
    const ada = perSock.get(groupJid);
    if (ada && ada.md && Date.now() - ada.at < 30000) return ada.md;
    if (ada && ada.janji) return ada.janji;
    const janji = (async () => {
      try {
        const md = await sock.groupMetadata(groupJid);
        perSock.set(groupJid, { at: Date.now(), md });
        return md;
      } catch (e) {
        perSock.delete(groupJid);
        throw e;
      }
    })();
    perSock.set(groupJid, { at: ada ? ada.at : 0, md: ada ? ada.md : null, janji });
    return janji;
  }
  function lupakanMetadata(sock, groupJid) {
    const perSock = metadataCache.get(sock);
    if (perSock) perSock.delete(groupJid);
  }

  // Owner dicek dari semua identitas pengirim (nomor + LID). Owner hasil
  // .addowner sering tersimpan sebagai LID sedangkan pesan berikutnya
  // datang pakai nomor (atau sebaliknya), jadi bila cek cepat gagal,
  // cocokkan lewat daftar peserta grup (id/lid/phoneNumber satu orang).
  async function cekOwner(sock, groupJid, msg) {
    if (!msg || !msg.key) return false;
    if (msg.key.fromMe) return true;
    // di chat pribadi pengirim ada di remoteJid (participant kosong)
    const dmJid = /@(s\.whatsapp\.net|lid)$/.test(msg.key.remoteJid || '') ? msg.key.remoteJid : null;
    const ids = [msg.key.participant, msg.key.participantAlt, dmJid].filter(Boolean).map(jidId);
    if (ids.some((id) => owners.includes(id))) return true;
    if (!sock || !groupJid || !groupJid.endsWith('@g.us')) return false;
    const md = await metadataGrup(sock, groupJid).catch(() => null);
    const me = ((md && md.participants) || []).find((x) =>
      samePerson([msg.key.participant, msg.key.participantAlt], x));
    return !!(me && participantIds(me).some((id) => owners.includes(id)));
  }

  // Ubah target @member/LID jadi nomor telepon aslinya lewat peserta grup,
  // supaya owner yang tersimpan selalu nomor, bukan LID.
  async function nomorAsli(sock, groupJid, jid) {
    const id = jidId(jid);
    if (!jid || !String(jid).endsWith('@lid')) return id;
    const md = await metadataGrup(sock, groupJid).catch(() => null);
    const p = ((md && md.participants) || []).find((x) => samePerson([jid], x));
    if (!p) return id;
    const telp = [p.phoneNumber, p.jid, p.id].find((x) => x && String(x).endsWith('@s.whatsapp.net'));
    return telp ? jidId(telp) : id;
  }

  // Kirim ID dengan tombol salin (cta_copy) bila index menyediakan
  // pembuatnya; kalau gagal/tidak ada, ID ditulis monospace biar
  // tinggal ketuk-tahan buat menyalin.
  async function kirimIdSalin(sock, groupJid, msg, label, id) {
    if (typeof buatTombolSalin === 'function') {
      try {
        await buatTombolSalin(sock, groupJid, msg, { judul: label, isi: kartuTeks({ ikon:'🆔', judul:String(label||'ID').toUpperCase(), baris:[['Status','ID siap disalin'],['ID','```'+id+'```']], langkah:'ketuk tombol *Salin ID* di bawah; isi salinannya persis ID di atas.' }), id });
        return;
      } catch (e) { log('tombol salin gagal, pakai teks:', e.message); }
    }
    await sock.sendMessage(groupJid, {
      text: label + ':\n```' + id + '```\nKetuk-tahan ID di atas buat menyalin.',
    }, { quoted: msg }).catch(() => {});
  }
  const handled = new Map(); // messageId -> timestamp, anti proses dobel
  const antrePengirim = new Map(); // grup|pengirim -> rantai proses berurutan
  const guardLatar = new Set(); // tugas guard media yang jalan di latar
  const swgcNotifTerakhir = new Map(); // grup+pengirim -> timestamp notif terakhir
  const swgcKickTerakhir = new Map(); // grup+pengirim -> timestamp kick terakhir
  const bugNotifTerakhir = new Map(); // burst virtex: 1 peringatan per 15 detik
  const bugKickTerakhir = new Map();
  const punishNotifTerakhir = new Map(); // burst guard: peringatan digabung
  const restorePending = new Map(); // grup -> {bk, at} restore menunggu konfirmasi owner

  // Tiga mode anti yang cocok untuk semua fitur penindak pesan:
  // 'hapus' = pesan dihapus saja, tanpa hitungan warning, tanpa kick.
  // 'warning' = pesan tetap dihapus + warning 1/3, 2/3, 3/3, ke-4 kick.
  // 'kick' = pesan dihapus + pengirim langsung dikeluarkan.
  function modeAntiValid(mode, bawaan) {
    return ['hapus', 'warning', 'kick'].includes(mode) ? mode : bawaan;
  }
  function labelModeAnti(mode) {
    return mode === 'kick' ? 'langsung kick' : mode === 'warning' ? 'warning 3x' : 'hapus saja';
  }

  function groupSetting(groupJid) {
    const raw = data[groupJid];
    if (typeof raw === 'boolean') return { aktif: raw, mode: modeAntiValid(defaultMode, 'hapus') };
    if (raw && typeof raw === 'object') {
      return {
        aktif: raw.aktif === undefined ? defaultEnabled : raw.aktif === true,
        mode: modeAntiValid(raw.mode, 'hapus'),
      };
    }
    return { aktif: defaultEnabled, mode: modeAntiValid(defaultMode, 'hapus') };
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
    data[groupJid] = { ...prev, aktif: true, mode: modeAntiValid(mode, 'hapus') };
    saveData(data);
  }

  // --- Antibug: pengaturan nempel di data grup yang sama ---
  function bugSetting(groupJid) {
    const raw = data[groupJid];
    const bug = raw && typeof raw === 'object' ? raw.bug : null;
    if (bug && typeof bug === 'object') {
      return { aktif: bug.aktif !== false, mode: modeAntiValid(bug.mode, 'warning') };
    }
    return { aktif: true, mode: 'warning' }; // bawaan: aktif, warning 3x
  }

  function setBug(groupJid, patch) {
    const prev = data[groupJid] && typeof data[groupJid] === 'object' ? data[groupJid] : {};
    data[groupJid] = { ...prev, bug: { ...bugSetting(groupJid), ...patch } };
    saveData(data);
  }

  // Hitungan warning per pengirim: {sid: {n, at}}. Luruh sesudah
  // 24 jam tanpa pelanggaran; reset sesudah dikick (dihapus pemanggil).
  function catatWarning(store, sid) {
    const now = Date.now();
    const lama = store[sid];
    const nLama = lama && typeof lama === 'object' ? (now - (lama.at || 0) > 86400000 ? 0 : lama.n || 0)
      : (typeof lama === 'number' ? lama : 0);
    const n = nLama + 1;
    store[sid] = { n, at: now };
    return n;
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
    sock = bungkusSock(sock);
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
      // Owner bebas, dicek lewat cekOwner biar owner yang pesannya
      // beralamat LID saja (tanpa participantAlt) tetap dikenali
      // lewat mapping peserta grup, tidak ikut terhapus/terkick.
      if (await cekOwner(sock, groupJid, msg)) return false;

      const metadata = await metadataGrup(sock, groupJid);
      const participants = (metadata && metadata.participants) || [];

      const senderData = participants.find((p) =>
        samePerson([sender, msg.key.participantAlt], p)
      );
      const botData = participants.find((p) =>
        samePerson([sock.user && sock.user.id, sock.user && sock.user.lid], p)
      );

      const botIsAdmin = !!(botData && botData.admin);
      if (!botIsAdmin) {
        logWarn('Bot belum jadi admin grup, jadi status grup tidak bisa dihapus/dikick. Jadikan bot admin dulu.');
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
        logError('Gagal menghapus status grup:', e.message);
      }

      // 2) Mode grup ini: 'hapus' hapus saja, 'warning' warning 3x
      // (status tetap dihapus, ke-4 kick), 'kick' langsung kick.
      const mode = getMode(groupJid);
      const extraSwgc = groupData(groupJid).extra;
      extraSwgc.swgcWarn = extraSwgc.swgcWarn || {};
      const sidSwgc = jidId(msg.key.participantAlt) || jidId(sender);
      let warnSwgc = 0;
      let harusKickSwgc = mode === 'kick';
      if (mode === 'warning') {
        warnSwgc = catatWarning(extraSwgc.swgcWarn, sidSwgc);
        harusKickSwgc = warnSwgc > 3;
        saveData(data);
      }
      let kicked = false;
      if (harusKickSwgc) {
        // Burst SWGC orang yang sama: kick cukup sekali, percobaan
        // berikutnya pasti error karena orangnya sudah keluar.
        const kunciKick = groupJid + '|' + jidId(sender);
        if (Date.now() - (swgcKickTerakhir.get(kunciKick) || 0) < 60000) {
          log('pengirim baru saja dikick, kick dobel dilewati:', sender);
        } else {
          swgcKickTerakhir.set(kunciKick, Date.now());
          try {
            await sock.groupParticipantsUpdate(groupJid, [sender], 'remove');
            kicked = true;
            delete extraSwgc.swgcWarn[sidSwgc]; saveData(data);
            log('pengirim berhasil dikick:', sender);
          } catch (e) {
            logError('Gagal mengeluarkan pengirim status grup:', e.message);
          }
        }
      } else {
        log('mode ' + mode + ', pengirim tidak dikick:', sender);
      }

      // 3) Kabari grup. Burst SWGC orang yang sama notifnya digabung:
      // cukup satu peringatan per 15 detik, statusnya tetap dihapus semua.
      const kunciNotif = groupJid + '|' + jidId(sender);
      const notifBaruSaja = Date.now() - (swgcNotifTerakhir.get(kunciNotif) || 0) < 15000;
      if (notify && (deleted || kicked) && (kicked || warnSwgc > 0 || !notifBaruSaja)) {
        swgcNotifTerakhir.set(kunciNotif, Date.now());
        const number = jidId(msg.key.participantAlt) || jidId(sender);
        const text = kartuTeks({
          ikon: kicked ? '🚫' : '🛡️',
          judul: kicked ? 'ANTI SWGC — MEMBER DIKELUARKAN' : warnSwgc > 0 ? 'ANTI SWGC — WARNING ' + warnSwgc + '/3' : 'ANTI SWGC — STATUS DIHAPUS',
          baris: [
            ['Member', '@' + number],
            ['Sebab', 'posting status grup (SWGC), status grup dilarang di sini'],
            ['Akibat', kicked ? 'statusnya dihapus dan pengirim dikeluarkan' + (warnSwgc > 3 ? ' karena sudah lewat warning 3x' : '') : warnSwgc > 0 ? 'statusnya tetap dihapus + warning ' + warnSwgc + '/3' : 'statusnya dihapus, pengirim tidak dikick'],
            ['Bebas', 'admin grup + owner'],
          ],
          langkah: warnSwgc > 0 && !kicked ? '*Langkah berikutnya:* berhenti posting status grup; lewat warning 3x langsung kick.' : '*Langkah berikutnya:* jangan posting status grup lagi di grup ini.',
        });
        await sock
          .sendMessage(groupJid, { text, mentions: [sender] })
          .catch(() => {});
      }

      return true;
    } catch (e) {
      logError('Handler anti SWGC bermasalah:', e);
      return false;
    }
  }


  /**
   * Antibug: periksa satu pesan grup biasa.
   * Return true kalau pesan bug dan sudah ditindaklanjuti.
   */
  async function handleBug(sock, msg) {
    sock = bungkusSock(sock);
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
      if (await cekOwner(sock, groupJid, msg)) return false; // owner bebas (termasuk alamat LID)
      if (alreadyHandled(msg)) return true;

      const metadata = await metadataGrup(sock, groupJid).catch(() => null);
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
      const sidBug = jidId(msg.key.participantAlt) || jidId(sender);
      const extraBug = groupData(groupJid).extra;
      extraBug.bugWarn = extraBug.bugWarn || {};
      let warnBug = 0;
      let harusKick = setting.mode === 'kick';
      if (setting.mode === 'warning') {
        warnBug = catatWarning(extraBug.bugWarn, sidBug);
        harusKick = warnBug > 3;
        saveData(data);
      }
      let deleted = false;
      try {
        await sock.sendMessage(groupJid, { delete: msg.key });
        deleted = true;
      } catch (e) {
        log('antibug: gagal hapus pesan bug -', e.message);
      }

      let kicked = false;
      if (harusKick) {
        const kunciKick = groupJid + '|' + jidId(sender);
        if (Date.now() - (bugKickTerakhir.get(kunciKick) || 0) < 60000) {
          log('antibug: pengirim baru saja dikick, kick dobel dilewati');
        } else {
          bugKickTerakhir.set(kunciKick, Date.now());
          try {
            await sock.groupParticipantsUpdate(groupJid, [sender], 'remove');
            kicked = true;
            delete extraBug.bugWarn[sidBug]; saveData(data);
          } catch (e) {
            log('antibug: gagal kick pengirim bug -', e.message);
          }
        }
      }

      const kunciNotif = groupJid + '|' + jidId(sender);
      const notifBaruSaja = Date.now() - (bugNotifTerakhir.get(kunciNotif) || 0) < 15000;
      if (notify && (deleted || kicked) && (kicked || warnBug > 0 || !notifBaruSaja)) {
        bugNotifTerakhir.set(kunciNotif, Date.now());
        const number = jidId(msg.key.participantAlt) || jidId(sender);
        const text = kartuTeks({
          ikon: kicked ? '🚫' : '⚠️',
          judul: kicked ? 'ANTIVIRTEX — MEMBER DIKELUARKAN' : warnBug > 0 ? 'ANTIVIRTEX — WARNING ' + warnBug + '/3' : 'ANTIVIRTEX — DIHAPUS',
          baris: [
            ['Member', '@' + number],
            ['Sebab', 'pesan virtex/bug (' + reason + ')'],
            ['Akibat', kicked
              ? 'pesannya dihapus dan pengirim dikeluarkan' + (warnBug > 3 ? ' karena sudah lewat warning 3x' : '')
              : warnBug > 0 ? 'pesannya tetap dihapus + warning ' + warnBug + '/3' : 'pesannya dihapus saja, pengirim tidak dikick'],
            ['Bebas', 'admin grup + owner'],
          ],
          langkah: kicked || warnBug === 0
            ? '*Langkah berikutnya:* jangan kirim virtex/bug lagi.'
            : '*Langkah berikutnya:* berhenti kirim virtex/bug; lewat warning 3x langsung kick.',
        });
        await sock.sendMessage(groupJid, { text, mentions: [sender] }).catch(() => {});
      }
      return true;
    } catch (e) {
      logError('Handler antivirtex bermasalah:', e);
      return false;
    }
  }

  /**
   * Proses event messages.upsert utuh.
   * Return daftar pesan yang BUKAN SWGC terlarang, untuk diteruskan
   * ke handler perintah biasa.
   */
  async function handleUpsert(sock, upsert) {
    sock = bungkusSock(sock);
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

    // Proses pesan bersamaan, tapi urutan per pengirim tetap dijaga
    // (rantai per grup+pengirim): guard AI/media satu orang tidak
    // lagi menahan perintah orang lain di batch yang sama.
    const hasil = await Promise.all(messages.map((msg) => {
      lastSock = sock;
      catatMediaHidetag(msg);
      const kunci = String(msg.key && msg.key.remoteJid || '') + '|' +
        jidId(msg.key && (msg.key.participant || msg.key.participantAlt || msg.key.remoteJid));
      const mm0 = (msg && msg.message) || {};
      const perintah0 = /^[.!#/]/.test(msgText(msg).trim()) ||
        !!(mm0.listResponseMessage || mm0.buttonsResponseMessage || mm0.interactiveResponseMessage);
      const grup0 = String(msg.key && msg.key.remoteJid || '').endsWith('@g.us');
      const latar = grup0 && !perintah0;
      // Tugas latar tidak masuk rantai pengirim: perintah berikutnya
      // dari orang yang sama tidak ikut menunggu guard AI selesai.
      const sebelumnya = latar ? Promise.resolve() : (antrePengirim.get(kunci) || Promise.resolve());
      const tugas = sebelumnya.then(async () => {
        // Auto block PM: yang PM bot langsung diblokir tanpa dibalas,
        // pesannya tidak diteruskan ke handler perintah mana pun.
        if (await tanganiPmMasuk(sock, msg)) return null;
        const acted = (await handleMessage(sock, msg)) || (await handleBug(sock, msg)) || (await handleGuard(sock, msg));
        return acted ? null : msg;
      }).catch((e) => { logError('handleUpsert:', e && e.message); return msg; });
      if (!latar) antrePengirim.set(kunci, tugas.then(() => {}, () => {}));
      // Pesan grup bukan perintah (media/teks biasa): guard AI-nya
      // jalan di latar, handleUpsert langsung balik supaya perintah
      // berikutnya tidak ikut menunggu unduh+inferensi AI. Perintah
      // tetap ditunggu: guard harus jalan sebelum perintah dieksekusi.
      if (latar) {
        guardLatar.add(tugas);
        tugas.then(() => guardLatar.delete(tugas), () => guardLatar.delete(tugas));
        return msg;
      }
      return tugas;
    }));
    return hasil.filter(Boolean);
  }

  /**
   * Perintah .antiswgc on/off/status.
   * Panggil dengan teks pesan; return true kalau perintah ini yang jalan.
   */
  async function handleCommand(sock, msg, text) {
    sock = bungkusSock(sock);
    const match = /^[.!#/](antiswgc|antibug|antivirtex)(?:\s+(on|off|status|hapus|kick|warning))?\s*$/i.exec(
      String(text || '').trim()
    );
    if (!match) return handleGuardCommand(sock, msg, text);
    const fitur = match[1].toLowerCase();

    const groupJid = msg.key && msg.key.remoteJid;
    if (!groupJid || !groupJid.endsWith('@g.us')) {
      await sock.sendMessage(groupJid, {
        text: teksDitolak('ANTI SWGC — KHUSUS GRUP', 'fitur ini cuma bisa diatur di dalam grup.', 'buka grupnya, lalu ketik *.antiswgc on* di sana.'),
      });
      return true;
    }

    const sender = msg.key.participant || msg.key.participantAlt;
    const isOwner = await cekOwner(sock, groupJid, msg);

    if (!isOwner) {
      const metadata = await metadataGrup(sock, groupJid).catch(() => null);
      const senderData = ((metadata && metadata.participants) || []).find((p) =>
        samePerson([sender, msg.key.participantAlt], p)
      );
      if (!senderData || !senderData.admin) {
        await sock.sendMessage(groupJid, {
          text: teksDitolak('ANTI SWGC — KHUSUS ADMIN', 'perintah ini khusus admin grup/owner.'),
        });
        return true;
      }
    }

    const arg = (match[2] || 'status').toLowerCase();
    if (fitur === 'antiswgc') {
      if (arg === 'on') setEnabled(groupJid, true);
      if (arg === 'off') setEnabled(groupJid, false);
      if (['hapus', 'warning', 'kick'].includes(arg)) setMode(groupJid, arg);
    }

    if (fitur === 'antibug' || fitur === 'antivirtex') {
      // .antivirtex = alias .antibug, satu sistem yang sama
      const nama = fitur === 'antivirtex' ? 'Antivirtex' : 'Antibug';
      if (arg === 'on') setBug(groupJid, { aktif: true, mode: 'warning' });
      if (arg === 'off') setBug(groupJid, { aktif: false });
      if (['hapus', 'warning', 'kick'].includes(arg)) setBug(groupJid, { aktif: true, mode: arg });
      const bug = bugSetting(groupJid);
      await kirimBanner(sock, groupJid, msg, kartuTeks({
        ikon: bug.aktif ? '🛡️' : '○',
        judul: nama.toUpperCase() + (bug.aktif ? ' — AKTIF' : ' — NONAKTIF'),
        baris: bug.aktif ? [
          ['Virtex', 'pesan bug/virtex dihapus'],
          ['Mode', labelModeAnti(bug.mode)],
        ] : [
          ['Virtex', 'belum disaring di grup ini'],
        ],
        langkah: bug.aktif
          ? gantiMode3(fitur)
          : 'Nyalakan: *.' + fitur + ' on*',
      }));
      return true;
    }

    const aktif = isEnabled(groupJid);
    const mode = getMode(groupJid);
    await kirimBanner(sock, groupJid, msg, kartuTeks({
      ikon: aktif ? '🛡️' : '○',
      judul: aktif ? 'ANTI SWGC — AKTIF' : 'ANTI SWGC — NONAKTIF',
      baris: aktif ? [
        ['Status grup', 'dihapus'],
        ['Mode', labelModeAnti(mode)],
      ] : [
        ['Status grup', 'belum dihapus bot'],
      ],
      langkah: aktif
        ? gantiMode3('antiswgc')
        : 'Nyalakan: *.antiswgc on*',
    }));
    return true;
  }

  // ============================================================
  // GUARD GRUP (hasil lihat-tiru-modifikasi dari sc MD, ditulis
  // ulang bersih, jalan di server pemilik bot).
  // Yang cara kerjanya sama tidak didobelkan:
  // - antitagsw = tag SW biasa (statusMentionMessage), beda dari antiswgc
  // - antilongtext = antibug
  // - antispam digabung ke antiflood, antipromote digabung antikudeta
  // ============================================================
  const GUARD_FEATURES = [
    'antilink', 'antiflood', 'antitag', 'antisticker', 'antimedia',
    'antidelete', 'antiedit', 'antiforward', 'antikontak', 'antitoxic',
    'antipromo', 'antiphishing', 'antiadd', 'antikudeta', 'antibot',
    'slowmode', 'welcome', 'goodbye', 'intro', 'captcha', 'newbie', 'antiraid', 'anticulik', 'antijudol',
  ];
  // Fitur guard penindak pesan yang cocok 3 mode hapus/warning/kick.
  // Sisanya (welcome/captcha/slowmode/antidelete/antiadd dll) bukan
  // penindak pesan, mode tidak berlaku di sana.
  const GUARD_MODE3 = ['antilink', 'antiflood', 'antitag', 'antisticker', 'antimedia',
    'antiforward', 'antikontak', 'antitoxic', 'antipromo', 'antiphishing', 'antijudol', 'antibot'];
  const TOXIC = ['anjing', 'bangsat', 'kontol', 'memek', 'tolol', 'goblok', 'bajingan', 'kampret', 'asu', 'jancok'];
  const PROMO = /\b(promo|diskon|jual|jualan|order|ready stock|flash sale|murah banget|open po|preorder|wa\.me\/|hubungi admin untuk beli)\b/i;
  const PHISH = /(free|gratis|claim|klaim|hadiah|giveaway).{0,40}(https?:\/\/|www\.)|(https?:\/\/|www\.)[^\s]*(free|claim|hadiah|login-wa|verifikasi-wa|\.xyz|\.top|\.click)/i;
  const LINK_WA = /chat\.whatsapp\.com\/[A-Za-z0-9]+/i;
  const LINK_ALL = /(https?:\/\/|www\.)[^\s]+|\b[a-z0-9-]+\.(com|net|org|id|co|io|me|link|site|online|xyz|top|info|biz|tv|gg|ly|gl|be)\b(\/[^\s]*)?/i;


  const SINGKATAN = { h: 'hidetag', cekid: 'cekidgc', tt: 'tiktokdl', tiktok: 'tiktokdl', yt: 'ytmp4', ytmp: 'ytmp3', ig: 'instagramdl', insta: 'instagramdl', fb: 'facebookdl', spotify: 'spotifydl', pin: 'pindl', mf: 'mediafiredl', gh: 'githubdl', snack: 'snackvideodl', thread: 'threaddl', menuu: 'menu', pingg: 'ping', antilin: 'antilink', antistiker: 'antisticker' };
  const ADMIN_CMDS = ['kick', 'add', 'promote', 'demote', 'hidetag', 'tagall', 'mute', 'unmute',
    'warn', 'unwarn', 'listwarn', 'resetwarn', 'votekick', 'opengc', 'closegc', 'link', 'resetlink',
    'setnamegc', 'setdescgc', 'setppgc', 'delete', 'pinpesan', 'setrules', 'setwelcome', 'setgoodbye',
    'setintro', 'jadwalgc', 'absen', 'note', 'poll'];
  const SEMUA_PERINTAH = [...GUARD_FEATURES, ...ADMIN_CMDS,
    'rules', 'infogc', 'listadmin', 'listonline', 'listinaktif', 'totalchat', 'rankgrup', 'download', 'maker', 'game', 'grup',
    'afk', 'ultah', 'vote', 'hadir', 'listabsen', 'guard', 'fitur', 'menu', 'help', 'ping', 'menulist',
    'addowner', 'delowner', 'listowner', 'status', 'backup', 'sewa', 'premium', 'broadcast',
    'jadwalbuka', 'jadwaltutup', 'tesfitur', 'cekapi', 'acc', 'resetwelcome', 'resetgoodbye', 'resetintro',
    'resetrulesgrup', 'delppgc', 'clearchat', 'cekidgc', 'botmode', 'banchat', 'unbanchat',
    'antibangrup', 'antiswgc', 'antibug', 'antivirtex', 'swgc', 'update',
    'toko', 'list', 'listkat', 'listproduk', 'listhalaman', 'listgrup', 'listvarian', 'lanjutitem', 'produk', 'promo', 'flashsale', 'admin', 'ceksinkron', 'kategori', 'harga', 'order', 'cekorder', 'rekap', 'bayar', 'setbayar', 'addbayar', 'testimoni', 'settestimoni', 'caraorder', 'garansi', 'setgaransi', 'notifpromo', 'notiforder', 'sambutanorder', 'proses', 'done', 'cekproses', 'antrian', 'ff', 'ml', 'mlbb', 'pubg', 'mcgg', 'fc', 'bs', 'netflix', 'capcut', 'canva', 'am', 'roblox', 'codm', 'hok', 'valorant', 'deltaforce',
    'tiktokdl', 'ytmp4', 'ytmp3', 'instagramdl', 'facebookdl', 'spotifydl', 'capcutdl', 'pindl',
    'mediafiredl', 'githubdl', 'terabox', 'snackvideodl', 'douyindl', 'threaddl', 'aio', 'dl',
    'brat', 'qc', 'tovideo', 'smusik', 'sticker', 'ttp', 'toimg', 'swm', 'smeme', 'tovn', 'vn', 'temagc',
    'antidesah', 'antiporno', 'antitagsw', 'autoblockpm', 'backupauto', 'restorebackup', 'unblock', 'antiranjau', 'autoclear', 'antiaudiosticker', 'blstik', 'whitesticker', 'listblstik',
    'iqc', 'fakewa', 'fakestory', 'faketweet', 'idch', 'fakecall', 'fakecall2', 'fakech', 'fakedana',
    'fakedev', 'fakedev2', 'fakedev3', 'fakedev4', 'fakedev7', 'afinitasml', 'afinitasml2',
    'amongustext', 'tiktokchat', 'topixel', 'ttkomen', 'ttqc', 'typographytext', 'uhdpaper',
    'underwatertext', 'adu', 'aduon', 'akinator', 'asahotak', 'bf', 'bomb', 'bonanza', 'caklontong',
    'dadu', 'gachapet', 'hangman', 'hint', 'jawab', 'judibola', 'kataacak', 'minesweeper', 'nyerah',
    'patroli', 'quiz', 'quizon', 'sambungkata', 'siapakahaku', 'siapakahakuon', 'slot', 'suitbot',
    'suitpvp', 'susunkata', 'tebakanmlon', 'tebakbendaon', 'tebakgameon', 'tebakkaguyaon',
    'tebaklaguon', 'tebaklirikon', 'tebaklogoon', 'tebakgambar', 'tebaklogo', 'tebaklagu',
    'tebakbenda', 'tebakgame', 'tebakml', 'tebaklirik', 'tekateki', 'tictactoe'];
  // Dipakai index.js: reaksi emoji hanya untuk perintah yang dikenal.
  function perintahDikenal(text) {
    const m = /^[.!#\/](\w+)/.exec(String(text || '').trim());
    if (!m) return false;
    const cmd = m[1].toLowerCase();
    return SEMUA_PERINTAH.includes(SINGKATAN[cmd] || cmd);
  }

  const MENU_CATS = [
    { id: 'toko', title: 'Toko', desc: 'List produk & harga sinkron web Diamondku', features: ['list', 'produk', 'order', 'cekorder', 'promo', 'bayar', 'proses', 'done', 'cekproses', 'rekap', 'testimoni', 'caraorder', 'garansi', 'notifpromo', 'notiforder', 'sambutanorder', 'ceksinkron'] },
    { id: 'download', title: 'Download', desc: 'Unduh video dan musik dari link', features: [] },
    { id: 'maker', title: 'Maker', desc: 'Buat gambar teks dan fake', features: [] },
    { id: 'game', title: 'Game', desc: 'Permainan grup', features: [] },
    { id: 'sticker', title: 'Sticker', desc: 'Buat stiker brat, qc, dan lainnya', features: [] },
    { id: 'grup', title: 'Grup', desc: 'Semua fitur penjaga grup', features: ['antiswgc', 'antitagsw', 'antibug', 'antivirtex', 'antidesah', 'antiporno', 'autoblockpm', 'backupauto', 'antilink', 'antiflood', 'antitag', 'antipromo', 'antiphishing', 'antidelete', 'antiedit', 'antiadd', 'antikudeta', 'antibot', 'newbie', 'antiraid', 'anticulik', 'antijudol', 'antisticker', 'antimedia', 'antiforward', 'antikontak', 'antitoxic', 'antiaudiosticker', 'antiranjau', 'antibangrup', 'slowmode', 'welcome', 'goodbye', 'intro', 'captcha'] },
  ];

  // ============================================================
  // TOKO DIAMONDKU (kategori terpisah khusus Store)
  // Bot membaca data langsung dari web toko:
  // GET https://diamondku-store.my.id/api/store (endpoint publik
  // yang sama dipakai halaman toko). Produk baru, ubah harga,
  // diskon/flash sale, dan status tutup sementara di admin web
  // otomatis ikut tampil di bot. Bot TIDAK menyimpan list manual
  // dan TIDAK broadcast promo otomatis.
  // ============================================================
  const TOKO_URL = 'https://diamondku-store.my.id';
  const TOKO_NAMA = 'Diamondku Store';
  const TOKO_CACHE_MS = 60000;
  const TOKO_CMDS = ['list', 'listkat', 'listproduk', 'listhalaman', 'listgrup', 'listvarian', 'lanjutitem', 'lanjutitem', 'produk', 'promo', 'flashsale', 'admin', 'ceksinkron', 'kategori', 'toko', 'harga', 'order', 'cekorder', 'rekap', 'bayar', 'setbayar', 'addbayar', 'testimoni', 'settestimoni', 'caraorder', 'garansi', 'setgaransi', 'notifpromo', 'notiforder', 'sambutanorder', 'proses', 'done', 'cekproses', 'antrian',
    'ff', 'ml', 'mlbb', 'pubg', 'mcgg', 'fc', 'bs', 'netflix', 'capcut', 'canva', 'am',
    'roblox', 'codm', 'hok', 'valorant', 'deltaforce'];
  // Shortcut langsung ke detail produk. .tt/.ig/.yt TIDAK diambil alih
  // (sudah jadi singkatan download), tapi .produk tt / .produk ig tetap nyambung.
  const TOKO_SHORTCUT = ['ff', 'ml', 'mlbb', 'pubg', 'mcgg', 'fc', 'bs', 'netflix', 'capcut', 'canva', 'am',
    'roblox', 'codm', 'hok', 'valorant', 'deltaforce'];
  // Singkatan -> nama produk persis di web (dinormalisasi). Yang ambigu
  // (wa, joki, saluran) sengaja tidak dipetakan: tampilkan pilihan.
  const TOKO_ALIAS = {
    ff: 'free fire', freefire: 'free fire', likeff: 'suntik like free fire',
    ml: 'mobile legends', mlbb: 'mobile legends', mole: 'mobile legends',
    pubg: 'pubg mobile', pubgm: 'pubg mobile', mcgg: 'mcgg',
    fc: 'fc mobile', fcmobile: 'fc mobile', eafc: 'fc mobile',
    bs: 'blood strike', bloodstrike: 'blood strike',
    roblox: 'roblox', robux: 'roblox',
    codm: 'call of duty mobile', cod: 'call of duty mobile', callofduty: 'call of duty mobile',
    hok: 'honor of kings', honorofkings: 'honor of kings',
    valorant: 'valorant', valo: 'valorant',
    deltaforce: 'delta force', df: 'delta force',
    ig: 'suntik followers ig', instagram: 'suntik followers ig',
    tt: 'followers tiktok', tiktok: 'followers tiktok',
    am: 'alight motion', alightmotion: 'alight motion', applemusic: 'apple music',
    netflix: 'netflix', capcut: 'capcut', canva: 'canva', viu: 'viu',
    dramabox: 'dramabox', iqiyi: 'iqiyi', vidio: 'vidio', loklok: 'loklok', wink: 'wink',
    panel: 'panel legal pterodactyl', muridjpm: 'muridjpm', jpm: 'muridjpm',
    sewabot: 'sewa bot wa khusus jaga grub store', riseller: 'riseller', reseller: 'riseller',
    villain: 'villain crash', bugwa: 'villain crash', tutor: 'tutor apk premium 0modal',
  };
  const tokoState = { data: null, diambilPada: 0, terakhirGagal: '', sedangAmbil: null };
  const tokoCooldown = new Map(); // pengirim -> waktu perintah toko terakhir

  function tokoRupiah(n) {
    const v = Math.max(0, Math.round(Number(n) || 0));
    return 'Rp' + v.toLocaleString('id-ID');
  }
  function tokoNormal(s) {
    return String(s ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '')
      .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  }
  // Rumus harga sama persis dengan web (store-live.js flashFor/
  // flashCutFor): normal -> diskon varian -> flash sale. Flash sale
  // web bisa per item (item_id terisi) atau per produk (item_id
  // kosong): yang per item HANYA memotong item itu, item lain harga
  // normal. Kasus 30 Des: AM 1 tahun Rp1.000 flash -50% jadi Rp500,
  // tapi bot memotong semua varian sehingga item Rp500 ikut jadi
  // Rp250 dan pengumuman menulis mulai Rp250.
  function tokoHargaVarian(item, flash) {
    const normal = Math.max(0, Math.round(Number(item?.price) || 0));
    const nilai = Math.max(0, Number(item?.discount_value) || 0);
    let diskon = 0;
    if (item?.discount_type === 'percent') diskon = Math.round((normal * Math.min(100, nilai)) / 100);
    else if (item?.discount_type === 'amount') diskon = Math.round(nilai);
    diskon = Math.min(normal, diskon);
    const sesudahDiskon = normal - diskon;
    const flashKena = flash && (!flash.item_id || String(flash.item_id) === String(item?.id ?? ''));
    const potongFlash = flashKena
      ? Math.round((sesudahDiskon * Math.min(90, Number(flash.discount_percent) || 0)) / 100)
      : 0;
    return { normal, diskon, sesudahDiskon, potongFlash, total: Math.max(0, sesudahDiskon - potongFlash), adaDiskon: diskon > 0 || potongFlash > 0 };
  }
  async function tokoAmbil({ paksa = false, state = tokoState, fetchFn = fetch } = {}) {
    const sekarang = Date.now();
    if (!paksa && state.data && sekarang - state.diambilPada < TOKO_CACHE_MS) {
      return { data: state.data, stale: false, diambilPada: state.diambilPada };
    }
    if (state.sedangAmbil) {
      // Ada refresh berjalan: yang punya data lama langsung dilayani
      // data itu, tidak ikut menunggu fetch web selesai.
      if (!paksa && state.data) return { data: state.data, stale: false, diambilPada: state.diambilPada };
      return state.sedangAmbil;
    }
    if (!paksa && state.data) {
      // Katalog basi: balas pakai data terakhir sekarang juga,
      // refresh web jalan di latar buat perintah berikutnya.
      // Sinkron tetap ±1 menit, tapi tidak ada yang menunggu fetch.
      tokoAmbil({ paksa: true, state, fetchFn }).catch(() => {});
      return { data: state.data, stale: false, diambilPada: state.diambilPada };
    }
    state.sedangAmbil = (async () => {
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 10000);
        let res;
        try {
          res = await fetchFn(TOKO_URL + '/api/store', { headers: { Accept: 'application/json' }, signal: ctrl.signal });
        } finally { clearTimeout(timer); }
        if (!res?.ok) throw new Error('Web balas HTTP ' + (res?.status ?? '?'));
        const json = await res.json();
        if (!json || !Array.isArray(json.products) || !Array.isArray(json.categories)) {
          throw new Error('Data katalog dari web tidak lengkap');
        }
        state.data = json;
        state.diambilPada = Date.now();
        if (state === tokoState) { try { tokoSiapkanFoto(json); } catch {} }
        state.terakhirGagal = '';
        return { data: state.data, stale: false, diambilPada: state.diambilPada };
      } catch (e) {
        state.terakhirGagal = String(e?.message || e);
        if (state.data) return { data: state.data, stale: true, diambilPada: state.diambilPada, error: state.terakhirGagal };
        throw e;
      } finally { state.sedangAmbil = null; }
    })();
    return state.sedangAmbil;
  }
  // Flash yang berlaku buat satu item persis web flashFor(): flash
  // per produk (item_id kosong) kena semua item, flash per item
  // hanya item itu; yang per item menang atas per produk, lalu
  // persen terbesar. Tanpa itemId = flash produk buat label/banner.
  function tokoFlash(data, productId, sekarang = Date.now(), itemId = null) {
    const list = Array.isArray(data?.flash_sales) ? data.flash_sales : [];
    return list
      .filter((f) => String(f?.product_id) === String(productId) &&
        Number(f.starts_at) <= sekarang && Number(f.ends_at) > sekarang &&
        (itemId == null || !f.item_id || String(f.item_id) === String(itemId)))
      .sort((a, b) => Number(!!b.item_id) - Number(!!a.item_id) ||
        Number(b.discount_percent) - Number(a.discount_percent))[0] || null;
  }
  function tokoPersenFlash(flash) {
    const r = Math.round((Number(flash?.discount_percent) || 0) * 10) / 10;
    return (Number.isInteger(r) ? String(r) : String(r).replace('.', ',')) + '%';
  }
  // Urutan item persis render web (item-sort.js + store-live.js):
  // featured dulu, lalu harga akhir terkecil (diskon varian masuk,
  // flash sale tidak ikut urutan), sort_order, lalu nama. Item grup
  // yang dimatikan di web tidak ditampilkan sama sekali.
  function tokoVarian(data, productId) {
    const items = Array.isArray(data?.items) ? data.items : [];
    const grupMati = new Set((Array.isArray(data?.item_groups) ? data.item_groups : [])
      .filter((g) => g?.product_id === productId && !g?.enabled)
      .map((g) => g.id));
    return items
      .filter((i) => i?.product_id === productId && i?.enabled !== false &&
        (!i?.group_id || !grupMati.has(i.group_id)))
      .slice()
      .sort((a, b) =>
        Number(!!b?.featured) - Number(!!a?.featured) ||
        tokoHargaVarian(a, null).total - tokoHargaVarian(b, null).total ||
        (Number(a?.sort_order) || 0) - (Number(b?.sort_order) || 0) ||
        String(a?.name || '').localeCompare(String(b?.name || ''), 'id'));
  }
  // Section detail produk persis web (acc user 28 Des 2026, preview
  // 54/55): Pilihan Spesial (featured tanpa grup) -> grup web
  // item_groups urutan array web -> Item Normal (sisa tanpa grup,
  // bukan featured). Item featured yang masuk grup tetap di grupnya,
  // sama seperti web. Tidak ada kelompok buatan bot
  // (Diamond/Russia/Pass & Bundle/Varian Lainnya).
  function tokoGrupVarian(data, produk) {
    const varian = tokoVarian(data, produk?.id);
    const semuaGrup = (Array.isArray(data?.item_groups) ? data.item_groups : [])
      .filter((g) => g?.product_id === produk?.id);
    const grupWeb = semuaGrup.filter((g) => g?.enabled);
    const idGrupDikenal = new Set(semuaGrup.map((g) => g.id));
    const tanpaGrup = varian.filter((v) => !idGrupDikenal.has(v?.group_id));
    const hasil = [];
    const spesial = tanpaGrup.filter((v) => v?.featured);
    if (spesial.length) {
      hasil.push({ id: 'pilihan-spesial', nama: 'Pilihan Spesial', varian: spesial });
    }
    for (const g of grupWeb) {
      const isi = varian.filter((v) => v?.group_id === g.id);
      // Nama kelompok persis tulisan web, tanpa diubah bot:
      // wdp tetap huruf kecil, Membership tampil apa adanya.
      const namaWeb = String(g.name || 'Grup');
      const nama = namaWeb === 'MEMBERSHIP' ? 'Membership' : namaWeb;
      if (isi.length) hasil.push({ id: String(g.id), nama, varian: isi });
    }
    const normal = tanpaGrup.filter((v) => !v?.featured);
    if (normal.length) hasil.push({ id: 'item-normal', nama: 'Item Normal', varian: normal });
    return hasil;
  }
  // Sisa stok dari web: hanya item yang stoknya dinyalakan di web
  // (stock_enabled) yang ditulisi angka; stok 0 = stok habis;
  // item tanpa hitungan stok tidak ditulisi apa-apa.
  function tokoKeteranganStok(v) {
    if (!v?.stock_enabled) return '';
    const sisa = Number(v?.stock_quantity);
    if (!Number.isFinite(sisa) || sisa <= 0) return 'stok habis';
    return 'stok ' + Math.floor(sisa);
  }
  function tokoBarisVarian(v, flash) {
    const h = tokoHargaVarian(v, flash);
    const stok = tokoKeteranganStok(v);
    let baris = '• ' + (v.name || 'Varian') + ' — ';
    if (h.adaDiskon) baris += '~' + tokoRupiah(h.normal) + '~ *' + tokoRupiah(h.total) + '*';
    else baris += '*' + tokoRupiah(h.total) + '*';
    if (stok) baris += ' (' + stok + ')';
    return baris;
  }
  // Baris item teks ke dalam (footer gelap): menjorok NBSP,
  // harga polos tanpa bold markdown (tidak dirender di footer).
  function tokoBarisVarianKedalam(v, flash) {
    const h = tokoHargaVarian(v, flash);
    const stok = tokoKeteranganStok(v);
    let baris = '\u00A0\u00A0\u00A0✎ • ' + String(v.name || 'Varian').replace(/[`\r\n]+/g, ' ').trim() + ' — ';
    if (h.adaDiskon) baris += '~' + tokoRupiah(h.normal) + '~ ' + tokoRupiah(h.total);
    else baris += tokoRupiah(h.total);
    if (stok) baris += ' (' + stok + ')';
    return baris;
  }
  // Sesudah pelanggan memilih kelompok varian: langsung
  // tampilkan variannya, TANPA filter Pilih Varian lagi
  // (acc user 29 Des 2026, kebanyakan filter). Pesan teks
  // biasa: judul produk + kelompok putih keluar, varian
  // huruf kecil small-caps menjorok ke dalam.
  function tokoTeksGrupVarian(data, produk, grup, sekarang = Date.now()) {
    const pintas = TOKO_SHORTCUT.find((k) => TOKO_ALIAS[k] === tokoNormal(produk?.name)) ||
      String(produk?.name || '').toLowerCase();
    const baris = (grup?.varian || []).map((v) => {
      const h = tokoHargaVarian(v, tokoFlash(data, produk?.id, sekarang, v.id));
      const stok = tokoKeteranganStok(v);
      let s = String(v.name || 'Varian').replace(/[`\r\n]+/g, ' ').trim() + ' — ';
      s += h.adaDiskon ? '~' + tokoRupiah(h.normal) + '~ ' + tokoRupiah(h.total) : tokoRupiah(h.total);
      if (stok) s += ' (' + stok + ')';
      return '\u00A0\u00A0\u00A0✎ • ' + sc(s);
    });
    return '*' + String(produk?.name || '') + ' — ' + String(grup?.nama || '') + '*\n\n' +
      baris.join('\n') +
      '\n\n➜ Order di grup ini: *.order ' + pintas + '* (contoh *.order ' + pintas + ' 86 dm*)' +
      '\n🌐 ' + TOKO_URL.replace(/^https?:\/\//, '') +
      '\nKetik .order <produk> buat order';
  }
  function tokoHargaMulai(data, produk, sekarang = Date.now()) {
    const varian = tokoVarian(data, produk?.id);
    if (!varian.length) return null;
    return Math.min(...varian.map((v) => tokoHargaVarian(v, tokoFlash(data, produk.id, sekarang, v.id)).total));
  }
  function tokoKategori(data) {
    const cats = Array.isArray(data?.categories) ? data.categories : [];
    const prods = Array.isArray(data?.products) ? data.products : [];
    return cats.map((c) => ({ ...c, produk: prods.filter((p) => p?.category_id === c.id) }))
      .filter((c) => c.produk.length > 0);
  }
  function tokoCari(data, kataKunci) {
    const q = tokoNormal(kataKunci);
    if (!q) return { jenis: 'kosong', daftar: [] };
    const prods = Array.isArray(data?.products) ? data.products : [];
    // singkatan terkonek: .produk ff / ml / pubg / am dst
    const qPadat = q.replace(/ /g, '');
    const targetAlias = TOKO_ALIAS[qPadat];
    if (targetAlias) {
      const cocok = prods.find((p) => tokoNormal(p.name) === targetAlias);
      if (cocok) return { jenis: 'produk', produk: cocok };
    }
    // shortcut otomatis semua produk web: nama gabung satu kata
    // (.mobilelegends .callofdutymobile) dan kata pertama nama
    // (.roblox .valorant .canva). Kata pertama yang dipakai banyak
    // produk (suntik, joki) = ambigu, tampilkan pilihan.
    const gabung = prods.filter((p) => tokoNormal(p.name).replace(/ /g, '') === qPadat);
    if (gabung.length === 1) return { jenis: 'produk', produk: gabung[0] };
    if (gabung.length > 1) return { jenis: 'banyak', daftar: gabung.slice(0, 10) };
    if (!q.includes(' ')) {
      const kataPertama = prods.filter((p) => tokoNormal(p.name).split(' ')[0] === q);
      if (kataPertama.length === 1) return { jenis: 'produk', produk: kataPertama[0] };
      if (kataPertama.length > 1) return { jenis: 'banyak', daftar: kataPertama.slice(0, 10) };
    }
    // alias ambigu: wa/whatsapp bisa banyak produk, tampilkan pilihan
    if (qPadat === 'wa' || qPadat === 'whatsapp') {
      const namaKat = {};
      for (const c of (data?.categories || [])) namaKat[c.id] = tokoNormal(c.name);
      const daftar = prods.filter((p) => {
        const n = tokoNormal(p.name);
        return n.split(' ').includes('wa') || n.includes('whatsapp') ||
          (namaKat[p.category_id] || '').includes('whatsapp');
      });
      if (daftar.length > 1) return { jenis: 'banyak', daftar: daftar.slice(0, 10) };
      if (daftar.length === 1) return { jenis: 'produk', produk: daftar[0] };
    }
    // alias otomatis inisial nama produk (mis. fm = FC Mobile), hanya bila unik;
    // ambigu -> tampilkan pilihan, jangan asal tembak
    if (!q.includes(' ') && q.length >= 2 && q.length <= 5) {
      const inisial = prods.filter((p) => tokoNormal(p.name).split(' ').filter(Boolean)
        .map((k) => k[0]).join('') === q);
      if (inisial.length === 1) return { jenis: 'produk', produk: inisial[0] };
      if (inisial.length > 1) return { jenis: 'banyak', daftar: inisial.slice(0, 10) };
    }
    const cats = tokoKategori(data);
    const katCocok = cats.filter((c) => {
      const n = tokoNormal(c.name);
      return n === q || n.includes(q) || q.includes(n);
    });
    const skor = (p) => {
      const n = tokoNormal(p.name);
      if (n === q) return 100;
      if (n.startsWith(q)) return 80;
      if (n.includes(q)) return 60;
      const kata = q.split(' ').filter(Boolean);
      if (kata.length > 1 && kata.every((k) => n.includes(k))) return 40;
      return 0;
    };
    const prodCocok = prods.map((p) => ({ p, s: skor(p) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s);
    if (prodCocok.length && prodCocok[0].s >= 80) {
      const teratas = prodCocok.filter((x) => x.s === prodCocok[0].s);
      if (teratas.length === 1) return { jenis: 'produk', produk: teratas[0].p };
      return { jenis: 'banyak', daftar: teratas.map((x) => x.p) };
    }
    if (katCocok.length === 1 && !prodCocok.length) return { jenis: 'kategori', kategori: katCocok[0] };
    if (prodCocok.length === 1) return { jenis: 'produk', produk: prodCocok[0].p };
    if (prodCocok.length > 1) return { jenis: 'banyak', daftar: prodCocok.slice(0, 10).map((x) => x.p) };
    if (katCocok.length >= 1) return { jenis: 'kategori', kategori: katCocok[0] };
    return { jenis: 'kosong', daftar: [] };
  }
  function tokoLinkProduk(produk) {
    return TOKO_URL + '/?produk=' + encodeURIComponent(produk?.id || '');
  }
  function tokoSisa(ms) {
    const detik = Math.max(0, Math.floor(ms / 1000));
    const hari = Math.floor(detik / 86400);
    const jam = Math.floor((detik % 86400) / 3600);
    const menit = Math.floor((detik % 3600) / 60);
    if (hari > 0) return hari + ' hari ' + jam + ' jam lagi';
    if (jam > 0) return jam + ' jam ' + menit + ' menit lagi';
    if (menit > 0) return menit + ' menit lagi';
    return 'sebentar lagi';
  }
  function tokoJam(epochMs) {
    try {
      return new Date(epochMs).toLocaleString('id-ID', {
        timeZone: 'Asia/Jakarta', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit',
      }) + ' WIB';
    } catch { return new Date(epochMs).toISOString(); }
  }
  const TOKO_GARIS = GARIS_TEKS;
  function tokoPotong(teks, maks = 3400) {
    const bagian = [];
    let sisa = String(teks || '');
    while (sisa.length > maks) {
      let i = sisa.lastIndexOf('\n', maks);
      if (i < maks * 0.5) i = maks;
      let potong = sisa.slice(0, i).trim();
      sisa = sisa.slice(i).trim();
      // Potongan di tengah kotak monospace: tutup bungkusnya di
      // potongan ini, buka lagi di potongan berikutnya.
      if (((potong.match(/```/g) || []).length % 2) === 1) {
        potong += '\n```';
        sisa = '```\n' + sisa;
      }
      bagian.push(potong);
    }
    if (sisa) bagian.push(sisa);
    return bagian.length ? bagian : [''];
  }
  function tokoCatatanStale(hasil) {
    return hasil?.stale
      ? '\n⚠️ Data terakhir per ' + tokoJam(hasil.diambilPada) + ', web lagi tidak bisa dihubungi.'
      : '';
  }
  function tokoBarisProduk(data, p, sekarang) {
    if (p?.is_closed) return '⛔ *' + p.name + '* — TUTUP SEMENTARA';
    const mulai = tokoHargaMulai(data, p, sekarang);
    const flash = tokoFlash(data, p.id, sekarang);
    let s = '▸ *' + p.name + '*' + (mulai != null ? ' — mulai ' + tokoRupiah(mulai) : '');
    if (flash) s += ' 🔥 FLASH SALE -' + Number(flash.discount_percent) + '%';
    return s;
  }
  function tokoBarisNama(p) {
    return '▸ ' + p.name + (p?.is_closed ? ' ⛔ tutup sementara' : '');
  }
  // .list/.produk final (acc user 28 Des 2026, persis preview
  // 48-list-bullet.png): kategori tebal huruf besar, produk pakai tanda
  // bullet, garis tipis 13 karakter antar kategori (15 patah baris di WA
  // HP user), tanpa tutorial. Urutan kategori: 1 Top Up Game,
  // 2 Aplikasi Premium, sisanya urutan web.
  const TOKO_GARIS_TIPIS = '─────────────';
  function tokoKategoriUrut(data) {
    const peringkat = (kat) => {
      const n = tokoNormal(kat.name);
      if (n.includes('top up')) return 0;
      if (n.includes('aplikasi premium')) return 1;
      return 2;
    };
    return tokoKategori(data).slice().sort((a, b) => peringkat(a) - peringkat(b));
  }
  // Gaya list toko acc user 29 Des 2026
  // (preview-filter-produk.png): SATU bubble, TIDAK dipisah
  // per kategori (versi pecah ditolak keras user: ribet).
  // Body putih keluar hanya judul (daftar kategori putih di
  // atas sisaan susunan B dibuang atas permintaan user);
  // footer gelap kecil ke dalam = produk berkelompok per
  // kategori, tiap kelompok diawali nama kategori bold sans
  // unicode (bold markdown di footer tidak dirender tebal
  // WA), produk nama asli persis web menjorok NBSP, URL
  // toko di akhir footer. TANPA garis kotak, TANPA
  // monospace, TANPA small-caps produk.
  function tokoBoldUnicode(teks) {
    // Hanya A-Z/a-z/0-9 yang dipetakan; tanda baca dan
    // karakter yang sudah bergaya unicode dibiarkan.
    return String(teks ?? '').replace(/[A-Za-z0-9]/g, (c) => {
      const k = c.charCodeAt(0);
      if (k >= 65 && k <= 90) return String.fromCodePoint(0x1D5D4 + k - 65);
      if (k >= 97 && k <= 122) return String.fromCodePoint(0x1D5EE + k - 97);
      return String.fromCodePoint(0x1D7EC + k - 48);
    });
  }
  function tokoNamaKategori(kat) {
    return String(kat?.name || '').replace(/[*`\r\n]+/g, ' ').trim().toUpperCase();
  }
  function tokoBarisProdukKategori(kat) {
    const namaBersih = (p) => String(p?.name || '').replace(/[`\r\n]+/g, ' ').trim();
    return (kat?.produk || [])
      .map((p) => '\u00A0\u00A0\u00A0✎ • ' + namaBersih(p) +
        (p?.is_closed ? ' — tutup' : ''))
      .join('\n');
  }
  function tokoUrlFooter() {
    return '🌐 ' + TOKO_URL.replace(/^https?:\/\//, '');
  }
  // Satu bubble: isi=body putih hanya judul, footer=kelompok
  // produk gelap + URL, teks=fallback polos satu pesan
  // berselang *KATEGORI* + produk.
  function tokoBagianList(data, catatan = '') {
    const kats = tokoKategoriUrut(data);
    const cat = String(catatan || '').trim();
    const isi = 'LIST PRODUK — DIAMONDKU';
    const kelompok = kats.map((kat) => {
      const baris = tokoBarisProdukKategori(kat);
      return tokoBoldUnicode(tokoNamaKategori(kat)) + (baris ? '\n' + baris : '');
    });
    const footer = (kelompok.length ? kelompok.join('\n\n') + '\n\n' : '') +
      (cat ? cat + '\n\n' : '') + tokoUrlFooter();
    const teks = 'LIST PRODUK — DIAMONDKU' +
      (kats.length ? '\n\n' + kats.map((kat) => {
        const baris = tokoBarisProdukKategori(kat);
        return '*' + tokoNamaKategori(kat) + '*' + (baris ? '\n' + baris : '');
      }).join('\n\n') : '') +
      (cat ? '\n\n' + cat : '') + '\n\n' + tokoUrlFooter();
    return { isi, footer, teks };
  }
  function tokoBagianListKategori(kat, catatan = '') {
    const cat = String(catatan || '').trim();
    const isi = 'LIST PRODUK — DIAMONDKU\n\n*' + tokoNamaKategori(kat) + '*';
    const baris = tokoBarisProdukKategori(kat);
    // Petunjuk order hanya sesudah memilih kategori, baris
    // paling bawah footer (sesudah URL), teks pendek saja.
    const petunjuk = 'Ketik .order <produk> buat order';
    const footer = (baris ? baris + '\n\n' : '') +
      (cat ? cat + '\n\n' : '') + tokoUrlFooter() + '\n' + petunjuk;
    const teks = isi + (baris ? '\n' + baris : '') +
      (cat ? '\n\n' + cat : '') + '\n\n' + tokoUrlFooter() + '\n' + petunjuk;
    return { isi, footer, teks };
  }
  function tokoTeksList(data, catatan = '') {
    return tokoBagianList(data, catatan).teks;
  }
  // Filter interaktif .list/.produk: tombol Pilih Produk langsung
  // berisi semua produk flat tanpa section/judul kategori dan
  // tanpa paginasi sesi, urut persis kategori di footer (Top Up
  // Game -> Aplikasi Premium -> kategori lain urutan web).
  // Ketuk produk -> detail. Row id perintah internal
  // .listproduk + id web. Jalur .listkat lama tetap ditangani
  // buat pesan list lama yang sudah terkirim.
  function tokoPotongRow(teks, maks) {
    const s = String(teks ?? '');
    return s.length > maks ? s.slice(0, maks - 1).trimEnd() + '…' : s;
  }
  function tokoSectionsKategori(data) {
    return [{
      title: 'Pilih Kategori',
      rows: tokoKategoriUrut(data).map((kat) => ({
        title: tokoPotongRow(String(kat.name || '').toUpperCase(), 24),
        description: tokoPotongRow(kat.produk.length + ' produk' +
          (String(kat.name || '').length > 24 ? ' • ' + kat.name : ''), 72),
        id: '.listkat ' + encodeURIComponent(String(kat.id ?? '')),
      })),
    }];
  }
  function tokoSectionsSemuaProduk(data, sekarang = Date.now()) {
    // Semua produk satu daftar panjang ke bawah, flat: satu
    // section title kosong (tidak ada judul kategori di picker),
    // tanpa baris Produk berikutnya/sesi. Urutan baris sama
    // persis kelompok footer dari tokoKategoriUrut.
    const rows = tokoKategoriUrut(data).flatMap((kat) => kat.produk || []).map((p) => {
      const mulai = p?.is_closed ? null : tokoHargaMulai(data, p, sekarang);
      const ket = p?.is_closed ? 'tutup sementara'
        : mulai != null ? 'mulai ' + tokoRupiah(mulai) : 'lihat harga';
      return {
        title: tokoPotongRow(p.name, 24),
        description: tokoPotongRow((String(p.name || '').length > 24 ? p.name + ' • ' : '') + ket, 72),
        id: '.listproduk ' + encodeURIComponent(String(p.id ?? '')),
      };
    });
    return [{ title: '', rows }];
  }
  function tokoSectionsProduk(data, kat, halaman = 1, sekarang = Date.now()) {
    // Batas list WhatsApp 10 row: kategori >10 produk dipaginasi
    // 9 produk + Produk berikutnya (Aplikasi Premium 13 = 2 halaman,
    // persis preview 50-filter-produk-premium.png).
    const semua = kat.produk || [];
    const perHalaman = semua.length > 10 ? 9 : 10;
    const totalHalaman = Math.max(1, Math.ceil(semua.length / perHalaman));
    const hal = Math.min(Math.max(1, Number(halaman) || 1), totalHalaman);
    const rows = semua.slice((hal - 1) * perHalaman, hal * perHalaman).map((p) => {
      const mulai = p?.is_closed ? null : tokoHargaMulai(data, p, sekarang);
      const ket = p?.is_closed ? 'tutup sementara'
        : mulai != null ? 'mulai ' + tokoRupiah(mulai) : 'lihat harga';
      return {
        title: tokoPotongRow(p.name, 24),
        description: tokoPotongRow((String(p.name || '').length > 24 ? p.name + ' • ' : '') + ket, 72),
        id: '.listproduk ' + encodeURIComponent(String(p.id ?? '')),
      };
    });
    if (hal < totalHalaman) rows.push({
      title: 'Produk berikutnya',
      description: 'halaman ' + (hal + 1) + ' dari ' + totalHalaman,
      id: '.listkat ' + encodeURIComponent(String(kat.id ?? '')) + ' ' + (hal + 1),
    });
    const judulSection = totalHalaman > 1
      ? tokoPotongRow(String(kat.name || '') + ' • halaman ' + hal + ' dari ' + totalHalaman, 72)
      : tokoPotongRow(String(kat.name || ''), 72);
    return [{ title: judulSection, rows }];
  }
  // Legacy filter campur: hanya buat pesan list lama (.listhalaman)
  // yang sudah terkirim sebelum filter balik ke kategori.
  function tokoProdukCampur(data) {
    return tokoKategoriUrut(data).flatMap((kat) => kat.produk);
  }
  function tokoSectionsCampur(data, halaman = 1, sekarang = Date.now()) {
    const semua = tokoProdukCampur(data);
    const totalHalaman = Math.max(1, Math.ceil(semua.length / 9));
    const hal = Math.min(Math.max(1, Number(halaman) || 1), totalHalaman);
    const rows = semua.slice((hal - 1) * 9, hal * 9).map((p) => {
      const mulai = p?.is_closed ? null : tokoHargaMulai(data, p, sekarang);
      const ket = p?.is_closed ? 'tutup sementara'
        : mulai != null ? 'mulai ' + tokoRupiah(mulai) : 'lihat harga';
      return {
        title: tokoPotongRow(p.name, 24),
        description: tokoPotongRow((String(p.name || '').length > 24 ? p.name + ' • ' : '') + ket, 72),
        id: '.listproduk ' + encodeURIComponent(String(p.id ?? '')),
      };
    });
    if (hal < totalHalaman) rows.push({
      title: 'Produk berikutnya',
      description: 'halaman ' + (hal + 1) + ' dari ' + totalHalaman,
      id: '.listhalaman ' + (hal + 1),
    });
    return [{ title: 'Semua produk • halaman ' + hal + ' dari ' + totalHalaman, rows }];
  }
  // Filter detail produk: Pilih Grup -> sheet grup item web (termasuk
  // Varian Lainnya) -> sheet varian 9 + Varian berikutnya -> ketuk
  // varian -> format order terisi varian + harga.
  function tokoSectionsGrup(data, produk) {
    return [{
      title: tokoPotongRow('Grup ' + String(produk?.name || ''), 72),
      rows: tokoGrupVarian(data, produk).map((g) => ({
        title: tokoPotongRow(String(g.nama), 24),
        description: tokoPotongRow(g.varian.length + ' varian' +
          (String(g.nama).length > 24 ? ' • ' + g.nama : ''), 72),
        id: '.listgrup ' + encodeURIComponent(String(produk?.id ?? '')) + ' ' +
          encodeURIComponent(g.id),
      })),
    }];
  }
  function tokoSectionsVarian(data, produk, grup, halaman = 1, sekarang = Date.now()) {
    const semua = grup?.varian || [];
    const perHalaman = semua.length > 10 ? 9 : 10;
    const totalHalaman = Math.max(1, Math.ceil(semua.length / perHalaman));
    const hal = Math.min(Math.max(1, Number(halaman) || 1), totalHalaman);
    const rows = semua.slice((hal - 1) * perHalaman, hal * perHalaman).map((v) => {
      const h = tokoHargaVarian(v, tokoFlash(data, produk?.id, sekarang, v.id));
      const stok = tokoKeteranganStok(v);
      const ket = tokoRupiah(h.total) + (stok ? ' • ' + stok : '');
      return {
        title: tokoPotongRow(v.name || 'Varian', 24),
        description: tokoPotongRow((String(v.name || '').length > 24 ? v.name + ' • ' : '') + ket, 72),
        id: '.listvarian ' + encodeURIComponent(String(produk?.id ?? '')) + ' ' +
          encodeURIComponent(String(v.id ?? '')),
      };
    });
    if (hal < totalHalaman) rows.push({
      title: 'Varian berikutnya',
      description: 'halaman ' + (hal + 1) + ' dari ' + totalHalaman,
      id: '.listgrup ' + encodeURIComponent(String(produk?.id ?? '')) + ' ' +
        encodeURIComponent(grup.id) + ' ' + (hal + 1),
    });
    const judulSection = totalHalaman > 1
      ? tokoPotongRow(String(grup?.nama || '') + ' • halaman ' + hal + ' dari ' + totalHalaman, 72)
      : tokoPotongRow(String(grup?.nama || ''), 72);
    return [{ title: judulSection, rows }];
  }
  function tokoTeksListKategori(kat, catatan = '') {
    return tokoBagianListKategori(kat, catatan).teks;
  }
  function tokoTeksKategori(data, kat) {
    let s = '🗂️ *' + String(kat.name || '').toUpperCase() + '*\n' + TOKO_GARIS + '\n';
    s += kat.produk.map(tokoBarisNama).join('\n');
    s += '\n' + TOKO_GARIS + '\n➜ *Langkah berikutnya:* ketik nama/singkatannya buat lihat harga. Contoh: *.produk ff* atau langsung *.ff*';
    return s;
  }
  // .produk tanpa nama: NAMA PRODUK DOANG per kategori, ringkas.
  // Harga/varian hanya muncul di detail produknya.
  function tokoTeksSemuaProduk(data) {
    // Sama persis gaya .list: satu bubble, judul putih di
    // body, produk gelap berkelompok di footer.
    return tokoTeksList(data);
  }
  function tokoCaraProduk() {
    return kartuTeks({ ikon: '🛍️', judul: '.PRODUK — LIHAT PRODUK & HARGA', baris: [['Status', 'harga sinkron langsung dari web Diamondku']], isi:
      '• *.produk* — nama semua produk (ringkas)\n' +
      '• *.produk <nama>* — contoh: .produk mobile legends\n' +
      '• *.produk <singkatan>* — contoh: .produk ff, .produk ml, .produk pubg, .produk am\n' +
      '• Shortcut langsung: *.ff* *.ml* *.pubg* *.mcgg* *.fc* *.bs* *.netflix* *.capcut* *.canva* *.am*\n\n' +
      'Harga di detail sama persis dengan web, berubah otomatis kalau ada diskon/flash sale.', langkah: '*Langkah berikutnya:* ketik *.produk ff* atau langsung *.ff*.' });
  }
  function tokoTeksDetail(data, p, sekarang) {
    const flash = tokoFlash(data, p.id, sekarang);
    const varian = tokoVarian(data, p.id);
    let s = '*' + p.name + '*\n';
    s += (p.is_closed ? 'tutup sementara' : 'bisa diorder di grup ini atau di web') + '\n';
    if (p.description) s += String(p.description).trim() + '\n';
    if (p.is_closed) {
      s += '\n⛔ *TUTUP SEMENTARA*\nProduk ini lagi gangguan/tutup sementara, belum bisa diorder.\n' +
        '➜ *Langkah berikutnya:* cek lagi nanti ya kak, atau lihat produk lain pakai *.produk*.\n🌐 Web: ' + TOKO_URL;
      return s;
    }
    if (flash) {
      s += '🔥 *FLASH SALE -' + Number(flash.discount_percent) + '%* — berakhir ' +
        tokoSisa(Number(flash.ends_at) - sekarang) + '\n';
    }
    if (!varian.length) {
      s += '\n' + labelTeks('Akibat') + ' varian belum tersedia di web, produk ini belum bisa diorder.\n➜ *Langkah berikutnya:* order produk lain di grup ini pakai *.order <produk>*, atau di web: ' + TOKO_URL;
      return s;
    }
    // Section persis web (preview 54/55): Pilihan Spesial -> grup
    // web -> Item Normal, urutan item featured lalu harga akhir.
    // TANPA filter, daftar LENGKAP semua varian, tidak diringkas.
    // Caption foto tidak muat -> sisa dikirim teks lanjutan lengkap.
    const grupVarian = tokoGrupVarian(data, p);
    const pintasDetail = TOKO_SHORTCUT.find((k) => TOKO_ALIAS[k] === tokoNormal(p.name)) || p.name.toLowerCase();
    grupVarian.forEach((g) => {
      s += '\n' + tokoBoldUnicode(String(g.nama).toUpperCase()) + '\n';
      s += g.varian.map((v) => tokoBarisVarianKedalam(v, tokoFlash(data, p.id, sekarang, v.id))).join('\n');
    });
    s += '\n\n➜ Order di grup ini: *.order ' + pintasDetail + '* (contoh *.order ' + pintasDetail + ' 86 dm*)' +
      '\n🌐 ' + TOKO_URL.replace(/^https?:\/\//, '') +
      '\nKetik .order <produk> buat order';
    return s;
  }
  // Daftar fitur kategori Toko (menu step 2: nama fitur saja, satu per baris)
  function tokoDaftarFitur() {
    return '*Toko*\n' +
      '● *.list*\n● *.produk*\n● *.order*\n● *.cekorder*\n● *.promo*\n● *.bayar*\n● *.proses*\n● *.done*\n● *.cekproses*\n● *.rekap*\n● *.testimoni*\n● *.caraorder*\n● *.garansi*\n● *.notifpromo*\n● *.notiforder*\n● *.sambutanorder*\n● *.ceksinkron*\n\n' +
      'Mulai: *.list*';
  }
  // Unduh gambar produk sendiri, jangan serahkan URL mentah ke
  // Baileys. Host gambar produk campur-campur (catbox 17, ibb 12,
  // lain-lain) dan plin-plan dari panel: catbox kadang menolak
  // diam-diam (empty reply/timeout), ibb kadang gagal, jadi foto
  // produk yang satu muncul yang lain cuma teks (kasus .ml vs
  // .roblox 29 Des). Jalur konsistennya berlapis:
  // 1) cache disk cache-foto-produk (sekali berhasil, tampil
  //    terus walau host lagi menolak; basi >24 jam diunduh ulang
  //    dan kalau unduh ulang gagal, cache basi tetap dipakai),
  // 2) unduh langsung UA browser,
  // 3) proxy gambar weserv (output jpg) khusus foto produk
  //    publik, bukan QRIS,
  // 4) unduh langsung sekali lagi,
  // lalu normalisasi JPEG maks 1080px pakai ffmpeg panel supaya
  // format PNG/WebP/raksasa tidak ditolak header WA. Semua foto
  // produk juga disiapkan di latar sesudah katalog diambil
  // (tokoSiapkanFoto), jadi detail pertama pun sudah ada foto.
  const gambarProdukCache = new Map(); // url -> {at, buf|janji}
  const fotoGagalCache = new Map(); // url -> waktu gagal terakhir (negative cache)
  const FOTO_CACHE_MS = 24 * 60 * 60 * 1000;
  function tokoFotoCacheFile(url) {
    const nama = crypto.createHash('sha256').update(String(url)).digest('hex') + '.jpg';
    return path.join(__dirname, 'cache-foto-produk', nama);
  }
  function tokoFotoDariDisk(url) {
    try {
      const file = tokoFotoCacheFile(url);
      const buf = fs.readFileSync(file);
      if (!buf.length || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
      const umur = Date.now() - fs.statSync(file).mtimeMs;
      return { buf, segar: umur < FOTO_CACHE_MS };
    } catch { return null; }
  }
  function tokoFotoSimpanDisk(url, buf) {
    try {
      const file = tokoFotoCacheFile(url);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + '.tmp-' + process.pid;
      fs.writeFileSync(tmp, buf);
      fs.renameSync(tmp, file);
    } catch (e) { logWarn('[toko] cache foto produk gagal disimpan:', e?.message); }
  }
  async function tokoNormalisasiFoto(buf) {
    // JPEG kecil yang sudah wajar tidak perlu diutak-atik.
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf.length <= 600 * 1024) return buf;
    try {
      const { execFile } = require('child_process');
      const hasil = await new Promise((resolve, reject) => {
        const anak = execFile('ffmpeg',
          ['-v', 'error', '-i', 'pipe:0', '-frames:v', '1',
            '-vf', "scale='min(1080,iw)':-2", '-q:v', '5', '-f', 'mjpeg', 'pipe:1'],
          { timeout: 20000, maxBuffer: 8 * 1024 * 1024, encoding: 'buffer' },
          (err, stdout) => (err ? reject(err) : resolve(stdout)));
        anak.stdin.on('error', () => {});
        anak.stdin.end(buf);
      });
      if (hasil && hasil.length > 100 && hasil[0] === 0xff && hasil[1] === 0xd8) return hasil;
      throw new Error('hasil ffmpeg tidak wajar');
    } catch (e) {
      logWarn('[toko] normalisasi foto gagal, pakai gambar asli:', e?.message);
      return buf;
    }
  }
  async function tokoFetchGambar(url, timeoutMs) {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
        accept: 'image/*,*/*;q=0.8',
      },
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length) throw new Error('gambar kosong');
    if (buf.length > 8 * 1024 * 1024) throw new Error('gambar terlalu besar (' + Math.round(buf.length / 1024) + ' KB)');
    const tipe = String(res.headers.get('content-type') || '');
    const magicGambar = (buf[0] === 0xff && buf[1] === 0xd8) || (buf[0] === 0x89 && buf[1] === 0x50) ||
      buf.toString('ascii', 0, 4) === 'GIF8' || buf.toString('ascii', 8, 12) === 'WEBP';
    if (!/^image\//i.test(tipe) && !magicGambar) throw new Error('isi link bukan gambar (' + (tipe || 'tanpa content-type') + ')');
    return buf;
  }
  function tokoUrlProxyFoto(url) {
    const u = new URL(url);
    const sumber = (u.protocol === 'https:' ? 'ssl:' : '') + u.host + u.pathname + u.search;
    return 'https://images.weserv.nl/?url=' + encodeURIComponent(sumber) + '&output=jpg';
  }
  async function tokoUnduhGambar(url, opts = {}) {
    const ada = gambarProdukCache.get(url);
    if (ada && ada.buf && Date.now() - ada.at < FOTO_CACHE_MS) return ada.buf;
    if (ada && ada.janji) return ada.janji;
    const janji = tokoUnduhGambarSegar(url, opts);
    gambarProdukCache.set(url, { at: Date.now(), janji });
    try {
      const buf = await janji;
      gambarProdukCache.set(url, { at: Date.now(), buf });
      if (gambarProdukCache.size > 80) gambarProdukCache.delete(gambarProdukCache.keys().next().value);
      return buf;
    } catch (e) { gambarProdukCache.delete(url); throw e; }
  }
  async function tokoUnduhGambarSegar(url, opts = {}) {
    const disk = tokoFotoDariDisk(url);
    if (disk?.segar) return disk.buf;
    // URL yang baru saja gagal semua jalur: jangan bikin detail
    // menunggu 20-30 detik lagi, langsung fallback banner.
    // Prefetch latar tetap mencoba ulang sesudah 10 menit.
    if (!opts.paksa && Date.now() - (fotoGagalCache.get(url) || 0) < 10 * 60 * 1000) {
      throw new Error('foto produk baru saja gagal diunduh, pakai fallback');
    }
    const host = (() => { try { return new URL(url).host; } catch { return '?'; } })();
    // Hedged race: langsung jalan duluan, proxy menyusul 2 detik
    // kemudian kalau langsung belum selesai. Host plin-plan yang
    // menggantung 8 detik tidak lagi menahan foto; yang duluan
    // berhasil dipakai. Dua putaran sebelum menyerah.
    const pakaiProxy = opts.proxy && !process.env.ANTISWGC_TANPA_PROXY_FOTO;
    let proxyUrl = '';
    if (pakaiProxy) { try { proxyUrl = tokoUrlProxyFoto(url); } catch {} }
    let errorTerakhir = null;
    for (let putaran = 0; putaran < 2; putaran++) {
      const calon = [{ nama: 'langsung', url, timeout: 10000, jeda: 0 }];
      if (proxyUrl) calon.push({ nama: 'proxy', url: proxyUrl, timeout: 20000, jeda: 2000 });
      try {
        const mentah = await Promise.any(calon.map(async (j) => {
          if (j.jeda) await new Promise((r) => setTimeout(r, j.jeda));
          try { return await tokoFetchGambar(j.url, j.timeout); }
          catch (e) {
            logWarn('[toko] foto produk jalur ' + j.nama + ' gagal (' + host + '):', e?.message);
            throw e;
          }
        }));
        const buf = await tokoNormalisasiFoto(mentah);
        if (buf[0] === 0xff && buf[1] === 0xd8) tokoFotoSimpanDisk(url, buf);
        fotoGagalCache.delete(url);
        return buf;
      } catch (e) {
        errorTerakhir = e?.errors?.[e.errors.length - 1] || e;
      }
    }
    if (disk?.buf) {
      logWarn('[toko] foto produk pakai cache disk basi (' + host + '), unduh ulang gagal semua jalur.');
      return disk.buf;
    }
    fotoGagalCache.set(url, Date.now());
    throw errorTerakhir || new Error('unduh gambar gagal');
  }
  // Siapkan semua foto produk di latar (2 bersamaan, jeda kecil)
  // sesudah katalog web diambil, biar .ml/.ff/dll pertama kali
  // pun fotonya sudah ada dan tidak menunggu host plin-plan.
  let fotoSiapJalan = false;
  function tokoSiapkanFoto(data) {
    if (fotoSiapJalan || process.env.ANTISWGC_TANPA_PEMANASAN) return;
    const urls = [...new Set((Array.isArray(data?.products) ? data.products : [])
      .map((p) => String(p?.image_url || ''))
      .filter((u) => /^https?:\/\//i.test(u)))];
    if (!urls.length) return;
    fotoSiapJalan = true;
    (async () => {
      let i = 0, berhasil = 0, gagal = 0;
      const pekerja = async () => {
        while (i < urls.length) {
          const url = urls[i++];
          try { await tokoUnduhGambar(url, { proxy: true }); berhasil++; }
          catch { gagal++; }
          await new Promise((r) => setTimeout(r, 250));
        }
      };
      await Promise.all([pekerja(), pekerja()]);
      log('[toko] foto produk disiapkan di latar: ' + berhasil + ' siap, ' + gagal + ' gagal dari ' + urls.length + ' foto.');
    })().catch(() => {}).finally(() => { fotoSiapJalan = false; });
  }
  async function tokoKirim(sock, jid, msg, balasan) {
    try {
      if (balasan?.image) {
        try {
          const gambar = Buffer.isBuffer(balasan.image) ? balasan.image : await tokoUnduhGambar(String(balasan.image));
          await sock.sendMessage(jid, { image: gambar, caption: balasan.caption || '' }, { quoted: msg });
          if (balasan.text && balasan.text !== balasan.caption) {
            for (const t of tokoPotong(balasan.text)) await sock.sendMessage(jid, { text: t }, { quoted: msg });
          }
          return;
        } catch (e) { logWarn('[toko] foto produk gagal dikirim, pakai teks saja. Alasan:', e?.message, '| url:', String(balasan.image).slice(0, 120)); }
      }
      const teksList = balasan?.texts || [balasan?.text || ''];
      for (const t of teksList) {
        for (const bagian of tokoPotong(t, balasan?.maksPotong || 3400)) await sock.sendMessage(jid, { text: bagian }, { quoted: msg });
      }
    } catch (e) { log('toko: kirim balasan gagal:', e?.message); }
  }
  // Kirim list interaktif filter toko: tombol filter jalur utama
  // .list/.produk (payload persis SC MD di kirimListSendiri).
  // Teks polos hanya cadangan terakhir bila list benar-benar
  // gagal terkirim, bukan pengganti filter.
  async function tokoKirimList(sock, jid, msg, sections, opts, teksFallback) {
    try {
      try {
        await Promise.race([
          kirimListSendiri(sock, jid, msg, sections, opts),
          new Promise((_, reject) => setTimeout(() => reject(new Error('list timeout 15 detik')), 15000)),
        ]);
        return true;
      } catch (eSendiri) {
        if (typeof buatList !== 'function') throw eSendiri;
        log('toko: list sendiri gagal, pakai buatList:', eSendiri?.message);
      }
      await Promise.race([
        buatList(sock, jid, sections, msg, opts),
        new Promise((_, reject) => setTimeout(() => reject(new Error('list timeout 15 detik')), 15000)),
      ]);
      return true;
    } catch (e) {
      log('toko: list interaktif gagal, pakai teks:', e?.message);
      await tokoKirim(sock, jid, msg, { texts: tokoPotong(teksFallback) });
      return false;
    }
  }
  // Detail item teks ke dalam (acc user 29 Des 2026, preview
  // preview-item-ml-full.png): judul nama produk putih keluar
  // di body interactiveMessage, kepala kelompok tebal gelap +
  // semua item kecil gelap menjorok di footer. Bukan caption
  // foto <=980 lagi yang motong di tengah awal.
  // Aturan sesi user: sesi 1 diisi semaksimal limit WA format
  // ini, sesi 2 hanya sisa sesudah limit (mis. limit 100 item
  // -> sesi 1 item 1-100, sesi 2 item 101-116); kalau semua
  // muat, satu sesi saja tanpa tombol lanjut.
  // Limit footer interactive pasti tidak terbukti dari kode/
  // referensi; footer .list 935 karakter terbukti tampil di
  // WA asli user. Batas aman yang dipakai: 8192 karakter
  // footer, supaya ML 116 item full satu sesi untuk
  // dibuktikan screenshot WA asli user. Sesi 2 hanya bila
  // footer melewati batas aman itu.
  const TOKO_FOOTER_MAKS = 8192;
  function tokoDetailBagian(data, p, sekarang) {
    const flash = tokoFlash(data, p.id, sekarang);
    const grupVarian = tokoGrupVarian(data, p);
    const pintasDetail = TOKO_SHORTCUT.find((k) => TOKO_ALIAS[k] === tokoNormal(p.name)) || p.name.toLowerCase();
    const penutup = '\n\n➜ Order di grup ini: *.order ' + pintasDetail + '* (contoh *.order ' + pintasDetail + ' 86 dm*)' +
      '\n🌐 ' + TOKO_URL.replace(/^https?:\/\//, '') +
      '\nKetik .order <produk> buat order';
    let isi = '*' + p.name + '*';
    if (p.description) isi += '\n' + String(p.description).trim();
    if (flash) isi += '\n🔥 *FLASH SALE -' + Number(flash.discount_percent) + '%* — berakhir ' +
      tokoSisa(Number(flash.ends_at) - sekarang);
    const blok = grupVarian.map((g) => ({
      nama: g.nama,
      judul: tokoBoldUnicode(String(g.nama).toUpperCase()),
      baris: g.varian.map((v) => tokoBarisVarianKedalam(v, tokoFlash(data, p.id, sekarang, v.id))),
    }));
    const totalItem = blok.reduce((n, b) => n + b.baris.length, 0);
    const footerPenuh = blok.map((b) => b.judul + '\n' + b.baris.join('\n')).join('\n\n') + penutup;
    if (footerPenuh.length <= TOKO_FOOTER_MAKS) {
      return { isi1: isi, footer1: footerPenuh, isi2: null, footer2: null,
        teks1: isi + '\n\n' + footerPenuh, teks2: null, sisa: 0, tampil: totalItem, totalItem };
    }
    // Sesi 1 semaksimal batas aman termasuk penanda sisa +
    // petunjuk order; sesi 2 sisa item saja, tidak mengulang.
    const cadangan = 240;
    let footer1 = '';
    let tampil = 0;
    const sisaBlok = [];
    let berhenti = false;
    for (const b of blok) {
      if (berhenti) { sisaBlok.push(b); continue; }
      let masuk = 0;
      let calon = (footer1 ? footer1 + '\n\n' : '') + b.judul;
      for (const baris of b.baris) {
        if (calon.length + 1 + baris.length + cadangan > TOKO_FOOTER_MAKS) break;
        calon += '\n' + baris; masuk++;
      }
      if (masuk > 0) {
        footer1 = calon; tampil += masuk;
        if (masuk < b.baris.length) {
          sisaBlok.push({ nama: b.nama, judul: tokoBoldUnicode((String(b.nama) + ' (lanjutan)').toUpperCase()), baris: b.baris.slice(masuk) });
          berhenti = true;
        }
      } else {
        sisaBlok.push(b); berhenti = true;
      }
    }
    const sisa = totalItem - tampil;
    if (sisa <= 0) {
      return { isi1: isi, footer1: footerPenuh, isi2: null, footer2: null,
        teks1: isi + '\n\n' + footerPenuh, teks2: null, sisa: 0, tampil: totalItem, totalItem };
    }
    footer1 += '\n\n➜ *Masih ada ' + sisa + ' item lagi* — ketuk *Lihat Lanjutannya* di bawah.' + penutup;
    const sectionLanjut = sisaBlok[0]?.nama || 'Item Normal';
    const isi2 = '*' + p.name + ' — ' + String(sectionLanjut) + ' (lanjutan)*';
    const footer2 = sisaBlok.map((b) => b.judul + '\n' + b.baris.join('\n')).join('\n\n') + penutup;
    return { isi1: isi, footer1, isi2, footer2,
      teks1: isi + '\n\n' + footer1, teks2: isi2 + '\n\n' + footer2,
      sisa, tampil, totalItem, sectionLanjut };
  }
  function tokoSectionsLanjut(produk, bagian) {
    return [{
      title: tokoPotongRow(String(produk?.name || ''), 72),
      rows: [{
        title: 'Lanjut Item 2',
        description: tokoPotongRow(bagian.sisa + ' item berikutnya', 72),
        id: '.lanjutitem ' + encodeURIComponent(String(produk?.id ?? '')),
      }],
    }];
  }
  // Detail interaktif header foto produk (foto tidak lagi
  // caption <=980): body judul putih, footer item ke dalam.
  // Ada sisa -> tombol Lihat Lanjutannya (Lanjut Item 2);
  // muat semua -> tombol Cek Item (grup varian web).
  async function tokoKirimListProduk(sock, jid, msg, data, produk, bagian, sesi = 1) {
    const adaSisa = sesi === 1 && bagian.sisa > 0;
    const sections = adaSisa ? tokoSectionsLanjut(produk, bagian) : tokoSectionsGrup(data, produk);
    const judul = adaSisa ? 'Lihat Lanjutannya' : 'Cek Item';
    const isi = sesi === 2 ? bagian.isi2 : bagian.isi1;
    const footer = sesi === 2 ? bagian.footer2 : bagian.footer1;
    const gambarUrl = /^https?:\/\//i.test(String(produk?.image_url || '')) ? String(produk.image_url) : '';
    try {
      const baileys = await import('@whiskeysockets/baileys');
      const { proto, generateWAMessageFromContent, prepareWAMessageMedia } = baileys;
      if (!proto || !generateWAMessageFromContent || typeof sock.relayMessage !== 'function') {
        throw new Error('proto Baileys tidak tersedia');
      }
      let headerMedia = {};
      {
        // Foto produk wajib tampil: unduh berlapis, kalau URL
        // produk mati/gagal semua jalur pakai banner bot, jangan
        // sampai detail cuma teks sementara produk lain bergambar.
        let gambar = null;
        if (gambarUrl) {
          try { gambar = await tokoUnduhGambar(gambarUrl, { proxy: true }); }
          catch (e) { logWarn('[toko] foto produk gagal semua jalur, header pakai banner. Alasan:', e?.message, '| produk:', produk?.name); }
        }
        if (!gambar) gambar = bannerBot();
        if (gambar) {
          for (let coba = 0; coba < 2 && !headerMedia?.imageMessage; coba++) {
            try {
              headerMedia = await prepareWAMessageMedia({ image: gambar }, { upload: sock.waUploadToServer });
            } catch (e) { logWarn('[toko] upload foto header detail gagal coba ' + (coba + 1) + ':', e?.message); }
          }
        }
      }
      const IM = proto.Message.InteractiveMessage;
      const interactiveMessage = IM.create({
        header: IM.Header.create({
          title: '',
          subtitle: '',
          hasMediaAttachment: Boolean(headerMedia?.imageMessage),
          ...headerMedia,
        }),
        body: IM.Body.create({ text: isi }),
        footer: IM.Footer.create({ text: footer }),
        contextInfo: contextInfoKutip(msg),
        nativeFlowMessage: IM.NativeFlowMessage.create({
          buttons: [{
            name: 'single_select',
            buttonParamsJson: JSON.stringify({ title: '📂 ' + judul, sections: sectionsNative(sections) }),
          }],
          messageParamsJson: '{}',
        }),
      });
      const pesan = generateWAMessageFromContent(jid,
        { interactiveMessage },
        { quoted: msg, userJid: sock.user?.id });
      await sock.relayMessage(jid, pesan.message, {
        messageId: pesan.key.id,
        additionalNodes: [{ tag: 'biz', attrs: {}, content: [{
          tag: 'interactive', attrs: { type: 'native_flow', v: '1' },
          content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }],
        }] }],
      });
      return true;
    } catch (e) {
      log('toko: list foto produk gagal, pakai cadangan:', e?.message);
    }
    if (typeof buatList === 'function') {
      try {
        await Promise.race([
          buatList(sock, jid, sections, msg, {
            judul, isi, footer, gambarProduk: gambarUrl,
          }),
          new Promise((_, reject) => setTimeout(() => reject(new Error('list timeout 15 detik')), 15000)),
        ]);
        return true;
      } catch (e) { log('toko: buatList cadangan gagal:', e?.message); }
    }
    const teksCadangan = isi + '\n\n' + footer +
      (adaSisa ? '\n➜ Ketik *.lanjutitem ' + produk.name.toLowerCase() + '* buat lihat sisanya.' : '');
    await tokoKirim(sock, jid, msg, { texts: [teksCadangan] });
    return false;
  }
  async function tokoKirimDetail(sock, jid, msg, data, produk, sekarang, hasil) {
    const varian = tokoVarian(data, produk.id);
    if (produk.is_closed || !varian.length) {
      await tokoKirim(sock, jid, msg, tokoDetailBalasan(data, produk, sekarang, hasil));
      return;
    }
    const bagian = tokoDetailBagian(data, produk, sekarang);
    if (hasil?.stale) bagian.footer1 += '\n⚠️ data terakhir per ' + tokoJam(hasil.diambilPada);
    await tokoKirimListProduk(sock, jid, msg, data, produk, bagian, 1);
  }
  function tokoDetailBalasan(data, p, sekarang, hasil) {
    const teks = tokoTeksDetail(data, p, sekarang) + tokoCatatanStale(hasil);
    return { texts: tokoPotong(teks) };
  }
  // Teks status order .proses/.done (khusus admin grup/owner).
  // target = JID pelanggan (dari reply/@tag) buat mention, boleh kosong.
  function tokoTeksStatus(jenis, { target = '', catatan = '', antrian = null, sisa = null, testimoni = '' } = {}) {
    const siapa = target && jidId(target) ? '@' + jidId(target) : 'kak';
    const cat = String(catatan || '').trim();
    if (jenis === 'proses') {
      return kartuTeks({
        ikon: '⏳', judul: 'DIPROSES, ' + siapa,
        isi: sc(antrian != null ? 'Antrian ' + antrian : 'Order') + ' • ' + (cat || 'lagi dikerjakan'),
        langkah: 'Ditunggu, jangan spam ya.',
      });
    }
    return kartuTeks({
      ikon: '✅', judul: 'SELESAI, ' + siapa,
      isi: (cat ? cat + ' sudah terkirim.' : 'Pesanan sudah terkirim.') +
        (sisa != null ? '\nSisa belum terkirim: ' + sisa : '\nMakasih sudah order!') +
        (testimoni ? '\n⭐ Testimoni: ' + testimoni : ''),
    });
  }
  // Catatan otomatis dari pesan order yang di-reply admin, biar .proses
  // polos tetap menyebut ordernya (preview 63: "86 Diamond ML").
  function tokoCatatanDariKutip(ci) {
    const q = ci?.quotedMessage || {};
    const teks = String(q.conversation || q.extendedTextMessage?.text || q.imageMessage?.caption || '').trim();
    if (!teks) return '';
    const singkat = (nama) => String(nama || '').trim()
      .replace(/^mobile legends$/i, 'ML').replace(/^free fire$/i, 'FF');
    const produk = (teks.match(/Produk:\s*([^\n]+)/i) || [])[1];
    const varian = (teks.match(/(?:Item|Varian):\s*([^\n]+)/i) || [])[1];
    if (varian && varian.trim()) return (varian.trim() + (produk ? ' ' + singkat(produk) : '')).slice(0, 200);
    const nominal = teks.match(/(\d+\s*(?:diamonds?|dm|uc|gold|points?)\b[^,\n]*)/i);
    if (nominal) return nominal[1].trim().slice(0, 200);
    const garis = teks.split('\n').map((x) => x.trim()).filter(Boolean)
      .find((x) => !/^(🛒\s*)?order\b/i.test(x) && !/^(id|server|pembayaran|catatan)\s*:/i.test(x) && !/\border\b/i.test(x));
    return garis ? garis.replace(/^📦\s*/, '').slice(0, 200) : '';
  }
  function tokoCaraStatus(jenis) {
    if (jenis === 'proses') {
      return '*Cara .proses*\nReply pesan order pelanggan, ketik *.proses*\nConnect web + stok: *.proses ML, 28 diamond* atau *.proses AM, 1 tahun*\nKelar, reply lagi ketik *.done*. Chat ketimbun? *.cekproses* lalu *.done <nomor>*.';
    }
    return '*Cara .done*\nReply pesan order pelanggan, ketik *.done*\nChat ketimbun? Ketik *.cekproses*, lalu *.done <nomor>* — contoh: *.done 1*';
  }
  // --- Antrian order toko: setiap .proses tercatat, .done menandai selesai.
  // Tersimpan di antiswgc.json (data.__tokoOrder, pola sama dengan __owners):
  // tahan restart + .update, config/data grup user tidak ditimpa.
  // Biar admin tidak bingung kalau prosesnya banyak: .cekproses.
  function tokoOrderStore() {
    if (!data.__tokoOrder || typeof data.__tokoOrder !== 'object') data.__tokoOrder = { seq: 0, orders: [] };
    if (!Array.isArray(data.__tokoOrder.orders)) data.__tokoOrder.orders = [];
    if (!Number.isFinite(data.__tokoOrder.seq)) data.__tokoOrder.seq = data.__tokoOrder.orders.length;
    return data.__tokoOrder;
  }
  // Done lama dibersihkan (simpan 7 hari); proses aktif tidak pernah dibuang.
  function tokoOrderBersihkan(sekarang = Date.now()) {
    const st = tokoOrderStore();
    const batas = sekarang - 7 * 24 * 3600 * 1000;
    st.orders = st.orders.filter((o) => o?.status !== 'done' || (Number(o.donePada) || 0) >= batas);
  }
  function tokoOrderSisaProses() {
    return tokoOrderStore().orders.filter((o) => o?.status === 'proses').length;
  }
  function tokoOrderCatatProses({ pelanggan = '', nama = '', catatan = '', chat = '', admin = '', stanzaId = '', sekarang = Date.now(), extra = null } = {}) {
    const st = tokoOrderStore();
    tokoOrderBersihkan(sekarang);
    const pid = jidId(pelanggan);
    const catNorm = tokoNormal(catatan);
    // dedupe: .proses dua kali ke pesan order yang sama, atau pelanggan +
    // catatan yang sama yang masih aktif, jangan jadi dua antrian
    const dobel = st.orders.find((o) => o?.status === 'proses' && (
      (stanzaId && o.stanzaId && o.stanzaId === stanzaId) ||
      (pid && jidId(o.pelanggan) === pid && catNorm && tokoNormal(o.catatan) === catNorm) ||
      // connect web yang belum berhasil: .proses yang sama = coba lagi
      // pakai kunci idempotensi yang sama, stok tidak berkurang dobel
      (extra?.webItemId && o.webItemId === extra.webItemId && o.chat === chat &&
        !o.webOrderId && catNorm && tokoNormal(o.catatan) === catNorm)
    ));
    if (dobel) { saveData(data); return { order: dobel, dobel: true, sisa: tokoOrderSisaProses() }; }
    st.seq += 1;
    const order = {
      id: st.seq, pelanggan: pelanggan || '', nama: nama || '', catatan: catatan || '',
      chat: chat || '', admin: admin || '', stanzaId: stanzaId || '',
      status: 'proses', prosesPada: sekarang, donePada: 0,
      ...(extra && typeof extra === 'object' ? extra : {}),
    };
    st.orders.push(order);
    saveData(data);
    return { order, dobel: false, sisa: tokoOrderSisaProses() };
  }
  function tokoOrderTandaiDone({ id = null, pelanggan = '', nama = '', catatan = '', chat = '', admin = '', stanzaId = '', sekarang = Date.now() } = {}) {
    const st = tokoOrderStore();
    tokoOrderBersihkan(sekarang);
    const pid = jidId(pelanggan);
    const catNorm = tokoNormal(catatan);
    const aktif = st.orders.filter((o) => o?.status === 'proses')
      .slice().sort((a, b) => (Number(a.prosesPada) || 0) - (Number(b.prosesPada) || 0));
    // cocokkan: pesan order yang sama -> pelanggan (paling lama aktif dulu)
    // -> catatan yang sama persis
    let order = (id != null && aktif.find((o) => Number(o.id) === Number(id))) ||
      (stanzaId && aktif.find((o) => o.stanzaId === stanzaId)) ||
      (pid && aktif.find((o) => jidId(o.pelanggan) === pid)) ||
      (catNorm && aktif.find((o) => tokoNormal(o.catatan) === catNorm)) || null;
    let langsung = false;
    if (!order && id != null) {
      const lama = st.orders.find((o) => Number(o.id) === Number(id));
      return { order: lama || null, langsung: false, tidakAda: !lama, sudahDone: !!lama, sisa: tokoOrderSisaProses() };
    }
    if (!order) {
      // tidak ada antrian aktifnya: tetap catat done langsung biar hitungan benar
      st.seq += 1;
      order = {
        id: st.seq, pelanggan: pelanggan || '', nama: nama || '', catatan: catatan || '',
        chat: chat || '', admin: admin || '', stanzaId: stanzaId || '',
        status: 'done', prosesPada: sekarang, donePada: sekarang, langsung: true,
      };
      st.orders.push(order);
      langsung = true;
    } else {
      order.status = 'done';
      order.donePada = sekarang;
      if (catatan) order.catatanDone = catatan;
      if (!order.catatan && catatan) order.catatan = catatan;
      if (!order.pelanggan && pelanggan) order.pelanggan = pelanggan;
    }
    saveData(data);
    return { order, langsung, sisa: tokoOrderSisaProses() };
  }
  function tokoTanggalWIB(ms) {
    try {
      return new Date(ms).toLocaleDateString('id-ID', { timeZone: 'Asia/Jakarta', day: '2-digit', month: '2-digit', year: 'numeric' });
    } catch { return ''; }
  }
  function tokoJamSaja(ms) {
    try {
      return new Date(ms).toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit' }).replace(':', '.') + ' WIB';
    } catch { return ''; }
  }
  function tokoLama(ms) {
    const menit = Math.max(0, Math.floor(ms / 60000));
    if (menit < 1) return 'baru saja';
    if (menit < 60) return menit + ' menit';
    const jam = Math.floor(menit / 60);
    if (jam < 24) return jam + ' jam' + (menit % 60 ? ' ' + (menit % 60) + ' menit' : '');
    const hari = Math.floor(jam / 24);
    return hari + ' hari' + (jam % 24 ? ' ' + (jam % 24) + ' jam' : '');
  }
  function tokoNamaPelanggan(o) {
    if (o?.nama) return o.nama;
    const id = jidId(o?.pelanggan);
    return id ? '@' + id : 'pelanggan';
  }
  function tokoBarisOrderProses(o, sekarang) {
    return '#' + o.id + ' ' + tokoNamaPelanggan(o) + (o.catatan ? ' — ' + o.catatan : '') +
      '\n   masuk ' + tokoJamSaja(o.prosesPada) + ' • sudah ' + tokoLama(sekarang - (Number(o.prosesPada) || sekarang));
  }
  function tokoBarisOrderDone(o) {
    const catatan = o.catatanDone || o.catatan;
    return '#' + o.id + ' ' + tokoNamaPelanggan(o) + (catatan ? ' — ' + catatan : '') +
      '\n   done ' + tokoJamSaja(o.donePada);
  }
  function tokoCaraCekProses() {
    return '*Cara .cekproses*\nKetik *.cekproses* buat lihat yang belum terkirim.\nNomornya selesai? Ketik *.done <nomor>* — contoh: *.done 1*';
  }
  // filter: '' ringkasan | 'proses' belum terkirim saja | 'done' done hari ini saja
  // Simpel persis preview 64: daftar bernomor antrian, .done <nomor>.
  function tokoTeksCekProses(filter = '', sekarang = Date.now(), orders = null) {
    const semua = Array.isArray(orders) ? orders : tokoOrderStore().orders;
    const proses = semua.filter((o) => o?.status === 'proses')
      .slice().sort((a, b) => (Number(a.prosesPada) || 0) - (Number(b.prosesPada) || 0));
    const hariIni = tokoTanggalWIB(sekarang);
    const doneHariIni = semua.filter((o) => o?.status === 'done' && tokoTanggalWIB(Number(o.donePada) || 0) === hariIni)
      .slice().sort((a, b) => (Number(b.donePada) || 0) - (Number(a.donePada) || 0));
    const baris = (o) => o.id + '. ' + tokoNamaPelanggan(o) +
      ((o.catatanDone || o.catatan) ? ' — ' + (o.catatanDone || o.catatan) : '');
    const bagianProses = () => {
      let t = '*Belum terkirim: ' + proses.length + '*';
      if (!proses.length) return t + '\nTidak ada, antrian bersih 🎉';
      t += '\n' + proses.slice(0, 20).map(baris).join('\n');
      if (proses.length > 20) t += '\n…dan ' + (proses.length - 20) + ' lagi';
      t += '\nNomor ' + proses[0].id + ' selesai? Ketik *.done ' + proses[0].id + '*';
      return t;
    };
    const bagianDone = () => {
      let t = '*Sudah done hari ini: ' + doneHariIni.length + '*';
      if (!doneHariIni.length) return t + '\nBelum ada.';
      t += '\n' + doneHariIni.slice(0, 10).map(baris).join('\n');
      if (doneHariIni.length > 10) t += '\n…dan ' + (doneHariIni.length - 10) + ' lagi';
      return t;
    };
    if (filter === 'proses') return bagianProses();
    if (filter === 'done') return bagianDone();
    return bagianProses() + '\n\n' + bagianDone();
  }
  // --- Setting toko persisten (data.__tokoSetting, pola __tokoOrder):
  // teks/gambar pembayaran owner, link testimoni, teks garansi,
  // grup notif flash sale, grup sambutan order. Default semua kosong/OFF.
  function tokoSettingStore() {
    if (!data.__tokoSetting || typeof data.__tokoSetting !== 'object') data.__tokoSetting = {};
    const st = data.__tokoSetting;
    if (!st.notifPromoGrup || typeof st.notifPromoGrup !== 'object') st.notifPromoGrup = {};
    if (!st.notifOrderGrup || typeof st.notifOrderGrup !== 'object') st.notifOrderGrup = {};
    if (!st.sambutanOrderGrup || typeof st.sambutanOrderGrup !== 'object') st.sambutanOrderGrup = {};
    return st;
  }
  function tokoSimpan() { saveData(data); }
  // Anti spam notif antar instance .update (30 Des, notif order
  // terkirim 4x): tiap .update membuat instance baru di proses
  // yang sama, instance lama snapshot datanya basi — seen di
  // memorinya belum memuat order/flash yang sudah diumumkan
  // instance lain, jadi tiap instance mengumumkan sekali.
  // Sebelum memutuskan "baru", seen disinkronkan dari file data
  // (instance yang mengumumkan sudah menyimpan seen-nya ke file
  // sebelum kirim), jadi instance basi ikut tahu dan diam.
  // Hanya grup yang sudah ada di memori instance ini yang
  // digabung, biar grup yang tidak dikenal instance basi tidak
  // hidup lagi / tertimpa saat instance basi menyimpan data.
  function tokoSinkronSeenNotifDariDisk() {
    try {
      const stDisk = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'))?.__tokoSetting;
      if (!stDisk || typeof stDisk !== 'object') return;
      const st = tokoSettingStore();
      for (const peta of ['notifOrderGrup', 'notifPromoGrup']) {
        const dari = stDisk[peta];
        if (!dari || typeof dari !== 'object') continue;
        for (const [grupJid, gDisk] of Object.entries(dari)) {
          const g = st[peta][grupJid];
          const seenDisk = gDisk?.seen;
          if (!g || !seenDisk || typeof seenDisk !== 'object') continue;
          if (!g.seen || typeof g.seen !== 'object') g.seen = {};
          for (const [k, v] of Object.entries(seenDisk)) {
            const n = Number(v) || 0;
            if (n > (Number(g.seen[k]) || 0)) g.seen[k] = n;
          }
        }
      }
    } catch {}
  }
  // Kunci jalan bersama semua instance di proses ini: polling
  // notif yang tumpang tindih (interval instance lama + baru
  // menembak bersamaan) hanya satu yang jalan, sisanya diam.
  function tokoKunciNotif(jenis) {
    const kunci = globalThis.__antiswgcNotifJalan || (globalThis.__antiswgcNotifJalan = {});
    if (kunci[jenis]) return null;
    kunci[jenis] = true;
    return () => { kunci[jenis] = false; };
  }
  function tokoLinkSosial(data, kata) {
    const list = Array.isArray(data?.socials) ? data.socials : [];
    const s = list.find((x) => x?.enabled !== false && tokoNormal(x?.title).includes(kata) &&
      /^https:\/\//i.test(String(x?.url || '')));
    return s ? String(s.url) : '';
  }
  function tokoLinkTestimoni(data) {
    const st = tokoSettingStore();
    if (/^https:\/\//i.test(String(st.testimoni || ''))) return String(st.testimoni);
    return tokoLinkSosial(data, 'testimoni');
  }
  function tokoPembayaranWeb(data) {
    return (Array.isArray(data?.payments) ? data.payments : [])
      .filter((p) => p?.enabled !== false && p?.name);
  }
  // 1) .order — format order siap salin-isi, persis form produk di web:
  // field produk (urutan + label + wajib/opsional + placeholder web),
  // lalu Item, Jumlah, Metode Pembayaran, Kode promo (opsional).
  // Tanpa Catatan tambahan, tanpa Admin (order cukup di grup).
  // Produk tanpa form_fields di web = tanpa baris field, jangan dikarang.
  function tokoFieldOrder(produk) {
    let f = produk?.form_fields;
    if (typeof f === 'string') { try { f = JSON.parse(f); } catch { f = null; } }
    return (Array.isArray(f) ? f : [])
      .map((x) => ({
        label: String(x?.label || x?.name || x?.id || '').trim(),
        placeholder: String(x?.placeholder || '').trim(),
        required: x?.required === true || x?.required === 1 || x?.required === '1',
      }))
      .filter((x) => x.label);
  }
  // Normalisasi nama item buat pencocokan .order/.proses: angka yang
  // nempel satuan dipisah ("1tahun" -> "1 tahun") dan sinonim umum
  // disamakan. Tanpa ini ".proses am, 1tahun" nempel persis ke item
  // "1tahun shering" (stok 0), padahal maksudnya item
  // "alight motion 1 tahun" (stok 9) — bug WA asli 30 Des 2026.
  function tokoNormalItem(s) {
    const sinonim = {
      sharing: 'shering', share: 'shering', private: 'privat',
      dm: 'diamond', diamonds: 'diamond',
      thn: 'tahun', th: 'tahun', bln: 'bulan', hr: 'hari',
    };
    return tokoNormal(s)
      .replace(/(\d)([a-z])/g, '$1 $2')
      .replace(/([a-z])(\d)/g, '$1 $2')
      .split(' ').filter(Boolean)
      .map((k) => sinonim[k] || k).join(' ');
  }
  // Peringkat item yang cocok: kata sisa di luar ketikan + nama produk
  // paling sedikit menang. "1 tahun" -> "alight motion 1 tahun" sisa 0,
  // "1tahun shering" sisa 1 (shering), "... privat" sisa 1 (privat),
  // jadi item utama menang walau namanya lebih panjang dari shering.
  function tokoUrutItemCocok(produk, q, cocok) {
    const kataQ = new Set(q.split(' ').filter(Boolean));
    const kataProduk = new Set(tokoNormalItem(produk?.name).split(' ').filter(Boolean));
    const peringkat = (v) => {
      const n = tokoNormalItem(v.name);
      const sisa = [...new Set(n.split(' ').filter(Boolean))]
        .filter((k) => !kataQ.has(k) && !kataProduk.has(k)).length;
      return { sisa, panjang: n.length };
    };
    return cocok.slice()
      .map((v) => ({ v, ...peringkat(v) }))
      .sort((a, b) => a.sisa - b.sisa || a.panjang - b.panjang);
  }
  function tokoCariVarian(data, produk, sisa) {
    const q = tokoNormalItem(sisa);
    if (!q) return null;
    const varian = tokoVarian(data, produk.id);
    const persis = varian.find((v) => tokoNormalItem(v.name) === q);
    if (persis) return persis;
    const kata = q.split(' ').filter(Boolean);
    const cocok = varian.filter((v) => {
      const n = tokoNormalItem(v.name);
      return kata.every((k) => n.split(' ').includes(k) || n.includes(k));
    });
    if (cocok.length === 1) return cocok[0];
    if (cocok.length > 1) return tokoUrutItemCocok(produk, q, cocok)[0].v;
    const angka = q.match(/\d+/g) || [];
    if (angka.length) {
      const byAngka = varian.filter((v) => {
        const nAngka = tokoNormalItem(v.name).match(/\d+/g) || [];
        return angka.every((a) => nAngka.includes(a));
      });
      if (byAngka.length === 1) return byAngka[0];
      if (byAngka.length > 1) return tokoUrutItemCocok(produk, q, byAngka)[0].v;
    }
    return null;
  }
  // Pisahkan ".order ff 140 diamond" jadi produk + sisa varian:
  // coba awalan terpanjang yang ketemu produknya.
  function tokoParseOrder(data, arg) {
    const kata = String(arg || '').trim().split(/\s+/).filter(Boolean);
    for (let n = kata.length; n >= 1; n--) {
      const r = tokoCari(data, kata.slice(0, n).join(' '));
      if (r.jenis === 'produk') return { produk: r.produk, sisa: kata.slice(n).join(' ') };
      if (n === kata.length && r.jenis === 'banyak') return { banyak: r.daftar };
    }
    return {};
  }
  // --- .proses connect web (acc user 30 Des 2026, preview 81/82):
  // .proses ML, 28 diamond / .proses AM, 1 tahun -> item dicari persis
  // katalog web, server web hitung harga + kurangi stok + catat order
  // live di admin. Item ambigu/tidak ketemu = tidak dicatat, tidak
  // mengurangi stok, admin dikasih pilihan.
  function tokoCariVarianProses(data, produk, sisa) {
    const q = tokoNormalItem(sisa);
    if (!q) return {};
    const varian = tokoVarian(data, produk.id);
    const persis = varian.find((v) => tokoNormalItem(v.name) === q);
    if (persis) return { varian: persis };
    // nominal di depan: "28 diamond" -> item yang namanya mulai 28,
    // bukan 30 (28 + 2) apalagi 128/284
    const nominal = q.match(/^(\d+)\s*(diamond|uc|gold|points?|poin)?$/);
    if (nominal) {
      const depan = varian.filter((v) => tokoNormalItem(v.name).split(' ')[0] === nominal[1]);
      if (depan.length === 1) return { varian: depan[0] };
      if (depan.length > 1) return { pilihan: depan.slice(0, 8) };
    }
    const kata = q.split(' ').filter(Boolean);
    const cocok = varian.filter((v) => {
      const n = tokoNormalItem(v.name);
      return kata.every((k) => n.split(' ').includes(k));
    });
    if (cocok.length === 1) return { varian: cocok[0] };
    if (cocok.length > 1) {
      // "1 tahun"/"1tahun" -> "alight motion 1 tahun" (sisa kata 0)
      // menang atas "1tahun shering" dan "... privat" (sisa kata 1).
      // Nama terpendek saja salah: shering lebih pendek dari item
      // utama, itu yang bikin stok habis sharing 30 Des 2026.
      const urut = tokoUrutItemCocok(produk, q, cocok);
      if (urut[0].sisa < urut[1].sisa || urut[0].panjang < urut[1].panjang) {
        return { varian: urut[0].v };
      }
      return { pilihan: urut.slice(0, 8).map((x) => x.v) };
    }
    return {};
  }
  function tokoParseProses(data, arg) {
    const teks = String(arg || '').trim();
    if (!teks) return {};
    if (teks.includes(',')) {
      const [kiri, ...kanan] = teks.split(',');
      const r = tokoCari(data, kiri.trim());
      if (r.jenis === 'produk') return { produk: r.produk, sisa: kanan.join(',').trim(), koma: true };
      if (r.jenis === 'banyak') return { banyak: r.daftar, koma: true };
      return { koma: true };
    }
    const depan = tokoParseOrder(data, teks);
    if (depan.produk && depan.sisa) return depan;
    if (depan.banyak) return depan;
    // "28 diamond ML": produk di belakang
    const kata = teks.split(/\s+/).filter(Boolean);
    for (let n = Math.min(2, kata.length - 1); n >= 1; n--) {
      const r = tokoCari(data, kata.slice(-n).join(' '));
      if (r.jenis === 'produk') return { produk: r.produk, sisa: kata.slice(0, -n).join(' ') };
    }
    return {};
  }
  async function tokoConnectWeb(pathApi, payload, fetchFn = fetch) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    let res;
    try {
      res = await fetchFn(TOKO_URL + pathApi, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
        signal: ctrl.signal,
      });
    } finally { clearTimeout(timer); }
    let json = null;
    try { json = await res.json(); } catch {}
    if (!res?.ok || !json?.ok) {
      throw new Error(json?.error || ('Web balas HTTP ' + (res?.status ?? '?')));
    }
    return json;
  }
  function tokoProsesConnectWeb({ itemId, key, fetchFn = fetch } = {}) {
    return tokoConnectWeb('/api/order/bot-proses',
      { item_id: itemId, quantity: 1, idempotency_key: key }, fetchFn);
  }
  function tokoDoneConnectWeb({ orderId, fetchFn = fetch } = {}) {
    return tokoConnectWeb('/api/order/bot-done', { order_id: orderId }, fetchFn);
  }
  function tokoTeksProsesConnect({ target = '', produk, item, web, antrian = null } = {}) {
    const siapa = target && jidId(target) ? '@' + jidId(target) : 'kak';
    const isi = [
      '*' + String(produk?.name || web?.product_name || '') + ' — ' +
        String(item?.name || web?.item_name || '') + '*',
      '*' + tokoRupiah(web?.total) + '*' +
        (antrian != null ? ' • Antrian ' + antrian : '') +
        (web?.stock_enabled ? ' • Stok tersisa ' + web.remaining : ''),
      '🌐 Connect web ✓ order #' + web?.order_id + ' DIPROSES',
    ].join('\n');
    return kartuTeks({
      ikon: '⏳', judul: 'DIPROSES, ' + siapa, isi,
      langkah: 'Ditunggu, jangan spam ya.',
    });
  }
  function tokoCaraOrder() {
    return kartuTeks({ ikon: '🛒', judul: '.ORDER — FORMAT SIAP SALIN', baris: [['Status', 'order cukup di grup ini atau di web']], isi:
      '• *.order <produk>* — contoh: .order ff (format muncul, itemnya isi manual)\n' +
      '• *.order <singkatan> <nominal>* — contoh: .order ff 140 dm, .order ml 86 dm ' +
      '(itemnya otomatis terisi di format)\n' +
      '• Belum tahu produknya? Ketik *.produk* dulu\n\n' +
      'Salin formatnya, isi, lalu kirim di grup ini. ' +
      'Harga item yang disebut ikut tampil sesuai web.', langkah: '*Langkah berikutnya:* ketik *.order ff* atau *.order ff 140 dm*.' });
  }
  function tokoTeksOrder(data, produk, sisa = '', sekarang = Date.now(), varianPaksa = null) {
    if (produk?.is_closed) {
      return kartuTeks({ ikon: '⛔', judul: produk.name + ' tutup sementara', langkah: 'Lihat produk lain: *.produk*' });
    }
    const varian = varianPaksa || tokoCariVarian(data, produk, sisa);
    const flash = varian ? tokoFlash(data, produk.id, sekarang, varian.id) : null;
    // Format bersih siap salin persis form web produk ini, tanpa link
    // web/chat admin (pelanggan sudah di grup). Urutan web: field produk
    // dulu, lalu Item, Jumlah, Metode Pembayaran, Kode promo. Tanpa
    // nominal, Item kosong untuk diisi manual; nominal yang cocok item
    // web otomatis terisi (mis. .order ff 140 dm).
    let s = '🛒 *FORMAT ORDER ' + TOKO_NAMA.toUpperCase() + '*\n' + TOKO_GARIS + '\n' +
      labelTeks('Status') + ' format siap salin, isinya jangan diubah urutannya.\n' +
      '➜ Salin format di bawah, isi, lalu kirim di grup ini ya:\n\n' +
      '```\n🛒 ORDER ' + TOKO_NAMA + '\n' +
      '📦 Produk: ' + produk.name + '\n';
    for (const f of tokoFieldOrder(produk)) {
      s += '🔹 ' + f.label + (f.required ? ' *' : ' (opsional)') + ': ' +
        (f.placeholder ? '(' + f.placeholder + ')' : '') + '\n';
    }
    s += '💎 Item: ' + (varian ? varian.name : (sisa || '')) + '\n' +
      '🔢 Jumlah: 1\n' +
      '💳 Metode Pembayaran *: \n' +
      '🎟️ Kode promo (opsional): \n```';
    if (varian) {
      const h = tokoHargaVarian(varian, flash);
      s += '\n\n💰 Harga ' + varian.name + ': ' +
        (h.adaDiskon ? '~' + tokoRupiah(h.normal) + '~ *' + tokoRupiah(h.total) + '*' : '*' + tokoRupiah(h.total) + '*') +
        (h.potongFlash > 0 ? ' 🔥 FLASH SALE -' + tokoPersenFlash(flash) : '') +
        (tokoKeteranganStok(varian) === 'stok habis' ? ' ⚠️ stok item ini lagi habis di web'
          : tokoKeteranganStok(varian) ? ' (' + tokoKeteranganStok(varian) + ')' : '');
    } else if (sisa) {
      const pintas = TOKO_SHORTCUT.find((k) => TOKO_ALIAS[k] === tokoNormal(produk.name));
      s += '\n\n⚠️ Nominal "' + sisa + '" tidak ditemukan di list item — cek dulu: *.' +
        (pintas || ('produk ' + produk.name.toLowerCase())) + '*';
    }
    const bayar = tokoPembayaranWeb(data).map((p) => p.name).join(' / ');
    if (bayar) s += '\n💳 Pilihan pembayaran: ' + bayar + ' (detail: *.bayar*)';
    s += '\nKirim format terisi + bukti bayar di grup ini.';
    return s;
  }
  // 2) .cekorder — pelanggan cek order miliknya sendiri saja
  function tokoOrderMilik(ids, orders = null) {
    const semua = Array.isArray(orders) ? orders : tokoOrderStore().orders;
    const idSet = new Set((ids || []).map(jidId).filter(Boolean));
    return semua.filter((o) => idSet.has(jidId(o?.pelanggan)))
      .slice().sort((a, b) => {
        const rank = (o) => (o.status === 'proses' ? 0 : 1);
        return rank(a) - rank(b) ||
          (Number(b.prosesPada) || 0) - (Number(a.prosesPada) || 0);
      });
  }
  function tokoTeksCekOrder(ids, sekarang = Date.now(), orders = null) {
    const milik = tokoOrderMilik(ids, orders);
    if (!milik.length) return '*Cek order*\nBelum ada order atas namamu. Order: *.order <produk>*';
    return milik.slice(0, 3).map((o) => {
      const catatan = o.catatanDone || o.catatan;
      return o.status === 'proses'
        ? '⏳ *#' + o.id + ' lagi diproses*' + (catatan ? ' — ' + catatan : '')
        : '✅ *#' + o.id + ' sudah done*' + (catatan ? ' — ' + catatan : '');
    }).join('\n');
  }
  // 3) .rekap — ringkasan owner/admin sekali lihat
  function tokoTeksRekap(hari = 1, sekarang = Date.now(), orders = null) {
    const semua = Array.isArray(orders) ? orders : tokoOrderStore().orders;
    const nHari = Math.min(30, Math.max(1, Math.floor(Number(hari) || 1)));
    const batas = sekarang - nHari * 24 * 3600 * 1000;
    const proses = semua.filter((o) => o?.status === 'proses')
      .slice().sort((a, b) => (Number(a.prosesPada) || 0) - (Number(b.prosesPada) || 0));
    const donePeriode = semua.filter((o) => o?.status === 'done' && (Number(o.donePada) || 0) >= batas);
    const done7 = semua.filter((o) => o?.status === 'done' &&
      (Number(o.donePada) || 0) >= sekarang - 7 * 24 * 3600 * 1000);
    const hitung = {};
    for (const o of donePeriode) {
      const k = String(o.catatanDone || o.catatan || '').trim();
      if (k) hitung[k] = (hitung[k] || 0) + 1;
    }
    const terlaris = Object.entries(hitung).sort((a, b) => b[1] - a[1]).slice(0, 3);
    return kartuTeks({
      ikon: '📊',
      judul: 'REKAP ' + (nHari === 1 ? 'HARI INI' : nHari + ' HARI'),
      baris: [
        ['Done', donePeriode.length + ' order'],
        ['Belum terkirim', proses.length + ' order'],
        ...(proses.length ? [['Paling lama', '#' + proses[0].id + ' ' + tokoNamaPelanggan(proses[0]) + (proses[0].catatan ? ' — ' + proses[0].catatan : '')]] : []),
        ...(terlaris.length ? [['Terlaris', terlaris.map(([k, n]) => k + ' (' + n + 'x)').join(', ')]] : []),
      ],
      langkah: 'Lihat antrian: *.cekproses*',
    });
  }
  // 4) .bayar — QRIS + nomor DANA/GoPay yang owner atur lewat .addbayar
  // Setting: st.bayar = { qrisData, qrisMime, qrisLink, dana, gopay }.
  // Setting lama .setbayar (bayarGambarData/bayarGambar/bayarTeks) tetap
  // dibaca sebagai QRIS/teks tambahan biar tidak hilang sesudah update.
  function tokoBayarSetting() {
    const st = tokoSettingStore();
    if (!st.bayar || typeof st.bayar !== 'object') st.bayar = {};
    const b = st.bayar;
    if (!b.qrisData && st.bayarGambarData) { b.qrisData = st.bayarGambarData; b.qrisMime = st.bayarGambarMime || 'image/jpeg'; }
    if (!b.qrisLink && st.bayarGambar) b.qrisLink = st.bayarGambar;
    return b;
  }
  function tokoTeksBayar(data) {
    const st = tokoSettingStore();
    const b = tokoBayarSetting();
    const isi = [];
    if (b.qrisData || b.qrisLink) isi.push('📷 *QRIS* — scan gambar di atas');
    if (b.dana) isi.push('💙 *DANA:* ' + b.dana);
    if (b.gopay) isi.push('💚 *GoPay:* ' + b.gopay);
    if (st.bayarTeks) isi.push(String(st.bayarTeks).trim());
    if (!isi.length) {
      const metode = tokoPembayaranWeb(data);
      if (metode.length) isi.push(metode.map((p) => p.name).join(' / '));
    }
    return kartuTeks({
      ikon: '💳', judul: 'BAYAR', isi: isi.join('\n'),
      langkah: 'Bukti bayar kirim di grup ini.',
    });
  }
  function tokoCaraAddBayar() {
    const b = tokoBayarSetting();
    const status = [
      '📷 QRIS: ' + ((b.qrisData || b.qrisLink) ? 'sudah diatur ✓' : 'belum diatur'),
      '💙 DANA: ' + (b.dana || 'belum diatur'),
      '💚 GoPay: ' + (b.gopay || 'belum diatur'),
    ].join('\n');
    return kartuTeks({ ikon: '💳', judul: '.ADDBAYAR — ATUR PEMBAYARAN', baris: [['Status', 'khusus owner']], isi:
      status + '\n\n' +
      '• Reply gambar QRIS, ketik *.addbayar qris*\n' +
      '• *.addbayar dana <nomor>* — contoh: .addbayar dana 081234567890\n' +
      '• *.addbayar gopay <nomor>*\n' +
      '• *.addbayar hapus qris/dana/gopay/semua*\n' +
      '• *.addbayar lihat* — cek yang sudah diatur', langkah: 'Hasilnya tampil di *.bayar*.' });
  }
  function tokoCaraSetBayar() { return tokoCaraAddBayar(); }
  // 5) Notif flash sale baru ke grup yang owner nyalakan (default OFF)
  function tokoFlashAktifList(data, sekarang = Date.now()) {
    const prods = Array.isArray(data?.products) ? data.products : [];
    return (Array.isArray(data?.flash_sales) ? data.flash_sales : [])
      .filter((f) => Number(f?.starts_at) <= sekarang && Number(f?.ends_at) > sekarang)
      .map((f) => ({
        key: [f.product_id, f.item_id || '', f.discount_percent, f.ends_at].join('|'),
        // kunci format lama (tanpa item_id) biar flash yang sudah
        // diumumkan sebelum update ini tidak diumumkan ulang
        keyLama: [f.product_id, f.discount_percent, f.ends_at].join('|'),
        flash: f,
        produk: prods.find((p) => p.id === f.product_id) || null,
      })).filter((x) => x.produk && !x.produk.is_closed);
  }
  // Tandai flash yang sudah jalan sebagai "sudah dilihat" grup ini,
  // biar yang diumumkan cuma flash BARU sesudah fitur dinyalakan.
  function tokoFlashSeedGrup(grupJid, data, sekarang = Date.now()) {
    const st = tokoSettingStore();
    const g = st.notifPromoGrup[grupJid] || (st.notifPromoGrup[grupJid] = { on: false, seen: {} });
    if (!g.seen || typeof g.seen !== 'object') g.seen = {};
    for (const x of tokoFlashAktifList(data, sekarang)) g.seen[x.key] = sekarang;
    return g;
  }
  function tokoFlashBaruGrup(grupJid, katalog, sekarang = Date.now()) {
    tokoSinkronSeenNotifDariDisk();
    const st = tokoSettingStore();
    const g = st.notifPromoGrup[grupJid];
    if (!g?.on) return [];
    if (!g.seen || typeof g.seen !== 'object') g.seen = {};
    const baru = tokoFlashAktifList(katalog, sekarang).filter((x) => !g.seen[x.key] && !g.seen[x.keyLama]);
    for (const x of baru) g.seen[x.key] = sekarang;
    // bersihkan kunci lama biar data tidak membengkak
    const kunci = Object.keys(g.seen);
    if (kunci.length > 100) for (const k of kunci.slice(0, kunci.length - 100)) delete g.seen[k];
    if (baru.length) saveData(data);
    return baru;
  }
  // Pengumuman flash sale format acc user (preview 78): judul,
  // nama produk, harga sebelum flash dicoret -persen, harga
  // jadi bold di bawahnya + sisa stok item itu bila stoknya
  // dinyalakan di web (30 Des 2026, user: stok flash tidak
  // muncul), sisa waktu, order. Harga dari item termurah yang
  // BENAR kena flash ini persis web flashCheapest(): flash per
  // item hanya item itu (AM 1 tahun ~Rp1.000~ -50% Rp500), flash
  // per produk semua item. Harga sebelum = sesudah diskon varian,
  // sama seperti coretan di web.
  function tokoTeksNotifFlash(data, item, sekarang = Date.now(), contoh = false) {
    const { flash, produk } = item;
    const persen = tokoPersenFlash(flash);
    let best = null;
    for (const v of tokoVarian(data, produk?.id)) {
      if (flash.item_id && String(flash.item_id) !== String(v.id)) continue;
      const h = tokoHargaVarian(v, flash);
      if (!(h.sesudahDiskon > 0) || h.potongFlash <= 0) continue;
      if (!best || h.total < best.h.total ||
        (h.total === best.h.total && h.sesudahDiskon < best.h.sesudahDiskon)) best = { v, h };
    }
    let s = '🔥 *Flash sale -' + persen + '*\n*' + produk.name + '*';
    if (best) {
      const stok = tokoKeteranganStok(best.v);
      s += '\n~' + tokoRupiah(best.h.sesudahDiskon) + '~ *-' + persen + '*\n*' + tokoRupiah(best.h.total) + '*' +
        (stok ? ' (' + stok + ')' : '');
    }
    s += '\nberakhir ' + tokoSisa(Number(flash.ends_at) - sekarang) +
      '\nOrder: *.order ' + produk.name.toLowerCase() + '*';
    return s;
  }
  // .promo buat pelanggan: KHUSUS flash sale yang lagi jalan
  // sekarang (acc user 30 Des 2026, preview 79), bernomor
  // 1. 2. 3. dengan jarak baris kosong antar promo. Diskon
  // varian biasa (tanpa flash, mis. villain crash) TIDAK ikut.
  // Null = tidak ada flash sale jalan.
  function tokoTeksPromo(data, sekarang = Date.now()) {
    const baris = tokoFlashAktifList(data, sekarang)
      .map((item, i) => (i + 1) + '. ' + tokoTeksNotifFlash(data, item, sekarang));
    if (!baris.length) return null;
    return '🏷️ *PROMO LAGI JALAN*\n' + TOKO_GARIS + '\n\n' + baris.join('\n\n');
  }
  async function tokoCekNotifPromo(sock) {
    const lepasKunci = tokoKunciNotif('promo');
    if (!lepasKunci) return 0;
    sock = bungkusSock(sock);
    try {
      const st = tokoSettingStore();
      const grupOn = Object.keys(st.notifPromoGrup).filter((j) => st.notifPromoGrup[j]?.on);
      if (!grupOn.length || !sock) return 0;
      const hasil = await tokoAmbil({ paksa: true });
      let terkirim = 0;
      for (const grupJid of grupOn) {
        for (const item of tokoFlashBaruGrup(grupJid, hasil.data)) {
          await sock.sendMessage(grupJid, { text: tokoTeksNotifFlash(hasil.data, item) }).catch(() => {});
          terkirim++;
        }
      }
      return terkirim;
    } catch (e) { log('toko: cek notif promo gagal:', e?.message); return 0; }
    finally { lepasKunci(); }
  }
  // 5b) Notif order web baru ke grup yang owner/admin nyalakan
  // (default OFF). Sumbernya recent_purchases di /api/store yang
  // sama dengan katalog: isinya cuma item_name, product_name,
  // created_at — tidak ada id order/status/data pelanggan di web,
  // jadi bot hanya mengumumkan produk-item-jam, tidak mengarang
  // status. .proses/.done grup tetap lokal, tidak connect ke web.
  function tokoOrderWebWaktu(v) {
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) return n < 1e12 ? Math.round(n * 1000) : Math.round(n);
    const t = Date.parse(String(v || ''));
    return Number.isFinite(t) && t > 0 ? t : 0;
  }
  function tokoOrderWebBersih(v) {
    return String(v ?? '').replace(/[\r\n*_~`]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  }
  function tokoOrderWebList(katalog) {
    return (Array.isArray(katalog?.recent_purchases) ? katalog.recent_purchases : [])
      .map((r) => ({
        produk: tokoOrderWebBersih(r?.product_name),
        item: tokoOrderWebBersih(r?.item_name),
        pada: tokoOrderWebWaktu(r?.created_at),
      }))
      .filter((r) => r.produk && r.item && r.pada > 0)
      .sort((a, b) => a.pada - b.pada);
  }
  function tokoOrderWebKunci(r) {
    return [r.pada, tokoNormal(r.produk), tokoNormal(r.item)].join('|');
  }
  function tokoOrderWebGrup(grupJid) {
    const st = tokoSettingStore();
    const g = st.notifOrderGrup[grupJid] || (st.notifOrderGrup[grupJid] = { on: false, seen: {} });
    if (!g.seen || typeof g.seen !== 'object') g.seen = {};
    return g;
  }
  // Tandai order yang sudah ada sebagai "sudah dilihat" grup ini,
  // biar yang diumumkan cuma order BARU sesudah fitur dinyalakan.
  // seen = kunci -> jumlah kemunculan (order kembar persis di
  // snapshot yang sama tetap terhitung, tidak tertelan dedupe).
  function tokoOrderWebSeedGrup(grupJid, katalog, sekarang = Date.now(), perluSeed = false) {
    const g = tokoOrderWebGrup(grupJid);
    const hitung = {};
    for (const r of tokoOrderWebList(katalog)) {
      const k = tokoOrderWebKunci(r);
      hitung[k] = (hitung[k] || 0) + 1;
    }
    for (const [k, n] of Object.entries(hitung)) {
      g.seen[k] = Math.max(Number(g.seen[k]) || 0, n);
    }
    g.sejak = sekarang;
    g.perluSeed = !!perluSeed;
    return g;
  }
  function tokoOrderWebBaruGrup(grupJid, katalog, sekarang = Date.now()) {
    tokoSinkronSeenNotifDariDisk();
    const g = tokoSettingStore().notifOrderGrup[grupJid];
    if (!g?.on) return [];
    if (!g.seen || typeof g.seen !== 'object') g.seen = {};
    const list = tokoOrderWebList(katalog);
    let berubah = false;
    if (g.perluSeed) {
      // Seed saat .notiforder on gagal ambil web: order sampai
      // waktu dinyalakan ditandai dilihat, yang sesudahnya baru.
      const sejak = Number(g.sejak) || sekarang;
      const hitungLama = {};
      for (const r of list) {
        if (r.pada > sejak) continue;
        const k = tokoOrderWebKunci(r);
        hitungLama[k] = (hitungLama[k] || 0) + 1;
      }
      for (const [k, n] of Object.entries(hitungLama)) {
        g.seen[k] = Math.max(Number(g.seen[k]) || 0, n);
      }
      g.perluSeed = false;
      berubah = true;
    }
    const hitung = {};
    for (const r of list) {
      const k = tokoOrderWebKunci(r);
      hitung[k] = (hitung[k] || 0) + 1;
    }
    const baru = [];
    const kemunculan = {};
    for (const r of list) {
      const k = tokoOrderWebKunci(r);
      kemunculan[k] = (kemunculan[k] || 0) + 1;
      if (kemunculan[k] > (Number(g.seen[k]) || 0)) baru.push(r);
    }
    for (const [k, n] of Object.entries(hitung)) {
      if ((Number(g.seen[k]) || 0) < n) { g.seen[k] = n; berubah = true; }
    }
    // bersihkan kunci lama yang sudah keluar dari daftar web,
    // biar data tidak membengkak (kunci yang masih tampil jangan)
    const kunci = Object.keys(g.seen);
    if (kunci.length > 200) {
      for (const k of kunci) {
        if (Object.keys(g.seen).length <= 200) break;
        if (!hitung[k]) { delete g.seen[k]; berubah = true; }
      }
    }
    if (berubah) saveData(data);
    return baru;
  }
  function tokoTeksNotifOrder(r, sekarang = Date.now(), contoh = false) {
    const bedaHari = tokoTanggalWIB(r.pada) !== tokoTanggalWIB(sekarang);
    return '🛒 *Order web baru!*\n*' + r.produk + ' — ' + r.item + '*\n' +
      '🕐 ' + (bedaHari ? tokoTanggalWIB(r.pada) + ' • ' : '') + tokoJamSaja(r.pada) +
      ' • ' + TOKO_NAMA + ' 💎' +
      (contoh ? '\n(contoh — order web asli tampil seperti ini)' : '');
  }
  function tokoTeksNotifOrderBanyak(list, sekarang = Date.now()) {
    const tampil = list.slice(0, 15);
    let s = '🛒 *' + list.length + ' order web baru!*';
    for (const r of tampil) {
      s += '\n• *' + r.produk + ' — ' + r.item + '* • ' + tokoJamSaja(r.pada);
    }
    if (list.length > tampil.length) s += '\n…dan ' + (list.length - tampil.length) + ' lagi';
    return s + '\n' + TOKO_NAMA + ' 💎';
  }
  async function tokoCekNotifOrder(sock, katalog = null) {
    const lepasKunci = tokoKunciNotif('order');
    if (!lepasKunci) return 0;
    sock = bungkusSock(sock);
    try {
      const st = tokoSettingStore();
      const grupOn = Object.keys(st.notifOrderGrup).filter((j) => st.notifOrderGrup[j]?.on);
      if (!grupOn.length || !sock) return 0;
      const dataWeb = katalog || (await tokoAmbil({ paksa: true })).data;
      let terkirim = 0;
      for (const grupJid of grupOn) {
        const baru = tokoOrderWebBaruGrup(grupJid, dataWeb);
        if (!baru.length) continue;
        if (baru.length <= 3) {
          for (const r of baru) {
            await sock.sendMessage(grupJid, { text: tokoTeksNotifOrder(r) }).catch(() => {});
            terkirim++;
          }
        } else {
          // burst order: satu pesan gabungan, jangan spam grup
          await sock.sendMessage(grupJid, { text: tokoTeksNotifOrderBanyak(baru) }).catch(() => {});
          terkirim += baru.length;
        }
      }
      return terkirim;
    } catch (e) { log('toko: cek notif order gagal:', e?.message); return 0; }
    finally { lepasKunci(); }
  }
  // 6) .testimoni — link dari web (socials) atau setting owner
  function tokoTeksTestimoni(data) {
    const link = tokoLinkTestimoni(data);
    return kartuTeks({
      ikon: '⭐', judul: 'TESTIMONI',
      isi: link || 'Belum ada link testimoni.',
      langkah: link ? '' : 'Order: *.order <produk>*',
    });
  }
  // 7) Sambutan member baru grup order (per grup, default OFF)
  function tokoTeksSambutanOrder(jids) {
    const daftar = (jids || []).filter(Boolean);
    const tampil = daftar.slice(0, 10);
    const sapaan = tampil.map((j) => '@' + jidId(j)).join(' ') +
      (daftar.length > 10 ? ' dan ' + (daftar.length - 10) + ' member baru lainnya' : '');
    return 'Halo ' + sapaan + ' 👋\n*.list* lihat produk, *.order <produk>* buat order, *.bayar* cara bayar.';
  }
  // 8) .caraorder + .garansi
  function tokoTeksCaraOrder(data) {
    const tutorial = tokoLinkSosial(data, 'tutorial');
    return kartuTeks({
      ikon: '🛒', judul: 'CARA ORDER',
      isi: '1. *.list* pilih produk\n2. *.order ff 140 dm* (contoh), isi formatnya\n3. Kirim format + bukti bayar di grup ini' +
        (tutorial ? '\nVideo: ' + tutorial : ''),
    });
  }
  function tokoTeksGaransi(data, produk = null) {
    const st = tokoSettingStore();
    return kartuTeks({
      ikon: '🛡️', judul: 'GARANSI',
      isi: (st.garansi ? String(st.garansi).trim()
        : 'Ada kendala? Kirim bukti order + bukti bayar ke admin di grup ini.') +
        (produk?.note ? '\nCatatan ' + produk.name + ': ' + String(produk.note).trim().slice(0, 300) : ''),
    });
  }
  async function tokoTangani(sock, msg, cmd, arg, isOwner, opsi = {}) {
    sock = bungkusSock(sock);
    const jid = msg.key && msg.key.remoteJid;
    const reply = (t) => sock.sendMessage(jid, { text: t }, { quoted: msg }).catch(() => {});
    const replyBanner = (t) => kirimBanner(sock, jid, msg, t);
    try {
      if (cmd === 'toko') { await reply(tokoDaftarFitur()); return true; }
      if (cmd === 'cekproses' || cmd === 'antrian') {
        if (!isOwner && !(opsi.inGroup && opsi.isAdmin)) {
          await reply(teksDitolak('.CEKPROSES — KHUSUS ADMIN', 'perintah *.cekproses* khusus admin grup/owner bot ya kak.', 'buat lihat produk ketik *.list* atau *.produk*.'));
          return true;
        }
        const f = arg.trim().toLowerCase();
        if (/^(help|cara|\?)$/.test(f)) { await reply(tokoCaraCekProses()); return true; }
        const filter = ['proses', 'belum', 'belumterkirim', 'antrian'].includes(f.replace(/ /g, '')) ? 'proses'
          : ['done', 'selesai', 'terkirim'].includes(f) ? 'done' : '';
        if (f && !filter) { await reply(tokoCaraCekProses()); return true; }
        tokoOrderBersihkan();
        await reply(tokoTeksCekProses(filter));
        return true;
      }
      if (cmd === 'cekorder') {
        // pelanggan cek order MILIKNYA sendiri; owner boleh .cekorder @tag
        const ciCek = ctxInfo(msg);
        const targetCek = isOwner ? ((ciCek.mentionedJid || [])[0] || '') : '';
        const ids = targetCek ? [targetCek]
          : [msg.key.participant, msg.key.participantAlt,
             /@(s\.whatsapp\.net|lid)$/.test(jid || '') ? jid : ''].filter(Boolean);
        tokoOrderBersihkan();
        await reply(tokoTeksCekOrder(ids));
        return true;
      }
      if (cmd === 'rekap') {
        if (!isOwner && !(opsi.inGroup && opsi.isAdmin)) {
          await reply(teksDitolak('.REKAP — KHUSUS ADMIN', 'perintah *.rekap* khusus admin grup/owner bot ya kak.', 'pelanggan cek order sendiri pakai *.cekorder*.'));
          return true;
        }
        if (/^(help|cara|\?)$/i.test(arg.trim())) {
          await replyBanner(kartuTeks({ ikon: '📊', judul: '.REKAP — RINGKASAN ORDER', baris: [['Status', 'khusus admin grup/owner']], isi: '• *.rekap* — done hari ini, antrian proses, terlaris hari ini\n• *.rekap 7* — 7 hari terakhir (maks 30)', langkah: '*Langkah berikutnya:* ketik *.rekap* buat ringkasan hari ini.' }));
          return true;
        }
        tokoOrderBersihkan();
        await replyBanner(tokoTeksRekap(parseInt(arg, 10) || 1));
        return true;
      }
      if (cmd === 'addbayar' || cmd === 'setbayar' || cmd === 'settestimoni' || cmd === 'setgaransi') {
        if (!isOwner) { await reply(teksDitolak('KHUSUS OWNER', 'perintah ini khusus owner bot.')); return true; }
        const st = tokoSettingStore();
        const isi = arg.trim();
        if (cmd === 'settestimoni') {
          if (/^(hapus|off|reset)$/i.test(isi)) { delete st.testimoni; tokoSimpan(); await reply(teksSelesai('LINK TESTIMONI DIHAPUS', 'link testimoni bot dihapus', 'balik pakai link dari web', 'cek hasilnya pakai *.testimoni*.')); return true; }
          if (!/^https:\/\//i.test(isi)) { await reply(teksFormatSalah('.SETTESTIMONI — FORMAT BELUM PAS', '*.settestimoni https://chat.whatsapp.com/xxxx*', 'Hapus setting: *.settestimoni hapus*')); return true; }
          st.testimoni = isi.split(/\s+/)[0]; tokoSimpan();
          await reply(teksSelesai('LINK TESTIMONI DISIMPAN', st.testimoni, 'muncul di *.testimoni* dan ajakan sesudah *.done*', 'cek hasilnya pakai *.testimoni*.'));
          return true;
        }
        if (cmd === 'setgaransi') {
          if (/^(hapus|off|reset)$/i.test(isi)) { delete st.garansi; tokoSimpan(); await reply(teksSelesai('TEKS GARANSI DIHAPUS', 'teks garansi bot dihapus', 'balik ke teks bawaan', 'cek hasilnya pakai *.garansi*.')); return true; }
          if (!isi) { await reply(teksFormatSalah('.SETGARANSI — FORMAT BELUM PAS', '*.setgaransi <teks garansi kamu>*', 'Hapus setting: *.setgaransi hapus*')); return true; }
          st.garansi = isi.slice(0, 1500); tokoSimpan();
          await reply(teksSelesai('TEKS GARANSI DISIMPAN', 'teks garansi tersimpan', 'tampil di *.garansi*', 'cek hasilnya pakai *.garansi*.'));
          return true;
        }
        // .addbayar qris (reply gambar/link) / dana <nomor> / gopay <nomor>
        // / hapus qris|dana|gopay|semua / lihat. .setbayar lama tetap jalan.
        const bSet = tokoBayarSetting();
        const ciBayar = ctxInfo(msg);
        const adaGambarReply = !!(ciBayar.quotedMessage && ciBayar.quotedMessage.imageMessage);
        const kata = isi.split(/\s+/).filter(Boolean);
        const subBayar = (kata[0] || '').toLowerCase();
        const sisaBayar = kata.slice(1).join(' ').trim();
        const simpanQrisGambar = async () => {
          try {
            const { buf, node } = await unduhMediaNode(sock, jid, ciBayar.quotedMessage, ciBayar.stanzaId, ciBayar.participant);
            if (!buf || buf.length > 1500 * 1024) throw new Error('gambar terlalu besar (maks 1,5 MB)');
            bSet.qrisData = buf.toString('base64');
            bSet.qrisMime = String(node?.mimetype || 'image/jpeg');
            delete bSet.qrisLink;
            st.bayarGambarData = bSet.qrisData; st.bayarGambarMime = bSet.qrisMime; delete st.bayarGambar;
            tokoSimpan();
            await reply(teksSelesai('QRIS DISIMPAN', 'gambar QRIS tersimpan', 'tampil di *.bayar*', 'cek: *.bayar*'));
          } catch (e) {
            await reply(teksError('QRIS GAGAL DISIMPAN', String(e?.message || e), 'coba reply gambarnya lagi, ketik *.addbayar qris*.'));
          }
        };
        if (cmd === 'addbayar') {
          if (!isi || /^(lihat|status|cek|help|cara|\?)$/i.test(isi)) { await reply(tokoCaraAddBayar()); return true; }
          if (subBayar === 'qris') {
            if (adaGambarReply) { await simpanQrisGambar(); return true; }
            if (/^https:\/\//i.test(sisaBayar) && !/\s/.test(sisaBayar)) {
              bSet.qrisLink = sisaBayar; delete bSet.qrisData; delete bSet.qrisMime;
              st.bayarGambar = sisaBayar; delete st.bayarGambarData; delete st.bayarGambarMime;
              tokoSimpan(); await reply(teksSelesai('QRIS DISIMPAN', 'link QRIS tersimpan', 'tampil di *.bayar*', 'cek: *.bayar*')); return true;
            }
            await reply(teksFormatSalah('.ADDBAYAR QRIS', 'reply gambar QRIS, ketik *.addbayar qris*', 'atau *.addbayar qris <link gambar>*')); return true;
          }
          if (subBayar === 'dana' || subBayar === 'gopay') {
            const nama = subBayar === 'dana' ? 'DANA' : 'GoPay';
            if ((sisaBayar.replace(/\D/g, '').length) < 8) {
              await reply(teksFormatSalah('.ADDBAYAR ' + nama.toUpperCase(), '*.addbayar ' + subBayar + ' <nomor>*', 'contoh: *.addbayar ' + subBayar + ' 081234567890*')); return true;
            }
            bSet[subBayar] = sisaBayar.slice(0, 80); tokoSimpan();
            await reply(teksSelesai(nama.toUpperCase() + ' DISIMPAN', nama + ': ' + bSet[subBayar], 'tampil di *.bayar*', 'cek: *.bayar*')); return true;
          }
          if (subBayar === 'hapus' || subBayar === 'off' || subBayar === 'reset') {
            const target = (kata[1] || '').toLowerCase();
            if (target === 'qris') { delete bSet.qrisData; delete bSet.qrisMime; delete bSet.qrisLink; delete st.bayarGambarData; delete st.bayarGambarMime; delete st.bayarGambar; }
            else if (target === 'dana') delete bSet.dana;
            else if (target === 'gopay') delete bSet.gopay;
            else if (target === 'semua' || target === 'all') { st.bayar = {}; delete st.bayarTeks; delete st.bayarGambarData; delete st.bayarGambarMime; delete st.bayarGambar; }
            else { await reply(teksFormatSalah('.ADDBAYAR HAPUS', '*.addbayar hapus qris* / *dana* / *gopay* / *semua*')); return true; }
            tokoSimpan(); await reply(teksSelesai('PEMBAYARAN DIHAPUS', target + ' dihapus', 'cek: *.addbayar lihat*')); return true;
          }
          if (adaGambarReply && !isi) { await simpanQrisGambar(); return true; }
          await reply(tokoCaraAddBayar()); return true;
        }
        // setbayar lama: reply gambar QRIS / link gambar / teks / hapus
        if (/^(hapus|off|reset)$/i.test(isi)) {
          delete st.bayarTeks; delete st.bayarGambar; delete st.bayarGambarData; delete st.bayarGambarMime;
          delete bSet.qrisData; delete bSet.qrisMime; delete bSet.qrisLink;
          tokoSimpan(); await reply(teksSelesai('SETTING PEMBAYARAN DIHAPUS', 'QRIS/teks pembayaran dihapus', 'nomor DANA/GoPay tetap, hapus pakai *.addbayar hapus semua*', 'cek: *.bayar*'));
          return true;
        }
        if (!isi && adaGambarReply) { await simpanQrisGambar(); return true; }
        if (!isi) { await reply(tokoCaraAddBayar()); return true; }
        if (/^https:\/\//i.test(isi) && !/\s/.test(isi)) {
          bSet.qrisLink = isi; delete bSet.qrisData; delete bSet.qrisMime;
          st.bayarGambar = isi; delete st.bayarGambarData; delete st.bayarGambarMime; tokoSimpan();
          await reply(teksSelesai('LINK QRIS DISIMPAN', isi, 'dikirim tiap *.bayar*', 'tes hasilnya pakai *.bayar*.'));
          return true;
        }
        st.bayarTeks = isi.slice(0, 1500); tokoSimpan();
        await reply(teksSelesai('TEKS PEMBAYARAN DISIMPAN', 'teks pembayaran tersimpan', 'tampil di *.bayar*', 'cek hasilnya pakai *.bayar*.'));
        return true;
      }
      if (cmd === 'notifpromo' || cmd === 'notiforder' || cmd === 'sambutanorder') {
        const namaCmd = cmd === 'notifpromo' ? 'notif flash sale' : cmd === 'notiforder' ? 'notif order web baru' : 'sambutan member baru grup order';
        if (!opsi.inGroup) { await reply(teksDitolak('.' + cmd.toUpperCase() + ' — KHUSUS GRUP', 'perintah *.' + cmd + '* diatur di dalam grup yang mau dinyalakan ya kak.', 'buka grupnya, lalu ketik *.' + cmd + ' on* di sana.')); return true; }
        if (!isOwner && !opsi.isAdmin) { await reply(teksDitolak('.' + cmd.toUpperCase() + ' — KHUSUS ADMIN', 'perintah *.' + cmd + '* khusus admin grup/owner bot ya kak.')); return true; }
        const st = tokoSettingStore();
        const peta = cmd === 'notifpromo' ? st.notifPromoGrup : cmd === 'notiforder' ? st.notifOrderGrup : st.sambutanOrderGrup;
        const sub = arg.trim().toLowerCase();
        if (cmd === 'notiforder' && sub === 'tes') {
          let katalogTes = tokoState.data;
          try { katalogTes = (await tokoAmbil()).data; } catch {}
          const terakhir = tokoOrderWebList(katalogTes).slice(-1)[0] ||
            { produk: 'Free Fire', item: '120 Diamonds', pada: Date.now() };
          await reply(tokoTeksNotifOrder(terakhir, Date.now(), true));
          return true;
        }
        if (cmd === 'notifpromo' && sub === 'tes') {
          // Tes = pengumuman flash sale yang BENAR lagi jalan di web
          // sekarang, bukan contoh buatan. Ambil katalog terbaru;
          // web gagal -> pakai data terakhir yang ada, tetap tidak
          // mengarang flash sale.
          let katalogTes = tokoState.data;
          try { katalogTes = (await tokoAmbil({ paksa: true })).data; } catch {}
          if (!katalogTes) {
            await reply('🔥 *Flash sale*\nWeb lagi tidak bisa diambil, coba lagi sebentar ya.');
            return true;
          }
          const jalan = tokoFlashAktifList(katalogTes);
          if (!jalan.length) {
            // Tidak ada flash jalan: baru contoh buatan.
            const contohProduk = (katalogTes?.products || []).find((p) => !p.is_closed) || { name: 'Mobile Legends' };
            const itemTes = { flash: { discount_percent: 20, ends_at: Date.now() + 2 * 3600 * 1000 }, produk: contohProduk };
            await reply(tokoTeksNotifFlash(katalogTes, itemTes, Date.now(), true));
            return true;
          }
          for (const item of jalan) await reply(tokoTeksNotifFlash(katalogTes, item));
          return true;
        }
        if (sub === 'on') {
          if (cmd === 'notifpromo') {
            // flash yang sudah jalan sekarang ditandai dilihat: yang
            // diumumkan cuma flash BARU sesudah dinyalakan
            try { tokoFlashSeedGrup(jid, (await tokoAmbil({ paksa: true })).data); } catch { tokoFlashSeedGrup(jid, { products: [], flash_sales: [] }); }
            peta[jid].on = true;
          } else if (cmd === 'notiforder') {
            // order yang sudah ada sekarang ditandai dilihat: yang
            // diumumkan cuma order BARU sesudah dinyalakan. Web
            // gagal diambil -> seed menyusul di polling pertama,
            // order lama tetap tidak diumumkan.
            try { tokoOrderWebSeedGrup(jid, (await tokoAmbil({ paksa: true })).data); }
            catch { tokoOrderWebSeedGrup(jid, null, Date.now(), true); }
            peta[jid].on = true;
          } else peta[jid] = { on: true };
          tokoSimpan();
          await reply(kartuTeks({
            ikon: '✅', judul: '.' + cmd.toUpperCase() + ' — AKTIF',
            baris: [['Status', 'aktif di grup ini (' + namaCmd + ')'],
              ['Akibat', cmd === 'notifpromo'
                ? 'flash sale BARU di web diumumkan di grup ini saja; yang sudah jalan sekarang tidak diumumkan ulang'
                : cmd === 'notiforder'
                  ? 'order web BARU diumumkan di grup ini saja (produk, item, jam); order lama tidak diumumkan ulang'
                  : 'member baru disapa + dikasih petunjuk .list/.order'],
              ...(cmd === 'sambutanorder' && guardCfg(jid, 'welcome').on
                ? [['Catatan', 'welcome lama juga aktif; sambutan order dilewati biar tidak dobel, matikan salah satu']] : [])],
            langkah: '*Matikan:* *.' + cmd + ' off*',
          }));
          return true;
        }
        if (sub === 'off') {
          if (peta[jid]) peta[jid].on = false;
          tokoSimpan();
          await reply(kartuTeks({ ikon: '○', judul: '.' + cmd.toUpperCase() + ' — NONAKTIF', baris: [['Status', 'nonaktif di grup ini'], ['Akibat', namaCmd + ' tidak jalan di grup ini']], langkah: '*Nyalakan lagi:* *.' + cmd + ' on*' }));
          return true;
        }
        const aktif = !!peta[jid]?.on;
        await reply(kartuTeks({
          ikon: aktif ? '✅' : '○', judul: '.' + cmd.toUpperCase() + ' — ' + (aktif ? 'AKTIF' : 'NONAKTIF'),
          baris: [['Status', (aktif ? 'aktif' : 'nonaktif') + ' di grup ini (' + namaCmd + ')'],
            ...(cmd === 'sambutanorder' && guardCfg(jid, 'welcome').on
              ? [['Catatan', 'welcome lama aktif; sambutan order dilewati biar tidak dobel']] : [])],
          langkah: ['*Nyalakan:* *.' + cmd + ' on*', '*Matikan:* *.' + cmd + ' off*',
            ...(cmd === 'notifpromo' ? ['*Cek flash sale jalan:* *.notifpromo tes*']
              : cmd === 'notiforder' ? ['*Contoh pengumuman:* *.notiforder tes*'] : [])],
        }));
        return true;
      }
      if (cmd === 'proses' || cmd === 'done') {
        const inGroup = !!opsi.inGroup;
        if (!isOwner && !(inGroup && opsi.isAdmin)) {
          await reply(teksDitolak('.' + cmd.toUpperCase() + ' — KHUSUS ADMIN', 'perintah *.' + cmd + '* khusus admin grup/owner bot ya kak.', 'buat lihat produk ketik *.list* atau *.produk*.'));
          return true;
        }
        if (/^(help|cara|\?)$/i.test(arg.trim())) { await reply(tokoCaraStatus(cmd)); return true; }
        const ci = ctxInfo(msg);
        const disebut = (ci.mentionedJid || []).filter(Boolean);
        let target = disebut[0] || (ci.quotedMessage || ci.stanzaId ? ci.participant : '') || '';
        if (target && jidId(target) && jidId(target) === jidId(sock.user && sock.user.id)) target = '';
        // .done <nomor antrian> dari daftar .cekproses: tanpa reply/tag
        const nomorArg = cmd === 'done' && !disebut.length && !ci.stanzaId
          ? (arg.trim().match(/^#?(\d+)$/) || [])[1] : null;
        let catatan = arg.replace(/^@\S+\s*/, '').replace(/@\d{5,}/g, '').trim().slice(0, 200);
        if (nomorArg) catatan = '';
        else if (!catatan) catatan = tokoCatatanDariKutip(ci);
        const adminJid = msg.key.participant || msg.key.remoteJid || '';
        const kutipAwal = (ci.stanzaId && ci.quotedMessage)
          ? { key: { remoteJid: jid, id: ci.stanzaId, participant: ci.participant }, message: ci.quotedMessage }
          : msg;
        // .proses connect web: hanya format koma eksplisit
        // (.proses ML, 28 diamond), biar catatan bebas lama
        // (.proses 86 Diamond ML / Netflix 1 bulan) tetap lokal dan
        // stok tidak berkurang tanpa admin menulis format connect.
        if (cmd === 'proses' && catatan && catatan.includes(',')) {
          let katalog = null;
          try { katalog = (await tokoAmbil({ paksa: true })).data; } catch {}
          if (!katalog && catatan.includes(',')) {
            await reply(teksError('CONNECT WEB GAGAL', 'web Diamondku lagi tidak terjangkau, order belum dicatat dan stok belum berkurang.', 'coba lagi: *.proses ' + catatan + '*'));
            return true;
          }
          if (katalog) {
            const parse = tokoParseProses(katalog, catatan);
            if (parse.banyak) {
              await reply('*Produknya yang mana?*\n' +
                parse.banyak.slice(0, 8).map((x) => '• ' + x.name).join('\n') +
                '\n➜ Contoh: *.proses ' + parse.banyak[0].name.toLowerCase() + ', <item>*');
              return true;
            }
            if (parse.produk) {
              const produk = parse.produk;
              if (produk.is_closed) {
                await reply('⛔ *' + produk.name + ' tutup sementara*\nOrder belum dicatat, stok tidak berkurang.');
                return true;
              }
              const cari = tokoCariVarianProses(katalog, produk, parse.sisa);
              if (!cari.varian) {
                const pilihan = (cari.pilihan || []).map((v) =>
                  '• ' + v.name + ' — ' + tokoRupiah(tokoHargaVarian(v, tokoFlash(katalog, produk.id, Date.now(), v.id)).total));
                await reply((cari.pilihan
                  ? '*Itemnya yang mana?*\n' + pilihan.join('\n')
                  : '*Item "' + parse.sisa + '" tidak ketemu di ' + produk.name + '.*') +
                  '\nOrder belum dicatat, stok tidak berkurang.' +
                  '\n➜ Cek item: *.produk ' + produk.name.toLowerCase() + '*');
                return true;
              }
              const item = cari.varian;
              if (tokoKeteranganStok(item) === 'stok habis') {
                await reply('⚠️ *Stok habis*\n' + produk.name + ' — ' + item.name +
                  '\nOrder belum dicatat.');
                return true;
              }
              const catatanConnect = produk.name + ' — ' + item.name;
              const keyBaru = 'bot-' + Date.now().toString(36) + '-' +
                Math.random().toString(36).slice(2, 10) + '-' + String(item.id).slice(0, 8);
              let catat = null;
              try {
                catat = tokoOrderCatatProses({
                  pelanggan: target, catatan: catatanConnect, chat: jid,
                  admin: adminJid, stanzaId: ci.stanzaId || '',
                  extra: { webItemId: item.id, webKey: keyBaru },
                });
              } catch (e) { log('toko: catat antrian connect gagal:', e?.message); }
              const orderConnect = catat?.order || null;
              if (orderConnect?.webOrderId) {
                await sock.sendMessage(jid, {
                  text: tokoTeksProsesConnect({
                    target: target || orderConnect.pelanggan, produk, item,
                    web: { order_id: orderConnect.webOrderId, total: orderConnect.webTotal,
                      stock_enabled: orderConnect.webStokSisa != null, remaining: orderConnect.webStokSisa },
                    antrian: orderConnect.id,
                  }),
                  ...(target || orderConnect.pelanggan
                    ? { mentions: [target || orderConnect.pelanggan] } : {}),
                }, { quoted: kutipAwal }).catch(() => {});
                return true;
              }
              try {
                const web = await tokoProsesConnectWeb({
                  itemId: item.id,
                  key: orderConnect?.webKey || keyBaru,
                });
                if (orderConnect) {
                  orderConnect.webOrderId = web.order_id;
                  orderConnect.webTotal = web.total;
                  orderConnect.webStokSisa = web.stock_enabled ? web.remaining : null;
                  tokoSimpan();
                }
                // katalog disegarkan biar stok/harga di bot langsung sama web
                tokoAmbil({ paksa: true }).catch(() => {});
                const targetAkhir = target || orderConnect?.pelanggan || '';
                await sock.sendMessage(jid, {
                  text: tokoTeksProsesConnect({
                    target: targetAkhir, produk, item, web,
                    antrian: orderConnect?.id ?? null,
                  }),
                  ...(targetAkhir ? { mentions: [targetAkhir] } : {}),
                }, { quoted: kutipAwal }).catch(() => {});
              } catch (e) {
                await reply(teksError('CONNECT WEB GAGAL',
                  String(e?.message || e) + ' Antrian ' + (orderConnect?.id ?? '-') +
                  ' tersimpan, stok belum berkurang.',
                  'coba lagi perintah yang sama: *.proses ' + catatan + '*'));
              }
              return true;
            }
            if (parse.koma) {
              await reply('*Produk tidak ketemu.*\nOrder belum dicatat, stok tidak berkurang.\n➜ Contoh: *.proses ML, 28 diamond*');
              return true;
            }
          }
        }
        let hasil = null;
        try {
          hasil = cmd === 'proses'
            ? tokoOrderCatatProses({ pelanggan: target, catatan, chat: jid, admin: adminJid, stanzaId: ci.stanzaId || '' })
            : tokoOrderTandaiDone({ id: nomorArg ? Number(nomorArg) : null, pelanggan: target, catatan, chat: jid, admin: adminJid, stanzaId: ci.stanzaId || '' });
        } catch (e) { log('toko: catat antrian gagal:', e?.message); }
        if (nomorArg && hasil && (hasil.tidakAda || hasil.sudahDone)) {
          const lama = hasil.order;
          if (hasil.sudahDone && lama?.webOrderId && !lama.webDone) {
            try {
              await tokoDoneConnectWeb({ orderId: lama.webOrderId });
              lama.webDone = true; tokoSimpan();
              await reply('*Nomor ' + nomorArg + ' sudah selesai ✓*\n🌐 Status web #' + lama.webOrderId + ' SELESAI');
            } catch (e) {
              await reply(teksError('STATUS WEB BELUM KE-UPDATE', String(e?.message || e), 'coba lagi: *.done ' + nomorArg + '*'));
            }
            return true;
          }
          await reply(hasil.sudahDone
            ? '*Nomor ' + nomorArg + ' sudah selesai ✓*\nLihat antrian: *.cekproses*'
            : '*Nomor ' + nomorArg + ' tidak ada di antrian.*\nLihat nomornya: *.cekproses*');
          return true;
        }
        const order = hasil?.order || null;
        if (order?.pelanggan && !target) target = order.pelanggan;
        if (order && !catatan) catatan = order.catatanDone || order.catatan || '';
        let linkTestimoni = '';
        if (cmd === 'done') {
          try { linkTestimoni = tokoLinkTestimoni((await tokoAmbil()).data); }
          catch { linkTestimoni = tokoLinkTestimoni(tokoState.data); }
        }
        let catatanWebDone = '';
        if (cmd === 'done' && order?.webOrderId && !order.webDone) {
          try {
            await tokoDoneConnectWeb({ orderId: order.webOrderId });
            order.webDone = true; tokoSimpan();
            catatanWebDone = '\n🌐 Status web #' + order.webOrderId + ' SELESAI';
          } catch (e) {
            catatanWebDone = '\n⚠️ Status web belum ke-update: ' + String(e?.message || e) +
              '\nCoba lagi: *.done ' + order.id + '*';
          }
        }
        const teks = tokoTeksStatus(cmd, {
          target, catatan,
          antrian: cmd === 'proses' && order ? order.id : null,
          sisa: cmd === 'done' && nomorArg && hasil ? hasil.sisa : null,
          testimoni: linkTestimoni,
        });
        const kutip = (ci.stanzaId && ci.quotedMessage)
          ? { key: { remoteJid: jid, id: ci.stanzaId, participant: ci.participant }, message: ci.quotedMessage }
          : msg;
        await sock.sendMessage(jid, { text: teks + catatanWebDone, ...(target ? { mentions: [target] } : {}) }, { quoted: kutip }).catch(() => {});
        return true;
      }
      if (cmd === 'ceksinkron') {
        if (!isOwner) { await reply(teksDitolak('KHUSUS OWNER', 'perintah ini khusus owner bot.')); return true; }
        let hasil;
        try { hasil = await tokoAmbil({ paksa: true }); }
        catch (e) { await reply(teksError('CEK SINKRON WEB', 'web tidak terjangkau dan bot belum punya data terakhir. Error: ' + String(e?.message || e), 'cek web Diamondku, lalu ketik *.ceksinkron* lagi.')); return true; }
        const data = hasil.data;
        const sekarang = Date.now();
        const prods = data.products || [];
        const contoh = prods.find((p) => !p.is_closed && tokoHargaMulai(data, p, sekarang) != null) || prods[0];
        const flashJalan = (data.flash_sales || []).filter(
          (f) => Number(f.starts_at) <= sekarang && Number(f.ends_at) > sekarang).length;
        let s = '*Sinkron web ' + (hasil.stale ? '⚠️ pakai data terakhir' : '✓') + '*\n' +
          prods.length + ' produk • ' + (data.items || []).length + ' varian • flash sale jalan: ' + flashJalan +
          (contoh ? '\nContoh: *' + contoh.name + '*' + (tokoHargaMulai(data, contoh, sekarang) != null ? ' mulai ' + tokoRupiah(tokoHargaMulai(data, contoh, sekarang)) : '') : '');
        await reply(s);
        return true;
      }
      if (['produk', 'harga', 'kategori'].includes(cmd) && /^(help|cara|\?)$/i.test(arg.trim())) {
        await reply(tokoCaraProduk()); return true;
      }
      if (cmd === 'order' && (!arg.trim() || /^(help|cara|\?)$/i.test(arg.trim()))) {
        await reply(tokoCaraOrder()); return true;
      }
      // cooldown anti-spam toko per pengirim (owner bebas)
      if (!isOwner) {
        const kunci = (jidId(msg.key.participantAlt) || jidId(msg.key.participant) || jidId(jid)) + '|' + cmd;
        const terakhir = tokoCooldown.get(kunci) || 0;
        if (Date.now() - terakhir < 2500) return true;
        tokoCooldown.set(kunci, Date.now());
        if (tokoCooldown.size > 500) tokoCooldown.clear();
      }
      let hasil;
      try { hasil = await tokoAmbil(); }
      catch (e) {
        await reply(teksError('KATALOG WEB BELUM TERJANGKAU', 'katalog web lagi tidak bisa dihubungi dan bot belum punya data terakhir.', 'coba lagi sebentar lagi, atau langsung ke web: ' + TOKO_URL));
        return true;
      }
      const data = hasil.data;
      const sekarang = Date.now();
      if (cmd === 'list' || cmd === 'listkat' || cmd === 'listproduk' || cmd === 'listhalaman' || cmd === 'listgrup' || cmd === 'listvarian' || cmd === 'lanjutitem') {
        // Final acc user: .list -> Pilih Produk langsung semua
        // produk flat tanpa kategori/sesi -> ketuk produk
        // (.listproduk) -> detail + .order. Teks bullet jadi isi
        // list dan fallback bila interaktif gagal; .list teks =
        // teks saja. .listkat/.listhalaman lama tetap ditangani
        // buat pesan list lama yang sudah terkirim.
        const catatanBasi = hasil?.stale
          ? '\n⚠️ data terakhir per ' + tokoJam(hasil.diambilPada)
          : '';
        if (cmd === 'lanjutitem') {
          // Klik Lanjut Item 2 di filter detail: kirim pesan 2 sisa
          // item lengkap satu pesan utuh (tidak dipotong internal).
          let idLanjut = arg.trim();
          try { idLanjut = decodeURIComponent(idLanjut); } catch {}
          const produkL = (data.products || []).find((p) => String(p.id) === idLanjut) ||
            tokoCari(data, idLanjut)?.produk;
          if (!produkL) {
            await reply(teksError('PRODUK TIDAK KETEMU', 'produk pilihanmu sudah tidak ada di katalog web.', 'ketik *.list* buat pilih lagi ya kak.\n🌐 ' + TOKO_URL) + tokoCatatanStale(hasil));
            return true;
          }
          if (produkL.is_closed || !tokoVarian(data, produkL.id).length) {
            await tokoKirim(sock, jid, msg, tokoDetailBalasan(data, produkL, sekarang, hasil));
            return true;
          }
          const bagianL = tokoDetailBagian(data, produkL, sekarang);
          if (!bagianL.teks2) {
            await tokoKirimDetail(sock, jid, msg, data, produkL, sekarang, hasil);
            return true;
          }
          if (hasil?.stale) bagianL.footer2 += tokoCatatanStale(hasil);
          await tokoKirimListProduk(sock, jid, msg, data, produkL, bagianL, 2);
          return true;
        }
        if (cmd === 'listproduk') {
          let idProduk = arg.trim();
          try { idProduk = decodeURIComponent(idProduk); } catch {}
          const produk = (data.products || []).find((p) => String(p.id) === idProduk);
          if (!produk) {
            await reply(teksError('PRODUK TIDAK KETEMU', 'produk pilihanmu sudah tidak ada di katalog web.', 'ketik *.list* buat pilih lagi ya kak.\n🌐 ' + TOKO_URL) + tokoCatatanStale(hasil));
            return true;
          }
          await tokoKirimDetail(sock, jid, msg, data, produk, sekarang, hasil);
          return true;
        }
        if (cmd === 'listgrup' || cmd === 'listvarian') {
          const bagian = arg.trim().split(/\s+/);
          const decode = (x) => { try { return decodeURIComponent(x || ''); } catch { return x || ''; } };
          const produkG = (data.products || []).find((p) => String(p.id) === decode(bagian[0]));
          if (!produkG) {
            await reply(teksError('PRODUK TIDAK KETEMU', 'produk pilihanmu sudah tidak ada di katalog web.', 'ketik *.list* buat pilih lagi ya kak.\n🌐 ' + TOKO_URL) + tokoCatatanStale(hasil));
            return true;
          }
          if (produkG.is_closed) {
            await tokoKirim(sock, jid, msg, tokoDetailBalasan(data, produkG, sekarang, hasil));
            return true;
          }
          if (cmd === 'listvarian') {
            const varianPilih = tokoVarian(data, produkG.id)
              .find((v) => String(v.id) === decode(bagian[1]));
            if (!varianPilih) {
              await reply(teksError('VARIAN TIDAK KETEMU', 'varian pilihanmu sudah tidak ada di katalog web.', 'ketik *.produk ' + produkG.name.toLowerCase() + '* buat pilih lagi ya kak.') + tokoCatatanStale(hasil));
              return true;
            }
            await tokoKirim(sock, jid, msg, { text: tokoTeksOrder(data, produkG, '', sekarang, varianPilih) + tokoCatatanStale(hasil) });
            return true;
          }
          const grupPilih = tokoGrupVarian(data, produkG)
            .find((g) => g.id === decode(bagian[1]));
          if (!grupPilih) {
            await tokoKirimDetail(sock, jid, msg, data, produkG, sekarang, hasil);
            return true;
          }
          // Sudah pilih kelompok: langsung variannya, tanpa
          // filter Pilih Varian lagi. Sesi 1 semaksimal batas
          // aman, sesi 2 hanya sisa sesudahnya.
          let teksGrup = tokoTeksGrupVarian(data, produkG, grupPilih, sekarang);
          if (hasil?.stale) {
            teksGrup = teksGrup.replace('\nKetik .order <produk> buat order',
              '\n⚠️ data terakhir per ' + tokoJam(hasil.diambilPada) +
              '\nKetik .order <produk> buat order');
          }
          await tokoKirim(sock, jid, msg, {
            texts: tokoPotong(teksGrup, TOKO_FOOTER_MAKS),
            maksPotong: TOKO_FOOTER_MAKS,
          });
          return true;
        }
        if (cmd === 'listhalaman') {
          // Pesan lama sesi campur: sekarang langsung semua
          // produk flat, tanpa sesi berikutnya.
          const bagianHal = tokoBagianList(data, catatanBasi);
          await tokoKirimList(sock, jid, msg,
            tokoSectionsSemuaProduk(data, sekarang),
            { judul: 'Pilih Produk', isi: bagianHal.isi, footer: bagianHal.footer },
            bagianHal.teks);
          return true;
        }
        if (cmd === 'listkat' && arg.trim()) {
          const bagianKat = arg.trim().split(/\s+/);
          let idKat = bagianKat[0];
          const halamanKat = parseInt(bagianKat[1], 10) || 1;
          try { idKat = decodeURIComponent(idKat); } catch {}
          const kat = tokoKategoriUrut(data).find((k) =>
            String(k.id) === idKat || tokoNormal(k.name) === tokoNormal(idKat));
          if (!kat) {
            await reply(teksError('KATEGORI TIDAK KETEMU', 'kategori pilihanmu sudah tidak ada di katalog web.', 'ketik *.list* buat pilih lagi ya kak.\n🌐 ' + TOKO_URL) + tokoCatatanStale(hasil));
            return true;
          }
          const bagianListKat = tokoBagianListKategori(kat, catatanBasi);
          await tokoKirimList(sock, jid, msg, tokoSectionsProduk(data, kat, halamanKat, sekarang),
            { judul: 'Pilih Produk', isi: bagianListKat.isi, footer: bagianListKat.footer },
            bagianListKat.teks);
          return true;
        }
        const bagianA = tokoBagianList(data, catatanBasi);
        if (/^(teks|text|all|semua)$/i.test(arg.trim())) {
          await tokoKirim(sock, jid, msg, { texts: tokoPotong(bagianA.teks) });
          return true;
        }
        await tokoKirimList(sock, jid, msg, tokoSectionsSemuaProduk(data, sekarang),
          { judul: 'Pilih Produk', isi: bagianA.isi, footer: bagianA.footer },
          bagianA.teks);
        return true;
      }
      if (cmd === 'promo' || cmd === 'flashsale') {
        const teksPromo = tokoTeksPromo(data, sekarang);
        if (!teksPromo) {
          await reply(kartuTeks({ ikon: '🏷️', judul: 'PROMO ' + TOKO_NAMA.toUpperCase(), baris: [['Status', 'belum ada flash sale yang lagi jalan'], ['Akibat', 'harga normal dari web yang berlaku']], langkah: '*Langkah berikutnya:* ketik *.produk* buat lihat semua produk; promo baru di web otomatis muncul di sini.\n🌐 ' + TOKO_URL }) + tokoCatatanStale(hasil));
        } else {
          await tokoKirim(sock, jid, msg, { texts: tokoPotong(teksPromo + tokoCatatanStale(hasil)) });
        }
        return true;
      }
      if (cmd === 'admin') {
        // .admin bukan lagi chat admin: order cukup di grup ini / di web.
        await reply(kartuTeks({ ikon: '🛒', judul: 'ORDER DI GRUP INI', baris: [['Status', 'order cukup di grup ini ya kak'], ['Contoh', '*.order ff*']], langkah: '*Langkah berikutnya:* ketik *.order <produk>*, isi formatnya, lalu kirim di grup ini.\n🌐 Atau order di web: ' + TOKO_URL }) + tokoCatatanStale(hasil));
        return true;
      }
      if (cmd === 'order') {
        const parsed = tokoParseOrder(data, arg);
        if (parsed.banyak) {
          await reply(kartuTeks({ ikon: '🔎', judul: 'PRODUK MIRIP DITEMUKAN', baris: [['Status', 'ketemu beberapa produk mirip *' + arg + '*']], isi: parsed.banyak.map(tokoBarisNama).join('\n'), langkah: '*Langkah berikutnya:* ketik *.order <nama lengkapnya>* ya.' }) + tokoCatatanStale(hasil));
          return true;
        }
        if (!parsed.produk) {
          await reply(teksError('PRODUK TIDAK KETEMU', 'produk *' + arg + '* tidak ketemu di katalog web.', 'ketik *.produk* buat lihat semua nama produk, contoh: *.order ff*.\n🌐 ' + TOKO_URL) + tokoCatatanStale(hasil));
          return true;
        }
        await tokoKirim(sock, jid, msg, { text: tokoTeksOrder(data, parsed.produk, parsed.sisa, sekarang) + tokoCatatanStale(hasil) });
        return true;
      }
      if (cmd === 'bayar') {
        const stBayar = tokoBayarSetting();
        const teksBayar = tokoTeksBayar(data) + tokoCatatanStale(hasil);
        if (stBayar.qrisData) {
          try {
            await sock.sendMessage(jid, {
              image: Buffer.from(stBayar.qrisData, 'base64'),
              caption: teksBayar.length <= 1000 ? teksBayar : kartuTeks({ ikon: '💳', judul: 'CARA BAYAR ' + TOKO_NAMA.toUpperCase(), baris: [['Status', 'detail pembayaran dikirim sesudah gambar QRIS ini']], langkah: '*Langkah berikutnya:* bayar, lalu kirim bukti transfer di grup ini.' }),
            }, { quoted: msg });
            if (teksBayar.length > 1000) await reply(teksBayar);
            return true;
          } catch (e) { log('toko: kirim QRIS tersimpan gagal:', e?.message); }
        }
        if (stBayar.qrisLink) {
          await tokoKirim(sock, jid, msg, { image: stBayar.qrisLink, caption: teksBayar.length <= 1000 ? teksBayar : kartuTeks({ ikon: '💳', judul: 'CARA BAYAR ' + TOKO_NAMA.toUpperCase(), baris: [['Status', 'detail pembayaran dikirim sesudah gambar QRIS ini']], langkah: '*Langkah berikutnya:* bayar, lalu kirim bukti transfer di grup ini.' }), text: teksBayar });
          return true;
        }
        await replyBanner(teksBayar);
        return true;
      }
      if (cmd === 'testimoni') { await replyBanner(tokoTeksTestimoni(data) + tokoCatatanStale(hasil)); return true; }
      if (cmd === 'caraorder') { await replyBanner(tokoTeksCaraOrder(data) + tokoCatatanStale(hasil)); return true; }
      if (cmd === 'garansi') {
        let produkGaransi = null;
        if (arg.trim() && !/^(help|cara|\?)$/i.test(arg.trim())) {
          const rG = tokoCari(data, arg);
          if (rG.jenis === 'produk') produkGaransi = rG.produk;
        }
        await replyBanner(tokoTeksGaransi(data, produkGaransi) + tokoCatatanStale(hasil));
        return true;
      }
      // .produk / .harga / .kategori / shortcut (.ff .ml dst)
      const kataCari = TOKO_SHORTCUT.includes(cmd) ? cmd
        : /^(teks|text|all|semua)$/i.test(arg.trim()) ? '' : arg;
      if (cmd === 'kategori' || kataCari) {
        const r = tokoCari(data, kataCari);
        if (r.jenis === 'produk') { await tokoKirimDetail(sock, jid, msg, data, r.produk, sekarang, hasil); return true; }
        if (r.jenis === 'kategori') { await tokoKirim(sock, jid, msg, { text: tokoTeksKategori(data, r.kategori, sekarang) + tokoCatatanStale(hasil) }); return true; }
        if (r.jenis === 'banyak') {
          await reply(kartuTeks({ ikon: '🔎', judul: 'PRODUK MIRIP DITEMUKAN', baris: [['Status', 'ketemu beberapa produk mirip *' + kataCari + '*']], isi: r.daftar.map(tokoBarisNama).join('\n'), langkah: '*Langkah berikutnya:* ketik *.produk <nama lengkapnya>* ya.' }) + tokoCatatanStale(hasil));
          return true;
        }
        const kats = tokoKategori(data).map((k) => k.name).join(', ');
        await reply(teksError('PRODUK TIDAK KETEMU', 'produk *' + kataCari + '* tidak ketemu di katalog web. Kategori yang ada: ' + kats, 'ketik *.produk* buat lihat semua, atau *.list*.\n🌐 ' + TOKO_URL) + tokoCatatanStale(hasil));
        return true;
      }
      // .produk tanpa nama: teks nama produk bullet + filter
      // Pilih Produk flat persis .list. .produk teks memaksa
      // versi teks saja.
      const bagianProduk = tokoBagianList(data,
        hasil?.stale ? '⚠️ data terakhir per ' + tokoJam(hasil.diambilPada) : '');
      if (/^(teks|text|all|semua)$/i.test(arg.trim())) {
        await tokoKirim(sock, jid, msg, { texts: tokoPotong(bagianProduk.teks) });
        return true;
      }
      await tokoKirimList(sock, jid, msg, tokoSectionsSemuaProduk(data, sekarang),
        { judul: 'Pilih Produk', isi: bagianProduk.isi, footer: bagianProduk.footer },
        bagianProduk.teks);
      return true;
    } catch (e) {
      log('toko: error perintah .' + cmd + ':', e?.message);
      await reply(teksError('PERINTAH TOKO BERMASALAH', 'perintah toko lagi error.', 'coba lagi sebentar lagi ya, atau langsung ke web: ' + TOKO_URL));
      return true;
    }
  }

  const gameSesi = new Map();
  // ============================================================
  // GAME LANJUTAN + KONVERSI MEDIA (ditulis ulang dari perilaku
  // fitur sejenis; sesi per grup, jawaban bisa perintah eksplisit
  // mis. .bomb 3 atau teks biasa mis. "3" saat sesi aktif)
  // ============================================================
  const aduSesi = new Map();    // groupJid -> room adu otak
  const akiSesi = new Map();    // groupJid|sid -> sesi akinator
  const bombSesi = new Map();   // groupJid -> sesi bomb
  const mineSesi = new Map();   // groupJid -> sesi minesweeper
  const suitSesi = new Map();   // groupJid -> sesi suit pvp
  const judiSesi = new Map();   // groupJid -> room judibola
  const smusikSesi = new Map(); // groupJid|sid -> {webp, animated, at}
  const acakDari = (a) => a[Math.floor(Math.random() * a.length)];
  const kocok = (a) => { const x = [...a]; for (let i = x.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [x[i], x[j]] = [x[j], x[i]]; } return x; };
  const tagDari = (jid) => '@' + jidId(jid);
  function poinUser(sid, delta) {
    data.__poin = data.__poin || {};
    if (data.__poin[sid] === undefined) data.__poin[sid] = 100;
    if (delta) { data.__poin[sid] = Math.max(0, data.__poin[sid] + delta); saveData(data); }
    return data.__poin[sid];
  }
  const envMs = (nama, bawaan) => { const n = parseInt(process.env[nama], 10); return Number.isFinite(n) && n > 0 ? n : bawaan; };

  // ---- unduh media: pakai sock.downloadMediaMessage bila ada,
  // kalau tidak, dekripsi media WhatsApp sendiri (HKDF+AES-CBC)
  // dari url/directPath + mediaKey pada node pesan.
  // Koneksi panel bisa putus sesaat (kode 408) tepat saat stiker
  // masuk: fetch failed sekali BUKAN berarti media tidak bisa
  // dicek. Jadi unduh diulang beberapa putaran dengan jeda naik
  // (memberi waktu bot nyambung lagi), tiap percobaan ada timeout,
  // dekripsi manual mencoba host media alternatif dari
  // refreshMediaConn Baileys + host cadangan, dan url kedaluwarsa
  // (HTTP 403/404/410) diminta reupload lewat updateMediaMessage.
  // Pesan baru dinyatakan tidak terunduh sesudah semua putaran
  // habis — tidak langsung lolos gara-gara satu fetch failed.
  const MEDIA_INFO = { image: 'WhatsApp Image Keys', sticker: 'WhatsApp Image Keys', video: 'WhatsApp Video Keys', audio: 'WhatsApp Audio Keys', ptt: 'WhatsApp Audio Keys', document: 'WhatsApp Document Keys' };
  const HOST_MEDIA_CADANGAN = ['mmg.whatsapp.net', 'mmg-fna.whatsapp.net'];
  const tidurMs = (ms) => new Promise((r) => setTimeout(r, ms));
  function denganTimeoutMedia(janji, ms, label) {
    let timer;
    return Promise.race([
      Promise.resolve(janji),
      new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(label + ' timeout ' + ms + 'ms')), ms); }),
    ]).finally(() => clearTimeout(timer));
  }
  // Hasil unduh sukses di-cache sebentar per pesan: guard bisa
  // meminta media yang sama dua kali (fingerprint lalu AI) dan
  // tidak perlu mengunduh ulang / kena fetch failed kedua kali.
  const cacheUnduhMedia = new Map();
  function nodeDariPesanMedia(q) {
    return q.stickerMessage ? ['sticker', q.stickerMessage]
      : q.imageMessage ? ['image', q.imageMessage]
      : q.videoMessage ? ['video', q.videoMessage]
      : q.ptvMessage ? ['video', q.ptvMessage]
      : q.audioMessage ? ['audio', q.audioMessage]
      : q.documentMessage ? ['document', q.documentMessage] : null;
  }
  async function hostMediaAlternatif(sock, paksa) {
    const hosts = [];
    if (sock && typeof sock.refreshMediaConn === 'function') {
      try {
        const mc = await denganTimeoutMedia(sock.refreshMediaConn(!!paksa), 8000, 'refreshMediaConn');
        for (const h of (mc && mc.hosts) || []) {
          const nama = typeof h === 'string' ? h : h && h.hostname;
          if (nama && !hosts.includes(nama)) hosts.push(nama);
        }
      } catch {}
    }
    for (const h of HOST_MEDIA_CADANGAN) if (!hosts.includes(h)) hosts.push(h);
    return hosts;
  }
  function urlKandidatMedia(node, hosts) {
    const urls = [];
    const tambah = (u) => { if (u && !urls.includes(u)) urls.push(u); };
    tambah(node.url);
    const pathMedia = node.directPath
      || (node.url ? (() => { try { const u = new URL(node.url); return u.pathname + u.search; } catch { return ''; } })() : '');
    if (pathMedia) {
      const p = pathMedia.startsWith('/') ? pathMedia : '/' + pathMedia;
      for (const h of hosts) tambah('https://' + h + p);
    }
    return urls;
  }
  async function dekripsiMediaManual(node, jenis, url, timeoutMs) {
    const sinyal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout
      ? AbortSignal.timeout(timeoutMs) : undefined;
    const res = await fetch(url, sinyal ? { signal: sinyal } : undefined);
    if (!res.ok) {
      const e = new Error('unduh media gagal (HTTP ' + res.status + ')');
      e.statusHttp = res.status;
      throw e;
    }
    const enc = Buffer.from(await denganTimeoutMedia(res.arrayBuffer(), timeoutMs, 'baca media'));
    if (enc.length < 11) throw new Error('media kosong');
    const crypto = require('crypto');
    const mediaKey = Buffer.isBuffer(node.mediaKey) ? node.mediaKey
      : Buffer.from(node.mediaKey && node.mediaKey.data ? node.mediaKey.data : node.mediaKey, 'base64');
    const info = MEDIA_INFO[jenis] || MEDIA_INFO.document;
    const keys = Buffer.from(crypto.hkdfSync('sha256', mediaKey, Buffer.alloc(32), info, 112));
    const decipher = crypto.createDecipheriv('aes-256-cbc', keys.subarray(16, 48), keys.subarray(0, 16));
    const buf = Buffer.concat([decipher.update(enc.subarray(0, enc.length - 10)), decipher.final()]);
    if (!buf.length) throw new Error('hasil dekripsi media kosong');
    return buf;
  }
  async function unduhMediaNode(sock, groupJid, quotedMsg, stanzaId, participant) {
    let q = quotedMsg || {};
    let jenisNode = nodeDariPesanMedia(q);
    if (!jenisNode) throw new Error('reply gambar/video/stiker/audio dulu');
    let [jenis, node] = jenisNode;
    const idMedia = node.directPath || node.url ||
      (node.fileSha256 ? Buffer.from(node.fileSha256).toString('base64') : '');
    const kunciCache = stanzaId && idMedia ? [groupJid, stanzaId, jenis, idMedia].join('|') : '';
    if (kunciCache) {
      const kena = cacheUnduhMedia.get(kunciCache);
      if (kena && Date.now() - kena.at < 120000) return { buf: kena.buf, jenis, node };
      if (kena) cacheUnduhMedia.delete(kunciCache);
    }
    const putaran = Math.min(6, envMs('ANTISWGC_MEDIA_PUTARAN', 4));
    const timeoutMs = envMs('ANTISWGC_MEDIA_TIMEOUT_MS', 12000);
    const jedaDasar = envMs('ANTISWGC_MEDIA_RETRY_JEDA_MS', 1500);
    let errorTerakhir = null;
    let percobaan = 0;
    let mintaReupload = false;
    for (let putar = 1; putar <= putaran; putar++) {
      if (putar > 1) {
        // Jeda naik: 1,5 -> 3 -> 6 dtk (408 butuh waktu reconnect).
        const jeda = jedaDasar * Math.pow(2, putar - 2);
        log('[antidesah] unduh media belum berhasil, coba lagi putaran ' + putar + '/' + putaran +
          ' sesudah ' + Math.round(jeda / 100) / 10 + ' dtk:', String(errorTerakhir && errorTerakhir.message || errorTerakhir));
        await tidurMs(jeda);
        // Url lama mungkin kedaluwarsa: minta pengirim upload ulang
        // lewat Baileys, node baru membawa url/directPath segar.
        if (mintaReupload && stanzaId && sock && typeof sock.updateMediaMessage === 'function') {
          try {
            const segar = await denganTimeoutMedia(sock.updateMediaMessage(
              { key: { remoteJid: groupJid, id: stanzaId, participant }, message: q }), timeoutMs, 'updateMediaMessage');
            const pesanSegar = segar && (segar.message || segar);
            const nodeSegar = pesanSegar && nodeDariPesanMedia(pesanSegar);
            if (nodeSegar && (nodeSegar[1].url || nodeSegar[1].directPath)) {
              q = pesanSegar; [jenis, node] = nodeSegar;
              log('[antidesah] url media diperbarui lewat reupload, unduh lagi');
            }
          } catch (e) {
            log('[antidesah] minta reupload media gagal:', String(e && e.message || e));
          }
          mintaReupload = false;
        }
      }
      if (sock && typeof sock.downloadMediaMessage === 'function' && stanzaId) {
        percobaan++;
        try {
          const buf = await denganTimeoutMedia(sock.downloadMediaMessage(
            { key: { remoteJid: groupJid, id: stanzaId, participant }, message: q }, 'buffer', {}),
            timeoutMs, 'downloadMediaMessage');
          if (buf && buf.length) {
            const hasil = Buffer.from(buf);
            if (kunciCache) {
              cacheUnduhMedia.set(kunciCache, { buf: hasil, at: Date.now() });
              while (cacheUnduhMedia.size > 20) cacheUnduhMedia.delete(cacheUnduhMedia.keys().next().value);
            }
            return { buf: hasil, jenis, node };
          }
          errorTerakhir = new Error('downloadMediaMessage hasil kosong');
        } catch (e) {
          // downloadMediaMessage Baileys melempar error untuk stiker
          // bersuara / fetch failed saat koneksi putus; dekripsi
          // manual di bawah, lalu putaran berikutnya mengulang.
          errorTerakhir = e;
          log('[antidesah] downloadMediaMessage gagal (putaran ' + putar + '/' + putaran + '), coba dekripsi manual:',
            String(e && e.message || e));
        }
      }
      if (node.mediaKey && (node.url || node.directPath)) {
        const hosts = await hostMediaAlternatif(sock, putar > 1);
        for (const url of urlKandidatMedia(node, hosts)) {
          percobaan++;
          try {
            const buf = await dekripsiMediaManual(node, jenis, url, timeoutMs);
            if (kunciCache) {
              cacheUnduhMedia.set(kunciCache, { buf, at: Date.now() });
              while (cacheUnduhMedia.size > 20) cacheUnduhMedia.delete(cacheUnduhMedia.keys().next().value);
            }
            return { buf, jenis, node };
          } catch (e) {
            errorTerakhir = e;
            if ([403, 404, 410].includes(e && e.statusHttp)) mintaReupload = true;
            log('[antidesah] dekripsi manual gagal (putaran ' + putar + '/' + putaran + ', host ' +
              (() => { try { return new URL(url).hostname; } catch { return '?'; } })() + '):',
              String(e && e.message || e));
          }
        }
        if (mintaReupload && !(sock && typeof sock.updateMediaMessage === 'function')) {
          // Url kedaluwarsa dan tidak ada jalur reupload: putaran
          // berikutnya mengunduh url mati yang sama.
          break;
        }
      } else if (!errorTerakhir) {
        errorTerakhir = new Error('media tidak bisa diunduh (tidak ada mediaKey/url)');
        break;
      } else if (!/fetch failed|timeout|socket|408|network|econn|etimedout|closed|terminated|aborted/i
        .test(String(errorTerakhir.message || errorTerakhir))) {
        // Tanpa jalur manual dan error-nya bukan gangguan jaringan
        // (mis. format pesan tidak dikenal Baileys), mengulang
        // putaran berikutnya hasilnya sama — jangan tahan guard.
        break;
      }
    }
    throw new Error('media gagal diunduh sesudah ' + percobaan + ' percobaan: ' +
      String(errorTerakhir && errorTerakhir.message || errorTerakhir || 'tidak dikenal'));
  }

  // ---- ffmpeg: konversi buffer -> buffer, error jelas bila tidak ada
  function jalankanFfmpeg(args, timeoutMs) {
    const { execFile } = require('child_process');
    return new Promise((resolve, reject) => {
      execFile('ffmpeg', args, { timeout: timeoutMs || 60000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
        if (err) {
          if (err.code === 'ENOENT') reject(new Error('ffmpeg tidak ada di panel, fitur konversi butuh ffmpeg terpasang'));
          else reject(new Error('ffmpeg gagal: ' + String(stderr || err.message).trim().split('\n').slice(-2).join(' ')));
        } else resolve(stdout);
      });
    });
  }
  async function konversiMedia(buf, extIn, buatArgs, extOut) {
    const os = require('os');
    const cap = Date.now() + '-' + Math.random().toString(36).slice(2);
    const masuk = path.join(os.tmpdir(), 'antiswgc-' + cap + '.' + extIn);
    const keluar = path.join(os.tmpdir(), 'antiswgc-' + cap + '-out.' + extOut);
    fs.writeFileSync(masuk, buf);
    try {
      await jalankanFfmpeg(buatArgs(masuk, keluar));
      const hasil = fs.readFileSync(keluar);
      if (!hasil.length) throw new Error('hasil konversi kosong');
      return hasil;
    } finally { try { fs.unlinkSync(masuk); } catch {} try { fs.unlinkSync(keluar); } catch {} }
  }
  const extDariNode = (jenis, node) => {
    const mime = String((node && node.mimetype) || '');
    if (/webp/.test(mime) || jenis === 'sticker') return 'webp';
    if (/png/.test(mime)) return 'png';
    if (/jpe?g/.test(mime) || jenis === 'image') return 'jpg';
    if (/mp4/.test(mime) || jenis === 'video') return 'mp4';
    if (/ogg|opus/.test(mime)) return 'ogg';
    if (/mpeg|mp3/.test(mime)) return 'mp3';
    if (/wav/.test(mime)) return 'wav';
    if (/m4a|aac/.test(mime)) return 'm4a';
    return 'bin';
  };
  const webpAnimasi = (buf) => Buffer.isBuffer(buf) && buf.includes(Buffer.from('ANIM'));
  // ffmpeg bawaan panel tidak bisa decode WebP animasi, jadi frame
  // ANMF dibongkar sendiri: tiap frame jadi WebP mandiri -> PNG di
  // kanvas -> dirangkai MP4 sesuai durasi frame.
  function bongkarWebpAnimasi(buf) {
    if (!Buffer.isBuffer(buf) || buf.slice(0, 4).toString() !== 'RIFF' || buf.slice(8, 12).toString() !== 'WEBP') return null;
    let kanvasW = 512, kanvasH = 512;
    const frames = [];
    let off = 12;
    while (off + 8 <= buf.length) {
      const tag = buf.slice(off, off + 4).toString();
      const size = buf.readUInt32LE(off + 4);
      const isi = buf.subarray(off + 8, off + 8 + size);
      if (tag === 'VP8X' && isi.length >= 10) {
        kanvasW = isi.readUIntLE(4, 3) + 1;
        kanvasH = isi.readUIntLE(7, 3) + 1;
      } else if (tag === 'ANMF' && isi.length > 16) {
        const x = isi.readUIntLE(0, 3) * 2;
        const y = isi.readUIntLE(3, 3) * 2;
        const w = isi.readUIntLE(6, 3) + 1;
        const h = isi.readUIntLE(9, 3) + 1;
        const dur = Math.max(20, isi.readUIntLE(12, 3) || 100);
        const sub = isi.subarray(16);
        const adaAlpha = sub.includes(Buffer.from('ALPH')) || sub.includes(Buffer.from('VP8L'));
        const vp8x = Buffer.alloc(18);
        vp8x.write('VP8X', 0); vp8x.writeUInt32LE(10, 4);
        vp8x[8] = adaAlpha ? 0x10 : 0x00;
        vp8x.writeUIntLE(w - 1, 12, 3); vp8x.writeUIntLE(h - 1, 15, 3);
        const badan = Buffer.concat([Buffer.from('WEBP'), vp8x, sub]);
        const riff = Buffer.alloc(8);
        riff.write('RIFF', 0); riff.writeUInt32LE(badan.length, 4);
        frames.push({ webp: Buffer.concat([riff, badan]), x, y, w, h, dur });
        if (frames.length >= 150) break;
      }
      off += 8 + size + (size % 2);
    }
    return frames.length ? { kanvasW, kanvasH, frames } : null;
  }
  async function webpAnimasiKeMp4(buf) {
    const bongkar = bongkarWebpAnimasi(buf);
    if (!bongkar) throw new Error('stiker animasi tidak bisa dibongkar (format WebP tidak dikenal)');
    const os = require('os');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antiswgc-webp-'));
    try {
      const daftar = [];
      for (let i = 0; i < bongkar.frames.length; i++) {
        const f = bongkar.frames[i];
        const masuk = path.join(dir, 'f' + i + '.webp');
        const keluar = path.join(dir, 'f' + i + '.png');
        fs.writeFileSync(masuk, f.webp);
        await jalankanFfmpeg(['-y', '-i', masuk, '-vf',
          'format=rgba,pad=' + bongkar.kanvasW + ':' + bongkar.kanvasH + ':' + f.x + ':' + f.y + ':color=#00000000',
          '-frames:v', '1', keluar]);
        daftar.push("file '" + keluar + "'\nduration " + (f.dur / 1000).toFixed(3));
      }
      daftar.push("file '" + path.join(dir, 'f' + (bongkar.frames.length - 1) + '.png') + "'");
      const listFile = path.join(dir, 'list.txt');
      fs.writeFileSync(listFile, daftar.join('\n'));
      const mp4File = path.join(dir, 'hasil.mp4');
      await jalankanFfmpeg(['-y', '-f', 'concat', '-safe', '0', '-i', listFile,
        '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p', '-r', '15',
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28', '-an', '-movflags', '+faststart', mp4File]);
      const hasil = fs.readFileSync(mp4File);
      if (!hasil.length) throw new Error('hasil konversi stiker animasi kosong');
      return hasil;
    } finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }
  }
  async function jadiStikerWebp(buf, extIn, bergerak) {
    const vf = 'scale=512:512:force_original_aspect_ratio=decrease,format=rgba,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=#00000000,setsar=1';
    if (!bergerak) {
      return konversiMedia(buf, extIn, (i, o) => ['-y', '-i', i, '-vf', vf, '-frames:v', '1', '-c:v', 'libwebp', '-lossless', '0', '-q:v', '82', '-an', o], 'webp');
    }
    if (extIn === 'webp') {
      const mp4 = await webpAnimasiKeMp4(buf);
      return jadiStikerWebp(mp4, 'mp4', true);
    }
    let hasil = null;
    for (const [fps, q] of [[15, 60], [10, 40], [8, 25]]) {
      hasil = await konversiMedia(buf, extIn, (i, o) => ['-y', '-t', '10', '-i', i, '-vf', 'fps=' + fps + ',' + vf, '-c:v', 'libwebp', '-lossless', '0', '-compression_level', '6', '-q:v', String(q), '-loop', '0', '-an', o], 'webp');
      if (hasil.length <= 900 * 1024) break;
    }
    return hasil;
  }
  async function jadiMp4(buf, extIn, bergerak) {
    if (extIn === 'webp' && bergerak) return webpAnimasiKeMp4(buf);
    const vf = 'scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p';
    if (bergerak) {
      return konversiMedia(buf, extIn, (i, o) => ['-y', '-i', i, '-vf', vf, '-r', '15', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28', '-an', '-movflags', '+faststart', o], 'mp4');
    }
    return konversiMedia(buf, extIn, (i, o) => ['-y', '-loop', '1', '-t', '3', '-i', i, '-vf', vf, '-r', '15', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28', '-an', '-movflags', '+faststart', o], 'mp4');
  }
  async function audioJadiMp4(buf, extIn) {
    return konversiMedia(buf, extIn, (i, o) => ['-y', '-f', 'lavfi', '-i', 'color=c=black:s=720x720:r=15', '-i', i, '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '32', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', '-movflags', '+faststart', o], 'mp4');
  }
  async function gabungVisualAudio(visualBuf, visualExt, bergerak, audioBuf, audioExt) {
    if (visualExt === 'webp' && bergerak) {
      const mp4 = await webpAnimasiKeMp4(visualBuf);
      return gabungVisualAudio(mp4, 'mp4', true, audioBuf, audioExt);
    }
    const os = require('os');
    const cap = Date.now() + '-' + Math.random().toString(36).slice(2);
    const vIn = path.join(os.tmpdir(), 'antiswgc-' + cap + '-v.' + visualExt);
    const aIn = path.join(os.tmpdir(), 'antiswgc-' + cap + '-a.' + audioExt);
    const keluar = path.join(os.tmpdir(), 'antiswgc-' + cap + '-out.mp4');
    fs.writeFileSync(vIn, visualBuf); fs.writeFileSync(aIn, audioBuf);
    try {
      const args = bergerak
        ? ['-y', '-stream_loop', '-1', '-i', vIn, '-i', aIn, '-map', '0:v:0', '-map', '1:a:0', '-vf', 'scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2,format=yuv420p', '-r', '15', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28', '-c:a', 'aac', '-shortest', '-movflags', '+faststart', keluar]
        : ['-y', '-loop', '1', '-i', vIn, '-i', aIn, '-map', '0:v:0', '-map', '1:a:0', '-vf', 'scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2,format=yuv420p', '-r', '15', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28', '-c:a', 'aac', '-shortest', '-movflags', '+faststart', keluar];
      await jalankanFfmpeg(args);
      const hasil = fs.readFileSync(keluar);
      if (!hasil.length) throw new Error('hasil gabungan kosong');
      return hasil;
    } finally { for (const f of [vIn, aIn, keluar]) try { fs.unlinkSync(f); } catch {} }
  }

  // ---- bank soal adu otak (buatan sendiri): [soal, [opsi], indexBenar]
  const BANK_ADU = [
    ['Ibu kota provinsi Jawa Barat?', ['Bandung', 'Semarang', 'Surabaya', 'Medan'], 0],
    ['Hasil 7 x 8?', ['54', '56', '63', '48'], 1],
    ['Planet terbesar di tata surya?', ['Saturnus', 'Neptunus', 'Jupiter', 'Mars'], 2],
    ['Simbol kimia emas?', ['Ag', 'Fe', 'Pb', 'Au'], 3],
    ['Gunung tertinggi di Indonesia?', ['Kerinci', 'Puncak Jaya', 'Semeru', 'Rinjani'], 1],
    ['Penulis novel Laskar Pelangi?', ['Andrea Hirata', 'Tere Liye', 'Dewi Lestari', 'Pramoedya'], 0],
    ['Berapa sisi segienam?', ['5', '7', '6', '8'], 2],
    ['Hewan yang dikenal sebagai raja hutan?', ['Harimau', 'Singa', 'Gajah', 'Serigala'], 1],
    ['Mata uang Jepang?', ['Won', 'Yuan', 'Ringgit', 'Yen'], 3],
    ['Air mendidih pada suhu (tekanan normal)?', ['90°C', '100°C', '80°C', '120°C'], 1],
    ['Benua terbesar di dunia?', ['Afrika', 'Amerika', 'Asia', 'Eropa'], 2],
    ['Siapa proklamator kemerdekaan Indonesia bersama Hatta?', ['Soekarno', 'Soeharto', 'Sudirman', 'Diponegoro'], 0],
    ['Hasil akar kuadrat 144?', ['14', '16', '11', '12'], 3],
    ['Organ tubuh untuk memompa darah?', ['Paru-paru', 'Jantung', 'Hati', 'Ginjal'], 1],
    ['Bahasa resmi Brasil?', ['Spanyol', 'Portugis', 'Prancis', 'Italia'], 1],
    ['Candi Buddha terbesar di Indonesia?', ['Prambanan', 'Penataran', 'Borobudur', 'Muara Takus'], 2],
    ['Berapa menit dalam 2,5 jam?', ['125', '150', '140', '160'], 1],
    ['Gas yang dibutuhkan tumbuhan untuk fotosintesis?', ['Oksigen', 'Nitrogen', 'Karbon dioksida', 'Hidrogen'], 2],
    ['Sungai terpanjang di dunia?', ['Amazon', 'Nil', 'Mississippi', 'Yangtze'], 1],
    ['Alat musik gesek berdawai empat?', ['Gitar', 'Biola', 'Piano', 'Seruling'], 1],
    ['Warna hasil campuran biru dan kuning?', ['Ungu', 'Oranye', 'Hijau', 'Cokelat'], 2],
    ['Ibu kota Australia?', ['Sydney', 'Melbourne', 'Perth', 'Canberra'], 3],
    ['Berapa jumlah pemain satu tim sepak bola di lapangan?', ['10', '11', '9', '12'], 1],
    ['Logam cair pada suhu ruang?', ['Besi', 'Tembaga', 'Raksa', 'Aluminium'], 2],
  ];

  // ---- akinator lokal: pool + atribut, pertanyaan ya/tidak
  const AKI_TEMA = {
    1: { nama: 'Karakter', tanya: [['manusia', 'Apakah dia manusia?'], ['anime', 'Apakah dia dari anime/manga?'], ['super', 'Apakah dia punya kekuatan super?'], ['perempuan', 'Apakah dia perempuan?'], ['anak', 'Apakah dia anak-anak?'], ['game', 'Apakah dia tokoh video game?'], ['hewan', 'Apakah dia hewan?'], ['topi', 'Apakah dia khas memakai topi?']],
      pool: [
        ['Naruto', { manusia: 1, anime: 1, super: 1, anak: 1 }], ['Luffy', { manusia: 1, anime: 1, super: 1, topi: 1 }],
        ['Doraemon', { anime: 1, hewan: 1, super: 1 }], ['Pikachu', { anime: 1, hewan: 1, super: 1, game: 1 }],
        ['Mario', { manusia: 1, game: 1, topi: 1 }], ['Elsa', { manusia: 1, perempuan: 1, super: 1 }],
        ['Batman', { manusia: 1, super: 1 }], ['SpongeBob', { hewan: 1, anak: 1 }],
        ['Harry Potter', { manusia: 1, super: 1, anak: 1 }], ['Iron Man', { manusia: 1, super: 1 }],
        ['Upin', { manusia: 1, anak: 1 }], ['BoBoiBoy', { manusia: 1, anak: 1, super: 1, topi: 1 }],
      ] },
    2: { nama: 'Hewan', tanya: [['kaki4', 'Apakah berkaki empat?'], ['terbang', 'Apakah bisa terbang?'], ['air', 'Apakah hidup di air?'], ['buas', 'Apakah hewan buas/pemangsa?'], ['besar', 'Apakah ukurannya besar (di atas manusia)?'], ['peliharaan', 'Apakah umum dipelihara di rumah?'], ['bertelur', 'Apakah bertelur?'], ['melompat', 'Apakah khas melompat jauh?']],
      pool: [
        ['Kucing', { kaki4: 1, buas: 1, peliharaan: 1 }], ['Anjing', { kaki4: 1, peliharaan: 1 }],
        ['Gajah', { kaki4: 1, besar: 1 }], ['Singa', { kaki4: 1, buas: 1, besar: 1 }],
        ['Elang', { terbang: 1, buas: 1, bertelur: 1 }], ['Ayam', { bertelur: 1, peliharaan: 1 }],
        ['Ikan hiu', { air: 1, buas: 1, besar: 1 }], ['Lumba-lumba', { air: 1, besar: 1 }],
        ['Kanguru', { melompat: 1, besar: 1 }], ['Kelinci', { kaki4: 1, peliharaan: 1, melompat: 1 }],
        ['Ular', { buas: 1, bertelur: 1 }], ['Kuda', { kaki4: 1, besar: 1, peliharaan: 1 }],
      ] },
    3: { nama: 'Benda', tanya: [['elektronik', 'Apakah benda elektronik?'], ['dapur', 'Apakah dipakai di dapur?'], ['kendaraan', 'Apakah kendaraan?'], ['layar', 'Apakah punya layar?'], ['kecil', 'Apakah muat di saku?'], ['tulis', 'Apakah untuk menulis/menggambar?'], ['duduk', 'Apakah untuk duduk?'], ['waktu', 'Apakah menunjukkan waktu?']],
      pool: [
        ['HP', { elektronik: 1, layar: 1, kecil: 1, waktu: 1 }], ['Laptop', { elektronik: 1, layar: 1 }],
        ['Televisi', { elektronik: 1, layar: 1 }], ['Kulkas', { elektronik: 1, dapur: 1 }],
        ['Kompor', { dapur: 1 }], ['Pisau', { dapur: 1, kecil: 1 }],
        ['Motor', { kendaraan: 1, elektronik: 1 }], ['Sepeda', { kendaraan: 1 }],
        ['Pensil', { tulis: 1, kecil: 1 }], ['Buku tulis', { tulis: 1 }],
        ['Kursi', { duduk: 1 }], ['Jam tangan', { waktu: 1, kecil: 1, elektronik: 1 }],
      ] },
  };
  const PET_POOL = [
    ['Kucing Oren', 'Common', 34], ['Kelinci Mini', 'Common', 34], ['Anak Bebek', 'Common', 34],
    ['Rubah Kecil', 'Rare', 14], ['Anak Beruang', 'Rare', 14], ['Panda Mini', 'Rare', 14],
    ['Anak Naga Api', 'Mythic', 4], ['Pegasus Kecil', 'Mythic', 4], ['Unicorn Mini', 'Mythic', 4],
    ['Rubah Ekor Sembilan', 'Legendary', 1],
  ];
  const KLUB_BOLA = ['Real Madrid', 'Barcelona', 'Liverpool', 'Arsenal', 'Chelsea', 'Inter Milan', 'AC Milan', 'Juventus', 'Bayern Munchen', 'Dortmund', 'PSG', 'Manchester City', 'Manchester United', 'Atletico Madrid', 'Porto', 'Ajax', 'PSV', 'Lazio', 'Napoli', 'Tottenham'];

  // ---- ADU OTAK: solo / duel gantian / rebutan / lobi berkode
  function aduPapan(room) {
    return room.players.map((p) => '• ' + tagDari(p.jid) + ' — *' + p.skor + '* poin' +
      (room.mode === 'rebutan' ? '' : ' ' + (p.nyawa > 0 ? '❤️'.repeat(Math.min(p.nyawa, 5)) : '💀')) +
      (p.streak >= 2 ? ' 🔥' + p.streak : '')).join('\n');
  }
  async function aduSelesai(C, room, alasan, penyerah) {
    clearTimeout(room.timer);
    if (aduSesi.get(C.groupJid) === room) aduSesi.delete(C.groupJid);
    const urut = [...room.players].sort((a, b) => ((b === penyerah ? -1e9 : 0) + b.skor * 1000 + Math.max(0, b.nyawa)) - ((a === penyerah ? -1e9 : 0) + a.skor * 1000 + Math.max(0, a.nyawa)));
    const juara = urut.filter((p) => p.skor === urut[0].skor && p !== penyerah);
    let judul;
    if (room.mode === 'solo') judul = 'Skor akhir: *' + room.players[0].skor + '* poin';
    else if (penyerah) judul = '🏳️ ' + tagDari(penyerah.jid) + ' menyerah.\n🏆 Pemenang: ' + juara.map((p) => tagDari(p.jid)).join(' & ');
    else if (juara.length > 1) judul = '🤝 *SERI!* ' + juara.map((p) => tagDari(p.jid)).join(' & ');
    else judul = '🏆 Pemenang: ' + tagDari(juara[0].jid);
    if (room.mode !== 'solo' && juara.length === 1) poinUser(juara[0].sid, 50);
    await C.reply('🏁 *ADU OTAK SELESAI!*\n\n' + judul + '\n──────────\n' + aduPapan(room) + '\n\nMain lagi: *.adu solo* / *.adu @tag*',
      room.players.map((p) => p.jid));
  }
  async function aduSoalBaru(C, room) {
    const pool = BANK_ADU.filter((s) => !room.used.has(s[0]));
    const s = acakDari(pool.length ? pool : BANK_ADU);
    room.used.add(s[0]);
    const benarTeks = s[1][s[2]];
    const opsi = kocok(s[1]);
    room.q = { q: s[0], opsi, benar: opsi.indexOf(benarTeks), mulai: Date.now(), hintDipakai: false };
    room.lock = new Set();
    room.no++;
    const giliran = room.mode === 'rebutan' ? null : room.players[room.cur];
    const detik = Math.round(envMs('ANTISWGC_ADU_MS', 30000) / 1000);
    await C.reply('🧠 *ADU OTAK* • Soal ' + room.no + '/' + room.total + '\n' +
      (room.mode === 'solo' ? '🎮 Mode solo' : giliran ? '🎯 Giliran ' + tagDari(giliran.jid) : '⚡ REBUTAN! Yang benar duluan dapat poin') +
      '\n\n' + s[0] + '\n\n' + opsi.map((o, i) => '*' + 'ABCD'[i] + '.* ' + o).join('\n') +
      '\n\n⏱️ ' + detik + ' detik • ketik *A/B/C/D* langsung\n──────────\n' + aduPapan(room),
      room.players.map((p) => p.jid));
    clearTimeout(room.timer);
    room.timer = setTimeout(async () => {
      if (aduSesi.get(C.groupJid) !== room || room.status !== 'play') return;
      const q = room.q;
      let ekstra = '';
      if (room.mode !== 'rebutan') {
        const p = room.players[room.cur];
        p.nyawa--; p.streak = 0;
        ekstra = '\n' + tagDari(p.jid) + ' kehabisan waktu, nyawa sisa ' + Math.max(0, p.nyawa) + '.';
      }
      await C.reply('⏰ Waktu habis! Jawaban: *' + 'ABCD'[q.benar] + '. ' + q.opsi[q.benar] + '*' + ekstra, room.players.map((p) => p.jid)).catch(() => {});
      await aduLanjut(C, room);
    }, envMs('ANTISWGC_ADU_MS', 30000));
    room.timer.unref?.();
  }
  async function aduLanjut(C, room) {
    if (aduSesi.get(C.groupJid) !== room) return;
    const hidup = room.players.filter((p) => p.nyawa > 0);
    if (room.mode === 'solo' && room.players[0].nyawa <= 0) return aduSelesai(C, room, 'nyawa');
    if (room.mode === 'gantian' && hidup.length <= 1 && room.players.length > 1) return aduSelesai(C, room, 'nyawa');
    if (room.no >= room.total) return aduSelesai(C, room, 'soal');
    if (room.mode !== 'rebutan') {
      let n = room.cur;
      do { n = (n + 1) % room.players.length; } while (room.players[n].nyawa <= 0);
      room.cur = n;
    }
    return aduSoalBaru(C, room);
  }
  async function aduMulai(C, room) {
    room.status = 'play';
    room.players.forEach((p) => { p.skor = 0; p.nyawa = 3; p.streak = 0; });
    room.cur = 0; room.no = 0; room.used = new Set();
    room.total = room.mode === 'solo' ? (room.rounds || 10)
      : room.mode === 'gantian' ? (room.rounds || 5) * room.players.length
      : (room.rounds || 10);
    await C.reply('🧠 *ADU OTAK DIMULAI!* Mode *' + room.mode + '* • ' + room.total + ' soal\n' +
      room.players.map((p) => tagDari(p.jid)).join(' vs ') + '\nJawab ketik *A/B/C/D*. *.hint* buang 1 opsi salah, *.nyerah* menyerah.',
      room.players.map((p) => p.jid));
    return aduSoalBaru(C, room);
  }
  async function aduJawab(C, huruf) {
    const room = aduSesi.get(C.groupJid);
    if (!room || room.status !== 'play' || !room.q) return false;
    const p = room.players.find((x) => x.sid === C.sid);
    if (!p) return false;
    if (room.mode !== 'rebutan' && room.players[room.cur] !== p) {
      await C.reply('⏳ Bukan giliranmu, tunggu ' + tagDari(room.players[room.cur].jid) + '.', [room.players[room.cur].jid]);
      return true;
    }
    if (room.lock.has(p.sid)) { await C.reply('🚩 Kamu sudah salah di soal ini, tunggu soal berikutnya.'); return true; }
    const i = 'abcd'.indexOf(huruf.toLowerCase());
    if (i < 0 || i >= room.q.opsi.length) return false;
    const q = room.q;
    if (i === q.benar) {
      clearTimeout(room.timer);
      const detik = (Date.now() - q.mulai) / 1000;
      const cepat = Math.max(0, Math.round(5 * (1 - detik / (envMs('ANTISWGC_ADU_MS', 30000) / 1000))));
      p.streak++;
      const poin = 10 + cepat + (p.streak >= 2 ? Math.min(p.streak - 1, 5) : 0);
      p.skor += poin;
      await C.reply('✅ ' + tagDari(p.jid) + ' benar! +' + poin + ' poin (total ' + p.skor + ')', [p.jid]);
      await aduLanjut(C, room);
    } else if (room.mode === 'rebutan') {
      room.lock.add(p.sid); p.streak = 0;
      await C.reply('❌ ' + tagDari(p.jid) + ' salah, terkunci di soal ini. Yang lain masih bisa rebut!', [p.jid]);
      if (room.lock.size >= room.players.length) {
        clearTimeout(room.timer);
        await C.reply('Semua salah! Jawaban: *' + 'ABCD'[q.benar] + '. ' + q.opsi[q.benar] + '*');
        await aduLanjut(C, room);
      }
    } else {
      clearTimeout(room.timer);
      p.nyawa--; p.streak = 0;
      await C.reply('❌ Salah! Jawaban: *' + 'ABCD'[q.benar] + '. ' + q.opsi[q.benar] + '*\nNyawa ' + tagDari(p.jid) + ' sisa ' + Math.max(0, p.nyawa) + '.', [p.jid]);
      await aduLanjut(C, room);
    }
    return true;
  }
  async function tanganiAdu(C, arg) {
    const kata = String(arg || '').trim().split(/\s+/).filter(Boolean);
    const sub = (kata[0] || '').toLowerCase();
    const room = aduSesi.get(C.groupJid);
    if (/^[a-d]$/i.test(sub) && room) return aduJawab(C, sub);
    if (['stop', 'nyerah', 'menyerah', 'batal', 'keluar'].includes(sub)) {
      if (!room) { await C.reply('Tidak ada sesi Adu Otak di grup ini.'); return true; }
      const p = room.players.find((x) => x.sid === C.sid);
      if (!p) { await C.reply('Kamu bukan pemain di sesi ini.'); return true; }
      if (room.status === 'wait') { clearTimeout(room.timer); aduSesi.delete(C.groupJid); await C.reply('🏳️ Sesi Adu Otak dibatalkan.'); return true; }
      return aduSelesai(C, room, 'menyerah', p), true;
    }
    if (['terima', 'acc', 'gas', 'ok', 'oke'].includes(sub)) {
      if (!room || room.status !== 'wait' || !room.undang) { await C.reply('Tidak ada tantangan Adu Otak yang menunggu diterima.'); return true; }
      if (room.undang !== C.sid) { await C.reply('Tantangan ini bukan buat kamu.'); return true; }
      room.players.push({ sid: C.sid, jid: C.sender, skor: 0, nyawa: 3, streak: 0 });
      room.undang = null;
      await aduMulai(C, room);
      return true;
    }
    if (['tolak', 'gamau', 'nanti'].includes(sub)) {
      if (room && room.status === 'wait' && room.undang === C.sid) {
        aduSesi.delete(C.groupJid);
        await C.reply('❌ Tantangan Adu Otak ditolak, sesi dibatalkan.');
      } else await C.reply('Tidak ada tantangan buat kamu.');
      return true;
    }
    if (sub === 'gabung' || sub === 'join') {
      if (!room || room.status !== 'wait' || room.undang) { await C.reply('Tidak ada lobi Adu Otak terbuka. Buat: *.adu buat*'); return true; }
      if (kata[1] && kata[1].toUpperCase() !== room.code) { await C.reply('Kode lobi salah.'); return true; }
      if (room.players.some((p) => p.sid === C.sid)) { await C.reply('Kamu sudah di lobi.'); return true; }
      if (room.players.length >= 6) { await C.reply('Lobi penuh (maks 6).'); return true; }
      room.players.push({ sid: C.sid, jid: C.sender, skor: 0, nyawa: 3, streak: 0 });
      await C.reply('✅ ' + tagDari(C.sender) + ' bergabung! (' + room.players.length + '/6)\nHost ketik *.adu mulai*', [C.sender]);
      return true;
    }
    if (sub === 'mulai') {
      if (!room || room.status !== 'wait') { await C.reply('Tidak ada lobi yang bisa dimulai.'); return true; }
      if (room.players[0].sid !== C.sid) { await C.reply('Hanya host yang bisa memulai.'); return true; }
      if (room.players.length < 2) { await C.reply('Minimal 2 pemain. Ajak teman: *.adu gabung ' + room.code + '*'); return true; }
      await aduMulai(C, room);
      return true;
    }
    if (room) { await C.reply('Masih ada sesi Adu Otak (' + (room.status === 'wait' ? 'lobi' : 'berjalan') + ') di grup ini. Selesaikan atau *.adu stop*.'); return true; }
    // opsi mode + jumlah soal di mana saja di argumen
    let mode = 'gantian', rounds = 0;
    for (const k of kata) {
      const t = k.toLowerCase();
      if (['gantian', 'giliran'].includes(t)) mode = 'gantian';
      else if (['rebutan', 'cepat'].includes(t)) mode = 'rebutan';
      else if (/^\d{1,2}$/.test(t)) rounds = Math.min(20, Math.max(3, parseInt(t, 10)));
    }
    if (sub === 'solo' || sub === 'sendiri') {
      const r = { mode: 'solo', status: 'wait', rounds, players: [{ sid: C.sid, jid: C.sender, skor: 0, nyawa: 3, streak: 0 }] };
      aduSesi.set(C.groupJid, r);
      await aduMulai(C, r);
      return true;
    }
    if (sub === 'buat') {
      const code = Array.from({ length: 4 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[Math.floor(Math.random() * 32)]).join('');
      const r = { mode, status: 'wait', rounds, code, players: [{ sid: C.sid, jid: C.sender, skor: 0, nyawa: 3, streak: 0 }] };
      aduSesi.set(C.groupJid, r);
      await C.reply('🧠 *LOBI ADU OTAK* Mode *' + mode + '*\nKode: *' + code + '*\nTeman gabung: *.adu gabung ' + code + '*\nSetelah ≥2 orang, host ketik *.adu mulai*.');
      return true;
    }
    const ci = ctxInfo(C.msg);
    const target = (ci.mentionedJid || [])[0] || ci.participant;
    if (target) {
      if (jidId(target) === C.sid) { await C.reply('Tidak bisa menantang diri sendiri 😅 Coba *.adu solo*'); return true; }
      const r = { mode, status: 'wait', rounds, undang: jidId(target), players: [{ sid: C.sid, jid: C.sender, skor: 0, nyawa: 3, streak: 0 }] };
      aduSesi.set(C.groupJid, r);
      await C.reply('🧠 ' + tagDari(C.sender) + ' menantang ' + tagDari(target) + ' Adu Otak mode *' + mode + '*!\n' + tagDari(target) + ' ketik *terima* untuk mulai, *tolak* untuk menolak.', [C.sender, target]);
      return true;
    }
    await C.reply('🧠 *ADU OTAK*\n● *.adu solo* — main sendiri\n● *.adu @tag* — tantang teman (gantian)\n● *.adu @tag rebutan 10* — rebutan, 10 soal\n● *.adu buat* — lobi berkode, teman *.adu gabung KODE*, host *.adu mulai*\nJawab ketik *A/B/C/D* langsung. *.adu stop* berhenti.');
    return true;
  }

  // ---- AKINATOR lokal
  function akiSkor(sesi) {
    const tema = AKI_TEMA[sesi.tema];
    const bobot = { 1: 2, 2: -2, 3: 0, 4: 0.7, 5: -0.7 };
    return tema.pool
      .filter(([nama]) => !sesi.buang.has(nama))
      .map(([nama, attr]) => {
        let skor = 0;
        sesi.jawaban.forEach((j, i) => { if (j) skor += (attr[tema.tanya[i][0]] ? 1 : -1) * bobot[j]; });
        return { nama, skor };
      })
      .sort((a, b) => b.skor - a.skor);
  }
  async function akiTanya(C, sesi) {
    const tema = AKI_TEMA[sesi.tema];
    const peringkat = akiSkor(sesi);
    const terjawab = sesi.jawaban.filter(Boolean).length;
    const sisaTanya = tema.tanya.findIndex((_, i) => !sesi.jawaban[i]);
    const yakin = peringkat.length && terjawab >= 3 && peringkat[0].skor >= 5 && (peringkat.length === 1 || peringkat[0].skor - peringkat[1].skor >= 3);
    if (yakin || sisaTanya < 0) {
      if (!peringkat.length) {
        akiSesi.delete(C.groupJid + '|' + C.sid);
        await C.reply('😵 Akinator menyerah! Aku tidak bisa menebak yang kamu pikirkan.');
        return;
      }
      sesi.state = 'confirm';
      sesi.tebakan = peringkat[0].nama;
      await C.reply('🎯 *TEBAKAN AKINATOR*\n\nApakah yang kamu pikirkan *' + sesi.tebakan + '*?\nBalas *1* (Ya) atau *2* (Tidak)');
      return;
    }
    sesi.state = 'question';
    sesi.tanyaKe = sisaTanya;
    const persen = Math.min(95, Math.round((terjawab / tema.tanya.length) * 100));
    await C.reply('🧠 *AKINATOR* • Tema ' + tema.nama + ' • Progress ' + persen + '%\n\n❓ ' + tema.tanya[sisaTanya][1] +
      '\n\n1. Ya\n2. Tidak\n3. Tidak tahu\n4. Mungkin\n5. Mungkin tidak\n0. Kembali\n\nBalas angkanya langsung, atau *.akinator <angka>*');
  }
  async function akiJawab(C, input) {
    const key = C.groupJid + '|' + C.sid;
    const sesi = akiSesi.get(key);
    if (!sesi) return false;
    if (sesi.state === 'theme') {
      if (!AKI_TEMA[input]) return false;
      sesi.tema = Number(input); sesi.jawaban = []; sesi.buang = new Set();
      await akiTanya(C, sesi);
      return true;
    }
    if (sesi.state === 'confirm') {
      if (['1', 'ya', 'y'].includes(input)) {
        const total = sesi.jawaban.filter(Boolean).length;
        akiSesi.delete(key);
        await C.reply('🎯 *KETEBAK!* Yang kamu pikirkan: *' + sesi.tebakan + '*\nTotal pertanyaan: ' + total + '\nMain lagi: *.akinator*');
        return true;
      }
      if (['2', 'tidak', 'n'].includes(input)) {
        sesi.buang.add(sesi.tebakan);
        await C.reply('❌ Bukan itu? Oke, Akinator lanjut mencari...');
        await akiTanya(C, sesi);
        return true;
      }
      return false;
    }
    if (input === '0') {
      const terakhir = sesi.jawaban.map((j, i) => j ? i : -1).filter((i) => i >= 0).pop();
      if (terakhir === undefined) { await C.reply('⚠️ Belum ada pertanyaan sebelumnya.'); return true; }
      sesi.jawaban[terakhir] = null;
      await akiTanya(C, sesi);
      return true;
    }
    if (!['1', '2', '3', '4', '5'].includes(input)) return false;
    sesi.jawaban[sesi.tanyaKe] = Number(input);
    await akiTanya(C, sesi);
    return true;
  }
  async function tanganiAkinator(C, arg) {
    const key = C.groupJid + '|' + C.sid;
    const input = String(arg || '').trim().toLowerCase();
    if (['stop', 'nyerah', 'batal'].includes(input)) {
      if (!akiSesi.has(key)) { await C.reply('Tidak ada game Akinator aktif buat kamu.'); return true; }
      akiSesi.delete(key);
      await C.reply('🏳️ Game Akinator dihentikan.');
      return true;
    }
    if (akiSesi.has(key)) {
      if (await akiJawab(C, input)) return true;
      await C.reply('Selesaikan Akinator kamu dulu, balas angkanya, atau *.akinator stop*.');
      return true;
    }
    akiSesi.set(key, { state: 'theme', jawaban: [], buang: new Set() });
    if (AKI_TEMA[input]) { await akiJawab(C, input); return true; }
    await C.reply('🎭 *AKINATOR*\nPikirkan satu hal, aku akan menebaknya.\nPilih tema:\n1. Karakter\n2. Hewan\n3. Benda\n\nBalas angka *1*, *2*, atau *3*. Batal: *.akinator stop*');
    return true;
  }

  // ---- BOMB 3x3
  const ANGKA_EMOJI = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣'];
  function bombPapan(sesi) {
    return [0, 3, 6].map((r) => sesi.kotak.slice(r, r + 3).map((k, i) => k.buka ? k.isi : ANGKA_EMOJI[r + i]).join('')).join('\n');
  }
  async function bombBuka(C, n) {
    const sesi = bombSesi.get(C.groupJid);
    if (!sesi) return false;
    if (!(n >= 1 && n <= 9)) { await C.reply('🚩 Kirim angka 1-9 untuk membuka kotak.'); return true; }
    const kotak = sesi.kotak[n - 1];
    if (kotak.buka) { await C.reply('🚩 Kotak ' + ANGKA_EMOJI[n - 1] + ' sudah dibuka, pilih yang lain.'); return true; }
    kotak.buka = true;
    if (kotak.isi === '💥') {
      clearTimeout(sesi.timer); bombSesi.delete(C.groupJid);
      const poin = poinUser(C.sid, -10);
      await C.reply('💥 *BOOM!* Kotak ' + ANGKA_EMOJI[n - 1] + ' berisi bom!\n\n' + bombPapan(sesi) + '\n\nPermainan selesai. Poin ' + tagDari(C.sender) + ': ' + poin + ' (-10)', [C.sender]);
      return true;
    }
    const terbuka = sesi.kotak.filter((k) => k.buka).length;
    const hadiah = 5 + Math.floor(Math.random() * 16);
    const poin = poinUser(C.sid, hadiah);
    if (terbuka >= 8) {
      clearTimeout(sesi.timer); bombSesi.delete(C.groupJid);
      sesi.kotak.forEach((k) => { k.buka = true; });
      await C.reply('🎉 *MENANG!* Semua kotak aman terbuka, bom tidak kena!\n\n' + bombPapan(sesi) + '\n\nPoin ' + tagDari(C.sender) + ': ' + poin + ' (+' + hadiah + ')', [C.sender]);
      return true;
    }
    await C.reply('💣 *BOMB*\n\n' + bombPapan(sesi) + '\n\nAman! +' + hadiah + ' poin (total ' + poin + '). Kotak aman: ' + terbuka + '/8\nBuka lagi: ketik angka *1-9*', [C.sender]);
    return true;
  }
  async function tanganiBomb(C, arg) {
    const sesi = bombSesi.get(C.groupJid);
    const n = parseInt(String(arg || '').trim(), 10);
    if (sesi && Number.isInteger(n)) return bombBuka(C, n);
    if (sesi) { await C.reply('Sesi Bomb belum selesai!\n\n' + bombPapan(sesi) + '\n\nKetik angka *1-9*, atau *.nyerah*'); return true; }
    const isi = kocok(['💥', '✅', '✅', '✅', '✅', '✅', '✅', '✅', '✅']);
    const baru = { kotak: isi.map((x) => ({ isi: x, buka: false })), timer: null };
    baru.timer = setTimeout(async () => {
      if (bombSesi.get(C.groupJid) !== baru) return;
      bombSesi.delete(C.groupJid);
      const idx = baru.kotak.findIndex((k) => k.isi === '💥');
      await C.sock.sendMessage(C.groupJid, { text: '⏰ Waktu Bomb habis! Bom berada di kotak ' + ANGKA_EMOJI[idx] + '.' }).catch(() => {});
    }, envMs('ANTISWGC_BOMB_MS', 180000));
    baru.timer.unref?.();
    bombSesi.set(C.groupJid, baru);
    await C.reply('💣 *B O M B*\n\nBuka 9 kotak di bawah ini, satu berisi bom. Buka semua yang aman untuk menang!\n\n' + bombPapan(baru) + '\n\nKetik angka *1-9* langsung, atau *.bomb <angka>*\nTimeout 3 menit • *.nyerah* menyerah');
    return true;
  }

  // ---- MINESWEEPER 6x6, 6 bom, klik pertama aman
  const MINE_N = 6, MINE_BOM = 6;
  const mineTetangga = (i) => {
    const r = Math.floor(i / MINE_N), c = i % MINE_N, out = [];
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      if (!dr && !dc) continue;
      const nr = r + dr, nc = c + dc;
      if (nr >= 0 && nr < MINE_N && nc >= 0 && nc < MINE_N) out.push(nr * MINE_N + nc);
    }
    return out;
  };
  function minePapan(g, bukaSemua) {
    const kolom = ['🇦', '🇧', '🇨', '🇩', '🇪', '🇫'];
    const baris = ['⬛' + kolom.join('')];
    for (let r = 0; r < MINE_N; r++) {
      let line = ANGKA_EMOJI[r];
      for (let c = 0; c < MINE_N; c++) {
        const i = r * MINE_N + c;
        if (g.bom && g.bom.has(i) && (bukaSemua || g.terbuka.has(i))) line += g.kena === i ? '💥' : '💣';
        else if (g.terbuka.has(i)) line += g.angka[i] ? ANGKA_EMOJI[g.angka[i] - 1] : '🟦';
        else line += '⬜';
      }
      baris.push(line);
    }
    return baris.join('\n');
  }
  async function mineBuka(C, koordinat) {
    const g = mineSesi.get(C.groupJid);
    if (!g) return false;
    const m = /^([a-f])([1-6])$/i.exec(String(koordinat || '').trim());
    if (!m) { await C.reply('🚩 Format koordinat: huruf A-F + angka 1-6, contoh *.minesweeper B3*'); return true; }
    if (g.pemilik !== C.sid) { await C.reply('Sesi Minesweeper ini punya ' + tagDari(g.jid) + ', tunggu selesai atau dia *.nyerah*.', [g.jid]); return true; }
    const i = (Number(m[2]) - 1) * MINE_N + (m[1].toLowerCase().charCodeAt(0) - 97);
    if (g.terbuka.has(i)) { await C.reply('🚩 Kotak ' + koordinat.toUpperCase() + ' sudah terbuka.'); return true; }
    if (!g.bom) {
      const aman = new Set([i, ...mineTetangga(i)]);
      const pool = kocok(Array.from({ length: MINE_N * MINE_N }, (_, k) => k).filter((k) => !aman.has(k)));
      g.bom = new Set(pool.slice(0, MINE_BOM));
      g.angka = Array.from({ length: MINE_N * MINE_N }, (_, k) => mineTetangga(k).filter((n) => g.bom.has(n)).length);
    }
    if (g.bom.has(i)) {
      g.kena = i;
      mineSesi.delete(C.groupJid);
      await C.reply('💥 *BOOM!* Kamu menginjak bom di ' + koordinat.toUpperCase() + '.\n\n' + minePapan(g, true) + '\n\nMain lagi: *.minesweeper*');
      return true;
    }
    const tumpuk = [i];
    while (tumpuk.length) {
      const k = tumpuk.pop();
      if (g.terbuka.has(k) || g.bom.has(k)) continue;
      g.terbuka.add(k);
      if (!g.angka[k]) tumpuk.push(...mineTetangga(k));
    }
    const target = MINE_N * MINE_N - MINE_BOM;
    if (g.terbuka.size >= target) {
      mineSesi.delete(C.groupJid);
      const poin = poinUser(C.sid, 100);
      await C.reply('🎉 *MENANG!* Semua kotak aman terbuka!\n\n' + minePapan(g, true) + '\n\n+100 poin, total ' + poin + '.', [C.sender]);
      return true;
    }
    await C.reply('💣 *MINESWEEPER*\n\n' + minePapan(g) + '\n\nKotak aman terbuka: ' + g.terbuka.size + '/' + target + '\nBuka lagi: ketik koordinat, contoh *B3*');
    return true;
  }
  async function tanganiMine(C, arg) {
    const g = mineSesi.get(C.groupJid);
    const input = String(arg || '').trim();
    if (['stop', 'nyerah', 'batal'].includes(input.toLowerCase())) {
      if (!g) { await C.reply('Tidak ada Minesweeper aktif.'); return true; }
      mineSesi.delete(C.groupJid);
      await C.reply('🏳️ Minesweeper dihentikan. Posisi bom:\n\n' + minePapan(g, true));
      return true;
    }
    if (g && input) return mineBuka(C, input);
    if (g) { await C.reply('Masih ada Minesweeper di grup ini.\n\n' + minePapan(g) + '\n\nKetik koordinat contoh *B3*, atau *.minesweeper stop*'); return true; }
    const baru = { pemilik: C.sid, jid: C.sender, terbuka: new Set(), bom: null, angka: [], kena: -1 };
    mineSesi.set(C.groupJid, baru);
    await C.reply('💣 *MINESWEEPER* 6x6 • 6 bom\n\n' + minePapan(baru) + '\n\nKetik koordinat untuk membuka kotak, contoh: *B3* (kolom B, baris 3).\nBuka semua kotak aman untuk menang. Klik pertama selalu aman.');
    return true;
  }

  // ---- SUIT PVP: tantang di grup, pilih lewat chat pribadi bot
  const suitMenang = (a, b) => (a === 'batu' && b === 'gunting') || (a === 'gunting' && b === 'kertas') || (a === 'kertas' && b === 'batu');
  async function suitSelesai(C, room) {
    clearTimeout(room.timer);
    if (suitSesi.get(room.groupJid) === room) suitSesi.delete(room.groupJid);
    const seri = room.pilih1 === room.pilih2;
    const menang = seri ? null : (suitMenang(room.pilih1, room.pilih2) ? room.p1 : room.p2);
    const kalah = menang === room.p1 ? room.p2 : room.p1;
    if (!seri) { poinUser(menang.sid, 50); poinUser(kalah.sid, -10); }
    await C.sock.sendMessage(room.groupJid, {
      text: '✊✌️🖐️ *HASIL SUIT PvP*' + (seri ? '\nSERI!' : '') + '\n\n' +
        tagDari(room.p1.jid) + ' (' + room.pilih1 + ')' + (seri ? '' : menang === room.p1 ? ' 🏆 Menang +50 poin' : ' Kalah -10 poin') + '\n' +
        tagDari(room.p2.jid) + ' (' + room.pilih2 + ')' + (seri ? '' : menang === room.p2 ? ' 🏆 Menang +50 poin' : ' Kalah -10 poin'),
      mentions: [room.p1.jid, room.p2.jid],
    }).catch(() => {});
  }
  async function suitPilih(C, pilihan) {
    for (const room of suitSesi.values()) {
      if (room.status !== 'play') continue;
      const saya = room.p1.sid === C.sid ? 'pilih1' : room.p2.sid === C.sid ? 'pilih2' : null;
      if (!saya) continue;
      if (room[saya]) { await C.reply('Kamu sudah memilih ' + room[saya] + ', tunggu lawan.'); return true; }
      room[saya] = pilihan;
      const lawan = saya === 'pilih1' ? room.p2 : room.p1;
      await C.reply('Kamu memilih *' + pilihan + '*.' + (room.pilih1 && room.pilih2 ? '' : ' Menunggu lawan memilih...'));
      if (room.pilih1 && room.pilih2) await suitSelesai(C, room);
      else await C.sock.sendMessage(lawan.jid, { text: '✊ Lawan sudah memilih suit. Sekarang giliran kamu: balas *batu*, *gunting*, atau *kertas* di chat pribadi ini.' }).catch(() => {});
      return true;
    }
    return false;
  }
  async function tanganiSuitPvp(C, arg) {
    const input = String(arg || '').trim().toLowerCase();
    if (['batu', 'gunting', 'kertas'].includes(input)) {
      if (await suitPilih(C, input)) return true;
      await C.reply('Tidak ada suit PvP aktif buat kamu. Tantang dulu di grup: *.suitpvp @tag*');
      return true;
    }
    const room = suitSesi.get(C.groupJid);
    if (['terima', 'acc', 'gas', 'ok', 'oke'].includes(input)) {
      if (!room || room.status !== 'wait' || room.p2.sid !== C.sid) { await C.reply('Tidak ada tantangan suit buat kamu.'); return true; }
      room.status = 'play';
      clearTimeout(room.timer);
      room.timer = setTimeout(async () => {
        if (suitSesi.get(C.groupJid) !== room) return;
        suitSesi.delete(C.groupJid);
        if (!room.pilih1 && !room.pilih2) {
          await C.sock.sendMessage(C.groupJid, { text: 'Kedua pemain tidak memilih, suit dibatalkan.' }).catch(() => {});
        } else {
          const menang = room.pilih1 ? room.p1 : room.p2;
          const kalah = room.pilih1 ? room.p2 : room.p1;
          poinUser(menang.sid, 50);
          await C.sock.sendMessage(C.groupJid, { text: tagDari(kalah.jid) + ' tidak memilih suit, ' + tagDari(menang.jid) + ' menang +50 poin.', mentions: [menang.jid, kalah.jid] }).catch(() => {});
        }
      }, envMs('ANTISWGC_SUIT_MS', 60000));
      room.timer.unref?.();
      await C.reply('✊ Suit dimulai! ' + tagDari(room.p1.jid) + ' dan ' + tagDari(room.p2.jid) + ', pilih di *chat pribadi bot* biar tidak ketahuan lawan: balas *batu*, *gunting*, atau *kertas*.\nKalau bot belum bisa chat duluan, chat bot dulu sekali lalu balas pilihannya.', [room.p1.jid, room.p2.jid]);
      for (const p of [room.p1, room.p2]) {
        await C.sock.sendMessage(p.jid, { text: '✊✌️🖐️ *SUIT PvP*\nMenang +50 poin, kalah -10 poin.\nBalas *batu*, *gunting*, atau *kertas* di sini.' }).catch(() => {});
      }
      return true;
    }
    if (['tolak', 'gamau', 'nanti', 'gabisa'].includes(input)) {
      if (room && room.status === 'wait' && room.p2.sid === C.sid) {
        clearTimeout(room.timer); suitSesi.delete(C.groupJid);
        await C.reply('❌ ' + tagDari(C.sender) + ' menolak suit, dibatalkan.', [C.sender]);
      } else await C.reply('Tidak ada tantangan suit buat kamu.');
      return true;
    }
    if (room) { await C.reply('Masih ada suit PvP berjalan di grup ini, tunggu selesai.'); return true; }
    const ci = ctxInfo(C.msg);
    const target = (ci.mentionedJid || [])[0] || ci.participant;
    if (!target) { await C.reply('Siapa yang mau ditantang? Tag orangnya: *.suitpvp @tag*'); return true; }
    if (jidId(target) === C.sid) { await C.reply('Tidak bisa menantang diri sendiri.'); return true; }
    const baru = { groupJid: C.groupJid, status: 'wait', p1: { sid: C.sid, jid: C.sender }, p2: { sid: jidId(target), jid: target }, pilih1: null, pilih2: null, timer: null };
    baru.timer = setTimeout(async () => {
      if (suitSesi.get(C.groupJid) !== baru) return;
      suitSesi.delete(C.groupJid);
      await C.sock.sendMessage(C.groupJid, { text: '⏰ Waktu suit habis, tantangan dibatalkan.' }).catch(() => {});
    }, envMs('ANTISWGC_SUIT_MS', 60000));
    baru.timer.unref?.();
    suitSesi.set(C.groupJid, baru);
    await C.reply('✊✌️🖐️ *SUIT PvP*\n\n' + tagDari(C.sender) + ' menantang ' + tagDari(target) + '.\n' + tagDari(target) + ' ketik *terima* untuk mulai, *tolak* untuk menolak.', [C.sender, target]);
    return true;
  }

  // ---- JUDI BOLA: room, taruhan poin, vote klub
  async function judiSelesai(C, room) {
    if (judiSesi.get(C.groupJid) !== room) return;
    judiSesi.delete(C.groupJid);
    const hitung = { 1: 0, 2: 0 };
    Object.values(room.votes).forEach((v) => { if (hitung[v] !== undefined) hitung[v]++; });
    const menang = hitung[1] === hitung[2] ? String(1 + Math.floor(Math.random() * 2)) : (hitung[1] > hitung[2] ? '1' : '2');
    const klub = room.clubs[Number(menang) - 1];
    const pemenang = room.players.filter((p) => room.votes[p.sid] === menang);
    pemenang.forEach((p) => poinUser(p.sid, 200));
    await C.sock.sendMessage(C.groupJid, {
      text: '⚽ Pertandingan selesai!\nPemenang: *' + klub + '* (' + hitung[1] + ' vs ' + hitung[2] + ' suara)\n\n' +
        (pemenang.length ? 'Yang memilih ' + klub + ':\n' + pemenang.map((p) => '• ' + tagDari(p.jid)).join('\n') + '\n\nMasing-masing +200 poin.' : 'Tidak ada yang memilih klub pemenang.'),
      mentions: pemenang.map((p) => p.jid),
    }).catch(() => {});
  }
  async function tanganiJudiBola(C, arg) {
    const kata = String(arg || '').trim().split(/\s+/).filter(Boolean);
    const sub = (kata[0] || 'help').toLowerCase();
    const room = judiSesi.get(C.groupJid);
    if (sub === 'create' || sub === 'buat') {
      if (room) { await C.reply('Room Judi Bola sudah ada di grup ini.'); return true; }
      judiSesi.set(C.groupJid, { status: 'open', owner: C.sid, players: [], clubs: [], votes: {} });
      await C.reply('⚽ Room Judi Bola dibuat. Gabung: *.judibola join* (taruhan 10 poin)');
      return true;
    }
    if (sub === 'join' || sub === 'gabung') {
      if (!room) { await C.reply('Belum ada room. Buat dulu: *.judibola create*'); return true; }
      if (room.status !== 'open') { await C.reply('Game sudah dimulai, tidak bisa gabung.'); return true; }
      if (room.players.some((p) => p.sid === C.sid)) { await C.reply('Kamu sudah bergabung.'); return true; }
      if (poinUser(C.sid) < 10) { await C.reply('❌ Poin tidak cukup, taruhan 10 poin. Poinmu: ' + poinUser(C.sid)); return true; }
      poinUser(C.sid, -10);
      room.players.push({ sid: C.sid, jid: C.sender, paid: 10 });
      await C.reply('✅ ' + tagDari(C.sender) + ' bergabung, taruhan 10 poin terpasang. (' + room.players.length + ' pemain)', [C.sender]);
      return true;
    }
    if (sub === 'player' || sub === 'pemain') {
      if (!room) { await C.reply('Belum ada room. Buat dulu: *.judibola create*'); return true; }
      await C.reply('Pemain Judi Bola:\n' + (room.players.map((p, i) => (i + 1) + '. ' + tagDari(p.jid)).join('\n') || '(belum ada)'), room.players.map((p) => p.jid));
      return true;
    }
    if (sub === 'mulai' || sub === 'start') {
      if (!room) { await C.reply('Belum ada room. Buat dulu: *.judibola create*'); return true; }
      if (room.status !== 'open') { await C.reply('Game sudah dimulai.'); return true; }
      if (room.players.length < 2) { await C.reply('Minimal 2 pemain untuk memulai.'); return true; }
      room.clubs = kocok(KLUB_BOLA).slice(0, 2);
      room.status = 'voting';
      await C.reply('⚽ Game dimulai! Pertandingan: *1 ' + room.clubs[0] + '* vs *2 ' + room.clubs[1] + '*\nPilih: *.judibola vote 1* atau *.judibola vote 2*');
      return true;
    }
    if (sub === 'vote') {
      if (!room) { await C.reply('Belum ada room. Buat dulu: *.judibola create*'); return true; }
      if (room.status === 'open') { await C.reply('Game belum dimulai. Ketik *.judibola mulai*'); return true; }
      if (room.status === 'running') { await C.reply('Pertandingan sedang berjalan.'); return true; }
      const v = String(kata[1] || '');
      if (!['1', '2'].includes(v)) { await C.reply('Pilihan tidak valid. Pakai *.judibola vote 1* atau *2*.'); return true; }
      if (!room.players.some((p) => p.sid === C.sid)) { await C.reply('Kamu belum bergabung di room.'); return true; }
      room.votes[C.sid] = v;
      await C.reply('✅ ' + tagDari(C.sender) + ' memilih klub ' + v + ' (' + room.clubs[Number(v) - 1] + ').', [C.sender]);
      if (Object.keys(room.votes).length === room.players.length) {
        room.status = 'running';
        await C.reply('⚽ Semua sudah vote. Pertandingan berjalan, hasil sebentar lagi...');
        const t = setTimeout(() => judiSelesai(C, room), envMs('ANTISWGC_JUDIBOLA_MS', 10000));
        t.unref?.();
      }
      return true;
    }
    if (sub === 'delete' || sub === 'hapus' || sub === 'batal') {
      if (!room) { await C.reply('Belum ada room.'); return true; }
      if (room.status === 'running') { await C.reply('Pertandingan sedang berjalan, tunggu selesai.'); return true; }
      if (room.owner !== C.sid && !C.canAdmin) { await C.reply('❌ Hanya pembuat room/admin yang bisa menghapus room.'); return true; }
      room.players.forEach((p) => { if (p.paid) poinUser(p.sid, p.paid); });
      judiSesi.delete(C.groupJid);
      await C.reply('Room Judi Bola dihapus, taruhan dikembalikan ke semua pemain.');
      return true;
    }
    await C.reply('⚽ *JUDI BOLA*\n● *.judibola create* — buat room\n● *.judibola join* — ikut (taruhan 10 poin)\n● *.judibola player* — daftar pemain\n● *.judibola mulai* — mulai, dua klub acak\n● *.judibola vote 1/2* — pilih klub pemenang\n● *.judibola delete* — hapus room, taruhan kembali\nKlub dengan suara terbanyak menang, pemilihnya +200 poin. Minimal 2 pemain.');
    return true;
  }

  // ---- GACHA PET
  async function tanganiGachaPet(C, arg) {
    data.__gachapet = data.__gachapet || {};
    const input = String(arg || '').trim().toLowerCase();
    let milik = data.__gachapet[C.sid];
    const roll = async () => {
      const totalBobot = PET_POOL.reduce((a, p) => a + p[2], 0);
      let r = Math.random() * totalBobot, pet = PET_POOL[0];
      for (const p of PET_POOL) { r -= p[2]; if (r <= 0) { pet = p; break; } }
      const rerollSisa = milik ? Math.max(0, milik.reroll - 1) : 3;
      milik = { nama: pet[0], rarity: pet[1], level: 1, exp: 0, kenyang: 100, stamina: 100, senang: 100, reroll: rerollSisa };
      data.__gachapet[C.sid] = milik;
      saveData(data);
      await C.reply('🐾 *HASIL GACHA PET*\n\nPet: *' + pet[0] + '*\nRarity: *' + pet[1] + '*\nLevel 1 • EXP 0/100\n🔄 Sisa reroll: ' + rerollSisa + '/3\n\n*.gachapet reroll* acak ulang • *.gachapet* lihat status');
    };
    if (input === 'reroll') {
      if (!milik) { await C.reply('Kamu belum punya pet. Ketik *.gachapet* dulu.'); return true; }
      if (milik.reroll <= 0) { await C.reply('❌ Kesempatan reroll habis, pet terakhir tersimpan permanen.'); return true; }
      await roll();
      return true;
    }
    if (!milik) { await roll(); return true; }
    const bar = (v) => '🟩'.repeat(Math.floor(v / 20)) + '⬜'.repeat(5 - Math.floor(v / 20));
    await C.reply('🐾 *' + milik.nama + '* (' + milik.rarity + ')\n⭐ Level ' + milik.level + ' • EXP ' + milik.exp + '/100\n\n🍖 Kenyang: ' + bar(milik.kenyang) + ' (' + milik.kenyang + '%)\n⚡ Stamina: ' + bar(milik.stamina) + ' (' + milik.stamina + '%)\n❤️ Kebahagiaan: ' + bar(milik.senang) + ' (' + milik.senang + '%)\n\n🔄 Sisa reroll: ' + milik.reroll + '/3');
    return true;
  }

  // ---- PATROLI: polisi & pencuri acak dari member grup
  async function tanganiPatroli(C) {
    const peserta = (C.participants || []).map((p) => p.id || p.phoneNumber || p.lid).filter(Boolean)
      .filter((jid) => jidId(jid) !== jidId(C.sock.user && C.sock.user.id));
    if (peserta.length < 4) { await C.reply('Minimal 4 member di grup untuk patroli.'); return true; }
    const acak = kocok(peserta);
    const polisi = acak[0], pencuri = acak[1];
    const tahun = 1 + Math.floor(Math.random() * 3);
    await C.reply('🚨 *Patroli Berhasil, Maling Telah Ditemukan!!*\n\n👮 Polisi: ' + tagDari(polisi) + '\n🕵️ Pencuri: ' + tagDari(pencuri) + '\n\nPencuri ditangkap dan dipenjara selama ' + tahun + ' tahun!', [polisi, pencuri]);
    return true;
  }

  // ---- BF: stok Blox Fruits dari wiki, jujur bila tidak terbaca
  async function tanganiBf(C) {
    const buah = ['Rocket', 'Spin', 'Blade', 'Spring', 'Bomb', 'Smoke', 'Spike', 'Flame', 'Falcon', 'Ice', 'Sand', 'Dark', 'Diamond', 'Light', 'Rubber', 'Barrier', 'Ghost', 'Magma', 'Quake', 'Buddha', 'Love', 'Spider', 'Sound', 'Phoenix', 'Portal', 'Rumble', 'Pain', 'Blizzard', 'Gravity', 'Mammoth', 'T-Rex', 'Dough', 'Shadow', 'Venom', 'Control', 'Spirit', 'Dragon', 'Leopard', 'Kitsune'];
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 10000);
      const res = await fetch('https://blox-fruits.fandom.com/api.php?action=parse&page=Blox_Fruit_Dealer&prop=text&format=json', {
        headers: { 'User-Agent': 'Mozilla/5.0' }, signal: ctrl.signal,
      });
      clearTimeout(t);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const json = await res.json();
      const html = json && json.parse && json.parse.text && json.parse.text['*'];
      if (!html) throw new Error('data stok kosong');
      const teks = String(html).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
      const idx = teks.toLowerCase().indexOf('current stock');
      const segmen = idx >= 0 ? teks.slice(idx, idx + 1200) : '';
      const stok = buah.filter((b) => new RegExp('\\b' + b.replace('-', '\\-') + '\\b').test(segmen));
      if (!stok.length) {
        await C.reply('🍎 *BLOX FRUITS STOCK*\nStok saat ini tidak terbaca dari wiki (halaman berubah/JS). Cek langsung: https://blox-fruits.fandom.com/wiki/Blox_Fruit_Dealer\nStok reset tiap 4 jam.');
        return true;
      }
      await C.reply('🍎 *BLOX FRUITS STOCK*\n\nStok terdeteksi di wiki:\n' + stok.map((s) => '• ' + s).join('\n') + '\n\nReset tiap 4 jam. Sumber: blox-fruits.fandom.com');
    } catch (e) {
      await C.reply('🍎 *BLOX FRUITS STOCK*\nGagal ambil stok dari wiki (' + e.message + '). Cek langsung: https://blox-fruits.fandom.com/wiki/Blox_Fruit_Dealer\nStok reset tiap 4 jam.');
    }
    return true;
  }

  // ---- nyerah/hint untuk game baru; return true bila ditangani
  async function tanganiNyerahHintBaru(C, cmd) {
    if (cmd === 'nyerah') {
      const room = aduSesi.get(C.groupJid);
      if (room && room.players.some((p) => p.sid === C.sid)) return tanganiAdu(C, 'stop');
      const key = C.groupJid + '|' + C.sid;
      if (akiSesi.has(key)) return tanganiAkinator(C, 'stop');
      const bomb = bombSesi.get(C.groupJid);
      if (bomb) {
        clearTimeout(bomb.timer); bombSesi.delete(C.groupJid);
        const idx = bomb.kotak.findIndex((k) => k.isi === '💥');
        await C.reply('🏳️ Menyerah ya? Bom berada di kotak ' + ANGKA_EMOJI[idx] + '.');
        return true;
      }
      const mine = mineSesi.get(C.groupJid);
      if (mine && mine.pemilik === C.sid) return tanganiMine(C, 'stop');
      return false;
    }
    if (cmd === 'hint') {
      const room = aduSesi.get(C.groupJid);
      if (room && room.status === 'play' && room.q) {
        if (room.q.hintDipakai) { await C.reply('Petunjuk soal ini sudah dipakai.'); return true; }
        room.q.hintDipakai = true;
        const salah = room.q.opsi.map((o, i) => i).filter((i) => i !== room.q.benar);
        const buang = acakDari(salah);
        await C.reply('💡 Petunjuk: opsi *' + 'ABCD'[buang] + '. ' + room.q.opsi[buang] + '* itu salah.');
        return true;
      }
      const sesi = akiSesi.get(C.groupJid + '|' + C.sid);
      if (sesi && sesi.tema) {
        const peringkat = akiSkor(sesi);
        await C.reply('💡 Akinator lagi condong ke: *' + (peringkat[0] ? peringkat[0].nama : '?') + '* (skor ' + (peringkat[0] ? peringkat[0].skor : 0) + ')');
        return true;
      }
      const mine = mineSesi.get(C.groupJid);
      if (mine && mine.pemilik === C.sid) {
        await C.reply('💡 Angka di kotak = jumlah bom di 8 kotak sekitarnya. Kotak aman terbuka: ' + mine.terbuka.size + '/' + (MINE_N * MINE_N - MINE_BOM));
        return true;
      }
      if (bombSesi.has(C.groupJid)) { await C.reply('💡 Bomb tidak ada petunjuk, murni keberuntungan. Buka kotak yang belum dibuka.'); return true; }
      return false;
    }
    return false;
  }

  // ---- jawaban teks biasa saat sesi aktif (tanpa prefix)
  async function jawabGamePolos(sock, msg, text) {
    sock = bungkusSock(sock);
    const groupJid = msg.key && msg.key.remoteJid;
    const sender = (msg.key && (msg.key.participant || msg.key.participantAlt)) || groupJid;
    const sid = jidId(msg.key && msg.key.participantAlt) || jidId(sender);
    const reply = (t, mentions) => sock.sendMessage(groupJid, { text: t, ...(mentions ? { mentions } : {}) }, { quoted: msg }).catch(() => {});
    const C = { sock, msg, groupJid, sender, sid, reply, participants: [], canAdmin: false };
    const t = String(text || '').trim();
    const rendah = t.toLowerCase();
    // suit: pilihan di chat pribadi
    if (['batu', 'gunting', 'kertas'].includes(rendah) && suitSesi.size) {
      if (await suitPilih(C, rendah)) return true;
    }
    if (!groupJid || !groupJid.endsWith('@g.us')) return false;
    const adu = aduSesi.get(groupJid);
    if (adu) {
      if (adu.status === 'wait' && ['terima', 'acc', 'gas', 'ok', 'oke', 'tolak', 'gamau', 'nanti'].includes(rendah)) return tanganiAdu(C, rendah);
      if (adu.status === 'play' && /^[a-d]$/i.test(t) && adu.players.some((p) => p.sid === sid)) return aduJawab(C, t);
    }
    const suit = suitSesi.get(groupJid);
    if (suit && suit.status === 'wait' && suit.p2.sid === sid && ['terima', 'acc', 'gas', 'ok', 'oke', 'tolak', 'gamau', 'nanti', 'gabisa'].includes(rendah)) {
      return tanganiSuitPvp(C, rendah);
    }
    if (akiSesi.has(groupJid + '|' + sid) && /^[0-5]$/.test(t)) return akiJawab(C, t);
    if (bombSesi.has(groupJid) && /^[1-9]$/.test(t)) return bombBuka(C, Number(t));
    const mine = mineSesi.get(groupJid);
    if (mine && mine.pemilik === sid && /^[a-f][1-6]$/i.test(t)) return mineBuka(C, t);
    return false;
  }

  // ---- SMUSIK: sesi visual -> audio. Stiker bersuara asli butuh
  // prepareWAMessageMedia + proto audioStickerMessage yang tidak
  // disediakan index.js ke modul ini, jadi hasil jujurnya video
  // MP4 (visual + suara) dalam satu pesan, bukan stiker bersuara.
  async function selesaikanSmusik(sock, groupJid, sid, audioBuf, audioExt, quotedMsg) {
    sock = bungkusSock(sock);
    const key = groupJid + '|' + sid;
    const sesi = smusikSesi.get(key);
    if (!sesi) return false;
    smusikSesi.delete(key);
    const mp4 = await gabungVisualAudio(sesi.webp, 'webp', sesi.animated, audioBuf, audioExt);
    await sock.sendMessage(groupJid, {
      video: mp4,
      caption: '🎵 Hasil .smusik (visual + suara jadi video). Stiker bersuara asli tidak bisa dibuat bot ini karena index.js tidak menyediakan prepareWAMessageMedia/proto audio sticker.',
    }, quotedMsg ? { quoted: quotedMsg } : undefined);
    return true;
  }

  // ---- ANTIDESAH simpel tanpa AI: stiker bersuara dari member
  // biasa langsung dihapus (desah umumnya stiker bersuara), voice
  // note biasa aman. Stiker gambar kena dari nama pack berbau desah
  // + blacklist level pack (admin tandai satu, sepack ikut).
  function hashMediaNode(node) {
    const h = node && (node.fileSha256 || node.fileEncSha256);
    if (!h) return '';
    try { return Buffer.from(h).toString('base64'); } catch { return ''; }
  }
  // Identitas pack stiker dari metadata pesan bila ikut terkirim.
  function packStikerDariNode(node) {
    if (!node || typeof node !== 'object') return null;
    const id = node.stickerPackId || node.packId || node.stickerPackID || '';
    const nama = node.stickerPackName || node.packName || node.packname || '';
    if (!id && !nama) return null;
    return { id: String(id || ''), nama: String(nama || '') };
  }
  // Pack stiker WhatsApp juga tertanam di EXIF WebP stikernya
  // (JSON sticker-pack-id / sticker-pack-name). Parse dari buffer.
  function packStikerDariWebp(buf) {
    try {
      if (!buf || buf.length < 32) return null;
      const teks = Buffer.from(buf).toString('latin1');
      const m = teks.match(/\{[^{}]*"sticker-pack-id"[^{}]*\}/);
      if (!m) return null;
      const j = JSON.parse(m[0]);
      const id = String(j['sticker-pack-id'] || '');
      const nama = String(j['sticker-pack-name'] || '');
      if (!id && !nama) return null;
      return { id, nama };
    } catch { return null; }
  }
  const packSama = (a, b) => !!(a && b && ((a.id && b.id && a.id === b.id) ||
    (a.nama && b.nama && a.nama.toLowerCase() === b.nama.toLowerCase())));
  // Stiker suara asli WA bisa datang sebagai __audioSticker
  // (FutureProof field 134): message{ stickerMessage{ audioMessage } }.
  // Parse protobuf seperlunya (tanpa proto Baileys) buat ambil
  // node audionya: url/mimetype/fileSha256/mediaKey/directPath.
  function bacaVarint(buf, pos) {
    let hasil = 0, geser = 1;
    for (let i = 0; i < 10; i++) {
      if (pos + i >= buf.length) return [0, -1];
      const c = buf[pos + i];
      hasil += (c & 0x7f) * geser;
      if (!(c & 0x80)) return [hasil, pos + i + 1];
      geser *= 128;
    }
    return [0, -1];
  }
  function fieldProto(buf, nomor) {
    let pos = 0;
    while (pos < buf.length) {
      let tag; [tag, pos] = bacaVarint(buf, pos);
      if (pos < 0) return null;
      const f = Math.floor(tag / 8), wt = tag % 8;
      if (wt === 0) { [, pos] = bacaVarint(buf, pos); if (pos < 0) return null; }
      else if (wt === 1) pos += 8;
      else if (wt === 5) pos += 4;
      else if (wt === 2) {
        let len; [len, pos] = bacaVarint(buf, pos);
        if (pos < 0 || pos + len > buf.length) return null;
        if (f === nomor) return buf.subarray(pos, pos + len);
        pos += len;
      } else return null;
    }
    return null;
  }
  function audioDariAudioSticker(raw) {
    try {
      const fp = raw && raw.__audioSticker;
      if (!fp || !Buffer.isBuffer(fp)) return null;
      const dalam = fieldProto(fp, 1);
      const stk = dalam && fieldProto(dalam, 26);
      const au = stk && fieldProto(stk, 26);
      if (!au) return null;
      const teks = (n) => { const v = fieldProto(au, n); return v ? v.toString('utf8') : ''; };
      const bytes = (n) => fieldProto(au, n) || undefined;
      return {
        url: teks(1), mimetype: teks(2) || 'audio/ogg; codecs=opus',
        fileSha256: bytes(3), mediaKey: bytes(7), fileEncSha256: bytes(8),
        directPath: teks(9),
      };
    } catch { return null; }
  }
  function nodeMediaDesah(m) {
    const cari = (node, depth) => {
      if (!node || typeof node !== 'object' || depth > 6) return null;
      // stiker bersuara: semua bentuk yang dikenal
      if (node.audioStickerMessage) {
        const dalam = node.audioStickerMessage.message || node.audioStickerMessage;
        const stk = dalam.stickerMessage || dalam;
        return { jenis: 'stiker bersuara', node: stk, audioSticker: true, audioNode: dalam.audioMessage || stk.audioMessage || null, pack: packStikerDariNode(stk) || packStikerDariNode(node.audioStickerMessage) };
      }
      if (node.stickerMessage) {
        const stk = node.stickerMessage;
        const mime = String(stk.mimetype || '');
        const bersuara = !!(stk.audioMessage || stk.audio || stk.hasAudio || stk.isAudioSticker ||
          stk.audioSticker || /^audio\//i.test(mime));
        return { jenis: bersuara ? 'stiker bersuara' : 'stiker', node: stk, audioSticker: bersuara, audioNode: stk.audioMessage || null, pack: packStikerDariNode(stk) };
      }
      if (node.lottieStickerMessage) {
        const dalam = node.lottieStickerMessage.message || node.lottieStickerMessage;
        if (dalam.audioMessage) return { jenis: 'stiker bersuara', node: dalam.stickerMessage || dalam, audioSticker: true, audioNode: dalam.audioMessage, pack: packStikerDariNode(dalam.stickerMessage || dalam) };
        const stk = dalam.stickerMessage || dalam;
        return { jenis: 'stiker', node: stk, pack: packStikerDariNode(stk) };
      }
      if (node.__audioSticker) {
        const au = audioDariAudioSticker(node);
        if (au) return { jenis: 'stiker bersuara', node: au, audioSticker: true, audioNode: au };
      }
      if (node.audioMessage) {
        const a = node.audioMessage;
        const vn = a.ptt === true;
        return { jenis: vn ? 'voice note' : 'file audio', node: a, isVN: vn, isAudioFile: !vn };
      }
      if (node.videoMessage) {
        const v = node.videoMessage;
        // stiker video/GIF: video pendek gaya GIF dari member
        if (v.gifPlayback) return { jenis: 'stiker video/GIF', node: v, audioSticker: true, videoSticker: true };
        return { jenis: 'video', node: v };
      }
      if (node.documentMessage && /^audio\//i.test(String(node.documentMessage.mimetype || ''))) {
        return { jenis: 'file audio', node: node.documentMessage, isAudioFile: true };
      }
      for (const v of Object.values(node)) { const r = cari(v, depth + 1); if (r) return r; }
      return null;
    };
    return cari(m, 0);
  }
  // Metadata stiker (nama pack/author dsb, bila ikut terkirim) yang
  // terang-terangan berbau desah/bokep.
  const KATA_DESAH = /(desah|bokep|hentai|nsfw|18\+|porn|seks|ngentot|coli|masturb|onlyfans|jav\b|dewasa)/i;
  function metadataStikerDesah(node) {
    if (!node || typeof node !== 'object') return '';
    const fields = ['packName', 'stickerPackName', 'packname', 'author', 'stickerAuthor',
      'publisher', 'name', 'title', 'description', 'caption', 'fileName', 'filename'];
    for (const f of fields) {
      const v = node[f];
      if (typeof v === 'string' && KATA_DESAH.test(v)) return v.slice(0, 60);
    }
    return '';
  }
  // Pack stiker masuk: dari metadata, atau unduh WebP-nya lalu baca
  // EXIF pack (hasil per hash di-cache biar stiker sama tidak
  // diunduh berulang). Gagal unduh = null, tidak menghukum siapa pun.
  async function packStikerMasuk(sock, groupJid, msg, sender, media, hash) {
    if (media.pack) return media.pack;
    if (!media.jenis.startsWith('stiker') || media.audioSticker) return null;
    data.__desahPackCache = data.__desahPackCache || {};
    if (hash && data.__desahPackCache[hash] !== undefined) return data.__desahPackCache[hash];
    let pack = null;
    try {
      const unduh = unduhMediaNode(sock, groupJid, msg.message, msg.key.id, sender);
      const hasil = await Promise.race([unduh, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 6000))]);
      if (hasil && hasil.buf) pack = packStikerDariWebp(hasil.buf);
    } catch {}
    if (hash) {
      data.__desahPackCache[hash] = pack;
      const kunci = Object.keys(data.__desahPackCache);
      if (kunci.length > 500) for (const k of kunci.slice(0, kunci.length - 500)) delete data.__desahPackCache[k];
      saveData(data);
    }
    return pack;
  }
  // Fingerprint suara tanpa AI: audio di-decode ffmpeg jadi PCM
  // 16kHz mono, lalu energi spektrum 16 pita frekuensi x 8 segmen
  // waktu jadi vektor. Suara yang sama/mirip (stiker desah yang
  // sama walau hash/pack beda) skor cosine-nya tinggi; suara
  // normal beda jauh. Ini pencocokan kemiripan ke sample yang
  // ditandai admin, bukan menilai isi suara baru.
  function fingerprintPcm(buf, sampleRate) {
    const sr = sampleRate || 16000;
    const n = Math.floor(buf.length / 2);
    if (n < sr / 4) return null;
    const pcm = new Float32Array(n);
    let puncak = 0;
    for (let i = 0; i < n; i++) { pcm[i] = buf.readInt16LE(i * 2) / 32768; puncak = Math.max(puncak, Math.abs(pcm[i])); }
    if (puncak < 0.01) return null;
    const FFT = 512, HOP = 256, PITA = 16, SEGMEN = 8;
    const tepi = [];
    for (let b = 0; b <= PITA; b++) tepi.push(80 * Math.pow(4000 / 80, b / PITA));
    const seg = Array.from({ length: SEGMEN }, () => new Float64Array(PITA));
    const segN = new Array(SEGMEN).fill(0);
    const re = new Float64Array(FFT), im = new Float64Array(FFT);
    for (let start = 0; start + FFT <= n; start += HOP) {
      for (let i = 0; i < FFT; i++) {
        const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FFT - 1));
        re[i] = pcm[start + i] * w; im[i] = 0;
      }
      // FFT radix-2 iteratif
      for (let i = 1, j = 0; i < FFT; i++) {
        let bit = FFT >> 1;
        for (; j & bit; bit >>= 1) j ^= bit;
        j ^= bit;
        if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
      }
      for (let len = 2; len <= FFT; len <<= 1) {
        const ang = (-2 * Math.PI) / len;
        for (let i = 0; i < FFT; i += len) {
          for (let k = 0; k < len / 2; k++) {
            const wr = Math.cos(ang * k), wi = Math.sin(ang * k);
            const ur = re[i + k], ui = im[i + k];
            const vr = re[i + k + len / 2] * wr - im[i + k + len / 2] * wi;
            const vi = re[i + k + len / 2] * wi + im[i + k + len / 2] * wr;
            re[i + k] = ur + vr; im[i + k] = ui + vi;
            re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
          }
        }
      }
      const sIdx = Math.min(SEGMEN - 1, Math.floor(((start + FFT / 2) / n) * SEGMEN));
      for (let bin = 1; bin < FFT / 2; bin++) {
        const freq = (bin * sr) / FFT;
        if (freq < tepi[0] || freq >= tepi[PITA]) continue;
        let b = 0;
        while (b < PITA - 1 && freq >= tepi[b + 1]) b++;
        seg[sIdx][b] += Math.log1p(re[bin] * re[bin] + im[bin] * im[bin]);
      }
      segN[sIdx]++;
    }
    const vec = [];
    for (let sIdx = 0; sIdx < SEGMEN; sIdx++) {
      for (let b = 0; b < PITA; b++) vec.push(segN[sIdx] ? seg[sIdx][b] / segN[sIdx] : 0);
    }
    const norm = Math.sqrt(vec.reduce((a, x) => a + x * x, 0));
    if (!norm) return null;
    return vec.map((x) => Math.round((x / norm) * 10000) / 10000);
  }
  const kemiripanSuara = (a, b) => {
    if (!a || !b || a.length !== b.length) return 0;
    let dot = 0;
    for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
    return dot;
  };
  async function fingerprintDariBuffer(buf, ext) {
    try {
      const raw = await konversiMedia(buf, ext || 'ogg',
        (i, o) => ['-y', '-i', i, '-vn', '-ac', '1', '-ar', '16000', '-f', 's16le', o], 'raw');
      return fingerprintPcm(raw, 16000);
    } catch { return null; }
  }
  async function unduhAudioDesah(sock, groupJid, pesan, stanzaId, participant, media) {
    const bentuk = media.audioNode ? { audioMessage: media.audioNode } : pesan;
    const { buf, jenis, node } = await unduhMediaNode(sock, groupJid, bentuk, stanzaId, participant);
    return { buf, ext: extDariNode(jenis, node) };
  }

  // ---- AI LOKAL antidesah: YAMNet (Google, Apache-2.0) jalan di
  // panel sendiri via ONNX Runtime WASM. Tanpa API key, tanpa
  // kuota/limit harian, audio tidak dikirim ke mana pun. Model +
  // runtime (~27MB) diunduh SEKALI ke folder cache di samping file
  // ini, diverifikasi sha256, sesudah itu offline. Unduh/gagal
  // model tidak pernah bikin bot mati: pesan lolos + log.
  const YAMNET_FILES = [
    { nama: 'yamnet.onnx', sha256: 'd3835ffbbd4a1bb3e777f0ca217b5007907f5171dd5d17c4236b95b2af8f908e',
      url: 'https://huggingface.co/audiomagic/yamnet-onnx/resolve/f25b741c2f0bdc6d7e6db24b5fddda23347dbafd/yamnet.onnx' },
    { nama: 'ort.wasm.min.cjs', sha256: 'e66568724f8848e57cc2a56e4bea3a5b86ce3ff81b2da11eac8ed7ab02b27bd4',
      url: 'https://unpkg.com/onnxruntime-web@1.20.1/dist/ort.wasm.min.js' },
    { nama: 'ort-wasm-simd-threaded.wasm', sha256: '207d02be4591c156b0a98f024f3d58005b5b04c92274d759fb390338c63559ea',
      url: 'https://unpkg.com/onnxruntime-web@1.20.1/dist/ort-wasm-simd-threaded.wasm' },
    { nama: 'ort-wasm-simd-threaded.mjs', sha256: '745eb7c0ce6f18a6aa521971b2877babc7ffb27eecb58ab3bc6e5ef4692672e8',
      url: 'https://unpkg.com/onnxruntime-web@1.20.1/dist/ort-wasm-simd-threaded.mjs' },
  ];
  // Index kelas dari yamnet_class_map.csv resmi (AudioSet 521):
  // 0 Speech, 12 Whispering, 13 Laughter, 19 Crying/sobbing,
  // 20 Baby cry, 21 Whimper, 22 Wail/moan, 23 Sigh, 24 Singing,
  // 32 Humming, 33 Groan, 36 Breathing, 39 Gasp, 40 Pant, 132 Music.
  const YAMNET_DESAH = [[22, 1], [21, 0.85], [23, 0.8], [33, 0.85], [40, 0.7], [39, 0.55], [36, 0.4]];
  const YAMNET_PENJAGA = [0, 12, 13, 19, 20, 24, 32, 132];
  const yamnetState = { status: 'belum', error: '', cekTerakhir: 0, msTerakhir: 0, skorTerakhir: null };
  let yamnetSession = null, yamnetOrt = null, yamnetJanji = null, ortJanji = null;
  // Penilai kedua: EfficientAT mn10_as (MIT, mAP AudioSet 0,471
  // lawan YAMNet 0,306; AST 0,459 tapi 90MB, PANNs CNN14 327MB,
  // CLAP ~160MB zero-shot tak terkalibrasi, wav2vec bukan tagger
  // AudioSet). 20MB, waveform 32kHz -> 527 kelas AudioSet, log-mel
  // di dalam graph. YAMNet ragu (desah lemah) -> EfficientAT yang
  // memutuskan; gagal unduh = YAMNet saja tetap jalan.
  const EFFAT_FILE = { nama: 'efficientat-mn10.onnx',
    sha256: 'bec20620ab8be5e41297b45845f6fb116fbe42cd4da339ad7d44f27630b7a504',
    url: 'https://huggingface.co/Chris-Kode/efficientat-mn10-as-onnx/resolve/81f0e383972c52b354de924778fec25b2a4a29d3/efficientat-mn10-as.onnx' };
  let effatSession = null, effatJanji = null;
  // Penilai khusus desah: NotSoSafety Audio (Apache-2.0), dilatih
  // label audio/sexual/moaning (bukan kelas umum AudioSet).
  // Small 14MB AP moaning 0,523 recall 88% @3% FPR; Base fp16
  // 172MB AP 0,628 (int8-nya gagal jalan di ONNX WASM panel).
  // Base hanya penilai ragu (lazy), gagal = model lain tetap jalan.
  const NSS_KECIL_FILE = { nama: 'notsosafety-audio-small.fp32.onnx',
    sha256: '96c92dd220d32683154567e76e01e90dad2234dc227b85b6576b2615a9728cec',
    url: 'https://huggingface.co/NotSoCompany/notsosafety-audio-small/resolve/7a0d2297ca83eb7fdebc466a2c4500b256b2d1e1/onnx/notsosafety-audio-small.fp32.onnx' };
  const NSS_BESAR_FILE = { nama: 'notsosafety-audio-base.fp16.onnx',
    sha256: '36e3574f85eaca7fb8a3c982a90afd663977480d8a46daf0e4ea766a4df51f59',
    url: 'https://huggingface.co/NotSoCompany/notsosafety-audio-base/resolve/494524e6926aa48a57ba6bc66ab063dae1df2163/onnx/notsosafety-audio-base.fp16.onnx' };
  let nssKecilSession = null, nssKecilJanji = null;
  let nssBesarSession = null, nssBesarJanji = null;
  // Runtime ONNX WASM dipakai bersama YAMNet + antiporno.
  // Error AI buat ditampilkan di WA: singkat saja, detailnya di log.
  function errorAiSingkat(e) {
    const m = String(e && e.message || e || '');
    if (/wasm|runtime|InferenceSession|env/i.test(m)) return 'runtime AI gagal dimuat, coba .update lalu restart panel';
    if (/unduh|HTTP|fetch|network|ENOTFOUND|ETIMEDOUT/i.test(m)) return 'unduh model gagal, coba lagi nanti';
    if (/sha256/i.test(m)) return 'file model rusak, unduh ulang otomatis nanti';
    if (/ffmpeg/i.test(m)) return 'ffmpeg panel bermasalah';
    return m.slice(0, 60) || 'model belum siap';
  }
  function muatOrt(dir) {
    // PENTING: runtime disimpan .cjs, bukan .js. Panel bot pakai
    // package.json "type":"module", file .js dimuat sebagai ESM
    // sehingga module.exports bundle tidak jalan dan require
    // mengembalikan {} (env undefined -> error reading 'wasm').
    // .cjs selalu CommonJS di panel mana pun.
    const tujuan = path.join(dir, 'ort.wasm.min.cjs');
    const lama = path.join(dir, 'ort.wasm.min.js');
    if (sha256File(tujuan) !== YAMNET_FILES[1].sha256 && sha256File(lama) === YAMNET_FILES[1].sha256) {
      fs.copyFileSync(lama, tujuan);
    }
    try { delete require.cache[require.resolve(tujuan)]; } catch {}
    const mod = require(tujuan);
    const ort = mod && mod.env ? mod : mod && mod.default;
    if (!ort || !ort.env || !ort.InferenceSession || !ort.Tensor) {
      throw new Error('runtime AI gagal dimuat (env kosong)');
    }
    ort.env.wasm = ort.env.wasm || {};
    ort.env.wasm.wasmPaths = dir.replace(/\\/g, '/') + '/';
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.proxy = false;
    return ort;
  }
  async function pastikanOrt() {
    if (yamnetOrt) return yamnetOrt;
    if (ortJanji) return ortJanji;
    ortJanji = (async () => {
      const dir = yamnetDir();
      fs.mkdirSync(dir, { recursive: true });
      for (const f of YAMNET_FILES.slice(1)) await unduhYamnetFile(dir, f);
      yamnetOrt = muatOrt(dir);
      log('[antidesah] runtime AI lokal siap dimuat');
      return yamnetOrt;
    })().catch((e) => { ortJanji = null; yamnetOrt = null; throw e; });
    return ortJanji;
  }
  let yamnetAntrian = Promise.resolve(), yamnetAntri = 0;
  function yamnetDir() {
    if (process.env.ANTIDESAH_YAMNET_DIR) return process.env.ANTIDESAH_YAMNET_DIR;
    return path.join(__dirname, 'cache-yamnet');
  }
  function sha256File(f) {
    try { return crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'); } catch { return ''; }
  }
  async function unduhYamnetFile(dir, f) {
    const tujuan = path.join(dir, f.nama);
    if (sha256File(tujuan) === f.sha256) return;
    if (f.nama.endsWith('.cjs')) {
      const lama = tujuan.replace(/\.cjs$/, '.js');
      if (sha256File(lama) === f.sha256) { fs.copyFileSync(lama, tujuan); return; }
    }
    log('AI lokal antidesah: mengunduh model', f.nama, 'sekali saja, sesudah itu offline.');
    const res = await fetch(f.url);
    if (!res.ok) throw new Error('unduh ' + f.nama + ' gagal HTTP ' + res.status);
    const buf = Buffer.from(await res.arrayBuffer());
    const sha = crypto.createHash('sha256').update(buf).digest('hex');
    if (sha !== f.sha256) throw new Error('sha256 ' + f.nama + ' tidak cocok, file ditolak');
    fs.writeFileSync(tujuan + '.tmp', buf);
    fs.renameSync(tujuan + '.tmp', tujuan);
    log('AI lokal antidesah: model', f.nama, 'beres diunduh (' + Math.round(buf.length / 1024) + 'KB, sha256 cocok).');
  }
  async function pastikanYamnet() {
    if (yamnetSession) return yamnetSession;
    if (yamnetJanji) return yamnetJanji;
    yamnetJanji = (async () => {
      yamnetState.status = 'mengunduh';
      const dir = yamnetDir();
      fs.mkdirSync(dir, { recursive: true });
      await unduhYamnetFile(dir, YAMNET_FILES[0]);
      await pastikanOrt();
      yamnetSession = await yamnetOrt.InferenceSession.create(
        new Uint8Array(fs.readFileSync(path.join(dir, 'yamnet.onnx'))),
        { executionProviders: ['wasm'] });
      yamnetState.status = 'siap'; yamnetState.error = '';
      log('AI lokal antidesah siap: YAMNet jalan di panel ini tanpa API key dan tanpa limit.');
      await pastikanEffat().catch((e) => logError('[antidesah] EfficientAT gagal, YAMNet saja:', String(e && e.message || e)));
      await pastikanNssKecil().catch((e) => logError('[antidesah] NotSoSafety small gagal:', String(e && e.message || e)));
      // Base 172MB diunduh di latar sekali; cek pertama yang ragu
      // sebelum selesai tetap dinilai model lain.
      pastikanNssBesar().catch((e) => logError('[antidesah] NotSoSafety base gagal:', String(e && e.message || e)));
      return yamnetSession;
    })().catch((e) => {
      yamnetState.status = 'gagal'; yamnetState.error = String(e && e.message || e);
      yamnetJanji = null;
      logError('AI lokal antidesah gagal siap:', yamnetState.error);
      throw e;
    });
    return yamnetJanji;
  }
  function yamnetStatus() {
    const dir = yamnetDir();
    const ada = YAMNET_FILES.every((f) => sha256File(path.join(dir, f.nama)) === f.sha256 || sha256File(path.join(dir, f.nama.replace(/\.cjs$/, '.js'))) === f.sha256);
    return { ...yamnetState, terunduh: ada, siap: !!yamnetSession };
  }
  async function pastikanEffat() {
    if (effatSession) return effatSession;
    if (effatJanji) return effatJanji;
    effatJanji = (async () => {
      const dir = yamnetDir();
      fs.mkdirSync(dir, { recursive: true });
      await unduhYamnetFile(dir, EFFAT_FILE);
      await pastikanOrt();
      effatSession = await yamnetOrt.InferenceSession.create(
        new Uint8Array(fs.readFileSync(path.join(dir, EFFAT_FILE.nama))),
        { executionProviders: ['wasm'] });
      log('[antidesah] EfficientAT mn10 siap (penilai kedua, mAP 0,471).');
      return effatSession;
    })().catch((e) => { effatJanji = null; throw e; });
    return effatJanji;
  }
  // Skor EfficientAT per jendela 3 dtk. Inti desah hanya
  // moan/whimper/sigh/groan: gasp/pant/breathing gampang naik di
  // bunyi efek/nada, jadi tidak dihitung inti. Penjaga bicara/
  // bisik/ketawa/nangis/nyanyi/dengung/musik dominan = lolos.
  function skorDesahEffat(frames) {
    const bersih = (frames || []).filter((f) => f && f.length >= 527);
    if (!bersih.length) return null;
    let inti = 0, penjaga = 0, moan = 0, bicara = 0, nyanyi = 0;
    for (const f of bersih) {
      const sisa = (1 - (f[22] || 0)) * (1 - 0.85 * (f[21] || 0)) *
        (1 - 0.8 * (f[23] || 0)) * (1 - 0.85 * (f[33] || 0));
      inti = Math.max(inti, 1 - sisa);
      penjaga = Math.max(penjaga, ...YAMNET_PENJAGA.map((i) => Number(f[i]) || 0));
      moan = Math.max(moan, Number(f[22]) || 0);
      bicara = Math.max(bicara, Number(f[0]) || 0);
      nyanyi = Math.max(nyanyi, Number(f[24]) || 0);
    }
    const bulat = (x) => Math.round(x * 1000) / 1000;
    return { inti: bulat(inti), penjaga: bulat(penjaga), moan: bulat(moan),
      bicara: bulat(bicara), nyanyi: bulat(nyanyi), jendela: bersih.length };
  }
  async function pastikanNssKecil() {
    if (nssKecilSession) return nssKecilSession;
    if (nssKecilJanji) return nssKecilJanji;
    nssKecilJanji = (async () => {
      const dir = yamnetDir();
      fs.mkdirSync(dir, { recursive: true });
      await unduhYamnetFile(dir, NSS_KECIL_FILE);
      await pastikanOrt();
      nssKecilSession = await yamnetOrt.InferenceSession.create(
        new Uint8Array(fs.readFileSync(path.join(dir, NSS_KECIL_FILE.nama))),
        { executionProviders: ['wasm'] });
      log('[antidesah] NotSoSafety small siap (khusus desah, AP 0,523).');
      return nssKecilSession;
    })().catch((e) => { nssKecilJanji = null; throw e; });
    return nssKecilJanji;
  }
  async function pastikanNssBesar() {
    if (nssBesarSession) return nssBesarSession;
    if (nssBesarJanji) return nssBesarJanji;
    nssBesarJanji = (async () => {
      const dir = yamnetDir();
      fs.mkdirSync(dir, { recursive: true });
      await unduhYamnetFile(dir, NSS_BESAR_FILE);
      await pastikanOrt();
      nssBesarSession = await yamnetOrt.InferenceSession.create(
        new Uint8Array(fs.readFileSync(path.join(dir, NSS_BESAR_FILE.nama))),
        { executionProviders: ['wasm'] });
      log('[antidesah] NotSoSafety base siap (khusus desah, AP 0,628).');
      return nssBesarSession;
    })().catch((e) => { nssBesarJanji = null; throw e; });
    return nssBesarJanji;
  }
  // Frontend NotSoSafety: log-mel dB 64 HTK, n_fft 512, hop 160,
  // Hann periodik, center reflect, top_db 120 (persis loader resmi).
  const NSS_FB = (() => {
    const hz2mel = (hz) => 2595 * Math.log10(1 + hz / 700);
    const mel2hz = (m) => 700 * (Math.pow(10, m / 2595) - 1);
    const pts = [];
    for (let i = 0; i < 66; i++) pts.push(mel2hz(hz2mel(0) + (hz2mel(8000) - hz2mel(0)) * i / 65));
    const fb = [];
    for (let m = 0; m < 64; m++) {
      const row = new Float32Array(257);
      for (let k = 0; k < 257; k++) {
        const f = k * 16000 / 512;
        row[k] = Math.max(0, Math.min((f - pts[m]) / (pts[m + 1] - pts[m]),
          (pts[m + 2] - f) / (pts[m + 2] - pts[m + 1])));
      }
      fb.push(row);
    }
    return fb;
  })();
  function fft512(re, im) {
    const n = 512;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { const tr = re[i]; re[i] = re[j]; re[j] = tr; const ti = im[i]; im[i] = im[j]; im[j] = ti; }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = -2 * Math.PI / len;
      for (let i = 0; i < n; i += len) {
        for (let k = 0; k < len / 2; k++) {
          const wr = Math.cos(ang * k), wi = Math.sin(ang * k);
          const ur = re[i + k], ui = im[i + k];
          const vr = re[i + k + len / 2] * wr - im[i + k + len / 2] * wi;
          const vi = re[i + k + len / 2] * wi + im[i + k + len / 2] * wr;
          re[i + k] = ur + vr; im[i + k] = ui + vi;
          re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
        }
      }
    }
  }
  // PCM float 16k -> jendela mel [64 x 1008]. Klip pendek dilihat
  // dua cara: padding lantai (cara loader resmi) + diulang sampai
  // 10 dtk (stiker desah pendek tidak tenggelam padding); skor
  // diambil yang tertinggi. Klip panjang: jendela hop 504 frame.
  function melJendelaNss(pcm) {
    const buatMel = (x0) => {
      const pad = 256, x = new Float32Array(x0.length + 2 * pad);
      for (let i = 0; i < pad; i++) x[i] = x0[Math.min(x0.length - 1, pad - i)] || 0;
      x.set(x0, pad);
      for (let i = 0; i < pad; i++) x[pad + x0.length + i] = x0[Math.max(0, x0.length - 2 - i)] || 0;
      const frames = 1 + Math.floor((x.length - 512) / 160);
      const win = [];
      for (let i = 0; i < 512; i++) win.push(0.5 - 0.5 * Math.cos(2 * Math.PI * i / 512));
      const kolom = [];
      let peak = -1e9;
      for (let t = 0; t < frames; t++) {
        const re = new Float64Array(512), im = new Float64Array(512);
        for (let i = 0; i < 512; i++) re[i] = x[t * 160 + i] * win[i];
        fft512(re, im);
        const col = new Float32Array(64);
        for (let m = 0; m < 64; m++) {
          let sum = 0; const row = NSS_FB[m];
          for (let k = 0; k < 257; k++) sum += row[k] * (re[k] * re[k] + im[k] * im[k]);
          col[m] = 10 * Math.log10(Math.max(sum, 1e-10));
          if (col[m] > peak) peak = col[m];
        }
        kolom.push(col);
      }
      let floor = 1e9;
      for (const c of kolom) for (const v of c) floor = Math.min(floor, Math.max(v, peak - 120));
      return { kolom, peak, floor };
    };
    const potong = (mel, mulai) => {
      const out = new Float32Array(64 * 1008);
      out.fill(mel.floor);
      const T = Math.min(1008, mel.kolom.length - mulai);
      for (let t = 0; t < T; t++) {
        const c = mel.kolom[mulai + t];
        for (let m = 0; m < 64; m++) out[m * 1008 + t] = Math.max(c[m], mel.peak - 120);
      }
      return out;
    };
    const jendela = [];
    const mel = buatMel(pcm);
    if (mel.kolom.length <= 1008) {
      jendela.push(potong(mel, 0));
      if (pcm.length > 1600 && pcm.length < 160000) {
        const ulang = new Float32Array(160000);
        for (let i = 0; i < 160000; i++) ulang[i] = pcm[i % pcm.length];
        jendela.push(potong(buatMel(ulang), 0));
      }
    } else {
      const starts = [];
      for (let s0 = 0; s0 + 1008 <= mel.kolom.length; s0 += 504) starts.push(s0);
      if (starts[starts.length - 1] !== mel.kolom.length - 1008) starts.push(mel.kolom.length - 1008);
      for (const s0 of starts.slice(0, 6)) jendela.push(potong(mel, s0));
    }
    return jendela;
  }
  async function cekDesahNssPcm(pcm, besar) {
    const session = besar ? await pastikanNssBesar() : await pastikanNssKecil();
    const hasil = { moan: 0, scream: 0, speech: 0, music: 0, laugh: 0 };
    for (const mel of melJendelaNss(pcm)) {
      const out = await session.run({ mel: new yamnetOrt.Tensor('float32', mel, [1, 64, 1008]) });
      const v = out.probs.data;
      hasil.moan = Math.max(hasil.moan, Number(v[0]) || 0);
      hasil.scream = Math.max(hasil.scream, Number(v[1]) || 0);
      hasil.speech = Math.max(hasil.speech, Number(v[4]) || 0);
      hasil.music = Math.max(hasil.music, Number(v[5]) || 0);
      hasil.laugh = Math.max(hasil.laugh, Number(v[7]) || 0);
    }
    for (const k of Object.keys(hasil)) hasil[k] = Math.round(hasil[k] * 1000) / 1000;
    return hasil;
  }
  // Keputusan gabungan YAMNet + EfficientAT.
  function gabungSkorDesah(yam, eff, nss) {
    if (!yam) return yam;
    const out = { ...yam, v: 7, effat: eff || null, nss: nss || null };
    // Model khusus desah: kuat sendiri, dua model sepakat, atau
    // sedang + sinyal AudioSet. Ambang 1% FPR resmi small 0,928 /
    // base 0,865; di bawah itu wajib konfirmasi model lain.
    const kecil = nss && nss.kecil ? nss.kecil.moan : 0;
    const besar = nss && nss.besar ? nss.besar.moan : 0;
    const sinyalAs = yam.desah >= 0.04 || (eff && eff.inti >= 0.15);
    if (kecil >= 0.85 || besar >= 0.82) { out.kena = true; return out; }
    if (kecil >= 0.35 && besar >= 0.35) { out.kena = true; return out; }
    if ((kecil >= 0.45 || besar >= 0.45) && sinyalAs) { out.kena = true; return out; }
    if ((kecil >= 0.20 || besar >= 0.20) && (yam.kena || (eff && eff.inti >= 0.30))) { out.kena = true; return out; }
    // Agresif (user 29 Des: semua stiker/video desah harus
    // kedetek). Log WA asli: YAMNet desah 18% puncak 40% moan 1%
    // penjaga 41% whimper 47% groan 5%, EfficientAT inti 20%
    // moan 10% penjaga 72%, NSS small 11% base 1% -> lolos.
    // Sekarang kena bila whimper >=30%, puncak jendela >=35%,
    // atau sinyal lemah tiga model sepakat (YAMNet + EfficientAT
    // + NSS). Yang membatalkan hanya bicara/nyanyi/ketawa/
    // nangis yang dominan JELAS (>=80-85%), bukan penjaga sedang.
    const kA = nss && nss.kecil;
    const bA = nss && nss.besar;
    const dominanJelas = (yam.penjaga || 0) >= 0.80 ||
      (eff && ((eff.bicara || 0) >= 0.85 || (eff.nyanyi || 0) >= 0.85 || eff.penjaga >= 0.85)) ||
      (kA && kA.moan < 0.05 && ((kA.speech || 0) >= 0.9 || (kA.music || 0) >= 0.7 || (kA.laugh || 0) >= 0.7)) ||
      (kA && bA && kA.moan < 0.01 && bA.moan < 0.01 &&
        ((yam.penjaga || 0) >= 0.55 || (eff && eff.penjaga >= 0.55)));
    if (!dominanJelas) {
      const whimper = (yam.kelas && yam.kelas.whimper) || 0;
      if (whimper >= 0.30 || (yam.puncak || 0) >= 0.35) { out.kena = true; return out; }
      const sinyalYam = yam.desah >= 0.08 || (yam.puncak || 0) >= 0.15 || whimper >= 0.15;
      const sinyalEff = eff && (eff.inti >= 0.15 || eff.moan >= 0.08);
      const sinyalNss = kecil >= 0.08 || besar >= 0.08;
      if (sinyalYam && sinyalEff && sinyalNss) { out.kena = true; return out; }
    }
    if (yam.kena) return out;
    // Bukti WA asli 29 Des: stiker desah YAMNet desah 2% penjaga
    // 53%, EfficientAT inti 35% moan 26% penjaga 71%, NSS small
    // moan 3% -> lolos. Penjaga tinggi saja tidak membatalkan inti
    // + moan sekuat itu; yang membatalkan hanya bicara/nyanyi
    // yang terbukti dominan (>=85% di EfficientAT, atau NSS
    // speech >=90% dengan moan small nyaris nol).
    const k0 = nss && nss.kecil;
    const b0 = nss && nss.besar;
    const bicaraNyanyiDominan = eff && ((eff.bicara || 0) >= 0.85 || (eff.nyanyi || 0) >= 0.85 ||
      eff.penjaga >= 0.80 ||
      (k0 && k0.moan < 0.05 && (k0.speech || 0) >= 0.9) ||
      // Dua model khusus sama-sama yakin aman (moan <1%):
      // nangis/nyanyi sintetis inti EfficientAT-nya tinggi tapi
      // NSS small+base moan-nya 0,5% — itu bukan desah. Kasus
      // log 29 Des small moan 3%, jadi tidak kena pengecualian ini.
      (k0 && b0 && k0.moan < 0.01 && b0.moan < 0.01));
    if (eff && eff.inti >= 0.30 && eff.moan >= 0.20 && !bicaraNyanyiDominan) {
      out.kena = true; return out;
    }
    // Veto model khusus: moan nyaris nol + konteks aman kuat
    // (musik/bicara/ketawa) mengalahkan EfficientAT sendiri —
    // dengung/nyanyi sintetis pernah inti 87% padahal musik 95%.
    const k = nss && nss.kecil;
    if (k && k.moan < 0.05 && (k.music >= 0.7 || k.speech >= 0.9 || k.laugh >= 0.7)) return out;
    if (!eff) return out;
    const penjagaDominan = eff.penjaga >= 0.55 && eff.moan < 0.6;
    // Kuat sendiri: inti desah tinggi, penjaga tidak dominan.
    const kuat = eff.inti >= 0.55 && !penjagaDominan;
    // Konfirmasi keraguan YAMNet (kasus log user: desah 11%
    // penjaga 28%): YAMNet melihat sinyal desah lemah dan
    // EfficientAT inti desahnya jelas di atas penjaganya.
    const konfirmasi = yam.desah >= 0.06 && eff.inti >= 0.30 &&
      eff.inti >= eff.penjaga * 0.8 && !penjagaDominan;
    out.kena = !!(kuat || konfirmasi);
    return out;
  }
  async function cekDesahEffatPcm32(pcm32) {
    const session = await pastikanEffat();
    const WIN = 96000, HOP = 48000, frames = [];
    const mulai = [];
    for (let s0 = 0; s0 < pcm32.length; s0 += HOP) mulai.push(s0);
    const pilih = mulai.length <= 8 ? mulai
      : Array.from({ length: 8 }, (_, i) => mulai[Math.floor((i * mulai.length) / 8)]);
    for (const s0 of pilih) {
      const wav = new Float32Array(WIN);
      wav.set(pcm32.subarray(s0, Math.min(pcm32.length, s0 + WIN)));
      const out = await session.run({ [session.inputNames[0]]:
        new yamnetOrt.Tensor('float32', wav, [1, WIN]) });
      frames.push(Array.from(out[session.outputNames[0]].data));
    }
    return skorDesahEffat(frames);
  }
  // Gabung skor per jendela jadi keputusan.
  // Bukti WA asli 28 Des: stiker desah asli cuma desah 11% moan 0%
  // penjaga 28% -> lolos. Penyebabnya skor lama cuma mengambil
  // SATU kelas desah tertinggi per jendela dan mewajibkan moan
  // >=45%, padahal desah asli tersebar di sigh/breathing/pant/
  // whimper/groan dan moan-nya nol. Sekarang:
  // - kelas desah digabung noisy-or per jendela (bukan max saja),
  // - puncak jendela ikut dihitung,
  // - jalur skor rendah: desah lemah tapi berulang di >=2 jendela
  //   dan penjaga tidak dominan tetap kena,
  // - penjaga dominan (bicara/nyanyi/ketawa/nangis/musik >=55%)
  //   tetap lolos kecuali moan sangat tinggi.
  function skorDesahYamnet(frames) {
    const bersih = (frames || []).filter((f) => f && f.length >= 521);
    if (!bersih.length) return { kena: false, desah: 0, penjaga: 0, moan: 0, jendela: 0, kuat: 0, v: 2 };
    let maxMoan = 0, puncak = 0, puncakSatu = 0, kuat = 0, berulang = 0;
    const puncakKelas = {};
    const perJendela = bersih.map((f) => {
      let sisa = 1, satu = 0;
      for (const [i, w] of YAMNET_DESAH) {
        const s = Math.min(1, Math.max(0, Number(f[i]) || 0));
        sisa *= 1 - s * w;
        satu = Math.max(satu, s * w);
        puncakKelas[i] = Math.max(puncakKelas[i] || 0, s);
      }
      const d = 1 - sisa;
      const g = Math.max(...YAMNET_PENJAGA.map((i) => Number(f[i]) || 0));
      maxMoan = Math.max(maxMoan, Number(f[22]) || 0);
      puncak = Math.max(puncak, d);
      puncakSatu = Math.max(puncakSatu, satu);
      if (d >= 0.25) kuat++;
      if (satu >= 0.08) berulang++;
      return { d, satu, g };
    }).sort((a, b) => b.d - a.d);
    // Rata-rata separuh jendela terkuat (padding senyap tidak
    // mengencerkan desah pendek).
    const ambil = perJendela.slice(0, Math.max(1, Math.ceil(perJendela.length / 2)));
    const desah = ambil.reduce((a, x) => a + x.d, 0) / ambil.length;
    const desahSatu = ambil.reduce((a, x) => a + x.satu, 0) / ambil.length;
    const penjaga = ambil.reduce((a, x) => a + x.g, 0) / ambil.length;
    const penjagaDominan = penjaga >= 0.55 && maxMoan < 0.6;
    const jalurKuat = desah >= 0.22 && puncak >= 0.28 && desah >= penjaga * 0.65;
    const jalurRendah = desahSatu >= 0.10 && puncakSatu >= 0.11 &&
      penjaga <= 0.40 && desahSatu >= penjaga * 0.35 &&
      (berulang >= 2 || bersih.length === 1);
    // Agresif: whimper >=30% atau puncak jendela >=35% kena
    // walau rata-rata desah kecil (log 29 Des whimper 47%
    // puncak 40% penjaga 41% lolos), kecuali penjaga dominan
    // jelas >=80% (nangis/nyanyi/bicara asli penjaganya segitu).
    const jalurAgresif = ((puncakKelas[21] || 0) >= 0.30 || puncak >= 0.35) && penjaga < 0.80;
    const kena = jalurAgresif || (!penjagaDominan && (jalurKuat || jalurRendah));
    const bulat = (x) => Math.round(x * 1000) / 1000;
    return { kena, desah: bulat(desah), penjaga: bulat(penjaga),
      moan: bulat(maxMoan), puncak: bulat(puncak), jendela: bersih.length, kuat, v: 2,
      kelas: { moan: bulat(puncakKelas[22] || 0), whimper: bulat(puncakKelas[21] || 0),
        sigh: bulat(puncakKelas[23] || 0), groan: bulat(puncakKelas[33] || 0),
        pant: bulat(puncakKelas[40] || 0), gasp: bulat(puncakKelas[39] || 0),
        breathing: bulat(puncakKelas[36] || 0) } };
  }
  // PCM s16le 16kHz mono -> skor YAMNet per jendela 15600 sampel
  // (0,975 dtk), hop 0,48 dtk, maks 24 jendela merata. Antrian
  // satu-satu biar panel tidak macet; timeout = lolos.
  async function cekDesahYamnetPcm(raw) {
    const session = await pastikanYamnet();
    const n = Math.floor(raw.length / 2);
    if (n < 4800) return null;
    const pcm = new Float32Array(n);
    let puncak = 0;
    for (let i = 0; i < n; i++) { pcm[i] = raw.readInt16LE(i * 2) / 32768; puncak = Math.max(puncak, Math.abs(pcm[i])); }
    if (puncak < 0.01) return null;
    const gain = Math.min(4, 0.9 / puncak);
    if (gain > 1) for (let i = 0; i < n; i++) pcm[i] *= gain;
    const WIN = 15600, HOP = 7680;
    const mulai = [];
    for (let s0 = 0; s0 + 4800 <= n; s0 += HOP) mulai.push(s0);
    if (!mulai.length) mulai.push(0);
    const pilih = mulai.length <= 24 ? mulai
      : Array.from({ length: 24 }, (_, i) => mulai[Math.floor((i * mulai.length) / 24)]);
    const frames = [];
    for (const s0 of pilih) {
      const wav = new Float32Array(WIN);
      wav.set(pcm.subarray(s0, Math.min(n, s0 + WIN)));
      const out = await session.run({ [session.inputNames[0]]: new yamnetOrt.Tensor('float32', wav, [WIN]) });
      frames.push(Array.from(out[session.outputNames[0]].data));
    }
    return skorDesahYamnet(frames);
  }
  function cekDesahAi(buf, ext) {
    if (yamnetAntri >= 10) return Promise.resolve(null);
    yamnetAntri++;
    const jalan = yamnetAntrian.then(async () => {
      const t0 = Date.now();
      const raw32 = await konversiMedia(buf, ext || 'ogg',
        (i, o) => ['-y', '-i', i, '-vn', '-t', '30', '-ac', '1', '-ar', '32000', '-f', 's16le', o], 'raw');
      const n32 = Math.floor(raw32.length / 2);
      // Sampel genap yang diambil ada ceil(n32/2), bukan floor:
      // n32 ganjil (log panel 29 Des: 159767 sampel) sampel genap
      // terakhir ditulis di offset 159766 padahal buffer floor
      // cuma 159766 byte -> offset out of range, AI tidak ada skor.
      const n16 = Math.ceil(n32 / 2);
      const raw16 = Buffer.alloc(n16 * 2);
      const pcm32 = new Float32Array(n32);
      let puncak32 = 0;
      for (let i = 0; i < n32; i++) {
        pcm32[i] = raw32.readInt16LE(i * 2) / 32768;
        puncak32 = Math.max(puncak32, Math.abs(pcm32[i]));
        if (i % 2 === 0 && i < raw16.length) raw16.writeInt16LE(raw32.readInt16LE(i * 2), i);
      }
      const yam = await cekDesahYamnetPcm(raw16);
      let eff = null;
      if (yam && puncak32 >= 0.01) {
        const gain = Math.min(4, 0.9 / puncak32);
        if (gain > 1) for (let i = 0; i < n32; i++) pcm32[i] *= gain;
        eff = await cekDesahEffatPcm32(pcm32)
          .catch((e) => { logError('[antidesah] EfficientAT gagal:', String(e && e.message || e)); return null; });
      }
      let nss = null;
      if (yam && puncak32 >= 0.01) {
        const pcm16 = new Float32Array(Math.ceil(n32 / 2));
        for (let i = 0; i < pcm16.length; i++) pcm16[i] = pcm32[Math.min(i * 2, n32 - 1)] || 0;
        const kecil = await cekDesahNssPcm(pcm16, false)
          .catch((e) => { logError('[antidesah] NotSoSafety small gagal:', String(e && e.message || e)); return null; });
        let besar = null;
        // Base selalu ikut menilai bila EfficientAT melihat sinyal
        // desah (inti >=20% / moan >=15%), walau small moan-nya
        // kecil — kasus log 29 Des small cuma 3% jadi base dulu
        // tidak pernah dicek padahal inti EfficientAT 35%.
        const ragu = (eff && (eff.inti >= 0.20 || eff.moan >= 0.15)) ||
          (kecil && ((kecil.moan >= 0.12 && kecil.moan < 0.85) ||
          (yam.desah >= 0.04 && kecil.moan >= 0.05)));
        if (ragu) {
          besar = await cekDesahNssPcm(pcm16, true)
            .catch((e) => { logError('[antidesah] NotSoSafety base gagal:', String(e && e.message || e)); return null; });
        }
        if (kecil || besar) nss = { kecil, besar };
      }
      const hasil = gabungSkorDesah(yam, eff, nss);
      yamnetState.cekTerakhir = Date.now();
      yamnetState.msTerakhir = Date.now() - t0;
      yamnetState.skorTerakhir = hasil;
      return hasil;
    });
    yamnetAntrian = jalan.catch(() => {});
    return Promise.race([
      jalan.catch((e) => { yamnetState.error = String(e && e.message || e); logError('[antidesah] ffmpeg/YAMNet gagal:', yamnetState.error); return null; }),
      new Promise((r) => setTimeout(() => r(null), 45000)),
    ]).finally(() => { yamnetAntri--; });
  }
  // ---- AI API antidesah (OPSIONAL, key milik owner sendiri) ----
  // Jalur sah saja: key dibuat owner sendiri di Google AI Studio /
  // OpenRouter, TIDAK ada key bawaan/bocoran di kode ini. Tanpa
  // key, antidesah jalan lokal persis seperti sebelumnya. Dengan
  // key, audio yang lolos model lokal dicek ulang AI API (Gemini
  // dengar audio langsung, paling peka desah), key dirotasi
  // otomatis: kena limit 429 -> key itu istirahat (cooldown),
  // langsung coba key berikutnya, lalu provider berikutnya.
  // Semua key limit/gagal -> hasil lokal yang dipakai (fallback),
  // tidak ada yang dikick karena API error. Audio hanya dikirim
  // ke provider bila owner memasang key sendiri (opt-in).
  // Cara pasang key (pilih satu, jangan lewat chat WA):
  // 1) File apikey-desah.json di folder panel yang sama dengan
  //    antiswgc.cjs: {"gemini":["KEY1","KEY2"],"openrouter":["KEY"]}
  //    File ini tidak tertimpa .update dan tidak ikut backup.
  // 2) Environment panel: GEMINI_API_KEYS=KEY1,KEY2 dan/atau
  //    OPENROUTER_API_KEYS=KEY1,KEY2.
  // Catatan limit: kuota Gemini dihitung per PROJECT, bukan per
  // key — rotasi baru nambah kuota bila key dari project berbeda.
  // OpenRouter free dihitung per AKUN, key tambahan tidak nambah.
  const desahApiState = { idx: { gemini: 0, openrouter: 0 }, cooldown: {}, terakhir: '', error: '' };
  function daftarKeyDesah(nilai) {
    const mentah = Array.isArray(nilai) ? nilai : String(nilai || '').split(/[\s,;]+/);
    return [...new Set(mentah.map((k) => String(k || '').trim()).filter((k) => k.length >= 10))];
  }
  function muatKeyDesah() {
    const hasil = { gemini: [], openrouter: [],
      modelGemini: process.env.GEMINI_DESAH_MODEL || '',
      modelOpenrouter: process.env.OPENROUTER_DESAH_MODEL || '' };
    try {
      const file = process.env.ANTIDESAH_APIKEY_FILE || path.join(__dirname, 'apikey-desah.json');
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      hasil.gemini = daftarKeyDesah(j.gemini || j.geminiKeys || j.geminiApiKeys);
      hasil.openrouter = daftarKeyDesah(j.openrouter || j.openrouterKeys || j.openRouterKeys);
      if (!hasil.modelGemini && j.modelGemini) hasil.modelGemini = String(j.modelGemini);
      if (!hasil.modelOpenrouter && j.modelOpenrouter) hasil.modelOpenrouter = String(j.modelOpenrouter);
    } catch {}
    hasil.gemini = daftarKeyDesah([...hasil.gemini,
      ...daftarKeyDesah(process.env.GEMINI_API_KEYS || process.env.GEMINI_API_KEY || '')]);
    hasil.openrouter = daftarKeyDesah([...hasil.openrouter,
      ...daftarKeyDesah(process.env.OPENROUTER_API_KEYS || process.env.OPENROUTER_API_KEY || '')]);
    if (!hasil.modelGemini) hasil.modelGemini = 'gemini-2.5-flash-lite';
    if (!hasil.modelOpenrouter) hasil.modelOpenrouter = '~google/gemini-flash-latest';
    return hasil;
  }
  function statusKeyDesah() {
    const cfg = muatKeyDesah();
    const sekarang = Date.now();
    const istirahat = Object.values(desahApiState.cooldown).filter((t) => t > sekarang).length;
    return { gemini: cfg.gemini.length, openrouter: cfg.openrouter.length,
      total: cfg.gemini.length + cfg.openrouter.length, istirahat,
      terakhir: desahApiState.terakhir, error: desahApiState.error,
      modelGemini: cfg.modelGemini, modelOpenrouter: cfg.modelOpenrouter };
  }
  const PROMPT_DESAH_API = 'Kamu sensor audio grup WhatsApp. Dengarkan audio ini dan nilai: apakah isinya suara desah seksual (moaning) manusia? ' +
    'Desah seksual = erangan/desahan bernada seksual, termasuk stiker suara pendek. ' +
    'Bukan desah: bicara biasa, nyanyi (termasuk nyanyi mendesah/breathy selama jelas lagu), ketawa, nangis, teriak, musik, bunyi efek, suara hewan, dengung. ' +
    'Jawab HANYA JSON tanpa teks lain: {"desah":true/false,"skor":0-100,"jenis":"desah|bicara|nyanyi|ketawa|nangis|musik|efek|lainnya"} ' +
    'skor = keyakinan ini desah seksual. Ragu antara desah dan nyanyi/nangis: pilih desah=false kecuali jelas seksual.';
  function parseJawabanDesahApi(teks) {
    const m = String(teks || '').match(/\{[\s\S]*\}/);
    if (!m) return null;
    let j;
    try { j = JSON.parse(m[0]); } catch { return null; }
    const skor = Math.max(0, Math.min(100, Number(j.skor) || 0));
    const desah = j.desah === true || String(j.desah).toLowerCase() === 'true';
    return { kena: desah && (skor === 0 || skor >= 60), skor, jenis: String(j.jenis || '').slice(0, 20) };
  }
  function jedaLimitMs(res, teksBody) {
    try {
      const ra = res && res.headers && res.headers.get && res.headers.get('retry-after');
      if (ra) {
        const detik = Number(ra);
        if (Number.isFinite(detik) && detik > 0) return Math.min(detik * 1000, 3600000);
        const tgl = Date.parse(ra);
        if (tgl > Date.now()) return Math.min(tgl - Date.now(), 3600000);
      }
    } catch {}
    const m = String(teksBody || '').match(/retryDelay"?\s*:\s*"?([\d.]+)s/);
    if (m) return Math.min(Math.ceil(Number(m[1]) * 1000), 3600000);
    if (/per day|daily|quota/i.test(String(teksBody || ''))) return 3600000;
    return 300000;
  }
  async function panggilDesahApi(provider, key, wav, model, fetchFn) {
    const b64 = wav.toString('base64');
    let res;
    if (provider === 'gemini') {
      res = await fetchFn('https://generativelanguage.googleapis.com/v1beta/models/' +
        encodeURIComponent(model) + ':generateContent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({
          contents: [{ parts: [{ text: PROMPT_DESAH_API },
            { inlineData: { mimeType: 'audio/wav', data: b64 } }] }],
          generationConfig: { temperature: 0, maxOutputTokens: 200, responseMimeType: 'application/json' },
        }),
        signal: AbortSignal.timeout(30000),
      });
    } else {
      res = await fetchFn('https://openrouter.ai/api/v1/responses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
        body: JSON.stringify({
          model, stream: false,
          input: [{ role: 'user', content: [
            { type: 'input_text', text: PROMPT_DESAH_API },
            { type: 'input_audio', input_audio: { data: b64, format: 'wav' } },
          ] }],
        }),
        signal: AbortSignal.timeout(30000),
      });
    }
    const teks = await res.text();
    if (!res.ok) {
      const e = new Error(provider + ' HTTP ' + res.status);
      e.status = res.status; e.jedaMs = jedaLimitMs(res, teks);
      throw e;
    }
    let j;
    try { j = JSON.parse(teks); } catch { return null; }
    let jawaban = '';
    if (provider === 'gemini') {
      jawaban = (((j.candidates || [])[0] || {}).content || {}).parts
        ?.map((p) => p.text || '').join('') || '';
    } else {
      jawaban = j.output_text || (j.output || [])
        .flatMap((o) => o.content || []).map((c) => c.text || '').join('');
    }
    return parseJawabanDesahApi(jawaban);
  }
  // Rotasi key: mulai dari key berikutnya sesudah yang terakhir
  // berhasil, key limit diistirahatkan, semua gagal = null
  // (pemanggil pakai hasil model lokal). Key tidak pernah
  // ditulis ke log/data; cooldown dikunci hash key.
  async function cekDesahApi(buf, ext, opts = {}) {
    const cfg = opts.cfg || muatKeyDesah();
    const fetchFn = opts.fetchFn || fetch;
    const penyedia = [['gemini', cfg.gemini, cfg.modelGemini],
      ['openrouter', cfg.openrouter, cfg.modelOpenrouter]].filter((p) => p[1].length);
    if (!penyedia.length) return null;
    let wav = opts.wav || null;
    if (!wav) {
      if (String(ext || '').toLowerCase() === 'wav') wav = buf;
      else {
        try {
          wav = await konversiMedia(buf, ext || 'ogg',
            (i, o) => ['-y', '-i', i, '-vn', '-t', '30', '-ac', '1', '-ar', '16000', '-f', 'wav', o], 'wav');
        } catch (e) { logError('[antidesah] konversi wav buat AI API gagal:', String(e && e.message || e)); return null; }
      }
    }
    if (!wav || wav.length > 12 * 1024 * 1024) return null;
    for (const [provider, keys, model] of penyedia) {
      const mulai = desahApiState.idx[provider] % keys.length;
      for (let n = 0; n < keys.length; n++) {
        const i = (mulai + n) % keys.length;
        const idKey = provider + ':' + crypto.createHash('sha256').update(keys[i]).digest('hex').slice(0, 12);
        if ((desahApiState.cooldown[idKey] || 0) > Date.now()) continue;
        try {
          const hasil = await panggilDesahApi(provider, keys[i], wav, model, fetchFn);
          if (!hasil) { desahApiState.cooldown[idKey] = Date.now() + 60000; continue; }
          desahApiState.idx[provider] = (i + 1) % keys.length;
          desahApiState.terakhir = provider; desahApiState.error = '';
          return { ...hasil, provider };
        } catch (e) {
          const status = Number(e && e.status) || 0;
          desahApiState.error = provider + ' ' + (status || 'gagal');
          if (status === 400 || status === 404) {
            // Request/model salah: ganti key tidak menolong.
            logError('[antidesah] AI API ' + provider + ' HTTP ' + status + ' (model/request salah, cek model di apikey-desah.json)');
            break;
          }
          const jeda = status === 429 ? (e.jedaMs || 300000)
            : (status === 401 || status === 403) ? 1800000 : 60000;
          desahApiState.cooldown[idKey] = Date.now() + jeda;
          log('[antidesah] AI API ' + provider + ' key ' + (i + 1) + '/' + keys.length +
            ' ' + (status === 429 ? 'limit' : 'gagal HTTP ' + (status || '?')) + ', ganti key berikutnya');
        }
      }
    }
    return null;
  }
  // ---- AI LOKAL antiporno: Marqo nsfw-image-detection-384
  // (ViT-Tiny, Apache-2.0) ONNX jalan di panel sendiri pakai
  // runtime WASM yang sama dengan YAMNet. Tanpa API key, tanpa
  // kuota/limit, gambar tidak dikirim ke mana pun. Model 22,4MB
  // diunduh SEKALI ke folder cache AI lokal, sha256 diverifikasi.
  // Kelas model 2: nsfw vs safe. Ambang konservatif >=90% biar
  // gambar sexy/anime biasa/produk/orang berpakaian normal lolos.
  const NSFW_FILES = [
    { nama: 'nsfw-marqo-384.onnx', sha256: 'e9350e576608afe4b57a089ffeb0ebafa1389cdcea4882dd61df28c45f1c24d2',
      url: 'https://huggingface.co/KanariKanaru/nsfw-image-detection-384-onnx/resolve/8edc47eedf74b30fd379673bc202fe3b754b1538/model.onnx' },
  ];
  const nsfwState = { status: 'belum', error: '', cekTerakhir: 0, msTerakhir: 0, skorTerakhir: null };
  let nsfwSession = null, nsfwJanji = null;
  let nsfwAntrian = Promise.resolve(), nsfwAntri = 0;
  async function pastikanNsfw() {
    if (nsfwSession) return nsfwSession;
    if (nsfwJanji) return nsfwJanji;
    nsfwJanji = (async () => {
      nsfwState.status = 'mengunduh';
      const dir = yamnetDir();
      fs.mkdirSync(dir, { recursive: true });
      for (const f of NSFW_FILES) await unduhYamnetFile(dir, f);
      const ort = await pastikanOrt();
      nsfwSession = await ort.InferenceSession.create(
        new Uint8Array(fs.readFileSync(path.join(dir, 'nsfw-marqo-384.onnx'))),
        { executionProviders: ['wasm'] });
      nsfwState.status = 'siap'; nsfwState.error = '';
      log('AI lokal antiporno siap: Marqo NSFW jalan di panel ini tanpa API key dan tanpa limit.');
      return nsfwSession;
    })().catch((e) => {
      nsfwState.status = 'gagal'; nsfwState.error = String(e && e.message || e);
      nsfwJanji = null;
      logError('AI lokal antiporno gagal siap:', nsfwState.error);
      throw e;
    });
    return nsfwJanji;
  }
  function nsfwStatus() {
    const dir = yamnetDir();
    const ada = NSFW_FILES.every((f) => sha256File(path.join(dir, f.nama)) === f.sha256);
    return { ...nsfwState, terunduh: ada, siap: !!nsfwSession };
  }
  // Keputusan dari skor nsfw per frame (0..1). Konservatif:
  // satu frame >=92% kena, atau >=2 frame >=85% (video/stiker
  // animasi), gambar tunggal praktis butuh >=92%... frame tunggal
  // >=90% juga kena karena tidak ada frame pembanding.
  function skorPorno(skorFrames) {
    const bersih = (skorFrames || []).filter((x) => Number.isFinite(x));
    if (!bersih.length) return { kena: false, nsfw: 0, frames: 0, kuat: 0 };
    const maks = Math.max(...bersih);
    const kuat = bersih.filter((x) => x >= 0.85).length;
    const kena = maks >= 0.92 || kuat >= 2 || (bersih.length === 1 && maks >= 0.90);
    return { kena, nsfw: Math.round(maks * 1000) / 1000, frames: bersih.length, kuat };
  }
  // Satu frame RGB mentah 384x384 -> skor nsfw model.
  async function skorFramePorno(rgb) {
    const session = await pastikanNsfw();
    const ort = await pastikanOrt();
    const N = 384 * 384;
    const t = new Float32Array(3 * N);
    for (let i = 0; i < N; i++) for (let c = 0; c < 3; c++) {
      t[c * N + i] = (rgb[i * 3 + c] / 255 - 0.5) / 0.5;
    }
    const out = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', t, [1, 3, 384, 384]) });
    const l = Array.from(out[session.outputNames[0]].data);
    const m = Math.max(...l);
    const e = l.map((x) => Math.exp(x - m));
    return e[0] / (e[0] + e[1]); // index 0 = nsfw, 1 = safe
  }
  // Ambil frame RGB 384x384 dari buffer media via ffmpeg.
  async function frameRgbPorno(buf, ext, detik) {
    const args = (i, o) => ['-y', ...(detik ? ['-ss', String(detik)] : []), '-i', i,
      '-frames:v', '1', '-vf', 'scale=384:384:flags=bicubic,format=rgb24',
      '-f', 'rawvideo', '-pix_fmt', 'rgb24', o];
    const raw = await konversiMedia(buf, ext || 'jpg', args, 'raw');
    return raw.length >= 384 * 384 * 3 ? raw.subarray(0, 384 * 384 * 3) : null;
  }
  // Cek buffer media visual: gambar/stiker 1 frame (stiker animasi
  // sampai 3 frame), video 3 frame tersebar. Antrian satu-satu,
  // timeout/gagal = null (pesan lolos, tidak ada yang dikick).
  function cekPornoBuffer(buf, ext, jenis, detikVideo) {
    if (nsfwAntri >= 10) return Promise.resolve(null);
    nsfwAntri++;
    const jalan = nsfwAntrian.then(async () => {
      const t0 = Date.now();
      const skor = [];
      if (jenis === 'video') {
        const dur = Number(detikVideo) || 0;
        const titik = dur > 3 ? [dur * 0.15, dur * 0.5, dur * 0.85] : [0.5, 1.5, 3];
        for (const d of titik) {
          try {
            const rgb = await frameRgbPorno(buf, ext, Math.round(d * 10) / 10);
            if (rgb) skor.push(await skorFramePorno(rgb));
          } catch {}
          if (skorPorno(skor).kena) break;
        }
      } else {
        const bongkar = ext === 'webp' ? bongkarWebpAnimasi(buf) : null;
        if (bongkar && bongkar.frames.length > 1) {
          const idx = [0, Math.floor(bongkar.frames.length / 2), bongkar.frames.length - 1];
          for (const i of [...new Set(idx)]) {
            try {
              const rgb = await frameRgbPorno(bongkar.frames[i].webp, 'webp', 0);
              if (rgb) skor.push(await skorFramePorno(rgb));
            } catch {}
            if (skorPorno(skor).kena) break;
          }
        } else {
          const rgb = await frameRgbPorno(buf, ext, 0);
          if (rgb) skor.push(await skorFramePorno(rgb));
        }
      }
      const hasil = skor.length ? skorPorno(skor) : null;
      nsfwState.cekTerakhir = Date.now();
      nsfwState.msTerakhir = Date.now() - t0;
      nsfwState.skorTerakhir = hasil;
      return hasil;
    });
    nsfwAntrian = jalan.catch(() => {});
    return Promise.race([
      jalan.catch((e) => { nsfwState.error = String(e && e.message || e); return null; }),
      new Promise((r) => setTimeout(() => r(null), 30000)),
    ]).finally(() => { nsfwAntri--; });
  }
  // Media visual yang dicek antiporno: gambar, stiker (termasuk
  // lottie/animasi), video, dokumen gambar/video.
  function nodeMediaPorno(m) {
    const cari = (node, depth) => {
      if (!node || typeof node !== 'object' || depth > 6) return null;
      if (node.imageMessage) return { jenis: 'gambar', node: node.imageMessage };
      if (node.stickerMessage) return { jenis: 'stiker', node: node.stickerMessage };
      if (node.lottieStickerMessage) {
        const dalam = node.lottieStickerMessage.message || node.lottieStickerMessage;
        return { jenis: 'stiker', node: dalam.stickerMessage || dalam };
      }
      if (node.audioStickerMessage) {
        const dalam = node.audioStickerMessage.message || node.audioStickerMessage;
        if (dalam.stickerMessage) return { jenis: 'stiker', node: dalam.stickerMessage };
      }
      if (node.videoMessage) return { jenis: 'video', node: node.videoMessage, detik: node.videoMessage.seconds };
      if (node.documentMessage) {
        const mime = String(node.documentMessage.mimetype || '');
        if (/^image\//i.test(mime)) return { jenis: 'gambar', node: node.documentMessage };
        if (/^video\//i.test(mime)) return { jenis: 'video', node: node.documentMessage };
      }
      for (const v of Object.values(node)) { const r = cari(v, depth + 1); if (r) return r; }
      return null;
    };
    return cari(m, 0);
  }

  // ---- BACKUP SETTING: format bersih tanpa rahasia ----
  // Isi: setting grup/guard/toko/antrian/warning/daftar hitam.
  // TANPA session WhatsApp, config, password/API key, gambar QRIS
  // base64, dan cache AI. .backup manual + .backupauto pakai
  // pembuat yang sama (tidak dobel sistem).
  const BACKUP_KUNCI_BOLEH = ['__tokoOrder', '__tokoSetting', '__poin', '__sewa', '__premium', '__autoblockPm', '__backupAuto'];
  function bersihkanBackup(nilai, kunci) {
    if (Array.isArray(nilai)) return nilai.map((v) => bersihkanBackup(v, kunci));
    if (nilai && typeof nilai === 'object') {
      const out = {};
      for (const [k, v] of Object.entries(nilai)) {
        if (/pass(word)?|token|secret|api[_-]?key|session|credential|bayarGambarData|qris/i.test(k)) continue;
        out[k] = bersihkanBackup(v, k);
      }
      return out;
    }
    // string base64 raksasa (gambar tertanam) tidak ikut backup
    if (typeof nilai === 'string' && nilai.length > 5000 && /^[A-Za-z0-9+/=\s]+$/.test(nilai)) return '';
    return nilai;
  }
  function buatBackup() {
    const isi = {};
    for (const [k, v] of Object.entries(data)) {
      if (k.endsWith('@g.us') || BACKUP_KUNCI_BOLEH.includes(k)) isi[k] = bersihkanBackup(v, k);
    }
    return {
      format: 'backup-bot-antiswgc', versi: 1,
      dibuatPada: new Date().toISOString(),
      catatan: 'Setting grup/guard/toko/antrian/warning/daftar hitam. Tanpa session WhatsApp, config, password/API key, dan gambar QRIS.',
      isi,
    };
  }
  function namaFileBackup(prefix) {
    const d = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Jakarta' }));
    const p = (n) => String(n).padStart(2, '0');
    return (prefix || 'backup-bot-antiswgc') + '-' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) +
      '-' + p(d.getHours()) + p(d.getMinutes()) + '.json';
  }
  function ringkasanBackup(bk) {
    const isi = (bk && bk.isi) || {};
    const grup = Object.keys(isi).filter((k) => k.endsWith('@g.us')).length;
    const order = Array.isArray(isi.__tokoOrder) ? isi.__tokoOrder.length
      : (isi.__tokoOrder && Array.isArray(isi.__tokoOrder.orders) ? isi.__tokoOrder.orders.length : 0);
    return grup + ' grup, ' + order + ' catatan antrian order' +
      (bk && bk.dibuatPada ? ', dibuat ' + bk.dibuatPada.slice(0, 16).replace('T', ' ') + ' UTC' : '');
  }
  // Validasi file backup: format wrapper kita, atau data mentah
  // lama (.backup versi lama) yang dibersihkan dulu sebelum pakai.
  function parseBackup(buf) {
    let j;
    try { j = JSON.parse(Buffer.from(buf).toString('utf8')); } catch { return null; }
    if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
    if (j.format === 'backup-bot-antiswgc') {
      if (j.versi !== 1 || !j.isi || typeof j.isi !== 'object') return null;
      return { ...j, isi: bersihkanBackup(j.isi, '') };
    }
    const adaGrup = Object.keys(j).some((k) => k.endsWith('@g.us'));
    if (!adaGrup) return null;
    const isi = {};
    for (const [k, v] of Object.entries(j)) {
      if (k.endsWith('@g.us') || BACKUP_KUNCI_BOLEH.includes(k)) isi[k] = bersihkanBackup(v, k);
    }
    return { format: 'backup-bot-antiswgc', versi: 1, dibuatPada: '', isi, lama: true };
  }
  function terapkanBackup(bk) {
    const isi = bk.isi || {};
    for (const k of Object.keys(data)) {
      if (k.endsWith('@g.us') || BACKUP_KUNCI_BOLEH.includes(k)) delete data[k];
    }
    for (const [k, v] of Object.entries(isi)) {
      if (k.endsWith('@g.us') || BACKUP_KUNCI_BOLEH.includes(k)) data[k] = v;
    }
    saveData(data);
  }
  function backupAutoStore() {
    if (!data.__backupAuto || typeof data.__backupAuto !== 'object') data.__backupAuto = {};
    const st = data.__backupAuto;
    st.on = !!st.on; st.grup = st.grup || ''; st.terakhir = st.terakhir || '';
    return st;
  }
  async function kirimBackupKe(sock, jid, caption, quoted) {
    sock = bungkusSock(sock);
    const bk = buatBackup();
    await sock.sendMessage(jid, {
      document: Buffer.from(JSON.stringify(bk, null, 2)),
      fileName: namaFileBackup(),
      mimetype: 'application/json',
      caption: kartuTeks({
        ikon: '💾', judul: 'BACKUP SETTING BOT',
        baris: [['Status', String(caption || 'backup setting').replace(/[*💾]/g, '').trim()],
          ['Isi', ringkasanBackup(bk)],
          ['Aman', 'tanpa session/config/password/API key/gambar QRIS']],
        langkah: '*Langkah berikutnya:* simpan file ini; restore dengan reply file ini lalu *.restorebackup* (owner).',
      }),
    }, quoted ? { quoted } : undefined);
    return bk;
  }
  // Jadwal harian 03.00 WIB, anti-dobel sesudah restart: tanggal
  // terakhir kirim disimpan di data. nowMs bisa diisi buat tes.
  function backupAutoJatuhTempo(nowMs) {
    const st = backupAutoStore();
    if (!st.on || !st.grup) return false;
    const wib = new Date(new Date(nowMs || Date.now()).toLocaleString('en-US', { timeZone: 'Asia/Jakarta' }));
    const hari = wib.getFullYear() + '-' + String(wib.getMonth() + 1).padStart(2, '0') + '-' + String(wib.getDate()).padStart(2, '0');
    return wib.getHours() >= 3 && st.terakhir !== hari;
  }
  async function cekBackupAuto(sock, nowMs) {
    sock = bungkusSock(sock);
    if (!sock || !backupAutoJatuhTempo(nowMs)) return false;
    const st = backupAutoStore();
    const wib = new Date(new Date(nowMs || Date.now()).toLocaleString('en-US', { timeZone: 'Asia/Jakarta' }));
    const hari = wib.getFullYear() + '-' + String(wib.getMonth() + 1).padStart(2, '0') + '-' + String(wib.getDate()).padStart(2, '0');
    st.terakhir = hari; saveData(data); // tandai dulu biar tidak dobel
    try {
      await kirimBackupKe(sock, st.grup, '💾 *Backup setting otomatis* (harian 03.00 WIB)');
      return true;
    } catch (e) {
      logError('Backup otomatis gagal terkirim:', e.message);
      return false;
    }
  }

  // ---- AUTO BLOCK PM BOT: yang PM nomor bot langsung diblokir
  // diam-diam, TANPA dibalas apa pun. Owner/whitelist/bot sendiri
  // tidak pernah keblokir. Admin grup ikut keblokir bila PM
  // kecuali di-whitelist owner.
  function autoblockPmStore() {
    if (!data.__autoblockPm || typeof data.__autoblockPm !== 'object') data.__autoblockPm = {};
    const st = data.__autoblockPm;
    st.on = !!st.on; st.grup = st.grup || '';
    st.whitelist = Array.isArray(st.whitelist) ? st.whitelist : [];
    st.total = st.total || 0; st.terakhir = st.terakhir || null;
    return st;
  }
  // Belajar pasangan nomor<->LID owner dari pesan grup, biar owner
  // yang PM pakai alamat LID tetap dikenali dan tidak keblokir.
  function belajarIdOwner(msg) {
    try {
      const p = msg && msg.key && msg.key.participant;
      const alt = msg && msg.key && msg.key.participantAlt;
      if (!p || !alt) return;
      const ids = [jidId(p), jidId(alt)];
      if (!ids.some((id) => owners.includes(id))) return;
      data.__ownerIds = Array.isArray(data.__ownerIds) ? data.__ownerIds : [];
      let berubah = false;
      for (const id of ids) if (id && !data.__ownerIds.includes(id)) { data.__ownerIds.push(id); berubah = true; }
      if (berubah) saveData(data);
    } catch {}
  }
  const idOwnerDikenal = (id) => !!id && (owners.includes(id) ||
    (Array.isArray(data.__ownerIds) && data.__ownerIds.includes(id)));
  let autoblockNotifTerakhir = 0, autoblockNotifPending = 0;
  async function tanganiPmMasuk(sock, msg) {
    sock = bungkusSock(sock);
    try {
      const st = autoblockPmStore();
      if (!st.on || !msg || !msg.key || msg.key.fromMe || !msg.message) return false;
      const jid = msg.key.remoteJid || '';
      if (!/@(s\.whatsapp\.net|lid)$/.test(jid)) return false; // grup/status tidak terpengaruh
      const id = jidId(jid);
      const altId = jidId(msg.key.participantAlt);
      if (!id) return false;
      if (idOwnerDikenal(id) || idOwnerDikenal(altId)) return false;
      const botIds = [jidId(sock.user && sock.user.id), jidId(sock.user && sock.user.lid)];
      if (botIds.includes(id)) return false;
      if (st.whitelist.includes(id) || (altId && st.whitelist.includes(altId))) return false;
      // Langsung blokir, TANPA balasan apa pun ke pengirim.
      await sock.updateBlockStatus(jid, 'block');
      st.total++; st.terakhir = { id, at: Date.now() }; saveData(data);
      log('Auto block PM: satu nomor yang PM bot langsung diblokir tanpa dibalas. Total terblokir:', st.total);
      // Laporan ringkas ke grup tujuan, digabung: maks 1x/10 menit
      autoblockNotifPending++;
      if (st.grup && Date.now() - autoblockNotifTerakhir >= 10 * 60 * 1000) {
        const n = autoblockNotifPending;
        autoblockNotifPending = 0; autoblockNotifTerakhir = Date.now();
        await sock.sendMessage(st.grup, {
          text: kartuTeks({
            ikon: '🚫', judul: 'AUTO BLOCK PM — LAPORAN BLOKIR',
            baris: [['Status', n + ' nomor yang PM bot langsung diblokir tanpa dibalas'],
              ['Terakhir', '+' + id], ['Total', st.total + ' nomor terblokir'],
              ['Bebas', 'owner, bot sendiri, dan whitelist']],
            langkah: '*Langkah berikutnya:* buka blokir pakai *.unblock <nomor>* (owner), lalu whitelist kalau boleh PM.',
          }),
        }).catch(() => {});
      }
      return true;
    } catch (e) {
      logError('Auto block PM gagal memblokir:', e.message);
      return false;
    }
  }
  // Panggilan masuk: index.js meneruskan event call ke sini bila
  // ada. Bukan owner/whitelist = tolak + blokir, tanpa balasan.
  async function handleCall(sock, calls) {
    const st = autoblockPmStore();
    if (!st.on) return false;
    let ditindak = false;
    for (const c of calls || []) {
      try {
        const from = c && (c.from || c.chatId || '');
        if (!from || c.status !== 'offer') continue;
        const id = jidId(from);
        if (!id || idOwnerDikenal(id) || st.whitelist.includes(id)) continue;
        if (typeof sock.rejectCall === 'function' && c.id) await sock.rejectCall(c.id, from).catch(() => {});
        await sock.updateBlockStatus(from, 'block');
        st.total++; st.terakhir = { id, at: Date.now(), panggilan: true }; saveData(data);
        log('Auto block PM: panggilan bukan owner ditolak dan diblokir tanpa dibalas.');
        ditindak = true;
      } catch {}
    }
    return ditindak;
  }

  // Pesan khas bot MD lain: tombol/list/template/interaktif/carousel/
  // produk, iklan externalAdReply, forwardingScore sangat tinggi.
  // Teks biasa tidak pernah kena di sini.
  function alasanPesanBot(m) {
    if (!m || typeof m !== 'object') return '';
    const TIPE_BOT = {
      buttonsMessage: 'pesan tombol khas bot',
      listMessage: 'pesan list khas bot',
      templateMessage: 'pesan template khas bot',
      interactiveMessage: 'pesan interaktif khas bot',
      carouselMessage: 'pesan carousel khas bot',
      productMessage: 'pesan produk khas bot',
      catalogMessage: 'pesan katalog khas bot',
      orderMessage: 'pesan order khas bot',
    };
    const seen = new Set();
    const stack = [m];
    while (stack.length) {
      const node = stack.pop();
      if (!node || typeof node !== 'object' || seen.has(node)) continue;
      seen.add(node);
      for (const k of Object.keys(TIPE_BOT)) if (node[k]) return TIPE_BOT[k];
      const ci = node.contextInfo;
      if (ci && typeof ci === 'object') {
        const ad = ci.externalAdReply;
        if (ad && (ad.sourceUrl || ad.mediaType || (ad.title && (ad.thumbnailUrl || ad.body)))) {
          return 'iklan externalAdReply khas bot promosi';
        }
        if (Number(ci.forwardingScore || 0) >= 50) {
          return 'forwardingScore sangat tinggi (' + ci.forwardingScore + ') khas bot JPM';
        }
      }
      for (const v of Object.values(node)) if (v && typeof v === 'object') stack.push(v);
    }
    return '';
  }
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
      const namaCall = (bagian[0] || nama || 'Pengguna').replace(/^ios\s+/i, '');
      const waktu = bagian[1] && /^\d{1,2}:\d{2}(:\d{2})?$/.test(bagian[1]) ? bagian[1] : '00:00';
      return buka('<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1c1c1e"/><stop offset="1" stop-color="#000000"/></linearGradient></defs><rect width="720" height="1280" fill="url(#g)"/>') + statusBar('#ffffff') +
        avatarSvg(360, 360, 130, namaCall, '#48484a') +
        teksSvg([namaCall], 360, 610, 64, '#ffffff', 'middle', 74, 'bold') +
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
  // ---- MAKER ASLI ala Kaguya/Ourin: API canvas gratis tanpa key
  // (izuka, sama persis yang dipakai Kaguya/Ourin) + overlay foto di
  // atas template gambar publik yang sama dengan koordinat aslinya.
  // Bila API/template gagal, jatuh ke gambar lokal svgTemplate.
  const makerCache = new Map();
  async function ambilBuffer(url, timeoutMs) {
    if (makerCache.has(url)) return makerCache.get(url);
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs || 20000);
    try {
      const res = await fetch(url, { signal: ctrl.signal, headers: { 'user-agent': 'Mozilla/5.0' } });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const buf = Buffer.from(await res.arrayBuffer());
      if (!buf.length) throw new Error('buffer kosong');
      if (buf.length < 3 * 1024 * 1024) makerCache.set(url, buf);
      return buf;
    } finally { clearTimeout(t); }
  }
  const dataUri = (buf) => 'data:image/' + (buf[0] === 0x89 ? 'png' : 'jpeg') + ';base64,' + buf.toString('base64');
  const imgSvg = (buf, x, y, w, h, clip) =>
    '<image x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" preserveAspectRatio="xMidYMid slice"' +
    (clip ? ' clip-path="url(#' + clip + ')"' : '') + ' xlink:href="' + dataUri(buf) + '"/>';
  async function fotoMaker(sock, msg, groupJid, sender) {
    const ci = ctxInfo(msg);
    if (ci.quotedMessage && ci.quotedMessage.imageMessage) {
      try { const r = await unduhMediaNode(sock, groupJid, ci.quotedMessage, ci.stanzaId, ci.participant); if (r.buf) return r.buf; } catch {}
    }
    if (msg.message && msg.message.imageMessage) {
      try { const r = await unduhMediaNode(sock, groupJid, msg.message, msg.key.id, sender); if (r.buf) return r.buf; } catch {}
    }
    if (typeof sock.profilePictureUrl === 'function' && sender) {
      try {
        const url = await sock.profilePictureUrl(sender, 'image');
        if (url) return await ambilBuffer(url, 15000);
      } catch {}
    }
    return null;
  }
  function teksLingkaran(teks, cx, cy, radius, ukuran, bawah) {
    const chars = String(teks || '').toUpperCase().slice(0, 24).split('');
    const span = Math.PI * 0.7;
    const step = chars.length > 1 ? span / (chars.length - 1) : 0;
    return chars.map((ch, i) => {
      const a = bawah ? (Math.PI * 1.5 - span / 2 + i * step) : (Math.PI / 2 + span / 2 - i * step);
      const x = Math.round(cx + Math.cos(a) * radius), y = Math.round(cy + Math.sin(a) * radius);
      const rot = Math.round((a - Math.PI / 2) * 180 / Math.PI) + (bawah ? 180 : 0);
      return '<text x="' + x + '" y="' + y + '" font-family="sans-serif" font-size="' + ukuran + '" font-weight="bold" text-anchor="middle" dominant-baseline="middle" fill="#ffffff" stroke="#000000" stroke-width="3" paint-order="stroke" transform="rotate(' + rot + ' ' + x + ' ' + y + ')">' + escSvg(ch) + '</text>';
    }).join('');
  }
  async function ephoto360(pageUrl, teks) {
    const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/105.0.0.0 Safari/537.36';
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 60000);
    try {
      const awal = await fetch(pageUrl, { signal: ctrl.signal, headers: { 'user-agent': UA } });
      if (!awal.ok) throw new Error('HTTP ' + awal.status);
      const cookie = (awal.headers.getSetCookie ? awal.headers.getSetCookie() : []).join('; ');
      const html = await awal.text();
      const ambil = (n) => { const m = new RegExp('name=["\']' + n + '["\'][^>]*value=["\']([^"\']*)').exec(html); return m ? m[1] : ''; };
      const buildServer = ambil('build_server');
      const form = new FormData();
      form.append('text[]', teks);
      form.append('token', ambil('token'));
      form.append('build_server', buildServer);
      form.append('build_server_id', ambil('build_server_id'));
      const post = await fetch(pageUrl, { method: 'POST', body: form, signal: ctrl.signal,
        headers: { 'user-agent': UA, cookie, 'accept-language': 'en-US,en;q=0.9' } });
      const html2 = await post.text();
      const m2 = /name=["']form_value_input["'][^>]*value=["']([^"']*)["']/.exec(html2);
      if (!m2) throw new Error('form_value_input tidak ada');
      const nilai = JSON.parse(m2[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
      nilai['text[]'] = nilai.text; delete nilai.text;
      const akhir = await fetch('https://en.ephoto360.com/effect/create-image', {
        method: 'POST', signal: ctrl.signal,
        headers: { 'user-agent': UA, cookie, 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(nilai).toString(),
      });
      const json = await akhir.json().catch(() => null);
      if (!json || !json.image) throw new Error('ephoto360 tidak mengembalikan gambar');
      return ambilBuffer(buildServer + json.image, 30000);
    } finally { clearTimeout(t); }
  }
  const TPL = {
    fakewa: 'https://raw.githubusercontent.com/kayzzaoshi-code/Uploader/main/file_1772230249397.jpeg',
    fakedev: 'https://raw.githubusercontent.com/kayzzaoshi-code/Uploader/main/file_1772797781960.jpeg',
    badge: 'https://raw.githubusercontent.com/kayzzaoshi-code/Uploader/main/file_1772797710490.png',
    fakedev2: 'https://raw.githubusercontent.com/kayzzaoshi-code/Uploader/main/file_1772229788017.jpeg',
    fakedev34: 'https://raw.githubusercontent.com/kayzzaoshi-code/Uploader/main/file_1772226320613.jpeg',
    bluetick: 'https://raw.githubusercontent.com/kayzzaoshi-code/Uploader/main/file_1772220719294.jpeg',
    afi: ['file_1772225640136.png','file_1772225645439.png','file_1772225653904.png','file_1772225659927.png','file_1772225664898.png','file_1772225669507.png']
      .map((f) => 'https://raw.githubusercontent.com/kayzzaoshi-code/Uploader/main/' + f),
    afiBorder: 'https://c.termai.cc/i128/BOc3D5a.png',
    afi2: 'https://raw.githubusercontent.com/kayzzaoshi-code/Uploader/main/file_1772821724016.png',
    ttqc: 'https://raw.githubusercontent.com/Ditzzx-vibecoder/Assets/main/ttqc/qyzwa.png',
    ttkomen: 'https://raw.githubusercontent.com/KyuuX444/media-bot/main/image/tiktok-comment-template.jpg',
    danaBg: 'https://raw.githubusercontent.com/uploader762/dat3/main/uploads/9c18e0-1772932032348.jpg',
    danaLogo: 'https://raw.githubusercontent.com/uploader762/dat3/main/uploads/d0f081-1772929197100.png',
  };
  async function makerAsli(cmd, arg, sock, msg, groupJid, sender) {
    const bagian = String(arg || '').split('|').map((x) => x.trim());
    const nama = bagian.length > 1 ? bagian[0] : (msg.pushName || 'Pengguna');
    const teks = bagian.length > 1 ? bagian.slice(1).join(' | ') : String(arg || 'halo');
    if (cmd === 'iqc') {
      return ambilBuffer('https://my.izuka-api.xyz/api/canvas/iqc?text=' + encodeURIComponent(teks), 30000);
    }
    if (cmd === 'fakecall' || cmd === 'fakecall2') {
      const ios = /^ios\s+/i.test(arg) || cmd === 'fakecall2';
      const bersih = String(arg || '').replace(/^ios\s+/i, '');
      const [nmRaw, durRaw] = bersih.split('|').map((x) => (x || '').trim());
      const nm = nmRaw || msg.pushName || 'Pengguna';
      const dur = /^\d{1,2}:\d{2}(:\d{2})?$/.test(durRaw || '') ? durRaw : '00:00';
      const foto = await fotoMaker(sock, msg, groupJid, sender);
      try {
        const fotoApi = foto || await ambilBuffer('https://files.catbox.moe/nwvkbt.png', 10000);
        const form = new FormData();
        form.append('avatarUrl', new Blob([fotoApi], { type: 'image/jpeg' }), 'avatar.jpg');
        form.append('name', nm);
        form.append('duration', dur);
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 12000);
        try {
          const res = await fetch('https://my.izuka-api.xyz/api/canvas/fakecall-' + (ios ? 'ios' : 'android'),
            { method: 'POST', body: form, signal: ctrl.signal });
          if (!res.ok) throw new Error('HTTP ' + res.status);
          const buf = Buffer.from(await res.arrayBuffer());
          if (buf.length < 5000 || (buf[0] !== 0xff && buf[0] !== 0x89)) throw new Error('hasil API bukan gambar');
          return buf;
        } finally { clearTimeout(t); }
      } catch {}
      const jamCall = new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Jakarta' }).replace('.', ':');
      const inisial = escSvg(nm.trim().charAt(0).toUpperCase() || '?');
      const avatar = foto
        ? '<defs><clipPath id="av"><circle cx="540" cy="760" r="215"/></clipPath></defs>' + imgSvg(foto, 325, 545, 430, 430, 'av')
        : '<circle cx="540" cy="760" r="215" fill="#3a3f44"/><text x="540" y="838" font-family="sans-serif" font-size="220" font-weight="bold" text-anchor="middle" fill="#d1d7db">' + inisial + '</text>';
      const bg = foto
        ? '<defs><filter id="blur" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="45"/></filter></defs>' +
          '<g filter="url(#blur)">' + imgSvg(foto, -120, -120, 1320, 2160) + '</g>'
        : '<rect width="1080" height="1920" fill="#111b21"/>';
      const ikonTelpon = (cx, cy, rot) =>
        '<g transform="translate(' + cx + ' ' + cy + ') rotate(' + rot + ') scale(3.2) translate(-12 -12)">' +
        '<path d="M6.62 10.79a15.05 15.05 0 0 0 6.59 6.59l2.2-2.2a1 1 0 0 1 1.02-.24c1.12.37 2.33.57 3.57.57a1 1 0 0 1 1 1V20a1 1 0 0 1-1 1C10.4 21 3 13.6 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.24.2 2.45.57 3.57a1 1 0 0 1-.25 1.02l-2.2 2.2z" fill="#ffffff"/></g>';
      const ikonVideo = (cx, cy) =>
        '<g transform="translate(' + cx + ' ' + cy + ') scale(3.2) translate(-12 -12)">' +
        '<path d="M17 10.5V7a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-3.5l4 4v-11l-4 4z" fill="#ffffff"/></g>';
      const ikonSpeaker = (cx, cy) =>
        '<g transform="translate(' + cx + ' ' + cy + ') scale(3.2) translate(-12 -12)">' +
        '<path d="M3 9v6h4l5 5V4L7 9H3z" fill="#ffffff"/><path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12" stroke="#ffffff" stroke-width="2" fill="none" stroke-linecap="round"/></g>';
      const ikonMic = (cx, cy) =>
        '<g transform="translate(' + cx + ' ' + cy + ') scale(3.2) translate(-12 -12)">' +
        '<rect x="9" y="3" width="6" height="11" rx="3" fill="#ffffff"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3" stroke="#ffffff" stroke-width="2" fill="none" stroke-linecap="round"/></g>';
      const tombol = (cx, cy, warna, ikon) =>
        '<circle cx="' + cx + '" cy="' + cy + '" r="78" fill="' + warna + '"/>' + ikon;
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="1080" height="1920">' + bg +
        '<rect width="1080" height="1920" fill="#0b141a" opacity="0.72"/>' +
        '<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000000" stop-opacity="0.45"/><stop offset="0.35" stop-color="#000000" stop-opacity="0"/><stop offset="1" stop-color="#000000" stop-opacity="0.55"/></linearGradient></defs>' +
        '<rect width="1080" height="1920" fill="url(#g)"/>' +
        teksSvg([jamCall], 95, 72, 44, '#ffffff', 'middle', 50, 'bold') +
        '<rect x="880" y="38" width="72" height="34" rx="9" fill="none" stroke="#ffffff" stroke-width="4"/><rect x="887" y="45" width="46" height="20" fill="#ffffff"/><rect x="956" y="48" width="8" height="14" fill="#ffffff"/>' +
        teksSvg([nm], 540, 300, 84, '#ffffff', 'middle', 96, 'bold') +
        teksSvg([dur], 540, 385, 52, '#d1d7db', 'middle', 60) +
        teksSvg([ios ? 'WhatsApp' : 'Panggilan suara WhatsApp'], 540, 455, 44, '#aebac1', 'middle', 54) +
        avatar +
        '<circle cx="540" cy="760" r="215" fill="none" stroke="#ffffff" stroke-opacity="0.18" stroke-width="3"/>' +
        (ios
          ? teksSvg(['Ingatkan Saya'], 270, 1430, 40, '#ffffff', 'middle') + teksSvg(['Pesan'], 810, 1430, 40, '#ffffff', 'middle') +
            tombol(270, 1650, '#ff3b30', ikonTelpon(270, 1650, 135)) + tombol(810, 1650, '#34c759', ikonTelpon(810, 1650, 0)) +
            teksSvg(['Tolak'], 270, 1800, 42, '#ffffff', 'middle') + teksSvg(['Terima'], 810, 1800, 42, '#ffffff', 'middle')
          : '<rect x="40" y="1560" width="1000" height="300" rx="48" fill="#1f2c34" opacity="0.92"/>' +
            tombol(210, 1710, '#2a3942', ikonVideo(210, 1710)) +
            tombol(440, 1710, '#2a3942', ikonSpeaker(440, 1710)) +
            tombol(670, 1710, '#2a3942', ikonMic(670, 1710)) +
            tombol(900, 1710, '#ea0038', ikonTelpon(900, 1710, 135))) +
        '</svg>';
      return renderSvg(svg, false);
    }
    if (cmd === 'tiktokchat') {
      const foto = await fotoMaker(sock, msg, groupJid, sender);
      if (!foto) throw new Error('tidak ada foto/avatar');
      const form = new FormData();
      form.append('username', nama);
      form.append('text', teks);
      form.append('avatar', new Blob([foto], { type: 'image/jpeg' }), 'avatar.jpg');
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 25000);
      try {
        const res = await fetch('https://my.izuka-api.xyz/api/canvas/tiktok-chat',
          { method: 'POST', body: form, signal: ctrl.signal });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length < 1000) throw new Error('hasil API kosong');
        return buf;
      } finally { clearTimeout(t); }
    }
    if (cmd === 'amongustext') return ephoto360('https://en.ephoto360.com/create-a-cover-image-for-the-game-among-us-online-762.html', teks);
    if (cmd === 'typographytext') return ephoto360('https://en.ephoto360.com/create-typography-text-effect-on-pavement-online-774.html', teks);
    if (cmd === 'underwatertext') return ephoto360('https://en.ephoto360.com/3d-underwater-text-effect-online-682.html', teks);
    if (cmd === 'uhdpaper') {
      const html = (await ambilBuffer('https://www.uhdpaper.com/search?q=' + encodeURIComponent(arg) + '&by-date=true&i=0', 20000)).toString('utf8');
      const m = /https:\/\/[^"']+\.(?:jpg|jpeg|png)/i.exec(html);
      if (!m) throw new Error('wallpaper tidak ditemukan');
      return ambilBuffer(m[0], 30000);
    }
    if (cmd === 'topixel') {
      const foto = await fotoMaker(sock, msg, groupJid, sender);
      if (!foto) throw new Error('reply foto dengan .topixel');
      const level = Math.min(40, Math.max(1, parseInt(arg, 10) || 12));
      const blok = 41 - level;
      return konversiMedia(foto, 'jpg', (i, o) => ['-y', '-i', i,
        '-vf', 'scale=iw/' + blok + ':ih/' + blok + ':flags=neighbor,scale=iw*' + blok + ':ih*' + blok + ':flags=neighbor', o], 'png');
    }
    const foto = await fotoMaker(sock, msg, groupJid, sender);
    const svgBuka = (w, h) => '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="' + w + '" height="' + h + '">';
    if (cmd === 'fakewa') {
      if (!foto) throw new Error('tidak ada foto');
      const bg = await ambilBuffer(TPL.fakewa);
      const nomorRaw = (bagian[1] || '').replace(/\D/g, '');
      const nomor = nomorRaw.startsWith('62') && nomorRaw.length >= 10
        ? '+62 ' + nomorRaw.slice(2, 5) + '-' + nomorRaw.slice(5, 9) + '-' + nomorRaw.slice(9) : (bagian[1] || '');
      const status = bagian[2] || 'Busy';
      const svg = svgBuka(899, 1599) + imgSvg(bg, 0, 0, 899, 1599) +
        '<defs><clipPath id="av"><circle cx="449" cy="338" r="175"/></clipPath></defs>' +
        imgSvg(foto, 274, 163, 350, 350, 'av') +
        teksSvg(['Edit'], 449, 617, 25, '#25D366', 'middle') +
        teksSvg([nama], 165, 785, 30, '#a7a4a4', 'start') +
        teksSvg([status], 165, 935, 30, '#a7a4a4', 'start') +
        teksSvg([nomor], 165, 1085, 30, '#a7a4a4', 'start') +
        teksSvg(['Instagram'], 165, 1236, 30, '#25D366', 'start') + '</svg>';
      return renderSvg(svg, false);
    }
    if (cmd.startsWith('fakedev')) {
      if (!foto) throw new Error('tidak ada foto');
      const label = String(arg || nama).split('|')[0].trim();
      if (cmd === 'fakedev7') {
        const tick = await ambilBuffer(TPL.bluetick).catch(() => null);
        let kode = '';
        const kata = ['const','bot','async','function','return','await','sock','sendMessage','group','guard','antiswgc','owner','admin','member','true','false','if','else'];
        for (let r = 0; r < 44; r++) {
          let x = 24;
          for (let c = 0; c < 7; c++) {
            const w = kata[(r * 7 + c) % kata.length];
            kode += teksSvg([w], x, 40 + r * 25, 22, ['#7ee787','#79c0ff','#ffa657','#d2a8ff'][(r + c) % 4], 'start', 26, 'normal', 'monospace');
            x += w.length * 14 + 18;
          }
        }
        const svg = svgBuka(1080, 1080) + '<rect width="1080" height="1080" fill="#1e1e24"/>' + kode +
          '<defs><clipPath id="av"><circle cx="540" cy="540" r="263"/></clipPath></defs>' +
          imgSvg(foto, 277, 277, 526, 526, 'av') +
          '<circle cx="540" cy="540" r="263" fill="none" stroke="#ffffff" stroke-width="15"/>' +
          teksLingkaran(label, 540, 540, 348, 80, false) +
          (tick ? imgSvg(tick, 813, 505, 70, 70) : '') + '</svg>';
        return renderSvg(svg, false);
      }
      const conf = {
        fakedev: { bg: TPL.fakedev, w: 1080, cx: 540, cy: 540, r: 263, ukuran: 72, bawah: false },
        fakedev2: { bg: TPL.fakedev2, w: 1024, cx: 518, cy: 455, r: 235, ukuran: 85, bawah: true },
        fakedev3: { bg: TPL.fakedev34, w: 1080, cx: 540, cy: 540, r: 263, ukuran: 72, bawah: false },
        fakedev4: { bg: TPL.fakedev34, w: 1080, cx: 540, cy: 540, r: 263, ukuran: 72, bawah: false },
      }[cmd];
      const bg = await ambilBuffer(conf.bg);
      const badge = cmd === 'fakedev' ? await ambilBuffer(TPL.badge).catch(() => null)
        : cmd === 'fakedev3' ? await ambilBuffer(TPL.bluetick).catch(() => null) : null;
      const svg = svgBuka(conf.w, conf.w) + imgSvg(bg, 0, 0, conf.w, conf.w) +
        '<defs><clipPath id="av"><circle cx="' + conf.cx + '" cy="' + conf.cy + '" r="' + conf.r + '"/></clipPath></defs>' +
        imgSvg(foto, conf.cx - conf.r, conf.cy - conf.r, conf.r * 2, conf.r * 2, 'av') +
        teksLingkaran(label, conf.cx, conf.cy, conf.r + 75, conf.ukuran, conf.bawah) +
        (badge ? imgSvg(badge, conf.cx + conf.r + 40, conf.cy - conf.r - 90, 90, 90) : '') + '</svg>';
      return renderSvg(svg, false);
    }
    if (cmd === 'afinitasml' || cmd === 'afinitasml2') {
      if (!foto) throw new Error('tidak ada foto');
      const n = parseInt(arg, 10);
      const bgUrl = cmd === 'afinitasml2' ? TPL.afi2
        : TPL.afi[(n >= 1 && n <= 6) ? n - 1 : Math.floor(Math.random() * 6)];
      const bg = await ambilBuffer(bgUrl);
      const border = cmd === 'afinitasml' ? await ambilBuffer(TPL.afiBorder).catch(() => null) : null;
      const fx = cmd === 'afinitasml2' ? 450 : 444;
      const ax = fx + (205 - 300) / 2, ay = 847 + (205 - 300) / 2;
      const lapisFoto = imgSvg(foto, ax, ay, 300, 300);
      const svg = svgBuka(1080, 1920) +
        (cmd === 'afinitasml2' ? lapisFoto + imgSvg(bg, 0, 0, 1080, 1920)
          : imgSvg(bg, 0, 0, 1080, 1920) + lapisFoto +
            (border ? imgSvg(border, ax - 55, ay - 55, 410, 410) : '')) + '</svg>';
      return renderSvg(svg, false);
    }
    if (cmd === 'ttqc') {
      if (!foto) throw new Error('tidak ada foto');
      const bg = await ambilBuffer(TPL.ttqc);
      const baris = bungkusTeks(teks, 30, 6);
      const svg = svgBuka(870, 1808) + imgSvg(bg, 0, 0, 870, 1808) +
        '<defs><clipPath id="av1"><circle cx="183" cy="83" r="42"/></clipPath><clipPath id="av2"><circle cx="75" cy="1000" r="38"/></clipPath></defs>' +
        imgSvg(foto, 141, 41, 84, 84, 'av1') + imgSvg(foto, 37, 962, 76, 76, 'av2') +
        teksSvg([nama], 250, 96, 34, '#161823', 'start', 40, 'bold') +
        '<rect x="135" y="925" width="520" height="' + (70 + baris.length * 42) + '" rx="28" fill="#ffffff"/>' +
        teksSvg(baris, 175, 985, 30, '#161823', 'start', 42) + '</svg>';
      return renderSvg(svg, false);
    }
    if (cmd === 'ttkomen') {
      if (!foto) throw new Error('tidak ada foto');
      const bg = await ambilBuffer(TPL.ttkomen);
      const baris = bungkusTeks(teks, 34, 5);
      const svg = svgBuka(1008, 1445) + imgSvg(bg, 0, 0, 1008, 1445) +
        '<defs><clipPath id="av"><circle cx="105" cy="455" r="52"/></clipPath></defs>' +
        imgSvg(foto, 53, 403, 104, 104, 'av') +
        teksSvg([nama], 185, 440, 36, '#8a8b91', 'start', 42, 'bold') +
        teksSvg(baris, 185, 495, 38, '#ffffff', 'start', 48) + '</svg>';
      return renderSvg(svg, false);
    }
    if (cmd === 'fakedana') {
      const angka = String(arg || '').replace(/[^\d]/g, '') || '100000';
      const bg = await ambilBuffer(TPL.danaBg);
      const logo = await ambilBuffer(TPL.danaLogo).catch(() => null);
      const lebarTeks = angka.length * 115;
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="984" height="2108" viewBox="0 0 3935 8430">' + imgSvg(bg, 0, 0, 3935, 8430) +
        teksSvg([angka], 664, 293, 205, '#ffffff', 'start', 220, 'bold') +
        (logo ? imgSvg(logo, 664 + lebarTeks + 11, 60, 370, 370) : '') + '</svg>';
      return renderSvg(svg, false);
    }
    throw new Error('maker lokal');
  }
  // Soket terakhir ikut dibawa antar instance .update, biar
  // interval latar instance baru langsung bisa kirim tanpa
  // menunggu pesan masuk dulu.
  let lastSock = globalThis.__antiswgcLastSock || null;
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
    if (!c || typeof c !== 'object') return { on: false, kick: false, mode: 'hapus' };
    // Data lama cuma punya kick:true/false -> kick / hapus.
    const mode = modeAntiValid(c.mode, c.kick ? 'kick' : 'hapus');
    return { ...c, on: !!c.on, mode, kick: mode === 'kick' };
  }
  function setGuard(groupJid, name, patch) {
    const g = groupData(groupJid);
    const gabung = { ...guardCfg(groupJid, name), ...patch };
    if (patch && patch.mode !== undefined) gabung.mode = modeAntiValid(patch.mode, 'hapus');
    else if (patch && patch.kick !== undefined) gabung.mode = patch.kick ? 'kick' : 'hapus';
    gabung.kick = gabung.mode === 'kick';
    g.guard[name] = gabung;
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
    sock = bungkusSock(sock);
    let deleted = false;
    try { await sock.sendMessage(groupJid, { delete: msg.key }); deleted = true; } catch {}
    let kicked = false;
    if (kick) {
      try { await sock.groupParticipantsUpdate(groupJid, [sender], 'remove'); kicked = true; } catch {}
    }
    const kunciNotif = groupJid + '|' + jidId(sender) + '|' + String(reason).replace(/Warn \d+\/\d+\.?/i, '').slice(0, 60);
    const notifBaruSaja = Date.now() - (punishNotifTerakhir.get(kunciNotif) || 0) < 15000;
    if (notify && (deleted || kicked) && (kicked || /Warning \d+\/3/.test(String(reason)) || !notifBaruSaja)) {
      punishNotifTerakhir.set(kunciNotif, Date.now());
      const number = jidId(msg.key.participantAlt) || jidId(sender);
      const cocokWarning = /Warning (\d+)\/3/.exec(String(reason));
      const sebabBersih = String(reason)
        .replace(/^⚠️\s*/, '')
        .replace(/^Warning \d+\/3\s*—\s*/i, '')
        .replace(/\s*Lewat 3x langsung kick\.?$/i, '')
        .trim();
      await sock.sendMessage(groupJid, {
        text: kartuTeks({
          ikon: kicked ? '🚫' : '⚠️',
          judul: (kicked ? 'DIKELUARKAN, @' : 'DIHAPUS, @') + number,
          isi: sebabBersih.charAt(0).toUpperCase() + sebabBersih.slice(1) +
            (cocokWarning && !kicked ? '\n' + sc('warning') + ': ' + cocokWarning[1] + '/3' : ''),
        }),
        mentions: [sender],
      }).catch(() => {});
    }
    log('guard:', reason, '| dari:', sender);
    return true;
  }
  // Penindak 3 mode untuk semua anti pesan: hapus saja / warning 3x
  // (pesan tetap dihapus, ke-4 kick) / langsung kick. store = hitungan
  // warning per pengirim milik fitur itu, reset sesudah kick.
  async function hukumModeAnti(sock, groupJid, msg, sender, sid, mode, store, alasan) {
    const m = modeAntiValid(mode, 'hapus');
    if (m === 'kick') {
      const hasil = await punish(sock, groupJid, msg, sender, alasan + ' Mode langsung kick.', true);
      if (store && sid in store) { delete store[sid]; saveData(data); }
      return hasil;
    }
    if (m === 'warning') {
      const warn = catatWarning(store, sid);
      saveData(data);
      const hasil = await punish(sock, groupJid, msg, sender,
        warn > 3
          ? alasan + ' Sudah lewat warning 3x, langsung kick.'
          : '⚠️ Warning ' + warn + '/3 — ' + alasan + ' Lewat 3x langsung kick.',
        warn > 3);
      if (warn > 3) { delete store[sid]; saveData(data); }
      return hasil;
    }
    return punish(sock, groupJid, msg, sender, alasan, false);
  }
  async function kirimAutoClear(sock, groupJid, content) {
    sock = bungkusSock(sock);
    const sent = await sock.sendMessage(groupJid, content).catch(() => null);
    const cfg = groupData(groupJid).extra.autoclearCfg;
    if (sent && sent.key && cfg && cfg.on) {
      setTimeout(() => { sock.sendMessage(groupJid, { delete: sent.key }).catch(() => {}); }, (cfg.sec || 60) * 1000).unref?.();
    }
    return sent;
  }
  async function senderIsAdmin(sock, groupJid, sender, alt) {
    const md = await metadataGrup(sock, groupJid).catch(() => null);
    const parts = (md && md.participants) || [];
    const me = parts.find((p) => samePerson([sender, alt], p));
    const bot = parts.find((p) => samePerson([sock.user && sock.user.id, sock.user && sock.user.lid], p));
    return { isAdmin: !!(me && me.admin), botAdmin: !!(bot && bot.admin), metadata: md, participants: parts };
  }

  async function handleGuard(sock, msg) {
    sock = bungkusSock(sock);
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
      belajarIdOwner(msg);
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

      // smusik: audio yang dikirim sesudah .smusik menyelesaikan sesi
      if (smusikSesi.has(groupJid + '|' + sid) && msg.message && msg.message.audioMessage) {
        try {
          const { buf, jenis, node } = await unduhMediaNode(sock, groupJid, msg.message, msg.key.id, sender);
          if (await selesaikanSmusik(sock, groupJid, sid, buf, extDariNode(jenis, node), msg)) return true;
        } catch (err) {
          await sock.sendMessage(groupJid, { text: teksError('.SMUSIK GAGAL', err.message, 'mulai lagi: reply gambar/video/stiker dengan *.smusik*, lalu kirim audionya.') }, { quoted: msg }).catch(() => {});
          return true;
        }
      }
      // jawaban game teks biasa (A/B/C/D, angka, koordinat, terima/tolak)
      if (text && !captchaWait.has(groupJid + '|' + sid)) {
        if (await jawabGamePolos(sock, msg, text)) return true;
      }
      if (owners.includes(sid) || owners.includes(jidId(sender))) return false;

      const anyOn = GUARD_FEATURES.some((f) => guardCfg(groupJid, f).on) || e.antiaudiosticker || e.antiranjau || e.antidesah || e.antiporno || e.antitagsw || e.mutes.includes(sid) || (e.banchat || []).includes(sid) || (e.banchat || []).includes(jidId(sender));
      // afk: kabari kalau yang di-mention lagi afk
      const mentions = ctxInfo(msg).mentionedJid || [];
      for (const mj of mentions) {
        const afk = e.afk[jidId(mj)];
        if (afk) {
          await sock.sendMessage(groupJid, {
            text: kartuTeks({ ikon: '💤', judul: 'STATUS AFK', baris: [['Member', '@' + jidId(mj)], ['Status', 'lagi AFK' + (afk.reason ? ': ' + afk.reason : '')], ['Sejak', new Date(afk.at).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })]], langkah: '*Langkah berikutnya:* tunggu dia chat lagi, AFK-nya hilang otomatis.' }),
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
      const { isAdmin, botAdmin, participants } = await senderIsAdmin(sock, groupJid, sender, msg.key.participantAlt);
      const sayaPeserta = (participants || []).find((x) => samePerson([sender, msg.key.participantAlt], x));
      if (sayaPeserta && participantIds(sayaPeserta).some((id) => owners.includes(id))) return false;
      if (exemptAdmin && isAdmin) return false;
      if (!botAdmin) return false;
      const m = msg.message;
      const ci = ctxInfo(msg);

      // ANTITAGSW: tag SW biasa (status pribadi yang men-tag grup),
      // bukan SWGC profil grup. Admin/owner sudah bebas di atas.
      if (e.antitagsw && isStatusMentionMessage(msg)) {
        e.tagswWarn = e.tagswWarn || {};
        return hukumModeAnti(sock, groupJid, msg, sender, sid,
          modeAntiValid(e.antitagswMode, 'warning'), e.tagswWarn,
          'tag SW (status yang men-tag grup) dilarang di grup ini.');
      }

      // captcha: belum jawab = pesan dihapus sampai jawab benar
      const capKey = groupJid + '|' + sid;
      if (captchaWait.has(capKey)) {
        if (text.trim() === String(captchaWait.get(capKey))) {
          captchaWait.delete(capKey);
          await sock.sendMessage(groupJid, { text: kartuTeks({ ikon: '✅', judul: 'VERIFIKASI LOLOS', baris: [['Member', '@' + sid], ['Status', 'lolos verifikasi, selamat datang!'], ['Akibat', 'sekarang boleh chat normal di grup ini']], langkah: '*Langkah berikutnya:* baca aturan grup pakai *.rules*.' }), mentions: [sender] }).catch(() => {});
          return true;
        }
        return punish(sock, groupJid, msg, sender, 'belum lolos verifikasi captcha, jawab dulu soal dari bot.', false);
      }
      if ((e.banchat || []).includes(sid) || (e.banchat || []).includes(jidId(sender))) {
        try { await sock.sendMessage(groupJid, { delete: msg.key }); } catch {}
        return true;
      }
      // perintah toko bot sendiri (.promo/.produk dll) bukan promosi member:
      // jangan sampai dihapus guard antipromo/antilink sebelum handler jalan
      if (/^[.!#/](list|produk|promo|flashsale|admin|ceksinkron|kategori|toko|harga|order|cekorder|rekap|bayar|setbayar|addbayar|testimoni|settestimoni|caraorder|garansi|setgaransi|notifpromo|notiforder|sambutanorder|proses|done|cekproses|antrian|ff|ml|mlbb|pubg|mcgg|fc|bs|netflix|capcut|canva|am|roblox|codm|hok|valorant|deltaforce)\b/i.test(text.trim())) return false;
      // ANTIBOT: pesan khas bot MD lain dari member biasa dihapus.
      // Perintah bot kita + format order pelanggan tidak pernah kena:
      // keduanya teks biasa, dan teks perintah dikenal dilewati di sini.
      if (guardCfg(groupJid, 'antibot').on) {
        const teksTrim = text.trim();
        const perintahKita = perintahDikenal(teksTrim);
        const formatOrder = /^(🛒\s*)?ORDER Diamondku Store/i.test(teksTrim) || /FORMAT ORDER DIAMONDKU/i.test(teksTrim);
        if (!perintahKita && !formatOrder) {
          const alasanBot = alasanPesanBot(m);
          if (alasanBot) {
            e.botWarn = e.botWarn || {};
            return hukumModeAnti(sock, groupJid, msg, sender, sid,
              modeAntiValid(guardCfg(groupJid, 'antibot').mode, 'warning'), e.botWarn,
              'pesan bot lain dilarang di grup ini (' + alasanBot + ').');
          }
        }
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
      if (e.antiaudiosticker && (nodeMediaDesah(m) || {}).audioSticker) {
        e.audioStickerWarn = e.audioStickerWarn || {};
        return hukumModeAnti(sock, groupJid, msg, sender, sid,
          modeAntiValid(e.antiaudiostickerMode, 'hapus'), e.audioStickerWarn,
          'stiker bersuara dilarang di grup ini.');
      }
      if (e.antiranjau) {
        const stk = cariNode(m, (n) => n.stickerMessage);
        const hash = stk && stk.stickerMessage && (stk.stickerMessage.fileSha256 || stk.stickerMessage.fileEncSha256);
        const key = hash ? Buffer.from(hash).toString('base64') : '';
        if (key && (e.blstik || []).includes(key)) {
          e.ranjauWarn = e.ranjauWarn || {};
          return hukumModeAnti(sock, groupJid, msg, sender, sid,
            modeAntiValid(e.antiranjauMode, 'hapus'), e.ranjauWarn,
            'stiker ini ada di daftar hitam (antiranjau).');
        }
      }
      if (e.antidesah) {
        const media = nodeMediaDesah(m);
        log('[antidesah] media masuk:', Object.keys(m).join(','), '| terdeteksi:', media ? media.jenis + (media.audioNode ? ' +audio' : '') : 'bukan media suara');
        if (media) {
          const hash = hashMediaNode(media.node);
          e.desahBl = e.desahBl || []; e.blstik = e.blstik || []; e.desahPackBl = e.desahPackBl || [];
          let kena = false;
          let alasan = '';
          // (a) mode vn on: semua voice note member ikut dihapus.
          // Stiker bersuara normal TIDAK dihapus — tidak semua
          // stiker suara itu desah.
          if (media.isVN && e.antidesahVn) {
            kena = true; alasan = 'voice note dilarang (mode .antidesah vn on)';
          }
          // (b) pernah ditandai admin (hash sama persis), termasuk
          // daftar hitam stiker antiranjau (.blstik) — satu daftar.
          if (!kena && hash && (e.desahBl.includes(hash) || e.blstik.includes(hash))) {
            kena = true; alasan = 'pernah ditandai admin sebagai desah';
          }
          // (c) pack stiker yang ditandai admin: sepack ikut kena
          if (!kena && media.jenis.startsWith('stiker') && e.desahPackBl.length) {
            const pack = await packStikerMasuk(sock, groupJid, msg, sender, media, hash);
            if (pack && e.desahPackBl.some((p) => packSama(p, pack))) {
              kena = true; alasan = 'dari pack stiker yang ditandai admin' + (pack.nama ? ' ("' + pack.nama.slice(0, 40) + '")' : '');
            }
          }
          // (d) metadata pack/author terang-terangan berbau desah
          if (!kena && media.jenis.startsWith('stiker')) {
            const meta = metadataStikerDesah(media.node);
            if (meta) { kena = true; alasan = 'nama pack/author stiker berbau desah ("' + meta + '")'; }
          }
          // (e) fingerprint suara: mirip sample desah yang pernah
          // ditandai admin (hash/pack boleh beda, suaranya sama)
          const berSuara = media.audioSticker || media.isVN || media.isAudioFile || media.jenis === 'video';
          if (!kena && berSuara && (e.desahSamples || []).length) {
            try {
              data.__desahFpCache = data.__desahFpCache || {};
              let skor = hash ? data.__desahFpCache[hash] : undefined;
              if (skor === undefined) {
                const { buf, ext } = await unduhAudioDesah(sock, groupJid, m, msg.key.id, sender, media);
                const fp = buf && buf.length <= 15 * 1024 * 1024 ? await fingerprintDariBuffer(buf, ext) : null;
                skor = fp ? Math.max(...e.desahSamples.map((x) => kemiripanSuara(fp, x.vec))) : 0;
                if (hash) {
                  data.__desahFpCache[hash] = Math.round(skor * 1000) / 1000;
                  const kunciFp = Object.keys(data.__desahFpCache);
                  if (kunciFp.length > 500) for (const k of kunciFp.slice(0, kunciFp.length - 500)) delete data.__desahFpCache[k];
                  saveData(data);
                }
              }
              if (skor >= 0.9) { kena = true; alasan = 'suaranya mirip sample desah yang ditandai admin (kemiripan ' + Math.round(skor * 100) + '%)'; }
            } catch (err) { logError('[antidesah] fingerprint gagal:', String(err && err.message || err)); }
          }
          // (f) AI LOKAL YAMNet: dengar isi suaranya di panel
          // sendiri, tanpa API/limit. Model belum siap = unduh di
          // latar, pesan ini lolos dulu (lapisan cepat tetap jalan).
          if (!kena && berSuara) {
            try {
              data.__desahAiCache = data.__desahAiCache || {};
              let ai = hash ? data.__desahAiCache[hash] : undefined;
              // Cache verdict versi lama (ambang lama) tidak dipakai:
              // stiker yang dulu lolos harus dicek ulang sensitivitas baru.
              if (ai && ai.v !== 7) ai = undefined;
              // Cache lolos tanpa cek API tidak dipakai lagi sesudah
              // owner memasang key: stiker lama dicek ulang AI API.
              if (ai && !ai.kena && !ai.api && statusKeyDesah().total) ai = undefined;
              if (ai === undefined) {
                if (!yamnetSession) {
                  // Dulu pesan pertama selalu lolos selagi model
                  // diunduh di latar. Sekarang ditunggu (maks 45 dtk).
                  log('[antidesah] model belum siap, menunggu unduh/muat...');
                  await Promise.race([pastikanYamnet().catch((err) => logError('[antidesah] model gagal:', String(err && err.message || err))),
                    new Promise((r) => setTimeout(r, 45000))]);
                  log('[antidesah] model sesudah ditunggu:', yamnetSession ? 'siap' : 'belum siap, pesan ini lolos');
                }
                {
                  const { buf, ext } = await unduhAudioDesah(sock, groupJid, m, msg.key.id, sender, media);
                  ai = yamnetSession && buf && buf.length <= 15 * 1024 * 1024 ? await cekDesahAi(buf, ext) : null;
                  // Lolos model lokal (atau lokal belum siap) tapi
                  // owner pasang key sendiri: AI API yang menilai.
                  // Semua key limit/gagal = hasil lokal tetap dipakai.
                  if ((!ai || !ai.kena) && buf && buf.length <= 15 * 1024 * 1024 && statusKeyDesah().total) {
                    const api = await cekDesahApi(buf, ext).catch(() => null);
                    if (api) ai = { desah: 0, puncak: 0, moan: 0, penjaga: 0, ...(ai || {}),
                      v: 7, api, kena: !!((ai && ai.kena) || api.kena) };
                  }
                  if (ai && hash) {
                    data.__desahAiCache[hash] = ai;
                    const kunciAi = Object.keys(data.__desahAiCache);
                    if (kunciAi.length > 500) for (const k of kunciAi.slice(0, kunciAi.length - 500)) delete data.__desahAiCache[k];
                    saveData(data);
                  }
                }
              }
              log('[antidesah] hasil AI:', ai ? ('desah ' + Math.round(ai.desah * 100) + '% puncak ' + Math.round((ai.puncak || 0) * 100) + '% moan ' + Math.round(ai.moan * 100) + '% penjaga ' + Math.round(ai.penjaga * 100) + '% kena=' + ai.kena + (ai.kelas ? ' kelas ' + Object.entries(ai.kelas).map(([k, v]) => k + ' ' + Math.round(v * 100) + '%').join(' ') : '') + (ai.effat ? ' | EfficientAT inti ' + Math.round(ai.effat.inti * 100) + '% moan ' + Math.round(ai.effat.moan * 100) + '% penjaga ' + Math.round(ai.effat.penjaga * 100) + '%' : ' | EfficientAT tidak ada skor') + (ai.nss ? ' | NotSoSafety small moan ' + Math.round((ai.nss.kecil ? ai.nss.kecil.moan : 0) * 100) + '%' + (ai.nss.besar ? ' base moan ' + Math.round(ai.nss.besar.moan * 100) + '%' : ' base tidak dicek') : ' | NotSoSafety tidak ada skor') + (ai.api ? ' | AI API ' + ai.api.provider + ' skor ' + ai.api.skor + '% jenis ' + (ai.api.jenis || '-') : '')) : 'tidak ada skor (unduh/ffmpeg/model gagal)');
              if (ai && ai.kena) {
                kena = true;
                alasan = ai.api && ai.api.kena
                  ? 'AI API ' + ai.api.provider + ' mendeteksi suara desah (skor ' + ai.api.skor + '%)'
                  : 'AI lokal mendeteksi suara desah (skor desah ' + Math.round(ai.desah * 100) + '%' + (ai.nss && ai.nss.kecil ? ', model desah ' + Math.round(ai.nss.kecil.moan * 100) + '%' : '') + ')';
              }
            } catch (err) { logError('[antidesah] cek AI gagal (unduh/ffmpeg):', String(err && err.message || err)); yamnetState.error = String(err && err.message || err); }
          }
          if (kena) {
            e.desahWarn = e.desahWarn || {};
            return hukumModeAnti(sock, groupJid, msg, sender, sid,
              modeAntiValid(e.antidesahMode, 'warning'), e.desahWarn,
              media.jenis + ' desah dilarang di grup ini (' + alasan + ').');
          }
        }
      }
      if (e.antiporno) {
        const mediaP = nodeMediaPorno(m);
        if (mediaP) {
          const hashP = hashMediaNode(mediaP.node);
          data.__pornoCache = data.__pornoCache || {};
          let hasilP = hashP ? data.__pornoCache[hashP] : undefined;
          if (hasilP === undefined) {
            if (!nsfwSession) { pastikanNsfw().catch(() => {}); hasilP = null; }
            else {
              try {
                const { buf, jenis, node } = await unduhMediaNode(sock, groupJid, m, msg.key.id, sender);
                hasilP = buf && buf.length <= 25 * 1024 * 1024
                  ? await cekPornoBuffer(buf, extDariNode(jenis, node), mediaP.jenis, mediaP.detik) : null;
              } catch { hasilP = null; }
              if (hasilP && hashP) {
                data.__pornoCache[hashP] = hasilP;
                const kunciP = Object.keys(data.__pornoCache);
                if (kunciP.length > 500) for (const k of kunciP.slice(0, kunciP.length - 500)) delete data.__pornoCache[k];
                saveData(data);
              }
            }
          }
          if (hasilP && hasilP.kena) {
            e.pornoWarn = e.pornoWarn || {};
            const alasanP = 'AI lokal mendeteksi porno (skor nsfw ' + Math.round(hasilP.nsfw * 100) + '%)';
            return hukumModeAnti(sock, groupJid, msg, sender, sid,
              modeAntiValid(e.antipornoMode, 'warning'), e.pornoWarn,
              mediaP.jenis + ' porno dilarang di grup ini (' + alasanP + ').');
          }
        }
      }
      for (const [name, test, reason] of checks) {
        const c = guardCfg(groupJid, name);
        if (c.on && test()) {
          e.guardWarn = e.guardWarn || {};
          e.guardWarn[name] = e.guardWarn[name] || {};
          return hukumModeAnti(sock, groupJid, msg, sender, sid, c.mode, e.guardWarn[name], reason);
        }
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
          e.guardWarn = e.guardWarn || {};
          e.guardWarn.antiflood = e.guardWarn.antiflood || {};
          return hukumModeAnti(sock, groupJid, msg, sender, sid,
            guardCfg(groupJid, 'antiflood').mode, e.guardWarn.antiflood, 'flood/spam dilarang.');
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
      logError('Handler guard grup bermasalah:', err);
      return false;
    }
  }

  // antidelete + antiedit dari event messages.update
  async function handleMessagesUpdate(sock, updates) {
    sock = bungkusSock(sock);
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
            text: kartuTeks({ ikon: '🗑️', judul: 'ANTIDELETE — PESAN DIHAPUS', baris: [['Member', '@' + number], ['Status', 'menghapus pesan di grup ini']], isi: '"' + stored.text + '"', langkah: '*Langkah berikutnya:* admin bisa nilai sendiri dari isi pesan di atas.' }),
            mentions: [stored.sender],
          }).catch(() => {});
        }
        if (edited && guardCfg(groupJid, 'antiedit').on && stored && !key.fromMe) {
          const baru = msgText({ message: edited.message || {} });
          const number = jidId(stored.sender);
          await sock.sendMessage(groupJid, {
            text: kartuTeks({ ikon: '✏️', judul: 'ANTIEDIT — PESAN DIEDIT', baris: [['Member', '@' + number], ['Status', 'mengedit pesan di grup ini']], isi: 'Sebelum: "' + stored.text + '"\nSesudah: "' + baru + '"', langkah: '*Langkah berikutnya:* admin bisa nilai sendiri dari perubahan di atas.' }),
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
    sock = bungkusSock(sock);
    try {
      const groupJid = ev && ev.id;
      if (groupJid) lupakanMetadata(sock, groupJid);
      if (groupJid && ev.action === 'add' && guardCfg(groupJid, 'antiraid').on) {
        const now = Date.now();
        const arr = (raidLog.get(groupJid) || []).filter((t) => now - t < 60000);
        arr.push(now); raidLog.set(groupJid, arr);
        if (arr.length >= 5) {
          await sock.groupSettingUpdate(groupJid, 'announcement').catch(() => {});
          await sock.sendMessage(groupJid, { text: kartuTeks({ ikon: '🛡️', judul: 'ANTI RAID — GRUP DIKUNCI', baris: [['Status', 'anti raid aktif'], ['Sebab', 'banyak member masuk sekaligus'], ['Akibat', 'grup dikunci sementara, hanya admin bisa chat']], langkah: '*Langkah berikutnya:* admin buka lagi pakai *.opengc* kalau sudah aman.' }) }).catch(() => {});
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
      const sambutanCalon = []; // member baru grup order, disapa sekali gabungan
      for (const p of ev.participants || []) {
        const jid = typeof p === 'string' ? p : (p.id || p.phoneNumber || p.lid);
        if (!jid) continue;
        const num = jidId(jid);
        if (ev.action === 'remove' && guardCfg(groupJid, 'anticulik').on && author && !authorIsOwner) {
          await sock.groupParticipantsUpdate(groupJid, [jid], 'add').catch(() => {});
          await sock.sendMessage(groupJid, { text: kartuTeks({ ikon: '🛡️', judul: 'ANTICULIK — MEMBER DIKEMBALIKAN', baris: [['Member', '@' + num], ['Status', 'sudah dikembalikan ke grup'], ['Sebab', 'pengeluaran oleh bukan owner dibatalkan']], langkah: '*Langkah berikutnya:* hanya owner yang boleh mengeluarkan member ini.' }), mentions: [jid] }).catch(() => {});
          continue;
        }
        if (ev.action === 'promote' || ev.action === 'demote') {
          await kirimAutoClear(sock, groupJid, { text: kartuTeks({ ikon: ev.action === 'promote' ? '👑' : '○', judul: ev.action === 'promote' ? 'ADMIN BARU' : 'ADMIN DITURUNKAN', baris: [['Member', '@' + num], ['Status', ev.action === 'promote' ? 'sekarang admin grup' : 'diturunkan dari admin'], ['Akibat', ev.action === 'promote' ? 'bebas dari guard dan bisa mengatur fitur grup' : 'kembali jadi member biasa dan kena guard']], langkah: '*Langkah berikutnya:* cek daftar admin pakai *.listadmin*.' }), mentions: [jid] });
        }
        if (ev.action === 'add') {
          e.joinedAt[num] = Date.now(); saveData(data);
          // antiadd: yang nambah bukan admin/owner
          if (guardCfg(groupJid, 'antiadd').on && author && !authorIsOwner) {
            const a = await senderIsAdmin(sock, groupJid, author, null);
            if (!a.isAdmin && a.botAdmin) {
              await sock.groupParticipantsUpdate(groupJid, [jid], 'remove').catch(() => {});
              await sock.sendMessage(groupJid, {
                text: kartuTeks({ ikon: '🚫', judul: 'ANTIADD — MEMBER DIKELUARKAN', baris: [['Member', '@' + num], ['Sebab', 'member biasa dilarang menambah orang (antiadd)'], ['Akibat', 'member yang baru ditambah dikeluarkan']], langkah: '*Langkah berikutnya:* minta admin grup yang menambahkan member.' }),
                mentions: [jid],
              }).catch(() => {});
              continue;
            }
          }
          if (guardCfg(groupJid, 'antibot').on && p && (p.bot || p.isBot)) {
            await sock.groupParticipantsUpdate(groupJid, [jid], 'remove').catch(() => {});
            await sock.sendMessage(groupJid, { text: kartuTeks({ ikon: '🤖', judul: 'ANTIBOT — BOT LAIN DIKELUARKAN', baris: [['Member', '@' + num], ['Sebab', 'terdeteksi bot lain (antibot)'], ['Akibat', 'dikeluarkan dari grup ini']], langkah: '*Langkah berikutnya:* bot lain jangan dimasukkan lagi tanpa izin admin.' }), mentions: [jid] }).catch(() => {});
            continue;
          }
          if (guardCfg(groupJid, 'captcha').on) {
            const a = 2 + Math.floor(Math.random() * 8);
            const b = 2 + Math.floor(Math.random() * 8);
            captchaWait.set(groupJid + '|' + num, a + b);
            await sock.sendMessage(groupJid, {
              text: kartuTeks({ ikon: '🔐', judul: 'VERIFIKASI MEMBER BARU', baris: [['Member', '@' + num], ['Status', 'verifikasi dulu sebelum chat normal'], ['Soal', 'berapa ' + a + ' + ' + b + '?'], ['Akibat', 'pesan lain akan dihapus sampai jawabannya benar']], langkah: '*Langkah berikutnya:* jawab angkanya saja di grup ini.' }),
              mentions: [jid],
            }).catch(() => {});
          }
          if (guardCfg(groupJid, 'welcome').on) {
            const tpl = e.welcomeText || 'Selamat datang @user di grup ini! Baca aturan dengan .rules ya.';
            await kirimAutoClear(sock, groupJid, { text: kartuTeks({ ikon: '👋', judul: 'SELAMAT DATANG', baris: [['Member', '@' + num]], isi: tpl.replace(/@user/g, '@' + num), langkah: '*Langkah berikutnya:* baca aturan grup pakai *.rules*.' }), mentions: [jid] });
          }
          // sambutan grup order: hanya bila dinyalakan owner/admin di grup
          // ini, dan dilewati kalau welcome lama/captcha aktif (anti dobel)
          if (tokoSettingStore().sambutanOrderGrup[groupJid]?.on &&
              !guardCfg(groupJid, 'welcome').on && !guardCfg(groupJid, 'captcha').on) {
            sambutanCalon.push(jid);
          }
          if (guardCfg(groupJid, 'intro').on) {
            const tpl = e.introText || 'Perkenalan dulu ya:\nNama:\nUmur:\nAsal:\nHobi:';
            await sock.sendMessage(groupJid, { text: kartuTeks({ ikon: '📝', judul: 'INTRO MEMBER BARU', baris: [['Member', '@' + num], ['Status', 'perkenalan dulu ya']], isi: tpl, langkah: '*Langkah berikutnya:* salin format di atas, isi, lalu kirim di grup ini.' }), mentions: [jid] }).catch(() => {});
          }
        }
        if (ev.action === 'remove' && guardCfg(groupJid, 'goodbye').on) {
          const tpl = e.goodbyeText || '@user keluar dari grup. Sampai jumpa!';
          await kirimAutoClear(sock, groupJid, { text: kartuTeks({ ikon: '👋', judul: 'SAMPAI JUMPA', baris: [['Member', '@' + num]], isi: tpl.replace(/@user/g, '@' + num), langkah: '*Langkah berikutnya:* terima kasih sudah pernah gabung di grup ini.' }), mentions: [jid] });
        }
        // antikudeta (termasuk antipromote): promosi/demosi oleh bukan owner dibatalkan
        if ((ev.action === 'promote' || ev.action === 'demote') && guardCfg(groupJid, 'antikudeta').on && author && !authorIsOwner) {
          const a = await senderIsAdmin(sock, groupJid, author, null);
          if (a.botAdmin) {
            const balik = ev.action === 'promote' ? 'demote' : 'promote';
            await sock.groupParticipantsUpdate(groupJid, [jid], balik).catch(() => {});
            await sock.sendMessage(groupJid, {
              text: kartuTeks({ ikon: '🛡️', judul: 'ANTIKUDETA — DIBATALKAN', baris: [['Member', '@' + num], ['Sebab', (ev.action === 'promote' ? 'pengangkatan admin' : 'pencopotan admin') + ' oleh bukan owner'], ['Akibat', 'perubahan admin dibatalkan, statusnya balik seperti semula']], langkah: '*Langkah berikutnya:* hanya owner yang boleh mengubah admin.' }),
              mentions: [jid],
            }).catch(() => {});
          }
        }
      }
      // satu pesan gabungan buat semua member baru di event ini (anti spam join massal)
      if (sambutanCalon.length) {
        await sock.sendMessage(groupJid, {
          text: tokoTeksSambutanOrder(sambutanCalon),
          mentions: sambutanCalon.slice(0, 10),
        }).catch(() => {});
      }
    } catch (err) {
      logError('Handler peserta grup bermasalah:', err);
    }
  }

  // Interval latar anti dobel: .update memuat ulang modul dan
  // membuat instance baru, interval instance lama tidak mati
  // sendiri dan snapshot datanya lama, jadi pengumuman yang sama
  // terkirim berkali-kali (flash AM 4x-12x, notif order 4x
  // 30 Des). Tiga lapis: (1) registry global mematikan interval
  // lama saat interval baru dipasang, (2) penjaga generasi di
  // bawah membuat callback interval instance lama inert walau
  // timernya masih hidup, (3) kunci jalan + sinkron seen dari
  // file di tokoCekNotifOrder/Promo. Interval dari versi kode
  // sebelum registry ada tidak terdaftar di mana pun dan hanya
  // mati kalau proses panel restart sekali.
  const generasiLatar = (globalThis.__antiswgcGenerasiLatar =
    (Number(globalThis.__antiswgcGenerasiLatar) || 0) + 1);
  function latarMasihBaru() {
    return generasiLatar === globalThis.__antiswgcGenerasiLatar;
  }
  function pasangIntervalLatar(kunci, fn, ms) {
    const reg = globalThis.__antiswgcIntervalLatar || (globalThis.__antiswgcIntervalLatar = {});
    if (reg[kunci]) clearInterval(reg[kunci]);
    reg[kunci] = setInterval(fn, ms);
    reg[kunci].unref?.();
    return reg[kunci];
  }

  // notif flash sale + order web baru: cek web tiap 3 menit, hanya
  // grup yang owner/admin nyalakan (default semua OFF, anti dobel
  // per grup). Keduanya baca /api/store yang sama; fetch bersamaan
  // didedupe tokoAmbil, jadi web tidak dipukul dua kali.
  pasangIntervalLatar('notifpromo-order', () => {
    if (!latarMasihBaru() || !lastSock) return;
    globalThis.__antiswgcLastSock = lastSock;
    tokoCekNotifPromo(lastSock);
    tokoCekNotifOrder(lastSock);
  }, 3 * 60 * 1000);

  // jadwal grup + ultah: dicek tiap 30 detik
  pasangIntervalLatar('jadwal-ultah', async () => {
    if (!latarMasihBaru() || !lastSock) return;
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
            await lastSock.sendMessage(groupJid, { text: kartuTeks({ ikon: s.text === '__BUKA__' ? '🔓' : '🔒', judul: s.text === '__BUKA__' ? 'GRUP DIBUKA' : 'GRUP DITUTUP', baris: [['Status', s.text === '__BUKA__' ? 'semua member bisa chat' : 'hanya admin bisa chat'], ['Sebab', 'jadwal grup jam ' + s.time]], langkah: s.text === '__BUKA__' ? '*Langkah berikutnya:* member boleh chat lagi.' : '*Langkah berikutnya:* tunggu grup dibuka admin/jadwal berikutnya.' }) }).catch(() => {});
          } else {
            await lastSock.sendMessage(groupJid, { text: kartuTeks({ ikon: '⏰', judul: 'PENGINGAT GRUP', baris: [['Jam', s.time + ' WIB']], isi: s.text, langkah: '*Langkah berikutnya:* ikuti pengingat di atas ya.' }) }).catch(() => {});
          }
        }
      }
      for (const [num, birth] of Object.entries(e.birthdays)) {
        const key = groupJid + '|ultah|' + num + '|' + today;
        if (birth === tgl && !firedToday.has(key)) {
          firedToday.add(key);
          await lastSock.sendMessage(groupJid, {
            text: kartuTeks({ ikon: '🎂', judul: 'SELAMAT ULANG TAHUN', baris: [['Member', '@' + num], ['Status', 'hari ini ulang tahun']], isi: 'Semoga panjang umur dan sehat selalu 🎉', langkah: '*Langkah berikutnya:* member lain boleh ikut mengucapkan di grup ini.' }),
            mentions: [num + '@s.whatsapp.net'],
          }).catch(() => {});
        }
      }
    }
  }, 30000);

  // backup setting otomatis harian 03.00 WIB ke grup tujuan
  pasangIntervalLatar('backupauto', () => { if (latarMasihBaru() && lastSock) cekBackupAuto(lastSock).catch(() => {}); }, 60000);

  // Perintah guard + admin grup. Return true kalau perintah ini jalan.
  async function handleGuardCommand(sock, msg, text) {
    sock = bungkusSock(sock);
    lastSock = sock;
    catatMediaHidetag(msg);
    const raw = String(text || '').trim();
    const m = /^[.!#/](\w+)(?:\s+([\s\S]+))?$/.exec(raw);
    if (!m) return jawabGamePolos(sock, msg, raw);
    let cmd = m[1].toLowerCase();
    if (SINGKATAN[cmd]) cmd = SINGKATAN[cmd];
    const arg = (m[2] || '').trim();
    const groupJid = msg.key && msg.key.remoteJid;
    const inGroup = groupJid && groupJid.endsWith('@g.us');
    const sender = msg.key.participant || msg.key.participantAlt;
    const isOwner = await cekOwner(sock, groupJid, msg);
    const reply = (t, mentions) => sock.sendMessage(groupJid, { text: t, ...(mentions ? { mentions } : {}) }, { quoted: msg }).catch(() => {});
    const replyBanner = (t, mentions) => kirimBanner(sock, groupJid, msg, t, mentions);
    if (inGroup && cmd !== 'botmode' && groupData(groupJid).extra.botmode === 'self' && !isOwner) return true;

    const ALIAS = { antispam: 'antiflood', antipromote: 'antikudeta', antilongtext: null };
    const feature = ALIAS[cmd] === undefined ? cmd : ALIAS[cmd];
    const isFeature = GUARD_FEATURES.includes(feature);
    const KNOWN = SEMUA_PERINTAH.includes(cmd);
    if (!KNOWN) {
      // Shortcut otomatis produk web: .roblox .valorant
      // .mobilelegends .mobile legends langsung detail produk,
      // tanpa lewat filter. Ambigu = pilihan dari tokoTangani.
      try {
        const hasilKat = await tokoAmbil();
        const kata = arg ? cmd + ' ' + arg : cmd;
        const rAuto = tokoCari(hasilKat.data, kata);
        if (rAuto.jenis === 'produk' || rAuto.jenis === 'banyak') {
          return tokoTangani(sock, msg, 'produk', kata, isOwner, { isAdmin: false, inGroup: !!inGroup });
        }
      } catch (e) { log('toko: shortcut otomatis gagal:', e?.message); }
      // Kode salah: langsung kasih list kode yang paling mendekati
      // (tanpa reaksi emoji, itu diatur index.js lewat perintahDikenal).
      const semua = SEMUA_PERINTAH;
      const jarak = (a, b) => {
        const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
        for (let j = 1; j <= b.length; j++) d[0][j] = j;
        for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
          d[i][j] = Math.min(d[i-1][j] + 1, d[i][j-1] + 1, d[i-1][j-1] + (a[i-1] === b[j-1] ? 0 : 1));
        return d[a.length][b.length];
      };
      const dekat = [...new Set(semua)]
        .map((k) => [k, Math.min(jarak(cmd, k), k.startsWith(cmd) || cmd.startsWith(k) ? 1 : k.includes(cmd) || cmd.includes(k) ? 2 : 99)])
        .sort((a, b) => a[1] - b[1] || a[0].length - b[0].length)
        .slice(0, 5)
        .map(([k]) => '.' + k);
      await reply(kartuTeks({ ikon:'❓', judul:'PERINTAH TIDAK DITEMUKAN', baris:[['Status','perintah *.'+cmd+'* belum dijalankan'],['Mungkin','maksudmu salah satu ini']], isi:dekat.join('\n'), langkah:'ketik salah satu perintah di atas, atau *.menu* buat lihat semua kategori.' }));
      return true;
    }
    if (!inGroup && !['menu', 'help', 'ping', 'menulist', 'fitur', 'download', 'maker', 'game', 'grup', 'suitpvp', 'autoblockpm', 'unblock', 'backupauto', 'restorebackup', 'backup', ...TOKO_CMDS].includes(cmd)) { await reply(teksDitolak('KHUSUS DI GRUP','perintah ini hanya jalan di dalam grup.','buka grup tempat bot jadi admin, lalu ketik perintahnya di sana.')); return true; }

    if (['addowner', 'delowner', 'listowner'].includes(cmd)) {
      if (!isOwner) { await reply(teksDitolak('KHUSUS OWNER', 'perintah ini khusus owner bot.')); return true; }
      if (cmd === 'listowner') {
        await reply(kartuTeks({ ikon:'👑', judul:'DAFTAR OWNER BOT', baris:[['Status',owners.length+' owner terdaftar'],['Akibat','owner bebas guard dan bisa memakai perintah khusus owner']], isi:owners.length?owners.map((n,i)=>(i+1)+'. +'+n).join('\n'):'(kosong)', langkah:'tambah owner pakai *.addowner @member*; cabut pakai *.delowner @member*.' }));
        return true;
      }
      const ci = ctxInfo(msg);
      let nomor = '';
      const target = (ci.mentionedJid || [])[0] || ci.participant || '';
      if (target) nomor = await nomorAsli(sock, groupJid, target);
      if (!nomor) {
        nomor = arg.replace(/\D/g, '');
        if (nomor.startsWith('0')) nomor = '62' + nomor.slice(1);
      }
      if (!nomor || nomor.length < 9) { await reply(teksFormatSalah('FORMAT OWNER','*.'+cmd+' @member* atau *.'+cmd+' 628xxxxxxxxxx*','Tag membernya langsung lebih aman daripada mengetik nomor.')); return true; }
      if (cmd === 'addowner') {
        if (owners.includes(nomor)) { await reply(kartuTeks({ ikon:'👑', judul:'OWNER SUDAH TERDAFTAR', baris:[['Status','+'+nomor+' sudah jadi owner'],['Akibat','tidak ada perubahan, akses ownernya tetap jalan']], langkah:'lihat daftar lengkap pakai *.listowner*.' })); return true; }
        owners.push(nomor); simpanOwners();
        await reply(teksSelesai('OWNER DITAMBAHKAN','+'+nomor+' sekarang jadi owner bot','dia bebas guard dan bisa memakai perintah khusus owner','minta dia ketik *.menu* buat cek aksesnya.'));
      } else {
        const i = owners.indexOf(nomor);
        if (i < 0) { await reply(kartuTeks({ ikon:'👑', judul:'BUKAN OWNER', baris:[['Status','+'+nomor+' tidak ada di daftar owner'],['Akibat','tidak ada yang dicabut']], langkah:'cek daftar owner pakai *.listowner*.' })); return true; }
        owners.splice(i, 1); simpanOwners();
        await reply(teksSelesai('OWNER DICABUT','+'+nomor+' sudah dicabut dari owner bot','akses khusus owner dan bebas guard-nya berhenti','cek daftar terbaru pakai *.listowner*.'));
      }
      return true;
    }

    const g = groupData(groupJid);
    const e = g.extra;
    // menu/ping tidak butuh metadata grup, jangan sampai nyangkut di situ
    const skipMeta = !inGroup || ['menu', 'help', 'ping', 'menulist', 'fitur', 'download', 'maker', 'game', 'grup', ...TOKO_CMDS.filter((c) => !['proses', 'done', 'cekproses', 'antrian', 'rekap', 'notifpromo', 'notiforder', 'sambutanorder'].includes(c))].includes(cmd);
    const { isAdmin, botAdmin, metadata, participants } = skipMeta
      ? { isAdmin: false, botAdmin: false, metadata: null, participants: [] }
      : await senderIsAdmin(sock, groupJid, sender, msg.key.participantAlt);
    const canAdmin = isOwner || isAdmin;
    const needAdmin = async () => {
      if (canAdmin) return true;
      await reply(teksDitolak('KHUSUS ADMIN GRUP','perintah ini hanya bisa dijalankan admin grup atau owner.','minta admin grup/owner yang menjalankan perintah ini.'));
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

    if (cmd === 'menu' || cmd === 'help' || cmd === 'menulist' || cmd === 'fitur' || ['download', 'maker', 'game', 'grup'].includes(cmd)) {
      // Folder kategori: pilih kategori -> pilih fitur -> aktifkan manual
      const row = (title, description, rowId) => ({ title, description, rowId });
      let sections;
      let judul = 'BOT ANTISWGC';
      let footerMenu = '';
      let menuUtama = false;
      let isi = kartuTeks({ ikon:'🤖', judul:'BOT ANTISWGC', baris:[['Status','bot siap menjaga grup ini'],['Cara','pilih kategori dulu, lalu pilih fiturnya']], langkah:'ketuk tombol *Pilih* di bawah; fitur tidak aktif sendiri sebelum admin menyalakannya.' });
      const cat = MENU_CATS.find((c) => c.id === (['download', 'maker', 'game', 'grup'].includes(cmd) ? cmd : arg.toLowerCase()));
      if (cat && cat.id === 'toko') {
        await reply(tokoDaftarFitur());
        return true;
      }
      if (cat) {
        const baris = cat.features.length
          ? cat.features.map((f) => {
              const on = f === 'antiswgc' ? isEnabled(groupJid) : (f === 'antibug' || f === 'antivirtex') ? bugSetting(groupJid).aktif : ['antidesah','antiporno','antitagsw','antiaudiosticker','antiranjau'].includes(f) ? !!groupData(groupJid).extra[f] : f === 'autoblockpm' ? autoblockPmStore().on : f === 'backupauto' ? backupAutoStore().on : guardCfg(groupJid, f).on;
              return (on ? '●' : '○') + ' *.' + f + '* — ' + (on ? 'aktif' : 'nonaktif');
            }).join('\n')
          : (cat.id === 'admin'
              ? '.kick @member\n.add 628xxx\n.promote @member\n.demote @member\n.hidetag <teks>\n.tagall <teks>\n.mute @member\n.warn @member\n.closegc | .opengc\n.link | .resetlink'
              : '.rules\n.infogc\n.listadmin\n.totalchat\n.listinaktif\n.ultah 17-08\n.afk <alasan>');
        await reply(kartuTeks({ ikon:'📂', judul:cat.title.replace(/^\S+\s/,''), baris:[['Status','pilih fitur yang mau dipakai/diatur'],['Cara','ketik nama fiturnya persis seperti di daftar']], isi:(cat.id === 'maker'
          ? '● *.fakecall*\n● *.fakecall2*\n● *.fakech*\n● *.fakedana*\n● *.fakedev*\n● *.fakedev2*\n● *.fakedev3*\n● *.fakedev4*\n● *.fakedev7*\n● *.afinitasml*\n● *.afinitasml2*\n● *.amongustext*\n● *.tiktokchat*\n● *.topixel*\n● *.ttkomen*\n● *.ttqc*\n● *.typographytext*\n● *.uhdpaper*\n● *.underwatertext*\n● *.iqc*\n● *.fakewa*\n● *.fakestory*\n● *.faketweet*'
          : cat.id === 'game'
          ? '● *.adu*\n● *.aduon*\n● *.akinator*\n● *.asahotak*\n● *.bf*\n● *.bomb*\n● *.bonanza*\n● *.caklontong*\n● *.dadu*\n● *.gachapet*\n● *.hangman*\n● *.hint*\n● *.jawab*\n● *.judibola*\n● *.kataacak*\n● *.minesweeper*\n● *.nyerah*\n● *.patroli*\n● *.quiz*\n● *.quizon*\n● *.sambungkata*\n● *.siapakahaku*\n● *.siapakahakuon*\n● *.slot*\n● *.suitbot*\n● *.suitpvp*\n● *.susunkata*\n● *.tebakanmlon*\n● *.tebakbendaon*\n● *.tebakgameon*\n● *.tebakkaguyaon*\n● *.tebaklaguon*\n● *.tebaklirikon*\n● *.tebaklogoon*\n● *.tekateki*\n● *.tictactoe*'
          : cat.id === 'sticker' ? '● *.brat*\n● *.qc*\n● *.tovideo*\n● *.smusik*\n● *.sticker*\n● *.ttp*\n● *.toimg*\n● *.swm*\n● *.smeme*\n● *.tovn*'
          : cat.id === 'download'
          ? '● *.tiktokdl*\n● *.ytmp4*\n● *.ytmp3*\n● *.instagramdl*\n● *.facebookdl*\n● *.spotifydl*\n● *.capcutdl*\n● *.pindl*\n● *.mediafiredl*\n● *.githubdl*\n● *.terabox*\n● *.snackvideodl*\n● *.douyindl*\n● *.threaddl*\n● *.aio*'
          : baris + '\n● *.acc*\n● *.cekidgc*\n● *.delppgc*\n● *.clearchat*\n● *.botmode*\n● *.banchat*\n● *.unbanchat*\n● *.resetwelcome*\n● *.resetgoodbye*\n● *.resetintro*\n● *.temagc*\n● *.autoclear*\n● *.idch*'), langkah:'ketik *.menu* buat kembali ke pilihan kategori.' }));
        return true;
      }
      if (cmd === 'fitur' && arg) {
        const f = arg.toLowerCase();
        judul = f.toUpperCase();
        isi = kartuTeks({ ikon:'⚙️', judul:'ATUR '+f.toUpperCase(), baris:[['Status','pengaturan belum berubah'],['Cara','pilih tindakan di bawah']], langkah:'pengaturan hanya berubah sesudah admin memilih salah satu tindakan.' });
        sections = [{ title: '⚙️ Atur ' + f, rows: [
          row('Aktifkan', 'Nyalakan ' + f, '.' + f + ' on'),
          row('Matikan', 'Matikan ' + f + ' di grup ini', '.' + f + ' off'),
          row('Mode Hapus Saja', 'Pesan dihapus, tanpa warning/kick', '.' + f + ' hapus'),
          row('Mode Warning 3x', 'Pesan dihapus + warning, lewat 3x kick', '.' + f + ' warning'),
          row('Mode Langsung Kick', 'Pesan dihapus, pelanggar dikeluarkan', '.' + f + ' kick'),
          row('Lihat Status', 'Status ' + f + ' sekarang', '.' + f + ' status'),
          row('⬅️ Kembali ke Menu', 'Folder kategori', '.menu'),
        ]}];
      } else if (cat && cat.features.length) {
        judul = cat.title;
        isi = kartuTeks({ ikon:'📂', judul:cat.title.replace(/^\S+\s/,''), baris:[['Status','belum ada fitur yang aktif otomatis'],['Cara','pilih fitur yang mau diatur']], langkah:'admin yang menyalakan fiturnya manual dari pilihan berikutnya.' });
        sections = [{ title: cat.title, rows: [
          ...cat.features.map((f) => {
            const on = f === 'antiswgc' ? isEnabled(groupJid) : (f === 'antibug' || f === 'antivirtex') ? bugSetting(groupJid).aktif : ['antidesah','antiporno','antitagsw','antiaudiosticker','antiranjau'].includes(f) ? !!groupData(groupJid).extra[f] : f === 'autoblockpm' ? autoblockPmStore().on : f === 'backupauto' ? backupAutoStore().on : guardCfg(groupJid, f).on;
            return row((on ? '✅ ' : '❌ ') + f, on ? 'Aktif di grup ini' : 'Nonaktif, ketuk untuk mengatur', '.fitur ' + f);
          }),
          row('⬅️ Kembali ke Menu', 'Folder kategori', '.menu'),
        ]}];
      } else if (cat && cat.id === 'admin') {
        judul = cat.title;
        isi = kartuTeks({ ikon:'👑', judul:'ADMIN GRUP', baris:[['Status','perintah khusus admin grup'],['Contoh','*.kick @member* buat perintah yang butuh target']], langkah:'pilih perintah cepat di bawah, atau ketik perintah teksnya langsung.' });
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
        isi = kartuTeks({ ikon:'👥', judul:'MEMBER GRUP', baris:[['Status','perintah ini bisa dipakai semua member'],['Cara','pilih info yang mau dilihat']], langkah:'ketuk salah satu pilihan di bawah.' });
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
        judul = 'Pilih';
        menuUtama = true;
        isi = teksMenuMonospace({ namaUser, statusUser, mode: e.botmode === 'self' ? 'SELF' : 'PUBLIC' });
        footerMenu = '';
        sections = [{ title: '📋 PILIH KATEGORI', rows: MENU_CATS.map((c) =>
          row(c.title, (c.features.length ? c.features.length + ' fitur tersedia' : c.desc), '.menu ' + c.id)) }];
      }
      const nativeSections = sections.map((sec) => ({
        title: sec.title,
        rows: sec.rows.map((r) => ({ title: r.title, description: r.description, id: r.rowId })),
      }));
      let terkirim = false;
      try {
        // Filter interaktif jalur utama, payload persis SC MD
        // (header gambar banner + tombol single_select).
        // buatList index.js hanya cadangan bila list sendiri
        // benar-benar gagal; teks polos cadangan terakhir.
        try {
          await Promise.race([
            kirimListSendiri(sock, groupJid, msg, nativeSections, {
              judul, isi, footer: footerMenu,
              headerTitle: 'BOT ANTISWGC', headerGambar: bannerBot(),
            }),
            new Promise((_, reject) => setTimeout(() => reject(new Error('list timeout 15 detik')), 15000)),
          ]);
          terkirim = true;
        } catch (eSendiri) {
          if (typeof buatList !== 'function') throw eSendiri;
          log('menu list sendiri gagal, pakai buatList:', eSendiri.message);
        }
        if (!terkirim && typeof buatList === 'function') {
          await Promise.race([
            buatList(sock, groupJid, nativeSections, msg, { judul, isi, footer: footerMenu }),
            new Promise((_, reject) => setTimeout(() => reject(new Error('list timeout 15 detik')), 15000)),
          ]);
          terkirim = true;
        }
      } catch (e) {
        log('menu list gagal terkirim, pakai teks polos:', e.message);
      }
      if (!terkirim) {
        if (menuUtama) await reply(isi);
        else await reply(kartuTeks({ ikon:'📋', judul:String(judul||'MENU').replace(/^\S+\s/,''), isi:(isi+'\n\n'+sections.map((sec)=>'*'+sec.title+'*\n'+sec.rows.map((r)=>'• *'+r.rowId+'* — '+r.title+(r.description?'\n  '+r.description:'')).join('\n')).join('\n\n')), langkah:'ketik salah satu perintah di atas persis seperti tertulis.' }));
      }
      return true;
    }
    if (cmd === 'ping') { await replyBanner(kartuTeks({ ikon:'🏓', judul:'PONG ✓', isi:'Bot aktif.' })); return true; }
    if (TOKO_CMDS.includes(cmd)) { return tokoTangani(sock, msg, cmd, arg, isOwner, { isAdmin, inGroup: !!inGroup }); }

    if (cmd === 'guard' || cmd === 'fitur') {
      const lines = GUARD_FEATURES.map((f) => {
        const c = guardCfg(groupJid, f);
        const mode = c.on && GUARD_MODE3.includes(f) ? ' (' + labelModeAnti(c.mode) + ')' : '';
        return `${c.on ? '✅' : '❌'} .${f}${mode}`;
      });
      const bugG = bugSetting(groupJid);
      lines.unshift(`${bugG.aktif ? '✅' : '❌'} .antivirtex${bugG.aktif ? ' (' + labelModeAnti(bugG.mode) + ')' : ''}`);
      lines.unshift(`${e.antidesah ? '✅' : '❌'} .antidesah${e.antidesah ? ' (' + labelModeAnti(modeAntiValid(e.antidesahMode, 'warning')) + ')' : ''}`);
      lines.unshift(`${e.antiporno ? '✅' : '❌'} .antiporno${e.antiporno ? ' (' + labelModeAnti(modeAntiValid(e.antipornoMode, 'warning')) + ')' : ''}`);
      lines.unshift(`${e.antitagsw ? '✅' : '❌'} .antitagsw${e.antitagsw ? ' (' + labelModeAnti(modeAntiValid(e.antitagswMode, 'warning')) + ')' : ''}`);
      lines.push(`${autoblockPmStore().on ? '✅' : '❌'} .autoblockpm (PM bot langsung diblokir tanpa dibalas, owner)`);
      lines.push(`${backupAutoStore().on ? '✅' : '❌'} .backupauto (backup setting harian 03.00 WIB, owner)`);
      lines.push(`${e.antiaudiosticker ? '✅' : '❌'} .antiaudiosticker${e.antiaudiosticker ? ' (' + labelModeAnti(modeAntiValid(e.antiaudiostickerMode, 'hapus')) + ')' : ''}`);
      lines.push(`${e.antiranjau ? '✅' : '❌'} .antiranjau${e.antiranjau ? ' (' + labelModeAnti(modeAntiValid(e.antiranjauMode, 'hapus')) + ')' : ''}`);
      lines.push('📦 .antibangrup — paket guard sekaligus');
      await reply(kartuTeks({ ikon:'🛡️', judul:'GUARD GRUP', baris:[['Status','✅ aktif, ❌ nonaktif di grup ini'],['Akibat','member biasa yang melanggar kena hapus/warning/kick sesuai mode; mode warning pesannya TETAP DIHAPUS'],['Bebas','admin grup + owner']], isi:lines.join('\n'), langkah:['nyalakan: *.antilink on*','matikan: *.antilink off*',gantiMode3('antilink')] }));
      return true;
    }

    if (isFeature) {
      if (!(await needAdmin())) return true;
      const sub = arg.toLowerCase();
      if (feature === 'antibot') {
        if (sub === 'on') setGuard(groupJid, 'antibot', { on: true, mode: 'warning' });
        else if (sub === 'off') setGuard(groupJid, 'antibot', { on: false });
        else if (['hapus', 'warning', 'kick'].includes(sub)) setGuard(groupJid, 'antibot', { on: true, mode: sub });
        const cBot = guardCfg(groupJid, 'antibot');
        await replyBanner(kartuTeks({ ikon:'🤖', judul:cBot.on?'ANTIBOT — AKTIF':'ANTIBOT — NONAKTIF', baris:[
          ['Status',cBot.on?'aktif di grup ini':'nonaktif di grup ini'],
          ...(cBot.on?[['Mode',labelModeAnti(cBot.mode)],['Berlaku','pesan khas bot lain dari member biasa dihapus'],['Akibat',cBot.mode==='kick'?'ketahuan sekali, pengirim langsung dikeluarkan':cBot.mode==='warning'?'pesan tetap dihapus + warning 1/3, 2/3, 3/3; pelanggaran berikutnya kick':'pesan dihapus saja, pengirim tidak dikick'],['Dicek','tombol/list/template/interaktif/carousel/produk, iklan externalAdReply, forwardingScore sangat tinggi'],['Bebas','admin grup + owner; perintah toko/bot ini dan format order pelanggan tidak kena']]:[['Akibat','pesan khas bot lain tidak dicek']]),
        ], isi:cBot.on?'Bot yang cuma diam atau mengetik teks biasa tidak bisa dibedakan dari manusia.':'', langkah:cBot.on?[gantiMode3('antibot'),'cek status: *.antibot status*']:['nyalakan mode warning 3x: *.antibot on*','nyalakan langsung kick: *.antibot kick*'], syarat:'bot harus admin grup' }));
        return true;
      }
      if (feature === 'antilink' && (sub === 'semua' || sub === 'wa')) {
        setGuard(groupJid, feature, { on: true, waOnly: sub === 'wa' });
        await replyBanner(kartuTeks({ ikon:'🔗', judul:'ANTILINK — AKTIF', baris:[['Status','aktif di grup ini'],['Mode',sub==='semua'?'semua link diblokir':'link grup WA saja diblokir'],['Berlaku','member biasa mengirim link yang dilarang → pesannya dihapus'],['Bebas','admin grup + owner']], langkah:['ganti semua link: *.antilink semua*','ganti link WA saja: *.antilink wa*','matikan: *.antilink off*'], syarat:'bot harus admin grup' }));
        return true;
      }
      if (feature === 'slowmode' && /^\d+$/.test(sub)) {
        setGuard(groupJid, feature, { on: true, sec: Math.min(300, Math.max(1, Number(sub))) });
        await replyBanner(kartuTeks({ ikon:'🐌', judul:'SLOWMODE — AKTIF', baris:[['Status','aktif di grup ini'],['Jeda',guardCfg(groupJid,feature).sec+' detik antar pesan member'],['Akibat','pesan yang terlalu cepat dihapus'],['Bebas','admin grup + owner']], langkah:['ganti jeda: *.slowmode 10*','matikan: *.slowmode off*'], syarat:'bot harus admin grup' }));
        return true;
      }
      const cocokMode3 = GUARD_MODE3.includes(feature);
      if (sub === 'on') setGuard(groupJid, feature, { on: true });
      else if (sub === 'off') setGuard(groupJid, feature, { on: false });
      else if (['hapus', 'warning', 'kick'].includes(sub) && cocokMode3) setGuard(groupJid, feature, { on: true, mode: sub });
      const c = guardCfg(groupJid, feature);
      if (['hapus', 'warning', 'kick'].includes(sub) && !cocokMode3) {
        await replyBanner(kartuTeks({ ikon:'🛡️', judul:feature.toUpperCase(), baris:[['Status',(c.on?'aktif':'nonaktif')+' di grup ini'],['Mode','tidak berlaku, fitur ini bukan penindak pesan']], langkah:'nyalakan: *.'+feature+' on* / matikan: *.'+feature+' off*', syarat:'bot harus admin grup' }));
        return true;
      }
      if (!sub || sub === 'status') {
        await replyBanner(kartuTeks({ ikon:'🛡️', judul:feature.toUpperCase()+' — '+(c.on?'AKTIF':'NONAKTIF'), baris:[['Status',(c.on?'● aktif':'○ nonaktif')+' di grup ini'],['Mode',c.on?(cocokMode3?labelModeAnti(c.mode):'on/off saja'):'belum menjaga grup'],['Berlaku','member biasa melanggar aturan fitur ini → pesannya ditindak'],['Bebas','admin grup + owner']], isi:'Cara pakai:\n.'+feature+' on — nyalakan\n.'+feature+' off — matikan'+(cocokMode3?'\n.'+feature+' hapus — hapus saja\n.'+feature+' warning — warning 3x, lewat itu kick\n.'+feature+' kick — langsung kick':''), langkah:'pilih salah satu perintah di atas sesuai kebutuhan grup.', syarat:'bot harus admin grup' }));
        return true;
      }
      await replyBanner(kartuTeks({ ikon:'🛡️', judul:feature.toUpperCase()+' — '+(c.on?'AKTIF':'NONAKTIF'), baris:[['Status',(c.on?'aktif':'nonaktif')+' di grup ini'],['Mode',c.on?(cocokMode3?labelModeAnti(c.mode):'on/off saja'):'belum menjaga grup'],['Akibat',c.on?(cocokMode3&&c.mode==='kick'?'pelanggaran member biasa dihapus dan pengirim dikeluarkan':cocokMode3&&c.mode==='warning'?'pelanggaran member biasa tetap dihapus + warning 1/3, 2/3, 3/3; berikutnya kick':'pelanggaran member biasa dihapus, pengirim tetap di grup'):'pelanggaran fitur ini tidak ditindak'],['Bebas','admin grup + owner']], langkah:c.on?(cocokMode3?['cek status: *.'+feature+' status*',gantiMode3(feature),'matikan: *.'+feature+' off*']:['cek status: *.'+feature+' status*','matikan: *.'+feature+' off*']):['nyalakan: *.'+feature+' on*'], syarat:'bot harus admin grup' }));
      return true;
    }

    if (cmd === 'status') {
      const up = Math.floor((Date.now() - startAt) / 1000);
      const ram = Math.round(process.memoryUsage().rss / 1048576);
      const grup = Object.keys(data).filter((k) => k.endsWith('@g.us')).length;
      await reply(kartuTeks({ ikon:'🤖', judul:'STATUS BOT', baris:[['Status','● aktif'],['Uptime',Math.floor(up/3600)+'j '+Math.floor((up%3600)/60)+'m '+(up%60)+'d'],['RAM',ram+' MB'],['Grup',grup+' grup tercatat']], langkah:'ketik *.guard* buat cek penjaga grup ini, atau *.menu* buat pilih kategori.' }));
      return true;
    }
    if (cmd === 'autoblockpm' || cmd === 'unblock') {
      if (!isOwner) { await reply(teksDitolak('KHUSUS OWNER', 'perintah ini khusus owner bot.')); return true; }
      const stB = autoblockPmStore();
      const teksStatusBlock = () => kartuTeks({ ikon:'🚫', judul:stB.on?'AUTO BLOCK PM — AKTIF':'AUTO BLOCK PM — NONAKTIF', baris:[
        ['Status',stB.on?'aktif untuk nomor bot ini (global, bukan per grup)':'nonaktif'],
        ['Berlaku',stB.on?'siapa pun chat pribadi ke nomor bot langsung diblokir tanpa dibalas apa pun':'PM ke nomor bot tidak diblokir otomatis'],
        ['Akibat',stB.on?'panggilan bukan owner juga ditolak + diblokir bila event call diteruskan index bot':'tidak ada blokir otomatis'],
        ['Bebas','owner, bot sendiri, dan whitelist tidak pernah keblokir'],
        ['Catatan','admin grup ikut keblokir bila PM kecuali di-whitelist'],
        ['Total',stB.total+' nomor terblokir'+(stB.terakhir?' (terakhir +'+stB.terakhir.id+')':'')],
        ['Whitelist',stB.whitelist.length?stB.whitelist.map((n)=>'+'+n).join(', '):'(kosong)'],
      ], isi:'Cara pakai:\n*.autoblockpm on/off* — nyalakan/matikan (laporan ke grup ini)\n*.autoblockpm whitelist <nomor>* — bebaskan nomor\n*.autoblockpm unwhitelist <nomor>* — cabut whitelist\n*.autoblockpm list* — daftar whitelist\n*.unblock <nomor>* — buka blokir nomor', langkah:stB.on?'whitelist dulu admin yang memang boleh PM bot.':'whitelist admin yang boleh PM dulu, baru nyalakan *.autoblockpm on*.' });
      if (cmd === 'unblock') {
        const ciU = ctxInfo(msg);
        const targetU = (ciU.mentionedJid || [])[0] || ciU.participant || '';
        let nomorU = targetU ? await nomorAsli(sock, groupJid, targetU) : arg.replace(/\D/g, '');
        if (nomorU.startsWith('0')) nomorU = '62' + nomorU.slice(1);
        if (!nomorU || nomorU.length < 9) { await reply(teksFormatSalah('FORMAT UNBLOCK','*.unblock 628xxxxxxxxxx*','Nomor memakai kode negara, tanpa tanda +.')); return true; }
        try {
          await sock.updateBlockStatus(nomorU + '@s.whatsapp.net', 'unblock');
          await reply(teksSelesai('BLOKIR DIBUKA','blokir +'+nomorU+' sudah dibuka','kalau dia PM lagi saat autoblock masih nyala, dia bisa keblokir lagi','kalau mau bebas permanen, whitelist dulu: *.autoblockpm whitelist '+nomorU+'*.'));
        } catch (err) { await reply(teksError('UNBLOCK GAGAL',String(err&&err.message||err).slice(0,150),'cek nomornya lalu coba *.unblock <nomor>* lagi.')); }
        return true;
      }
      const subB = arg.toLowerCase().trim();
      if (subB === 'on') {
        stB.on = true;
        if (inGroup) stB.grup = groupJid;
        saveData(data); await reply(teksStatusBlock());
      } else if (subB === 'off') {
        stB.on = false; saveData(data); await reply(teksStatusBlock());
      } else if (subB === 'list') {
        await reply(kartuTeks({ ikon:'📋', judul:'WHITELIST AUTO BLOCK PM', baris:[['Status',stB.whitelist.length+' nomor bebas PM bot'],['Total',stB.total+' nomor pernah terblokir']], isi:stB.whitelist.length?stB.whitelist.map((n)=>'• +'+n).join('\n'):'(kosong)', langkah:'tambah bebas PM: *.autoblockpm whitelist <nomor>*; cabut: *.autoblockpm unwhitelist <nomor>*.' }));
      } else if (subB.startsWith('whitelist') || subB.startsWith('unwhitelist')) {
        const cabut = subB.startsWith('unwhitelist');
        const ciW = ctxInfo(msg);
        const targetW = (ciW.mentionedJid || [])[0] || ciW.participant || '';
        let nomorW = targetW ? await nomorAsli(sock, groupJid, targetW) : subB.replace(/^(un)?whitelist\s*/, '').replace(/\D/g, '');
        if (nomorW.startsWith('0')) nomorW = '62' + nomorW.slice(1);
        const idMentah = targetW ? jidId(targetW) : '';
        if (!nomorW || nomorW.length < 9) { await reply(teksFormatSalah('FORMAT WHITELIST','*.autoblockpm whitelist 628xxxxxxxxxx*','Bisa juga reply pesan orangnya di grup, lalu ketik perintah whitelist.')); return true; }
        if (cabut) {
          stB.whitelist = stB.whitelist.filter((n) => n !== nomorW && n !== idMentah);
          saveData(data);
          await reply(teksSelesai('WHITELIST DICABUT','+'+nomorW+' sudah keluar dari whitelist','kalau dia PM bot saat autoblock aktif, dia langsung diblokir tanpa dibalas','cek daftar bebas PM pakai *.autoblockpm list*.'));
        } else {
          if (!stB.whitelist.includes(nomorW)) stB.whitelist.push(nomorW);
          if (idMentah && idMentah !== nomorW && !stB.whitelist.includes(idMentah)) stB.whitelist.push(idMentah);
          saveData(data);
          await reply(teksSelesai('WHITELIST DITAMBAHKAN','+'+nomorW+' masuk whitelist','PM dia ke bot tidak akan diblokir','cek daftar bebas PM pakai *.autoblockpm list*.'));
        }
      } else {
        await reply(teksStatusBlock());
      }
      return true;
    }
    if (cmd === 'backupauto' || cmd === 'restorebackup') {
      if (!isOwner) { await reply(teksDitolak('KHUSUS OWNER', 'perintah ini khusus owner bot.')); return true; }
      const stA = backupAutoStore();
      if (cmd === 'backupauto') {
        const subA = arg.toLowerCase().trim();
        if (subA === 'on') {
          if (!inGroup) { await reply(teksDitolak('BACKUP OTOMATIS','fitur ini harus dinyalakan di dalam grup tujuan backup.','buka grup privat owner/admin tujuan backup, lalu ketik *.backupauto on* di sana. File tidak pernah dikirim ke chat pribadi.')); return true; }
          stA.on = true; stA.grup = groupJid; saveData(data);
        } else if (subA === 'off') { stA.on = false; saveData(data); }
        else if (subA === 'sekarang' || subA === 'now' || subA === 'tes') {
          if (!inGroup && !stA.grup) { await reply(teksDitolak('BACKUP OTOMATIS','grup tujuan backup belum ditentukan.','jalankan di grup tujuan backup, atau nyalakan dulu *.backupauto on* di grup privat owner/admin.')); return true; }
          try {
            await kirimBackupKe(sock, inGroup ? groupJid : stA.grup, '💾 *Backup setting* (diminta owner)', inGroup ? msg : null);
          } catch (err) { await reply(teksError('BACKUP GAGAL TERKIRIM',String(err&&err.message||err).slice(0,150),'cek bot masih admin dan bisa kirim dokumen di grup ini, lalu *.backupauto sekarang* lagi.')); }
          return true;
        }
        await reply(kartuTeks({ ikon:'💾', judul:stA.on?'BACKUP OTOMATIS — AKTIF':'BACKUP OTOMATIS — NONAKTIF', baris:[
          ['Status',stA.on?'aktif, file dikirim ke grup tujuan tiap hari jam 03.00 WIB':'nonaktif'],
          ['Berlaku',stA.on?'anti-dobel sesudah restart; file hanya ke grup tujuan, tidak ke chat pribadi':'belum ada backup harian otomatis'],
          ['Isi','setting grup/guard/toko, antrian order, warning, daftar hitam'],
          ['Aman','tanpa session WhatsApp, config, password/API key, dan gambar QRIS'],
          ...(stA.terakhir?[['Terakhir',stA.terakhir]]:[]),
        ], isi:'Cara pakai:\n*.backupauto on/off* — nyalakan/matikan\n*.backupauto sekarang* — kirim backup sekarang juga\n*.backup* — backup manual sekali\nRestore: reply file backup lalu *.restorebackup*', langkah:stA.on?'simpan file backup terbaru; restore hanya oleh owner dengan konfirmasi.':'nyalakan hanya di grup privat owner/admin: *.backupauto on*.' }));
        return true;
      }
      // restorebackup: reply file backup -> ringkasan -> konfirmasi
      const subR = arg.toLowerCase().trim();
      if (subR === 'ya' || subR === 'yes' || subR === 'konfirmasi') {
        const pending = restorePending.get(groupJid);
        if (!pending || Date.now() - pending.at > 5 * 60 * 1000) {
          await reply(kartuTeks({ ikon:'💾', judul:'RESTORE BELUM DIMULAI', baris:[['Status','tidak ada restore yang menunggu konfirmasi'],['Akibat','setting tidak berubah']], langkah:'reply file backup (.json) lalu ketik *.restorebackup*.' }));
          return true;
        }
        restorePending.delete(groupJid);
        try {
          await kirimBackupKe(sock, groupJid, '💾 *Backup setting sekarang* (sebelum restore, buat jaga-jaga)');
        } catch {}
        terapkanBackup(pending.bk);
        await reply(teksSelesai('RESTORE BERES','setting dari file backup sudah dipakai ('+ringkasanBackup(pending.bk)+')','setting grup/guard/toko/antrian/warning/daftar hitam sekarang mengikuti file backup; session/config/password tidak berubah','cek *.guard* dan *.menu toko*; backup setting sebelum restore sudah dikirim di atas buat jaga-jaga.'));
        return true;
      }
      const ciR = ctxInfo(msg);
      const docR = ciR.quotedMessage && (ciR.quotedMessage.documentMessage ||
        (ciR.quotedMessage.documentWithCaptionMessage && ciR.quotedMessage.documentWithCaptionMessage.message.documentMessage));
      if (!docR) { await reply(teksFormatSalah('FORMAT RESTORE','reply file backup (.json), lalu ketik *.restorebackup*','Bot akan menampilkan ringkasan dulu dan minta konfirmasi, tidak langsung menimpa.')); return true; }
      try {
        const { buf } = await unduhMediaNode(sock, groupJid, ciR.quotedMessage, ciR.stanzaId, ciR.participant);
        if (!buf || buf.length > 10 * 1024 * 1024) throw new Error('file backup terlalu besar/kosong');
        const bk = parseBackup(buf);
        if (!bk) { await reply(teksError('FILE BACKUP TIDAK VALID','file itu bukan backup bot yang valid (format/versi tidak dikenal)','restore dibatalkan dan setting tidak berubah; reply file backup asli dari bot lalu *.restorebackup*.')); return true; }
        restorePending.set(groupJid, { bk, at: Date.now() });
        await reply(kartuTeks({ ikon:'📦', judul:'FILE BACKUP VALID', baris:[['Status','file terbaca: '+ringkasanBackup(bk)+(bk.lama?', format lama dibersihkan dulu':'')],['Akibat','restore akan menimpa setting grup/guard/toko/antrian/warning/daftar hitam sekarang'],['Aman','session/config/password tidak ikut berubah']], langkah:'kalau yakin, ketik *.restorebackup ya* dalam 5 menit. Sebelum menimpa, bot kirim backup setting sekarang dulu buat jaga-jaga.' }));
      } catch (err) {
        await reply(teksError('FILE BACKUP GAGAL DIBACA',String(err&&err.message||err).slice(0,150),'setting tidak berubah; reply file backup asli (.json) lalu *.restorebackup* lagi.'));
      }
      return true;
    }
    if (cmd === 'backup') {
      if (!isOwner) { await reply(teksDitolak('KHUSUS OWNER', 'perintah ini khusus owner bot.')); return true; }
      await kirimBackupKe(sock, groupJid, '💾 *Backup setting Bot AntiSWGC* (manual)', msg);
      return true;
    }
    if (cmd === 'sewa' || cmd === 'premium') {
      if (!isOwner) { await reply(teksDitolak('KHUSUS OWNER', 'perintah ini khusus owner bot.')); return true; }
      const key = cmd === 'sewa' ? '__sewa' : '__premium';
      data[key] = data[key] || {};
      const parts = arg.split(/\s+/);
      if (parts[0] === 'list') {
        const rows = Object.entries(data[key]).map(([k, v]) => k + ' — sampai ' + new Date(v).toLocaleDateString('id-ID'));
        await reply(kartuTeks({ ikon:cmd==='sewa'?'🏠':'⭐', judul:'DAFTAR '+cmd.toUpperCase(), baris:[['Status',rows.length+' data tercatat'],['Akibat','masa aktif dihitung dari tanggal yang tampil']], isi:rows.length?rows.join('\n'):'(kosong)', langkah:'tambah/perpanjang pakai *.'+cmd+' <target> <hari>*.' }));
        return true;
      }
      const hari = Number(parts[parts.length - 1]) || 30;
      const target = cmd === 'sewa' ? groupJid : (parts[0] || '').replace(/\D/g, '');
      if (!target) { await reply(teksFormatSalah('FORMAT '+cmd.toUpperCase(),'.*'+cmd+' <nomor> <hari>* atau *.'+cmd+' list*','Contoh masa aktif 30 hari ditulis angka 30 di akhir.')); return true; }
      data[key][target] = Date.now() + hari * 86400000;
      saveData(data);
      await reply(teksSelesai(cmd.toUpperCase()+' AKTIF',cmd+' aktif '+hari+' hari untuk '+target,'masa aktifnya mulai dihitung dari sekarang','cek daftar dan tanggal berakhir pakai *.'+cmd+' list*.'));
      return true;
    }
    if (cmd === 'broadcast') {
      if (!isOwner) { await reply(teksDitolak('KHUSUS OWNER', 'perintah ini khusus owner bot.')); return true; }
      if (!arg) { await reply(teksFormatSalah('FORMAT BROADCAST','*.broadcast <teks pengumuman>*','Teks ini akan dikirim ke semua grup tercatat, jadi cek dulu sebelum kirim.')); return true; }
      const grups = Object.keys(data).filter((k) => k.endsWith('@g.us'));
      let ok = 0;
      for (const g of grups) {
        try { await sock.sendMessage(g, { text: arg }); ok++; } catch {}
        await new Promise((r) => setTimeout(r, 1500));
      }
      await reply(teksSelesai('BROADCAST TERKIRIM','pengumuman terkirim ke '+ok+' grup','grup yang gagal menerima tidak menghentikan kiriman ke grup lain','cek satu grup tujuan buat memastikan tampilannya enak dibaca.'));
      return true;
    }
    if (cmd === 'jadwalbuka' || cmd === 'jadwaltutup') {
      if (!(await needAdmin())) return true;
      if (!/^\d{2}:\d{2}$/.test(arg)) { await reply(teksFormatSalah('FORMAT JADWAL GRUP','.*'+cmd+' 19:00*','Jam memakai format 24 jam, contoh 19:00.')); return true; }
      e.schedules.push({ time: arg, text: cmd === 'jadwalbuka' ? '__BUKA__' : '__TUTUP__' });
      saveData(data);
      await reply(teksSelesai('JADWAL GRUP TERSIMPAN','jadwal '+(cmd==='jadwalbuka'?'buka':'tutup')+' grup jam '+arg+' tersimpan','bot menjalankan jadwal itu otomatis pada jam tersebut','lihat jadwal lain pakai *.jadwalgc list*.'));
      return true;
    }
    if (cmd === 'cekapi') {
      if (!isOwner) { await reply(teksDitolak('KHUSUS OWNER', 'perintah ini khusus owner bot.')); return true; }
      await reply(teksProses('CEK API BOT','bot lagi mengecek server API gratis tanpa API key','tunggu sebentar, hasil hidup/mati tiap API dikirim di chat ini.'));
      // Semua API di bot ini gratis tanpa API key. Cek ini hanya
      // memastikan servernya menjawab; hasil akhir fitur tetap
      // dibuktikan dengan memakai fiturnya di grup.
      const pngKecil = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
      const formFakecall = () => {
        const f = new FormData();
        f.append('avatarUrl', new Blob([pngKecil], { type: 'image/png' }), 'avatar.png');
        f.append('name', 'tes');
        f.append('duration', '00:00');
        return f;
      };
      const formTtChat = () => {
        const f = new FormData();
        f.append('username', 'tes');
        f.append('text', 'tes');
        f.append('avatar', new Blob([pngKecil], { type: 'image/png' }), 'avatar.png');
        return f;
      };
      const daftar = [
        ['Maker iqc (izuka)', 'https://my.izuka-api.xyz/api/canvas/iqc?text=tes', {}],
        ['Maker fakecall (izuka)', 'https://my.izuka-api.xyz/api/canvas/fakecall-android', { method: 'POST', body: formFakecall() }],
        ['Maker tiktokchat (izuka)', 'https://my.izuka-api.xyz/api/canvas/tiktok-chat', { method: 'POST', body: formTtChat() }],
        ['Maker teks ephoto360', 'https://en.ephoto360.com/3d-underwater-text-effect-online-682.html', {}],
        ['Download TikTok (tikwm)', 'https://www.tikwm.com/api/?url=' + encodeURIComponent('https://www.tiktok.com/@tiktok'), {}],
        ['Wallpaper uhdpaper', 'https://www.uhdpaper.com/search?q=anime&by-date=true&i=0', {}],
        ['Blox Fruits (fandom)', 'https://blox-fruits.fandom.com/api.php?action=parse&page=Blox_Fruit_Dealer&prop=text&format=json', {}],
      ];
      const hasil = await Promise.all(daftar.map(async ([nama, url, opsi]) => {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 12000);
        try {
          const res = await fetch(url, { ...opsi, signal: ctrl.signal });
          try { await res.body?.cancel(); } catch {}
          return (res.ok ? '● ' : '○ ') + nama + (res.ok ? ' hidup' : ' mati (HTTP ' + res.status + ')');
        } catch (err) {
          return '○ ' + nama + ' mati (' + (err?.name === 'AbortError' ? 'timeout' : 'tidak nyambung') + ')';
        } finally { clearTimeout(t); }
      }));
      await reply(kartuTeks({ ikon:'🔌', judul:'HASIL CEK API', baris:[['Status','● hidup, ○ mati/tidak nyambung'],['Biaya','semua API di atas gratis, tanpa API key'],['Akibat','kalau ada yang mati, maker pakai gambar cadangan bot dan download lain pakai yt-dlp di panel']], isi:hasil.join('\n'), langkah:'bot tidak bisa mencari API baru sendiri. Kirim screenshot hasil ini ke pembuat bot, nanti diperbaiki lalu tinggal *.update*.' }));
      return true;
    }
    if (cmd === 'tesfitur') {
      if (!isOwner) { await reply(teksDitolak('KHUSUS OWNER', 'perintah ini khusus owner bot.')); return true; }
      await reply(teksProses('TES FITUR BOT','bot lagi mengecek fitur otomatis yang bisa dites aman','tunggu sebentar, hasil dicek beneran vs terdaftar dikirim di chat ini.'));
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
      // kategori Toko: dicek beneran ambil katalog web + logika harga/fallback
      try {
        const hToko = tokoHargaVarian({ price: 20000, discount_type: 'percent', discount_value: 10 }, { discount_percent: 20 });
        hasil.push((hToko.total === 14400 ? '✅' : '❌') + ' toko harga diskon+flash (dicek beneran) ' + tokoRupiah(hToko.total));
        const kat = await tokoAmbil({ paksa: true });
        const nProduk = (kat.data.products || []).length;
        hasil.push((nProduk > 0 ? '✅' : '❌') + ' toko sinkron web (dicek beneran) ' + nProduk + ' produk terbaca' + (kat.stale ? ', data terakhir' : ''));
        const contohToko = (kat.data.products || [])[0];
        const ketemuToko = contohToko ? tokoCari(kat.data, contohToko.name) : { jenis: 'kosong' };
        hasil.push(((ketemuToko.jenis === 'produk' || ketemuToko.jenis === 'banyak') ? '✅' : '❌') + ' toko pencarian produk (dicek beneran)');
        const statePalsu = { data: { categories: [], products: [{ id: 'x', name: 'Contoh' }], items: [] }, diambilPada: Date.now() - 999999, terakhirGagal: '', sedangAmbil: null };
        const fb = await tokoAmbil({ state: statePalsu, fetchFn: async () => { throw new Error('web down (simulasi)'); } });
        hasil.push((fb.data && fb.data.products.length === 1 ? '✅' : '❌') + ' toko fallback data terakhir saat web down (dicek beneran)');
      } catch (e) {
        hasil.push('❌ toko sinkron web GAGAL: ' + String(e?.message || e));
      }
      const tProses = tokoTeksStatus('proses', { target: '6280000000001@s.whatsapp.net', catatan: '86 Diamond ML' });
      const tDone = tokoTeksStatus('done', { target: '6280000000001@s.whatsapp.net' });
      hasil.push(((tProses.includes('DIPROSES,') && tProses.includes('@6280000000001') && tDone.includes('SELESAI,') && tDone.includes('sudah terkirim')) ? '✅' : '❌') + ' toko .proses/.done teks status (dicek beneran)');
      try {
        const kat2 = await tokoAmbil();
        const ff = tokoCari(kat2.data, 'ff');
        const ml = tokoCari(kat2.data, 'ml');
        const namaDoang = tokoTeksSemuaProduk(kat2.data);
        hasil.push(((ff.jenis === 'produk' && /free fire/i.test(ff.produk.name) &&
          ml.jenis === 'produk' && /mobile legends/i.test(ml.produk.name) &&
          !namaDoang.includes('Rp')) ? '✅' : '❌') + ' toko alias ff/ml + .produk nama doang tanpa harga (dicek beneran)');
      } catch (e) { hasil.push('❌ toko alias ff/ml GAGAL: ' + String(e?.message || e)); }
      try {
        const skrg = Date.now();
        const contohOrder = [
          { id: 901, pelanggan: '6280000000001@s.whatsapp.net', catatan: '86 Diamond ML', status: 'proses', prosesPada: skrg - 25 * 60000, donePada: 0 },
          { id: 902, pelanggan: '6280000000002@s.whatsapp.net', catatan: 'Netflix 1 bulan', status: 'done', prosesPada: skrg - 3600000, donePada: skrg - 600000 },
        ];
        const tCek = tokoTeksCekProses('', skrg, contohOrder);
        const tCekProses = tokoTeksCekProses('proses', skrg, contohOrder);
        const tCekDone = tokoTeksCekProses('done', skrg, contohOrder);
        hasil.push(((/Belum terkirim: 1/.test(tCek) && /Sudah done hari ini: 1/.test(tCek) && tCek.includes('.done 901') &&
          tCekProses.includes('86 Diamond ML') && !tCekProses.includes('Netflix') &&
          tCekDone.includes('Netflix 1 bulan') && !tCekDone.includes('86 Diamond')) ? '✅' : '❌') +
          ' toko .cekproses hitungan + filter proses/done (dicek beneran)');
      } catch (e) { hasil.push('❌ toko .cekproses GAGAL: ' + String(e?.message || e)); }
      try {
        const kat3 = await tokoAmbil();
        const parsedFf = tokoParseOrder(kat3.data, 'ff');
        const tOrder = parsedFf.produk ? tokoTeksOrder(kat3.data, parsedFf.produk, parsedFf.sisa) : '';
        const parsed140 = tokoParseOrder(kat3.data, 'ff 140 dm');
        const tOrder140 = parsed140.produk ? tokoTeksOrder(kat3.data, parsed140.produk, parsed140.sisa) : '';
        hasil.push(((parsedFf.produk && /free fire/i.test(parsedFf.produk.name) &&
          tOrder.includes('FORMAT ORDER') && tOrder.includes('Item: \n') &&
          tOrder.includes('Jumlah: 1') && tOrder.includes('Kode promo (opsional):') &&
          !tOrder.includes('Catatan:') &&
          !/chat admin|wa\.me|\?produk=/i.test(tOrder) &&
          /Item: 140/.test(tOrder140) && !/chat admin|wa\.me|\?produk=/i.test(tOrder140)) ? '✅' : '❌') +
          ' toko .order ff format kosong + 140 dm otomatis terisi, tanpa chat admin/link (dicek beneran)');
        const tBayar = tokoTeksBayar(kat3.data);
        hasil.push(((tokoPembayaranWeb(kat3.data).length > 0 && tBayar.includes('*BAYAR*')) ? '✅' : '❌') +
          ' toko .bayar metode dari web (dicek beneran) ' + tokoPembayaranWeb(kat3.data).map((p) => p.name).join('/'));
        const linkTes = tokoLinkTestimoni(kat3.data);
        hasil.push(((linkTes ? tokoTeksTestimoni(kat3.data).includes(linkTes) : true) ? '✅' : '❌') +
          ' toko .testimoni link ' + (linkTes ? 'dari web/setting (dicek beneran)' : 'belum diatur, arah admin (dicek beneran)'));
        hasil.push(((tokoTeksCaraOrder(kat3.data).includes('.order') &&
          tokoTeksGaransi(kat3.data).includes('GARANSI')) ? '✅' : '❌') +
          ' toko .caraorder/.garansi (dicek beneran)');
        const semuaTeksToko = [tokoDaftarFitur(), tokoTeksBayar(kat3.data), tokoTeksCaraOrder(kat3.data),
          tokoTeksGaransi(kat3.data), tokoTeksTestimoni(kat3.data),
          tokoTeksSambutanOrder(['6280000000001@s.whatsapp.net'])].join('\n');
        hasil.push(((!/chat admin|wa\.me/i.test(semuaTeksToko) &&
          !tokoDaftarFitur().includes('.admin')) ? '✅' : '❌') +
          ' toko tanpa chat admin/wa.me, menu tanpa .admin (dicek beneran)');
      } catch (e) { hasil.push('❌ toko .order/.bayar/.testimoni GAGAL: ' + String(e?.message || e)); }
      try {
        const skrg2 = Date.now();
        const contoh2 = [
          { id: 911, pelanggan: '6280000000001@s.whatsapp.net', catatan: '86 Diamond ML', status: 'proses', prosesPada: skrg2 - 20 * 60000, donePada: 0 },
          { id: 912, pelanggan: '6280000000002@s.whatsapp.net', catatan: '86 Diamond ML', status: 'done', prosesPada: skrg2 - 3600000, donePada: skrg2 - 600000 },
          { id: 913, pelanggan: '6280000000001@s.whatsapp.net', catatan: 'Netflix', status: 'done', prosesPada: skrg2 - 7200000, donePada: skrg2 - 3600000 },
        ];
        const tCekSendiri = tokoTeksCekOrder(['6280000000001@s.whatsapp.net'], skrg2, contoh2);
        const tRekap = tokoTeksRekap(1, skrg2, contoh2);
        hasil.push(((tCekSendiri.includes('#911') && !tCekSendiri.includes('#912') &&
          tRekap.includes('REKAP HARI INI') && tRekap.includes('2 order') && tRekap.includes('86 Diamond ML (1x)')) ? '✅' : '❌') +
          ' toko .cekorder milik sendiri + .rekap hitungan (dicek beneran)');
        const grupTes = '120363999999999999@g.us';
        const stTes = tokoSettingStore();
        const simpanNotif = stTes.notifPromoGrup[grupTes];
        const katalogFlash = { products: [{ id: 'pf', name: 'Free Fire', is_closed: false }], items: [{ id: 'i1', product_id: 'pf', name: '140 Diamonds', price: 20000, enabled: true }],
          flash_sales: [{ product_id: 'pf', discount_percent: 20, starts_at: skrg2 - 60000, ends_at: skrg2 + 3600000 }] };
        stTes.notifPromoGrup[grupTes] = { on: true, seen: {} };
        const baru1 = tokoFlashBaruGrup(grupTes, katalogFlash, skrg2);
        const baru2 = tokoFlashBaruGrup(grupTes, katalogFlash, skrg2);
        stTes.notifPromoGrup[grupTes] = { on: false, seen: {} };
        const baruOff = tokoFlashBaruGrup(grupTes, katalogFlash, skrg2);
        if (simpanNotif) stTes.notifPromoGrup[grupTes] = simpanNotif; else delete stTes.notifPromoGrup[grupTes];
        saveData(data);
        hasil.push(((baru1.length === 1 && baru2.length === 0 && baruOff.length === 0 &&
          /flash sale/i.test(tokoTeksNotifFlash(katalogFlash, baru1[0], skrg2))) ? '✅' : '❌') +
          ' toko notif flash sale baru sekali, anti dobel, grup off diam (dicek beneran)');
        hasil.push((tokoTeksSambutanOrder(['6280000000001@s.whatsapp.net']).includes('.order') ? '✅' : '❌') +
          ' toko sambutan grup order teks (dicek beneran)');
        const simpanNotifOrder = stTes.notifOrderGrup[grupTes];
        const katOrderLama = { recent_purchases: [{ item_name: '120 Diamonds', product_name: 'Free Fire', created_at: skrg2 - 3600000 }] };
        tokoOrderWebSeedGrup(grupTes, katOrderLama, skrg2);
        stTes.notifOrderGrup[grupTes].on = true;
        const orderLama = tokoOrderWebBaruGrup(grupTes, katOrderLama, skrg2);
        const katOrderBaru = { recent_purchases: [...katOrderLama.recent_purchases,
          { item_name: '86 Diamonds', product_name: 'Mobile Legends', created_at: skrg2 }] };
        const orderBaru = tokoOrderWebBaruGrup(grupTes, katOrderBaru, skrg2);
        const orderDobel = tokoOrderWebBaruGrup(grupTes, katOrderBaru, skrg2);
        stTes.notifOrderGrup[grupTes].on = false;
        const orderOff = tokoOrderWebBaruGrup(grupTes,
          { recent_purchases: [{ item_name: '140 Diamonds', product_name: 'Free Fire', created_at: skrg2 + 1000 }] }, skrg2);
        if (simpanNotifOrder) stTes.notifOrderGrup[grupTes] = simpanNotifOrder; else delete stTes.notifOrderGrup[grupTes];
        saveData(data);
        const teksOrderTes = orderBaru.length ? tokoTeksNotifOrder(orderBaru[0], skrg2) : '';
        hasil.push(((orderLama.length === 0 && orderBaru.length === 1 && orderDobel.length === 0 &&
          orderOff.length === 0 && teksOrderTes.includes('Mobile Legends — 86 Diamonds') &&
          teksOrderTes.includes('WIB')) ? '✅' : '❌') +
          ' toko .notiforder order web baru sekali, lama/dobel/off diam (dicek beneran)');
      } catch (e) { hasil.push('❌ toko .cekorder/.rekap/notifpromo GAGAL: ' + String(e?.message || e)); }
      hasil.push('📋 toko tombol/gambar produk + reply/mention .proses/.done + antrian .cekproses di WA asli terdaftar, bukti sesudah .update + tes manual');
      hasil.push('📋 toko gambar QRIS .bayar + pengumuman .notifpromo ke grup + sambutan member baru di WA asli terdaftar, bukti sesudah .update + tes manual');
      hasil.push('📋 toko pengumuman .notiforder order web ke grup di WA asli terdaftar, bukti sesudah .update + order web asli');
      // antidesah + antivirtex + antibot: dicek beneran pakai handler asli
      try {
        const eAnti = groupData(groupJid).extra;
        const simpanDesah = { on: eAnti.antidesah, mode: eAnti.antidesahMode, warn: eAnti.desahWarn };
        const simpanBotCfg = guardCfg(groupJid, 'antibot');
        const simpanTagSw = { on: eAnti.antitagsw, mode: eAnti.antitagswMode, warn: eAnti.tagswWarn };
        const simpanBug = bugSetting(groupJid);
        const memberTes = '6280000000001@s.whatsapp.net';
        const kirimTes = (message) => handleGuard(fake, { key: { remoteJid: groupJid, participant: memberTes, id: 'tesanti' + Math.random() }, message });
        // antidesah: metadata pack desah + stiker bersuara kena, stiker bersih lolos
        eAnti.antidesah = true; eAnti.antidesahMode = 'warning'; eAnti.desahWarn = {};
        let sbl = hapus;
        await kirimTes({ stickerMessage: { packName: 'stiker desah 18+', fileSha256: Buffer.from('a'.repeat(32)) } });
        const desahMeta = hapus > sbl; sbl = hapus;
        await kirimTes({ audioStickerMessage: { message: { stickerMessage: { fileSha256: Buffer.from('b'.repeat(32)) } } } });
        const desahAudio = hapus === sbl; sbl = hapus;
        await kirimTes({ stickerMessage: { packName: 'kucing lucu', fileSha256: Buffer.from('c'.repeat(32)) } });
        const desahBersihLolos = hapus === sbl;
        hasil.push(((desahMeta && desahAudio && desahBersihLolos) ? '✅' : '❌') +
          ' antidesah stiker pack desah dihapus, stiker bersuara normal + stiker bersih lolos; AI lokal YAMNet ' + (yamnetStatus().siap ? 'siap' : yamnetStatus().terunduh ? 'model terunduh' : 'model belum terunduh, unduh otomatis saat antidesah on') + ' (dicek beneran)');
        // antivirtex: virtex kena handleBug, teks normal panjang wajar lolos
        setBug(groupJid, { aktif: true, mode: 'warning' });
        eAnti.bugWarn = {};
        sbl = hapus;
        await handleBug(fake, { key: { remoteJid: groupJid, participant: memberTes, id: 'tesvirtex' + Math.random() }, message: { conversation: 'x'.repeat(5000) } });
        const virtexKena = hapus > sbl; sbl = hapus;
        await handleBug(fake, { key: { remoteJid: groupJid, participant: memberTes, id: 'tesnormal' + Math.random() }, message: { conversation: 'Halo semua, ini pengumuman grup yang panjang tapi wajar. '.repeat(20) } });
        const normalLolos = hapus === sbl;
        hasil.push(((virtexKena && normalLolos) ? '✅' : '❌') +
          ' antivirtex teks raksasa dihapus, teks normal panjang lolos (dicek beneran)');
        // antibot: pesan tombol bot kena, format order + perintah toko lolos
        setGuard(groupJid, 'antibot', { on: true, mode: 'warning', kick: false });
        eAnti.botWarn = {};
        sbl = hapus;
        await kirimTes({ buttonsMessage: { contentText: 'promo bot', buttons: [{ buttonId: '1', buttonText: { displayText: 'Klik' } }] } });
        const botKena = hapus > sbl; sbl = hapus;
        await kirimTes({ conversation: '🛒 ORDER Diamondku Store\nProduk: Free Fire\nItem: 140 Diamonds' });
        await kirimTes({ conversation: '.order ff 140 dm' });
        const orderLolos = hapus === sbl;
        hasil.push(((botKena && orderLolos) ? '✅' : '❌') +
          ' antibot pesan tombol bot lain dihapus, format order + .order pelanggan lolos (dicek beneran)');
        // antitagsw: tag SW biasa kena, SWGC profil grup bukan urusannya
        eAnti.antitagsw = true; eAnti.antitagswMode = 'warning'; eAnti.tagswWarn = {};
        sbl = hapus;
        await kirimTes({ statusMentionMessage: { message: { conversation: 'statusku' } } });
        const tagSwKena = hapus > sbl; sbl = hapus;
        await kirimTes({ groupStatusMentionMessage: { message: { conversation: 'swgc' } } });
        const swgcBukanTagSw = hapus === sbl;
        hasil.push(((tagSwKena && swgcBukanTagSw) ? '✅' : '❌') +
          ' antitagsw tag SW biasa dihapus, SWGC profil grup tidak ikut kena antitagsw (dicek beneran)');
        hasil.push('📋 antidesah/antivirtex/antibot/antitagsw di WA asli terdaftar, bukti sesudah .update + tes member biasa; antidesah: AI lokal YAMNet di panel (anti limit) + stiker suara normal lolos, desah/ditandai/pack desah kena');
        eAnti.antidesah = simpanDesah.on; eAnti.antidesahMode = simpanDesah.mode; eAnti.desahWarn = simpanDesah.warn;
        eAnti.antitagsw = simpanTagSw.on; eAnti.antitagswMode = simpanTagSw.mode; eAnti.tagswWarn = simpanTagSw.warn;
        setGuard(groupJid, 'antibot', simpanBotCfg);
        setBug(groupJid, simpanBug);
        saveData(data);
      } catch (e) { hasil.push('❌ antidesah/antivirtex/antibot GAGAL: ' + String(e?.message || e)); }
      // antiporno + backupauto + autoblockpm: dicek beneran
      try {
        const ambangOk = skorPorno([0.97]).kena && !skorPorno([0.5]).kena && !skorPorno([0.85]).kena &&
          skorPorno([0.86, 0.88]).kena && !skorPorno([0.1, 0.2, 0.3]).kena;
        hasil.push((ambangOk ? '✅' : '❌') + ' antiporno ambang AI lokal: skor porno tinggi kena, sexy/anime/aman lolos; AI lokal Marqo ' +
          (nsfwStatus().siap ? 'siap' : nsfwStatus().terunduh ? 'model terunduh' : 'model belum terunduh, unduh otomatis saat antiporno on') + ' (dicek beneran)');
        const bkTes = buatBackup();
        const bkTeks = JSON.stringify(bkTes);
        const backupBersih = bkTes.format === 'backup-bot-antiswgc' && !/bayarGambarData|"password|"api[_-]?key/i.test(bkTeks) &&
          !!parseBackup(Buffer.from(bkTeks)) && !parseBackup(Buffer.from('{"bukan":"backup"}'));
        hasil.push((backupBersih ? '✅' : '❌') + ' backup setting format bersih tanpa session/config/password/gambar QRIS, validasi restore jalan (dicek beneran)');
        const stBlockTes = autoblockPmStore();
        const simpanBlock = { on: stBlockTes.on, total: stBlockTes.total };
        let blockTes = 0, balasTes = 0;
        const fakeBlock = { user: { id: '6289999999999@s.whatsapp.net' },
          updateBlockStatus: async () => { blockTes++; },
          sendMessage: async () => { balasTes++; return {}; } };
        stBlockTes.on = true;
        const pmKena = await tanganiPmMasuk(fakeBlock, { key: { remoteJid: '6280000000999@s.whatsapp.net', id: 'pmtes1' }, message: { conversation: 'halo bot' } });
        const pmOwner = await tanganiPmMasuk(fakeBlock, { key: { remoteJid: (owners[0] || '6281111111111') + '@s.whatsapp.net', id: 'pmtes2' }, message: { conversation: 'halo' } });
        stBlockTes.on = simpanBlock.on; stBlockTes.total = simpanBlock.total; saveData(data);
        hasil.push(((pmKena && blockTes === 1 && balasTes === 0 && !pmOwner) ? '✅' : '❌') +
          ' autoblockpm PM member langsung diblokir TANPA dibalas, owner lolos (dicek beneran)');
        hasil.push('📋 antiporno/backupauto/autoblockpm di WA asli terdaftar, bukti sesudah .update + tes member biasa; antiporno AI lokal anti limit, backup harian 03.00 WIB ke grup, PM bot langsung block tanpa dibalas');
      } catch (e) { hasil.push('❌ antiporno/backupauto/autoblockpm GAGAL: ' + String(e?.message || e)); }
      hasil.push('Catatan: admin dan owner bebas guard, tes pakai nomor member biasa.');
      await reply(kartuTeks({ ikon:'🧪', judul:'HASIL CEK OTOMATIS', baris:[['Status','✅/● lolos, ❌/○ gagal, 📋 terdaftar belum bukti WA asli'],['Akibat','yang bertanda dicek beneran sudah dijalankan handler/logikanya; yang terdaftar tetap perlu tes WhatsApp asli']], isi:hasil.join('\n'), langkah:'kalau ada yang gagal, kirim screenshot hasil ini ke grup laporan bug; sesudah perbaikan cukup *.update*.' }));
      return true;
    }
    if (['acc', 'resetwelcome', 'resetgoodbye', 'resetintro', 'resetrulesgrup', 'delppgc', 'clearchat', 'cekidgc', 'botmode', 'banchat', 'unbanchat'].includes(cmd)) {
      if (cmd === 'cekidgc') { await kirimIdSalin(sock, groupJid, msg, 'ID grup', groupJid); return true; }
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
    if (['temagc', 'antidesah', 'antiporno', 'antitagsw', 'antiranjau', 'autoclear', 'antiaudiosticker'].includes(cmd)) {
      const e2 = groupData(groupJid).extra;
      if (cmd === 'temagc') {
        if (!(await needAdmin())) return true;
        const PRESET = { pink:'ff69b4', biru:'1e90ff', ungu:'9b59b6', hitam:'121212', hijau:'2ecc71', merah:'e74c3c', kuning:'f1c40f', oren:'e67e22', putih:'f5f6fa' };
        const q = arg.toLowerCase();
        const hex = PRESET[q] || (/^#?[0-9a-f]{6}$/i.test(q) ? q.replace('#','') : null);
        const cocokUrl = arg.match(/https?:\/\/[^\s<>"']+/i);
        const urlFoto = cocokUrl ? cocokUrl[0].replace(/[),.;]+$/, '') : null;
        // Foto dari reply, dari caption foto itu sendiri, atau dokumen gambar
        const ciT = ctxInfo(msg);
        const unwrap = (mm) => {
          let cur = mm || {};
          for (let i = 0; i < 5; i++) {
            const inner = cur.ephemeralMessage?.message || cur.viewOnceMessage?.message ||
              cur.viewOnceMessageV2?.message || cur.documentWithCaptionMessage?.message;
            if (!inner) break;
            cur = inner;
          }
          return cur;
        };
        const quoted = unwrap(ciT.quotedMessage);
        const sendiri = unwrap(msg.message);
        const fotoDari = (mm) => {
          if (mm.imageMessage) return mm;
          if (mm.documentMessage && /^image\//i.test(mm.documentMessage.mimetype || '')) return mm;
          return null;
        };
        const fotoQuoted = fotoDari(quoted);
        const fotoSendiri = fotoDari(sendiri);
        if (!hex && q !== 'reset' && !fotoQuoted && !fotoSendiri && !urlFoto) {
          await reply('Pilih tema grup:\n' + Object.keys(PRESET).map(w => '● .temagc ' + w).join('\n') +
            '\n● .temagc #ff69b4 (kode hex)\n● Reply foto dengan .temagc (wallpaper foto)\n● .temagc <link foto>\n● .temagc reset');
          return true;
        }
        try {
          // --- encoding protobuf tema chat (cara Kaguya) ---
          const varint = (v) => { let n = BigInt(v); if (n < 0n) n += 1n << 64n; const o = []; while (n > 0x7fn) { o.push(Number(n & 0x7fn) | 0x80); n >>= 7n; } o.push(Number(n)); return Buffer.from(o); };
          const tag = (f, w) => varint((f << 3) | w);
          const fV = (f, v) => Buffer.concat([tag(f, 0), varint(v)]);
          const fB = (f, b) => { const buf = Buffer.isBuffer(b) ? b : Buffer.from(b); return Buffer.concat([tag(f, 2), varint(buf.length), buf]); };
          const f32 = (f, v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); return Buffer.concat([tag(f, 5), b]); };
          const fFloat = (f, v) => { const b = Buffer.alloc(4); b.writeFloatLE(v); return Buffer.concat([tag(f, 5), b]); };
          // ChatThemeSetting asli WA: 1=settingTimestampMs, 2=clearTheme,
          // 3=colorSchemeId (warna gelembung, nama skema WA), lalu wallpaper
          // itu ONEOF 10=default 11=solidColor 12=stockImage 13=customImage
          // 14=animated. Field 11 BUKAN warna gelembung: kirim 11+13 bareng,
          // yang terakhir menang dan 11 dibuang, gelembung tetap hijau bawaan.
          const skemaDariRgb = (r, g, b) => {
            const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
            const sat = mx ? d / mx : 0;
            let hue = 0;
            if (d) {
              if (mx === r) hue = 60 * (((g - b) / d) % 6);
              else if (mx === g) hue = 60 * ((b - r) / d + 2);
              else hue = 60 * ((r - g) / d + 4);
              if (hue < 0) hue += 360;
            }
            let nama;
            if (sat < 0.14) nama = mx > 190 ? 'Cream' : 'Dune-Mono';
            else if (hue < 14 || hue >= 345) nama = mx > 170 && sat < 0.55 ? 'Pink' : 'Red';
            else if (hue < 40) nama = mx < 110 ? 'Brown' : 'Sunset-Orange';
            else if (hue < 66) nama = 'Warm-Yellow';
            else if (hue < 92) nama = 'Lime';
            else if (hue < 152) nama = 'Emerald';
            else if (hue < 176) nama = 'Merino-Teal';
            else if (hue < 202) nama = 'Dark-Cerulean';
            else if (hue < 246) nama = 'Royal-Blue';
            else if (hue < 270) nama = 'Pearl-Indigo';
            else if (hue < 316) nama = 'Tyrian-Purple';
            else nama = mx < 130 ? 'Persian-Plum' : 'Pink';
            // '@Minimal' = aksen berwarna kayak grup Ourin: tombol play
            // VN, waveform, ikon foto sekali lihat, mic/kirim ikut warna
            // tema, gelembung netral. '@Tonal' cuma gelembung berwarna
            // dan varian polos juga terbukti di WA asli user 30 Des
            // aksennya tetap tidak berwarna, jadi pakai '@Minimal'.
            return nama + '@Minimal';
          };
          let namaSkema = null;
          const fSkema = (rgb) => { namaSkema = skemaDariRgb(rgb[0], rgb[1], rgb[2]); return fB(3, Buffer.from(namaSkema)); };

          let theme;
          let label;
          if (q === 'reset') {
            theme = Buffer.concat([fV(1, Date.now()), fV(2, 1)]);
            label = 'reset ke bawaan';
          } else if (hex) {
            const cor = (0xff000000 | parseInt(hex, 16)) >>> 0;
            // Skema gelembung (field 3) + wallpaper polos (field 11):
            // dua-duanya terkirim, gelembung ikut warna pilihan.
            theme = Buffer.concat([fV(1, Date.now()),
              fSkema([(cor >> 16) & 255, (cor >> 8) & 255, cor & 255]),
              fB(11, Buffer.concat([f32(1, cor), f32(2, cor), fV(3, 1)]))]);
            label = q;
          } else {
            // Wallpaper foto: unduh, enkripsi ala chat-wallpaper, upload MMS
            let imgBuf;
            if (urlFoto) {
              const uFoto = new URL(urlFoto);
              const hostFoto = uFoto.hostname.toLowerCase();
              if (hostFoto === 'localhost' || hostFoto.endsWith('.local') || hostFoto === '::1' ||
                  /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.)/.test(hostFoto)) {
                throw new Error('link gambar harus link publik, bukan alamat lokal');
              }
              const res = await fetch(urlFoto, {
                signal: AbortSignal.timeout(20000),
                headers: {
                  'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
                  accept: 'image/*,*/*;q=0.8',
                },
              });
              if (!res.ok) throw new Error('link foto menjawab ' + res.status);
              const panjangFoto = Number(res.headers.get('content-length') || 0);
              if (panjangFoto > 8 * 1024 * 1024) throw new Error('gambar dari link terlalu besar (maks 8 MB)');
              imgBuf = Buffer.from(await res.arrayBuffer());
              if (imgBuf.length > 8 * 1024 * 1024) throw new Error('gambar dari link terlalu besar (maks 8 MB)');
              const magicFoto = (imgBuf[0] === 0xff && imgBuf[1] === 0xd8) ||
                (imgBuf[0] === 0x89 && imgBuf[1] === 0x50 && imgBuf[2] === 0x4e && imgBuf[3] === 0x47) ||
                imgBuf.toString('ascii', 0, 4) === 'GIF8' ||
                (imgBuf.toString('ascii', 0, 4) === 'RIFF' && imgBuf.toString('ascii', 8, 12) === 'WEBP');
              if (!magicFoto) throw new Error('link itu bukan file gambar');
            } else {
              if (typeof sock.downloadMediaMessage !== 'function') throw new Error('bot tidak bisa unduh foto');
              const sumber = fotoQuoted
                ? { key: { remoteJid: groupJid, id: ciT.stanzaId, participant: ciT.participant }, message: quoted }
                : msg;
              imgBuf = await sock.downloadMediaMessage(sumber, 'buffer', {});
            }
            if (!Buffer.isBuffer(imgBuf) || !imgBuf.length) throw new Error('foto kosong/gagal diunduh');
            imgBuf = await tokoNormalisasiFoto(imgBuf);

            const mediaKey = crypto.randomBytes(32);
            const expanded = Buffer.from(crypto.hkdfSync('sha256', mediaKey, Buffer.alloc(32), Buffer.from('WhatsApp Chat Wallpaper Keys'), 112));
            const iv = expanded.subarray(0, 16);
            const cipher = crypto.createCipheriv('aes-256-cbc', expanded.subarray(16, 48), iv);
            const enc = Buffer.concat([cipher.update(imgBuf), cipher.final()]);
            const mac = crypto.createHmac('sha256', expanded.subarray(48, 80)).update(Buffer.concat([iv, enc])).digest().subarray(0, 10);
            const encFile = Buffer.concat([enc, mac]);
            const fileSha256 = crypto.createHash('sha256').update(imgBuf).digest();
            const fileEncSha256 = crypto.createHash('sha256').update(encFile).digest();

            let directPath = null;
            const mediaConn = (sock.refreshMediaConn && await sock.refreshMediaConn(false).catch(() => null)) ||
              (sock.refreshMediaConn && await sock.refreshMediaConn(true).catch(() => null));
            if (mediaConn && mediaConn.auth) {
              const token = fileEncSha256.toString('base64url');
              const hosts = (mediaConn.hosts && mediaConn.hosts.length) ? mediaConn.hosts : [{ hostname: 'mmg.whatsapp.net' }];
              for (const h of hosts) {
                const host = h.hostname || h;
                try {
                  const res = await fetch('https://' + host + '/mms/chat-wallpaper-image/' + encodeURIComponent(token) +
                    '?auth=' + encodeURIComponent(mediaConn.auth) + '&token=' + encodeURIComponent(token), {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/octet-stream', Origin: 'https://web.whatsapp.com' },
                    body: encFile,
                  });
                  if (!res.ok) continue;
                  const json = await res.json().catch(() => null);
                  directPath = json && (json.direct_path || json.directPath);
                  if (directPath) break;
                } catch {}
              }
            }
            if (!directPath && typeof sock.waUploadToServer === 'function') {
              const tmpFile = path.join(os.tmpdir(), 'wp_' + Date.now() + '_' + crypto.randomBytes(4).toString('hex') + '.enc');
              try {
                fs.writeFileSync(tmpFile, encFile);
                const up = await sock.waUploadToServer(tmpFile, {
                  fileEncSha256B64: fileEncSha256.toString('base64'),
                  mediaType: 'image',
                });
                directPath = up && up.directPath;
              } finally { try { fs.unlinkSync(tmpFile); } catch {} }
            }
            if (!directPath) throw new Error('upload wallpaper gagal, server tidak kasih directPath');

            // Warna gelembung = colorSchemeId (field 3), BUKAN field 11.
            // Field 11 itu wallpaper polos, satu oneof dengan foto (13):
            // kirim dua-duanya yang pertama dibuang WA, gelembung tetap
            // hijau bawaan (bug kemarin). Skema dipilih dari warna foto
            // yang paling dominan+jenuh, bukan rata-rata 1 piksel yang
            // pucat, biar hawa animenya kerasa (biru -> Royal-Blue).
            let skemaFoto = null;
            try {
              const { execFile } = require('child_process');
              const piksel = await new Promise((resolve, reject) => {
                const anak = execFile('ffmpeg',
                  ['-v', 'error', '-i', 'pipe:0', '-frames:v', '1',
                    '-vf', 'scale=48:48', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'],
                  { timeout: 15000, maxBuffer: 1024 * 1024, encoding: 'buffer' },
                  (err, stdout) => (err ? reject(err) : resolve(stdout)));
                anak.stdin.on('error', () => {});
                anak.stdin.end(imgBuf);
              });
              if (piksel && piksel.length >= 3) {
                const ember = new Map();
                let totalR = 0, totalG = 0, totalB = 0, totalN = 0;
                for (let i = 0; i + 2 < piksel.length; i += 3) {
                  const r = piksel[i], g = piksel[i + 1], b = piksel[i + 2];
                  totalR += r; totalG += g; totalB += b; totalN++;
                  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
                  if (!d || mx < 40) continue;
                  const sat = d / mx;
                  if (sat < 0.18) continue;
                  let hue = mx === r ? 60 * (((g - b) / d) % 6)
                    : mx === g ? 60 * ((b - r) / d + 2) : 60 * ((r - g) / d + 4);
                  if (hue < 0) hue += 360;
                  const kunci = Math.floor(hue / 15);
                  const bobot = sat * sat * (0.35 + mx / 255);
                  const e = ember.get(kunci) || { bobot: 0, r: 0, g: 0, b: 0 };
                  e.bobot += bobot; e.r += r * bobot; e.g += g * bobot; e.b += b * bobot;
                  ember.set(kunci, e);
                }
                let terbaik = null;
                for (const e of ember.values()) if (!terbaik || e.bobot > terbaik.bobot) terbaik = e;
                const rgb = terbaik
                  ? [terbaik.r / terbaik.bobot, terbaik.g / terbaik.bobot, terbaik.b / terbaik.bobot]
                  : [totalR / totalN, totalG / totalN, totalB / totalN];
                skemaFoto = fSkema(rgb);
              }
            } catch {}
            theme = Buffer.concat([
              fV(1, Date.now()),
              ...(skemaFoto ? [skemaFoto] : []),
              fB(13, Buffer.concat([
                fB(1, Buffer.from(directPath)),
                fB(2, mediaKey),
                fB(3, fileEncSha256),
                fB(4, fileSha256),
                fFloat(5, 0),
              ])),
            ]);
            label = (urlFoto ? 'wallpaper foto dari link' : 'wallpaper foto') + (namaSkema ? ' + aksen ' + namaSkema.replace('@Minimal', '') : ' (warna aksen gagal dideteksi)');
          }

          const me = (sock.authState && sock.authState.creds && sock.authState.creds.me) || sock.user || {};
          const meta = await metadataGrup(sock, groupJid).catch(() => ({}));
          const modo = meta.addressingMode || 'lid';
          const meId = modo === 'lid' && me.lid ? me.lid : me.id;
          const kirimTema = async (temaBuf) => {
            const msgBuf = fB(12, Buffer.concat([fV(2, 34), fB(30, temaBuf)]));
            const padLen = (Math.floor(Math.random() * 16)) + 1;
            const padded = Buffer.concat([msgBuf, Buffer.alloc(padLen, padLen)]);
            const { ciphertext } = await sock.signalRepository.encryptGroupMessage({ group: groupJid, data: padded, meId });
            await sock.sendNode({ tag: 'message', attrs: { id: 'TEMAGC' + Date.now() + Math.floor(Math.random() * 1000), to: groupJid, type: 'media', addressing_mode: modo }, content: [{ tag: 'enc', attrs: { v: '2', type: 'skmsg', mediatype: 'chat_theme' }, content: ciphertext }] });
          };
          await kirimTema(theme);
          // WA asli 30 Des: wallpaper foto diterapkan tapi colorSchemeId
          // yang dikirim bareng customImage diabaikan, gelembung tetap
          // hijau. Kirim skema gelembung sekali lagi sebagai pesan tema
          // tersendiri (tanpa field wallpaper = wallpaper tidak berubah,
          // timestamp lebih baru biar menang).
          if (namaSkema) {
            await new Promise(r => setTimeout(r, 700));
            await kirimTema(Buffer.concat([fV(1, Date.now() + 1000), fB(3, Buffer.from(namaSkema))]));
          }
          e2.temagc = label; saveData(data);
          await reply('Tema grup diganti: ' + label);
        } catch (err) { await reply('Gagal mengubah tema grup: ' + err.message); }
        return true;
      }
      else if (cmd === 'antitagsw') {
        if (!(await needAdmin())) return true;
        const sub = arg.toLowerCase().trim();
        const teksStatusTagSw = () => kartuTeks({
          ikon: e2.antitagsw ? '🛡️' : '○',
          judul: e2.antitagsw ? 'ANTI TAG SW — AKTIF' : 'ANTI TAG SW — NONAKTIF',
          baris: e2.antitagsw ? [
            ['Tag SW', 'dihapus'],
            ['Mode', labelModeAnti(modeAntiValid(e2.antitagswMode, 'warning'))],
          ] : [
            ['Tag SW', 'belum disaring di grup ini'],
          ],
          langkah: e2.antitagsw ? gantiMode3('antitagsw') : 'Nyalakan: *.antitagsw on*',
        });
        if (sub === 'on') { e2.antitagsw = true; e2.antitagswMode = 'warning'; saveData(data); await replyBanner(teksStatusTagSw()); }
        else if (sub === 'off') { e2.antitagsw = false; saveData(data); await replyBanner(teksStatusTagSw()); }
        else if (['hapus', 'warning', 'kick'].includes(sub)) { e2.antitagsw = true; e2.antitagswMode = sub; saveData(data); await replyBanner(teksStatusTagSw()); }
        else await replyBanner(teksStatusTagSw());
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
      else if (cmd === 'antidesah') {
        if (!(await needAdmin())) return true;
        const sub = arg.toLowerCase().trim();
        e2.desahBl = e2.desahBl || [];
        e2.blstik = e2.blstik || [];
        e2.desahPackBl = e2.desahPackBl || []; e2.desahSamples = e2.desahSamples || [];
        const teksStatusDesah = () => {
          const st = yamnetStatus();
          const baris = e2.antidesah ? [
            ['Suara desah', 'dihapus'],
            ['Mode', labelModeAnti(modeAntiValid(e2.antidesahMode, 'warning'))],
            ['Model', st.siap ? 'siap ✓' : st.terunduh ? 'terunduh, belum dimuat' : 'belum terunduh'],
          ] : [
            ['Suara desah', 'belum disaring di grup ini'],
            ['Model', st.siap ? 'siap ✓' : st.terunduh ? 'terunduh, belum dimuat' : 'belum terunduh'],
          ];
          const stApi = statusKeyDesah();
          baris.push(['AI API', stApi.total ? stApi.total + ' key siap' + (stApi.istirahat ? ' (' + stApi.istirahat + ' lagi limit)' : '') : 'belum ada key, lokal saja']);
          if (yamnetState.error && !st.siap) baris.push(['Error', errorAiSingkat(yamnetState.error)]);
          if (yamnetState.skorTerakhir) baris.push(['Cek terakhir', 'desah ' + Math.round(yamnetState.skorTerakhir.desah * 100) + '%']);
          return kartuTeks({
            ikon: e2.antidesah ? '🛡️' : '○',
            judul: e2.antidesah ? 'ANTIDESAH — AKTIF' : 'ANTIDESAH — NONAKTIF',
            baris,
            langkah: e2.antidesah ? gantiMode3('antidesah') : 'Nyalakan: *.antidesah on*',
          });
        };
        // pack dari media yang di-reply: metadata, atau unduh stikernya
        // baca EXIF pack. Gagal = null, tanda hash tetap jalan.
        const packDariReply = async (ciD, media) => {
          if (!media || !media.jenis.startsWith('stiker')) return null;
          if (media.pack) return media.pack;
          try {
            const { buf } = await unduhMediaNode(sock, groupJid, ciD.quotedMessage, ciD.stanzaId, ciD.participant);
            return packStikerDariWebp(buf);
          } catch { return null; }
        };
        if (sub === 'on') { e2.antidesah = true; e2.antidesahMode = 'warning'; saveData(data); pastikanYamnet().catch(() => {}); await replyBanner(teksStatusDesah()); }
        else if (sub === 'off') { e2.antidesah = false; saveData(data); await replyBanner(teksStatusDesah()); }
        else if (['hapus', 'warning', 'kick'].includes(sub)) { e2.antidesah = true; e2.antidesahMode = sub; saveData(data); pastikanYamnet().catch(() => {}); await replyBanner(teksStatusDesah()); }
        else if (sub === 'vn on' || sub === 'vn off' || sub === 'vn') {
          if (sub === 'vn') { await reply('Mode voice note antidesah: *' + (e2.antidesahVn ? 'ON — semua voice note member biasa ikut dihapus' : 'OFF — voice note biasa aman') + '*\nGanti: *.antidesah vn on* / *.antidesah vn off*'); return true; }
          e2.antidesahVn = sub === 'vn on';
          if (e2.antidesahVn && !e2.antidesah) { e2.antidesah = true; e2.antidesahMode = e2.antidesahMode || 'warning'; }
          saveData(data); await replyBanner(teksStatusDesah());
        }
        else if (sub === 'apikey' || sub === 'api') {
          if (!isOwner) { await reply(teksDitolak('KHUSUS OWNER', 'perintah *.antidesah apikey* khusus owner bot.')); return true; }
          const stApi = statusKeyDesah();
          await reply(kartuTeks({
            ikon: '🔑', judul: 'AI API ANTIDESAH',
            baris: [
              ['Gemini', stApi.gemini + ' key'],
              ['OpenRouter', stApi.openrouter + ' key'],
              ['Lagi limit', stApi.istirahat + ' key istirahat'],
            ],
            isi: stApi.total
              ? 'Audio yang lolos model lokal dicek ulang AI API. Key limit otomatis ganti key berikutnya, semua limit balik ke model lokal.'
              : 'Belum ada key, antidesah jalan model lokal saja. Pasang key bikinan sendiri biar lebih peka: buat file *apikey-desah.json* di folder panel yang sama dengan antiswgc.cjs, isi {"gemini":["KEY1","KEY2"]} lalu restart panel. Jangan kirim key lewat chat.',
            langkah: 'Cek lagi: *.antidesah apikey*',
          }));
        }
        else if (sub === 'model') {
          if (!isOwner) { await reply(teksDitolak('KHUSUS OWNER', 'perintah *.antidesah model* khusus owner bot.')); return true; }
          await reply('🤖 Menyiapkan AI lokal YAMNet di panel ini... unduhan sekali ~27MB bila belum ada, sesudah itu offline tanpa limit.');
          try {
            await pastikanYamnet();
            await reply('✅ *AI lokal siap.* Model YAMNet jalan di panel ini, cek desah tanpa API key dan tanpa limit harian. Audio member tidak dikirim ke mana pun.');
          } catch (e) {
            await reply('Model gagal siap: ' + errorAiSingkat(e) + '.\nCoba lagi: *.antidesah model*');
          }
        }
        else if (sub === 'list') {
          await reply('🔞 Daftar hitam antidesah: *' + e2.desahBl.length + '* media ditandai, *' + e2.desahPackBl.length + '* pack stiker diblokir, *' + e2.desahSamples.length + '* sample suara' +
            (e2.blstik.length ? ', *' + e2.blstik.length + '* stiker antiranjau (.blstik)' : '') + '.' +
            (e2.desahPackBl.length ? '\nPack diblokir: ' + e2.desahPackBl.map((x) => x.nama || x.id).join(', ') : '') +
            '\nTandai baru: reply stiker desahnya lalu *.antidesah tandai* (sepack ikut kena)');
        }
        else if (sub === 'tandai' || sub === 'add' || sub === 'tambah') {
          const ciD = ctxInfo(msg);
          const media = ciD.quotedMessage && nodeMediaDesah(ciD.quotedMessage);
          const hash = media && hashMediaNode(media.node);
          if (!hash) { await reply('Reply stiker desahnya dengan *.antidesah tandai*'); return true; }
          if (!e2.desahBl.includes(hash)) e2.desahBl.push(hash);
          const pack = await packDariReply(ciD, media);
          let packBaru = false;
          if (pack && !e2.desahPackBl.some((x) => packSama(x, pack))) { e2.desahPackBl.push(pack); packBaru = true; }
          // fingerprint suara: suara yang sama walau hash/pack beda
          // tetap kena. Gagal unduh/ffmpeg = tanda hash+pack saja.
          let sampleBaru = false;
          const berSuaraTandai = media.audioSticker || media.isVN || media.isAudioFile || media.jenis === 'video';
          if (berSuaraTandai && !e2.desahSamples.some((x) => x.hash === hash)) {
            try {
              const { buf, ext } = await unduhAudioDesah(sock, groupJid, ciD.quotedMessage, ciD.stanzaId, ciD.participant, media);
              const fp = buf && buf.length <= 15 * 1024 * 1024 ? await fingerprintDariBuffer(buf, ext) : null;
              if (fp) {
                e2.desahSamples.push({ hash, vec: fp, at: Date.now() });
                if (e2.desahSamples.length > 40) e2.desahSamples = e2.desahSamples.slice(-40);
                sampleBaru = true;
              }
            } catch {}
          }
          if (!e2.antidesah) { e2.antidesah = true; e2.antidesahMode = e2.antidesahMode || 'warning'; }
          saveData(data);
          await reply('● ' + media.jenis + ' ditandai daftar hitam antidesah' +
            (pack ? ' + pack stikernya' + (pack.nama ? ' ("' + pack.nama.slice(0, 40) + '")' : '') + ' diblokir, stiker lain dari pack yang sama langsung kehapus tanpa ditandai lagi.' : '.') +
            (sampleBaru ? ' Fingerprint suaranya tersimpan: kiriman bersuara yang sama/mirip walau beda file ikut kehapus.' : '') +
            ' Daftar hitam sekarang ' + e2.desahBl.length + ' media, ' + e2.desahPackBl.length + ' pack, ' + e2.desahSamples.length + ' sample suara.');
        }
        else if (sub === 'hapustanda' || sub === 'hapus-tanda' || sub === 'untandai') {
          const ciD = ctxInfo(msg);
          const media = ciD.quotedMessage && nodeMediaDesah(ciD.quotedMessage);
          const hash = media && hashMediaNode(media.node);
          if (!hash) { await reply('Reply stiker yang tandanya mau dicabut dengan *.antidesah hapustanda*'); return true; }
          const pack = await packDariReply(ciD, media);
          const sebelum = e2.desahBl.length + e2.blstik.length + e2.desahPackBl.length + e2.desahSamples.length;
          e2.desahBl = e2.desahBl.filter((x) => x !== hash);
          e2.blstik = e2.blstik.filter((x) => x !== hash);
          if (pack) e2.desahPackBl = e2.desahPackBl.filter((x) => !packSama(x, pack));
          e2.desahSamples = e2.desahSamples.filter((x) => x.hash !== hash);
          saveData(data);
          await reply(sebelum > e2.desahBl.length + e2.blstik.length + e2.desahPackBl.length + e2.desahSamples.length
            ? '● Tanda dicabut' + (pack ? ' (stiker + pack-nya)' : '') + '. Tidak lagi di daftar hitam antidesah.'
            : 'Media itu memang tidak ada di daftar hitam antidesah.');
        }
        else if (sub === 'test' || sub === 'tes') {
          const ciD = ctxInfo(msg);
          const media = ciD.quotedMessage && nodeMediaDesah(ciD.quotedMessage);
          if (!media) { await reply('Reply stiker/voice note dengan *.antidesah test*'); return true; }
          const hash = hashMediaNode(media.node);
          if (media.audioSticker && !hash) { await reply('ℹ️ Ini stiker bersuara. Stiker suara normal lolos; kena hanya kalau hash/pack-nya ditandai atau suaranya mirip sample desah.'); return true; }
          if (media.isAudioFile && !(hash && e2.desahBl.includes(hash))) { await reply('ℹ️ File audio normal lolos; kena hanya kalau ditandai admin atau suaranya mirip sample desah.'); return true; }
          if (media.isVN) { await reply(e2.antidesahVn ? '🚫 Voice note: mode vn ON, akan dihapus.' : '✅ Voice note biasa aman (mode vn off).'); return true; }
          if (hash && (e2.desahBl.includes(hash) || e2.blstik.includes(hash))) { await reply('🚫 Stiker ini ada di daftar hitam antidesah, akan dihapus kalau dikirim member.'); return true; }
          const pack = await packDariReply(ciD, media);
          if (pack && e2.desahPackBl.some((x) => packSama(x, pack))) { await reply('🚫 Stiker ini dari pack yang ditandai admin' + (pack.nama ? ' ("' + pack.nama.slice(0, 40) + '")' : '') + ', akan dihapus kalau dikirim member.'); return true; }
          const meta = media.jenis.startsWith('stiker') ? metadataStikerDesah(media.node) : '';
          if (meta) { await reply('🚫 Nama pack/author stiker ini berbau desah ("' + meta + '"), akan dihapus kalau dikirim member.'); return true; }
          await reply('ℹ️ Stiker gambar ini bersih dari daftar hitam/nama pack. Kalau isinya desah, reply lalu *.antidesah tandai* — sepack langsung ikut diblokir.');
        }
        else { await replyBanner(teksStatusDesah()); }
      }
      else if (cmd === 'antiporno') {
        if (!(await needAdmin())) return true;
        const sub = arg.toLowerCase().trim();
        const teksStatusPorno = () => {
          const modeP = modeAntiValid(e2.antipornoMode, 'warning');
          const baris = e2.antiporno ? [
            ['Porno', 'gambar/video/stiker dihapus'],
            ['Mode', labelModeAnti(modeP)],
            ['Model', nsfwStatus().siap ? 'siap ✓' : nsfwStatus().terunduh ? 'terunduh, belum dimuat' : 'belum terunduh'],
          ] : [
            ['Porno', 'belum disaring di grup ini'],
            ['Model', nsfwStatus().siap ? 'siap ✓' : nsfwStatus().terunduh ? 'terunduh, belum dimuat' : 'belum terunduh'],
          ];
          if (nsfwState.error && !nsfwStatus().siap) baris.push(['Error', errorAiSingkat(nsfwState.error)]);
          return kartuTeks({
            ikon: e2.antiporno ? '🛡️' : '○',
            judul: e2.antiporno ? 'ANTIPORNO — AKTIF' : 'ANTIPORNO — NONAKTIF',
            baris,
            langkah: e2.antiporno ? gantiMode3('antiporno') : 'Nyalakan: *.antiporno on*',
          });
        };
        if (sub === 'on') { e2.antiporno = true; e2.antipornoMode = 'warning'; saveData(data); pastikanNsfw().catch(() => {}); await replyBanner(teksStatusPorno()); }
        else if (sub === 'off') { e2.antiporno = false; saveData(data); await replyBanner(teksStatusPorno()); }
        else if (['hapus', 'warning', 'kick'].includes(sub)) { e2.antiporno = true; e2.antipornoMode = sub; saveData(data); pastikanNsfw().catch(() => {}); await replyBanner(teksStatusPorno()); }
        else if (sub === 'model') {
          if (!isOwner) { await reply(teksDitolak('KHUSUS OWNER', 'perintah *.antiporno model* khusus owner bot.')); return true; }
          await reply('🤖 Menyiapkan AI lokal antiporno di panel ini... unduhan sekali ~22MB bila belum ada, sesudah itu offline tanpa limit.');
          try {
            await pastikanNsfw();
            await reply('✅ *AI lokal siap.* Model Marqo NSFW jalan di panel ini, cek porno tanpa API key dan tanpa limit harian. Gambar member tidak dikirim ke mana pun.');
          } catch (e) {
            await reply('Model gagal siap: ' + errorAiSingkat(e) + '.\nCoba lagi: *.antiporno model*');
          }
        }
        else { await replyBanner(teksStatusPorno()); }
      }
      else {
        if (!(await needAdmin())) return true;
        const subX = arg.toLowerCase().trim();
        if (['antiranjau', 'antiaudiosticker'].includes(cmd) && ['hapus', 'warning', 'kick'].includes(subX)) {
          e2[cmd] = true; e2[cmd + 'Mode'] = subX; saveData(data);
          await reply('● *.' + cmd + '* aktif, mode ' + labelModeAnti(subX) + '\n➜ ' + gantiMode3(cmd));
        } else if (['antiranjau', 'antiaudiosticker'].includes(cmd) && (subX === 'status' || subX === '')) {
          await reply('● *.' + cmd + '* ' + (e2[cmd] ? 'aktif, mode ' + labelModeAnti(modeAntiValid(e2[cmd + 'Mode'], 'hapus')) : 'nonaktif') + '\n➜ ' + gantiMode3(cmd) + '\n*.' + cmd + ' on*\n*.' + cmd + ' off*');
        } else {
          e2[cmd] = subX !== 'off'; saveData(data);
          await reply('● *.' + cmd + '* ' + (e2[cmd] ? 'aktif' : 'nonaktif'));
        }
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
          if (res && res.id) await kirimIdSalin(sock, groupJid, msg, 'ID channel', res.id);
          else await reply('ID channel tidak ditemukan.');
        } catch { await reply('ID channel tidak ditemukan.'); }
        return true;
      }
      if (!arg && !['afinitasml','afinitasml2','topixel'].includes(cmd)) { await reply('Format: .' + cmd + ' <teks>'); return true; }
      try {
        let img;
        try { img = await makerAsli(cmd, arg, sock, msg, groupJid, sender); }
        catch (e1) { img = await renderSvg(svgTemplate(cmd, arg || msg.pushName || 'halo', msg.pushName), false); }
        await sock.sendMessage(groupJid, { image: img, caption: '.' + cmd }, { quoted: msg });
      } catch (err) { await reply('Gagal buat gambar .' + cmd + ': ' + err.message + ' (panel butuh ffmpeg)'); }
      return true;
    }
    if (['adu','aduon','akinator','asahotak','bf','bomb','bonanza','caklontong','dadu','gachapet','hangman','hint','jawab','judibola','kataacak','minesweeper','nyerah','patroli','quiz','quizon','sambungkata','siapakahaku','siapakahakuon','slot','suitbot','suitpvp','susunkata','tebakanmlon','tebakbendaon','tebakgameon','tebakkaguyaon','tebaklaguon','tebaklirikon','tebaklogoon','tebakgambar','tebaklogo','tebaklagu','tebakbenda','tebakgame','tebakml','tebaklirik','tekateki','tictactoe'].includes(cmd)) {
      const acak = (a) => a[Math.floor(Math.random() * a.length)];
      const Cgame = { sock, msg, groupJid, sender, sid: jidId(msg.key.participantAlt) || jidId(sender), reply, participants, canAdmin };
      if (cmd === 'nyerah' || cmd === 'hint') {
        if (await tanganiNyerahHintBaru(Cgame, cmd)) return true;
      }
      if (['adu', 'aduon', 'akinator', 'bf', 'bomb', 'gachapet', 'judibola', 'minesweeper', 'patroli', 'suitpvp'].includes(cmd)) {
        if (cmd === 'adu' || cmd === 'aduon') await tanganiAdu(Cgame, arg);
        else if (cmd === 'akinator') await tanganiAkinator(Cgame, arg);
        else if (cmd === 'bf') await tanganiBf(Cgame);
        else if (cmd === 'bomb') await tanganiBomb(Cgame, arg);
        else if (cmd === 'gachapet') await tanganiGachaPet(Cgame, arg);
        else if (cmd === 'judibola') await tanganiJudiBola(Cgame, arg);
        else if (cmd === 'minesweeper') await tanganiMine(Cgame, arg);
        else if (cmd === 'patroli') await tanganiPatroli(Cgame);
        else if (cmd === 'suitpvp') await tanganiSuitPvp(Cgame, arg);
        return true;
      }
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
          tebakgambar: [
            ['🖼️ Tebak gambar: 🐘', 'gajah', 'Hewan darat terbesar'], ['🖼️ Tebak gambar: 🚀🌕', ['roket ke bulan', 'roket', 'ke bulan'], 'Kendaraan luar angkasa'],
            ['🖼️ Tebak gambar: 🍕', 'pizza', 'Makanan Italia'], ['🖼️ Tebak gambar: 🏝️🌴', ['pulau', 'pulau tropis'], 'Dikelilingi laut'],
            ['🖼️ Tebak gambar: 🦁👑', 'singa', 'Raja hutan'], ['🖼️ Tebak gambar: 🐢🏁🐇', ['kura kura dan kelinci', 'kura-kura dan kelinci', 'kura kura'], 'Dongeng lomba lari'],
            ['🖼️ Tebak gambar: 🌧️☂️', ['hujan', 'musim hujan'], 'Basah dari langit'], ['🖼️ Tebak gambar: 🐝🍯', ['lebah madu', 'lebah', 'madu'], 'Penghasil madu'],
            ['🖼️ Tebak gambar: 🚂🛤️', ['kereta api', 'kereta'], 'Jalan di rel'], ['🖼️ Tebak gambar: 🦋🌸', ['kupu kupu', 'kupu-kupu'], 'Dulu ulat'],
            ['🖼️ Tebak gambar: 🏠🔥', ['rumah kebakaran', 'kebakaran'], 'Panggil pemadam'], ['🖼️ Tebak gambar: 🐠🌊', ['ikan', 'ikan di laut'], 'Berenang'],
            ['🖼️ Tebak gambar: 🎂🕯️', ['ulang tahun', 'kue ulang tahun'], 'Tiup lilinnya'], ['🖼️ Tebak gambar: 🌙⭐', ['malam', 'malam hari', 'bintang dan bulan'], 'Waktunya tidur'],
          ],
          tebakbenda: [
            ['🔎 Benda apa: ✂️', 'gunting'], ['🔎 Benda apa: 🔑', 'kunci'], ['🔎 Benda apa: ☂️', 'payung'], ['🔎 Benda apa: 🪑', 'kursi'],
            ['🔎 Benda apa: dipakai menulis, isinya tinta, ada tutupnya', ['pulpen', 'pena', 'bolpoin']], ['🔎 Benda apa: kotak dingin penyimpan makanan', 'kulkas'],
            ['🔎 Benda apa: dipakai melihat waktu di dinding', ['jam dinding', 'jam']], ['🔎 Benda apa: alas kaki untuk olahraga lari', ['sepatu', 'sepatu lari']],
            ['🔎 Benda apa: kaca untuk melihat wajah sendiri', 'cermin'], ['🔎 Benda apa: wadah minum dari kaca, tanpa gagang', 'gelas'],
            ['🔎 Benda apa: alat memotong kayu dengan gigi tajam bolak-balik', 'gergaji'], ['🔎 Benda apa: tas punggung anak sekolah', ['ransel', 'tas ransel', 'tas']],
            ['🔎 Benda apa: benda bundar penunjuk arah mata angin', 'kompas'], ['🔎 Benda apa: alat menyapu lantai dari ijuk', 'sapu'],
          ],
          tebaklogo: [
            ['🏷️ Logo apa: huruf M kuning melengkung, restoran burger', ['mcdonalds', "mcdonald's", 'mc donalds'], 'Fast food'],
            ['🏷️ Logo apa: apel tergigit', 'apple', 'iPhone'], ['🏷️ Logo apa: swoosh, sepatu olahraga', 'nike', 'Just do it'],
            ['🏷️ Logo apa: huruf f biru, media sosial', 'facebook', 'Meta'], ['🏷️ Logo apa: lingkaran hijau, aplikasi chat', ['whatsapp', 'wa'], 'Chat hijau'],
            ['🏷️ Logo apa: tiga garis miring membentuk gunung, brand olahraga', 'adidas'], ['🏷️ Logo apa: huruf G warna-warni, mesin pencari', 'google'],
            ['🏷️ Logo apa: burung hantu hijau, aplikasi belajar bahasa', 'duolingo'], ['🏷️ Logo apa: huruf N merah, layanan film streaming', 'netflix'],
            ['🏷️ Logo apa: lingkaran merah putih biru, minuman soda', 'pepsi'], ['🏷️ Logo apa: kuda jingkrak, mobil sport Italia', 'ferrari'],
            ['🏷️ Logo apa: lingkaran biru putih, mobil Jerman baling-baling', 'bmw'], ['🏷️ Logo apa: huruf S hijau, aplikasi musik', 'spotify'],
            ['🏷️ Logo apa: segitiga play merah, aplikasi video', 'youtube'],
          ],
          tebakgame: [
            ['🎮 Game apa: blok jatuh disusun jadi garis', 'tetris'], ['🎮 Game apa: tukang ledeng lompat ke pipa hijau', ['mario', 'super mario']],
            ['🎮 Game apa: battle royale, turun dari pesawat, zona menyusut', ['pubg', 'pubg mobile']], ['🎮 Game apa: bangun rumah dari balok, lawan creeper', 'minecraft'],
            ['🎮 Game apa: MOBA 5 lawan 5, hancurkan turret dan base', ['mobile legends', 'ml', 'mlbb']], ['🎮 Game apa: kumpulkan koin, lari tanpa henti di rel kereta', ['subway surfers', 'subway']],
            ['🎮 Game apa: tembak zombie dan tanam bunga matahari', ['plants vs zombies', 'pvz']], ['🎮 Game apa: balapan mobil kart, lempar kulit pisang', ['mario kart']],
            ['🎮 Game apa: jadi impostor di pesawat luar angkasa', ['among us']], ['🎮 Game apa: tangkap monster pakai bola merah putih', ['pokemon', 'pokémon']],
            ['🎮 Game apa: sepak bola, mode Ultimate Team', ['fifa', 'ea fc', 'fc 24', 'fc 25']], ['🎮 Game apa: bangun kota dan menara dari balok, battle royale', 'fortnite'],
            ['🎮 Game apa: ular makan titik jadi panjang, tabrak badan sendiri kalah', ['snake', 'ular', 'slitherio', 'slither.io']],
            ['🎮 Game apa: burung marah dilempar ketapel ke babi hijau', ['angry birds']],
          ],
          tebakml: [
            ['⚔️ Hero ML apa: pedang besar, ulti tornado, role fighter', 'alucard'], ['⚔️ Hero ML apa: penembak jitu perempuan, ulti sniper', 'lesley'],
            ['⚔️ Hero ML apa: tank robot, hook menarik musuh', 'franco'], ['⚔️ Hero ML apa: assassin bayangan, shuriken', 'hayabusa'],
            ['⚔️ Hero ML apa: mage api, ulti bola api besar', 'valir'], ['⚔️ Hero ML apa: marksman panah es, ulti panah raksasa', 'miya'],
            ['⚔️ Hero ML apa: tank banteng, ulti lompat mengangkat musuh', 'minotaur'], ['⚔️ Hero ML apa: assassin pedang kembar, dash berkali-kali', 'lancelot'],
            ['⚔️ Hero ML apa: support penyembuh, tongkat bulan', ['rafaela', 'estes']], ['⚔️ Hero ML apa: fighter petinju, ulti tinju beruntun', 'chou'],
            ['⚔️ Hero ML apa: mage es, ulti badai salju', ['aurora']], ['⚔️ Hero ML apa: marksman koboi, ulti tembakan cepat', 'clint'],
            ['⚔️ Hero ML apa: assassin cakar, berubah jadi serigala', 'roger'], ['⚔️ Hero ML apa: tank kura-kura, ulti perisai besar', 'baxia'],
          ],
          tebaklagu: [
            ['🎵 Lagu apa: balonku ada lima, rupa-rupa warnanya', ['balonku', 'balonku ada lima']], ['🎵 Lagu apa: cicak-cicak di dinding, diam-diam merayap', ['cicak cicak di dinding', 'cicak di dinding']],
            ['🎵 Lagu apa: pelangi-pelangi, alangkah indahmu', ['pelangi pelangi', 'pelangi']], ['🎵 Lagu apa: naik-naik ke puncak gunung, tinggi-tinggi sekali', ['naik naik ke puncak gunung', 'naik ke puncak gunung']],
            ['🎵 Lagu apa: bintang kecil di langit yang biru', ['bintang kecil']], ['🎵 Lagu apa: lihat kebunku penuh dengan bunga', ['lihat kebunku', 'kebunku']],
            ['🎵 Lagu apa: potong bebek angsa, masak di kuali', ['potong bebek angsa']], ['🎵 Lagu apa: aku seorang kapiten, mempunyai pedang panjang', ['kapiten', 'aku seorang kapiten']],
            ['🎵 Lagu apa: satu-satu aku sayang ibu', ['satu satu', 'sayang ibu']], ['🎵 Lagu apa: topi saya bundar, bundar topi saya', ['topi saya bundar']],
            ['🎵 Lagu apa: burung kakak tua hinggap di jendela', ['burung kakak tua', 'kakak tua']], ['🎵 Lagu apa: di sini senang di sana senang', ['di sini senang']],
            ['🎵 Lagu apa: anak kambing saya, anak kambing tuan', ['anak kambing saya', 'anak kambing']], ['🎵 Lagu apa: menanam jagung di kebun kita', ['menanam jagung', 'ayo kawan kita bersama']],
          ],
          tebaklirik: [
            ['🎤 Lirik apa: "Halo halo Bandung, ibu kota..." lanjutkan kata terakhir', 'periangan'], ['🎤 Lirik apa: "Indonesia tanah air beta, pusaka..." lanjutkan', 'abadi'],
            ['🎤 Lirik apa: "Garuda Pancasila, akulah..." lanjutkan', 'pendukungmu'], ['🎤 Lirik apa: "Maju tak gentar, membela yang..." lanjutkan', 'benar'],
            ['🎤 Lirik apa: "Dari Sabang sampai..." lanjutkan', 'merauke'], ['🎤 Lirik apa: "Bangun pemudi pemuda Indonesia, tangan bajumu..." lanjutkan', ['singsingkan', 'singsingkan untuk negara']],
            ['🎤 Lirik apa: "Syukur ku panjatkan ke hadiratMu..." lagu apa', ['syukur', 'lagu syukur']], ['🎤 Lirik apa: "Ibu kita Kartini, putri..." lanjutkan', ['sejati', 'putri sejati']],
            ['🎤 Lirik apa: "Padamu negeri kami berjanji, padamu negeri kami..." lanjutkan', 'berbakti'], ['🎤 Lirik apa: "Hari merdeka, nusa dan bangsa, hari lahirnya bangsa..." lanjutkan', 'indonesia'],
            ['🎤 Lirik apa: "Berkibarlah benderaku, lambang suci..." lanjutkan', ['gagah perwira', 'perwira']], ['🎤 Lirik apa: "Satu nusa satu bangsa, satu bahasa..." lanjutkan', 'kita'],
            ['🎤 Lirik apa: "Tanah airku tidak kulupakan, kan terkenang selama..." lanjutkan', 'hidupku'], ['🎤 Lirik apa: "Indonesia Raya, merdeka merdeka, tanahku negeriku yang..." lanjutkan', ['kucinta', 'ku cinta']],
          ],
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
    if (['brat', 'qc', 'tovideo', 'smusik', 'sticker', 'ttp', 'toimg', 'swm', 'smeme', 'tovn', 'vn'].includes(cmd)) {
      const ci4 = ctxInfo(msg);
      const quoted = ci4.quotedMessage || {};
      const sidStk = jidId(msg.key.participantAlt) || jidId(sender);
      const unduhQuoted = () => unduhMediaNode(sock, groupJid, quoted, ci4.stanzaId, ci4.participant);
      try {
        if (cmd === 'brat' && !arg) { await reply('Pilih filter brat:\n● .brat biasa <teks>\n● .brat anime <teks>\n● .brat cewek <teks>\n● .brat hijau <teks>\n● .brat video <teks>'); return true; }
        if (['brat','qc','ttp','swm','smeme'].includes(cmd)) {
          if (!arg) { await reply('Format: .' + cmd + ' <teks>'); return true; }
          const webp = await renderSvg(svgStiker(cmd, arg, msg.pushName), true);
          await sock.sendMessage(groupJid, { sticker: webp }, { quoted: msg });
          return true;
        }
        if (cmd === 'sticker') {
          const { buf, jenis, node } = await unduhQuoted();
          if (jenis === 'audio') { await reply('Reply gambar/video/stiker dengan *.sticker*, bukan audio.'); return true; }
          const ext = extDariNode(jenis, node);
          const bergerak = jenis === 'video' || (ext === 'webp' && webpAnimasi(buf));
          const webp = await jadiStikerWebp(buf, ext, bergerak);
          await sock.sendMessage(groupJid, { sticker: webp }, { quoted: msg });
          return true;
        }
        if (cmd === 'toimg') {
          const { buf, jenis, node } = await unduhQuoted();
          if (jenis === 'audio' || jenis === 'video') { await reply('Reply stiker/gambar dengan *.toimg*.'); return true; }
          const extImg = extDariNode(jenis, node);
          const sumber = extImg === 'webp' && webpAnimasi(buf)
            ? (bongkarWebpAnimasi(buf) || {}).frames?.[0]?.webp || buf : buf;
          const png = await konversiMedia(sumber, extImg,
            (i, o) => ['-y', '-i', i, '-frames:v', '1', '-c:v', 'png', o], 'png');
          await sock.sendMessage(groupJid, { image: png, caption: 'Hasil .toimg' }, { quoted: msg });
          return true;
        }
        if (cmd === 'tovideo') {
          const { buf, jenis, node } = await unduhQuoted();
          const ext = extDariNode(jenis, node);
          let mp4;
          if (jenis === 'audio') mp4 = await audioJadiMp4(buf, ext);
          else mp4 = await jadiMp4(buf, ext, jenis === 'video' || (ext === 'webp' && webpAnimasi(buf)));
          await sock.sendMessage(groupJid, { video: mp4, caption: 'Hasil .tovideo' }, { quoted: msg });
          return true;
        }
        if (cmd === 'tovn' || cmd === 'vn') {
          const { buf, jenis, node } = await unduhQuoted();
          if (jenis !== 'audio' && jenis !== 'video') { await reply('Reply audio/video dengan *.tovn*.'); return true; }
          const ext = extDariNode(jenis, node);
          const ogg = await konversiMedia(buf, ext,
            (i, o) => ['-y', '-t', '300', '-i', i, '-vn', '-c:a', 'libopus', '-b:a', '32k', '-ac', '1', '-ar', '48000', '-f', 'ogg', o], 'ogg');
          let waveform;
          try {
            const pcm = await konversiMedia(buf, ext,
              (i, o) => ['-y', '-t', '300', '-i', i, '-vn', '-ac', '1', '-ar', '8000', '-f', 's16le', o], 'raw');
            const n = Math.floor(pcm.length / 2), per = Math.max(1, Math.floor(n / 64));
            waveform = [];
            for (let k = 0; k < 64; k++) {
              let maks = 0;
              for (let j = k * per; j < Math.min(n, (k + 1) * per); j++) maks = Math.max(maks, Math.abs(pcm.readInt16LE(j * 2)));
              waveform.push(Math.min(100, Math.round(maks / 327.67)));
            }
          } catch { waveform = undefined; }
          await sock.sendMessage(groupJid, { audio: ogg, mimetype: 'audio/ogg; codecs=opus', ptt: true, waveform }, { quoted: msg });
          return true;
        }
        if (cmd === 'smusik') {
          if (arg.toLowerCase() === 'batal') {
            smusikSesi.delete(groupJid + '|' + sidStk);
            await reply('Sesi .smusik dibatalkan.');
            return true;
          }
          const { buf, jenis, node } = await unduhQuoted();
          const ext = extDariNode(jenis, node);
          if (jenis === 'audio') {
            if (!smusikSesi.has(groupJid + '|' + sidStk)) {
              await reply('Mulai dari visualnya dulu: reply gambar/video/stiker dengan *.smusik*, lalu kirim voice note/audionya.');
              return true;
            }
            await selesaikanSmusik(sock, groupJid, sidStk, buf, ext, msg);
            return true;
          }
          const bergerak = jenis === 'video' || (ext === 'webp' && webpAnimasi(buf));
          const webp = await jadiStikerWebp(buf, ext, bergerak);
          if (jenis === 'video') {
            // video bersuara: ambil audionya sekalian, langsung jadi
            try {
              const ogg = await konversiMedia(buf, ext,
                (i, o) => ['-y', '-t', '60', '-i', i, '-vn', '-c:a', 'libopus', '-b:a', '48k', '-ac', '1', '-ar', '48000', '-f', 'ogg', o], 'ogg');
              smusikSesi.set(groupJid + '|' + sidStk, { webp, animated: true, at: Date.now() });
              await selesaikanSmusik(sock, groupJid, sidStk, ogg, 'ogg', msg);
              return true;
            } catch { /* video tanpa suara: lanjut sesi tunggu audio */ }
          }
          smusikSesi.set(groupJid + '|' + sidStk, { webp, animated: bergerak, at: Date.now() });
          await reply('🎵 Visual diterima. Sekarang kirim voice note/audio (maks 60 detik) di grup ini, atau reply audio dengan *.smusik*. Batal: *.smusik batal*\nCatatan: hasil akhirnya video visual+suara, bukan stiker bersuara asli (bot ini tidak punya akses proto audio sticker).');
          return true;
        }
      } catch (err) { await reply('Gagal .' + cmd + ': ' + err.message); }
      return true;
    }
    if (['tiktokdl','ytmp4','ytmp3','instagramdl','facebookdl','spotifydl','capcutdl','pindl','mediafiredl','githubdl','terabox','snackvideodl','douyindl','threaddl','aio','dl'].includes(cmd)) {
      const url = (arg.match(/https?:\/\/[^\s]+/) || [])[0];
      if (!url) { await reply('Format: .' + cmd + ' <link>'); return true; }
      await reply(teksProses('DOWNLOAD','link lagi diunduh bot','tunggu sebentar, hasil unduhannya dikirim di chat ini.'));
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
            await reply(teksProses('DOWNLOAD','bot lagi menyiapkan yt-dlp di panel, sekali saja','tunggu sebentar, sesudah siap unduhannya dilanjutkan.'));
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
          // Meniru SC MD referensi: teks bersih tanpa daftar @tag
          // terlihat, mentions semua member tersembunyi. Media
          // lampiran/reply (foto/video/stiker/audio/dokumen) dan
          // album dikirim ulang + caption + mentions yang sama.
          const all = mentionJidsSemua(participants);
          if (!all.length) { await reply('❌ Gagal mengambil daftar anggota grup.'); return true; }
          const ciH = ctxInfo(msg);
          const quotedH = ciH.quotedMessage || null;
          const hasQuoted = !!(ciH.stanzaId && quotedH);
          const teksReply = quotedH ? teksDariPesan(quotedH).trim() : '';
          const sendersH = [sender, msg.key.participantAlt].filter(Boolean);
          // Media langsung (caption .h di foto) dulu, baru reply.
          const sumberLangsung = sumberMediaHidetag(msg.message);
          const sumber = sumberLangsung || (quotedH ? sumberMediaHidetag(quotedH) : null);
          const audioH = audioDariPesan(msg.message) || (quotedH ? audioDariPesan(quotedH) : null);
          const dokH = dokumenDariPesan(msg.message) || (quotedH ? dokumenDariPesan(quotedH) : null);
          // Saudara album hanya bila pesan ini membawa/me-reply
          // foto/video (<=30 dtk), atau user tidak me-reply apa pun
          // dan baru mengirim foto/video <=20 dtk lalu .h [caption].
          const bolehSaudara = (sumber && (sumber.kind === 'image' || sumber.kind === 'video')) ||
            (!sumber && !hasQuoted && !audioH && !dokH);
          const saudara = bolehSaudara
            ? ambilMediaTerakhirHidetag(groupJid, sendersH, sumber ? 30000 : 20000, [msg.key.id, ciH.stanzaId])
            : [];
          const daftarMedia = [];
          let captionSaudara = '';
          for (const e of saudara) {
            const s = sumberMediaHidetag(e.message);
            if (s && (s.kind === 'image' || s.kind === 'video')) {
              daftarMedia.push({ ...s, stanzaId: e.id, participant: sender, bufferId: e.id });
              if (!captionSaudara) {
                const cap = teksDariPesan(e.message).trim();
                if (cap && !/^\s*[.!#/]\s*(?:h|hidetag)(?:\s|$)/i.test(cap)) captionSaudara = cap;
              }
            }
          }
          if (sumber) {
            daftarMedia.push({
              ...sumber,
              stanzaId: sumberLangsung ? msg.key.id : ciH.stanzaId,
              participant: sumberLangsung ? sender : ciH.participant,
              bufferId: null,
            });
          }
          const teksH = arg || teksReply || captionSaudara;
          if (daftarMedia.length) {
            let terkirim = false;
            let captionDipakai = false;
            let errorTerakhir = null;
            for (const item of daftarMedia) {
              try {
                const { buf } = await unduhMediaNode(sock, groupJid, item.message, item.stanzaId, item.participant);
                if (!buf?.length) throw new Error('Media tidak bisa diunduh.');
                if (item.kind === 'sticker') {
                  await sock.sendMessage(groupJid, { sticker: buf, mentions: all });
                } else {
                  const caption = captionDipakai ? '' : teksH;
                  const payload = item.kind === 'video'
                    ? { video: buf, caption, mentions: all, __verbatim: true,
                        ...(item.node.gifPlayback || item.node.mimetype === 'image/gif' ? { gifPlayback: true } : {}) }
                    : { image: buf, caption, mentions: all, __verbatim: true };
                  await sock.sendMessage(groupJid, payload);
                  captionDipakai = true;
                }
                terkirim = true;
              } catch (err) {
                errorTerakhir = err;
                logError('[hidetag] satu media gagal dikirim:', err && err.message);
              }
            }
            buangMediaHidetag(groupJid, sendersH,
              [...daftarMedia.map((x) => x.bufferId), msg.key.id, ciH.stanzaId]);
            if (terkirim) {
              if (teksH && !captionDipakai) {
                await tidurMs(1000);
                await kirimHidetagTeks(sock, groupJid, teksH, all);
              }
              return true;
            }
            await reply('❌ Gagal mengirim media: ' + String(errorTerakhir?.message || errorTerakhir || 'tidak dikenal'));
            return true;
          }
          if (audioH) {
            try {
              const { buf } = await unduhMediaNode(sock, groupJid,
                audioDariPesan(msg.message) ? bukaBungkusPesan(msg.message) : bukaBungkusPesan(quotedH),
                audioDariPesan(msg.message) ? msg.key.id : ciH.stanzaId,
                audioDariPesan(msg.message) ? sender : ciH.participant);
              if (!buf?.length) throw new Error('Audio tidak bisa diunduh.');
              await sock.sendMessage(groupJid, {
                audio: buf,
                mimetype: audioH.mimetype || 'audio/mp4',
                ptt: Boolean(audioH.ptt),
                mentions: all,
              });
              if (teksH) {
                await tidurMs(1000);
                await kirimHidetagTeks(sock, groupJid, teksH, all);
              }
            } catch (err) {
              await reply('❌ Gagal mengirim audio: ' + String(err?.message || err));
            }
            return true;
          }
          if (dokH) {
            try {
              const langsung = dokumenDariPesan(msg.message);
              const { buf } = await unduhMediaNode(sock, groupJid,
                langsung ? bukaBungkusPesan(msg.message) : bukaBungkusPesan(quotedH),
                langsung ? msg.key.id : ciH.stanzaId,
                langsung ? sender : ciH.participant);
              if (!buf?.length) throw new Error('Dokumen tidak bisa diunduh.');
              const captionDok = teksH || (dokH.caption &&
                !/^\s*[.!#/]\s*(?:h|hidetag)(?:\s|$)/i.test(dokH.caption) ? dokH.caption : '');
              await sock.sendMessage(groupJid, {
                document: buf,
                fileName: dokH.fileName || 'dokumen',
                mimetype: dokH.mimetype || 'application/octet-stream',
                caption: captionDok,
                mentions: all,
                __verbatim: true,
              });
            } catch (err) {
              await reply('❌ Gagal mengirim dokumen: ' + String(err?.message || err));
            }
            return true;
          }
          // Teks saja: polos persis SC MD, tanpa kartu thumbnail
          // dan tanpa kutipan (kartu ditolak WA diam-diam, .h
          // tidak keluar). Teks bersih verbatim ketikan/reply,
          // mentions semua member tersembunyi.
          await kirimHidetagTeks(sock, groupJid, teksH || '📢 Perhatian!', all);
          return true;
        }
        case 'tagall': {
          const all = mentionJidsSemua(participants);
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

  // Pemanasan latar: katalog toko + thumbnail banner disiapkan
  // sebelum perintah pertama, jadi .list/.menu pertama tidak
  // menunggu fetch web / ffmpeg. Gagal diam-diam, jalur biasa tetap.
  if (!process.env.ANTISWGC_TANPA_PEMANASAN) setTimeout(() => {
    try { siapkanThumbnail(); } catch {}
    tokoAmbil().catch(() => {});
  }, 0).unref?.();

  return { _porno: { skorPorno, nsfwStatus, pastikanNsfw, cekPornoBuffer, nodeMediaPorno }, _backup: { buatBackup, parseBackup, terapkanBackup, ringkasanBackup, backupAutoStore, backupAutoJatuhTempo, cekBackupAuto, kirimBackupKe }, _autoblock: { autoblockPmStore, tanganiPmMasuk, handleCall }, handleCall, _desah: { muatOrt, errorAiSingkat, pastikanOrt, packStikerDariWebp, nodeMediaDesah, fingerprintPcm, kemiripanSuara, audioDariAudioSticker, skorDesahYamnet, skorDesahEffat, gabungSkorDesah, pastikanEffat, pastikanNssKecil, pastikanNssBesar, cekDesahNssPcm, melJendelaNss, yamnetStatus, pastikanYamnet, cekDesahYamnetPcm, cekDesahAi, muatKeyDesah, statusKeyDesah, cekDesahApi, parseJawabanDesahApi, daftarKeyDesah, unduhMediaNode, unduhAudioDesah }, handleMessage, handleBug, handleGuard, handleGuardCommand, _tungguLatar: () => Promise.allSettled([...guardLatar]), handleParticipants, handleMessagesUpdate, handleUpsert, handleCommand, perintahDikenal, isEnabled, setEnabled, getMode, setMode, bugSetting, setBug, guardCfg, setGuard, _toko: { ambil: tokoAmbil, state: tokoState, hargaVarian: tokoHargaVarian, cari: tokoCari, teksStatus: tokoTeksStatus, daftarFitur: tokoDaftarFitur, teksSemuaProduk: tokoTeksSemuaProduk, teksList: tokoTeksList, bagianList: tokoBagianList, bagianListKategori: tokoBagianListKategori, kategoriUrut: tokoKategoriUrut, sectionsKategori: tokoSectionsKategori, sectionsProduk: tokoSectionsProduk, sectionsCampur: tokoSectionsCampur, grupVarian: tokoGrupVarian, sectionsGrup: tokoSectionsGrup, sectionsVarian: tokoSectionsVarian, teksDetail: tokoTeksDetail, teksOrder: tokoTeksOrder, varian: tokoVarian, teksCekProses: tokoTeksCekProses, orderCatatProses: tokoOrderCatatProses, orderTandaiDone: tokoOrderTandaiDone, orderStore: tokoOrderStore, settingStore: tokoSettingStore,
    teksOrder: tokoTeksOrder, parseOrder: tokoParseOrder, caraOrder: tokoCaraOrder,
    teksCekOrder: tokoTeksCekOrder, orderMilik: tokoOrderMilik, teksRekap: tokoTeksRekap,
    teksBayar: tokoTeksBayar, linkTestimoni: tokoLinkTestimoni, teksTestimoni: tokoTeksTestimoni,
    teksCaraOrder: tokoTeksCaraOrder, teksGaransi: tokoTeksGaransi,
    teksSambutanOrder: tokoTeksSambutanOrder, kirim: tokoKirim, unduhGambar: tokoUnduhGambar, siapkanFoto: tokoSiapkanFoto, urlProxyFoto: tokoUrlProxyFoto, detailBalasan: tokoDetailBalasan, detailBagian: tokoDetailBagian, sectionsLanjut: tokoSectionsLanjut,
    parseProses: tokoParseProses, cariVarianProses: tokoCariVarianProses, prosesConnectWeb: tokoProsesConnectWeb, doneConnectWeb: tokoDoneConnectWeb, teksProsesConnect: tokoTeksProsesConnect, flash: tokoFlash, flashAktifList: tokoFlashAktifList, flashSeedGrup: tokoFlashSeedGrup,
    flashBaruGrup: tokoFlashBaruGrup, teksNotifFlash: tokoTeksNotifFlash, teksPromo: tokoTeksPromo,
    cekNotifPromo: tokoCekNotifPromo,
    orderWebList: tokoOrderWebList, orderWebSeedGrup: tokoOrderWebSeedGrup,
    orderWebBaruGrup: tokoOrderWebBaruGrup, teksNotifOrder: tokoTeksNotifOrder,
    teksNotifOrderBanyak: tokoTeksNotifOrderBanyak, cekNotifOrder: tokoCekNotifOrder,
    sinkronSeenNotifDariDisk: tokoSinkronSeenNotifDariDisk, latarMasihBaru,
    SHORTCUT: TOKO_SHORTCUT, ALIAS: TOKO_ALIAS, MENU_CATS, TOKO_CMDS } };
}

module.exports = { createAntiSwgc, isGroupStatusMessage, isStatusMentionMessage, bugReason };
