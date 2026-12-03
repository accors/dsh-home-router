# dsh-home-router

[DeepSeek Harness（dsh）](https://github.com/deepseek-ai/deepseek-harness) 插件：让 Agent 只读查询家用路由器——在线设备、外网、网口、Wi-Fi、Mesh 拓扑，并诊断网络质量。支持中兴（ZTE），以及实验性的 TP-Link/水星、小米/Redmi、华为、OpenWrt。

不用 dsh？同一组工具也有 MCP 版：[home-router-mcp](../router-mcp)，可接入 Claude Code、Claude Desktop、Cursor 等客户端。

- 调用路由器自带的 Web 管理接口，不改固件、不需要 SSH/Telnet、不经过云端。
- 自动识别路由器品牌（也可手动指定），所有品牌返回同一套字段（速率 Kbps、流量字节、时长秒）。目前支持中兴（ZTE）新版管理界面，已在真机上验证；TP-Link/水星、小米/Redmi 按官方固件编写，华为按开源项目整理（华为不公开固件），OpenWrt 在官方镜像的虚拟机里验证过，这四个都是实验性驱动，尚未在真机上验证。
- **只读**：不会修改路由器任何设置。密码类字段（含 Wi-Fi 密码、WPS PIN）在返回给模型前一律打码，宽带账号换成 `wan_username`，其他账号换成 `username`。序列号只保留首尾各 4 位（如 `ZX12********ABCD`），公网 IP 只保留前两段（`203.0.**.**`，IPv6 保留前两组）。

## 工具

| 工具 | 用途 |
|---|---|
| `router_status` | 总览：是否联网、实时上下行速率、在线设备数、Mesh 节点数；并给出所用驱动（`driver`）、它支持的查询（`capabilities`），以及驱动是否尚未经真机验证（`experimental`） |
| `router_devices` | 终端列表（`include_offline` 含离线历史设备） |
| `router_device` | 按 MAC 查询单个终端，附带路由器返回的全部原始信息 |
| `router_wan` | 拨号方式与状态、IP、网关、DNS、IPv6、MTU、在线时长、速率 |
| `router_ports` | 网口是否接线、协商/最大速率（Mbps）、实时收发速率（Kbps） |
| `router_wifi` | SSID、启用状态、加密方式、MLO |
| `router_topology` | Mesh 主路由与子节点：型号、IP、固件、回程方式与速率、下挂终端数 |
| `router_diagnose` | 网络质量诊断：从本机测到路由器和到公网的丢包率、延迟、抖动，给出是内网还是外网的问题。目标固定不可指定，用 TCP 连接耗时测量，不登录路由器（没设密码也能用）；只反映运行它的这台机器，本机不在路由器局域网里（比如经隧道访问）时不对家里网络下结论 |
| `router_info` | 主路由品牌、型号、固件、序列号、运行时长 |
| `router_raw` | 只读读取任意原始数据页（其他工具缺字段时使用） |

## 安装与设置

```sh
dsh plugin --profile <profile> add dsh-home-router
```

打开 dsh 的 **插件** 页，在 `dsh-home-router` 这一行点 **配置**，填写：

- **路由器类型**、**管理地址**（如 `http://192.168.5.1`）、**管理员账号**（可留空）
- **管理密码**：保存后写入 dsh 的凭据存储（引用名 `ROUTER_PASSWORD`），不会写进配置文件，页面上也只显示“已设置”。
- 可选：HTTPS 自签名证书跳过校验、请求超时、空闲自动退出时间。

### 命令行 / 无界面环境

没有设置页时（如 `dsh headless`），可以用环境变量或 `.env` 文件，默认读取 `~/.config/home-router/.env`（docker-compose 写法）：

```sh
mkdir -p ~/.config/home-router
cat > ~/.config/home-router/.env <<'EOF'
# ROUTER_DRIVER=zte         可选，默认 auto（自动识别）
ROUTER_URL=http://192.168.5.1
ROUTER_PASSWORD=你的管理密码
# ROUTER_USERNAME=admin     可选，默认从路由器读取
# ROUTER_INSECURE=1         HTTPS 自签名证书时跳过校验
# ROUTER_PROBE_HOST=223.5.5.5:443  可选，router_diagnose 测外网用的地址（主机或主机:端口），默认阿里 DNS；海外可改为 1.1.1.1:443
EOF
chmod 600 ~/.config/home-router/.env
```

优先级：设置页 > 环境变量 > `.env`；密码按 凭据存储 > 环境变量 > `.env` 的顺序查找。

| 设置 | 默认 | 说明 |
|---|---|---|
| `driver` | `auto` | 路由器品牌/管理界面类型；`auto` 在第一次调用时自动识别 |
| `url` | — | 管理地址 |
| `username` | — | 管理员账号，留空从路由器读取 |
| `passwordRef` | `ROUTER_PASSWORD` | 密码在凭据存储/环境变量中的名字 |
| `insecure` | `false` | HTTPS 自签名证书时跳过校验 |
| `timeoutMs` | `15000` | 单次请求超时 |
| `idleLogoutMs` | `60000` | 空闲多久后自动退出登录；路由器同一时间只允许一个管理会话，退出后浏览器即可正常登录。`0` 表示不退出 |
| `envFile` | `~/.config/home-router/.env` | `.env` 路径 |

## 右侧边栏面板

dsh 网页版和桌面版的右侧边栏有一个“路由器”标签页：外网状态、实时速率、在线设备数、Mesh 节点数和在线设备列表。数据由本机的 dsh 服务直接读路由器，不经过模型，只有本机的所有者能打开。

- 默认开启自动刷新：上一次读取结束 10 秒后再读一次，只在标签页显示在屏幕上、窗口在前台时进行，切走后就停。
- 读取出错（比如路由器的管理员登录被浏览器占着、密码不对）时自动刷新暂停，不会反复尝试登录；点“刷新”恢复。
- 不少路由器同一时间只允许一个管理员登录。开着自动刷新时插件会一直占着这个登录，要用浏览器登录路由器后台前，先取消勾选“自动刷新”；停止读取后，插件会在“空闲自动登出”设定的时间后登出。

## 安全说明

- 路由器密码多次输错会锁定登录（次数因型号而异）。插件登录失败**不会自动重试**。
- 浏览器里已登录路由器后台时，插件不会抢占会话，会报 `ROUTER_SESSION_BUSY`，请先在浏览器中退出。
- `router_raw` 拒绝会修改设置的参数，因为部分路由器能通过 GET 参数改配置。小米的读写都走 GET，因此只放行官方固件里仅用于读取的接口（清单由 `catalogs/xiaomi` 生成），且方法名还要像读取。
- **密码对同机的其他工具不设防**：只读限制只约束这组工具本身。如果同一个 Agent 还能执行命令或读文件，它可以直接读到 `.env` 里的管理密码。在 dsh 里请用设置页把密码存进凭据存储，而不是 `.env`；路由器支持只读管理账号时，优先用只读账号。
- **会发给模型的数据**：设备名称、MAC、内网 IP、路由器型号和固件会原样出现在工具结果里，随对话发给模型服务商；`router_device` 要靠真实 MAC 查设备，因此 MAC 不做替换。DNS 服务器地址也保留（多为公共或运营商的服务器，排障需要）。打码针对密码、密钥、账号名、序列号和公网 IP。右侧边栏的路由器面板只在本机显示，不经过模型，显示原值。

## 支持的路由器

| 驱动 | 说明 | 已验证 |
|---|---|---|
| `zte` | 中兴新版 Vue 管理界面（2022 年以后的大多数 Wi-Fi 6/7 家用路由器）。旧版界面、光猫、5G CPE 不支持 | 已在一台中兴 Mesh 路由器上真机验证，含 Mesh 子节点 |
| `tplink` | 实验性。TP-Link 易展 XDR / 7DR 系列等 tplogin.cn 新版界面（`/stok=…/ds` 接口），以及用同一套固件的水星 Wi-Fi 6 机型（melogin.cn）；非 Linux 的老机型（包括多数水星、迅捷 AC 机型）不支持。网口状态需要固件提供 `port_manage` | 按 TP-Link 易展和水星多款机型的官方固件编写，字段已用其他开源项目录下的真机响应核对，未经真机运行 |
| `xiaomi` | 实验性。小米 / Redmi 路由器网页后台（AX、BE 系列）。网口状态尚未适配 | 按小米 AX、BE 系列多款机型的官方固件编写，字段已用其他开源项目录下的真机响应核对，未经真机运行 |
| `huawei` | 实验性。华为 AX / BE / Mesh 系列（192.168.3.1 网页后台，SCRAM 登录）。网口状态和 Wi-Fi 列表尚未适配，可用 `router_raw` 读取 | 华为官网不提供固件下载，接口和字段取自 MIT 许可的 huawei_mesh_router 项目，未经真机运行 |
| `openwrt` | 实验性。OpenWrt 及基于 LuCI 的固件，账号默认 `root`：19.07 及以后走 ubus 接口，18.06 及更早（以及只有旧版 LuCI 的厂商固件）走 Lua 页面。OpenWrt 不区分在线/离线，设备列表是 DHCP 租约和邻居表里的终端；旧版拿不到网口速率；Wi-Fi 列表尚未适配，可用 `router_raw` 读取；没有 Mesh 拓扑 | 在官方 x86 镜像的虚拟机里运行验证，新旧两代 LuCI 各一个版本，含会话过期重登、登出、错误密码不重试；未在真机运行，无线部分未验证 |

自动识别只发几个不登录的 GET 请求（看各品牌管理页面的特征文件），不会提交密码，也就不会触发登录锁定；识别结果按路由器地址缓存，地址变化后重新识别；同一地址的回应不再像这个品牌（比如换了一台别的路由器）时，下一次调用也会重新识别。识别不出时请手动选择驱动。

某个页面在你的型号上不存在时，工具返回 `ROUTER_NOT_SUPPORTED`。欢迎提交 issue 反馈型号，或贡献其他品牌的驱动。

## 错误码

| code | 含义 |
|---|---|
| `ROUTER_CONFIG` | 缺少地址/密码或设置不合法 |
| `ROUTER_NETWORK` | 连不上路由器或超时 |
| `ROUTER_LOGIN_REJECTED` | 密码错误等登录失败（不会重试） |
| `ROUTER_LOGIN_LOCKED` | 登录已被路由器锁定 |
| `ROUTER_SESSION_BUSY` | 已有其他管理会话在线 |
| `ROUTER_NOT_SUPPORTED` | 该型号没有这个页面 |
| `ROUTER_NOT_FOUND` | 找不到指定设备 |
| `ROUTER_PAGE_ERROR` / `ROUTER_HTTP` | 路由器返回错误 |

## 开发

本包位于 [dsh-home-router](../../README.md) monorepo 中，在仓库根目录执行：

```sh
pnpm install
pnpm test        # 全部包的单元测试
pnpm run build   # 插件宿主侧打包为 lib/plugin.js，设置页打包为 lib/client.js
cd packages/dsh-home-router && pnpm pack   # 生成可安装的 .tgz（务必用 pnpm，而不是 npm）
```

- 驱动、自动识别、配置读取和工具定义都在 [`packages/router-core`](../router-core)，与 MCP 服务 [`home-router-mcp`](../router-mcp) 共用；本包只是 dsh 适配层（注册工具、凭据存储、设置页）。
- `router-core/src/drivers/<品牌>/`：一个品牌一个驱动，实现 `router-core/src/types.ts` 中的 `RouterDriver`，返回统一字段。新增品牌时在 `drivers/index.ts` 和 `drivers/catalog.ts` 注册。
- `src/client/`：插件页上的设置页（浏览器侧）。`scripts/bundle.mjs` 把它打包成 dsh 客户端模块加载器要求的格式。
- `@dsh-home-router/core` 和打码规则 `@dsh-home-router/sample-kit` 构建时直接打包进 `lib/plugin.js`，发布出去的包没有额外依赖。
- 设置页只在以包名挂载时出现；本地调试工具可用 `dsh headless --patch ./dev.patch.yml "..."`（以绝对路径挂载，不带设置页）。

## 许可

MIT
