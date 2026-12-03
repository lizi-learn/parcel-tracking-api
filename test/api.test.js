import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { createApi } from '../src/http.js';
import { createProvider } from '../src/providers.js';

const trackingNumber = 'DEMO123456';

async function serve(t, track, token) {
  const server = createApi({ track, token }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  return `http://127.0.0.1:${server.address().port}`;
}

function post(origin, body, headers = {}) {
  return fetch(`${origin}/v1/track`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

function webProvider(data) {
  return createProvider({
    name: 'kdniao-web',
    timeoutMs: 1000,
    webLookup: async (number) => {
      assert.equal(number, trackingNumber);
      return { status: 200, data: { code: 200, data } };
    },
  });
}

test('网页查询返回最新事件和签收状态', async (t) => {
  const provider = webProvider({
    traces: [
      { acceptTime: '2026-01-01 09:00:00', acceptStation: '已揽收', action: '1' },
      {
        acceptTime: '2026-01-01 14:00:00',
        acceptStation: '已由物业代收',
        action: 311,
        location: '示例市',
      },
    ],
    specialShipper: 0,
  });
  const origin = await serve(t, provider);
  const response = await post(origin, { trackingNumber: ' demo123456 ' });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const result = await response.json();
  assert.equal(result.status, 'delivered');
  assert.equal(result.statusCode, '311');
  assert.equal(result.carrierCode, null);
  assert.equal(result.latest.description, '已由物业代收');
  assert.deepEqual(result.traces.map(({ code }) => code), ['311', '1']);
});

test('网页查询区分无轨迹和需要验证', async (t) => {
  const none = webProvider({ traces: [], specialShipper: 0 });
  const required = webProvider({ traces: [], specialShipper: 1 });
  const challenge = webProvider({
    traces: [{ acceptTime: '2026-01-01 14:00:00 ' }],
  });
  const result = await none({ trackingNumber });
  assert.equal(result.status, 'no_tracking');
  assert.equal(result.latest, null);
  assert.deepEqual(result.traces, []);
  await assert.rejects(required({ trackingNumber }), { code: 'VERIFICATION_REQUIRED' });
  const response = await post(await serve(t, challenge), { trackingNumber });
  assert.equal(response.status, 422);
  assert.equal((await response.json()).error.code, 'VERIFICATION_REQUIRED');
});

test('网页验证时只回退到该运单上一次成功的完整轨迹', async (t) => {
  let calls = 0;
  const track = createProvider({
    name: 'kdniao-web',
    timeoutMs: 1000,
    webLookup: async () => ({
      status: 200,
      data: {
        code: 200,
        data: ++calls === 1
          ? { traces: [{ acceptTime: '2026-01-01 14:00:00', acceptStation: '已签收', action: '3' }] }
          : { traces: [{ acceptTime: '2026-01-01 15:00:00 ', acceptStation: '验证前的内容' }] },
      },
    }),
  });
  const origin = await serve(t, track);
  const first = await post(origin, { trackingNumber });
  assert.equal(first.status, 200);
  const live = await first.json();
  assert.equal(live.freshness, 'live');
  const second = await post(origin, { trackingNumber });
  assert.equal(second.status, 200);
  const cached = await second.json();
  assert.equal(cached.freshness, 'cached');
  assert.equal(cached.checkedAt, live.checkedAt);
  assert.deepEqual(cached.traces, live.traces);
  assert.equal(cached.refreshError.code, 'VERIFICATION_REQUIRED');
  assert.match(cached.refreshError.details.verificationUrl, /deliverNumber=DEMO123456$/);
  const other = await post(origin, { trackingNumber: 'DEMO000002' });
  assert.equal(other.status, 422);
  const rejected = await other.json();
  assert.match(rejected.error.details.verificationUrl, /deliverNumber=DEMO000002$/);
  assert.equal('traces' in rejected, false);
});

test('快递鸟要求验证时，从快递100返回实时完整轨迹', async (t) => {
  const track = createProvider({
    name: 'kdniao-web',
    timeoutMs: 1000,
    useKuaidi100Fallback: true,
    webLookup: async () => ({
      status: 200, data: { code: 200, data: { traces: [{ acceptTime: '2026-01-01 09:00:00 ' }] } },
    }),
    fetchImpl: async (url) => {
      assert.equal(url.origin, 'https://api.kuaidi100.com');
      assert.equal(url.pathname, '/stdio/queryTrace');
      assert.equal(url.searchParams.get('key'), 'null');
      assert.equal(url.searchParams.get('kuaidiNum'), trackingNumber);
      return new Response([
        '- **快递公司**： EMS',
        '- **快递单号**： DEMO123456',
        '- **物流状态**： 代签',
        '|时间|状态|详情|',
        '|--|--|--|',
        '|2026-01-01 09:00:00|揽收|已揽收|',
        '|2026-01-01 14:00:00|代签|物业代收|',
      ].join('\n'));
    },
  });
  const response = await post(await serve(t, track), { trackingNumber });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.provider, 'kuaidi100');
  assert.equal(result.freshness, 'live');
  assert.equal(result.status, 'delivered');
  assert.equal(result.latest.description, '物业代收');
  assert.equal(result.traces.length, 2);
});

test('备用渠道缺少轨迹时保留原查询错误', async () => {
  const track = createProvider({
    name: 'kdniao-web',
    timeoutMs: 1000,
    useKuaidi100Fallback: true,
    webLookup: async () => ({
      status: 200, data: { code: 200, data: { traces: [], specialShipper: 1 } },
    }),
    fetchImpl: async () => new Response('BusinessException|无匹配快递公司'),
  });
  await assert.rejects(track({ trackingNumber }), { status: 422, code: 'VERIFICATION_REQUIRED' });
});

test('同一运单的并发查件共用一次网页请求', async () => {
  let calls = 0;
  const { promise, resolve } = Promise.withResolvers();
  const track = createProvider({
    name: 'kdniao-web',
    timeoutMs: 1000,
    cacheTtlMs: 0,
    webLookup: async () => {
      calls++;
      return promise;
    },
  });
  const results = Promise.all([track({ trackingNumber }), track({ trackingNumber })]);
  resolve({ status: 200, data: { code: 200, data: { traces: [] } } });
  const [first, second] = await results;
  assert.equal(calls, 1);
  assert.equal(first, second);
  await track({ trackingNumber });
  assert.equal(calls, 2);
});

test('官方接口使用 8002 签名并转发承运商核验字段', async () => {
  const track = createProvider({
    name: 'kdniao',
    merchantId: 'test-merchant',
    apiKey: 'test-key',
    timeoutMs: 1000,
    fetchImpl: async (url, options) => {
      assert.match(url, /^https:\/\/api\.kdniao\.com\//);
      const form = new URLSearchParams(options.body.toString());
      assert.equal(form.get('EBusinessID'), 'test-merchant');
      assert.equal(form.get('RequestType'), '8002');
      assert.equal(form.get('DataSign'), 'MWUwYTgxOGZmZmNmZjAzZGUzZTFhY2I1NDQ2ZTdhYWE=');
      assert.deepEqual(JSON.parse(form.get('RequestData')), {
        LogisticCode: trackingNumber, ShipperCode: 'SF', CustomerName: '0123',
      });
      return Response.json({
        Success: true,
        LogisticCode: trackingNumber,
        ShipperCode: 'SF',
        State: '2',
        StateEx: '202',
        Traces: [{ AcceptTime: '2026-01-01 14:00:00', AcceptStation: '派送中' }],
      });
    },
  });
  const result = await track({ trackingNumber, carrierCode: 'SF', customerName: '0123' });
  assert.equal(result.status, 'out_for_delivery');
  assert.equal(result.carrierCode, 'SF');
});

test('需要 token 时拒绝未授权请求并保留字符串输入规则', async (t) => {
  const origin = await serve(t, async () => assert.fail('不应调用上游'), 'test-token');
  assert.equal((await fetch(`${origin}/healthz`)).status, 200);
  assert.equal((await post(origin, { trackingNumber })).status, 401);
  const authorized = { authorization: 'Bearer test-token' };
  assert.equal((await post(origin, { trackingNumber: 123456 }, authorized)).status, 400);
  const response = await post(origin, { trackingNumber: 'Z'.repeat(4096) }, authorized);
  assert.equal(response.status, 413);
});

test('网页响应不合法或上游不可用时返回错误', async () => {
  const invalid = webProvider({ traces: [{ acceptTime: 42 }] });
  await assert.rejects(invalid({ trackingNumber }), { code: 'UPSTREAM_BAD_RESPONSE' });
  const limited = createProvider({
    name: 'kdniao-web', timeoutMs: 1000,
    webLookup: async () => ({ status: 429 }),
  });
  await assert.rejects(limited({ trackingNumber }), { code: 'UPSTREAM_RATE_LIMITED' });
});
