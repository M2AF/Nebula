import {test} from 'node:test';
import assert from 'node:assert/strict';
import {memorySamples,parseBackendMemory} from './fast-model-memory.mjs';
test('sampled margin includes desktop allocation and excludes virtual-adapter double counting',()=>{
 const before=[{Name:'virtual',DedicatedUsage:0,SharedUsage:0},{Name:'physical',DedicatedUsage:2e9,SharedUsage:1e8}];
 const after=[{Name:'virtual',DedicatedUsage:0,SharedUsage:0},{Name:'physical',DedicatedUsage:9e9,SharedUsage:5e8}];
 const result=memorySamples(before,after,16e9);
 assert.equal(result.dominant.dedicatedDelta,7e9);
 assert.equal(result.dominant.sharedDelta,4e8);
 assert.equal(result.sampledCapacityMargin,7e9);
 assert.equal(result.adapters.length,2);
});
test('missing snapshots cannot fabricate a zero baseline or GPU margin',()=>{
 const result=memorySamples({unavailable:'denied'},{unavailable:'denied'},16e9);
 assert.equal(result.dominant,null);assert.equal(result.sampledCapacityMargin,null);
 const solo=memorySamples(null,{Name:'gpu',DedicatedUsage:10,SharedUsage:2},20);
 assert.equal(solo.dominant.dedicatedDelta,null);
});
test('backend parser exposes actual context clamps, partial offload and repeated buffers',()=>{
 const result=parseBackendMemory('llama_context: n_ctx = 32768\nslot update_slots: n_ctx_slot = 8192\nload_tensors: offloaded 18/43 layers to GPU\nload_tensors: ROCm0 model buffer size = 3018.87 MiB\nload_tensors: ROCm0 model buffer size = 3018.87 MiB\n');
 assert.deepEqual(result.contexts,[32768,8192]);
 assert.deepEqual(result.offloads,[{gpu:18,total:43}]);
 assert.equal(result.buffers.length,2);
 assert.deepEqual(parseBackendMemory('time=x msg="gpu memory" available="8 GiB" free="9 GiB"\n').gpuBudgets,['time=x msg="gpu memory" available="8 GiB" free="9 GiB"']);
});
