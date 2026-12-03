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
    fetchImpl: async (url, options) => {
      assert.match(url, /\/website\/waybill\/track\/query$/);
      assert.equal(JSON.parse(options.body).waybillCode, trackingNumber);
      return Response.json({ code: 200, data });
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
    fetchImpl: async () => new Response(null, { status: 429 }),
  });
  await assert.rejects(limited({ trackingNumber }), { code: 'UPSTREAM_RATE_LIMITED' });
});
