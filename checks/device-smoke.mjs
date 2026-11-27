import fs from 'node:fs/promises';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
const apk=path.resolve(process.argv[2]||'dist/Shift-Workout-v1.0.0.apk');
const serial=process.env.ANDROID_SERIAL||'emulator-'+(process.env.EMULATOR_PORT||'5554');
if(!serial.startsWith('emulator-'))throw new Error('This automated check only targets an emulator.');
const out=path.resolve('build/device-check');await fs.mkdir(out,{recursive:true});
function adb(args,binary=false){
  const r=spawnSync('adb',['-s',serial,...args],{encoding:binary?undefined:'utf8',timeout:120000,maxBuffer:12*1024*1024});
  if(r.status!==0)throw new Error('adb '+args[0]+' failed: '+(binary?'':r.stdout+r.stderr));
  return binary?r.stdout:r.stdout.trim();
}
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function hierarchy(){
  adb(['shell','uiautomator','dump','/sdcard/shift-ui.xml']);
  const xml=adb(['shell','cat','/sdcard/shift-ui.xml']);
  await fs.writeFile(path.join(out,'last-ui.xml'),xml);
  return xml;
}
function decode(value){return value.replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>');}
async function waitText(value){
  let xml='';
  for(let attempt=0;attempt<18;attempt++){
    try{xml=await hierarchy();if(decode(xml).includes(value))return xml;}catch{}
    await sleep(1000);
  }
  throw new Error('Android screen did not show: '+value);
}
async function capture(name){await fs.writeFile(path.join(out,name+'.png'),adb(['exec-out','screencap','-p'],true));}
const size=()=>{const m=adb(['shell','wm','size']).match(/(\d+)x(\d+)/);return m?{width:+m[1],height:+m[2]}:{width:1080,height:2400};};
async function tapText(label){
  for(let attempt=0;attempt<7;attempt++){
    const xml=await hierarchy(),nodes=xml.match(/<node\b[^>]*>/g)||[];
    const records=nodes.map(node=>Object.fromEntries(Array.from(node.matchAll(/([\w-]+)="([^"]*)"/g)).map(m=>[m[1],decode(m[2])])));
    const footer=records.find(a=>a.text==='Main navigation'||a['content-desc']==='Main navigation')||records.find(a=>a.text==='Months'||a['content-desc']==='Months');
    const footerBounds=footer&&(footer.bounds||'').match(/\[(\d+),(\d+)\]\[(\d+),(\d+)\]/);
    const footerTop=footerBounds?+footerBounds[2]-(footer.text==='Main navigation'||footer['content-desc']==='Main navigation'?0:32):size().height*.86;
    for(const attrs of records){
      if(attrs.text!==label&&attrs['content-desc']!==label)continue;
      const b=(attrs.bounds||'').match(/\[(\d+),(\d+)\]\[(\d+),(\d+)\]/);
      if(b&&+b[3]>+b[1]&&+b[4]>+b[2]){
        const y=Math.round((+b[2]+ +b[4])/2);
        if(!['Your week','Months','Programs','Workout'].includes(label)&&y>=footerTop-8)continue;
        adb(['shell','input','tap',String(Math.round((+b[1]+ +b[3])/2)),String(y)]);await sleep(500);return;
      }
    }
    const s=size();adb(['shell','input','swipe',String(Math.round(s.width/2)),String(Math.round(s.height*.76)),String(Math.round(s.width/2)),String(Math.round(s.height*.28)),'350']);await sleep(500);
  }
  throw new Error('Android control not found: '+label);
}
try{
  console.log(adb(['install','-r',apk]));
  adb(['shell','svc','wifi','disable']);adb(['shell','svc','data','disable']);adb(['logcat','-c']);
  console.log(adb(['shell','am','start','-W','-n','app.shiftworkout.mobile/.MainActivity']));
  await waitText('Push / Pull / Legs');await waitText('Barbell bench press');await capture('week');
  await tapText('Months');await waitText('Your training path.');await capture('months');
  await tapText('Your week');await tapText('Start workout');await waitText('Exercise 1 of 6');
  await tapText('Position 3');await capture('workout');
  adb(['shell','am','force-stop','app.shiftworkout.mobile']);
  adb(['shell','am','start','-W','-n','app.shiftworkout.mobile/.MainActivity']);
  await waitText('Exercise 1 of 6');await capture('resumed');
  const logs=adb(['logcat','-d','-s','AndroidRuntime:E','chromium:E']);
  await fs.writeFile(path.join(out,'logcat.txt'),logs);
  if(/FATAL EXCEPTION|Uncaught (TypeError|ReferenceError|SyntaxError)/.test(logs))throw new Error('Android runtime error; see logcat.txt.');
  await fs.writeFile(path.join(out,'result.json'),JSON.stringify({passed:true,api:adb(['shell','getprop','ro.build.version.sdk']),checks:['APK installation','offline app and artwork','month navigation','exercise positions','workout persistence after process restart']},null,2));
  console.log('Native Android smoke check passed.');
}catch(error){
  try{await capture('failure');await fs.writeFile(path.join(out,'logcat.txt'),adb(['logcat','-d']));}catch{}
  throw error;
}
