# koishi-plugin-p-setu

**2.3.0（待发布）** · [更新日志](CHANGELOG.md) · [问题反馈](https://github.com/SunflowerYuuka/koishi-plugin-p-setu/issues) · [MIT 许可证](LICENSE)

Koishi 图片检索插件。支持多标签、画师 UID、AI 作品过滤、P 点结算和队列管理。默认使用 Base64 传图，适合 Koishi 与 NapCat 分别部署在不同容器的场景。

## 从源码构建与部署

使用 Node.js 20 或更高版本。在仓库根目录依次执行：

```sh
npm install --ignore-scripts
npm run build
npm test
```

源码入口为 `src/index.ts`，构建后的 `lib/index.js` 可直接部署。请确认 Koishi 环境已安装兼容的 `sharp`，启用数据库和 Puppeteer 服务，并通过 `p-qiandao` 等插件为用户建立 P 点账户。

已有安装可先备份插件和配置，将构建产物覆盖到 Koishi 应用目录下的 `node_modules/koishi-plugin-p-setu/lib/index.js`，重启 Koishi 并刷新 WebUI。插件市场更新或重装依赖可能覆盖手动部署的文件。升级后请核对价格、管理员、白名单和下载超时。

## 常用指令

| 指令 | 说明 |
| --- | --- |
| `p-setu [标签...]` | 默认取图指令。用空格分隔多个标签，例如 `p-setu 风景 星空`。 |
| `p-setu -e` / `p-setu -a` | 排除 AI 作品 / 仅搜索 AI 作品。不指定时混合搜索。 |
| `p-setu -u 123456` | 指定画师 UID，可与标签组合。 |
| `p-setu -r` | 仅在允许的会话中请求 R18 模式。 |
| `p-setu-queue` | 查询队列状态、个人位置及等待时间。 |
| `p-setu-cancel` | 取消本人尚未开始的任务，不中断执行中的任务。 |
| `p-setu-pause` / `p-setu-resume` | 管理员暂停或恢复后续任务。 |
| `p-setu-clear` | 管理员清空等待任务，不中断正在处理的任务。 |

取图指令仅注册 `p-setu`，不预设别名。如需其他触发词，请在 Koishi 控制台的指令管理中自行添加别名。

**退款指令**：`p-return [目标]`（别名：`退款`、`姐姐，图没啦！`）。管理员可指定 @用户或 QQ 号；默认使用本会话最近记录的结算对象。非管理员调用会受到 P 点惩罚。

## 配置示例

在 Koishi WebUI 中点击对应分组的「展开以编辑」，也可参考以下 YAML。管理员和群聊 ID 应填写为字符串。

```yaml
plugins:
  p-setu:
    basic:
      price: 500
      enableTags: true
      loliconApiNum: 5
      outputLogs: true
      mergeBalance: false
    access:
      adminUsers: []
      blockingWord: []
      r18Whitelist: []
      mixWhitelist: []
      allowPrivateR18: false
    download:
      sendMode: base64
      precheck: false
      proxySource: i.pixiv.re
      fallbackProxies: [i.pixiv.cat]
      imageDownloadTimeout: 90000
    retry:
      enableFallback: true
      retryCount: 1
      retryDelay: 1000
      rotateAllProxies: true
    render:
      renderTimeout: 30000
    cache:
      deleteCache: true
      deleteCacheDelay: 60
    refund:
      punishment: 250
    queue:
      enabled: true
      concurrency: 1
      maxQueueSize: 20
      maxUserTasks: 1
      maxChannelTasks: 5
      taskInterval: 2000
      queueTimeout: 600
      notifyQueue: true
      notifyStart: true
      notifyTimeout: true
      showQueueStats: true
      checkDatabaseBusy: false
```

### 发送与结算

- `download.sendMode` 可选 `base64`（默认）或 `file`。前者发送图片数据，不需要 NapCat 读取 Koishi 文件。后者发送本地文件地址，两个容器必须能通过**相同的绝对路径**读取同一文件。出现 `ENOENT` 时先检查挂载，或切回 `base64`。
- `basic.mergeBalance` 默认 `false`：图片发送成功后扣费，再单独 @ 用户发送实际余额。设为 `true` 时，图片和**预计余额**合并发送，实际扣费仍在发图取得有效回执后进行。如果期间有其他积分变动，预计余额可能与最终余额不同。
- 排队、取消、排队超时、下载失败或没有有效发送回执不扣费。回执表示适配器已确认发送，不保证所有客户端都能看到图片。遇到结算异常，应先核对余额再决定是否退款。

### 下载、渲染与缓存

- `download.precheck` 默认 `false`，直接下载并解码验证。开启后先发送 `HEAD`，失败时改用 `Range` 请求预检。预检成功不代表完整下载一定成功。
- `download.proxySource` 是主反代，备用域名填入 `download.fallbackProxies`，只写域名，不含协议和路径。禁用备用反代请设置 `retry.enableFallback: false`。
- `retry.retryCount` 是每个域名的**额外**重试次数，设为 `0` 时每个域名仅尝试一次。`retry.retryDelay` 为两次尝试间隔（毫秒）。主站尝试耗尽后，`rotateAllProxies` 开启时按顺序尝试备用域名，关闭时随机选择一个。成功即停止。
- 下载超时 `imageDownloadTimeout` 按单次请求计算，渲染等待超时 `renderTimeout` 单独设置，单位均为毫秒。Puppeteer 渲染失败时尝试 Sharp。缓存目录需可写；`deleteCacheDelay` 的单位为秒。

### 队列与数据库忙碌状态

同一插件实例的群聊和私聊共享内存队列，默认单并发、先进先出。`maxQueueSize` 仅计算等待任务，个人和会话上限包含执行中的任务。`taskInterval` 使用毫秒，`queueTimeout` 使用秒且只计算等待时间。重启或重载会清空等待任务，不会在不同进程间同步排队位置。

`queue.checkDatabaseBusy` 默认 `false`。开启后，若新请求发现当前会话已处于 `ing`，则提示忙碌并结束该请求，不扣费、不自动重试。自发现忙碌起等待 60 秒，若仍是同一次任务的锁，则强制恢复为 `over`；已结束或换成新任务则不操作。计时不占用队列并发槽，重载插件会取消计时。

此版本为 `p_setu` 增加 `busyToken` 字段以识别任务。请允许数据库同步表结构，多实例应同时升级。**强制解锁不会停止原任务**，耗时较长时可能出现同会话并行处理；单实例建议保持关闭。

### 权限与日志

默认仅允许普通模式。`access.r18Whitelist`、`access.mixWhitelist` 分别配置限定模式和混合模式群聊；`access.allowPrivateR18` 单独控制私聊。请遵守 API、平台及当地使用规则。排查超时可开启 `basic.outputLogs` 查看下载、渲染、发送和结算阶段；提交问题前请隐去用户 ID、群号和敏感请求参数。
