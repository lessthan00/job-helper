'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { extractJobDetail, normalizeDetailText } = require('../src/detail_parser');

test('normalizeDetailText：HTML 转纯文本', () => {
  const text = normalizeDetailText('<p>岗位职责：</p><p>负责服务开发<br>要求：熟悉 Node.js</p><ul><li>五险一金</li></ul>');
  assert.match(text, /岗位职责：/);
  assert.match(text, /负责服务开发\n要求：熟悉 Node\.js/);
  assert.match(text, /· 五险一金/);
});

test('extractJobDetail：新版 zpData 字段', () => {
  const detail = extractJobDetail({
    code: 0,
    zpData: {
      jobInfo: {
        jobName: 'Python 后端',
        cityName: '上海',
        salaryDesc: '25-40K',
        experienceName: '3-5年',
        degreeName: '本科',
        welfareList: ['五险一金', '年终奖'],
      },
      brandComInfo: {
        brandName: '示例科技',
        scaleName: '100-499人',
      },
      bossInfo: {
        name: '王女士',
        title: 'HRBP',
        activeTimeDesc: '今日活跃',
      },
      jobDetail: '<p>负责 Python 服务。</p><p>要求 3 年经验。</p>',
    },
  });
  assert.ok(detail);
  assert.equal(detail.description, '负责 Python 服务。\n要求 3 年经验。');
  assert.deepEqual(detail.welfare, ['五险一金', '年终奖']);
  assert.equal(detail.company_size, '100-499人');
  assert.equal(detail.boss_name, '王女士');
  assert.equal(detail.boss_title, 'HRBP');
  assert.equal(detail.boss_active, '今日活跃');
  assert.equal(detail.job_name, 'Python 后端');
});

test('extractJobDetail：没有 JD 返回 null', () => {
  assert.equal(extractJobDetail({ code: 0, zpData: { jobInfo: { jobName: 'x' } } }), null);
  assert.equal(extractJobDetail(null), null);
});
