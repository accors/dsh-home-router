# 路由器样本采集扩展（开发版）

用来给 [dsh-home-router](../../README.md) 适配新的路由器型号：登录自家路由器后台，扩展录下后台页面自己发出的接口请求，打码后导出 ZIP 样本包，交给维护者。还没上架商店，目前叫 “Router Sample Collector (dev)”。工作方式和打码规则见 [docs/collector-extension.md](../../docs/collector-extension.md)。

支持 Chrome / Edge 116+、Firefox 128+。

## 安装

在仓库根目录 `pnpm install && pnpm --filter @dsh-home-router/collector-extension run build`，然后：

- **Chrome / Edge**：打开扩展管理页，开启开发者模式，“加载已解压的扩展程序”，选 `dist/chromium`。
- **Firefox**：打开 `about:debugging#/runtime/this-firefox`，“临时载入附加组件”，选 `dist/firefox/manifest.json`（关闭 Firefox 后会被移除）。

## 使用

1. 打开路由器管理后台，点扩展图标，点“开始录制”，只授权这一个网站。
2. 登录后台。弹窗里的进度清单录到一类信息就打勾。
3. 点“开始自动浏览”让扩展依次打开页面，或者自己点开还没打勾的页面。
4. 点“停止并预览”，检查打码结果，然后“下载 ZIP”。

自动浏览只切换页面地址，不点按钮、不提交表单（勾选“展开”时只点折叠面板和标签页的标题），不能确认是读取的请求一律拦下。数据只在浏览器内存里，扩展不往网上发任何东西。
