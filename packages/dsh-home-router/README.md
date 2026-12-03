# dsh-home-router

[DeepSeek Harness（dsh）](https://github.com/deepseek-ai/deepseek-harness) 插件：让 Agent 只读查询家用路由器——在线设备、外网、网口、Wi-Fi、Mesh 拓扑，并诊断网络质量。支持中兴（ZTE），以及实验性的 TP-Link/水星、小米/Redmi、华为、OpenWrt。

不用 dsh？同一组工具也有 MCP 版：[home-router-mcp](https://github.com/accors/dsh-home-router/tree/main/packages/router-mcp)。

- 走路由器自带的 Web 管理接口，不改固件、不需要 SSH、不经过云端。
- 自动识别品牌，所有品牌返回同一套字段。
- **只读**，不修改任何设置。密码、账号、序列号、公网 IP 在发给模型前打码。

## 工具

| 工具 | 用途 |
|---|---|
| `router_status` | 总览：联网状态、速率、在线设备数、Mesh 节点数，以及所用驱动和它支持的查询 |
| `router_devices` / `router_device` | 终端列表 / 按 MAC 查单个终端 |
| `router_wan` | 外网：拨号方式、IP、网关、DNS、IPv6 |
| `router_ports` | 网口接线状态和速率 |
| `router_wifi` | Wi-Fi 网络列表（不含密码） |
| `router_topology` | Mesh 拓扑 |
| `router_info` | 型号、固件、运行时长 |
| `router_diagnose` | 从本机测到路由器和公网的连接失败率、延迟、抖动，判断是内网还是外网的问题；不需要登录 |
| `router_raw` | 读原始数据页，其他工具缺字段时用 |

## 安装与设置

也可以让 AI 助手装：把“请按 https://github.com/accors/dsh-home-router/blob/main/docs/install-dsh.md 安装并配置 dsh-home-router”发给它。

```sh
dsh plugin --profile <profile> add dsh-home-router
```

在 dsh 的 **插件** 页点 `dsh-home-router` 的 **配置**，填管理地址（如 `http://192.168.5.1`）和管理密码。密码存进 dsh 的凭据存储，不写进配置文件。品牌默认自动识别。

没有设置页时（如 `dsh headless`），调用任一工具会在报错里给出本机设置网页的链接，在网页里填密码即可（也可以运行 `npx -y home-router-mcp setup`）。或者手动编辑 `~/.config/home-router/.env`：

```sh
ROUTER_URL=http://192.168.5.1
ROUTER_PASSWORD=你的管理密码
# ROUTER_DRIVER=zte                可选，默认自动识别
# ROUTER_USERNAME=admin            可选
# ROUTER_INSECURE=1                HTTPS 自签名证书时跳过校验
# ROUTER_PROBE_HOST=223.5.5.5:443  可选，router_diagnose 测外网用的地址
```

记得 `chmod 600`。优先级：设置页 > 环境变量 > `.env`。

## 右侧边栏面板

右侧边栏的“路由器”标签页显示外网状态、速率和在线设备，数据不经过模型。默认每 10 秒自动刷新，只在标签页可见时进行，出错就暂停。

## 安全须知

- 登录失败不会自动重试，避免触发路由器的登录锁定。
- 很多路由器同一时间只允许一个管理员登录：浏览器已登录时插件会报 `ROUTER_SESSION_BUSY`；要用浏览器登录时，先关掉面板的自动刷新，插件空闲 60 秒后会自动退出。
- 只读限制只约束这组工具。如果 Agent 还能执行命令或读文件，它能直接读到 `.env` 里的密码，所以在 dsh 里请用设置页存密码。
- 设备名、MAC、内网 IP 会原样发给模型服务商。

## 支持的路由器

| 驱动 | 范围 | 验证 |
|---|---|---|
| `zte` | 中兴新版管理界面（2022 年后的大多数 Wi-Fi 6/7 路由器），不含光猫和 5G CPE | 真机验证 |
| `tplink` | TP-Link 易展等新版界面，以及同一套固件的水星 Wi-Fi 6 机型 | 实验性，按官方固件编写 |
| `xiaomi` | 小米 / Redmi AX、BE 系列 | 实验性，按官方固件编写 |
| `huawei` | 华为 AX / BE / Mesh 系列 | 实验性，按开源项目整理 |
| `openwrt` | OpenWrt 及基于 LuCI 的固件（新旧两代），账号默认 `root`；不区分在线/离线 | 实验性，虚拟机验证 |

有些型号缺个别页面，相应工具会报 `ROUTER_NOT_SUPPORTED`，可改用 `router_raw`。欢迎提交 issue 反馈型号。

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

驱动和工具定义在 [`router-core`](https://github.com/accors/dsh-home-router/tree/main/packages/router-core)，与 MCP 版共用；本包只是 dsh 适配层。在仓库根目录 `pnpm install && pnpm test && pnpm run build`，打安装包用 `pnpm pack`（不要用 npm）。

## 许可

MIT
