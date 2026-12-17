'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {runBatched}=require('../src/behavior/proxy-check-throttle');
test('waits 60 seconds between every 100 completed checks',async()=>{
 const waits=[],progress=[];
 const result=await runBatched(Array.from({length:205},(_,i)=>i),{batchSize:100,idleMs:60000,concurrency:10,wait:async ms=>waits.push(ms),onProgress:p=>progress.push(p.completed)},async n=>({ok:true,n}));
 assert.equal(result.length,205);assert.deepEqual(waits,[60000,60000]);assert.deepEqual(progress,[100,200,205]);
});
