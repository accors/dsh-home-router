# 固件分析：新型号适配的主要来源

## 决定

新型号的接口信息以**分析厂商公开的固件**为主，用户用采集扩展录制的样本作为补充（2026-12-03 确认）。原因：大部分用户不会自己装扩展去录，而大部分厂商在官网提供固件下载。

## 分工

| 来源 | 提供什么 | 由谁做 |
|---|---|---|
| 固件（`firmware-kit`） | 页面、接口清单、读写划分、字段名、前端里写的换算（如速率单位） | 维护者 |
| 用户样本（采集扩展） | 真实数值和单位核对、登录与会话在真机上的表现、只有真实组网才有的数据（Mesh、IPv6、多 WAN） | 有设备的用户 |

只靠固件做出来的驱动标为**实验性**；有用户样本或实测确认后转为正式支持。

## 规则

见 [catalogs/README.md](../catalogs/README.md)：只用合法取得的固件，不破解加密、不绕过签名，仓库里只放整理后的接口清单，不放固件和原始代码。运营商定制的设备，先确认设备归属和服务协议再考虑在设备上导出。

## 计划

| 步骤 | 内容 | 状态 |
|---|---|---|
| 1 | `firmware-kit` 骨架和 OpenWrt（ubus/rpcd）分析器，用 OpenWrt 官方固件验证 | 已完成 |
| 2a | TP-Link dynaform 分析器（`/stok=…/ds` JSON 接口：`uci.js` 定义模块和段，页面的 `$.query/$.modify/$.add/$.del/$.action` 决定读写），用 TL-XDR6010 V2.0 验证 | 已完成 |
| 2b | 小米分析器：接口 `/api/<模块>/<方法>` 取自明文的 LuCI 模板和前端代码（控制器是混淆字节码，按规则不去解），读写按方法名判断；用 BE10000 Pro（RP04）1.1.7 验证 | 已完成 |
| 2c | Lua LuCI 分析器：控制器里的 `entry(...)` 声明页面和数据地址，`call` 的处理函数里有改配置、执行命令就算写，只输出 JSON 算读，`post`/`form`/`cbi` 是写；字节码控制器列入 `opaque`，不当作没有接口；用 OpenWrt 18.06.9 验证 | 已完成 |
| 3 | 后台前端分析接入 `firmware-kit`（复用采集扩展的静态目录代码），处理中兴这类 Lua 页面后台 | 计划中 |
| 4 | 按固件目录写 TP-Link（`tplink`）和小米（`xiaomi`）驱动骨架，标为实验性：登录、只读 `raw`、核心查询；字段映射只用前端写明含义的字段，尚未在真机上验证 | 已完成 |
| 5 | 先支持的品牌：TP-Link、小米 | — |

## 水星、迅捷

TP-Link 旗下品牌。水星 X30G V2.0（Wi-Fi 6）的固件与 TP-Link 易展系列同一种格式和后台：同样的登录常量、`/stok=…/ds` 接口和错误码，只是域名为 melogin.cn，因此直接由 `tplink` 驱动覆盖。迅捷官网只提供 AC 时代的老机型固件，没有 Wi-Fi 6 机型；其中 FAC1900R 千兆版只有约 2 MB、不含 Linux 内核和文件系统，与 TP-Link 老机型一样不支持。两家官网的固件直链都拒绝非浏览器下载（403），水星的下载站从部分网络无法访问，需要维护者在浏览器中下载。

## OpenWrt

两代 LuCI 登录方式相同：表单 POST 到 `/cgi-bin/luci/`，得到 `sysauth`（新版叫 `sysauth_http`/`sysauth_https`）cookie，值就是 rpcd 会话号。

- **19.07 及以后（JS 版 LuCI）**：另有 `/ubus` JSON-RPC 接口，同一个会话号可以直接用。数据来自 `luci-rpc.getHostHints`/`getDHCPLeases`、`network.interface.dump`、`luci-rpc.getNetworkDevices`、`system.board`/`info`、`luci.getBuiltinEthernetPorts`。
- **18.06 及以前（Lua 版 LuCI）**：没有 `/ubus`，数据来自控制器的 JSON 地址：`admin/status/overview?status=1`（外网、运行时间）、`admin/network/dhcplease_status`（租约）、`admin/network/iface_status/<接口>`（接口和网口）；系统信息只在总览页 HTML 的表格里，按行标题（英文或中文）读取。15.05 一代的固件在路径里带 `;stok=<令牌>`，令牌在登录后的跳转地址里。
- 驱动在登录前用 `/ubus` 是否存在决定走哪一条，只登录一次；登出用 LuCI 自己的 `admin/logout`（25.12 不允许会话对自己调用 ubus 的 `session.destroy`）。
- `router_raw` 只放行目录里两代固件都标为只读的接口（`scripts/openwrt-read-apis.mjs` 生成），并且始终拒绝 `file.*`（能读任意文件，含密码哈希）、`session.*` 和名字像操作的接口（rpcd 的权限清单把 `rpc-sys.upgrade_start` 放在了读权限里）。

没有真机时用官方 x86 镜像在本机虚拟机里验证（QEMU，局域网口转发到本机端口，外网口关闭对外访问，测试机自己的密码和假租约通过串口设置）。x86 镜像没有无线网卡，Wi-Fi 相关的字段因此没有验证，驱动暂不声明 Wi-Fi 能力。

## 华为

华为路由器只通过路由器自身或智慧生活 App 在线升级，官网和升级服务器都没有可公开下载的固件；网上流传的固件是网盘转存，不符合“合法取得”的规则，不使用。因此华为驱动不经过固件分析，接口、登录流程（SCRAM-SHA256，会话 Cookie，写操作带 CSRF）和字段取自 MIT 许可的 huawei_mesh_router 项目，代码按其行为重写。Wi-Fi 列表所在页面（`ntwk/WlanGuideBasic`）的字段含义没有公开资料，网口状态没有已知接口，这两项等用户样本再适配。

## 腾达

官网下载中心提供升级软件，但列表和下载地址由前端临时生成，需要维护者在浏览器中下载。已检查 AX3000 Pro V16.03.49.26、AX12 Pro V2.0 V16.03.49.24、AX12 Pro V3.0 V16.03.68.26、BE12 Pro V1.0 V16.03.66.23 四个固件：整个文件从第一个字节起熵值都是 8.0，没有任何可识别的文件头或文件系统，是加密固件。结构是 0x204 字节的头，后面接 OpenSSL `enc` 格式（`Salted__` 加盐）的密文；口令按公开分析由设备端程序用 RSA 私钥从头部取出，且每个版本不同。没有设备上的私钥就无法解密，因此腾达不做固件分析。公开的参考项目只有面向 AC 系列老界面（`/login/Auth` + `/goform/...`）的 MIT 项目 tenda-wifi，AX / BE 系列是否沿用同一套接口没有可靠资料；其余多为漏洞利用工具，不参考。

## 例外：登录用的固定常量

驱动要能登录，就得照抄厂商前端里写死的几串常量：TP-Link 编码密码用的固定字符串和字典，小米密码哈希里混入的固定密钥。这些常量没法重写，是为了兼容才必须用的数据（很多开源项目都收录了），经维护者同意后放进 `packages/router-core/src/drivers/tplink/client.ts` 和 `drivers/xiaomi/client.ts`。除这几串常量外，登录算法是自己重写的代码，不收录其他厂商代码。

