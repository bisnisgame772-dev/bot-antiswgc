'use strict';
const assert = require('assert');
const { createAntiSwgc } = require('./antiswgc.cjs');
const OWNER='6281111111111', BOT='6283333333333', GRUP='120363000000000000@g.us';
let lolos=0,gagal=0;
async function tes(n,fn){try{await fn();lolos++;console.log('✅',n)}catch(e){gagal++;console.log('❌',n,'-',e.message)}}
(async()=>{
  const terkirim=[],lists=[];
  const bot=createAntiSwgc({ownerNumbers:[OWNER],debug:false,
    buatList:async(sock,jid,sections,msg,opts)=>{lists.push({sections,opts})}});
  const sock={user:{id:BOT+'@s.whatsapp.net'},
    groupMetadata:async()=>({participants:[{id:BOT+'@s.whatsapp.net',admin:'admin'},{id:OWNER+'@s.whatsapp.net',admin:'admin'}]}),
    sendMessage:async(jid,c)=>{terkirim.push(c);return{key:{id:'x'+terkirim.length}}},
    groupParticipantsUpdate:async()=>{},groupSettingUpdate:async()=>{}};
  // FF 135 persis web: Spesial 2 + Membership 2 + Item Normal 131
  const items=[
    {id:'p1',product_id:'ff',name:'Membership minggu murah🔥🔥🔥',price:25000,featured:true,enabled:true},
    {id:'p2',product_id:'ff',name:'Membership bulan murah🔥🔥🔥',price:75000,featured:true,enabled:true},
    {id:'m1',product_id:'ff',name:'Membership mingguan',price:31000,group_id:'g-m',enabled:true},
    {id:'m2',product_id:'ff',name:'Membership bulanan',price:87000,group_id:'g-m',enabled:true},
  ];
  for(let i=0;i<131;i++) items.push({id:'d'+i,product_id:'ff',
    name:(5+i*10)+' Diamonds',price:803+i*1300,enabled:true});
  items.push({id:'c1',product_id:'canva',name:'canva 1 bulan',price:5000,enabled:true},
             {id:'c2',product_id:'canva',name:'canva 1 tahun',price:20000,enabled:true});
  const data={categories:[{id:'topup',name:'Top Up Game'}],
    products:[{id:'ff',name:'Free Fire',category_id:'topup',image_url:'https://contoh.id/ff.jpg',form_fields:[{label:'Player ID'}]},
              {id:'canva',name:'canva',category_id:'topup',image_url:'https://contoh.id/canva.jpg',form_fields:[{label:'Email'}]}],
    items:items.slice().reverse(),
    item_groups:[{id:'g-m',product_id:'ff',name:'MEMBERSHIP',enabled:true}],
    flash_sales:[],operators:[],settings:{},payments:[{name:'QRIS',enabled:true}]};
  bot._toko.state.data=data; bot._toko.state.diambilPada=Date.now();
  let g=0;
  const msg=(t)=>({key:{remoteJid:GRUP,participant:OWNER+'@s.whatsapp.net',id:'m'+Math.random()},message:{conversation:t},pushName:'T'});
  const ketuk=(id)=>({key:{remoteJid:GRUP,participant:'62822222222'+String(10+(g++))+'@s.whatsapp.net',id:'t'+Math.random()},
    message:{listResponseMessage:{singleSelectReply:{selectedRowId:id}}},pushName:'T'});

  await tes('FF 135 full satu sesi, tanpa sesi 2',async()=>{
    const b=bot._toko.detailBagian(data,data.products[0],Date.now());
    assert.ok(b.footer1.length<=8192,'footer1 '+b.footer1.length);
    assert.strictEqual(b.tampil,135); assert.strictEqual(b.sisa,0); assert.strictEqual(b.footer2,null);
    assert.ok(b.footer1.includes('𝗣𝗜𝗟𝗜𝗛𝗔𝗡 𝗦𝗣𝗘𝗦𝗜𝗔𝗟'));
    assert.ok(b.footer1.includes('𝗠𝗘𝗠𝗕𝗘𝗥𝗦𝗛𝗜𝗣'));
    assert.ok(b.footer1.includes('✎ • Membership minggu murah'));
    assert.ok(b.footer1.includes('𝗜𝗧𝗘𝗠 𝗡𝗢𝗥𝗠𝗔𝗟'));
    assert.strictEqual(b.footer1.split('\n').filter(x=>x.includes('✎ • ')).length,135);
    assert.ok(b.footer1.trimEnd().endsWith('Ketik .order <produk> buat order'));
    console.log('FF sesi1',b.tampil,'item footer',b.footer1.length,'sesi2 tidak ada');
  });
  await tes('produk raksasa: sesi1 semaksimal batas, sesi2 sisa saja',async()=>{
    const itemsRaksasa=[];
    for(let i=0;i<300;i++) itemsRaksasa.push({id:'r'+i,product_id:'raksasa',name:'Varian panjang nomor '+i+' dengan nama cukup panjang',price:1000+i,enabled:true});
    const dataR={categories:[{id:'topup',name:'Top Up Game'}],
      products:[{id:'raksasa',name:'Produk Raksasa',category_id:'topup',image_url:'https://contoh.id/r.jpg'}],
      items:itemsRaksasa,item_groups:[],flash_sales:[],operators:[],settings:{},payments:[]};
    const b=bot._toko.detailBagian(dataR,dataR.products[0],Date.now());
    assert.ok(b.footer1.length<=8192,'footer1 '+b.footer1.length);
    assert.ok(b.tampil>100,'sesi1 diisi semaksimal, tampil '+b.tampil);
    assert.strictEqual(b.tampil+b.sisa,300);
    assert.ok(b.footer1.includes('Masih ada '+b.sisa+' item lagi'));
    assert.strictEqual(b.footer2.split('\n').filter(x=>x.includes('✎ • ')).length,b.sisa);
    assert.ok(b.footer2.trimEnd().endsWith('Ketik .order <produk> buat order'));
    console.log('Raksasa sesi1',b.tampil,'item footer',b.footer1.length,'sesi2',b.sisa,'item');
  });
  await tes('.ff satu bubble Pilih Varian, tanpa lanjut',async()=>{
    terkirim.length=0;lists.length=0;
    await bot.handleGuardCommand(sock,msg('.ff'),'.ff');
    assert.strictEqual(lists.length,1);
    assert.strictEqual(lists[0].opts.judul,'Pilih Varian');
    assert.strictEqual(lists[0].opts.gambarProduk,'https://contoh.id/ff.jpg');
    assert.ok(!lists[0].sections[0].rows.some(r=>r.title==='Lanjut Item 2'));
  });
  await tes('produk kecil lengkap satu sesi tanpa lanjut',async()=>{
    terkirim.length=0;lists.length=0;
    const fetchAsli=global.fetch;
    global.fetch=async()=>({ok:true,headers:{get:()=>'image/jpeg'},
      arrayBuffer:async()=>new Uint8Array([0xff,0xd8,0xff,0xe0,1]).buffer});
    try{await bot.handleGuardCommand(sock,msg('.canva'),'.canva')}finally{global.fetch=fetchAsli}
    assert.strictEqual(lists.length,1,'satu bubble detail');
    assert.strictEqual(lists[0].opts.judul,'Pilih Varian','tanpa tombol lanjut');
    assert.strictEqual(lists[0].opts.gambarProduk,'https://contoh.id/canva.jpg','header foto produk');
    assert.ok(lists[0].opts.footer.includes('canva 1 tahun'));
    assert.ok(!lists[0].opts.footer.includes('Masih ada'));
  });
  await tes('.order ff manual tetap jalan',async()=>{
    terkirim.length=0;
    await bot.handleGuardCommand(sock,msg('.order ff 140 dm'),'.order ff 140 dm');
    const t=terkirim.map(c=>c.text||c.caption||'').join('\n');
    assert.ok(t.includes('📦 Produk: Free Fire'),t);
  });
  console.log('\n'+lolos+' lolos, '+gagal+' gagal');
  process.exit(gagal?1:0);
})();
