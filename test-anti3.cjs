'use strict';
const assert = require('assert');
const { createAntiSwgc } = require('./antiswgc.cjs');
const OWNER='6281111111111', ADMIN='6284444444444', MEMBER='6282222222222', MEMBER2='6285555555555', MEMBER3='6286666666666', BOT='6283333333333';
const GRUP='120363777777777777@g.us';
let lolos=0,gagal=0;
async function tes(n,fn){try{await fn();lolos++;console.log('✅',n)}catch(e){gagal++;console.log('❌',n,'-',e.message)}}
function buat(){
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
  const cmd=async(dari,teks)=>{const m=msg(dari,{conversation:teks});
    if(/^\.(antiswgc|antibug|antivirtex)\b/.test(teks)) return bot.handleCommand(sock,m,teks);
    return bot.handleGuardCommand(sock,m,teks);};
  const hapus=()=>terkirim.filter(c=>c.delete).length;
  const teks=()=>terkirim.map(c=>c.text||'').join('\n---\n');
  return {bot,sock,terkirim,kicks,msg,cmd,hapus,teks};
}
const stkDesah=()=>({stickerMessage:{packName:'desah 18+',fileSha256:Buffer.from('d'.repeat(32))}});
const stkBersih=()=>({stickerMessage:{packName:'kucing',fileSha256:Buffer.from('k'.repeat(32))}});
const stkSuara=()=>({audioStickerMessage:{message:{stickerMessage:{fileSha256:Buffer.from('s'.repeat(32))}}}});
const virtex=()=>({conversation:'x'.repeat(5000)});
const tombolBot=()=>({buttonsMessage:{contentText:'promo',buttons:[{buttonId:'1',buttonText:{displayText:'Klik'}}]}});

(async()=>{
  // mulai dari state bersih biar tes bisa diulang
  try{const fs=require('fs');const d=JSON.parse(fs.readFileSync(__dirname+'/antiswgc.json','utf8'));delete d[GRUP];fs.writeFileSync(__dirname+'/antiswgc.json',JSON.stringify(d,null,2));}catch{}
  const {bot,sock,terkirim,kicks,msg,cmd,hapus,teks}=buat();
  // reset state grup tes
  await cmd(ADMIN,'.antidesah off'); await cmd(ADMIN,'.antibot off'); await cmd(ADMIN,'.antivirtex off');

  await tes('antidesah off: stiker desah lolos',async()=>{
    const h=hapus(); await bot.handleGuard(sock,msg(MEMBER,stkDesah())); assert.strictEqual(hapus(),h);
  });
  await tes('.antidesah on = warning 3x, status jelas',async()=>{
    await cmd(ADMIN,'.antidesah on');
    assert.ok(/ANTI DESAH — AKTIF/.test(teks())&&/warning 3x/.test(teks()),teks());
  });
  await tes('antidesah warning 1/3,2/3,3/3 lalu ke-4 kick + reset',async()=>{
    for(let i=1;i<=3;i++){const h=hapus(),k=kicks.length;
      await bot.handleGuard(sock,msg(MEMBER,stkDesah()));
      assert.strictEqual(hapus(),h+1,'hapus '+i); assert.strictEqual(kicks.length,k,'belum kick '+i);
      assert.ok(teks().includes('ᴡᴀʀɴɪɴɢ: '+i+'/3'),'warning '+i);}
    const k=kicks.length;
    await bot.handleGuard(sock,msg(MEMBER,stkDesah()));
    assert.strictEqual(kicks.length,k+1,'ke-4 kick');
    assert.ok(/lewat warning 3x/.test(teks()));
    // sesudah kick hitungan reset: pelanggaran berikut warning 1/3 lagi
    await bot.handleGuard(sock,msg(MEMBER,stkDesah()));
    assert.ok(teks().split('ᴡᴀʀɴɪɴɢ: 1/3').length>2,'reset ke 1/3');
  });
  await tes('antidesah: stiker bersih + stiker bersuara normal lolos, admin/owner bebas',async()=>{
    let h=hapus(); await bot.handleGuard(sock,msg(MEMBER2,stkBersih())); assert.strictEqual(hapus(),h);
    await bot.handleGuard(sock,msg(MEMBER2,stkSuara())); assert.strictEqual(hapus(),h,'stiker suara normal lolos');
    h=hapus(); await bot.handleGuard(sock,msg(ADMIN,stkDesah())); await bot.handleGuard(sock,msg(OWNER,stkSuara()));
    assert.strictEqual(hapus(),h,'admin/owner bebas');
  });
  await tes('antidesah tandai stiker bersih -> sama persis kehapus; hapustanda cabut; list',async()=>{
    const quoted=stkBersih();
    const mTandai=msg(ADMIN,{extendedTextMessage:{text:'.antidesah tandai',contextInfo:{quotedMessage:quoted,stanzaId:'q1',participant:MEMBER+'@s.whatsapp.net'}}});
    await bot.handleGuardCommand(sock,mTandai,'.antidesah tandai');
    assert.ok(/ditandai daftar hitam/.test(teks()),teks());
    let h=hapus(); await bot.handleGuard(sock,msg(MEMBER2,stkBersih())); assert.strictEqual(hapus(),h+1,'tanda kena');
    const mCabut=msg(ADMIN,{extendedTextMessage:{text:'.antidesah hapustanda',contextInfo:{quotedMessage:quoted,stanzaId:'q1',participant:MEMBER+'@s.whatsapp.net'}}});
    await bot.handleGuardCommand(sock,mCabut,'.antidesah hapustanda');
    h=hapus(); await bot.handleGuard(sock,msg(MEMBER2,stkBersih())); assert.strictEqual(hapus(),h,'cabut lolos');
    await cmd(ADMIN,'.antidesah list'); assert.ok(/Daftar hitam antidesah/.test(teks()));
  });
  await tes('antidesah tandai voice note -> audio sama kehapus, audio lain lolos',async()=>{
    const vn={audioMessage:{ptt:true,fileSha256:Buffer.from('v'.repeat(32))}};
    const mT=msg(ADMIN,{extendedTextMessage:{text:'.antidesah tandai',contextInfo:{quotedMessage:vn,stanzaId:'q2',participant:MEMBER+'@s.whatsapp.net'}}});
    await bot.handleGuardCommand(sock,mT,'.antidesah tandai');
    let h=hapus(); await bot.handleGuard(sock,msg(MEMBER2,vn)); assert.strictEqual(hapus(),h+1);
    h=hapus(); await bot.handleGuard(sock,msg(MEMBER2,{audioMessage:{ptt:true,fileSha256:Buffer.from('w'.repeat(32))}}));
    assert.strictEqual(hapus(),h);
  });
  await tes('antidesah mode kick: sekali langsung kick, burst kick sekali',async()=>{
    await cmd(ADMIN,'.antidesah kick'); assert.ok(/langsung kick/.test(teks()));
    const k=kicks.length;
    for(let i=0;i<4;i++) await bot.handleGuard(sock,msg(MEMBER2,stkDesah()));
    assert.ok(kicks.length>=k+1,'kick jalan');
    await cmd(ADMIN,'.antidesah warning');
  });

  await tes('antivirtex on warning: virtex/caption/mention/zalgo kena, normal lolos',async()=>{
    await cmd(ADMIN,'.antivirtex on'); assert.ok(/ANTI VIRTEX — AKTIF/.test(teks())&&/warning 3x/.test(teks()));
    let h=hapus(); await bot.handleBug(sock,msg(MEMBER,virtex())); assert.strictEqual(hapus(),h+1);
    h=hapus(); await bot.handleBug(sock,msg(MEMBER,{imageMessage:{caption:'y'.repeat(5000)}})); assert.strictEqual(hapus(),h+1,'caption');
    h=hapus(); await bot.handleBug(sock,msg(MEMBER,{extendedTextMessage:{text:'hi',contextInfo:{mentionedJid:Array.from({length:60},(_,i)=>i+'@s.whatsapp.net')}}})); assert.strictEqual(hapus(),h+1,'mention');
    h=hapus(); await bot.handleBug(sock,msg(MEMBER,{conversation:'a'+'́'.repeat(200)})); assert.strictEqual(hapus(),h+1,'zalgo');
    h=hapus(); await bot.handleBug(sock,msg(MEMBER,{conversation:'Pengumuman grup yang panjang tapi wajar untuk dibaca semua member. '.repeat(25)}));
    assert.strictEqual(hapus(),h,'normal panjang lolos');
    h=hapus(); await bot.handleBug(sock,msg(ADMIN,virtex())); await bot.handleBug(sock,msg(OWNER,virtex()));
    assert.strictEqual(hapus(),h,'admin/owner bebas');
  });
  await tes('antivirtex warning naik 1/3..3/3 ke-4 kick (member2)',async()=>{
    // member2 belum kena virtex
    for(let i=1;i<=3;i++){await bot.handleBug(sock,msg(MEMBER2,virtex())); assert.ok(teks().includes('WARNING '+i+'/3'));}
    const k=kicks.length; await bot.handleBug(sock,msg(MEMBER2,virtex()));
    assert.strictEqual(kicks.length,k+1,'ke-4 kick');
  });
  await tes('.antibug hapus = hapus saja; .antivirtex kick langsung',async()=>{
    await cmd(ADMIN,'.antibug hapus'); assert.ok(/hapus saja/.test(teks()),teks());
    await cmd(ADMIN,'.antivirtex kick');
    const k=kicks.length; await bot.handleBug(sock,msg(MEMBER3,virtex()));
    assert.strictEqual(kicks.length,k+1,'sekali langsung kick');
    // burst mode kick: semua kehapus
    const h=hapus(); for(let i=0;i<4;i++) await bot.handleBug(sock,msg(MEMBER3,virtex()));
    assert.strictEqual(hapus(),h+4,'burst semua kehapus');
    await cmd(ADMIN,'.antivirtex warning');
  });

  await tes('antibot on warning: tombol/list/adReply/forwarding kena',async()=>{
    await cmd(ADMIN,'.antibot on'); assert.ok(/ANTI BOT — AKTIF/.test(teks())&&/warning 3x/.test(teks()));
    let h=hapus(); await bot.handleGuard(sock,msg(MEMBER,tombolBot())); assert.strictEqual(hapus(),h+1,'buttons');
    h=hapus(); await bot.handleGuard(sock,msg(MEMBER,{listMessage:{title:'menu bot',sections:[]}})); assert.strictEqual(hapus(),h+1,'list');
    h=hapus(); await bot.handleGuard(sock,msg(MEMBER,{extendedTextMessage:{text:'promo',contextInfo:{externalAdReply:{title:'Bot Promo',sourceUrl:'https://contoh.id',mediaType:1}}}})); assert.strictEqual(hapus(),h+1,'adReply');
    h=hapus(); await bot.handleGuard(sock,msg(MEMBER,{extendedTextMessage:{text:'fwd',contextInfo:{isForwarded:true,forwardingScore:999}}})); assert.strictEqual(hapus(),h+1,'forwarding');
  });
  await tes('antibot: order pelanggan/perintah toko/teks normal/admin/owner lolos',async()=>{
    const h=hapus();
    await bot.handleGuard(sock,msg(MEMBER,{conversation:'🛒 ORDER Diamondku Store\nProduk: Free Fire\nVarian: 140 Diamonds\nPlayer ID: 123'}));
    await bot.handleGuard(sock,msg(MEMBER,{conversation:'.order ff 140 dm'}));
    await bot.handleGuard(sock,msg(MEMBER,{conversation:'.list'}));
    await bot.handleGuard(sock,msg(MEMBER,{conversation:'halo kak, diamondku sudah masuk makasih'}));
    await bot.handleGuard(sock,msg(ADMIN,tombolBot()));
    await bot.handleGuard(sock,msg(OWNER,tombolBot()));
    assert.strictEqual(hapus(),h,'semua lolos');
  });
  await tes('antibot warning 1/3..3/3 ke-4 kick (member2), mode kick sekali',async()=>{
    for(let i=1;i<=3;i++){await bot.handleGuard(sock,msg(MEMBER2,tombolBot()));}
    assert.ok(teks().includes('ᴡᴀʀɴɪɴɢ: 3/3'));
    let k=kicks.length; await bot.handleGuard(sock,msg(MEMBER2,tombolBot()));
    assert.strictEqual(kicks.length,k+1,'ke-4 kick');
    await cmd(ADMIN,'.antibot kick'); assert.ok(/langsung kick/.test(teks()));
    k=kicks.length; await bot.handleGuard(sock,msg(MEMBER2,tombolBot()));
    assert.strictEqual(kicks.length,k+1,'sekali langsung');
    await cmd(ADMIN,'.antibot warning');
  });
  await tes('burst warning 4x beruntun via upsert: hitungan naik, ke-4 kick',async()=>{
    await cmd(ADMIN,'.antidesah warning');
    const k=kicks.length,h=hapus();
    const msgs=[1,2,3,4].map(()=>msg(MEMBER2,stkDesah()));
    // member2 desah warn: suara(1)+tandai bersih(2)+vn(3) lalu mode kick reset... pastikan mulai bersih via kick mode dulu
    await bot.handleUpsert(sock,{type:'notify',messages:msgs}); await bot._tungguLatar();
    assert.strictEqual(hapus(),h+4,'semua kehapus');
    assert.ok(kicks.length>k,'ada kick di burst');
  });
  await tes('persistensi: hitungan warning tersimpan di antiswgc.json',async()=>{
    const data=JSON.parse(require('fs').readFileSync(__dirname+'/antiswgc.json','utf8'));
    const e=data[GRUP].extra;
    assert.ok(e.desahWarn!==undefined&&e.botWarn!==undefined&&e.bugWarn!==undefined,JSON.stringify(Object.keys(e)));
    assert.ok(data[GRUP].bug&&data[GRUP].guard.antibot,'setting persisten');
  });
  await tes('menu grup + .guard memuat antidesah/antivirtex/antibot',async()=>{
    await cmd(ADMIN,'.menu grup');
    assert.ok(/antidesah/.test(teks())&&/antivirtex/.test(teks())&&/antibot/.test(teks()),teks().slice(-2000));
    await cmd(ADMIN,'.guard');
    assert.ok(/\.antidesah/.test(teks())&&/\.antivirtex/.test(teks())&&/\.antibot/.test(teks()));
    for(const f of ['antiswgc','antibug','antilink','antiflood','antitag','antipromo','antiaudiosticker','antiranjau','antibangrup'])
      assert.ok(teks().includes('.'+f),'menu/guard ada '+f);
    assert.ok(!/Langkah berikutnya/.test(teks()),'tanpa basa-basi');
  });
  await tes('member biasa tidak bisa atur antidesah/antibot/antivirtex',async()=>{
    await cmd(MEMBER,'.antidesah kick'); assert.ok(/khusus admin/i.test(teks()));
    await cmd(MEMBER,'.antibot kick'); assert.ok(/khusus admin/i.test(teks()));
    await cmd(MEMBER,'.antivirtex kick'); assert.ok(/khusus admin/i.test(teks()));
  });
  console.log(`\n${lolos} lolos, ${gagal} gagal`);
  process.exit(gagal?1:0);
})();
