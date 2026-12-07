# home-router-mcp

MCP 服务：让 AI 助手**只读**查询家用路由器——在线设备、外网、网口、Wi-Fi、Mesh 拓扑，并诊断网络质量。自动识别品牌：中兴（ZTE），以及实验性的 TP-Link/水星、小米/Redmi、华为、OpenWrt。

## 配置

也可以让 AI 助手装：把“请按 https://github.com/accors/dsh-home-router/blob/main/docs/install-mcp.md 安装并配置 home-router-mcp”发给它。

运行 `npx -y home-router-mcp setup`，在打开的网页里填路由器密码（地址会自动找）。没配置就调用工具时，报错里也会给出这个网页的链接。密码只存在本机的 `~/.config/home-router/.env`，不要写进 MCP 客户端的配置文件。MCP 服务跑在 NAS 或远程主机上时，用 `setup --port <端口>` 固定端口，再从自己的电脑用 `ssh -L <端口>:127.0.0.1:<端口>` 转发过去打开，详见 [安装说明](https://github.com/accors/dsh-home-router/blob/main/docs/install-mcp.md)。

也可以手动编辑这个文件：

```sh
ROUTER_URL=http://192.168.5.1
ROUTER_PASSWORD=你的管理密码
# ROUTER_DRIVER=zte                可选，默认自动识别：zte、tplink、xiaomi、huawei、openwrt
# ROUTER_USERNAME=admin            可选
# ROUTER_INSECURE=1                HTTPS 自签名证书时跳过校验
# ROUTER_PROBE_HOST=223.5.5.5:443  可选，router_diagnose 测外网用的地址
```

记得 `chmod 600`。同名环境变量优先于 `.env`，`ROUTER_ENV_FILE` 可指定别的路径。

## 接入客户端

需要 Node.js 22.18+。Claude Code：

```sh
claude mcp add home-router -- npx -y home-router-mcp
```

其他客户端：

```json
{ "mcpServers": { "home-router": { "command": "npx", "args": ["-y", "home-router-mcp"] } } }
```

## 工具

`router_status`、`router_devices`、`router_device`、`router_wan`、`router_ports`、`router_wifi`、`router_topology`、`router_info`、`router_diagnose`、`router_raw`，都标为只读。用途、支持的路由器和错误码见 [dsh-home-router 的说明](https://github.com/accors/dsh-home-router/tree/main/packages/dsh-home-router#readme)。

## 安全须知

- 登录失败不会自动重试；空闲 60 秒或客户端断开时退出登录，不占着路由器的管理会话。
- 只读限制只约束这组工具。如果助手还能执行命令或读文件，它能直接读到 `.env` 里的密码，不要批准它读这个文件。
- 设备名、MAC、内网 IP 会原样发给模型服务商；密码、账号、序列号、公网 IP 会打码。

## 许可

MIT
