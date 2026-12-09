# Sherpa-ONNX 英文 TTS / ASR 接口文档

版本：v1.0.0　更新时间：2026-12-09

- Base URL：`https://www.gxbgsx.com/sherpa`（备用域名：`https://xhzx.hcplus.cn/sherpa`）
- 认证：所有 REST 请求带 `Authorization: Bearer <TOKEN>` 或 `X-API-Key: <TOKEN>`
- WebSocket：`wss://www.gxbgsx.com/sherpa/asr/ws?token=<TOKEN>`
- 在线调试页：`https://www.gxbgsx.com/sherpa/demo`
- Swagger：`https://www.gxbgsx.com/sherpa/docs`　OpenAPI：`https://www.gxbgsx.com/sherpa/openapi.json`

---

## 1. 接口总览

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/health` | 健康检查与模型就绪状态 |
| GET | `/voices` | 可用音色列表 |
| POST | `/tts` | 文本转语音（MP3 / WAV） |
| POST | `/asr` | 整段语音识别（multipart 上传） |
| WS | `/asr/ws` | 实时流式语音识别 |
| GET | `/demo` | 浏览器自测页 |
| GET | `/` | 服务信息 |
| GET | `/docs` | Swagger UI |
| GET | `/redoc` | ReDoc |
| GET | `/openapi.json` | OpenAPI 描述 |

---

## 2. GET /health

响应 `200`：

```json
{
  "status": "ok",
  "tts": ["kokoro", "piper"],
  "asr": true,
  "streaming_asr": true,
  "auth_required": true,
  "version": "1.0.0"
}
```

`status != "ok"` 或 `asr/streaming_asr` 为 `false` 时，表示对应模型未加载。

---

## 3. GET /voices

响应 `200`：

```json
{
  "voices": [
    {"id": "lessac", "name": "Lessac (US female)", "engine": "piper",
     "lang": "en-US", "gender": "female", "sample_rate": 22050},
    {"id": "af_bella", "name": "Bella", "engine": "kokoro",
     "lang": "en-US", "gender": "female", "sample_rate": 24000, "sid": 1}
  ]
}
```

当前音色（12 个）：

| id | 名称 | 语言 | 性别 | 引擎 | 采样率 |
| --- | --- | --- | --- | --- | --- |
| lessac | Lessac | en-US | female | piper | 22050 |
| af | Female A | en-US | female | kokoro | 24000 |
| af_bella | Bella | en-US | female | kokoro | 24000 |
| af_nicole | Nicole | en-US | female | kokoro | 24000 |
| af_sarah | Sarah | en-US | female | kokoro | 24000 |
| af_sky | Sky | en-US | female | kokoro | 24000 |
| am_adam | Adam | en-US | male | kokoro | 24000 |
| am_michael | Michael | en-US | male | kokoro | 24000 |
| bf_emma | Emma | en-GB | female | kokoro | 24000 |
| bf_isabella | Isabella | en-GB | female | kokoro | 24000 |
| bm_george | George | en-GB | male | kokoro | 24000 |
| bm_lewis | Lewis | en-GB | male | kokoro | 24000 |

> `lessac` 速度最快（约 14× 实时）；Kokoro 音质更好，约为 Piper 的 1/5 速度。

---

## 4. POST /tts

请求头：`Authorization: Bearer <TOKEN>`，`Content-Type: application/json`

请求体：

```json
{
  "text": "Good morning, welcome to the app.",
  "voice": "lessac",
  "speed": 1.0,
  "format": "mp3"
}
```

| 字段 | 类型 | 必填 | 默认 | 说明 |
| --- | --- | --- | --- | --- |
| text | string | 是 | — | 合成文本，≤ 2000 字符 |
| voice | string | 否 | lessac | 见 `/voices` |
| speed | float | 否 | 1.0 | 0.5 ~ 2.0，超出自动裁剪 |
| format | string | 否 | mp3 | `mp3` 或 `wav` |

也支持 `multipart/form-data`，字段名相同。

成功 `200`：响应体为音频二进制。

| 响应头 | 示例 | 说明 |
| --- | --- | --- |
| Content-Type | audio/mpeg | mp3 或 audio/wav |
| X-Sample-Rate | 22050 | 采样率 |
| X-Duration | 2.415 | 音频时长（秒） |
| X-RTF | 0.068 | 推理耗时 / 音频时长 |
| X-Cache | hit | 仅缓存命中时出现 |

示例：

```bash
curl -X POST https://www.gxbgsx.com/sherpa/tts \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"text":"Good morning!","voice":"af_bella","speed":1.0}' -o out.mp3
```

错误：`400` 参数错误；`401` 鉴权失败；`413` 文本超长；`503` TTS 引擎未就绪。

---

## 5. POST /asr

请求头：`Authorization: Bearer <TOKEN>`
`multipart/form-data`，文件字段名 **`file`**。

支持 wav / mp3 / m4a / aac / ogg / webm / flac，服务端统一解码为 16 kHz 单声道；单文件 ≤ 25 MB。

成功 `200`：

```json
{
  "text": "Let us practice English pronunciation together.",
  "duration": 3.384,
  "elapsed": 1.236,
  "rtf": 0.3653,
  "language": "en"
}
```

| 字段 | 说明 |
| --- | --- |
| text | 识别文本（Whisper，自带大小写与标点） |
| duration | 音频时长（秒） |
| elapsed | 识别耗时（秒） |
| rtf | 耗时比 |
| language | 固定 en |

示例：

```bash
curl -X POST https://www.gxbgsx.com/sherpa/asr \
  -H "Authorization: Bearer $TOKEN" -F "file=@out.mp3"
```

错误：`400` 音频为空/无法解码/过短；`401` 鉴权失败；`413` 文件过大；`503` ASR 未就绪。

---

## 6. WS /asr/ws

连接：`wss://www.gxbgsx.com/sherpa/asr/ws?token=<TOKEN>`

协议：

1. 客户端发送**二进制帧**：PCM 16-bit 小端、16000 Hz、单声道。建议每帧 100 ms（3200 字节）。
2. 服务端返回 JSON 文本帧：
   - 增量：`{"final": false, "text": "Please repeat after"}`
   - 断句：`{"final": true, "text": "Please repeat after me.", "endpoint": true}` → 之后自动开始下一句
3. 录音结束发送文本帧 `eof`，服务端补静音 flush 尾音并返回最后一条 `{"final": true, ...}`。

注意：

- 一次连接可能收到多条 `final`（每句一条），客户端应拼接展示。
- **必须使用 HTTP/1.1 建立 WebSocket**（服务端未启用 ws over HTTP/2）。
- 鉴权失败会以 close code `4401` 关闭。

参考客户端（Python）：

```python
import asyncio, json, ssl, websockets

TOKEN = "<TOKEN>"
URL = f"wss://www.gxbgsx.com/sherpa/asr/ws?token={TOKEN}"

async def run(pcm_bytes: bytes):
    ctx = ssl.create_default_context()
    finals = []
    async with websockets.connect(URL, ssl=ctx, max_size=8 * 1024 * 1024) as ws:
        for i in range(0, len(pcm_bytes), 3200):     # 100ms 一帧
            await ws.send(pcm_bytes[i:i + 3200])
        await ws.send("eof")
        while True:
            msg = json.loads(await ws.recv())
            if msg.get("final"):
                finals.append(msg["text"])
                break
    return " ".join(finals)
```

---

## 7. 通用错误格式

```json
{"detail": "invalid or missing API token"}
```

| 状态码 | 含义 |
| --- | --- |
| 400 | 参数/音频非法 |
| 401 | Token 缺失或错误 |
| 413 | 文本或文件超限 |
| 500 | 推理异常（详见服务端日志） |
| 503 | 模型未加载完成 |

---

## 8. 限制与性能

| 项目 | 值 |
| --- | --- |
| TTS 文本上限 | 2000 字符 |
| ASR 文件上限 | 25 MB |
| 并发 | 2 个 worker 进程，单实例 |
| Piper 速度 | RTF ≈ 0.07 |
| Kokoro 速度 | RTF ≈ 0.38 |
| Whisper 速度 | RTF ≈ 0.40 ~ 0.50 |
| 流式延迟 | 约 0.3 ~ 0.6 秒 |
| TTS 缓存 | 相同参数结果缓存，上限 1 GB |

---

## 9. 部署信息（运维参考）

| 项目 | 值 |
| --- | --- |
| 程序目录 | `/opt/sherpa-onnx` |
| 监听 | `127.0.0.1:8090` |
| 进程管理 | Supervisor（宝塔进程守护管理器）`sherpa-onnx` |
| 日志 | `/www/server/panel/plugin/supervisor/log/sherpa-onnx.err.log` |
| nginx 配置 | `/www/server/panel/vhost/nginx/extension/www.gxbgsx.com/sherpa-onnx.conf` |
| 配置文件 | `/opt/sherpa-onnx/.env` |
