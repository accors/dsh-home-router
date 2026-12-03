# firmware-kit

维护者工具：读取已经解包的路由器固件根文件系统，列出管理后台的页面和接口，标出读写和能提供哪类信息，结果放在 [`catalogs/`](../../catalogs)。只读文件，不执行固件里的程序。规则见 [docs/firmware-analysis.md](../../docs/firmware-analysis.md)。

支持 OpenWrt（新版 ubus 和旧版 Lua LuCI）、TP-Link / 水星、小米。

```sh
# 下载固件，用 unblob 或 unsquashfs 解包，然后：
node packages/firmware-kit/src/cli.ts analyze <根文件系统目录> \
  --url <下载地址> --sha256 <校验值> \
  --out catalogs/<品牌>/<固件名>.json
```

读写判断不了的接口记为 `unknown`，一律按写操作对待。
