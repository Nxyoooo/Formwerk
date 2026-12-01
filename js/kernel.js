// Haupt-Thread-Client für den Kernel-Worker (Promise-basiertes RPC).

export class Kernel {
  constructor() {
    this.worker = new Worker(new URL('./kernel-worker.js', import.meta.url), { type: 'module' });
    this.pending = new Map();
    this.seq = 0;
    this.ready = new Promise((resolve, reject) => {
      this._ready = resolve;
      this._fail = reject;
    });
    this.worker.onmessage = (ev) => {
      const m = ev.data;
      if (m.type === 'ready') return this._ready();
      if (m.type === 'fatal') return this._fail(new Error(m.error));
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (m.error) p.reject(new Error(m.error));
      else p.resolve(m.result);
    };
    this.worker.onerror = (e) => this._fail(new Error(e.message || 'Worker-Fehler'));
  }

  call(cmd, args = {}) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ ...args, cmd, id });
    });
  }

  get busy() { return this.pending.size > 0; }
}
