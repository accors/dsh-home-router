# 路由器样本采集扩展（开发版）

用来给 [dsh-home-router](../../README.md) 适配新的路由器型号。你登录自家路由器的管理后台，点开各个菜单，扩展就会把后台页面自己发出的接口请求录下来，打码后导出成一个 ZIP 样本包，交给维护者做适配。

扩展的正式名字和上架计划还没定，目前叫 “Router Sample Collector (dev)”。设计说明见 [docs/collector-extension.md](../../docs/collector-extension.md)。

## 支持的浏览器

| 浏览器 | 最低版本 | 用哪个目录 |
|---|---|---|
| Chrome | 116 | `dist/chromium` |
| Edge | 116 | `dist/chromium` |
| Firefox | 128 | `dist/firefox` |

Safari 暂不支持。

## 构建

在仓库根目录执行：

```sh
pnpm install
pnpm --filter @dsh-home-router/collector-extension run build
```

## 以开发者模式加载

- **Chrome**：打开 `chrome://extensions`，打开右上角“开发者模式”，点“加载已解压的扩展程序”，选择 `dist/chromium` 目录。
- **Edge**：打开 `edge://extensions`，打开左侧“开发人员模式”，点“加载解压缩的扩展”，选择 `dist/chromium` 目录。
- **Firefox**：打开 `about:debugging#/runtime/this-firefox`，点“临时载入附加组件”，选择 `dist/firefox/manifest.json`。临时载入的扩展在 Firefox 关闭后会被移除。

## 使用

1. 在一个标签页里打开路由器管理后台（登录前后都可以）。
2. 点扩展图标，点“开始录制”。浏览器会询问是否允许访问这个网站，只授权这一个网站。
3. 在后台里把各个菜单点一遍：设备列表、上网设置、Wi-Fi、拓扑、系统信息等。
4. 点扩展图标，点“停止并预览”。停止时会自动收回刚才授予的网站权限。
5. 在预览页检查打码结果，需要的话填写额外要替换的文字，然后点“下载 ZIP”。

## 录什么、不录什么

- 只录当前网站自己的接口请求（XHR 和 fetch），不录图片、脚本、样式，也不录其他网站。
- 登录、退出、改密码这类请求只保留网址和字段名，内容一律丢弃。
- 其余请求在扩展后台先打码再保存。录到的数据和打码用的对照表都只放在浏览器内存里（`storage.session`），关闭浏览器即清空。扩展不会把任何数据发到网络上。

打码规则：

| 内容 | 处理 |
|---|---|
| 密码、令牌、Wi-Fi 密钥等 | 替换为 `***` |
| 设备名、SSID、宽带账号、序列号、手机号 | 替换为 `DEVICE-1`、`SSID-1` 这类假名，同一个原值始终对应同一个假名 |
| MAC 地址 | 保留前 3 段（厂商标识），后 3 段替换 |
| 公网 IPv4 / IPv6（含运营商级 NAT 地址） | 替换为文档专用地址段 `203.0.113.x`、`2001:db8:…`；同一前缀的地址保持对应关系 |
| 局域网 IP、型号、固件版本、端口名 | 保留，适配需要 |

导出前会把已经换成假名的原文在整个样本里再搜一遍替换。太短或太常见的名字（例如 3 个字以内）不自动做这一步，会在预览页列出来，由你决定是否强制替换。

## 测试

```sh
pnpm --filter @dsh-home-router/collector-extension test
```
