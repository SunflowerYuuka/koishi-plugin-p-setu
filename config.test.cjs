const test = require('node:test');
const assert = require('node:assert/strict');
const { Config } = require('./lib');

test('Koishi schema exposes safe defaults and rejects unknown send modes', () => {
  const cfg = Config({});
  assert.equal(cfg.download.sendMode, 'base64');
  assert.equal(cfg.download.precheck, false);
  assert.equal(cfg.basic.mergeBalance, false);
  assert.equal(cfg.queue.checkDatabaseBusy, false);
  assert.throws(() => Config({ download: { sendMode: 'unknown' } }));
});

test('legacy flat fields survive defaults, explicit nested values win', () => {
  const old = { price: 750, adminUsers: ['123'], enableTags: false, retryCount: 0 };
  const cfg = Config(old);
  assert.equal(cfg.basic.price, 750);
  assert.equal(cfg.basic.enableTags, false);
  assert.deepEqual(cfg.access.adminUsers, ['123']);
  assert.equal(cfg.retry.retryCount, 0);
  assert.equal(Config({ ...old, basic: { price: 600 } }).basic.price, 600);
  assert.equal(old.basic, undefined);
});
