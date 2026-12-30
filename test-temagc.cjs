'use strict';
process.env.ANTISWGC_TANPA_PEMANASAN = '1';
const assert = require('assert');
const fs = require('fs');
const { execFileSync } = require('child_process');
const { createAntiSwgc } = require('./antiswgc.cjs');
const OWNER='6281111111111', ADMIN='6284444444444', MEMBER='6282222222222', BOT='6283333333333';
const GRUP='120363888888888888@g.us';
const dataAwal = fs.readFileSync(__dirname + '/antiswgc.json', 'utf8');
let lolos=0,gagal=0;
async function tes(n,fn){try{await fn();lolos++;console.log('✅',n)}catch(e){gagal++;console.log('❌',n,'-',e.message)}}

// PNG asli kecil dari ffmpeg
const png = execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=c=purple:s=64x64','-frames:v','1','-f','image2pipe','-vcodec','png','pipe:1'],{maxBuffer:1024*1024});
assert.strictEqual(png[0],0x89,'png fixture');

const fetchAsli = global.fetch;
const fetchLog = [];
global.fetch = async (url, opts={}) => {
  const u = String(url);
  fetchLog.push({url:u, method:opts.method||'GET'});
  if (u.includes('mmg.whatsapp.net/mms/chat-wallpaper-image/')) {
    return { ok:true, status:200, headers:new Map(), json:async()=>({direct_path:'/v/t62.7118-24/temagc-test.enc'}) };
  }
  if (u === 'https://contoh.id/foto.png') {
    return { ok:true, status:200, headers:new Map([['content-type','image/png'],['content-length',String(png.length)]]),
      arrayBuffer:async()=>png.buffer.slice(png.byteOffset,png.byteOffset+png.length) };
  }
  if (u === 'https://contoh.id/bukan.jpg') {
    const html = Buffer.from('<html>bukan gambar</html>');
    return { ok:true, status:200, headers:new Map([['content-type','image/jpeg']]),
      arrayBuffer:async()=>html.buffer.slice(html.byteOffset,html.byteOffset+html.length) };
  }
  if (u === 'https://contoh.id/besar.jpg') {
    return { ok:true, status:200, headers:new Map([['content-type','image/jpeg'],['content-length',String(9*1024*1024)]]),
      arrayBuffer:async()=>png.buffer.slice(png.byteOffset,png.byteOffset+png.length) };
  }
  throw new Error('fetch tidak dikenal: '+u);
};
// headers.get ala Headers
const fetchMock = global.fetch;
global.fetch = async (url, opts) => {
  const r = await fetchMock(url, opts);
  const m = r.headers;
  r.headers = { get:(k)=>m.get(String(k).toLowerCase()) ?? null };
  return r;
};

const terkirim=[], nodes=[];
const bot=createAntiSwgc({ownerNumbers:[OWNER],debug:false});
const sock={user:{id:BOT+'@s.whatsapp.net'},
  authState:{creds:{me:{id:BOT+'@s.whatsapp.net'}}},
  groupMetadata:async()=>({addressingMode:'pn',participants:[
    {id:BOT+'@s.whatsapp.net',admin:'admin'},
    {id:ADMIN+'@s.whatsapp.net',admin:'admin'},
    {id:OWNER+'@s.whatsapp.net'},
    {id:MEMBER+'@s.whatsapp.net'},
  ]}),
  sendMessage:async(j,c)=>{terkirim.push(c);return{key:{id:'x'+terkirim.length}}},
  sendNode:async(n)=>{nodes.push(n);return n;},
  refreshMediaConn:async()=>({auth:'auth-test',hosts:[{hostname:'mmg.whatsapp.net'}]}),
  signalRepository:{encryptGroupMessage:async(o)=>{global.__temaPlain=o.data;(global.__temaPlains=global.__temaPlains||[]).push(o.data);return{ciphertext:Buffer.from('cipher-test')}}},
  groupParticipantsUpdate:async()=>{},groupSettingUpdate:async()=>{}};
let seq=0;
const cmd=async(teks,dari=ADMIN)=>{
  const m={key:{remoteJid:GRUP,participant:dari+'@s.whatsapp.net',id:'m'+(++seq)},message:{conversation:teks},pushName:'T'};
  return bot.handleGuardCommand(sock,m,teks);
};
const teks=()=>terkirim.map(c=>c.text||c.caption||'').join('\n---\n');


// Parser protobuf minimal buat baca field tema dari payload terenkripsi mock.
function bacaFields(buf) {
  const out = new Map(); let i = 0;
  const varint = () => { let n = 0n, s = 0n; while (true) { const b = buf[i++]; n |= BigInt(b & 0x7f) << s; if (!(b & 0x80)) break; s += 7n; } return n; };
  while (i < buf.length) {
    const t = Number(varint()), f = t >> 3, w = t & 7;
    if (w === 0) out.set(f, varint());
    else if (w === 2) { const len = Number(varint()); out.set(f, buf.subarray(i, i + len)); i += len; }
    else if (w === 5) { out.set(f, buf.subarray(i, i + 4)); i += 4; }
    else if (w === 1) { out.set(f, buf.subarray(i, i + 8)); i += 8; }
    else break;
  }
  return out;
}
function bacaTema(plain) {
  // buang padding PKCS di ekor
  const pad = plain[plain.length - 1];
  const msg = bacaFields(plain.subarray(0, plain.length - pad));
  const proto = bacaFields(msg.get(12));
  assert.strictEqual(Number(proto.get(2)), 34, 'protocol type CHAT_THEME_SETTING');
  return bacaFields(proto.get(30));
}

(async()=>{
  try {
    await tes('.temagc <link png> jadi wallpaper dari link', async()=>{
      await cmd('.temagc https://contoh.id/foto.png');
      assert.ok(teks().includes('Tema grup diganti: wallpaper foto dari link'), teks());
      assert.strictEqual(nodes.length,2,'wallpaper + skema gelembung terpisah');
      assert.strictEqual(nodes[0].content[0].attrs.mediatype,'chat_theme');
      assert.ok(fetchLog.some(f=>f.method==='POST'&&f.url.includes('/mms/chat-wallpaper-image/')),'upload MMS wallpaper');
      // Payload asli: Message{12:Protocol{2:34,30:Theme{1,3,13}}}.
      // Warna gelembung = colorSchemeId field 3. Field 11 (wallpaper
      // polos) TIDAK boleh ikut: satu oneof dengan foto 13, kirim
      // dua-duanya yang pertama dibuang WA (bug gelembung tetap hijau).
      const tema = bacaTema(global.__temaPlains[global.__temaPlains.length - 2]);
      assert.ok(!tema.has(11), 'field 11 tidak boleh ada bareng foto');
      assert.ok(tema.has(13), 'field 13 wallpaper foto ada');
      // Varian polos tanpa suffix = skema penuh (gelembung + aksen:
      // tombol play VN/mic ikut berwarna). '@Tonal' cuma gelembung,
      // aksen tetap bawaan (WA asli user 30 Des).
      assert.strictEqual(tema.get(3).toString(), 'Tyrian-Purple',
        'skema penuh polos dari foto ungu, tanpa @Tonal/@Minimal');
      assert.ok(!tema.get(3).toString().includes('@'), 'tanpa suffix varian');
      // Pesan kedua: skema saja, tanpa wallpaper (WA mengabaikan
      // colorSchemeId yang bareng customImage di WA asli user).
      const tema2 = bacaTema(global.__temaPlains[global.__temaPlains.length - 1]);
      assert.strictEqual(tema2.get(3).toString(), 'Tyrian-Purple', 'skema terpisah');
      assert.ok(!tema2.has(13) && !tema2.has(11), 'pesan skema tanpa wallpaper');
    });
    await tes('link bukan gambar ditolak walau content-type image', async()=>{
      const n=nodes.length;
      await cmd('.temagc https://contoh.id/bukan.jpg');
      assert.ok(teks().includes('link itu bukan file gambar'), teks());
      assert.strictEqual(nodes.length,n,'tidak ada tema terkirim');
    });
    await tes('link gambar >8MB ditolak', async()=>{
      const n=nodes.length;
      await cmd('.temagc https://contoh.id/besar.jpg');
      assert.ok(teks().includes('terlalu besar'), teks());
      assert.strictEqual(nodes.length,n);
    });
    await tes('link lokal ditolak tanpa fetch', async()=>{
      const f=fetchLog.length, n=nodes.length;
      await cmd('.temagc http://localhost/foto.jpg');
      assert.ok(teks().includes('link publik'), teks());
      assert.strictEqual(fetchLog.length,f,'tidak fetch localhost');
      assert.strictEqual(nodes.length,n);
    });
    await tes('member biasa ditolak', async()=>{
      const n=nodes.length;
      await cmd('.temagc https://contoh.id/foto.png', MEMBER);
      assert.ok(/KHUSUS ADMIN|khusus admin/i.test(teks()), teks());
      assert.strictEqual(nodes.length,n);
    });
    await tes('.temagc biru: skema gelembung + wallpaper polos', async()=>{
      await cmd('.temagc biru');
      const tema = bacaTema(global.__temaPlains[global.__temaPlains.length - 2]);
      assert.strictEqual(tema.get(3).toString(), 'Royal-Blue');
      assert.ok(tema.has(11), 'field 11 wallpaper polos ada');
      assert.ok(!tema.has(13), 'field 13 foto tidak ada');
    });
    await tes('bantuan .temagc menyebut link foto', async()=>{
      await cmd('.temagc');
      assert.ok(teks().includes('.temagc <link foto>'), teks());
    });
  } finally {
    global.fetch = fetchAsli;
    fs.writeFileSync(__dirname + '/antiswgc.json', dataAwal);
  }
  console.log(`\n${lolos} lolos, ${gagal} gagal`);
  process.exit(gagal?1:0);
})().catch(e=>{console.error(e);try{fs.writeFileSync(__dirname+'/antiswgc.json',dataAwal)}catch{}process.exit(1)});
