# 梦回1995 房间中转（CloudBase）

标准联机的房间中转现由腾讯云 CloudBase（云开发）承接，协议与原先的 Cloudflare Worker（`server/room-worker.js`）保持兼容。游戏仍托管在 GitHub Pages，不迁移静态站。

## 环境与入口

- 环境别名：`jpcrm2528800`
- 环境 ID：`jpcrm2528800-d2gn2y85j9a2d680b`
- 地域：ap-shanghai
- 云函数名：`menghui1995-room`（Nodejs18.15，Event 类型）
- HTTP 触发：环境默认 HTTP 网关路由 `POST/GET/OPTIONS /room`
- 游戏 RELAY：`https://jpcrm2528800-d2gn2y85j9a2d680b-1462769606.ap-shanghai.app.tcloudbase.com/room`

不要修改同环境里已有的 `kejian-submit-report`、`accident-cockpit-sync` 函数或其触发器。

## 数据与安全

文档数据库集合（仅云函数管理端可读写，客户端不可直连）：

- `mh95_rooms`：房间状态（密码经 SHA-256 后作为 `_id`，令牌同样只存哈希）
- `mh95_room_limits`：按 IP + 分钟窗口的创建/加入限流

浏览器跨域：

- 云函数按与 Worker 相同的 Origin 白名单返回 CORS 头（`https://qinkaibao.github.io` 与 `https://menghui1995-xiaocun.r8ctsft66b.chatgpt.site`），不允许的来源会得到 403
- 体验版套餐下 `CreateAuthDomain` 会返回“当前套餐无法执行此操作”，因此环境安全域名里可能加不进 GitHub Pages 来源。本中转不走 CloudBase JS SDK，而是由云函数自己返回 CORS 头，因此游戏联机不依赖这条安全域名记录
- 网关还可能附加 `content-disposition: attachment` 等头，不影响浏览器 `fetch` 读取 JSON

## 重新部署

在仓库根目录、且已登录并可操作该环境的前提下：

1. 确认 `server/cloudbase/menghui1995-room/` 中有 `index.js` 与 `package.json`
2. 使用 CloudBase MCP / CLI 更新函数代码（只更新 `menghui1995-room`）：
   - 函数代码根目录传 `server/cloudbase`（工具会再拼上函数名子目录）
   - 运行时 Nodejs18.15，入口 `index.main`，等待依赖安装完成
3. 确认 HTTP 网关已开启、访问鉴权关闭，且默认 HTTP 域名下存在指向本函数的 `/room` 路由
4. 用 `Origin: https://qinkaibao.github.io` 自测 OPTIONS、GET，以及 `create` / `join` / `sync` / `leave`

源码目录布局：

```
server/cloudbase/menghui1995-room/index.js
server/cloudbase/menghui1995-room/package.json
```
