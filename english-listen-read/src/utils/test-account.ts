/**
 * 登录页测试账号预填（2026-11-24 用户要求，方便真机联调）。
 *
 * 说明与红线：
 * - 账号密码**只来自本机 `.env.local`** 的 `TEST_ACCOUNT_USER` / `TEST_ACCOUNT_PASSWORD`，
 *   构建期分片注入 APK；**源码仓库里不出现明文**（2026-12-09 改为该方案）。
 * - 没配置时返回 null，登录页保持空白；预填只影响输入框初值，用户仍可改。
 * - 上线 / 分发 / 给别人用之前：从 `.env.local` 删掉这两项并重跑
 *   `npm run prepare:config`，否则 APK 里仍会带着这组账号密码。
 */
import { testAccountSuggestion } from '../api/runtime-config.ts'

export const TEST_ACCOUNT_SUGGESTION: { username: string; password: string } | null = testAccountSuggestion()
