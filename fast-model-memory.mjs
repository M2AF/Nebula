// Reporting only: never infer GPU headroom from this ROCm build's /api/ps.
export function memorySamples(before, after, capacity) {
 const rows = value => Array.isArray(value) ? value : value?.Name ? [value] : [];
 const earlier = new Map(rows(before).map(row => [row.Name,row]));
 const adapters = rows(after).map(row => {
  const prior = earlier.get(row.Name);
  const dedicated = Number(row.DedicatedUsage), shared = Number(row.SharedUsage);
  return {name:row.Name,dedicated,shared,
   beforeDedicated:prior ? Number(prior.DedicatedUsage) : null,
   beforeShared:prior ? Number(prior.SharedUsage) : null,
   dedicatedDelta:prior ? dedicated-Number(prior.DedicatedUsage) : null,
   sharedDelta:prior ? shared-Number(prior.SharedUsage) : null};
 }).filter(row=>Number.isFinite(row.dedicated)&&Number.isFinite(row.shared));
 // Hardware probe describes one physical GPU. Preserve all rows; don't sum virtual adapters.
 const dominant = [...adapters].sort((a,b)=>b.dedicated-a.dedicated)[0] || null;
 return {adapters,dominant,capacity,
  sampledCapacityMargin:dominant&&Number.isFinite(capacity)?capacity-dominant.dedicated:null,
  note:'Windows system-wide sampled allocation, including desktop and other applications. Delta is observational, not isolated attribution. Capacity margin is not driver free budget or peak headroom.'};
}
export function parseBackendMemory(text) {
 const contexts=[...text.matchAll(/(?:llama_context[^\r\n]*?\bn_ctx\s*=|\bn_ctx_slot\s*=)\s*(\d+)/g)].map(m=>Number(m[1]));
 const offloads=[...text.matchAll(/offloaded\s+(\d+)\/(\d+)\s+layers/g)].map(m=>({gpu:Number(m[1]),total:Number(m[2])}));
 const buffers=[...text.matchAll(/([^\r\n]*?\b(?:ROCm\d+|CPU_Mapped|CPU)[^\r\n]*?buffer size\s*=\s*([\d.]+)\s*MiB)/g)]
  .map(m=>({line:m[1].trim(),mib:Number(m[2])}));
 const gpuBudgets=text.split(/\r?\n/).filter(line=>/msg="(?:gpu memory|inference compute)"/.test(line));
 return {contexts:[...new Set(contexts)],offloads,buffers,gpuBudgets,
  note:'Raw backend observations across loads. Buffers are not summed: reloads, projectors and simultaneous models can repeat entries.'};
}
