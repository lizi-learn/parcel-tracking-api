import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { ApiError } from './errors.js';

const bodyLimit = 4096;
const requestFields = new Set(['trackingNumber', 'carrierCode', 'customerName']);

function sendJson(response, status, payload, headers) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...headers,
  });
  response.end(JSON.stringify(payload));
}

async function readJson(request) {
  const contentType = request.headers['content-type']?.split(';')[0].trim().toLowerCase();
  if (contentType !== 'application/json') {
    throw new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', '请求正文须为 application/json');
  }
  const tooLarge = () => new ApiError(413, 'BODY_TOO_LARGE', '请求正文超过 4 KiB');
  if (Number(request.headers['content-length']) > bodyLimit) {
    throw tooLarge();
  }

  const chunks = [];
  let byteLength = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    byteLength += chunk.length;
    if (byteLength > bodyLimit) {
      throw tooLarge();
    }
    chunks.push(chunk);
  }

  try {
    return JSON.parse(Buffer.concat(chunks, byteLength).toString('utf8'));
  } catch {
    throw new ApiError(400, 'INVALID_JSON', '请求正文不是有效的 JSON');
  }
}

function parseQuery(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).some((key) => !requestFields.has(key))) {
    throw new ApiError(400, 'INVALID_INPUT', '请求正文须为 JSON 对象，且只包含支持的字段');
  }
  const trackingNumber = typeof body.trackingNumber === 'string'
    ? body.trackingNumber.trim().toUpperCase()
    : '';
  if (!/^[A-Z0-9][A-Z0-9-]{3,63}$/.test(trackingNumber)) {
    throw new ApiError(400, 'INVALID_TRACKING_NUMBER', 'trackingNumber 须为 4 到 64 位运单号字符串');
  }
  const carrierCode = optionalField(body.carrierCode, 'carrierCode', /^[A-Za-z0-9]{1,16}$/);
  const customerName = optionalField(body.customerName, 'customerName', /^[A-Za-z0-9]{1,32}$/);
  return { trackingNumber, carrierCode: carrierCode?.toUpperCase(), customerName };
}

function optionalField(value, name, pattern) {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'string' || !pattern.test(value.trim())) {
    throw new ApiError(400, 'INVALID_INPUT', `${name} 必须为有效的字母或数字字符串`);
  }
  return value.trim();
}

function hasToken(header, expected) {
  if (!expected) {
    return true;
  }
  const match = typeof header === 'string' && /^Bearer (\S+)$/i.exec(header);
  if (!match) {
    return false;
  }
  const value = Buffer.from(match[1]);
  return value.length === expected.length && timingSafeEqual(value, expected);
}

export function createApi({ track, token }) {
  const expected = token ? Buffer.from(token) : null;
  return createServer({ requestTimeout: 15_000, headersTimeout: 10_000 },
    async (request, response) => {
      try {
        const path = request.url.split('?', 1)[0];
        if (path === '/healthz' && request.method === 'GET') {
          sendJson(response, 200, { ok: true });
          return;
        }
        if (path !== '/v1/track') {
          throw new ApiError(404, 'NOT_FOUND', '接口不存在');
        }
        if (request.method !== 'POST') {
          response.setHeader('allow', 'POST');
          throw new ApiError(405, 'METHOD_NOT_ALLOWED', '请使用 POST 请求');
        }
        if (!hasToken(request.headers.authorization, expected)) {
          response.setHeader('www-authenticate', 'Bearer');
          throw new ApiError(401, 'UNAUTHORIZED', '需要有效的 Bearer token');
        }
        const query = parseQuery(await readJson(request));
        sendJson(response, 200, await track(query));
      } catch (error) {
        request.resume();
        if (response.destroyed || response.writableEnded) {
          return;
        }
        if (error instanceof ApiError) {
          const headers = error.status === 413 ? { connection: 'close' } : undefined;
          sendJson(response, error.status, {
            error: { code: error.code, message: error.message, details: error.details },
          }, headers);
          return;
        }
        console.error('处理快递查询时出现内部错误');
        sendJson(response, 500, { error: { code: 'INTERNAL_ERROR', message: '服务处理失败' } });
      }
    });
}
