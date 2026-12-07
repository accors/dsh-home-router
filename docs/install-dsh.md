# 安装 dsh-home-router（给 AI agent 的安装说明）

你是在帮用户给 DeepSeek Harness（dsh）安装家用路由器插件 `dsh-home-router`。按下面的步骤做，每一步确认成功再继续。

## 硬性规则

- **不要在对话里索要或复述路由器密码**。密码由用户在 dsh 设置页或本机的设置网页里填写；你不读取、不打印 `.env` 的内容。
- 登录失败（`ROUTER_LOGIN_REJECTED`、`ROUTER_LOGIN_LOCKED`）后**不要重试**：路由器多次输错密码会锁定登录。请用户检查密码后再说。
- 不要修改路由器的任何设置，也不要用 SSH 或 Telnet 登录路由器。

## 1. 检查前提

- `node -v` 应为 22.18 或更高。
- `dsh --version` 应为 0.2.x。没装 dsh 的话先停下，告诉用户这个插件需要 dsh；如果用户用的是 Claude Code、Cursor 等客户端，改按 [install-mcp.md](install-mcp.md) 装 MCP 版。
- 问清用户平时用哪种 dsh：网页版或桌面版对应 profile `web`，终端界面对应 `tui`，`dsh headless` 对应 `headless`。

## 2. 安装

```sh
dsh plugin --profile <profile> add dsh-home-router
```

装好后请用户重启 dsh。网页版和桌面版也可以在 dsh 的“插件”页按包名 `dsh-home-router` 安装。

## 3. 配置

**网页版、桌面版**：请用户打开 dsh 的“插件”页，在 `dsh-home-router` 一行点“配置”，自己填写：

- 管理地址：路由器后台的地址，如 `http://192.168.5.1`。不知道的话，可以帮用户查默认网关（Linux `ip route show default`，macOS `route -n get default`，Windows `ipconfig`），在前面加 `http://`。
- 管理密码：用户自己填，保存后存进 dsh 的凭据存储。
- 路由器类型保持“自动识别”即可。

**终端界面、headless**：没有设置页，用本机的设置网页。在 dsh 里调用一次 `router_status`，报错里有设置网页的链接；或者在后台运行 `npx -y home-router-mcp setup`，它会打开浏览器并打印链接，用户保存后自动退出。把链接发给用户，页面会自动查找路由器并填好地址，用户填管理密码，点“保存并测试”。链接只能在这台电脑上打开，30 分钟内有效。dsh 跑在 NAS 或远程主机上、用户的浏览器在另一台设备上时，按 [install-mcp.md 的 3b](install-mcp.md#3b-nas-或远程主机) 用 `setup --port` 加 SSH 端口转发。

## 4. 验证

让 dsh 里的 agent 调用 `router_status`。返回里有 `wan_connected` 和 `driver` 就说明装好了。出错时按错误码处理：

| 错误码 | 处理 |
|---|---|
| `ROUTER_CONFIG` | 地址或密码没填（终端界面、headless 下报错里有设置网页的链接，发给用户），或格式不对（地址要以 `http://` 或 `https://` 开头） |
| `ROUTER_NETWORK` | 连不上路由器：确认地址能在浏览器里打开，以及这台电脑连着这个路由器 |
| `ROUTER_NOT_SUPPORTED` | 没能识别品牌：在配置里手动选路由器类型；目前支持中兴、TP-Link/水星、小米/Redmi、华为、OpenWrt |
| `ROUTER_LOGIN_REJECTED` | 密码不对。不要重试，请用户检查密码 |
| `ROUTER_LOGIN_LOCKED` | 路由器暂时锁定了登录，等几分钟再试 |
| `ROUTER_SESSION_BUSY` | 用户正在浏览器里登录着路由器后台，请用户先在浏览器里退出 |

最后告诉用户：dsh 右侧边栏有一个“路由器”标签页，可以直接看在线设备和网速。
