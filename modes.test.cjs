const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const path = require('node:path');
const url = require('url');
const filename = path.join(__dirname, 'lib/index.js');
const script = new vm.Script(require('node:fs').readFileSync(filename, 'utf8'), { filename });
const imageURL = 'https://i.pixiv.re/demo.jpg';
const timeout = 12345;

async function run({ mode = 'base64', precheck = false, headFails = false, merge = false,
  busy = false, stage = 'over', lost = false, receipt = ['42'] } = {}) {
  const events = [], messages = [], requests = [], claims = [], releases = [], estimates = [];
  let action, saved;
  const timers = [];
  const account = { userid: 'u', p: 10 };
  const channel = { id: 1, channelid: 'c', stage, src: '', busyToken: 'old' };
  const schema = new Proxy(() => schema, { get: () => schema });
  const h = (type, attrs) => type === 'at' ? '@u' : `<${type} src="${attrs.src}"/>`;
  h.image = (data, mime) => h('img', { src: typeof data === 'string' ? data : `data:${mime};base64,${Buffer.from(data).toString('base64')}` });
  const sharp = data => ({ png() { return this; }, extend() { return this; }, async toBuffer() { return Buffer.from(data); } });
  const files = { async writeFile(file) { saved = file; } };
  const deps = { koishi: { Schema: schema, h, $: { subtract: (a, b) => a - b } }, sharp, path, url,
    fs: { existsSync: () => true, promises: files }, 'fs/promises': files };
  const mod = { exports: {} };
  script.runInNewContext({ module: mod, exports: mod.exports, __dirname: path.dirname(filename), __filename: filename,
    Buffer, URL, require(name) {
      const key = name.replace(/^node:/, '');
      if (!Object.hasOwn(deps, key)) throw Error(`Unexpected import: ${name}`);
      return deps[key];
    } });
  const ctx = {
    on() {}, setTimeout(fn, ms) { timers.push({fn, ms}); return () => {}; }, async sleep() {}, model: { extend() {} }, i18n: { define() {} },
    logger: () => ({ info() {}, success() {}, warn() {}, error() {} }),
    command(name) { return { alias() { return this; }, option() { return this; }, action(fn) {
      if (/^(?:p\/)?p-setu(?: |$)/.test(name)) action = fn;
    } }; },
    database: {
      async get(table) { return [{ ...(table === 'p_system' ? account : channel) }]; },
      async set(table, query, update) {
        const row = table === 'p_system' ? account : channel;
        const changes = typeof update === 'function' ? update(row) : update;
        if (row === account) events.push('charge');
        if (changes.stage === 'ing') {
          claims.push(query);
          if (lost) { channel.stage = 'ing'; return { matched: 0 }; }
        }
        if (changes.stage === 'over') {
          if (query.busyToken !== undefined && query.busyToken !== channel.busyToken) return { matched: 0 };
          releases.push(query);
        }
        Object.assign(row, changes);
        return { matched: 1 };
      }
    },
    http: {
      async head(src, opts) {
        requests.push(['HEAD', src, opts?.timeout]);
        if (headFails) throw Error('HEAD unsupported');
        return { status: 200, headers: { 'content-type': 'image/png' } };
      },
      async get(src, opts) {
        if (opts.responseType === 'json') {
          events.push('api');
          return { data: [{ urls: { regular: imageURL }, tags: [] }] };
        }
        const range = opts.headers?.Range ?? opts.headers?.range;
        requests.push([range || 'GET', src, opts.timeout]);
        return Buffer.from(range ? 'p' : 'png');
      }
    }
  };
  await mod.exports.apply(ctx, {
    basic: { price: 2, mergeBalance: merge, outputLogs: false },
    download: { sendMode: mode, imageDownloadTimeout: timeout, precheck },
    retry: { retryCount: 0, enableFallback: false }, cache: { deleteCache: false },
    queue: { checkDatabaseBusy: busy, notifyQueue: false, notifyStart: false, taskInterval: 0 }
  });
  const session = {
    userId: 'u', channelId: 'c',
    text(key, args) {
      if (key === '.pay-estimate') estimates.push(Array.from(args));
      return key;
    },
    async send(message) {
      const text = String(message);
      messages.push(text);
      if (/<img\b/.test(text)) { events.push('image'); return receipt; }
      return ['other'];
    }
  };
  session.sendQueued = session.send;
  const reply = await action({ session, options: {} });
  return { timers, channel, events, messages, requests, saved, estimates, claims, releases, reply, balance: account.p, stage: channel.stage };
}

test('base64 embeds PNG bytes without a precheck', async () => {
  const r = await run();
  assert.deepEqual(r.requests, [['GET', imageURL, timeout]]);
  assert.ok(r.messages.some(m => m.includes('data:image/png;base64,cG5n')));
  assert.ok(r.messages.some(m => m.includes('.pay-price')));
});

test('file mode sends the URI of the actual cached file', async () => {
  const r = await run({ mode: 'file' });
  assert.ok(r.saved);
  assert.ok(r.messages.some(m => m.includes(url.pathToFileURL(r.saved).href)));
  assert.doesNotMatch(r.messages.join(''), /base64,/);
});

test('successful HEAD skips Range and downloads the full image', async () => {
  const r = await run({ precheck: true });
  assert.deepEqual(r.requests, [['HEAD', imageURL, timeout], ['GET', imageURL, timeout]]);
});

test('HEAD exception falls back to a one-byte Range before the full GET', async () => {
  const r = await run({ precheck: true, headFails: true });
  assert.deepEqual(r.requests, [['HEAD', imageURL, timeout], ['bytes=0-0', imageURL, timeout], ['GET', imageURL, timeout]]);
  assert.ok(r.messages.some(m => m.includes('base64,cG5n')));
});

test('merged estimate accompanies the image before a single charge', async () => {
  const r = await run({ merge: true });
  assert.deepEqual(r.estimates, [[2, 8]]);
  assert.ok(r.messages.some(m => m.includes('.pay-estimate') && m.includes('<img')));
  assert.doesNotMatch(r.messages.join(''), /\.pay-price/);
  assert.deepEqual(r.events, ['api', 'image', 'charge']);
  assert.equal(r.balance, 8);
});

test('merged estimate is not a receipt', async () => {
  const r = await run({ merge: true, receipt: [] });
  assert.deepEqual(r.events, ['api', 'image']);
  assert.equal(r.balance, 10);
});

for (const lost of [false, true]) test(lost ? 'failed conditional claim may not release another owner' : 'busy channel refuses without releasing', async () => {
  const r = await run({ busy: true, stage: lost ? 'over' : 'ing', lost });
  assert.equal(r.claims.length, lost ? 1 : 0);
  if (lost) assert.ok(r.claims[0].stage != null, 'claim must include a stage condition');
  assert.deepEqual(r.events, []);
  assert.equal(r.releases.length, 0);
  assert.equal(r.stage, 'ing');
  assert.equal(r.balance, 10);
  assert.match([r.reply, ...r.messages].join(' '), /please-wait|busy|忙|稍等|处理中/);
});

test('successful conditional owner releases even after failed send', async () => {
  const r = await run({ busy: true, receipt: [] });
  assert.equal(r.claims.length, 1);
  assert.ok(r.claims[0].stage != null);
  assert.deepEqual(r.events, ['api', 'image']);
  assert.equal(r.releases.length, 1);
  assert.equal(r.stage, 'over');
});

test('busy check off never schedules a forced release', async () => {
  const r = await run({ stage: 'ing' });
  assert.equal(r.timers.length, 0);
  assert.equal(r.channel.stage, 'ing');
});
test('busy check schedules a 60 second release only on contention', async () => {
  const r = await run({ busy: true, stage: 'ing' });
  assert.equal(r.timers[0].ms, 60000);
  assert.equal(r.channel.stage, 'ing');
  await r.timers[0].fn();
  assert.equal(r.channel.stage, 'over');
  assert.equal(r.balance, 10);
  assert.equal((await run({ busy: true })).timers.length, 0);
});
test('an older timer cannot release a replacement job', async () => {
  const r = await run({ busy: true, stage: 'ing' });
  r.channel.busyToken = 'replacement';
  await r.timers[0].fn();
  assert.equal(r.channel.stage, 'ing');
});
