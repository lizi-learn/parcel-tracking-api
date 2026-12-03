import { ApiError } from './errors.js';

const traceUrl = 'https://api.kuaidi100.com/stdio/queryTrace';

const statusNames = new Map([
  ['揽收', 'picked_up'],
  ['已揽收', 'picked_up'],
  ['在途', 'in_transit'],
  ['运输中', 'in_transit'],
  ['干线', 'in_transit'],
  ['派件', 'out_for_delivery'],
  ['派件中', 'out_for_delivery'],
  ['派送中', 'out_for_delivery'],
  ['待取件', 'available_for_pickup'],
  ['代签', 'delivered'],
  ['签收', 'delivered'],
  ['已签收', 'delivered'],
  ['已代收', 'delivered'],
  ['拒收', 'returning'],
  ['退回', 'returned'],
  ['异常', 'exception'],
  ['疑难', 'exception'],
]);

function badResponse() {
  return new ApiError(502, 'UPSTREAM_BAD_RESPONSE', '快递100返回了无法解析的响应');
}

function rateLimited() {
  return new ApiError(503, 'UPSTREAM_RATE_LIMITED', '快递100查询额度已用完或暂时限流');
}

function readField(text, label) {
  return text.match(new RegExp(`\\*\\*${label}\\*\\*\\s*[：:]\\s*([^\\r\\n]+)`))?.[1].trim() ?? null;
}

function parseTrace(line) {
  const fields = /^\s*\|\s*(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(?::\d{2})?)\s*\|\s*([^|]+?)\s*\|\s*(.+?)\s*\|\s*$/.exec(line);
  if (!fields) {
    throw badResponse();
  }
  return { time: fields[1], code: fields[2].trim(), description: fields[3].trim(), location: null };
}

function parseResult(text, trackingNumber) {
  const carrierName = readField(text, '快递公司');
  const statusCode = readField(text, '物流状态');
  const returnedNumber = readField(text, '快递单号');
  const traces = text.split(/\r?\n/).filter((line) => /^\s*\|\s*\d/.test(line))
    .map(parseTrace).sort((a, b) => b.time.localeCompare(a.time));

  if (returnedNumber && returnedNumber.toUpperCase() !== trackingNumber) {
    throw badResponse();
  }
  if (traces.length === 0 && /无匹配快递公司|暂无(?:物流|轨迹)|查无结果|未查到.*物流/.test(text)) {
    return {
      trackingNumber, carrierCode: null, carrierName, provider: 'kuaidi100',
      freshness: 'live', checkedAt: new Date().toISOString(),
      status: 'no_tracking', statusCode: null, latest: null, traces,
    };
  }
  if (!returnedNumber || !carrierName || traces.length === 0) {
    throw badResponse();
  }
  const latest = traces[0];
  return {
    trackingNumber,
    carrierCode: /^[A-Z][A-Z0-9]{1,15}$/i.test(carrierName) ? carrierName : null,
    carrierName,
    provider: 'kuaidi100',
    freshness: 'live',
    checkedAt: new Date().toISOString(),
    status: statusNames.get(statusCode) ?? statusNames.get(latest.code) ?? 'unknown',
    statusCode: statusCode ?? latest.code,
    latest,
    traces,
  };
}

export function createKuaidi100Provider({ fetchImpl, apiKey, timeoutMs }) {
  return async ({ trackingNumber, carrierCode, customerName }) => {
    if (carrierCode || customerName) {
      throw new ApiError(400, 'UNSUPPORTED_PARAMETER', '快递100模式仅接受 trackingNumber');
    }
    const url = new URL(traceUrl);
    url.search = new URLSearchParams({ key: apiKey || 'null', kuaidiNum: trackingNumber });
    const signal = AbortSignal.timeout(timeoutMs);
    let text;
    try {
      const response = await fetchImpl(url, { redirect: 'error', signal });
      if (response.status === 429) {
        throw rateLimited();
      }
      if (!response.ok) {
        throw new ApiError(502, 'UPSTREAM_UNAVAILABLE', '快递100暂时无法处理查询');
      }
      text = await response.text();
    } catch (error) {
      if (error instanceof ApiError) {
        throw error;
      }
      if (signal.aborted) {
        throw new ApiError(504, 'UPSTREAM_TIMEOUT', '快递100查询超时');
      }
      throw new ApiError(502, 'UPSTREAM_UNAVAILABLE', '无法连接快递100');
    }
    if (/免费调用额度已耗尽|今日免费.*已耗尽|额度不足/.test(text)) {
      throw rateLimited();
    }
    return parseResult(text, trackingNumber);
  };
}
