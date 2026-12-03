# 快递查询 API

一个可自托管的 JSON API。提交运单号，返回快递状态、最新节点和完整轨迹。使用 Node.js 22.9 或更新版本，无需安装第三方依赖。

## 本地试用

```bash
git clone https://github.com/lizi-learn/parcel-tracking-api.git
cd parcel-tracking-api
TRACKING_PROVIDER=kdniao-web npm start
```

在另一个终端执行，把示例号换成自己的运单号。

```bash
curl -sS http://127.0.0.1:3000/v1/track \
  --json '{"trackingNumber":"DEMO123456"}'
```

网页模式调用快递鸟的公开查件入口，支持按单号查询。网页接口可能随官网调整。遇到验证码或隐私验证时返回 `VERIFICATION_REQUIRED`，可通过快递鸟官网或小程序完成验证。 [快递鸟公开查件](https://www.kdniao.com/)

## 接入快递鸟官方 API

```bash
cp .env.example .env
```

启动前在 `.env` 填入 `KDNIAO_EBUSINESS_ID` 和 `KDNIAO_API_KEY`，并确认商户已开通快递查询接口 8002。填写后运行 `npm start`。官方模式支持商户指定快递公司编码和承运商要求的核验字段。 [快递鸟接口文档](https://www.kdniao.com/api-trackexpress)

| 配置项 | 默认值 | 用途 |
| --- | --- | --- |
| `TRACKING_PROVIDER` | `kdniao` | `kdniao` 为官方模式，`kdniao-web` 为网页模式 |
| `HOST` | `127.0.0.1` | 监听地址 |
| `PORT` | `3000` | 监听端口 |
| `API_TOKEN` | 空 | 设置后，查件请求须携带 `Authorization: Bearer <token>`。监听非本机地址时必填 |
| `UPSTREAM_TIMEOUT_MS` | `10000` | 上游请求超时，单位毫秒 |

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

查询成功但没有轨迹时返回 HTTP 200，`latest` 为 `null`，`traces` 为空数组。错误响应形如 `{"error":{"code":"INVALID_TRACKING_NUMBER","message":"…"}}`。

| HTTP 状态 | 含义 |
| --- | --- |
| 400 | JSON 或查询字段有误 |
| 401 | Bearer token 缺失或无效 |
| 413 | 请求体超过 4 KiB |
| 415 | 请求体类型不受支持 |
| 422 | 网页入口要求验证 |
| 502 | 上游拒绝、不可达或响应异常 |
| 503 | 上游暂时限流 |
| 504 | 上游请求超时 |

服务不记录或缓存运单数据。部署时通过 HTTPS 提供接口，并将 `.env` 留在服务所在机器。

## 测试与许可

运行 `npm test`。测试使用虚构的轨迹数据，覆盖签名、状态转换、空结果和验证响应。

[MIT License](LICENSE)
