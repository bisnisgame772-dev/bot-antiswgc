'use strict';
process.env.ANTISWGC_TANPA_PEMANASAN = '1';
const assert = require('assert');
const fs = require('fs');
const { createAntiSwgc } = require('./antiswgc.cjs');
const OWNER='6281111111111', ADMIN='6284444444444', MEMBER='6282222222222', MEMBER2='6285555555555', MEMBER3='6286666666666', BOT='6283333333333';
const GRUP='120363777777777777@g.us';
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
    {id:MEMBER3+'@s.whatsapp.net'},
  ]}),
  sendMessage:async(j,c)=>{terkirim.push(c);return{key:{id:'x'+terkirim.length}}},
  groupParticipantsUpdate:async(j,ids,a)=>{if(a==='remove')kicks.push(...ids)},
  groupSettingUpdate:async()=>{}};
let seq=0;
const msg=(dari,message)=>({key:{remoteJid:GRUP,participant:dari+'@s.whatsapp.net',id:'m'+(++seq)+Math.random()},message,pushName:'T'});
const cmd=async(teks)=>{
  const m=msg(ADMIN,{conversation:teks});
  if(/^\.(antiswgc|antibug|antivirtex)\b/.test(teks)) return bot.handleCommand(sock,m,teks);
  return bot.handleGuardCommand(sock,m,teks);
};
const hapus=()=>terkirim.filter(c=>c.delete).length;
const teks=()=>terkirim.map(c=>c.text||c.caption||'').join('\n---\n');
const link=()=>({conversation:'cek https://contoh.id/promo'});
const virtex=()=>({conversation:'x'.repeat(5000)});
const tagSw=()=>({statusMentionMessage:{message:{conversation:'statusku'}}});
const swgc=()=>({groupStatusMessage:{message:{conversation:'swgc'}}});

(async()=>{
  await tes('antilink hapus: 4x link dihapus, tanpa warning, tanpa kick',async()=>{
    await cmd('.antilink hapus');
    assert.ok(/hapus saja/.test(teks()),teks());
    const h=hapus(),k=kicks.length;
    for(let i=0;i<4;i++) await bot.handleGuard(sock,msg(MEMBER,link()));
    assert.strictEqual(hapus(),h+4);
    assert.strictEqual(kicks.length,k,'tidak kick');
    assert.ok(!/ᴡᴀʀɴɪɴɢ: [123]\/3/.test(teks().split('link dilarang').pop()),'tanpa hitungan warning');
  });

  await tes('antilink warning: 1/3..3/3 tetap dihapus, ke-4 kick',async()=>{
    await cmd('.antilink warning');
    assert.ok(/warning 3x/.test(teks()),teks());
    for(let i=1;i<=3;i++){const h=hapus(),k=kicks.length;
      await bot.handleGuard(sock,msg(MEMBER2,link()));
      assert.strictEqual(hapus(),h+1); assert.strictEqual(kicks.length,k,'belum kick '+i);
      assert.ok(teks().includes('ᴡᴀʀɴɪɴɢ: '+i+'/3'),'warning '+i);}
    const k=kicks.length;
    await bot.handleGuard(sock,msg(MEMBER2,link()));
    assert.strictEqual(kicks.length,k+1,'ke-4 kick');
  });

  await tes('antilink kick: sekali langsung kick; status tampil mode',async()=>{
    await cmd('.antilink kick');
    const k=kicks.length;
    await bot.handleGuard(sock,msg(MEMBER3,link()));
    assert.strictEqual(kicks.length,k+1);
    await cmd('.antilink status');
    assert.ok(/langsung kick/.test(teks()),teks());
    await cmd('.antilink off');
  });

  await tes('antiswgc warning: status tetap dihapus 1/3..3/3, ke-4 kick',async()=>{
    await cmd('.antiswgc warning');
    assert.ok(/warning 3x/.test(teks()),teks());
    for(let i=1;i<=3;i++){const k=kicks.length;
      await bot.handleMessage(sock,msg(MEMBER,swgc()));
      assert.strictEqual(kicks.length,k,'belum kick '+i);
      assert.ok(teks().includes('WARNING '+i+'/3'),'warning swgc '+i+'\n'+teks());}
    const k=kicks.length;
    await bot.handleMessage(sock,msg(MEMBER,swgc()));
    assert.strictEqual(kicks.length,k+1,'ke-4 kick');
  });

  await tes('antiswgc hapus: dihapus saja tanpa warning/kick; kick langsung',async()=>{
    await cmd('.antiswgc hapus');
    assert.ok(/hapus saja/.test(teks()),teks());
    const k=kicks.length;
    await bot.handleMessage(sock,msg(MEMBER2,swgc()));
    await bot.handleMessage(sock,msg(MEMBER2,swgc()));
    assert.strictEqual(kicks.length,k,'tidak kick');
    await cmd('.antiswgc kick');
    await bot.handleMessage(sock,msg(MEMBER3,swgc()));
    assert.strictEqual(kicks.length,k+1,'langsung kick');
    await cmd('.antiswgc off');
  });

  await tes('antivirtex hapus: virtex dihapus tanpa warning/kick',async()=>{
    await cmd('.antivirtex hapus');
    assert.ok(/hapus saja/.test(teks()),teks());
    const h=hapus(),k=kicks.length;
    for(let i=0;i<4;i++) await bot.handleBug(sock,msg(MEMBER,virtex()));
    assert.strictEqual(hapus(),h+4);
    assert.strictEqual(kicks.length,k,'tidak kick');
    await cmd('.antivirtex warning');
  });

  await tes('antitagsw hapus + antidesah hapus + antiporno hapus: dihapus tanpa kick',async()=>{
    await cmd('.antitagsw hapus');
    assert.ok(/hapus saja/.test(teks()),teks());
    let h=hapus(); const k=kicks.length;
    for(let i=0;i<4;i++) await bot.handleGuard(sock,msg(MEMBER,tagSw()));
    assert.strictEqual(hapus(),h+4); assert.strictEqual(kicks.length,k);
    await cmd('.antitagsw off');
    await cmd('.antidesah hapus');
    assert.ok(/hapus saja/.test(teks()),teks());
    h=hapus();
    for(let i=0;i<4;i++) await bot.handleGuard(sock,msg(MEMBER,{stickerMessage:{packName:'stiker desah 18+',fileSha256:Buffer.from('d'.repeat(32))}}));
    assert.strictEqual(hapus(),h+4); assert.strictEqual(kicks.length,k,'desah hapus tidak kick');
    await cmd('.antidesah off');
    await cmd('.antiporno hapus');
    assert.ok(/hapus saja/.test(teks()),teks());
    await cmd('.antiporno off');
  });

  await tes('antibot hapus + antiaudiosticker warning/kick + guard list mode',async()=>{
    await cmd('.antibot hapus');
    assert.ok(/hapus saja/.test(teks()),teks());
    let h=hapus(); const k=kicks.length;
    for(let i=0;i<4;i++) await bot.handleGuard(sock,msg(MEMBER,{buttonsMessage:{contentText:'promo bot',buttons:[{buttonId:'1',buttonText:{displayText:'Klik'}}]}}));
    assert.strictEqual(hapus(),h+4); assert.strictEqual(kicks.length,k);
    await cmd('.antibot off');
    await cmd('.antiaudiosticker warning');
    assert.ok(/warning 3x/.test(teks()),teks());
    h=hapus();
    await bot.handleGuard(sock,msg(MEMBER2,{audioStickerMessage:{message:{stickerMessage:{fileSha256:Buffer.from('e'.repeat(32))}}}}));
    assert.strictEqual(hapus(),h+1,'audio sticker kena warning');
    assert.ok(teks().includes('ᴡᴀʀɴɪɴɢ: 1/3'));
    await cmd('.antiaudiosticker kick');
    await bot.handleGuard(sock,msg(MEMBER3,{audioStickerMessage:{message:{stickerMessage:{fileSha256:Buffer.from('f'.repeat(32))}}}}));
    assert.strictEqual(kicks.length,k+1,'audio sticker langsung kick');
    await cmd('.antiaudiosticker off');
    await cmd('.antilink warning');
    await cmd('.guard');
    assert.ok(/\.antilink \(warning 3x/.test(teks()),teks());
    await cmd('.antilink off');
  });

  await tes('fitur bukan penindak pesan: mode ditolak jelas, on/off tetap',async()=>{
    await cmd('.welcome kick');
    assert.ok(/tidak berlaku/.test(teks()),teks());
    await cmd('.welcome on');
    await cmd('.welcome off');
  });

  await tes('mode ke bawah persis preview 74: semua anti, tanpa garis miring',async()=>{
    const cek=async(perintah,fitur)=>{
      terkirim.length=0;
      await cmd(perintah);
      const t=teks();
      assert.ok(t.includes('➜ Ganti mode:\n*.'+fitur+' hapus*\n*.'+fitur+' warning*\n*.'+fitur+' kick*'),perintah+'\n'+t);
      assert.ok(!/hapus\* \//.test(t),perintah+' masih garis miring\n'+t);
    };
    await cek('.antitagsw on','antitagsw');
    await cek('.antiswgc on','antiswgc');
    await cek('.antivirtex on','antivirtex');
    await cek('.antibot on','antibot');
    await cek('.antilink on','antilink');
    await cek('.antidesah on','antidesah');
    await cek('.antiporno on','antiporno');
    await cek('.antiaudiosticker warning','antiaudiosticker');
    await cek('.guard','antilink');
    for(const f of ['antitagsw','antiswgc','antibot','antilink','antidesah','antiporno','antiaudiosticker']) await cmd('.'+f+' off');
    await cmd('.antivirtex warning');
  });

  console.log('\n'+lolos+' lolos, '+gagal+' gagal');
  process.exit(gagal?1:0);
})();
