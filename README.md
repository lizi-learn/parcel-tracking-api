# 快递查询 API

一个可自托管的 JSON API。提交运单号，返回快递状态、最新节点和完整轨迹。API 服务使用 Node.js 22.9 或更新版本。默认网页模式还需要 Python 3.10 或更新版本及 Requests。

## 本地试用

```bash
git clone https://github.com/lizi-learn/parcel-tracking-api.git
cd parcel-tracking-api
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements-web.txt
KDNIAO_WEB_PYTHON=.venv/bin/python npm start
```

在另一个终端执行，把示例号换成自己的运单号。

```bash
curl -sS http://127.0.0.1:3000/v1/track \
  --json '{"trackingNumber":"DEMO123456"}'
```

网页模式使用同一个 Python 会话打开快递鸟的查件页，再提交运单号并读取轨迹。遇到验证或上游故障时，服务默认改用快递100官方查询接口。两条渠道都取不到实时轨迹时，返回可用的近期缓存。 [快递鸟公开查件](https://www.kdniao.com/)

## 使用快递100官方查询

设置 `TRACKING_PROVIDER=kuaidi100` 后直接使用快递100，只需要 Node.js。默认网页模式也用它作为备用渠道。快递100为这项接口提供有限的免费额度，有专属 Key 时可设置 `KUAIDI100_API_KEY`。 [快递100官方文档](https://api.kuaidi100.com/document/skills-product-docs)

## 接入快递鸟官方 API

```bash
cp .env.example .env
```

在 `.env` 设置 `TRACKING_PROVIDER=kdniao`，填入 `KDNIAO_EBUSINESS_ID` 和 `KDNIAO_API_KEY`，并确认商户已开通快递查询接口 8002。官方模式只需要 Node.js。填写后运行 `npm start`。官方模式支持商户指定快递公司编码和承运商要求的核验字段。 [快递鸟接口文档](https://www.kdniao.com/api-trackexpress)

| 配置项 | 默认值 | 用途 |
| --- | --- | --- |
| `TRACKING_PROVIDER` | `kdniao-web` | `kdniao-web` 为快递鸟网页模式，`kdniao` 为快递鸟官方模式，`kuaidi100` 为快递100官方模式 |
| `KUAIDI100_FALLBACK` | `true` | 网页模式的备用开关，设为 `false` 仅向快递鸟查询 |
| `KUAIDI100_API_KEY` | 空 | 快递100查询 Key，留空使用官方免费额度 |
| `KDNIAO_WEB_PYTHON` | `python3` | 网页模式使用的 Python 命令或路径 |
| `HOST` | `127.0.0.1` | 监听地址 |
| `PORT` | `3000` | 监听端口 |
| `API_TOKEN` | 空 | 设置后，查件请求须携带 `Authorization: Bearer <token>`。监听非本机地址时必填 |
| `UPSTREAM_TIMEOUT_MS` | `10000` | 上游请求超时，单位毫秒 |
| `WEB_CACHE_TTL_MS` | `900000` | 网页模式的内存缓存有效期，单位毫秒。设为 `0` 可关闭 |

## 通过出站代理查询

代理模式需要 Node.js 22.21+ 或 24.5+。将 `HTTPS_PROXY` 配在 `.env` 或进程环境中，然后运行 `npm run start:proxy`。快递鸟的 Python 请求和快递100的 Node.js 请求均使用该代理。 `NO_PROXY` 可配置直连的主机。 [Node.js 官方文档](https://nodejs.org/learn/http/enterprise-network-configuration)

可以在本机或自己的服务器上运行 Tinyproxy。在其配置文件中设置监听地址、端口及允许连接的客户端。本地测试可使用以下配置。 [Tinyproxy GitHub 仓库](https://github.com/tinyproxy/tinyproxy)

```text
Listen 127.0.0.1
Port 8080
Allow 127.0.0.1
ConnectPort 443
```

Tinyproxy 启动后运行 API。

```bash
HTTPS_PROXY=http://127.0.0.1:8080 NO_PROXY=localhost,127.0.0.1 npm run start:proxy
```

本机代理沿用本机的公网出口。部署到自己的代理服务器时，将 `HTTPS_PROXY` 指向该服务器上的代理地址。代理模式沿用各查询服务的验证和额度规则。

## 接口

- `GET /healthz` 返回 `{"ok":true}`，用于检查服务进程。
- `POST /v1/track` 接受 `application/json`。运单号须使用字符串，避免丢失前导零。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `trackingNumber` | 字符串，必填 | 4–64 位运单号，支持字母、数字和连字符 |
| `carrierCode` | 字符串，可选 | 快递鸟承运商编码，例如 `EMS`，仅官方模式支持 |
| `customerName` | 字符串，可选 | 承运商核验字段，例如顺丰的手机号后四位或京东商家编码，仅官方模式支持 |

下列返回值使用虚构运单。轨迹由新到旧排列，`time` 保留上游提供的时间格式。上游未提供承运商编码时，`carrierCode` 为 `null`。

```json
{
  "trackingNumber": "DEMO123456",
  "carrierCode": "EMS",
  "provider": "kdniao",
  "freshness": "live",
  "checkedAt": "2026-01-01T06:05:00.000Z",
  "status": "delivered",
  "statusCode": "304",
  "latest": {
    "time": "2026-01-01 14:00:00",
    "description": "快件已代收",
    "location": "示例市",
    "code": "304"
  },
  "traces": [
    {
      "time": "2026-01-01 14:00:00",
      "description": "快件已代收",
      "location": "示例市",
      "code": "304"
    }
  ]
}
```

`status` 可能为 `no_tracking`、`picked_up`、`in_transit`、`out_for_delivery`、`available_for_pickup`、`delivered`、`returning`、`returned`、`exception` 或 `unknown`。`statusCode` 保留上游状态码，节点的 `code` 保留上游事件码。

网页模式会合并同一运单的并发请求。快递100在备用查询成功时返回 `provider: "kuaidi100"` 和 `freshness: "live"`，并使用原始状态文字作为 `statusCode`。实时查询失败且进程内存在该运单的近期完整轨迹时，返回 HTTP 200 和 `freshness: "cached"`。原查询时间保存在 `checkedAt`，本次刷新的失败原因保存在 `refreshError`。遇到验证时，该字段还包含验证链接。这一响应中的轨迹是上一次查询所得。

查询成功但没有轨迹时返回 HTTP 200，`latest` 为 `null`，`traces` 为空数组。错误响应形如 `{"error":{"code":"INVALID_TRACKING_NUMBER","message":"…"}}`。

| HTTP 状态 | 含义 |
| --- | --- |
| 400 | JSON 或查询字段有误 |
| 401 | Bearer token 缺失或无效 |
| 413 | 请求体超过 4 KiB |
| 415 | 请求体类型不受支持 |
| 422 | 网页入口要求验证且无可用缓存，`error.details.verificationUrl` 指向查件页 |
| 502 | 上游拒绝、不可达或响应异常 |
| 503 | 上游暂时限流，或缺少网页模式的 Python 依赖 |
| 504 | 上游请求超时 |

网页模式的缓存仅存于进程内，最多保留 128 个运单。服务不写入轨迹日志或磁盘缓存。部署时通过 HTTPS 提供接口，并将 `.env` 留在服务所在机器。

## 测试与许可

运行 `npm test` 验证签名、状态转换、空结果和验证响应。安装网页模式依赖后，可运行 `.venv/bin/python -m unittest discover -s test` 验证网页查询流程。测试均使用虚构运单。

### 100 条样例验证

2026 年 12 月 3 日，使用来自七处公开来源的 100 个样例测试提交 `e154039`。本地 HTTP 接口通过 100/100 条校验，上游响应使用模拟数据。

快递鸟网页实时测试完成 26 条，其中 17 条要求验证，9 条上游不可用。随后检查下一条时，快递鸟上游返回 HTTP 403，剩余 74 条未进行实时查询。另用一条已知状态的 EMS 实单验证默认链路，切换到快递100后返回 HTTP 200 和 16 条轨迹。 [逐条验证结果与样例来源](docs/validation/2026-12-03.json)

[MIT License](LICENSE)
