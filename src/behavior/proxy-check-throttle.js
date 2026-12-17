'use strict';
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function runBatched(items,{batchSize=100,idleMs=60000,concurrency=10,onProgress=()=>{},wait=sleep}={},check){
 if(!Array.isArray(items)||typeof check!=='function')throw new TypeError('items and check callback required');
 const out=[];
 for(let offset=0;offset<items.length;offset+=batchSize){
  const batch=items.slice(offset,offset+batchSize);let cursor=0;const part=new Array(batch.length);
  await Promise.all(Array.from({length:Math.min(concurrency,batch.length)},async()=>{while(true){const i=cursor++;if(i>=batch.length)return;try{part[i]=await check(batch[i],offset+i)}catch(e){part[i]={ok:false,error:String(e&&e.message||e)}}}}));
  out.push(...part);onProgress({completed:out.length,total:items.length,batch:Math.floor(offset/batchSize)+1});
  if(offset+batch.length<items.length&&idleMs>0)await wait(idleMs);
 }
 return out;
}
module.exports={runBatched};
