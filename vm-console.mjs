import { spawn } from 'node:child_process';

const maxPixels = 4096 * 2160;
const bridge = [
  'import os, select, socket, stat, sys',
  'data = os.environ.get("XDG_DATA_HOME") or os.path.expanduser("~/.local/share")',
  'path = os.path.join(data, "nebula/noca-vm/console/rfb.sock")',
  'directory = os.stat(os.path.dirname(path))',
  'if directory.st_uid != os.getuid() or directory.st_mode & 0o077: sys.exit(1)',
  'if not stat.S_ISSOCK(os.lstat(path).st_mode): sys.exit(1)',
  'with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:',
  '    sock.connect(path)',
  '    while True:',
  '        ready, _, _ = select.select([0, sock], [], [])',
  '        if 0 in ready:',
  '            data = os.read(0, 65536)',
  '            if not data: break',
  '            sock.sendall(data)',
  '        if sock in ready:',
  '            data = sock.recv(262144)',
  '            if not data: break',
  '            while data: data = data[os.write(1, data):]',
].join('\n');

function dimensions(width, height) {
  if (!width || !height || width * height > maxPixels) throw new Error('Unsupported VM console resolution.');
}

export class VmConsole {
  #process;
  #readable;
  #buffer = Buffer.alloc(0);
  #width;
  #height;
  #pending;
  #closed = false;
  #incremental = false;
  #keys = new Set();
  #pointer = { x: 0, y: 0, buttons: 0 };
  #wheelTimer;

  constructor(distro) {
    const args = [...(distro ? ['-d', distro] : []), '--exec', 'python3', '-u', '-c', bridge];
    this.#process = spawn('wsl.exe', args, { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    this.#process.on('error', error => this.#process.stdout.destroy(error));
    this.#process.stdin.on('error', () => this.close());
    this.#readable = this.#process.stdout[Symbol.asyncIterator]();
  }

  async #read(size) {
    if (this.#buffer.length >= size) {
      const result = this.#buffer.subarray(0, size);
      this.#buffer = this.#buffer.subarray(size);
      return result;
    }
    const result = Buffer.allocUnsafe(size);
    let cursor = 0;
    while (cursor < size) {
      if (!this.#buffer.length) {
        const { value, done } = await this.#readable.next();
        if (done) throw new Error('The local VM console disconnected.');
        this.#buffer = value;
      }
      const count = this.#buffer.copy(result, cursor, 0, size - cursor);
      cursor += count;
      this.#buffer = this.#buffer.subarray(count);
    }
    return result;
  }

  #write(message) {
    if (!this.#process.stdin.destroyed) this.#process.stdin.write(message);
  }

  async start() {
    const timeout = setTimeout(() => this.close(), 4000);
    try {
      if ((await this.#read(12)).toString() !== 'RFB 003.008\n') throw new Error('Unsupported VM console protocol.');
      this.#write('RFB 003.008\n');
      const count = (await this.#read(1))[0];
      if (!count || !(await this.#read(count)).includes(1)) throw new Error('The private VM console is unavailable.');
      this.#write(Buffer.from([1]));
      if ((await this.#read(4)).readUInt32BE()) throw new Error('The private VM console refused the connection.');
      this.#write(Buffer.from([1]));
      const header = await this.#read(24);
      this.#width = header.readUInt16BE(0);
      this.#height = header.readUInt16BE(2);
      dimensions(this.#width, this.#height);
      const nameSize = header.readUInt32BE(20);
      if (nameSize > 4096) throw new Error('Invalid VM console name.');
      await this.#read(nameSize);
      // 32-bit little-endian RGBX, followed by raw pixels and desktop resize encodings.
      this.#write(Buffer.from([0, 0, 0, 0, 32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 0, 8, 16, 0, 0, 0]));
      this.#write(Buffer.from([2, 0, 0, 2, 0, 0, 0, 0, 255, 255, 255, 33]));
    } finally { clearTimeout(timeout); }
  }

  frame() {
    return this.#pending ??= this.#nextFrame().finally(() => { this.#pending = null; });
  }

  async #nextFrame() {
    const request = Buffer.alloc(10);
    request[0] = 3;
    request[1] = this.#incremental ? 1 : 0;
    request.writeUInt16BE(this.#width, 6);
    request.writeUInt16BE(this.#height, 8);
    this.#write(request);
    let kind;
    while ((kind = (await this.#read(1))[0]) !== 0) {
      if (kind === 2) continue; // Bell.
      if (kind !== 3) throw new Error('Unsupported VM console message.');
      const length = (await this.#read(7)).readUInt32BE(3);
      if (length > 1024 * 1024) throw new Error('Invalid VM console clipboard message.');
      await this.#read(length); // Discard guest clipboard data within the main process.
    }
    const count = (await this.#read(3)).readUInt16BE(1);
    const rectangles = [];
    this.#incremental = true;
    let pixels = 0;
    for (let i = 0; i < count; i++) {
      const header = await this.#read(12);
      const x = header.readUInt16BE(0), y = header.readUInt16BE(2);
      const width = header.readUInt16BE(4), height = header.readUInt16BE(6);
      const encoding = header.readInt32BE(8);
      if (encoding === -223) {
        dimensions(width, height);
        this.#width = width;
        this.#height = height;
        this.#incremental = false;
        rectangles.length = 0;
        continue;
      }
      pixels += width * height;
      if (encoding !== 0 || !width || !height || x + width > this.#width || y + height > this.#height || pixels > maxPixels)
        throw new Error('Invalid VM console frame.');
      const rgbx = await this.#read(width * height * 4);
      // Copy only this rectangle into IPC, not the backing buffer used by the socket.
      rectangles.push({ x, y, width, height, rgbx: Uint8Array.from(rgbx) });
    }
    return { width: this.#width, height: this.#height, rectangles };
  }

  input(event) {
    if (event?.type === 'release') {
      this.release();
    } else if (event?.type === 'key' && Number.isInteger(event.key) && event.key > 0 && event.key <= 0x0110ffff &&
      typeof event.down === 'boolean') {
      if (event.down && this.#keys.size >= 32 && !this.#keys.has(event.key)) return;
      if (event.down) this.#keys.add(event.key);
      else this.#keys.delete(event.key);
      this.#sendKey(event.key, event.down);
    } else if (event?.type === 'pointer' && Number.isInteger(event.x) && event.x >= 0 && event.x < this.#width &&
      Number.isInteger(event.y) && event.y >= 0 && event.y < this.#height &&
      Number.isInteger(event.buttons) && event.buttons >= 0 && event.buttons <= 7) {
      this.#pointer = { x: event.x, y: event.y, buttons: event.buttons };
      const wheel = { up: 8, down: 16 }[event.wheel];
      this.#sendPointer(this.#pointer, event.buttons);
      const steps = Number.isInteger(event.steps) ? Math.min(4, event.steps) : 0;
      if (wheel && steps > 0) {
        clearTimeout(this.#wheelTimer);
        this.#scroll(wheel, steps);
      }
    }
  }

  #sendKey(key, down) {
    const message = Buffer.alloc(8);
    message[0] = 4;
    message[1] = Number(down);
    message.writeUInt32BE(key, 4);
    this.#write(message);
  }

  #sendPointer({ x, y }, buttons) {
    const message = Buffer.alloc(6);
    message[0] = 5;
    message[1] = buttons;
    message.writeUInt16BE(x, 2);
    message.writeUInt16BE(y, 4);
    this.#write(message);
  }

  #scroll(wheel, remaining) {
    // Keep separate press and release reports visible to the guest's USB input poll.
    this.#wheelTimer = setTimeout(() => {
      this.#sendPointer(this.#pointer, this.#pointer.buttons | wheel);
      this.#wheelTimer = setTimeout(() => {
        this.#sendPointer(this.#pointer, this.#pointer.buttons);
        this.#wheelTimer = undefined;
        if (remaining > 1) this.#scroll(wheel, remaining - 1);
      }, 30);
    }, 30);
  }

  release() {
    for (const key of this.#keys) this.#sendKey(key, false);
    this.#keys.clear();
    if (this.#wheelTimer || this.#pointer.buttons) this.#sendPointer(this.#pointer, 0);
    clearTimeout(this.#wheelTimer);
    this.#wheelTimer = undefined;
    this.#pointer.buttons = 0;
  }

  close() {
    if (this.#closed) return;
    this.#closed = true;
    this.release();
    // EOF lets the bridge forward pending releases before closing the socket.
    this.#process.stdin.end();
    this.#process.stdout.destroy();
    const timeout = setTimeout(() => this.#process.kill(), 1500);
    timeout.unref();
    this.#process.once('exit', () => clearTimeout(timeout));
  }
}
