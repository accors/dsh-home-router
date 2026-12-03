# home-router-mcp

MCP 服务：让 AI 助手**只读**查询家用路由器——在线设备、外网连接、网口、Wi-Fi、Mesh 拓扑。走路由器自带的网页管理接口，自动识别品牌：中兴（ZTE），以及实验性的 TP-Link/水星、小米/Redmi、华为、OpenWrt。适用于任何支持 MCP 的客户端，如 Claude Code、Claude Desktop、Cursor、Cherry Studio。

- **只读**：不会修改路由器任何设置。密码类字段（含 Wi-Fi 密码、WPS PIN）在返回前一律打码，宽带账号换成 `wan_username`，其他账号换成 `username`。序列号只保留首尾各 4 位（如 `ZX12********ABCD`），公网 IP 只保留前两段（`203.0.**.**`，IPv6 保留前两组）。
- 自动识别路由器品牌（也可手动指定），所有品牌返回同一套字段（速率 Kbps、流量字节、时长秒）。

## 配置路由器地址和密码

把地址和密码放在 `~/.config/home-router/.env`（docker-compose 写法），不要写进 MCP 客户端的配置文件：客户端配置常被同步、备份或分享，`.env` 只在本机。

```sh
mkdir -p ~/.config/home-router
cat > ~/.config/home-router/.env <<'EOF'
ROUTER_URL=http://192.168.5.1
ROUTER_PASSWORD=你的管理密码
# ROUTER_DRIVER=zte         可选，默认 auto（自动识别）：zte、tplink、xiaomi、huawei、openwrt
# ROUTER_USERNAME=admin     可选，默认从路由器读取或用品牌默认账号
# ROUTER_INSECURE=1         HTTPS 自签名证书时跳过校验
# ROUTER_PROBE_HOST=223.5.5.5:443  可选，router_diagnose 测外网用的地址（主机或主机:端口），默认阿里 DNS；海外可改为 1.1.1.1:443
EOF
chmod 600 ~/.config/home-router/.env
```

同名环境变量优先于 `.env`；`ROUTER_ENV_FILE` 可以指定别的 `.env` 路径。

## 接入客户端

Claude Code：

```sh
claude mcp add home-router -- npx -y home-router-mcp
```

其他客户端在 MCP 配置里加一项（以 Claude Desktop 的 `claude_desktop_config.json` 为例）：

```json
{
  "mcpServers": {
    "home-router": { "command": "npx", "args": ["-y", "home-router-mcp"] }
  }
}
```

需要 Node.js 22.18 或更高版本。

## 工具

| 工具 | 内容 |
|---|---|
| `router_status` | 总览：是否联网、实时上下行速率、在线设备数、Mesh 节点数；并给出所用驱动（`driver`）、它支持的查询（`capabilities`），以及驱动是否尚未经真机验证（`experimental`） |
| `router_devices` | 终端列表：名称、MAC、IP、厂商、类型、频段、所连节点、速率、流量、在线时长 |
| `router_device` | 按 MAC 查单个终端，附原始字段 |
| `router_wan` | 外网：拨号方式、IP、网关、DNS、IPv6、MTU、在线时长 |
| `router_ports` | 网口：接线状态、协商/最大速率（Mbps）、是否上行口、实时收发速率（Kbps） |
| `router_wifi` | Wi-Fi 网络列表：SSID、启用、加密方式、MLO（不含密码） |
| `router_topology` | Mesh 拓扑：各节点型号、IP、固件、回程方式与速率、下挂终端数 |
| `router_diagnose` | 网络质量诊断：从本机测到路由器和到公网的丢包率、延迟、抖动，给出是内网还是外网的问题。目标固定不可指定，用 TCP 连接耗时测量，不登录路由器（没设密码也能用）；只反映运行它的这台机器，本机不在路由器局域网里（比如经隧道访问）时不对家里网络下结论 |
| `router_info` | 主路由品牌、型号、固件、序列号、运行时长 |
| `router_raw` | 只读读取任意原始数据页（其他工具缺字段时使用） |

所有工具都标为只读（`readOnlyHint`）。支持的品牌和验证情况见 [dsh-home-router 的支持列表](../dsh-home-router/README.md#支持的路由器)。

## 安全说明

- 自动识别只发几个不登录的 GET 请求，不会提交密码。
- 路由器密码多次输错会锁定登录（次数因型号而异），登录失败**不会自动重试**。
- 路由器同一时间通常只允许一个管理会话：空闲 60 秒后自动退出登录，客户端断开时也会退出，浏览器即可正常登录。
- `router_raw` 拒绝会修改设置的页面和参数；小米只放行官方固件里仅用于读取的接口。
- **密码对同机的其他工具不设防**：只读限制只约束这组工具本身。如果同一个助手还能执行命令或读文件，它可以直接读到 `.env` 里的管理密码，绕过这里的所有限制。请把 `.env` 设为仅自己可读（`chmod 600`）；在能执行命令或读文件的客户端（如 Claude Code）里，不要批准它读取这个文件或执行会输出它的命令。路由器支持只读管理账号时，优先用只读账号。
- **会发给模型的数据**：设备名称、MAC、内网 IP、路由器型号和固件会原样出现在工具结果里，随对话发给模型服务商；`router_device` 要靠真实 MAC 查设备，因此 MAC 不做替换。DNS 服务器地址也保留（多为公共或运营商的服务器，排障需要）。打码针对密码、密钥、账号名、序列号和公网 IP。

## 许可

MIT
