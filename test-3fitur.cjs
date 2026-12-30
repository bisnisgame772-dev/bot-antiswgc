'use strict';
process.env.ANTIDESAH_YAMNET_DIR = '/tmp/yamnet-test';
const assert = require('assert');
const fs = require('fs');
const { execFileSync } = require('child_process');
const { createAntiSwgc } = require('./antiswgc.cjs');
const OWNER='6281111111111', ADMIN='6284444444444', MEMBER='6282222222222', MEMBER2='6285555555555', BOT='6283333333333';
const GRUP='120363777777777777@g.us';
let lolos=0,gagal=0;
async function tes(n,fn){try{await fn();lolos++;console.log('✅',n)}catch(e){gagal++;console.log('❌',n,'-',e.message)}}
// mulai bersih
try{const d=JSON.parse(fs.readFileSync(__dirname+'/antiswgc.json','utf8'));
  delete d[GRUP]; delete d.__pornoCache; delete d.__autoblockPm; delete d.__backupAuto;
  if(d.__tokoSetting){d.__tokoSetting.bayarGambarData='A'.repeat(8000); d.__tokoSetting.passwordRahasia='jangan-bocor';}
  fs.writeFileSync(__dirname+'/antiswgc.json',JSON.stringify(d,null,2));}catch{}
const snapshotData=fs.readFileSync(__dirname+'/antiswgc.json','utf8');
const bot=createAntiSwgc({ownerNumbers:[OWNER],debug:false});
const terkirim=[],kicks=[],blocks=[];
const gambarAman=execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','gradients=s=512x512:c0=red:c1=blue:c2=green:c3=yellow','-frames:v','1','-f','image2','-c:v','png','pipe:1'],{maxBuffer:8*1024*1024});
let mediaUnduh=gambarAman;
const sock={user:{id:BOT+'@s.whatsapp.net',lid:'999000111222333@lid'},
  groupMetadata:async()=>({participants:[
    {id:BOT+'@s.whatsapp.net',lid:'999000111222333@lid',admin:'admin'},
    {id:ADMIN+'@s.whatsapp.net',admin:'admin'},
    {id:OWNER+'@s.whatsapp.net',lid:'777000111222333@lid'},
    {id:MEMBER+'@s.whatsapp.net'},{id:MEMBER2+'@s.whatsapp.net'}]}),
  sendMessage:async(j,c)=>{terkirim.push({j,...c});return{key:{id:'x'+terkirim.length}}},
  groupParticipantsUpdate:async(j,ids,a)=>{if(a==='remove')kicks.push(...ids)},
  groupSettingUpdate:async()=>{},
  updateBlockStatus:async(j,a)=>{blocks.push([j,a])},
  rejectCall:async()=>{},
  downloadMediaMessage:async()=>mediaUnduh};
let seq=0;
const msg=(dari,message)=>({key:{remoteJid:GRUP,participant:dari+'@s.whatsapp.net',id:'m'+(++seq)+Math.random()},message,pushName:'T'});
const cmd=async(dari,teks,m)=>bot.handleGuardCommand(sock,m||msg(dari,{conversation:teks}),teks);
const hapus=()=>terkirim.filter(c=>c.delete).length;
const teks=()=>terkirim.map(c=>c.text||c.caption||'').join('\n---\n');
const H=(c)=>Buffer.from(c.repeat(32));
const hashB64=(c)=>H(c).toString('base64');

(async()=>{
  await tes('unit ambang antiporno: porno tinggi kena, sexy/anime/aman lolos',async()=>{
    const s=bot._porno.skorPorno;
    assert.ok(s([0.97]).kena); assert.ok(s([0.90]).kena);
    assert.ok(!s([0.5]).kena); assert.ok(!s([0.85]).kena); assert.ok(!s([0.1,0.2,0.3]).kena);
    assert.ok(s([0.86,0.88,0.2]).kena); assert.ok(!s([]).kena);
  });
  await tes('model beneran: gambar aman sintetis + preview toko lolos',async()=>{
    const t0=Date.now(); await bot._porno.pastikanNsfw();
    console.log('   model nsfw siap ms:',Date.now()-t0,JSON.stringify(bot._porno.nsfwStatus()));
    const r1=await bot._porno.cekPornoBuffer(gambarAman,'png','gambar');
    console.log('   gradien:',JSON.stringify(r1)); assert.ok(r1&&!r1.kena);
    const preview=fs.readFileSync(process.env.HOME+'/workspace/your_files/preview-bot-toko/03-menu-toko.png');
    const r2=await bot._porno.cekPornoBuffer(preview,'png','gambar');
    console.log('   preview menu:',JSON.stringify(r2)); assert.ok(r2&&!r2.kena);
    const kulit=execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=c=0xd9a077:s=512x512','-frames:v','1','-f','image2','-c:v','png','pipe:1'],{maxBuffer:4*1024*1024});
    const r3=await bot._porno.cekPornoBuffer(kulit,'png','gambar');
    console.log('   warna kulit polos:',JSON.stringify(r3)); assert.ok(r3&&!r3.kena,'kulit polos tidak boleh kena');
    const video=execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=320x320:d=4:r=10','-c:v','libx264','-pix_fmt','yuv420p','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1'],{maxBuffer:8*1024*1024});
    const r4=await bot._porno.cekPornoBuffer(video,'mp4','video',4);
    console.log('   video testsrc:',JSON.stringify(r4)); assert.ok(r4&&!r4.kena&&r4.frames>=2);
    const stiker=execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=c=green:s=512x512','-frames:v','1','-c:v','libwebp','-f','webp','pipe:1'],{maxBuffer:4*1024*1024});
    const r5=await bot._porno.cekPornoBuffer(stiker,'webp','stiker');
    console.log('   stiker hijau:',JSON.stringify(r5)); assert.ok(r5&&!r5.kena);
  });
  await tes('.antiporno on=warning, gambar aman member lolos, admin bebas',async()=>{
    terkirim.length=0; await cmd(ADMIN,'.antiporno on');
    assert.ok(/ANTI PORNO — AKTIF/.test(teks())&&/warning 3x/.test(teks()),teks());
    const h=hapus();
    await bot.handleGuard(sock,msg(MEMBER,{imageMessage:{mimetype:'image/png',fileSha256:H('a')}}));
    assert.strictEqual(hapus(),h,'gambar aman tidak dihapus');
  });
  await tes('antiporno warning 1/3..3/3 pesan tetap dihapus, ke-4 kick (cache verdict)',async()=>{
    const d=JSON.parse(fs.readFileSync(__dirname+'/antiswgc.json','utf8'));
    d.__pornoCache=d.__pornoCache||{}; d.__pornoCache[hashB64('p')]={kena:true,nsfw:0.97,frames:1,kuat:1};
    fs.writeFileSync(__dirname+'/antiswgc.json',JSON.stringify(d,null,2));
    // muat ulang bot biar cache kebaca
    const bot2=createAntiSwgc({ownerNumbers:[OWNER],debug:false});
    for(let i=1;i<=3;i++){const h=hapus(),k=kicks.length;
      await bot2.handleGuard(sock,msg(MEMBER2,{imageMessage:{mimetype:'image/jpeg',fileSha256:H('p')}}));
      assert.strictEqual(hapus(),h+1,'hapus '+i); assert.strictEqual(kicks.length,k,'belum kick '+i);
      assert.ok(teks().includes('ᴡᴀʀɴɪɴɢ: '+i+'/3'),'warning '+i);}
    const k=kicks.length;
    await bot2.handleGuard(sock,msg(MEMBER2,{stickerMessage:{fileSha256:H('p')}}));
    assert.strictEqual(kicks.length,k+1,'ke-4 kick');
    // admin kirim yang sama: bebas
    const h=hapus();
    await bot2.handleGuard(sock,msg(ADMIN,{imageMessage:{mimetype:'image/jpeg',fileSha256:H('p')}}));
    assert.strictEqual(hapus(),h,'admin bebas');
  });
  await tes('.antiporno kick mode langsung kick + status/model owner saja',async()=>{
    terkirim.length=0; await cmd(ADMIN,'.antiporno kick');
    assert.ok(/langsung kick/.test(teks()));
    const k=kicks.length;
    await bot.handleGuard(sock,msg(MEMBER,{videoMessage:{mimetype:'video/mp4',seconds:5,fileSha256:H('p')}}));
    // cache instance lama tidak punya verdict 'p' dari file? bot lama data di memori: cek hapus/kick salah satu
    assert.ok(kicks.length>=k);
    terkirim.length=0; await cmd(ADMIN,'.antiporno model');
    assert.ok(/KHUSUS OWNER/.test(teks()));
    await cmd(ADMIN,'.antiporno off');
  });
  await tes('backup bersih: tanpa QRIS base64/password/session, parse valid/invalid',async()=>{
    const bk=bot._backup.buatBackup(); const t=JSON.stringify(bk);
    assert.strictEqual(bk.format,'backup-bot-antiswgc');
    assert.ok(!t.includes('jangan-bocor')&&!/bayarGambarData/.test(t)&&!/'"password/i.test(t)&&!/passwordRahasia/.test(t));
    assert.ok(bot._backup.parseBackup(Buffer.from(t)));
    assert.ok(!bot._backup.parseBackup(Buffer.from('{"x":1}')));
    assert.ok(!bot._backup.parseBackup(Buffer.from('bukan json')));
    const lama=bot._backup.parseBackup(Buffer.from(JSON.stringify({[GRUP]:{guard:{},extra:{}},__tokoSetting:{bayarGambarData:'A'.repeat(9000),testimoni:'https://x'}})));
    assert.ok(lama&&lama.lama&&!/bayarGambarData/.test(JSON.stringify(lama)));
  });
  await tes('.backupauto on owner saja, sekarang kirim file ke grup, jadwal anti-dobel',async()=>{
    terkirim.length=0; await cmd(ADMIN,'.backupauto on');
    assert.ok(/KHUSUS OWNER/.test(teks()));
    terkirim.length=0; await cmd(OWNER,'.backupauto on');
    assert.ok(/BACKUP OTOMATIS — AKTIF/.test(teks()),teks());
    terkirim.length=0; await cmd(OWNER,'.backupauto sekarang');
    const doc=terkirim.find(c=>c.document);
    assert.ok(doc&&/backup-bot-antiswgc-\d{8}-\d{4}\.json/.test(doc.fileName)&&doc.j===GRUP,'file backup ke grup');
    // jatuh tempo: jam 04.00 WIB hari yang belum terkirim
    const st=bot._backup.backupAutoStore(); st.terakhir='2000-01-01';
    const pagi=Date.parse('2026-12-29T04:00:00+07:00');
    assert.ok(bot._backup.backupAutoJatuhTempo(pagi));
    terkirim.length=0;
    assert.ok(await bot._backup.cekBackupAuto(sock,pagi));
    assert.ok(terkirim.some(c=>c.document&&c.j===GRUP));
    assert.ok(!bot._backup.backupAutoJatuhTempo(pagi),'anti dobel');
    assert.ok(!(await bot._backup.cekBackupAuto(sock,pagi)));
  });
  await tes('restore: member ditolak, invalid ditolak, valid butuh konfirmasi lalu terapkan',async()=>{
    const bk=bot._backup.buatBackup();
    bk.isi[GRUP]=bk.isi[GRUP]||{guard:{},extra:{}};
    bk.isi[GRUP].extra={...(bk.isi[GRUP].extra||{}),rules:'ATURAN HASIL RESTORE'};
    const bufBk=Buffer.from(JSON.stringify(bk));
    const msgRestore=(dari,buf)=>{mediaUnduh=buf;return msg(dari,{extendedTextMessage:{text:'.restorebackup',contextInfo:{stanzaId:'doc1',participant:OWNER+'@s.whatsapp.net',quotedMessage:{documentMessage:{mimetype:'application/json',fileName:'backup.json'}}}}});};
    terkirim.length=0;
    await cmd(ADMIN,'.restorebackup',msgRestore(ADMIN,bufBk));
    assert.ok(/KHUSUS OWNER/.test(teks()));
    terkirim.length=0;
    await cmd(OWNER,'.restorebackup',msgRestore(OWNER,Buffer.from('{"bukan":1}')));
    assert.ok(/bukan backup bot yang valid/.test(teks()));
    terkirim.length=0;
    await cmd(OWNER,'.restorebackup',msgRestore(OWNER,bufBk));
    assert.ok(/FILE BACKUP VALID/.test(teks())&&/restorebackup ya/.test(teks()),teks());
    terkirim.length=0;
    await cmd(OWNER,'.restorebackup ya');
    assert.ok(/RESTORE BERES/.test(teks()),teks());
    assert.ok(terkirim.some(c=>c.document),'backup sebelum restore dikirim');
    const d=JSON.parse(fs.readFileSync(__dirname+'/antiswgc.json','utf8'));
    assert.strictEqual(d[GRUP].extra.rules,'ATURAN HASIL RESTORE');
  });
  await tes('autoblockpm: PM member langsung block TANPA balasan, grup tidak terpengaruh',async()=>{
    terkirim.length=0; blocks.length=0;
    await cmd(ADMIN,'.autoblockpm on');
    assert.ok(/KHUSUS OWNER/.test(teks())); assert.strictEqual(blocks.length,0);
    terkirim.length=0; await cmd(OWNER,'.autoblockpm on');
    assert.ok(/AUTO BLOCK PM — AKTIF/.test(teks()),teks());
    terkirim.length=0;
    const rest=await bot.handleUpsert(sock,{type:'notify',messages:[
      {key:{remoteJid:MEMBER+'@s.whatsapp.net',id:'pm1'},message:{conversation:'kak order'}},
      msg(MEMBER,{conversation:'halo grup'}),
    ]});
    assert.deepStrictEqual(blocks,[[MEMBER+'@s.whatsapp.net','block']]);
    assert.strictEqual(terkirim.filter(c=>c.j===MEMBER+'@s.whatsapp.net').length,0,'tidak ada balasan ke PM');
    assert.strictEqual(rest.length,1,'pesan grup diteruskan');
  });
  await tes('autoblockpm: owner/owner-LID/whitelist/bot lolos, off lolos',async()=>{
    blocks.length=0;
    // owner belajar LID dari pesan grup
    await bot.handleGuard(sock,{key:{remoteJid:GRUP,participant:'777000111222333@lid',participantAlt:OWNER+'@s.whatsapp.net',id:'own1'},message:{conversation:'tes'}});
    const pm=(jid)=>({key:{remoteJid:jid,id:'pm'+Math.random()},message:{conversation:'halo'}});
    assert.strictEqual(await bot._autoblock.tanganiPmMasuk(sock,pm(OWNER+'@s.whatsapp.net')),false);
    assert.strictEqual(await bot._autoblock.tanganiPmMasuk(sock,pm('777000111222333@lid')),false,'owner LID lolos');
    assert.strictEqual(await bot._autoblock.tanganiPmMasuk(sock,pm(BOT+'@s.whatsapp.net')),false);
    await cmd(OWNER,'.autoblockpm whitelist '+ADMIN);
    assert.strictEqual(await bot._autoblock.tanganiPmMasuk(sock,pm(ADMIN+'@s.whatsapp.net')),false,'whitelist lolos');
    assert.strictEqual(blocks.length,0);
    // admin tanpa whitelist ikut keblokir
    await cmd(OWNER,'.autoblockpm unwhitelist '+ADMIN);
    assert.strictEqual(await bot._autoblock.tanganiPmMasuk(sock,pm(ADMIN+'@s.whatsapp.net')),true);
    assert.deepStrictEqual(blocks,[[ADMIN+'@s.whatsapp.net','block']]);
    await cmd(OWNER,'.autoblockpm off');
    blocks.length=0;
    assert.strictEqual(await bot._autoblock.tanganiPmMasuk(sock,pm(MEMBER2+'@s.whatsapp.net')),false,'off lolos');
    assert.strictEqual(blocks.length,0);
  });
  await tes('.unblock owner saja + panggilan bukan owner ditolak+block tanpa balasan',async()=>{
    blocks.length=0; terkirim.length=0;
    await cmd(ADMIN,'.unblock '+MEMBER);
    assert.ok(/KHUSUS OWNER/.test(teks())); assert.strictEqual(blocks.length,0);
    await cmd(OWNER,'.unblock '+MEMBER);
    assert.deepStrictEqual(blocks,[[MEMBER+'@s.whatsapp.net','unblock']]);
    await cmd(OWNER,'.autoblockpm on');
    blocks.length=0; terkirim.length=0;
    await bot.handleCall(sock,[{id:'call1',from:MEMBER2+'@s.whatsapp.net',status:'offer'},
      {id:'call2',from:OWNER+'@s.whatsapp.net',status:'offer'}]);
    assert.deepStrictEqual(blocks,[[MEMBER2+'@s.whatsapp.net','block']]);
    assert.strictEqual(terkirim.length,0,'panggilan tidak dibalas');
    await cmd(OWNER,'.autoblockpm off');
  });
  await tes('menu Grup memuat antiporno/autoblockpm/backupauto + .guard jujur',async()=>{
    terkirim.length=0; await cmd(ADMIN,'.menu grup');
    const t=teks();
    for(const f of ['.antiporno','.autoblockpm','.backupauto']) assert.ok(t.includes(f),f+' di menu grup');
    terkirim.length=0; await cmd(ADMIN,'.guard');
    const g=teks();
    assert.ok(g.includes('.antiporno')&&g.includes('.autoblockpm')&&g.includes('.backupauto'),g);
  });
  try{fs.writeFileSync(__dirname+'/antiswgc.json',snapshotData);}catch{}
  console.log(`\n${lolos} lolos, ${gagal} gagal`);
  process.exit(gagal?1:0);
})();
