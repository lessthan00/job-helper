'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  resolveCity,
  buildJobListUrl,
  buildJobDetailUrl,
  classifyListPayload,
  mapJobListItem,
  isLikelyHtml,
  parseSalaryRange,
  salaryMatchesFilter,
} = require('../src/boss_api');

test('resolveCity：中文城市名与 9 位城市码', () => {
  assert.deepEqual(resolveCity('上海'), { name: '上海', code: '101020100', source: 'table' });
  assert.deepEqual(resolveCity('上海市'), { name: '上海', code: '101020100', source: 'table' });
  assert.equal(resolveCity('101020100').code, '101020100');
  assert.throws(() => resolveCity(''), /城市为必填项/);
  assert.throws(() => resolveCity('不存在的城市'), /未找到城市/);
});

test('buildJobListUrl：只生成同源相对路径，转义关键词', () => {
  const url = buildJobListUrl({
    keyword: 'Python 后端',
    cityCode: '101020100',
    page: 2,
    pageSize: 30,
  });
  assert.match(url, /^\/wapi\/zpgeek\/search\/joblist\.json\?/);
  assert.match(url, /query=Python\+%E5%90%8E%E7%AB%AF/);
  assert.match(url, /city=101020100/);
  assert.match(url, /page=2/);
  assert.match(url, /pageSize=30/);
  assert.match(url, /scene=1/);
});

test('buildJobListUrl：拒绝缺失/非法城市码', () => {
  assert.throws(() => buildJobListUrl({ cityCode: '' }), /城市码不合法/);
  assert.throws(() => buildJobListUrl({ cityCode: '123' }), /城市码不合法/);
});

test('buildJobDetailUrl：securityId 优先，缺省回退 encryptJobId', () => {
  const withSecurity = buildJobDetailUrl({ securityId: 'sec/1', encryptJobId: 'job-1' });
  assert.match(withSecurity, /^\/wapi\/zpgeek\/job\/detail\.json\?/);
  assert.match(withSecurity, /securityId=sec%2F1/);
  const withJobId = buildJobDetailUrl({ securityId: '', encryptJobId: 'job-1' });
  assert.match(withJobId, /encryptJobId=job-1/);
  assert.throws(() => buildJobDetailUrl({}), /缺少 securityId/);
});

test('classifyListPayload：code=0 + jobList = success', () => {
  const result = classifyListPayload({
    code: 0,
    message: 'Success',
    zpData: {
      hasMore: true,
      jobList: [
        {
          encryptJobId: 'abc123',
          securityId: 'sec-1',
          jobName: 'Python 后端',
          brandName: '示例科技',
          salaryDesc: '25-40K·14薪',
          cityName: '上海',
          jobExperience: '3-5年',
          jobDegree: '本科',
          welfareList: ['五险一金'],
        },
      ],
    },
  });
  assert.equal(result.kind, 'success');
  assert.equal(result.code, 0);
  assert.equal(result.hasMore, true);
  assert.equal(result.jobs.length, 1);
  assert.equal(result.jobs[0].job_id, 'abc123');
  assert.equal(result.jobs[0].source_url, 'https://www.zhipin.com/job_detail/abc123.html');
});

test('classifyListPayload：code=37 必须判为登录态失效', () => {
  const result = classifyListPayload({
    code: 37,
    message: '您的环境存在异常.',
    zpData: { seed: 'x', ts: 1 },
  });
  assert.equal(result.kind, 'login_required');
  assert.equal(result.code, 37);
  assert.equal(result.reason, 'code_37');
  assert.equal(result.jobs.length, 0);
});

test('classifyListPayload：code=31/35 / 风控文案', () => {
  assert.equal(
    classifyListPayload({ code: 31, message: '访问频繁', zpData: {} }).kind,
    'risk_control',
  );
  assert.equal(
    classifyListPayload({ code: 35, message: '您的IP地址存在异常行为.', zpData: {} }).kind,
    'risk_control',
  );
  assert.equal(
    classifyListPayload({ code: 999, message: '请完成安全校验', zpData: {} }).kind,
    'risk_control',
  );
});

test('classifyListPayload：未知错误与非对象响应', () => {
  assert.equal(classifyListPayload({ code: 500, message: 'boom' }).kind, 'api_error');
  assert.equal(classifyListPayload('not json').kind, 'invalid_response');
  assert.equal(classifyListPayload(null).kind, 'invalid_response');
});

test('mapJobListItem：缺少 job id 时丢弃', () => {
  assert.equal(mapJobListItem({ jobName: 'x' }), null);
  assert.equal(mapJobListItem(null), null);
});

test('isLikelyHtml：识别登录/验证页', () => {
  assert.equal(isLikelyHtml('<!doctype html><html></html>'), true);
  assert.equal(isLikelyHtml('  <html><body>验证</body></html>'), true);
  assert.equal(isLikelyHtml('{"code":0}'), false);
});

test('parseSalaryRange：K/万/元/天/面议', () => {
  assert.deepEqual(
    { minK: parseSalaryRange('25-40K·14薪').minK, maxK: parseSalaryRange('25-40K·14薪').maxK },
    { minK: 25, maxK: 40 },
  );
  assert.deepEqual(
    { minK: parseSalaryRange('15K-20K').minK, maxK: parseSalaryRange('15K-20K').maxK },
    { minK: 15, maxK: 20 },
  );
  const yearly = parseSalaryRange('20-30万/年');
  assert.equal(yearly.minK, 16.7);
  assert.equal(yearly.maxK, 25);
  const daily = parseSalaryRange('1000-2000元/天');
  assert.equal(daily.minK, 21.8);
  assert.equal(daily.maxK, 43.5);
  assert.equal(parseSalaryRange('面议'), null);
});

test('salaryMatchesFilter：区间重叠判断', () => {
  assert.equal(salaryMatchesFilter('25-40K·14薪', '20-30'), true);
  assert.equal(salaryMatchesFilter('25-40K·14薪', '30-50'), true);
  assert.equal(salaryMatchesFilter('15-20K', '30-50'), false);
  assert.equal(salaryMatchesFilter('面议', '30-50'), false);
  assert.equal(salaryMatchesFilter('25-40K', ''), true);
});
