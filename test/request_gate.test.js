'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { RequestGate } = require('../src/request_gate');

function makeGate(overrides = {}) {
  return new RequestGate({
    config: {
      rateLimit: {
        gateListGapMs: [5, 5],
        gateDetailGapMs: [5, 5],
        gateCheckGapMs: [5, 5],
        gateOtherGapMs: [5, 5],
        gateGlobalGapMs: 0,
        hourlyRequestBudget: 100,
        hourlyListBudget: 100,
        hourlyDetailBudget: 100,
        hourlyCheckBudget: 100,
        dailyRequestBudget: 1000,
        riskCooldownBaseMs: 60000,
        riskCooldownMaxMs: 600000,
        ...overrides,
      },
    },
    logger: { info() {}, warn() {} },
  });
}

test('RequestGate：并发调用被串行化', async () => {
  const gate = makeGate();
  let active = 0;
  let maxActive = 0;
  const task = () =>
    gate.run('list', async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 25));
      active -= 1;
      return { text: '{"code":0}' };
    });
  await Promise.all([task(), task(), task()]);
  assert.equal(maxActive, 1);
  assert.equal(gate.snapshot().hour.total, 3);
});

test('RequestGate：code=37 后进入冷却并拒绝后续请求', async () => {
  const gate = makeGate();
  const first = await gate.run('list', async () => ({ text: '{"code":37,"message":"异常"}' }));
  assert.equal(JSON.parse(first.text).code, 37);
  const snap = gate.snapshot();
  assert.equal(snap.blocked, true);
  assert.equal(snap.block.code, 37);

  await assert.rejects(
    () => gate.run('detail', async () => ({ text: '{"code":0}' })),
    (error) => error.code === 'RATE_BLOCKED',
  );
  // 冷却期内没有真正发出请求
  assert.equal(gate.snapshot().stats.detail, 0);
});

test('RequestGate：冷却结束后成功请求会自动解除冷却', async () => {
  let now = 1000000;
  const gate = makeGate();
  gate.now = () => now;
  gate.random = () => 0;
  await gate.run('list', async () => ({ text: '{"code":37}' }));
  assert.equal(gate.blocked, true);
  now += 61000; // 冷却 60s 结束
  assert.equal(gate.blocked, false);
  await gate.run('list', async () => ({ text: '{"code":0}' }));
  assert.equal(gate.snapshot().block, null);
});

test('RequestGate：小时预算用尽后拒绝请求', async () => {
  const gate = makeGate({ hourlyListBudget: 2, hourlyRequestBudget: 100 });
  await gate.run('list', async () => ({ text: '{"code":0}' }));
  await gate.run('list', async () => ({ text: '{"code":0}' }));
  await assert.rejects(
    () => gate.run('list', async () => ({ text: '{"code":0}' })),
    (error) => error.code === 'RATE_BUDGET',
  );
});

test('RequestGate：冷却未到期时 clearBlock 不会提前解除', async () => {
  const gate = makeGate();
  await gate.run('list', async () => ({ text: '{"code":37}' }));
  assert.equal(gate.blocked, true);
  assert.equal(gate.clearBlock(), false);
  assert.equal(gate.blocked, true);
  assert.equal(gate.clearBlock({ force: true, resetRisk: true }), true);
  assert.equal(gate.blocked, false);
});

test('RequestGate：重启后能从持久化冷却状态恢复', async () => {
  const gate = makeGate();
  const until = Date.now() + 10 * 60 * 1000;
  const restored = new RequestGate({
    config: { rateLimit: { gateListGapMs: [1, 1], gateGlobalGapMs: 0 } },
    logger: { info() {}, warn() {} },
    initialBlock: { code: 37, reason: 'login_required', message: '冷却中', until, level: 1 },
  });
  assert.equal(restored.blocked, true);
  await assert.rejects(
    () => restored.run('list', async () => ({ text: '{"code":0}' })),
    (error) => error.code === 'RATE_BLOCKED',
  );
  assert.equal(gate.blocked, false);
});

test('RequestGate：手动解除冷却后可以继续', async () => {
  const gate = makeGate();
  await gate.run('list', async () => ({ text: '{"code":35}' }));
  assert.equal(gate.blocked, true);
  gate.clearBlock({ resetRisk: true, force: true });
  const result = await gate.run('check', async () => ({ text: '{"code":0}' }));
  assert.equal(JSON.parse(result.text).code, 0);
});
