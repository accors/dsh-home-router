/** Driver ids and labels only, safe to import from the browser half. */
export const AUTO_DRIVER = 'auto'
export const AUTO_LABEL = '自动识别'

export const DRIVER_LABELS: Record<string, string> = {
  zte: '中兴 ZTE（新版 Web 管理界面）',
  tplink: 'TP-Link 易展 / 7DR 系列、水星 Wi-Fi 6 系列（实验性）',
  xiaomi: '小米 / Redmi（实验性）',
  huawei: '华为 AX / BE / Mesh 系列（实验性）',
}

/** Settings entry id in cordis.patch.yml; the browser half edits this entry's form. */
export const ENTRY_ID = 'home-router'
export const PACKAGE_NAME = 'dsh-home-router'
