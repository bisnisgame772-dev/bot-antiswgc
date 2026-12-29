'use strict';
process.env.ANTISWGC_TANPA_PEMANASAN = '1';
const assert = require('assert');
const fs = require('fs');
const { createAntiSwgc, isGroupStatusMessage, isStatusMentionMessage } = require('./antiswgc.cjs');
const OWNER='6281111111111', ADMIN='6284444444444', MEMBER='6282222222222', MEMBER2='6285555555555', BOT='6283333333333';
const GRUP='120363888888888888@g.us';
let lolos=0,gagal=0;
async function tes(n,fn){try{await fn();lolos++;console.log('✅',n)}catch(e){gagal++;console.log('❌',n,'-',e.message)}}

try{const d=JSON.parse(fs.readFileSync(__dirname+'/antiswgc.json','utf8'));delete d[GRUP];fs.writeFileSync(__dirname+'/antiswgc.json',JSON.stringify(d,null,2));}catch{}
const terkirim=[],kicks=[];
const bot=createAntiSwgc({ownerNumbers:[OWNER],debug:false});
const sock={user:{id:BOT+'@s.whatsapp.net'},
  groupMetadata:async()=>({participants:[
    {id:BOT+'@s.whatsapp.net',admin:'admin'},
    {id:ADMIN+'@s.whatsapp.net',admin:'admin'},
    {id:OWNER+'@s.whatsapp.net'},
    {id:MEMBER+'@s.whatsapp.net'},
    {id:MEMBER2+'@s.whatsapp.net'},
  ]}),
  sendMessage:async(j,c)=>{terkirim.push(c);return{key:{id:'x'+terkirim.length}}},
  groupParticipantsUpdate:async(j,ids,a)=>{if(a==='remove')kicks.push(...ids)},
  groupSettingUpdate:async()=>{}};
let seq=0;
const msg=(dari,message,alt)=>({key:{remoteJid:GRUP,participant:dari,id:'m'+(++seq)+Math.random(),...(alt?{participantAlt:alt}:{})},message,pushName:'T'});
const cmd=async(dari,teks)=>bot.handleGuardCommand(sock,msg(dari+'@s.whatsapp.net',{conversation:teks}),teks);
const hapus=()=>terkirim.filter(c=>c.delete).length;
const teks=()=>terkirim.map(c=>c.text||'').join('\n---\n');
const tagSw=()=>({statusMentionMessage:{message:{extendedTextMessage:{text:'statusku'}}}});
const tagSwBungkus=()=>({ephemeralMessage:{message:{statusMentionMessage:{message:{conversation:'x'}}}}});
const swgc=()=>({groupStatusMentionMessage:{message:{conversation:'swgc'}}});

(async()=>{
  await tes('deteksi: statusMention = tag SW, bukan SWGC; groupStatusMention = SWGC, bukan tag SW',async()=>{
    assert.strictEqual(isStatusMentionMessage({message:tagSw()}),true);
    assert.strictEqual(isStatusMentionMessage({message:tagSwBungkus()}),true,'bungkus ephemeral');
    assert.strictEqual(isGroupStatusMessage({message:tagSw()}),false,'tag SW bukan SWGC');
    assert.strictEqual(isGroupStatusMessage({message:swgc()}),true);
    assert.strictEqual(isStatusMentionMessage({message:swgc()}),false,'SWGC bukan tag SW');
    assert.strictEqual(isStatusMentionMessage({message:{conversation:'halo'}}),false);
  });

  await tes('off (bawaan): tag SW member lolos',async()=>{
    const h=hapus(); await bot.handleGuard(sock,msg(MEMBER+'@s.whatsapp.net',tagSw()));
    assert.strictEqual(hapus(),h);
  });

  await tes('member biasa tidak bisa menyalakan .antitagsw',async()=>{
    await cmd(MEMBER,'.antitagsw on');
    const h=hapus(); await bot.handleGuard(sock,msg(MEMBER+'@s.whatsapp.net',tagSw()));
    assert.strictEqual(hapus(),h,'tetap off');
  });

  await tes('.antitagsw on = warning 3x, teks pendek',async()=>{
    await cmd(ADMIN,'.antitagsw on');
    assert.ok(/ANTI TAG SW — AKTIF/.test(teks()),teks());
    assert.ok(/ᴡᴀʀɴɪɴɢ: 3x/.test(teks()),teks());
  });

  await tes('warning 1/3,2/3,3/3 pesan tetap dihapus, ke-4 kick + reset',async()=>{
    for(let i=1;i<=3;i++){const h=hapus(),k=kicks.length;
      await bot.handleGuard(sock,msg(MEMBER+'@s.whatsapp.net',tagSw()));
      assert.strictEqual(hapus(),h+1,'hapus '+i); assert.strictEqual(kicks.length,k,'belum kick '+i);
      assert.ok(teks().includes('ᴡᴀʀɴɪɴɢ: '+i+'/3'),'warning '+i+'\n'+teks());}
    const k=kicks.length;
    await bot.handleGuard(sock,msg(MEMBER+'@s.whatsapp.net',tagSwBungkus()));
    assert.strictEqual(kicks.length,k+1,'ke-4 kick');
    assert.ok(/lewat warning 3x/.test(teks()));
    const sebelum=teks().split('ᴡᴀʀɴɪɴɢ: 1/3').length;
    await bot.handleGuard(sock,msg(MEMBER+'@s.whatsapp.net',tagSw()));
    assert.ok(teks().split('ᴡᴀʀɴɪɴɢ: 1/3').length>sebelum,'reset ke 1/3');
  });

  await tes('admin + owner (termasuk alamat LID) bebas, SWGC tidak kena antitagsw, teks biasa lolos',async()=>{
    const h=hapus(),k=kicks.length;
    await bot.handleGuard(sock,msg(ADMIN+'@s.whatsapp.net',tagSw()));
    await bot.handleGuard(sock,msg(OWNER+'@s.whatsapp.net',tagSw()));
    await bot.handleGuard(sock,msg('123456789012345@lid',tagSw(),OWNER+'@s.whatsapp.net'));
    await bot.handleGuard(sock,msg(MEMBER2+'@s.whatsapp.net',swgc()));
    await bot.handleGuard(sock,msg(MEMBER2+'@s.whatsapp.net',{conversation:'halo grup'}));
    assert.strictEqual(hapus(),h,'tidak ada yang dihapus');
    assert.strictEqual(kicks.length,k,'tidak ada kick');
  });

  await tes('.antitagsw status + .guard + menu Grup menampilkan antitagsw',async()=>{
    await cmd(ADMIN,'.antitagsw status');
    assert.ok(/ANTI TAG SW — AKTIF/.test(teks()));
    await cmd(ADMIN,'.guard');
    assert.ok(/\.antitagsw/.test(teks()),teks());
    assert.strictEqual(bot.perintahDikenal('.antitagsw on'),true);
    const grup=bot._toko.MENU_CATS.find(c=>c.id==='grup');
    assert.ok(grup.features.includes('antitagsw'),'kategori Grup');
  });

  await tes('mode kick: sekali langsung kick; warning balik; off lolos lagi',async()=>{
    await cmd(ADMIN,'.antitagsw kick');
    assert.ok(/langsung kick/.test(teks()));
    const k=kicks.length,h=hapus();
    await bot.handleGuard(sock,msg(MEMBER2+'@s.whatsapp.net',tagSw()));
    assert.strictEqual(hapus(),h+1); assert.strictEqual(kicks.length,k+1,'langsung kick');
    await cmd(ADMIN,'.antitagsw warning');
    await cmd(ADMIN,'.antitagsw off');
    assert.ok(/ANTI TAG SW — MATI/.test(teks()),teks());
    const h2=hapus(); await bot.handleGuard(sock,msg(MEMBER2+'@s.whatsapp.net',tagSw()));
    assert.strictEqual(hapus(),h2,'off lolos');
  });

  console.log('\n'+lolos+' lolos, '+gagal+' gagal');
  process.exit(gagal?1:0);
})();
