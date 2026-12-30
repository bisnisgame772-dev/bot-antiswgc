'use strict';
const assert=require('assert'),{execFileSync}=require('child_process'),fs=require('fs'),os=require('os'),path=require('path');
const {createAntiSwgc}=require('./antiswgc.cjs');
const OWNER='6281111111111',BOT='6283333333333',GRUP='120363000000000000@g.us';
(async()=>{
 const wav=path.join(os.tmpdir(),'tovn-test.wav');
 execFileSync('ffmpeg',['-y','-f','lavfi','-i','sine=frequency=440:duration=2','-ar','48000',wav],{stdio:'ignore'});
 const buf=fs.readFileSync(wav);
 const terkirim=[];const bot=createAntiSwgc({ownerNumbers:[OWNER]});
 const sock={user:{id:BOT+'@s.whatsapp.net'},
  groupMetadata:async()=>({participants:[{id:BOT+'@s.whatsapp.net',admin:'admin'},{id:OWNER+'@s.whatsapp.net',admin:'admin'}]}),
  sendMessage:async(j,c,o)=>{terkirim.push(c);return{key:{id:'x'}}},
  downloadMediaMessage:async()=>buf,groupParticipantsUpdate:async()=>{},groupSettingUpdate:async()=>{}};
 const msg={key:{remoteJid:GRUP,participant:OWNER+'@s.whatsapp.net',id:'m1'},
  message:{extendedTextMessage:{text:'.tovn',contextInfo:{stanzaId:'q1',participant:OWNER+'@s.whatsapp.net',
   quotedMessage:{audioMessage:{mimetype:'audio/wav',ptt:false}}}}}};
 await bot.handleGuardCommand(sock,msg,'.tovn');
 const c=terkirim.at(-1);
 assert.ok(Buffer.isBuffer(c.audio)&&c.ptt===true,'VN ptt: '+JSON.stringify(Object.keys(c)));
 assert.ok(Array.isArray(c.waveform)&&c.waveform.length===64&&c.waveform.some(v=>v>10),'waveform 64: '+c.waveform);
 console.log('✅ .tovn ptt + waveform 64');
})().catch(e=>{console.error(e);process.exit(1)});
