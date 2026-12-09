# 橙子英语（Android / uni-app）

> 应用名「橙子英语」。工程目录、npm 包名仍为 `english-listen-read`，Android 包名 `com.self.elr`、uni-app AppID 与本地数据库名也未改——这些是安装升级与本地数据的身份标识，改了会装不上或丢词库。

把纸质或屏幕上的单词表**拍下来变成词库**，再用三种模式反复听、说、被评价的安卓练习工具。

> **当前状态：P1–P6 工程代码已完成**（2026-11-06），2026-11-21 新增「电子词典」与「跟读」。工程在 [`english-listen-read/`](english-listen-read/)：App / H5 双端编译通过、84 项离线自测全过、类型检查 0 错误、密钥扫描无泄漏。
> **APK 二进制待在 HBuilderX 云打包产出**（本机无 Android SDK，云打包需 DCloud 登录态），步骤见 [`docs/打包指南.md`](docs/打包指南.md)。
> **凭据方案 C：AI 仍由 APK 独立直连讯飞**，装好后不需要电脑、不需要自建代理。登录与成绩同步使用自建云端 `en.hcplus.cn`；登录成功后断网仍可继续用本机数据。第一版 AI、OCR 与语音能力统一使用**讯飞**，App 端直接签名并直连讯飞接口。方案与授权记录见 [`docs/开发方案.md` 第 11 节](docs/开发方案.md)。
> **2026-11-23 新增 `admin/` 云端后端**（Laravel 12 + Vue 3.5 + Element Plus）：后台管理、App 多账号与增量同步、讯飞代理。**2026-11-24 App 已接入登录与成绩同步**：必须登录、可自助注册，词库 / 成绩 / 跟读 / 学习记录 / 设置增量同步到 `https://en.hcplus.cn/api/v1`。AI 仍按方案 C 直连讯飞，尚未迁到云端代理；接入细则见 [`docs/开发方案.md` 第 16 节](docs/开发方案.md)。

---

## 功能

| 编号 | 功能 |
|---|---|
| 1 | 拍照 → 识别文本 → 筛出单词 / 读音 / 翻译 → 保存到「词库」（按「学习单元」分组） |
| 2 | 选中已保存内容后，选择要用的练习模式 |
| 2.1 | **学习（朗读）**：只朗读英文，按设定间隔自动进入下一条；要中英共读在设置页把播放顺序改为英 → 中 / 中 → 英 |
| 2.2 | **看中说英**：读中文，用户录音或输入英文，系统评价（内容正确度） |
| 2.3 | **看英说中**：读英文，用户录音或输入中文，系统评价 |
| 默写 | **看中文写英文**：只显示中文释义，不朗读、不录音，输入英文后提交，按内容正确度评价 |
| 3 | 设置：全局朗读速度；2.1 的间隔时长；2.2 / 2.3 的「提交后进入下一个 / 定时进入下一个」；词库备份支持导出 JSON、调系统分享发到另一台手机、粘贴 / 从手机文件选择 / 从 App 备份目录导入 |
| 4 | **电子词典**：底部「词典」页，中英互查；带英美音标、释义、例句、搭配、词形变化、近反义词，可逐条朗读；查询结果本地缓存（断网可复看），好词一键加入「词典生词」单元继续练习 |
| 5 | **跟读**：底部「跟读」页，手工输入 / 粘贴英文短文（新页填名称与正文，不联网）；整段 / 单句 / 点单词朗读；逐句录音后转写并与原文逐词对齐，给出内容正确度分数与漏读标记；文章与分数保存在本机 |

设置项完整矩阵、评分算法和状态机见 [`docs/开发方案.md`](docs/开发方案.md)。

## 文档索引

| 文件 | 说明 |
|---|---|
| [`docs/开发方案.md`](docs/开发方案.md) | 需求口径、三种模式、设置矩阵、架构、数据模型、工程结构、里程碑、决策结果、**独立运行方案 C** |
| [`docs/讯飞接口配置.md`](docs/讯飞接口配置.md) | 四个讯飞接口、凭据、两套鉴权、签名步骤、联调实测记录。**含真实密钥，已被 gitignore 排除** |
| [`AGENTS.md`](AGENTS.md) | 给编码代理 / 协作者的项目约定与安全红线（含 C 的自用例外） |
| [`.env.example`](.env.example) | 配置键名模板（只有占位符，可提交） |
| [`.gitignore`](.gitignore) | 排除密钥文件、本地环境文件、构建产物 |
| [`tools/`](tools/) | P0 联调探针与开发期本机代理（**正式 APK 不使用**），不含密钥 |
| [`docs/新会话开发提示词.md`](docs/新会话开发提示词.md) | 可整段复制到新会话、直接接着完成 P1–P6 的自包含开发指令 |
| [`docs/打包指南.md`](docs/打包指南.md) | **云打包出 APK、混淆加固、真机验收、故障排查的完整步骤** |
| [`docs/ios-testflight.md`](docs/ios-testflight.md) | **iOS / TestFlight 自用出包**：Bundle ID、证书与描述文件、云打包命令、Windows 上传 IPA、真机首测清单 |
| [`english-listen-read/`](english-listen-read/) | App 工程源码：`src/api/`（讯飞接口与签名）、`src/services/`（可插拔能力层）、`src/pages/`、`tests/`、`scripts/` |
| [`admin/`](admin/) | **云端后端**：Laravel 12 + Vue 3.5 + Element Plus；`/admin` 后台、`/api/admin` 后台接口、`/api/v1` App 接口（登录 / 增量同步 / 讯飞代理）。见 [`admin/docs/API.md`](admin/docs/API.md) 与 [`admin/docs/部署-宝塔.md`](admin/docs/部署-宝塔.md) |
| [`docs/plans/`](docs/plans/) | 云端后端设计与实现计划（2026-11-22） |
| [`textbook-fetcher/`](textbook-fetcher/) | **电子课本抓取工具**（独立 Node 工具，不参与 App 构建）：按标题从头条抓整本课本页面图 + PDF，输出到 `data/books/<书名>/`，作为 OCR / 词库的基础数据 |

## 技术栈

- **uni-app（Vue3 + Vite + TypeScript）**，App-Plus 打包 Android APK
- 本地 `plus.sqlite`（SQLite）+ 音频缓存，离线可用
- 能力层可插拔：OCR / 结构化抽取 / TTS / ASR / 评测，上层不感知具体实现
- **无后端**：HMAC-SHA256 签名在 App 端完成，`uni.request` / `uni.connectSocket` 直连讯飞；App 端走原生网络栈，不受 CORS 限制
- 第一版云能力：讯飞 Spark X2.6、通用文档识别（OCR大模型 `se75ocrbm`）、语音听写（经典流式版，中英）V2.0、超拟人合成
- 电子词典复用 Spark X2.6 生成双语条目，结果写入本地 `dict_cache`；英文发音沿用超拟人合成（美式），选 UK 英音或音色不可用时降级安卓原生 TTS
- 跟读复用 OCR / X2.6 / 听写 / 合成：短文按句保存到 `read_article`，逐句检查写 `read_record`；评分只做内容正确度（逐词对齐 + 语义兜底），不接 ISE
- **云端后端（`admin/`）**：Laravel 12 + Vue 3.5 + Element Plus；App 多账号、增量同步、后台运营；AI 请求可由后端代理讯飞（App 接入下一轮）

## 配置与安全（方案 C）

用户已明确：**这是自己学习用的 App**，接受「密钥随 APK 打包、可能被反编译提取」的风险（2026-11-06）。

1. 复制 `.env.example` 为 `.env.local` 填入真实值（真实值见本地 `docs/讯飞接口配置.md`）；构建期注入，**源码仓库里只有键名，没有密钥**。
2. 密钥只存在于**产物 APK** 中：分片存储 / 运行时拼接、代码混淆、打包后做一次免费加固；日志禁止打印 `Authorization`、签名串、完整鉴权 URL 与图片 base64。
3. `docs/讯飞接口配置.md` 与 `.env.local` 已加入 `.gitignore`，请勿 `git add -f`。
4. **讯飞控制台设置用量上限与告警**；APK 只装自己的手机，**不外传、不上架**；发现异常用量立即轮换密钥。
5. 两套凭据互不通用：MaaS 用 `Bearer ak-...`；OCR / 听写 / 合成共用 APPID + APIKey + APISecret 签名。
6. **若要给别人用或上架，必须先迁到云函数方案**（`开发方案.md` 第 11 节 B），不得沿用 C 直接分发。

> 这些密钥曾出现在对话中。若会话会被共享或留存给第三方，建议先轮换再继续开发。

## 第一版边界（已定）与剩余事项

**已定**

- **方案 C 独立运行**：不依赖电脑 / 服务器 / 云账号，装到手机联网即用。
- 2.2 **只做「内容正确度」**，不接 ISE、不给发音分；「2.4」是笔误，只有三种模式。
- P0 联调全绿：MaaS / OCR / 听写 / 合成四个接口鉴权通过，两种 OCR 签名 host 都可用；OCR → Spark X2.6 端到端能产出严格词条 JSON。详见 [`docs/讯飞接口配置.md` 第 8 节](docs/讯飞接口配置.md)。
- 实测 OCR 对 IPA 音标 3/3 损坏，**音标一律由 Spark X2.6 按单词重新生成 + 人工校对**，OCR 音标直接丢弃。

**剩余（都在打包侧，不是代码侧）**

- 在 HBuilderX 登录 DCloud 账号、获取 AppID、云打包产出 APK（见 `docs/打包指南.md` 第 2–3 节）。
- 打包后做一次免费加固并重新签名；在讯飞控制台确认用量上限与告警已设置。
- 真机（Android 10–15）跑一遍：关掉电脑、换网络，拍照入库 + 2.1 共读 + 2.2 / 2.3 作答全流程；断网时首页与已缓存音频可用。
- 朗读 / 听写走自建 Sherpa 服务（2026-12-09 起）：设置页的音色来自服务端 `GET /voices`（英文 / 中文分开选，可试听），未选时回退 `SHERPA_TTS_VOICE_US/UK/ZH`，中文音色为空时自动降级安卓原生 TTS；识别服务当前只有英文 Whisper，中文作答先用输入框。
- 讯飞只保留 OCR / 抽取 / 判分 / 词典 / 翻译；打包后做一次免费加固并重新签名，并在控制台确认用量上限与告警。

## 常用命令

```bash
cd english-listen-read
npm install                 # 安装依赖
npm run prepare:env         # 从本地凭据文档生成 .env.local（已 gitignore）
npm run prepare:config      # 生成密钥分片 src/api/generated/credentials.ts（已 gitignore）
npm run verify:secrets      # 打包前必跑：确认仓库无明文密钥
npm test                    # 84 项离线自测
npx vue-tsc --noEmit        # 类型检查
npm run build:app           # 编译 App 资源到 dist/build/app/
```

## 云端后端常用命令

```bash
cd admin
composer install
php artisan migrate:fresh --seed
php artisan app:create-admin   # 创建后台管理员
php artisan test               # 后端测试
npm install && npm run build   # 构建 /admin 前端
php artisan serve              # http://127.0.0.1:8000/admin
```

本地 demo：`demo / demo123456`（仅 `DEMO_SEED_ENABLED=true`）；生产部署见
[`admin/docs/部署-宝塔.md`](admin/docs/部署-宝塔.md)。

## 开发路线

| 阶段 | 内容 | 状态 |
|---|---|---|
| P0 | 决策已定、四接口联调与端到端抽取通过（2026-11-06） | ✅ |
| P1 | 工程骨架、客户端签名与密钥注入、SQLite、首页、设置页 | ✅ 代码完成，真机直连待 APK 验收 |
| P2 | 拍照 → OCR → Spark X2.6 抽取 → 校对 → 入库 | ✅ 代码完成，真实拍照素材待真机验收 |
| P3 | 超拟人合成播放队列 + 2.1 共读 | ✅ 代码完成，中英发音人均已授权（2026-11-21） |
| P4 | 录音 + 听写转写 + 2.2 / 2.3 评价 | ✅ 代码完成，ASR 真机效果待验收 |
| P5 | 推进模式、错词本、导入导出 | ✅ 完成（定时 / 提交互斥自测通过） |
| P6 | 真机适配、权限、混淆加固、打包 APK | 🔶 代码与配置完成；APK 待云打包 + 加固 + 真机全流程验收 |

2026-11-21 增量：电子词典（见 `docs/开发方案.md` 第 12 节）与跟读（第 13 节），P1–P6 验收口径不变。

开工前请先过一遍 [`docs/开发方案.md` 第 10 节「决策结果」](docs/开发方案.md) 与第 11 节「独立运行方案 C」。
