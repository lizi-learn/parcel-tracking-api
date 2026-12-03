import { createApi } from './http.js';
import { createProvider } from './providers.js';

const { env } = process;

function readNumber(name, fallback, min, max) {
  const value = Number(env[name] ?? fallback);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} 须为 ${min} 到 ${max} 的整数`);
  }
  return value;
}

function validateProxy() {
  if (!process.execArgv.includes('--use-env-proxy') && env.NODE_USE_ENV_PROXY !== '1') {
    throw new Error('请使用 npm run start:proxy 启动代理模式');
  }
  const value = env.https_proxy ?? env.HTTPS_PROXY;
  if (!value) {
    throw new Error('代理模式需要设置 HTTPS_PROXY');
  }
}

try {
  if (process.argv[2] === '--proxy') {
    validateProxy();
  }
  const host = env.HOST || '127.0.0.1';
  const port = readNumber('PORT', 3000, 1, 65535);
  const token = env.API_TOKEN?.trim();
  const name = env.TRACKING_PROVIDER || 'kdniao-web';
  if (!token && !['127.0.0.1', '::1', 'localhost'].includes(host)) {
    throw new Error('监听非本机地址时需要设置 API_TOKEN');
  }
  const track = createProvider({
    name,
    merchantId: env.KDNIAO_EBUSINESS_ID?.trim(),
    apiKey: env.KDNIAO_API_KEY?.trim(),
    pythonBin: env.KDNIAO_WEB_PYTHON || 'python3',
    useKuaidi100Fallback: env.KUAIDI100_FALLBACK !== 'false',
    kuaidi100Key: env.KUAIDI100_API_KEY?.trim(),
    timeoutMs: readNumber('UPSTREAM_TIMEOUT_MS', 10000, 100, 60000),
    cacheTtlMs: readNumber('WEB_CACHE_TTL_MS', 900000, 0, 3600000),
  });

  const server = createApi({ track, token });
  server.on('error', (error) => {
    console.error(`启动失败 ${error.code ?? ''}`.trim());
    process.exitCode = 1;
  });
  server.listen(port, host, () => {
    console.log(`快递查询 API 正在监听 ${host}:${port} · ${name}`);
  });
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
