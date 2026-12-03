# dsh-home-router

让 AI Agent 只读查询家用路由器的一组工具，按品牌适配。

| 包 | 说明 |
|---|---|
| [`packages/dsh-home-router`](packages/dsh-home-router) | DeepSeek Harness（dsh）插件，发布到 npm |
| [`packages/collector-extension`](packages/collector-extension) | 样本采集浏览器扩展（Chrome、Edge、Firefox）：录制路由器后台的接口、打码、导出样本包 |
| [`packages/firmware-kit`](packages/firmware-kit) | 维护者工具：从解包后的固件里提取页面和接口清单（读写、信息类别），结果放在 [`catalogs/`](catalogs) |
| [`packages/sample-kit`](packages/sample-kit) | 打码器、样本格式、ZIP 打包（以后还有加解密、导入脚本），供插件和采集扩展共用；不单独发布 |

计划中：样本上传服务，见 [docs/collector-extension.md](docs/collector-extension.md)。

## 开发

```sh
pnpm install
pnpm test
pnpm run build
```

需要 Node.js 22.18+ 和 pnpm。

## 许可

MIT
