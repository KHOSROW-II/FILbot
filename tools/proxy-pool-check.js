#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path');
const {parseProxyUrl}=require('../src/behavior/proxy-connector');
const {parseServerEndpoint}=require('../src/behavior/server-authorization');
const {minecraftStatusProbe}=require('../src/web/proxy-pool');
const {runBatched}=require('../src/behavior/proxy-check-throttle');
function loadEnv(){const f=path.resolve('.env');if(!fs.existsSync(f))return;for(const line of fs.readFileSync(f,'utf8').split('\n')){const m=line.trim().match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);if(!m||process.env[m[1]]!==undefined)continue;let v=m[2].trim();if((v[0]==='"'&&v.endsWith('"'))||(v[0]==="'"&&v.endsWith("'")))v=v.slice(1,-1);process.env[m[1]]=v;}}
function arg(k){const i=process.argv.indexOf(k);return i<0?null:process.argv[i+1];}
async function main(){
 loadEnv();
 if(process.argv.includes('--help')){console.log('node tools/proxy-pool-check.js --target host:port --input proxies.txt');return;}
 if(!arg('--target')||!arg('--input'))throw Error('Both --target and --input are required.');
 const target=parseServerEndpoint(arg('--target')),key=target.host.toLowerCase()+':'+target.port;
 const allowed=String(process.env.FILBOT_ALLOWED_SERVERS||'').split(',').map(x=>x.trim().toLowerCase());
 if(!allowed.includes(key))throw Error('Target must exactly match FILBOT_ALLOWED_SERVERS in .env.');
 const f=path.resolve(arg('--input')),st=fs.statSync(f);if(!st.isFile()||st.size>2097152)throw Error('Input must be a regular file <=2 MiB.');
 const proxies=[...new Set(fs.readFileSync(f,'utf8').split('\n').map(x=>x.trim()).filter(x=>x&&!x.startsWith('#')).map(x=>parseProxyUrl(x).url))];
 if(!proxies.length||proxies.length>10000)throw Error('Supply 1-10,000 unique proxy URLs.');
 const raw=Number(process.env.FILBOT_PROXY_POOL_CHECK_IDLE_MS),idleMs=Number.isInteger(raw)&&raw>=0?Math.min(raw,3600000):60000;
 const c=Number(process.env.FILBOT_PROXY_POOL_CHECK_CONCURRENCY),concurrency=Number.isInteger(c)&&c>0?Math.min(c,20):5;
 console.log('Target '+key+'; '+proxies.length+' proxies; 100 per batch; '+idleMs+'ms idle; concurrency '+concurrency+'.');
 const results=await runBatched(proxies,{batchSize:100,idleMs,concurrency,onProgress:p=>console.log(p.completed+'/'+p.total+' checked (batch '+p.batch+')')},async url=>{
  try{const r=await minecraftStatusProbe(url,{...target,version:'1.20.4'},{timeoutMs:5000});return{ok:true,pingMs:r.pingMs};}
  catch(e){return{ok:false,error:String(e&&e.message||e)};}
 });
 const ok=results.filter(x=>x&&x.ok).length;console.log('Complete: '+ok+' healthy; '+(results.length-ok)+' failed. No login probes sent.');
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
