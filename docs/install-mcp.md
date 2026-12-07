# 安装 home-router-mcp（给 AI agent 的安装说明）

你是在帮用户安装家用路由器的 MCP 服务 `home-router-mcp`，让 AI 助手只读查询路由器。按下面的步骤做，每一步确认成功再继续。

## 硬性规则

- **不要在对话里索要或复述路由器密码**。密码由用户在设置网页里填写；你不读取、不打印 `.env` 的内容，也不把密码写进 MCP 客户端的配置文件。
- 登录失败（`ROUTER_LOGIN_REJECTED`、`ROUTER_LOGIN_LOCKED`）后**不要重试**：路由器多次输错密码会锁定登录。请用户检查密码后再说。
- 不要修改路由器的任何设置，也不要用 SSH 或 Telnet 登录路由器。

## 1. 检查前提

- `node -v` 应为 22.18 或更高，`npx` 可用。
- 问清用户用的是哪个 MCP 客户端（Claude Code、Claude Desktop、Cursor、Cherry Studio 等）。如果用户用的是 DeepSeek Harness（dsh），改按 [install-dsh.md](install-dsh.md) 装插件版。

## 2. 接入客户端

Claude Code：

```sh
claude mcp add home-router -- npx -y home-router-mcp
```

其他客户端在 MCP 配置里加这一项（Claude Desktop 是 `claude_desktop_config.json`，其他客户端按各自的位置），然后重启客户端：

```json
{ "mcpServers": { "home-router": { "command": "npx", "args": ["-y", "home-router-mcp"] } } }
```

配置里不要放 `ROUTER_PASSWORD`：客户端配置常被同步或分享，密码只放在 `.env`。

## 3. 让用户填地址和密码

用户在设置网页里填写，密码从浏览器直接存到运行 MCP 服务的这台机器上，不经过你。设置网页只监听这台机器的 `127.0.0.1`，所以先判断用户的浏览器和 MCP 服务是不是在同一台机器上：

- 是（MCP 客户端就装在用户正在用的电脑上）：按 3a 做。
- 不是（MCP 服务跑在 NAS、服务器或远程主机上，用户拿着另一台电脑或手机）：按 3b 做。设置网页的链接在用户的设备上直接打不开。

### 3a. 电脑本机

拿到设置网页链接有两种办法：

- 你已经能调用 `router_status`：调用它，报错里就有设置网页的链接。
- 你还不能调用（比如刚装好，客户端要重启或新开会话才加载工具）：在后台运行 `npx -y home-router-mcp setup`。它会打开浏览器并打印链接，等用户保存后自动退出，最多等 30 分钟。

把链接发给用户，请用户在浏览器里打开。页面会自动查找家里的路由器并填好地址，用户只需要填管理密码，点“保存并测试”。链接只能在这台电脑上打开，30 分钟内有效。等用户说保存成功再继续。

用户习惯自己改文件的话，也可以直接编辑 `~/.config/home-router/.env`（Windows 上是用户目录下的 `.config\home-router\.env`），写上 `ROUTER_URL=` 和 `ROUTER_PASSWORD=` 两行。

### 3b. NAS 或远程主机

在 MCP 服务所在的机器上，后台运行 `npx -y home-router-mcp setup --port 47391`（端口被占用就换一个 1024–65535 之间的）。它打印的链接形如 `http://127.0.0.1:47391/<令牌>/`。把下面两步和链接一起发给用户：

1. 在用户自己的电脑上开一个终端，运行下面的命令并保持它开着（`用户名@NAS地址` 换成用户平时 SSH 登录这台机器用的）：
   ```sh
   ssh -N -o ExitOnForwardFailure=yes -L 47391:127.0.0.1:47391 用户名@NAS地址
   ```
   两边的端口号必须和 `--port` 一样。如果 ssh 报端口被占用并退出，说明用户电脑上这个端口已有程序在用：停掉 setup，换一个端口重新运行 `setup --port`，ssh 命令里的两个端口也一起换。
2. 在这台电脑的浏览器里打开链接。地址保持 `127.0.0.1`，不要改成 `localhost`，否则页面会拒绝访问。之后和 3a 一样：页面会查找路由器，用户填管理密码，点“保存并测试”。保存成功后可以关掉 ssh 命令。

不用 `router_status` 报错里的链接：那个链接的端口每次随机，不方便提前建好转发。

用户手边只有手机时：

- 手机上的 SSH 应用如果支持本地端口转发（Local Port Forwarding），也能照上面的方法做：在应用里把手机的 47391 端口转发到这台机器的 `127.0.0.1:47391`，再用手机浏览器打开链接。iOS 会在应用切到后台后断开连接，一般要打开应用自己的后台保持选项；转发断了就重新打开再试。
- 更简单的办法：请用户用 SSH 登录这台机器，自己编辑 `~/.config/home-router/.env`，写上 `ROUTER_URL=` 和 `ROUTER_PASSWORD=` 两行，再运行 `chmod 600 ~/.config/home-router/.env`。密码由用户自己输入，你不要代填，也不要读取这个文件。

## 4. 验证

调用 `router_status`（当前会话还不能调用的话，请用户重启客户端或新开一个会话再试）。返回里有 `wan_connected` 和 `driver` 就说明装好了。出错时按错误码处理：

| 错误码 | 处理 |
|---|---|
| `ROUTER_CONFIG` | 地址或密码没填：报错里有设置网页的链接，发给用户；或格式不对（地址要以 `http://` 或 `https://` 开头） |
| `ROUTER_NETWORK` | 连不上路由器：确认地址能在浏览器里打开，以及这台电脑连着这个路由器 |
| `ROUTER_NOT_SUPPORTED` | 没能识别品牌：目前支持中兴、TP-Link/水星、小米/Redmi、华为、OpenWrt。确实是这些品牌的话，可以在 `.env` 里加一行 `ROUTER_DRIVER=`（`zte`、`tplink`、`xiaomi`、`huawei`、`openwrt`） |
| `ROUTER_LOGIN_REJECTED` | 密码不对。不要重试，请用户检查密码 |
| `ROUTER_LOGIN_LOCKED` | 路由器暂时锁定了登录，等几分钟再试 |
| `ROUTER_SESSION_BUSY` | 用户正在浏览器里登录着路由器后台，请用户先在浏览器里退出 |
| `INTERNAL` | 服务自身出错，返回里只有错误类型。详情在 MCP 服务日志（stderr）里，请用户查看客户端的 MCP 日志并报告问题 |
