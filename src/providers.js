import { createHash } from 'node:crypto';
import { ApiError } from './errors.js';
import { createKuaidi100Provider } from './kuaidi100.js';
import { lookupWebsite } from './web-client.js';

const officialUrl = 'https://api.kdniao.com/Ebusiness/EbusinessOrderHandle.aspx';
const maxCachedParcels = 128;
const defaultCacheTtlMs = 15 * 60 * 1000;

const statuses = new Map([
  ['0', 'no_tracking'],
  ['1', 'picked_up'],
  ['2', 'in_transit'],
  ['201', 'in_transit'],
  ['202', 'out_for_delivery'],
  ['211', 'available_for_pickup'],
  ['3', 'delivered'],
  ['301', 'delivered'],
  ['302', 'delivered'],
  ['304', 'delivered'],
  ['311', 'delivered'],
  ['4', 'exception'],
  ['401', 'exception'],
  ['402', 'exception'],
  ['403', 'exception'],
  ['404', 'returning'],
  ['405', 'exception'],
  ['406', 'returned'],
  ['407', 'returning'],
  ['412', 'exception'],
]);

function badResponse() {
  return new ApiError(502, 'UPSTREAM_BAD_RESPONSE', '快递鸟返回了无法解析的响应');
}

function parseCode(value) {
  return typeof value === 'number' || typeof value === 'string'
    ? String(value).trim() || null
    : null;
}

function normalizeTrace(trace, fields) {
  const time = trace?.[fields.time];
  const description = trace?.[fields.description];
  if (typeof time !== 'string' || !time.trim() ||
      typeof description !== 'string' || !description.trim()) {
    throw badResponse();
  }
  return {
    time: time.trim(),
    description: description.trim(),
    location: String(trace[fields.location] ?? '').trim() || null,
    code: parseCode(trace[fields.code]),
  };
}

function result(provider, trackingNumber, carrierCode, traces, stateEx = null, state = null) {
  // Both providers document or return the same year-first timestamp format.
  traces.sort((a, b) => b.time.localeCompare(a.time));
  const latest = traces[0] ?? null;
  const statusCode = parseCode(stateEx) ?? latest?.code ?? parseCode(state);
  const status = statuses.get(statusCode) ?? statuses.get(parseCode(state));
  return {
    trackingNumber,
    carrierCode,
    provider,
    freshness: 'live',
    checkedAt: new Date().toISOString(),
    status: status ?? (latest ? 'unknown' : 'no_tracking'),
    statusCode,
    latest,
    traces,
  };
}

async function fetchJson(fetchImpl, url, options, timeoutMs) {
  const signal = AbortSignal.timeout(timeoutMs);
  let response;
  try {
    response = await fetchImpl(url, { ...options, redirect: 'error', signal });
  } catch {
    if (signal.aborted) {
      throw new ApiError(504, 'UPSTREAM_TIMEOUT', '快递鸟查询超时');
    }
    throw new ApiError(502, 'UPSTREAM_UNAVAILABLE', '无法连接快递鸟');
  }
  checkStatus(response.status);
  try {
    return await response.json();
  } catch {
    if (signal.aborted) {
      throw new ApiError(504, 'UPSTREAM_TIMEOUT', '快递鸟响应读取超时');
    }
    throw badResponse();
  }
}

function checkStatus(status) {
  if (status === 429) {
    throw new ApiError(503, 'UPSTREAM_RATE_LIMITED', '快递鸟暂时限制了查询频率');
  }
  if (!Number.isInteger(status) || status < 200 || status >= 300) {
    throw new ApiError(502, 'UPSTREAM_UNAVAILABLE', '快递鸟暂时无法处理查询');
  }
}

function createOfficialProvider({ merchantId, apiKey, timeoutMs, fetchImpl }) {
  return async ({ trackingNumber, carrierCode, customerName }) => {
    const requestData = JSON.stringify({
      LogisticCode: trackingNumber,
      ...(carrierCode && { ShipperCode: carrierCode }),
      ...(customerName && { CustomerName: customerName }),
    });
    const hash = createHash('md5').update(requestData + apiKey, 'utf8').digest('hex');
    const body = new URLSearchParams({
      EBusinessID: merchantId,
      RequestType: '8002',
      RequestData: requestData,
      DataSign: Buffer.from(hash, 'ascii').toString('base64'),
      DataType: '2',
    });
    const data = await fetchJson(fetchImpl, officialUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded;charset=utf-8' },
      body,
    }, timeoutMs);

    if (data?.Success === false) {
      throw new ApiError(502, 'UPSTREAM_REJECTED', '快递鸟拒绝了查询，请检查接口权限和查询参数');
    }
    if (data?.Success !== true || !Array.isArray(data.Traces) ||
        (data.LogisticCode && data.LogisticCode !== trackingNumber)) {
      throw badResponse();
    }
    const traces = data.Traces.map((trace) => normalizeTrace(trace, {
      time: 'AcceptTime', description: 'AcceptStation', location: 'Location', code: 'Action',
    }));
    return result('kdniao', trackingNumber, data.ShipperCode || carrierCode || null,
      traces, data.StateEx, data.State);
  };
}

async function queryWebsite(webLookup, trackingNumber) {
  const { status, data } = await webLookup(trackingNumber);
  checkStatus(status);
  if (data?.code !== 200 || !data.data) {
    throw new ApiError(502, 'UPSTREAM_REJECTED', '快递鸟网页查询暂不可用');
  }
  const { traces, specialShipper, shipperCode } = data.data;
  const lastTime = Array.isArray(traces) ? traces.at(-1)?.acceptTime : null;
  if (Number(specialShipper) === 1 || (typeof lastTime === 'string' && lastTime.endsWith(' '))) {
    const url = new URL('https://www.kdniao.com/');
    url.searchParams.set('deliverNumber', trackingNumber);
    throw new ApiError(422, 'VERIFICATION_REQUIRED', '此运单需要在快递鸟网页或小程序完成验证', {
      verificationUrl: url.href,
    });
  }
  if (!Array.isArray(traces)) {
    throw badResponse();
  }
  const events = traces.filter((trace) => trace?.location !== '快递鸟')
    .map((trace) => normalizeTrace(trace, {
      time: 'acceptTime', description: 'acceptStation', location: 'location', code: 'action',
    }));
  return result('kdniao-web', trackingNumber, shipperCode || null, events);
}

function createWebProvider(webLookup, cacheTtlMs, fallback) {
  const cache = new Map();
  const inFlight = new Map();

  function forget(trackingNumber) {
    clearTimeout(cache.get(trackingNumber)?.timer);
    cache.delete(trackingNumber);
  }

  async function queryWithFallback(trackingNumber) {
    try {
      return await queryWebsite(webLookup, trackingNumber);
    } catch (error) {
      if (!fallback || !canRecover(error)) {
        throw error;
      }
      try {
        const other = await fallback({ trackingNumber });
        if (other.traces.length > 0) {
          return other;
        }
      } catch (fallbackError) {
        if (!(fallbackError instanceof ApiError)) {
          throw fallbackError;
        }
      }
      throw error;
    }
  }

  function canRecover(error) {
    return error instanceof ApiError && [422, 502, 503, 504].includes(error.status);
  }

  async function refresh(trackingNumber) {
    try {
      const live = await queryWithFallback(trackingNumber);
      if (cacheTtlMs > 0 && live.traces.length > 0) {
        forget(trackingNumber);
        if (cache.size >= maxCachedParcels) {
          forget(cache.keys().next().value);
        }
        const timer = setTimeout(() => cache.delete(trackingNumber), cacheTtlMs);
        timer.unref();
        cache.set(trackingNumber, { result: live, timer });
      }
      return live;
    } catch (error) {
      const previous = cache.get(trackingNumber)?.result;
      if (canRecover(error) && previous) {
        return {
          ...previous,
          freshness: 'cached',
          refreshError: { code: error.code, details: error.details },
        };
      }
      throw error;
    }
  }

  return async ({ trackingNumber, carrierCode, customerName }) => {
    if (carrierCode || customerName) {
      throw new ApiError(400, 'UNSUPPORTED_PARAMETER', '网页模式仅接受 trackingNumber');
    }
    if (!inFlight.has(trackingNumber)) {
      const pending = refresh(trackingNumber).finally(() => inFlight.delete(trackingNumber));
      inFlight.set(trackingNumber, pending);
    }
    return inFlight.get(trackingNumber);
  };
}

export function createProvider({
  name,
  merchantId,
  apiKey,
  timeoutMs,
  pythonBin,
  cacheTtlMs = defaultCacheTtlMs,
  useKuaidi100Fallback = false,
  kuaidi100Key,
  fetchImpl = fetch,
  webLookup = (trackingNumber) => lookupWebsite(trackingNumber, timeoutMs, pythonBin),
}) {
  const kuaidi100 = createKuaidi100Provider({ fetchImpl, timeoutMs, apiKey: kuaidi100Key });
  if (name === 'kuaidi100') {
    return kuaidi100;
  }
  if (name === 'kdniao-web') {
    return createWebProvider(webLookup, cacheTtlMs, useKuaidi100Fallback ? kuaidi100 : null);
  }
  if (name !== 'kdniao') {
    throw new Error('TRACKING_PROVIDER 必须为 kdniao-web、kdniao 或 kuaidi100');
  }
  if (!merchantId || !apiKey) {
    throw new Error('kdniao 模式需要 KDNIAO_EBUSINESS_ID 和 KDNIAO_API_KEY');
  }
  return createOfficialProvider({ merchantId, apiKey, timeoutMs, fetchImpl });
}
