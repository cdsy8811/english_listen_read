import type { IncomingMessage, ServerResponse } from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { defineConfig } from 'vite'
import type { Plugin, ViteDevServer } from 'vite'
import uni from '@dcloudio/vite-plugin-uni'
import { buildAuthQuery, splitEndpoint } from './src/api/xfyun-sign.ts'

/**
 * 构建期自动分片注入。
 * 不通过 define/import.meta.env 注入明文：密钥只以「分片 + 异或」形式
 * 落在 src/api/generated/credentials.ts（本地、gitignore），运行时拼接。
 * 这样 Vite 产物里也不会出现整串明文。
 */
function credentialShardsPlugin() {
  return {
    name: 'elr-credential-shards',
    enforce: 'pre' as const,
    buildStart() {
      // 延迟 import，避免 CLI 首次解析配置时因 .env.local 缺失而中断
      return import('./scripts/credentials.mjs').then((m) => {
        const r = m.generateCredentials()
        if (!r.ok) {
          // 构建期提示：只说缺文件，不打印任何键名或值
          console.warn('未找到 .env.local：请先运行 npm run prepare:env（打包前必须）')
        }
      })
    },
  }
}

/**
 * H5 仅作界面预览：产物中不得出现任何密钥分片。
 * 方案 C 的授权边界是「密钥只存在于产物 APK」，浏览器包一律换成空占位。
 */
function h5CredentialGuardPlugin() {
  return {
    name: 'elr-h5-no-credentials',
    enforce: 'pre' as const,
    load(id: string) {
      if (id.replace(/\\/g, '/').includes('/src/api/generated/credentials.ts')) {
        return [
          'export const CREDENTIALS_READY = false',
          'export const MISSING_KEYS = ["__H5_PREVIEW__"]',
          'export const PUBLIC_CONFIG = {}',
          'export const SHERPA_READY = false',
          'export const SHERPA_MISSING_KEYS = ["__H5_PREVIEW__"]',
          'export function reveal() { return "" }',
        ].join('\n')
      }
      return null
    },
  }
}

/**
 * H5 开发预览用的本地云能力代理（仅 dev server 生效，不进任何产物）。
 * 目的：浏览器里也能真正跑「拍照 OCR → 抽取」，同时保证
 *  1) 密钥只在 Node 进程内存里使用，绝不出现在浏览器代码 / 请求里；
 *  2) 浏览器只访问同源 /__dev/xfyun/*，不触发 CORS。
 * 生产构建（build）时本插件完全不注册，APK / H5 产物都不含此逻辑。
 */
function readDevEnv(): Record<string, string> {
  const file = path.join(__dirname, '.env.local')
  if (!fs.existsSync(file)) return {}
  const out: Record<string, string> = {}
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim())
    if (m) out[m[1]] = m[2]
  }
  return out
}

async function readRequestBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (c: Buffer) => {
      size += c.length
      // 单张图 base64 ≤ 4M，留一倍余量防滥用
      if (size > 12 * 1024 * 1024) { reject(new Error('请求体过大')); return }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', () => reject(new Error('读取请求失败')))
  })
}

/** 二进制请求体（/asr 的 multipart 不能被转成 utf8 字符串）。 */
async function readRawBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > limit) { reject(new Error('请求体过大')); return }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', () => reject(new Error('读取请求失败')))
  })
}

/**
 * H5 预览用的本机云能力转发：Node 侧持有凭据，浏览器包中不含任何密钥。
 * 只给 `npm run dev:h5` 用；App 端由客户端自己直连服务。
 */
function devCloudProxyPlugin(): Plugin {
  return {
    name: 'elr-dev-cloud-proxy',
    // 只在 vite dev server 挂载；build 阶段不注册
    apply: 'serve',
    configureServer(server: ViteDevServer) {
      const env = readDevEnv()
      const ready = !!(env.XFYUN_APPID && env.XFYUN_API_KEY && env.XFYUN_API_SECRET && env.XFYUN_MAAS_API_KEY && env.XFYUN_OCR_URL)

      /**
       * 自建 Sherpa 语音服务（仅 dev 预览）：浏览器不带 Token，转发时由 Node 补 Authorization。
       * 只支持 REST（health / voices / tts / asr）；WS 流式识别请在 APK 真机测。
       */
      server.middlewares.use('/__dev/sherpa', (req: IncomingMessage, res: ServerResponse) => {
        const path = String(req.url || '/').replace(/\?.*$/, '') || '/'
        const target = `${(env.SHERPA_BASE_URL || 'https://www.gxbgsx.com/sherpa').replace(/\/+$/, '')}${path}`
        const t0 = Date.now()
        void (async () => {
          if (!env.SHERPA_TOKEN) {
            res.statusCode = 503
            res.setHeader('Content-Type', 'application/json; charset=utf-8')
            res.end(JSON.stringify({ error: { message: '本机 .env.local 缺少 SHERPA_TOKEN' } }))
            return
          }
          const body = req.method === 'GET' || req.method === 'HEAD'
            ? Buffer.alloc(0)
            : await readRawBody(req, 30 * 1024 * 1024)
          const headers: Record<string, string> = {
            authorization: String(req.headers.authorization || `Bearer ${env.SHERPA_TOKEN}`),
          }
          if (req.headers['content-type']) headers['content-type'] = String(req.headers['content-type'])
          const payload = body.length
            ? new Uint8Array(body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) as ArrayBuffer)
            : undefined
          const r = await fetch(target, {
            method: req.method,
            headers,
            body: payload,
            signal: AbortSignal.timeout(path === '/tts' ? 30000 : 60000),
          })
          const bytes = Buffer.from(await r.arrayBuffer())
          res.statusCode = r.status
          for (const h of ['content-type', 'x-duration', 'x-sample-rate', 'x-rtf', 'x-cache']) {
            const v = r.headers.get(h)
            if (v) res.setHeader(h, v)
          }
          console.log(`[dev-sherpa] ${req.method} ${path} → ${r.status} (${Date.now() - t0}ms)`)
          res.end(bytes)
        })().catch((e: Error) => {
          console.log(`[dev-sherpa] ${req.method} ${path} → 502`)
          res.statusCode = 502
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          res.end(JSON.stringify({ error: { message: `本机语音代理失败：${e.message}` } }))
        })
      })

      server.middlewares.use('/__dev/xfyun', (req: IncomingMessage, res: ServerResponse) => {
        const route = String(req.url || '').replace(/\?.*$/, '').replace(/^\//, '')
        const fail = (code: number, message: string) => {
          res.statusCode = code
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          res.end(JSON.stringify({ header: { code, message }, error: { message, code: String(code) } }))
        }
        void (async () => {
          if (!ready) { fail(503, '本机缺少 .env.local 凭据，请先运行 npm run prepare:env'); return }
          const raw = await readRequestBody(req)
          let parsed: { body?: Record<string, unknown> } = {}
          try { parsed = JSON.parse(raw || '{}') as { body?: Record<string, unknown> } } catch (_) { fail(400, '请求体不是合法 JSON'); return }
          const body = (parsed.body || {}) as Record<string, unknown>

          if (route === 'ocr') {
            const header = { ...(body.header as Record<string, unknown> | undefined), app_id: env.XFYUN_APPID, status: 0 }
            const parts = splitEndpoint(env.XFYUN_OCR_URL)
            const q = buildAuthQuery({
              path: parts.path,
              method: 'POST',
              signHost: env.XFYUN_OCR_SIGN_HOST || parts.host,
              apiKey: env.XFYUN_API_KEY,
              apiSecret: env.XFYUN_API_SECRET,
            })
            const r = await fetch(`${parts.scheme}://${parts.host}${parts.path}?${q}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ ...body, header }),
              signal: AbortSignal.timeout(120000),
            })
            const text = await r.text()
            console.log(`[dev-proxy] ocr → ${r.status}`)
            res.statusCode = r.status
            res.setHeader('Content-Type', 'application/json; charset=utf-8')
            res.end(text)
            return
          }

          if (route === 'chat') {
            const url = `${String(env.XFYUN_MAAS_BASE_URL || '').replace(/\/$/, '')}/chat/completions`
            const r = await fetch(url, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.XFYUN_MAAS_API_KEY}` },
              body: JSON.stringify(body),
              signal: AbortSignal.timeout(150000),
            })
            const text = await r.text()
            console.log(`[dev-proxy] chat → ${r.status}`)
            res.statusCode = r.status
            res.setHeader('Content-Type', 'application/json; charset=utf-8')
            res.end(text)
            return
          }

          if (route === 'tts') {
            // 2026-12-09 起主朗读改走自建 Sherpa（/__dev/sherpa/tts），本代理不再合成
            fail(410, '讯飞合成已下线，请改用自建语音服务；H5 预览的 Sherpa 代理见 /__dev/sherpa')
            return
          }

          fail(404, `未知的代理路径：${route}`)
        })().catch((e: Error) => fail(502, `本机代理转发失败：${e.message}`))
      })
    },
  }
}

// UNI_PLATFORM 由 uni CLI 注入；npm script 名带 h5 时再兜一层，避免漏判
const h5Hint = /h5/i.test(process.env.npm_lifecycle_event || '')
const currentPlatform = process.env.UNI_PLATFORM || (h5Hint ? 'h5' : 'app')
// app-harmony 与 app 同属 App 端：都要保留构建期注入的凭据分片，不能当 H5 清空
const isAppBuild = currentPlatform !== 'h5' && currentPlatform !== 'web'

export default defineConfig({
  plugins: [
    credentialShardsPlugin(),
    ...(isAppBuild ? [] : [h5CredentialGuardPlugin(), devCloudProxyPlugin()]),
    uni(),
  ],
  server: {
    port: 5153,
    // H5 开发预览把云端 API 代理到同源，避免浏览器 CORS；APK 直连 CLOUD_BASE_URL。
    proxy: {
      '/__dev/cloud': {
        target: 'https://en.hcplus.cn',
        changeOrigin: true,
        secure: true,
        rewrite: (p: string) => p.replace(/^\/__dev\/cloud/, '/api/v1'),
      },
    },
  },
  // 本地工程目录；envPrefix 不匹配任何 XFYUN_*，Vite 不会把 .env.local 内联进产物
  envDir: __dirname,
  // 不使用 VITE_ 前缀变量注入，避免任何环境变量被 Vite 明文内联
  envPrefix: 'ELR_NO_INLINE_',
  define: {
    // 只注入非敏感的运行模式标记
    __ELR_BUILD_TARGET__: JSON.stringify(process.env.UNI_PLATFORM || 'app'),
  },
  build: {
    // 云打包开启压缩混淆；本地自测构建也保持同样行为
    minify: 'terser',
    terserOptions: {
      compress: { drop_console: false, drop_debugger: true },
      mangle: true,
      format: { comments: false },
    },
    sourcemap: false,
  },
})
