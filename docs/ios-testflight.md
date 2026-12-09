# iOS / TestFlight 出包与联调

> 目标：**TestFlight 自用**，不上架 App Store。保持直连讯飞（未迁云代理），IPA 里带分片凭据，只装自己的设备。
> 本文记录 2026-11-26 的实际配置，换机 / 续期时照此重做。

## 1. 账号与标识（已创建）

| 项 | 值 |
|---|---|
| 开发者账号 | Liuzhou boya technology co.,Ltd（公司账号） |
| Team ID | `K9P9PHJUCW` |
| Bundle ID | `cn.hcplus.elr` |
| App Store Connect App | 橙子英语，Apple ID `6839603953`，SKU `chengzi-english-ios-001` |
| DCloud AppID | `__UNI__3DF6ECD`（`src/manifest.json` 的 `appid`，不要改） |

## 2. 签名材料（仅本机，已 gitignore）

| 文件 | 用途 |
|---|---|
| `.keys/ios/dist.key` | 私钥，**丢了只能重建证书** |
| `.keys/ios/dist.certSigningRequest` | 当时上传给苹果的 CSR |
| `.keys/ios/dist.cer` / `dist.pem` | 苹果签发的 Apple Distribution 证书 |
| `.keys/ios/dist.p12` | 云打包用的证书（密码见下） |
| `.keys/ios/p12-password.txt` | p12 密码（HBuilderX 打包时填这个） |
| `.keys/ios/ChengziEnglish_AppStore_2026.mobileprovision` | App Store 描述文件 |

证书与描述文件有效期均为 **2027-11-26**，到期前 30 天重建（描述文件可以只换 profile，证书不一定要换）。
`.keys/` 已在根 `.gitignore` 里，不要 `git add -f`。

## 3. 本次为 iOS 改了什么

| 文件 | 改动 |
|---|---|
| `src/manifest.json` | 补 `app-plus.distribute.ios`：`appid`、`devices=iphone`、`deploymentTarget=13.0`、`idfa=false`、相机 / 麦克风 / 相册三条 `privacyDescription`。缺权限描述 iOS 会直接闪退。 |
| `src/api/native-tts.ts` | 加 iOS 分支：`plus.ios` + `AVSpeechSynthesizer`，用 delegate 的 `didFinish/didCancel` 驱动播放队列。原来只走 `plus.android`，iOS 上 UK 音色 / 断网 / 云失败会完全没声音。 |
| `src/services/recorder.ts` | 新增 `recordFormat()`：启动时读 `plus.audio.getRecorder().supportedFormats`，没有 mp3 就用 PCM（iOS 系统没有 MP3 编码器）。日志 `rec.format.pick` 会打出实际格式。 |
| `src/api/xfyun-iat.ts` | 听写支持传入音频配置；PCM 走 `audio/L16;rate=16000` + `raw`，并把帧切大到 16KB，避免 60s 音频发上千帧超时。 |
| `src/services/index.ts` | 转写前按实际录音格式选配置；PCM 会先去掉可能的 WAV 头。 |
| `src/pages/mine/mine.vue` | iOS 隐藏「关闭应用」（苹果禁止 App 自行退出，`plus.runtime.quit()` 在 iOS 也无效）。 |
| `tools/make-app-icon.py` | `unpackage/res/icons/*` 全部输出 RGB：App Store 的 1024 图标带 alpha 会被拒。改完重跑脚本即可。 |
| `src/pages/about/about.vue` | 隐私文案补「登录后同步到自建服务器」；「本 APK」改为「本安装包」。 |

## 4. 云打包（Windows 可完成）

HBuilderX：`D:\HBuilderX.4.61.2025040322-alpha\HBuilderX`（CLI 实际版本 5.34，已登录 `cdsy8811@sina.com`）。

**打包前必须把明文密钥移出工程目录**（云打包会上传工程源码）：

```powershell
$proj = "E:\AO\english_listen_read\english-listen-read"
$keys = "E:\AO\english_listen_read\.keys"
Move-Item "$proj\.env.local" "$keys\env.local.bak" -Force
Move-Item "$proj\key.md" "$keys\android-keystore-note.md" -Force
```

打包命令（密码从文件读，不写进命令行历史）：

```powershell
$cli  = "D:\HBuilderX.4.61.2025040322-alpha\HBuilderX\cli.exe"
$pw   = (Get-Content "$keys\ios\p12-password.txt" -Raw).Trim()
& $cli pack --platform ios --project $proj `
  --ios.bundle "cn.hcplus.elr" `
  --ios.supporteddevice "iPhone" `
  --ios.certfile "$keys\ios\dist.p12" `
  --ios.profile  "$keys\ios\ChengziEnglish_AppStore_2026.mobileprovision" `
  --ios.certpassword $pw `
  --isconfusion true --ignoreWarnings true
```

打完把文件移回：

```powershell
Move-Item "$keys\env.local.bak" "$proj\.env.local" -Force
Move-Item "$keys\android-keystore-note.md" "$proj\key.md" -Force
```

产物在 `unpackage/release/ios/` 下（`.ipa`）。云打包需要 DCloud 账号有可用次数，排队时控制台会显示进度。

> `src/api/generated/credentials.ts`（分片凭据）是打包必需的，不要删；它已在 `.gitignore` 里。

## 5. 上传 IPA 到 App Store Connect（Windows 的卡点）

苹果官方只有两条路：Xcode Organizer 和 Transporter，**都只能在 macOS 上跑**。Windows 三选一：

1. **借一台 Mac（最稳，免费）**：装 Transporter，登录 Apple ID，把 `.ipa` 拖进去 → 交付。
2. **第三方工具**：Appuploader / XUploader / yunedit 之类，Windows 直接传。需要 Apple ID 的 **App 专用密码**（在 appleid.apple.com → 登录与安全 → App 专用密码 生成），不要给主密码。
3. **网页上传**：部分第三方提供浏览器上传 IPA，原理同上。

上传成功后，App Store Connect → 橙子英语 → TestFlight，构建版本先显示「正在处理」，通常 5–30 分钟。**build 号（`versionCode`）必须比上一次大**，否则苹果会静默丢弃。

## 6. TestFlight 内部测试

1. App Store Connect → 用户和访问：把自己的 Apple ID 加成团队成员（角色「开发者」或「App 管理」）。
2. 橙子英语 → TestFlight → 内部测试 → 新建群组 → 选构建版本 → 添加测试员。
3. iPhone 装 TestFlight，用同一 Apple ID 登录，接受邀请即可安装。

内部测试（最多 100 人）**不走 App 审核**；外部测试才需要 Beta 审核，且必须有隐私政策 URL。

## 7. 真机首测清单（按顺序）

1. 启动不闪退 → 说明 `privacyDescription` 生效。
2. 拍照 → 识别 → 校对 → 入库 → 词库能看到。
3. 练习录音 → 提交 → 有转写结果。**先看日志 `rec.format.pick`**：
   - `format=mp3` → 走原路径；
   - `format=PCM` → 走 raw 听写，若报格式错，把 `AUDIO_CFG_PCM` 的 `format` 改成 `audio/L16;rate=16000` 再确认采样率确实是 16k。
4. 设置里选 UK 英音 → 朗读有声音（iOS 原生 TTS）；开飞行模式再读一次。
5. 登录 / 注册 → 同步 → 换设备登录能看到数据。
6. 刘海屏 / 底部安全区：tabBar、练习页按钮不被遮挡。

## 8. 上架 App Store 前还缺什么（本次不做）

| 项 | 说明 |
|---|---|
| 账号注销 | 苹果 5.1.1(v)：有注册就必须在 App 内注销。现在只有「退出登录」。 |
| 隐私政策 URL | App Store Connect 必填，应用内也要有入口；现在只有一个启动弹窗。 |
| 中国大陆合规 | ASC 已提示：**安全评估报告** + **AIGC 服务声明和备案**，新 App 要求立即提交。 |
| 密钥迁云 | 上架 = 分发，按 `AGENTS.md` 第 4.7 条必须先迁 `/api/v1/ai/*`，IPA 去掉讯飞密钥。 |
| 演示账号 | 注册需要邀请码，审核备注里必须给可登录的账号。 |
| 截图 | 6.9"/6.5" 等尺寸，按 ASC 要求上传。 |

## 9. 版本号规则

- `manifest.json` 的 `versionName` → `CFBundleShortVersionString`（如 `1.0.2`）
- `manifest.json` 的 `versionCode` → `CFBundleVersion`（如 `102`），**每次上传必须递增**
- Android 与 iOS 共用这两个值；只改 iOS 时也要保证 versionCode 比上次 iOS 包大。
