# dsh-home-router

让 AI Agent 只读查询家用路由器的一组工具，按品牌适配：中兴（ZTE），以及实验性的 TP-Link/水星、小米/Redmi、华为、OpenWrt；可作为 MCP 服务接入任何支持 MCP 的客户端，也可作为 DeepSeek Harness（dsh）插件使用。

| 包 | 说明 |
|---|---|
| [`packages/router-mcp`](packages/router-mcp) | MCP 服务（`home-router-mcp`），发布到 npm |
| [`packages/dsh-home-router`](packages/dsh-home-router) | DeepSeek Harness（dsh）插件，发布到 npm |
| [`packages/router-core`](packages/router-core) | 品牌驱动、自动识别、配置读取和工具定义，供 MCP 服务和 dsh 插件共用；不单独发布 |
| [`packages/collector-extension`](packages/collector-extension) | 浏览器扩展“路由器后台接口导出”（Home Router API Exporter；Chrome、Edge、Firefox）：录制路由器后台的接口、打码、导出样本包 |
| [`packages/firmware-kit`](packages/firmware-kit) | 维护者工具：从解包后的固件里提取页面和接口清单（读写、信息类别），结果放在 [`catalogs/`](catalogs) |
| [`packages/sample-kit`](packages/sample-kit) | 打码器、样本格式、ZIP 打包（以后还有加解密、导入脚本），供驱动核心和浏览器扩展共用；不单独发布 |

计划中：样本上传服务，见 [docs/collector-extension.md](docs/collector-extension.md)。

## 让 AI 帮你安装

把下面一句复制给你的 AI 助手：

- dsh 插件：`请按 https://github.com/accors/dsh-home-router/blob/main/docs/install-dsh.md 安装并配置 dsh-home-router`
- MCP 服务：`请按 https://github.com/accors/dsh-home-router/blob/main/docs/install-mcp.md 安装并配置 home-router-mcp`

助手会让你自己填路由器密码，不会在对话里问你要。

## 开发

```sh
pnpm install
pnpm test
pnpm run build
```

需要 Node.js 22.18+ 和 pnpm。

## 许可

MIT
