# Sherpa-ONNX 英文 TTS / ASR 服务

本机部署的离线语音合成（TTS）与语音识别（ASR）HTTP 服务，供英文 App 调用。
全部推理在本机 CPU 完成，不依赖任何外部云服务。

## 1. 部署信息

| 项目 | 值 |
| --- | --- |
| 程序目录 | `/opt/sherpa-onnx` |
| Python 环境 | `/opt/sherpa-onnx/venv`（Python 3.12） |
| 监听地址 | `127.0.0.1:8090`（仅本机，不直接对外） |
| 对外地址 | `https://xhzx.hcplus.cn/sherpa/`（经 nginx 反代 + HTTPS） |
| 服务管理 | systemd：`sherpa-onnx.service`（已 enable，开机自启） |
| API Token | 见 `/opt/sherpa-onnx/.env` 中的 `SHERPA_API_TOKEN` |
| 日志 | `journalctl -u sherpa-onnx` |
| 浏览器自测 | https://xhzx.hcplus.cn/sherpa/demo |

> 本次安装**没有重启服务器**，只新增了 systemd 服务并 `nginx -s reload`（平滑重载，不中断现有站点）。

## 2. 已安装模型

| 用途 | 模型 | 大小 | 特点 |
| --- | --- | --- | --- |
| TTS 快速 | `vits-piper-en_US-lessac-medium` | 79 MB | 美音女声，CPU 上约 14× 实时，适合批量/长文本 |
| TTS 高音质 | `kokoro-en-v0_19` | 354 MB | 11 个英文音色（美音/英音，男女），约 2.6× 实时 |
| ASR 整段 | `sherpa-onnx-whisper-small.en`（int8） | 1.3 GB | 带标点、大小写，准确率高，约 2× 实时 |
| ASR 流式 | `streaming-zipformer-en-kroko-2025-08-06` | 68 MB | 边说边出字，输出带大小写和标点，用于实时跟读反馈 |

测试环境实测（4~8 线程）：Piper RTF≈0.07、Kokoro RTF≈0.38、Whisper RTF≈0.40~0.50。
流式模型体积极小，延迟约 0.3~0.6 秒，适合边说边显示；**发音打分/最终结果请用 `/asr`**（Whisper 更准）。

## 3. API

所有接口默认需要认证，二选一：

```
Authorization: Bearer <SHERPA_API_TOKEN>
X-API-Key: <SHERPA_API_TOKEN>
```

WebSocket 用查询参数 `?token=<SHERPA_API_TOKEN>`。

### GET /health
```bash
curl https://xhzx.hcplus.cn/sherpa/health -H "Authorization: Bearer $TOKEN"
# {"status":"ok","tts":["kokoro","piper"],"asr":true,"streaming_asr":true,...}
```

### GET /voices
返回可用音色列表（`id` 即 TTS 的 `voice` 参数）。

```json
{"voices":[
  {"id":"lessac","name":"Lessac (US female)","engine":"piper","lang":"en-US","gender":"female","sample_rate":22050},
  {"id":"af_bella","name":"Bella","engine":"kokoro","lang":"en-US","gender":"female","sample_rate":24000,"sid":1}
]}
```

Kokoro 音色 id：`af` `af_bella` `af_nicole` `af_sarah` `af_sky` `am_adam` `am_michael` `bf_emma` `bf_isabella` `bm_george` `bm_lewis`

### POST /tts
请求体（JSON 或 form-data 均可）：

```json
{"text": "Hello, welcome to the app.", "voice": "lessac", "speed": 1.0, "format": "mp3"}
```

- `voice`：音色 id，默认 `lessac`
- `speed`：0.5 ~ 2.0，默认 1.0
- `format`：`mp3`（默认）或 `wav`
- `text`：最长 2000 字符
- 响应：音频二进制，附带 `X-Sample-Rate`、`X-Duration`、`X-RTF`、`X-Cache` 响应头
- 相同参数的结果会缓存（`/opt/sherpa-onnx/cache`，上限 1 GB），命中时毫秒级返回

```bash
curl -X POST https://xhzx.hcplus.cn/sherpa/tts \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"text":"Good morning!","voice":"af_bella"}' -o out.mp3
```

### POST /asr
`multipart/form-data`，字段名 `file`。支持 wav / mp3 / m4a / ogg / webm（内部用 ffmpeg 解码为 16 kHz 单声道），单文件上限 25 MB。

```bash
curl -X POST https://xhzx.hcplus.cn/sherpa/asr \
  -H "Authorization: Bearer $TOKEN" -F "file=@out.mp3"
# {"text":"Good morning!","duration":1.7,"elapsed":0.82,"rtf":0.48,"language":"en"}
```

### WS /asr/ws（实时流式识别）
`wss://xhzx.hcplus.cn/sherpa/asr/ws?token=<TOKEN>`

- 客户端发送**二进制帧**：PCM 16-bit 小端、16 kHz、单声道
- 每帧建议 100 ms（16000 × 2 × 0.1 = 3200 字节）
- 服务端返回：`{"final": false, "text": "..."}` 增量结果；检测到停顿（endpoint）会返回 `{"final": true, ..., "endpoint": true}` 并自动开始下一句
- **一次连接中可能收到多个 `final`**（表示一句话结束），客户端应把它们拼接展示
- 结束时发送文本帧 `eof`，服务端会补静音 flush 尾音并返回最后一段 `{"final": true, "text": "..."}`

## 4. App 接入示例

### Flutter / Dart
```dart
const base = 'https://xhzx.hcplus.cn/sherpa';
const token = '<SHERPA_API_TOKEN>';

Future<Uint8List> tts(String text, {String voice = 'lessac', double speed = 1.0}) async {
  final res = await http.post(Uri.parse('$base/tts'),
    headers: {'Authorization': 'Bearer $token', 'Content-Type': 'application/json'},
    body: jsonEncode({'text': text, 'voice': voice, 'speed': speed, 'format': 'mp3'}));
  if (res.statusCode != 200) throw Exception(res.body);
  return res.bodyBytes;   // 交给 audioplayers / just_audio 播放
}

Future<String> asr(Uint8List bytes, String filename) async {
  final req = http.MultipartRequest('POST', Uri.parse('$base/asr'))
    ..headers['Authorization'] = 'Bearer $token'
    ..files.add(http.MultipartFile.fromBytes('file', bytes, filename: filename));
  final res = await http.Response.fromStream(await req.send());
  return (jsonDecode(res.body)['text'] as String);
}
```

### iOS / Swift（AVAudioRecorder 录 m4a 后上传）
```swift
var req = URLRequest(url: URL(string: "https://xhzx.hcplus.cn/sherpa/asr")!)
req.httpMethod = "POST"
req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
// 用 multipart 组装 audio.m4a，字段名 file，再 URLSession 上传
```

### Web / 小程序（参考 `demo.html`）
`fetch('/sherpa/tts', {...})` 拿 blob 直接 `new Audio(URL.createObjectURL(blob)).play()`；
录音用 `MediaRecorder` 生成 webm（注意 nginx 已放开 30 MB 请求体）。

## 5. 运维命令

```bash
systemctl status sherpa-onnx          # 状态
systemctl restart sherpa-onnx         # 重启服务（秒级，不影响 nginx/网站）
journalctl -u sherpa-onnx -f          # 实时日志
journalctl -u sherpa-onnx --since "10 min ago" | grep -i error

/opt/sherpa-onnx/test_api.sh          # 一键自测（健康检查/TTS/ASR/流式）
du -sh /opt/sherpa-onnx/cache         # 查看语音缓存占用
```

更改线程数 / Token 等配置：编辑 `/opt/sherpa-onnx/.env` 后 `systemctl restart sherpa-onnx`。

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `SHERPA_API_TOKEN` | 随机生成 | 留空则不校验（不建议在公网使用） |
| `SHERPA_THREADS` | 4 | Piper / Kokoro 推理线程 |
| `SHERPA_ASR_THREADS` | 8 | Whisper 推理线程 |
| `SHERPA_STREAM_THREADS` | 2 | 流式模型推理线程 |
| `SHERPA_CACHE` | 1 | 是否缓存 TTS 结果 |
| `SHERPA_CACHE_MAX_MB` | 1024 | 缓存上限 |

## 6. 目录结构

```
/opt/sherpa-onnx/
├── app/server.py        # FastAPI 服务
├── app/demo.html        # 浏览器自测页
├── models/              # 4 个模型
├── cache/               # TTS 音频缓存
├── venv/                # Python 环境
├── requirements.txt     # 依赖版本（sherpa-onnx 固定 1.13.8）
├── test_api.sh          # 自测脚本
└── .env                 # Token / 线程配置
/etc/systemd/system/sherpa-onnx.service
/www/server/panel/vhost/nginx/extension/xhzx.hcplus.cn/sherpa-onnx.conf
```

## 7. 注意事项

- **版本固定**：`sherpa-onnx` 必须锁定 `1.13.8`。2.x 的 wheel 未编译 espeak-ng 前端，Piper/Kokoro 会报
  `no lexicon, and no frontend available`。升级前请先验证 TTS。
- **公网访问走 443**：8090 只监听 127.0.0.1，ufw 无需新增放行端口。
- **nginx 配置位置**：放在面板的 `extension/` 目录下，宝塔「网站设置」保存时不会覆盖它。
- **WebSocket 走 HTTP/1.1**：nginx 未启用 RFC 8441（ws over HTTP/2），iOS/Android/浏览器默认就是 1.1，正常；不要在客户端强制 h2 建 WS。
- **推荐用法**：跟读/发音打分用 `/asr`（Whisper，带标点、更准）；实时字幕/边说边显示用 `/asr/ws`。
- 下载模型时可走 `https://gh-proxy.com/https://github.com/...` 或 `https://hf-mirror.com` 加速（本机直连 HuggingFace 不可达）。
- Token 轮换：改 `.env` 后重启服务，同步更新 App 配置。
