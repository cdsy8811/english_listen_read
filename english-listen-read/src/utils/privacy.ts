/** 首次启动的隐私告知（自用 App 也要说清数据去向）；只展示一次，不阻塞本地功能。 */
const KEY = 'elr-privacy-notice-v2'

const NOTICE =
  '本应用是橙子英语学习工具。词库、练习成绩、跟读文章与学习记录先保存在本机，' +
  '登录后会增量同步到你自建的云端服务器（en.hcplus.cn），用于备份与换设备继续学习。\n' +
  '仅当你主动拍照或录音时，图片 / 音频会用于文字识别、语音转写与语音合成；' +
  '不接入第三方统计或崩溃收集。\n' +
  '断网时已登录账号仍可继续使用本机数据，联网后自动补传；退出登录会清空本机该账号数据。'

export function ensurePrivacyNotice(): Promise<void> {
  let seen = false
  try { seen = !!uni.getStorageSync(KEY) } catch (_) { /* 存储不可用时仍展示一次 */ }
  if (seen) return Promise.resolve()
  return new Promise((resolve) => {
    uni.showModal({
      title: '隐私说明',
      content: NOTICE,
      confirmText: '我知道了',
      showCancel: false,
      success: () => {
        try { uni.setStorageSync(KEY, 1) } catch (_) { /* ignore */ }
        resolve()
      },
      fail: () => resolve(),
    })
  })
}
