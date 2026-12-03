import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ApiError } from './errors.js';

const script = fileURLToPath(new URL('./kdniao_web.py', import.meta.url));

export function lookupWebsite(trackingNumber, timeoutMs, pythonBin = 'python3') {
  return new Promise((resolve, reject) => {
    const child = execFile(pythonBin, [script, String(timeoutMs / 1000)], {
      timeout: timeoutMs,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
    }, (error, stdout) => {
      if (error?.code === 'ENOENT' || error?.code === 10) {
        reject(new ApiError(503, 'WEB_CLIENT_UNAVAILABLE', '网页模式需要 Python 和 requests 依赖'));
        return;
      }
      if (error?.killed || error?.code === 11) {
        reject(new ApiError(504, 'UPSTREAM_TIMEOUT', '快递鸟网页查询超时'));
        return;
      }
      if (error?.code === 12) {
        reject(new ApiError(502, 'UPSTREAM_UNAVAILABLE', '无法连接快递鸟'));
        return;
      }
      try {
        if (error) {
          throw error;
        }
        resolve(JSON.parse(stdout));
      } catch {
        reject(new ApiError(502, 'UPSTREAM_BAD_RESPONSE', '快递鸟返回了无法解析的响应'));
      }
    });

    // The worker may exit early, such as when its dependency is missing.
    child.stdin.on('error', () => {});
    child.stdin.end(trackingNumber);
  });
}
