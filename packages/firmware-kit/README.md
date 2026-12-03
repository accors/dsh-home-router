# firmware-kit

维护者用的命令行工具：读取**已经解包**的路由器固件根文件系统，列出管理后台的页面和接口，标出每个接口是读还是写、能提供插件需要的哪类信息。没有设备也能先做出一个型号的大部分适配；真机上的数值含义和登录行为，再由用户样本（采集扩展）确认。

工具只读文件，不执行固件里的任何程序，也不会顺着符号链接读到目录外面。使用规则见 [catalogs/README.md](../../catalogs/README.md)。

## 用法

```sh
# 1. 下载固件，记下下载地址和 SHA-256
# 2. 用现成的开源工具解包，例如 unblob（推荐）或 unsquashfs，得到根文件系统目录
# 3. 分析
node packages/firmware-kit/src/cli.ts analyze <根文件系统目录> \
  --url <下载地址> --sha256 <校验值> \
  --out catalogs/<品牌>/<固件名>.json
```

终端里会打印摘要：页面数、接口数（读 / 写 / 两者 / 未知），以及 6 类信息分别由哪些读接口提供。

## 支持的后台类型

| 类型 | 识别依据 | 读写判断 | 状态 |
|---|---|---|---|
| OpenWrt（JavaScript 版 LuCI，19.07 起） | `usr/share/rpcd/acl.d`、`usr/share/luci/menu.d` | rpcd 权限配置里的 read / write | 已完成，用 OpenWrt 25.12.6 验证 |
| 老式 LuCI（Lua 控制器） | `usr/lib/lua/luci/controller` | 待定 | 计划中：小米、TP-Link |

`access` 为 `unknown` 的接口（固件提供、但权限配置里没有出现）一律按写操作对待。
