# 固件目录

`firmware-kit` 从路由器固件里提取的接口清单，每个固件版本一个 JSON 文件，按品牌分目录。它们是给驱动开发用的起点：有哪些页面、哪些接口、哪些是读哪些是写、哪些接口能提供插件需要的 6 类信息（设备列表、上网、Wi-Fi、网口、拓扑、系统信息）。

## 规则

- 只分析合法取得的固件：厂商或项目官网公开下载的，或者在自己的设备上用正常账号只读导出的。
- 不破解加密，不绕过签名校验。固件加密的型号不走这条路，改用前端静态目录和用户样本。
- 仓库里只放这里的 JSON：接口名、字段名、页面路径这类事实，用我们自己的格式整理。固件文件、解包出来的文件和原始代码都不提交。
- 每个文件的 `firmware.source` 记录下载地址和 SHA-256，别人可以自己下载核对。

## 现有目录

| 文件 | 固件 | 说明 |
|---|---|---|
| [`openwrt/openwrt-25.12.6-x86-64.json`](openwrt/openwrt-25.12.6-x86-64.json) | OpenWrt 25.12.6，x86/64 | 用来验证 OpenWrt（ubus/rpcd）分析器；拓扑缺失属正常，OpenWrt 本身没有 Mesh 拓扑接口 |
| [`openwrt/openwrt-18.06.9-x86-64.json`](openwrt/openwrt-18.06.9-x86-64.json) | OpenWrt 18.06.9，x86/64 | 最后一代 Lua 版 LuCI，用来验证 Lua LuCI 分析器；数据接口来自控制器（`admin/...`），没有 `/ubus` |
| [`tplink/tl-xdr6010-v2-1.0.9.json`](tplink/tl-xdr6010-v2-1.0.9.json) | TP-Link TL-XDR6010 易展版 V2.0，1.0.9 Build 20240205 | 第一个 TP-Link（dynaform `/ds` 接口）目录；固件未加密，squashfs 直接解出。未被任何页面引用的接口读写记为 unknown |
| [`tplink/tl-xdr3010-v8-1.0.6.json`](tplink/tl-xdr3010-v8-1.0.6.json) | TP-Link TL-XDR3010 易展版 V8.0，1.0.6，瑞昱方案 | squashfs，与 XDR6010 同一套 dynaform 接口 |
| [`tplink/tl-xdr6080-v1-1.0.17.json`](tplink/tl-xdr6080-v1-1.0.17.json) | TP-Link TL-XDR6080 易展Turbo版 V1.0，1.0.17，高通方案 | squashfs |
| [`tplink/tl-xdr6060-v1-1.1.8.json`](tplink/tl-xdr6060-v1-1.1.8.json) | TP-Link TL-XDR6060 易展Turbo版 V1.0，1.1.8（2021），博通方案 | UBIFS；较旧固件，没有 `port_manage`，网口只有 WAN 口检测 |
| [`mercury/x30g-v2-1.0.7.json`](mercury/x30g-v2-1.0.7.json) | 水星 X30G V2.0，1.0.7，高通方案 | 与 TP-Link 同一套固件：登录常量、`/ds` 接口、错误码相同（域名 melogin.cn）；没有离线终端表 `offline_host`。来源地址是水星下载中心列表页，固件文件由维护者在浏览器下载 |
| [`xiaomi/rp04-be10000-pro-1.1.7.json`](xiaomi/rp04-be10000-pro-1.1.7.json) | 小米 BE10000 Pro（RP04），1.1.7 | 后台控制器是混淆的 Lua 字节码，未读取；接口来自明文模板和前端代码，读写按方法名判断，判断不了记为 unknown |
| [`xiaomi/rd03-ax3000t-1.0.64.json`](xiaomi/rd03-ax3000t-1.0.64.json) | 小米 AX3000T（RD03），1.0.64，联发科 MT7981 | AX 代，联发科平台 |
| [`xiaomi/ra72-ax6000-1.0.122.json`](xiaomi/ra72-ax6000-1.0.122.json) | 小米 AX6000（RA72），1.0.122，高通 IPQ50xx | 较早的 AX 机型，没有多 WAN、IPv6 v2、SFP 等新接口 |
| [`xiaomi/rd16-be3600-1.0.41.json`](xiaomi/rd16-be3600-1.0.41.json) | 小米 BE3600（RD16），1.0.41，高通 IPQ53xx | BE 代入门机型 |
