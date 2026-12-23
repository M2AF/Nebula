// Live PC readings for the Dashboard: processor and memory from Node, graphics memory and load from the Windows
// performance counters that Task Manager uses (the same counters for AMD, NVIDIA and Intel cards).
// The GPU sampler is one hidden PowerShell process that runs only while the Dashboard asks for readings.
import { cpus as osCpus, totalmem, freemem } from 'node:os';
import { spawn as spawnProcess } from 'node:child_process';

/** Share of processor time spent working between two os.cpus() snapshots, 0-100, or null without a baseline. */
export function cpuPercent(previous, current) {
  if (!Array.isArray(previous) || !Array.isArray(current) || previous.length !== current.length) return null;
  let busy = 0, total = 0;
  for (let index = 0; index < current.length; index++) {
    const before = previous[index].times, after = current[index].times;
    const spent = Object.keys(after).reduce((sum, key) => sum + Math.max(0, after[key] - (before[key] || 0)), 0);
    total += spent;
    busy += spent - Math.max(0, after.idle - before.idle);
  }
  return total > 0 ? Math.round(Math.min(100, Math.max(0, busy / total * 100)) * 10) / 10 : null;
}

// One JSON line per interval. Engine utilization is computed from two raw samples, like Task Manager:
// each engine sums its processes, and a card's load is its busiest engine. The sampler exits when Nebula
// (parentPid) is gone or its output pipe closes, so it never outlives the app.
const samplerScript = (intervalMs, parentPid) => `
$ErrorActionPreference = 'SilentlyContinue'
$parent = ${Number(parentPid) || 0}
$engine = New-Object Diagnostics.PerformanceCounterCategory 'GPU Engine'
$memory = New-Object Diagnostics.PerformanceCounterCategory 'GPU Adapter Memory'
$previous = @{}
while ($true) {
  $current = @{}; $engines = @{}
  $data = $null
  try { $data = $engine.ReadCategory()['Utilization Percentage'] } catch {}
  if ($data) {
    foreach ($name in $data.Keys) {
      $sample = $data[$name].Sample; $current[$name] = $sample
      if ($previous.ContainsKey($name) -and $name -match '(luid_0x[0-9a-f]+_0x[0-9a-f]+_phys_\\d+)_eng_(\\d+)_engtype_(.*)$') {
        $value = [Diagnostics.CounterSample]::Calculate($previous[$name], $sample)
        if ($value -gt 0) { $key = $matches[1].ToLower() + '|' + $matches[2] + '|' + $matches[3]; $engines[$key] = [double]$engines[$key] + $value }
      }
    }
  }
  $previous = $current
  $adapters = @()
  try {
    $read = $memory.ReadCategory(); $dedicated = $read['Dedicated Usage']; $shared = $read['Shared Usage']
    foreach ($name in $dedicated.Keys) {
      $sharedValue = 0; if ($shared -and $shared.Contains($name)) { $sharedValue = $shared[$name].RawValue }
      $adapters += @{ luid = $name.ToLower(); dedicated = $dedicated[$name].RawValue; shared = $sharedValue }
    }
  } catch {}
  $list = @($engines.GetEnumerator() | ForEach-Object { @{ key = $_.Key; util = [math]::Round($_.Value, 1) } })
  try { [Console]::Out.WriteLine((@{ adapters = $adapters; engines = $list } | ConvertTo-Json -Compress -Depth 4)) } catch { exit }
  Start-Sleep -Milliseconds ${Math.max(250, Math.round(intervalMs))}
  if ($parent -and -not (Get-Process -Id $parent -ErrorAction SilentlyContinue)) { exit }
}`;

/** Parse one sampler line into adapters and engines; null when the line is not a reading. */
export function parseGpuSample(line) {
  let data;
  try { data = JSON.parse(line); } catch { return null; }
  if (!data || typeof data !== 'object') return null;
  const list = value => (Array.isArray(value) ? value : value ? [value] : []);
  const adapters = list(data.adapters).map(entry => ({
    luid: String(entry?.luid ?? '').toLowerCase(),
    dedicated: Math.max(0, Number(entry?.dedicated) || 0),
    shared: Math.max(0, Number(entry?.shared) || 0)
  })).filter(entry => entry.luid);
  const engines = list(data.engines).map(entry => {
    const [luid = '', index = '', type = ''] = String(entry?.key ?? '').split('|');
    return { luid: luid.toLowerCase(), index, type, util: Math.max(0, Number(entry?.util) || 0) };
  }).filter(entry => entry.luid);
  return { adapters, engines };
}

// Counter instance names arrive lower-cased, so engine types are matched without case.
const engineName = type => {
  const base = String(type || '').replace(/_\d+$/, '').toLowerCase();
  return ({ '3d': '3D', compute: 'Compute', copy: 'Copy', videodecode: 'Video decode', videoencode: 'Video encode',
    videoprocessing: 'Video processing', legacyoverlay: 'Overlay', security: 'Security', crypto: 'Crypto' })[base] || base || 'Engine';
};

/**
 * The card a reading describes: the adapter using the most graphics memory (virtual displays use none).
 * Returns { dedicated, shared, load, engine } in bytes and percent, or null when no adapter reports memory.
 */
export function summarizeGpu(sample) {
  if (!sample?.adapters?.length) return null;
  const adapter = [...sample.adapters].sort((a, b) => b.dedicated - a.dedicated || b.shared - a.shared)[0];
  const engines = new Map();
  for (const engine of sample.engines) {
    if (engine.luid !== adapter.luid) continue;
    const key = engine.index + '|' + engine.type;
    engines.set(key, { type: engine.type, util: (engines.get(key)?.util || 0) + engine.util });
  }
  const busiest = [...engines.values()].sort((a, b) => b.util - a.util)[0];
  return {
    dedicated: adapter.dedicated, shared: adapter.shared,
    load: Math.round(Math.min(100, busiest?.util || 0) * 10) / 10,
    engine: busiest && busiest.util >= 1 ? engineName(busiest.type) : null
  };
}

/**
 * Keeps one hidden PowerShell sampler running while readings are wanted. read() returns the latest summary
 * (null until the first reading) and keeps the sampler alive; it stops by itself after idleMs without a read.
 */
export class GpuSampler {
  constructor({ spawn = spawnProcess, platform = process.platform, intervalMs = 1500, idleMs = 12000, now = () => Date.now() } = {}) {
    Object.assign(this, { spawn, platform, intervalMs, idleMs, now });
    this.child = null; this.latest = null; this.lastRead = 0; this.failed = false; this.timer = null;
  }

  get available() { return this.platform === 'win32' && !this.failed; }

  read() {
    this.lastRead = this.now();
    if (this.available && !this.child) this.start();
    return this.latest;
  }

  start() {
    const encoded = Buffer.from(samplerScript(this.intervalMs, process.pid), 'utf16le').toString('base64');
    let child;
    try {
      child = this.spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch { this.failed = true; return; }
    this.child = child;
    let buffer = '';
    child.stdout?.setEncoding?.('utf8');
    child.stdout?.on('data', chunk => {
      buffer += chunk;
      if (buffer.length > 1e6) buffer = buffer.slice(-2e5);
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end).trim();
        buffer = buffer.slice(end + 1);
        const sample = line && parseGpuSample(line);
        if (sample) this.latest = { ...summarizeGpu(sample), at: this.now() };
      }
    });
    const ended = () => {
      if (this.child !== child) return;
      this.child = null;
      // A sampler that exits before its first reading cannot read the counters here: stop retrying.
      if (!this.latest) this.failed = true;
    };
    child.on('error', () => { this.failed = true; ended(); });
    child.on('exit', ended);
    clearInterval(this.timer);
    this.timer = setInterval(() => { if (this.now() - this.lastRead > this.idleMs) this.stop(); }, Math.min(this.idleMs, 5000));
    this.timer.unref?.();
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
    const child = this.child;
    this.child = null;
    this.latest = null;
    if (child && child.exitCode === null) { try { child.kill(); } catch {} }
  }
}

/**
 * One Dashboard reading: { at, cpu: { percent, threads }, memory: { used, total }, gpu: { name, used, total, shared,
 * load, engine } | null }. Memory sizes are bytes; gpu is null until the counters answer (or off Windows).
 */
export class SystemStats {
  constructor({ sampler = new GpuSampler(), hardware = () => null, cpus = osCpus, memory = () => ({ total: totalmem(), free: freemem() }), now = () => Date.now() } = {}) {
    Object.assign(this, { sampler, hardware, cpus, memory, now });
    this.previousCpus = cpus();
  }

  read() {
    const current = this.cpus();
    const percent = cpuPercent(this.previousCpus, current);
    this.previousCpus = current;
    const { total, free } = this.memory();
    const card = this.hardware()?.gpu || null;
    const reading = this.sampler.read();
    const gpu = reading || card ? {
      name: card?.name || '',
      total: Number(card?.vram) || null,
      used: reading ? reading.dedicated : null,
      shared: reading ? reading.shared : null,
      load: reading ? reading.load : null,
      engine: reading?.engine || null,
      live: Boolean(reading)
    } : null;
    return { at: this.now(), cpu: { percent, threads: current.length }, memory: { total, used: Math.max(0, total - free) }, gpu,
      gpuCounters: this.sampler.available };
  }

  stop() { this.sampler.stop(); }
}

/** The loaded-model rows the Dashboard lists, from each server's /api/ps list. */
export function loadedRows(servers) {
  const rows = [];
  for (const server of servers) {
    for (const model of server.models || []) {
      const size = Number(model.size) || null, vram = Number.isFinite(Number(model.vram)) ? Number(model.vram) : null;
      rows.push({
        host: server.host, server: server.label, name: model.name, size, vram,
        gpuShare: size && vram !== null ? Math.round(Math.min(1, vram / size) * 100) : null,
        context: Number.isInteger(model.numCtx) ? model.numCtx : null,
        expiresAt: model.expiresAt || null, unload: server.unload === true
      });
    }
  }
  return rows;
}
