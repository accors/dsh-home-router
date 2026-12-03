# dsh-home-router

让 AI Agent 只读查询家用路由器的一组工具，按品牌适配。

| 包 | 说明 |
|---|---|
| [`packages/dsh-home-router`](packages/dsh-home-router) | DeepSeek Harness（dsh）插件，发布到 npm |
| [`packages/sample-kit`](packages/sample-kit) | 打码规则（以后还有样本格式、加解密、导入脚本），供插件和采集扩展共用；不单独发布 |

计划中：采集浏览器扩展、样本上传服务，见 [docs/collector-extension.md](docs/collector-extension.md)。

## 开发

```sh
pnpm install
pnpm test
pnpm run build
```

需要 Node.js 22.18+ 和 pnpm。

## 许可

MIT
