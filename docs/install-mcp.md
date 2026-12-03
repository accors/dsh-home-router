# 安装 home-router-mcp（给 AI agent 的安装说明）

你是在帮用户安装家用路由器的 MCP 服务 `home-router-mcp`，让 AI 助手只读查询路由器。按下面的步骤做，每一步确认成功再继续。

## 硬性规则

- **不要在对话里索要或复述路由器密码**。密码由用户自己编辑 `.env` 文件填写；你不读取、不打印 `.env` 的内容，也不把密码写进 MCP 客户端的配置文件。
- 登录失败（`ROUTER_LOGIN_REJECTED`、`ROUTER_LOGIN_LOCKED`）后**不要重试**：路由器多次输错密码会锁定登录。请用户检查密码后再说。
- 不要修改路由器的任何设置，也不要用 SSH 或 Telnet 登录路由器。

## 1. 检查前提

- `node -v` 应为 22.18 或更高，`npx` 可用。
- 问清用户用的是哪个 MCP 客户端（Claude Code、Claude Desktop、Cursor、Cherry Studio 等）。如果用户用的是 DeepSeek Harness（dsh），改按 [install-dsh.md](install-dsh.md) 装插件版。

## 2. 配置路由器地址

创建 `~/.config/home-router/.env`（Windows 上是用户目录下的 `.config\home-router\.env`），只写地址和一个空的密码项：

```sh
ROUTER_URL=http://192.168.5.1
ROUTER_PASSWORD=
```

- 地址是路由器后台的地址。不知道的话，可以帮用户查默认网关（Linux `ip route show default`，macOS `route -n get default`，Windows `ipconfig`），在前面加 `http://`。
- 在 Linux、macOS 上执行 `chmod 600 ~/.config/home-router/.env`。
- 然后请用户自己打开这个文件，在 `ROUTER_PASSWORD=` 后面填上密码。品牌会自动识别，不用填。

## 3. 接入客户端

Claude Code：

```sh
claude mcp add home-router -- npx -y home-router-mcp
```

其他客户端在 MCP 配置里加这一项（Claude Desktop 是 `claude_desktop_config.json`，其他客户端按各自的位置），然后重启客户端：

```json
{ "mcpServers": { "home-router": { "command": "npx", "args": ["-y", "home-router-mcp"] } } }
```

配置里不要放 `ROUTER_PASSWORD`：客户端配置常被同步或分享，密码只放在 `.env`。

## 4. 验证

调用 `router_status`。返回里有 `wan_connected` 和 `driver` 就说明装好了。出错时按错误码处理：

| 错误码 | 处理 |
|---|---|
| `ROUTER_CONFIG` | 地址或密码没填，或格式不对（地址要以 `http://` 或 `https://` 开头） |
| `ROUTER_NETWORK` | 连不上路由器：确认地址能在浏览器里打开，以及这台电脑连着这个路由器 |
| `ROUTER_NOT_SUPPORTED` | 没能识别品牌：在 `.env` 里加 `ROUTER_DRIVER=`，可选 `zte`、`tplink`、`xiaomi`、`huawei`、`openwrt` |
| `ROUTER_LOGIN_REJECTED` | 密码不对。不要重试，请用户检查密码 |
| `ROUTER_LOGIN_LOCKED` | 路由器暂时锁定了登录，等几分钟再试 |
| `ROUTER_SESSION_BUSY` | 用户正在浏览器里登录着路由器后台，请用户先在浏览器里退出 |
