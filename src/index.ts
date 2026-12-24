const { Schema, h, $ } = require('koishi');
const { pathToFileURL } = require('url');
const sharp = require('sharp');
const fs = require('fs/promises');
const { existsSync, mkdirSync } = require('fs');
const path = require('path');

export const name = 'p-setu';

export const inject = ['database', 'puppeteer'];

export const usage = `
- **指令：p-setu [tag...]**

    别名：涩图，色图

    支持多个标签，请使用空格分隔。例如：\`涩图 猫耳 女仆\`

    参数：

    -e, --exai   排除AI作品 (excludeAI=true)

    -a, --ai     搜索AI作品 (excludeAI=false)

    -u, --uid    指定画师UID

    -r           请求R18涩图 (需要群聊在白名单内)

    *不加 -e 或 -a 时，默认同时搜索AI和非AI作品*

- **指令：p-return [target]**

    别名：退款

    给上一个或指定的用户退款（例如图没发出来）需要管理员权限
`;

const queueDefaults = {
  enabled: true, concurrency: 1, maxQueueSize: 20, maxUserTasks: 1, maxChannelTasks: 5,
  taskInterval: 2000, queueTimeout: 600, notifyQueue: true, notifyStart: true,
  notifyTimeout: true, showQueueStats: true
};

// 分组字段优先，其次是旧版扁平配置；最后补默认值，避免覆盖旧白名单和价格。
const groupKeys = {
  basic: ["mergeBalance","price","enableTags","loliconApiNum","outputLogs"],
  access: ["adminUsers","blockingWord","r18Whitelist","mixWhitelist","allowPrivateR18"],
  download: ["precheck","sendMode","proxySource","fallbackProxies","fallbackProxy","imageDownloadTimeout"],
  retry: ["enableFallback","retryCount","retryDelay","rotateAllProxies"],
  render: ["renderTimeout"],
  cache: ["deleteCache","deleteCacheDelay"],
  refund: ["punishment"]
};
const defaults = {
  "mergeBalance": false,
  "sendMode": "base64",
  "precheck": false,
  "price": 500,
  "enableTags": true,
  "loliconApiNum": 5,
  "outputLogs": true,
  "adminUsers": [],
  "blockingWord": [],
  "r18Whitelist": [],
  "mixWhitelist": [],
  "allowPrivateR18": false,
  "proxySource": "i.pixiv.re",
  "fallbackProxies": [],
  "fallbackProxy": "i.pixiv.cat",
  "imageDownloadTimeout": 90000,
  "enableFallback": true,
  "retryCount": 1,
  "retryDelay": 1000,
  "rotateAllProxies": true,
  "renderTimeout": 30000,
  "deleteCache": true,
  "deleteCacheDelay": 60,
  "punishment": 250
};

const form = Schema.object({
  basic: Schema.object({
    mergeBalance: Schema.boolean().default(false).description('将预计余额与图片合并发送；关闭时结算后单独发送实际余额'),
    price: Schema.number().min(0).step(1).default(defaults.price).description('一张涩图的价格（P点）'),
    enableTags: Schema.boolean().default(defaults.enableTags).description('是否在发送图片时附带详细Tag信息'),
    loliconApiNum: Schema.number().min(1).max(20).default(defaults.loliconApiNum).description('每次向Lolicon API请求的图片数量，范围为1到20。'),
    outputLogs: Schema.boolean().default(defaults.outputLogs).description('是否在控制台输出详细日志')
  }).description('① 基础设置'),
  access: Schema.object({
    adminUsers: Schema.array(Schema.string()).default(defaults.adminUsers).description('管理员用户ID列表'),
    blockingWord: Schema.array(Schema.string()).default(defaults.blockingWord).description('屏蔽词列表（包含这些词的请求将被拒绝）'),
    r18Whitelist: Schema.array(Schema.string()).default(defaults.r18Whitelist).description('R18模式白名单群聊ID'),
    mixWhitelist: Schema.array(Schema.string()).default(defaults.mixWhitelist).description('混合模式白名单群聊ID'),
    allowPrivateR18: Schema.boolean().default(defaults.allowPrivateR18).description('是否允许在私聊中搜索R18图片（开启后私聊等同于混合白名单）')
  }).description('② 权限与内容管理').collapse(),
  download: Schema.object({
    sendMode: Schema.union([Schema.const('base64').description('Base64（跨容器推荐）'), Schema.const('file').description('本地文件（需共享路径）')]).default('base64').description('发送方式'),
    precheck: Schema.boolean().default(false).description('下载前检查链接：HEAD 失败后尝试 Range'),
    proxySource: Schema.string().default(defaults.proxySource).description('图片反代服务，可选：i.pixiv.re, i.pixiv.cat。留空则返回原始i.pximg.net地址。'),
    fallbackProxies: Schema.array(Schema.string()).default(defaults.fallbackProxies).description('按顺序填写域名，不含协议或路径。列表为空时沿用旧版备用域名（默认 i.pixiv.cat）；如需禁用，请关闭启用备用反代。'),
    fallbackProxy: Schema.string().default(defaults.fallbackProxy).hidden(),
    imageDownloadTimeout: Schema.number().min(1000).default(defaults.imageDownloadTimeout).description('每次下载超时（毫秒）')
  }).description('③ 反代与下载设置').collapse(),
  retry: Schema.object({
    enableFallback: Schema.boolean().default(defaults.enableFallback).description('启用备用反代'),
    retryCount: Schema.number().min(0).max(10).step(1).default(defaults.retryCount).description('每个域名额外重试次数，0 表示仅尝试一次'),
    retryDelay: Schema.number().min(0).max(60000).step(1).default(defaults.retryDelay).description('两次下载尝试之间的等待时间（毫秒），含切换域名'),
    rotateAllProxies: Schema.boolean().default(defaults.rotateAllProxies).description('按顺序轮询所有备用反代；关闭后随机选一个备用域名')
  }).description('④ 重试与故障转移').collapse(),
  render: Schema.object({
    renderTimeout: Schema.number().min(1000).default(defaults.renderTimeout).description('等待渲染超时（毫秒）')
  }).description('⑤ 图片渲染设置').collapse(),
  cache: Schema.object({
    deleteCache: Schema.boolean().default(defaults.deleteCache).description('是否在发送后自动删除缓存图片（缓存图片仅用作留存，不复用）'),
    deleteCacheDelay: Schema.number().default(defaults.deleteCacheDelay).description('发送后延迟多少秒删除缓存图片')
  }).description('⑥ 缓存管理').collapse(),
  refund: Schema.object({
    punishment: Schema.number().default(defaults.punishment).description('冒充管理员退款的惩罚扣除点数')
  }).description('⑦ 退款与惩罚设置').collapse(),
  queue: Schema.object({
    checkDatabaseBusy: Schema.boolean().default(false).description('检查数据库忙碌状态；遇到忙碌会话后，60 秒后强制释放同一把锁（长任务可能重叠）'),
    enabled: Schema.boolean().default(queueDefaults.enabled).description('启用全局内存队列，重载时清空等待任务'),
    concurrency: Schema.number().min(1).max(10).step(1).default(1).description('同时处理任务数，同一用户或会话串行'),
    maxQueueSize: Schema.number().min(1).max(500).step(1).default(20).description('最大等待任务数，不含执行中'),
    maxUserTasks: Schema.number().min(1).step(1).default(1).description('每人任务上限，含执行中'),
    maxChannelTasks: Schema.number().min(1).step(1).default(5).description('每个会话任务上限，含执行中'),
    taskInterval: Schema.number().min(0).max(60000).step(1).default(2000).description('每个处理槽完成后的冷却时间（毫秒）'),
    queueTimeout: Schema.number().min(1).max(86400).step(1).default(600).description('最长排队时间（秒），不含执行时间'),
    notifyQueue: Schema.boolean().default(true).description('入队时通知位置'),
    notifyStart: Schema.boolean().default(true).description('等待结束时通知开始处理'),
    notifyTimeout: Schema.boolean().default(true).description('排队超时通知'),
    showQueueStats: Schema.boolean().default(true).description('向用户显示全局任务数量和阶段')
  }).description('⑧ 全局队列设置').collapse()
});

// Normalize legacy keys before Schemastery supplies nested defaults. Keep the
// original schema metadata visible to the WebUI and do not mutate input.
export const Config = new Proxy(form, {
  apply(target, receiver, [input, ...args]) {
    const data = { ...input };
    for (const [group, keys] of Object.entries(groupKeys)) {
      const fields = { ...data[group] };
      for (const key of keys) if (fields[key] === undefined && data[key] !== undefined) fields[key] = data[key];
      data[group] = fields;
    }
    return Reflect.apply(target, receiver, [data, ...args]);
  }
});

export async function apply(ctx, raw) {
  const cfg: Record<string, any> = {};
  for (const [group, keys] of Object.entries(groupKeys)) {
    for (const key of keys) cfg[key] = raw[group]?.[key] ?? raw[key] ?? defaults[key];
  }
  ctx.model.extend('p_system', {
    id: 'unsigned',
    userid: 'string',
    p: 'integer'
  }, { autoInc: true });

  ctx.model.extend('p_setu', {
    id: 'unsigned',
    channelid: 'string',
    r18: 'integer',
    src: 'string',
    stage: 'string',
    busyToken: { type: 'string', initial: '' },
    same_user_time: 'integer'
  }, { autoInc: true });

  const logger = ctx.logger('p-setu');

  const tempDir = path.join(__dirname, 'temp');
  if (!existsSync(tempDir)) {
    try {
      mkdirSync(tempDir, { recursive: true });
    } catch (e) {
      logger.warn('无法创建缓存目录，请检查文件夹权限');
    }
  }

  ctx.i18n.define('zh-CN', require('./locales/zh-CN.yml'));

  const q = { ...queueDefaults, ...raw.queue };
  const pendingUnlocks = new Set<string>();
  function scheduleUnlock(channelid: string, busyToken: string) {
    const key = JSON.stringify([channelid, busyToken]);
    if (!q.checkDatabaseBusy || pendingUnlocks.has(key)) return;
    pendingUnlocks.add(key);
    ctx.setTimeout(async () => {
      try {
        if (disposed) return;
        const result = await ctx.database.set('p_setu', { channelid, stage: 'ing', busyToken },
          { stage: 'over', busyToken: '' });
        if (result?.matched) logger.warn('会话 ' + channelid + ' 持续忙碌，等待 60 秒后已强制解锁');
      } catch (err) {
        logger.warn('数据库强制解锁失败：' + err.message);
      } finally {
        pendingUnlocks.delete(key);
      }
    }, 60000);
  }
  const waiting = [], active = new Set<any>();
  let paused = false, disposed = false, cooling = 0, sequence = 0;
  const age = time => Math.floor((Date.now() - time) / 1000) + '秒';
  const logTask = (job, text) => {
    if (cfg.outputLogs) logger.info(`[队列 #${job.id}] ${text}，处理 ${active.size}，等待 ${waiting.length}`);
  };
  function status(session) {
    if (!q.enabled) return '全局队列未启用';
    const lines = [`全局队列：${paused ? '已暂停' : '运行中'}`];
    if (q.showQueueStats) {
      lines.push(`当前处理：${active.size}/${q.concurrency}｜等待：${waiting.length}/${q.maxQueueSize}`);
      for (const job of active) lines.push(`#${job.id} ${job.phase}（${age(job.start)}）`);
    }
    const own = [...active].filter(j => j.user === session.userId).map(j => `我的任务 #${j.id}：${j.phase}`);
    waiting.forEach((j, i) => {
      if (j.user === session.userId) own.push(`我的任务 #${j.id}：排队第 ${i + 1} 位，前方等待 ${i} 个，已等待 ${age(j.created)}`);
    });
    return [...lines, ...(own.length ? own : ['当前没有我的任务'])].join('\n');
  }
  function notify(job, message) {
    Promise.resolve().then(() => job.session.send(String(h('at', { id: job.user })) + ' ' + message))
      .catch(err => logger.warn('队列提示发送失败：' + err.message));
  }
  function removeWaiting(job, reason, message?) {
    const index = waiting.indexOf(job);
    if (index < 0) return;
    waiting.splice(index, 1);
    job.cancelTimer?.();
    logTask(job, reason);
    job.resolve(message);
  }
  function pump() {
    while (!paused && !disposed && waiting.length && active.size + cooling < q.concurrency) {
      const job = waiting[0];
      // 严格 FIFO，不越过同一用户或会话的队首任务。
      if ([...active].some(j => j.user === job.user || j.channel === job.channel)) return;
      waiting.shift();
      job.cancelTimer?.();
      active.add(job);
      job.start = Date.now();
      job.phase = '检查余额';
      logTask(job, '开始，已等待 ' + age(job.created));
      if (q.enabled && (job.queued ? q.notifyStart : q.notifyQueue)) {
        notify(job, (job.queued ? '轮到君啦！' : '') + '正在处理图片~' +
          (q.showQueueStats ? ` 当前处理：${active.size}｜等待：${waiting.length}` : ''));
      }
      execute(job).then(job.resolve, err => {
        logger.error(`任务 #${job.id} 异常：${err.message}`);
        job.resolve('任务异常，请核对余额。');
      });
    }
  }
  async function execute(job) {
    try {
      const [account] = await ctx.database.get('p_system', { userid: job.user });
      if (!account || account.p < cfg.price) return job.session.text('.no-enough-p2');
      return await job.run(job);
    } finally {
      active.delete(job);
      logTask(job, '结束，耗时 ' + age(job.start));
      if (!disposed && q.enabled && q.taskInterval) {
        cooling++;
        ctx.setTimeout(() => { cooling--; pump(); }, q.taskInterval);
      }
      pump();
    }
  }
  function enqueue(session, run) {
    if (disposed) return;
    const user = session.userId, channel = session.channelId;
    const tasks = [...active, ...waiting];
    const job: any = { id: ++sequence, user, channel, session, run, created: Date.now() };
    if (!q.enabled) {
      if (tasks.some(j => j.user === user || j.channel === channel)) return session.text('.please-wait');
      active.add(job);
      job.start = Date.now();
      return execute(job);
    }
    if (tasks.filter(j => j.user === user).length >= q.maxUserTasks) return '已有任务，达到个人上限。\n' + status(session);
    if (tasks.filter(j => j.channel === channel).length >= q.maxChannelTasks) return '本会话任务已达上限，未扣费。';
    if (waiting.length >= q.maxQueueSize) return '全局队列已满，未扣费。\n' + status(session);
    return new Promise<any>(resolve => {
      job.resolve = resolve;
      waiting.push(job);
      pump();
      if (!waiting.includes(job)) return;
      job.queued = true;
      logTask(job, '入队');
      job.cancelTimer = ctx.setTimeout(() => {
        removeWaiting(job, '排队超时', q.notifyTimeout ? '排队超时，已移出队列，未扣费。' : undefined);
        pump();
      }, q.queueTimeout * 1000);
      if (q.notifyQueue) notify(job, '已加入排队，发送「取消排队」可退出。\n' + status(session));
    });
  }
  ctx.on('dispose', () => {
    disposed = true;
    for (const job of [...waiting]) removeWaiting(job, '插件卸载');
  });
  ctx.command('p/p-setu-queue').alias('涩图队列', '我的排队').action(({ session }) => status(session));
  ctx.command('p/p-setu-cancel').alias('取消排队').action(({ session }) => {
    const jobs = waiting.filter(j => j.user === session.userId);
    for (const job of jobs) removeWaiting(job, '用户取消');
    pump();
    return jobs.length ? `已取消自己的 ${jobs.length} 个等待任务，未扣费。` : '没有可取消的等待任务。';
  });
  for (const [key, name] of [['pause','暂停'], ['resume','恢复'], ['clear','清空']]) {
    ctx.command('p/p-setu-' + key).alias(name + '涩图队列').action(({ session }) => {
      if (!cfg.adminUsers.includes(session.userId)) return '仅管理员可操作。';
      if (!q.enabled) return '全局队列未启用';
      if (key === 'clear') {
        const count = waiting.length;
        for (const job of [...waiting]) removeWaiting(job, '管理员清空', '队列已清空，未扣费。');
        return `已清空 ${count} 个等待任务，不影响处理中的任务。`;
      }
      paused = key === 'pause';
      pump();
      return `已${name}全局队列。`;
    });
  }
  const retries = cfg.retryCount ?? 1;
  const delay = cfg.retryDelay ?? 1000;
  const configured = cfg.fallbackProxies?.length ? cfg.fallbackProxies : [cfg.fallbackProxy ?? 'i.pixiv.cat'];
  const backups = [...new Set(configured.map(v => v.trim().toLowerCase()).filter(v =>
    /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(v)))];
  if (cfg.outputLogs) {
    logger.success('p-setu v2.3.0 已加载，发送方式：' + cfg.sendMode);
    logger.info('主反代：' + (cfg.proxySource || '原站') + '，备用数：' + backups.length +
      '，启用备用：' + cfg.enableFallback + '，全轮询：' + cfg.rotateAllProxies +
      '，额外重试：' + retries + '，间隔：' + delay + ' ms');
  }
  async function downloadImage(url) {
    const primary = new URL(url);
    let candidates = cfg.enableFallback === false ? [] : backups.filter(host => host !== primary.hostname);
    if (cfg.rotateAllProxies === false && candidates.length) {
      candidates = [candidates[Math.floor(Math.random() * candidates.length)]];
    }
    const mirrors = candidates.map(host => {
      const alternate = new URL('https://' + host);
      alternate.pathname = primary.pathname;
      return alternate;
    });
    const sources = [primary, ...mirrors].flatMap(source => Array(retries + 1).fill(source));
    for (const [i, source] of sources.entries()) {
      const start = Date.now();
      const label = `下载 ${source.host} 第 ${i + 1}/${sources.length} 次`;
      if (cfg.outputLogs) logger.info(label);
      try {
        if (cfg.precheck) {
          const timeout = cfg.imageDownloadTimeout;
          try {
            await ctx.http.head(source.href, { timeout });
          } catch {
            await ctx.http.get(source.href, { timeout, headers: { Range: 'bytes=0-0' }, responseType: 'arraybuffer' });
          }
        }
        const data = await ctx.http.get(source.href, { responseType: 'arraybuffer', timeout: cfg.imageDownloadTimeout });
        const png = await sharp(Buffer.from(data)).png().toBuffer();
        if (cfg.outputLogs) logger.success(`${label} 成功，${data.byteLength} 字节，耗时 ${Date.now() - start} ms`);
        return png;
      } catch (err) {
        logger.warn(`${label} 失败，耗时 ${Date.now() - start} ms：${err.message}`);
        if (i === sources.length - 1) throw err;
        if (delay) await ctx.sleep(delay);
      }
    }
  }

ctx.command('p/p-setu [...tags]')
  .alias('涩图', '色图', 'setu')
  .option('r18', '-r')
  .option('exai', '-e')
  .option('ai', '-a')
  .option('uid', '-u <uid:string>')
  .action(async ({ session, options }, ...tags) => {
      const USERID = session.userId;

      const CHANNELID = session.channelId;

      const usersdata = await ctx.database.get('p_system', { userid: USERID });
      if (usersdata.length === 0) return session.text('.account-notExists');

      const saving = usersdata[0].p;
      if (saving < cfg.price) {
        await session.sendQueued(h('at', { id: USERID }) + session.text('.no-enough-p1'));
        await session.sendQueued(session.text('.no-enough-p2'));
        return null;
      }

      if (tags.length > 0) {
        const blocked = tags.find(t => cfg.blockingWord?.includes(t));
        if (blocked) return session.text('.blocked-tag', [blocked]);
      }

      const isPrivate = session.isDirect || !session.guildId;
      let r18_config = 0;

      if (isPrivate) {
        if (cfg.allowPrivateR18) {
          r18_config = 2;
        }
      } else {
        if (cfg.r18Whitelist.includes(CHANNELID)) {
          r18_config = 1;
        } else if (cfg.mixWhitelist.includes(CHANNELID)) {
          r18_config = 2;
        }
      }

      if (options.r18) {
        if (r18_config === 0) {
          return isPrivate ? session.text('.r18-disabled-private') : session.text('.r18-disabled');
        }
        r18_config = 1;
      }

      let url = `https://api.lolicon.app/setu/v2?size=regular&num=${cfg.loliconApiNum}&r18=${r18_config}`;

      if (options.exai) url += '&excludeAI=true';
      else if (options.ai) url += '&excludeAI=false';

      if (tags.length > 0) {
        const tagQuery = tags.map(t => `tag=${encodeURIComponent(t)}`).join('&');
        url += `&${tagQuery}`;
      }

      if (options.uid) {
        url += `&uid=${encodeURIComponent(options.uid)}`;
      }

      if (cfg.proxySource) {
        url += `&proxy=${encodeURIComponent(cfg.proxySource)}`;
      } else {
        url += `&proxy=`;
      }

      return enqueue(session, async job => {
      if (cfg.outputLogs) logger.info(`请求 API: ${url}`);
      let phase = '初始化';
      let started = Date.now();
      const begin = name => {
        job.phase = phase = name;
        started = Date.now();
        if (cfg.outputLogs) logger.info('开始' + phase);
      };
      const done = () => {
        if (cfg.outputLogs) logger.success(phase + '成功，耗时 ' + (Date.now() - started) + ' ms');
      };
      let claimed = false;
      let busyToken = '';
      let cleanup: (() => void) | undefined;
      const checkBusy = !!q.checkDatabaseBusy;
      try {
        const rows = await ctx.database.get('p_setu', { channelid: CHANNELID });
        if (!rows.length) {
          await ctx.database.create('p_setu', { channelid: CHANNELID, stage: 'over', r18: 0, src: '', same_user_time: 0 });
        }
        if (checkBusy) {
          const busy = rows.find(row => row.stage === 'ing');
          if (busy) {
            scheduleUnlock(CHANNELID, busy.busyToken ?? '');
            return session.text('.please-wait');
          }
          busyToken = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
          const claim = await ctx.database.set('p_setu', { channelid: CHANNELID, stage: 'over' }, { stage: 'ing', busyToken });
          if (!(claim?.matched > 0)) return session.text('.please-wait');
          claimed = true;
        }
        begin('请求 API');
        const JSON_RES = await ctx.http.get(url, { responseType: 'json' });

        if (!JSON_RES.data || JSON_RES.data.length === 0) {
          return session.text('.no-img-for-tag', [tags.join(' & ')]);
        }

        const validImages = JSON_RES.data.filter(img => {
          const aiType = img.aiType || 0;
          if (options.exai && aiType > 0) return false;
          if (options.ai && aiType === 0) return false;
          return true;
        });

        if (validImages.length === 0) {
          if (options.exai) {
            if (cfg.outputLogs) logger.info('API 返回了 AI 图片，已被客户端拦截。');
            return session.text('.ai-filter-blocked');
          }
          if (options.ai) {
            if (cfg.outputLogs) logger.info('API 返回了非 AI 图片（用户仅请求AI），已被客户端拦截。');
            return session.text('.ai-only-blocked');
          }
          return session.text('.no-img-for-tag', [tags.join(' & ')]);
        }

        const selectedImage = validImages[Math.floor(Math.random() * validImages.length)];
        const imageUrl = selectedImage.urls.regular;
        begin('下载并验证图片');
        const imageBuffer = await downloadImage(imageUrl);
        done();
        begin('渲染图片');
        const isAI = selectedImage.aiType > 0 ? '是' : '否';

        const infoParams = {
          title: selectedImage.title,
          tags: selectedImage.tags ? selectedImage.tags.join(', ') : '',
          author: selectedImage.author,
          uid: selectedImage.uid,
          r18: selectedImage.r18,
          pid: selectedImage.pid,
          isAI: isAI
        };

        const info = cfg.enableTags
          ? session.text('.img-info', infoParams)
          : session.text('.img-info-no-tags', infoParams);

        let finalImageBuffer;

        try {
          const pngBase64 = imageBuffer.toString('base64');
          const page = await ctx.puppeteer.page();

          try {
            const r = Math.floor(Math.random() * 256);
            const g = Math.floor(Math.random() * 256);
            const b = Math.floor(Math.random() * 256);

            await page.setContent(`
              <html>
              <body style="margin: 0; padding: 0; display: inline-block;">
                  <canvas id="canvas"></canvas>
                  <script>
                      const img = new Image();
                      img.src = "data:image/png;base64,${pngBase64}";
                      img.onload = () => {
                          const canvas = document.getElementById('canvas');
                          const ctx = canvas.getContext('2d');
                          canvas.width = img.width + 2;
                          canvas.height = img.height + 2;

                          ctx.fillStyle = 'rgb(${r},${g},${b})';
                          ctx.fillRect(0, 0, canvas.width, canvas.height);

                          ctx.drawImage(img, 1, 1);

                          const imageData = ctx.getImageData(1, 1, img.width, img.height);
                          const data = imageData.data;
                          for (let i = 0; i < data.length; i += 4) {
                              if (Math.random() > 0.8) {
                                  const noise = Math.random() > 0.5 ? 1 : -1;
                                  data[i] = Math.max(0, Math.min(255, data[i] + noise));
                                  data[i+1] = Math.max(0, Math.min(255, data[i+1] + noise));
                                  data[i+2] = Math.max(0, Math.min(255, data[i+2] + noise));
                              }
                          }
                          ctx.putImageData(imageData, 1, 1);

                          const div = document.createElement('div');
                          div.id = 'done';
                          document.body.appendChild(div);
                      };
                  </script>
              </body>
              </html>
            `);

            await page.waitForSelector('#done', { timeout: cfg.renderTimeout ?? 30000 });
            const body = await page.$('body');
            finalImageBuffer = await body.screenshot({ type: 'png', omitBackground: true });
            if (cfg.outputLogs) logger.success("Puppeteer 像素级扰动渲染成功");

          } finally {
            await page.close();
          }
        } catch (puppeteerError) {
          if (cfg.outputLogs) logger.warn(`Puppeteer 渲染失败，降级使用 sharp 处理: ${puppeteerError}`);
          const getRandomColorValue = () => Math.floor(Math.random() * 256);
          finalImageBuffer = await sharp(imageBuffer).extend({
            top: 1, bottom: 1, left: 1, right: 1,
            background: { r: getRandomColorValue(), g: getRandomColorValue(), b: getRandomColorValue(), alpha: 1 }
          }).png().toBuffer();
        }

        done();
        begin('写入缓存');
        const fileName = `${Date.now()}_${Math.floor(Math.random() * 1000)}.png`;
        const filePath = path.join(tempDir, fileName);

        await fs.writeFile(filePath, finalImageBuffer);

        done();
        if (cfg.deleteCache) {
          cleanup = () => ctx.setTimeout(async () => {
            try {
              await fs.unlink(filePath);
            } catch (err) {
              if (cfg.outputLogs) logger.warn(`删除临时文件失败: ${fileName}, 错误: ${err}`);
            }
          }, cfg.deleteCacheDelay * 1000);
        }

        begin('检查余额');
        const [account] = await ctx.database.get('p_system', { userid: USERID });
        if (!account || account.p < cfg.price) return session.text('.no-enough-p2');
        begin('发送作品信息');
        await session.send(info);
        begin(cfg.sendMode === 'file' ? '本地文件发送图片' : 'Base64 发送图片');
        const image = cfg.sendMode === 'file'
          ? h('img', { src: pathToFileURL(filePath).href })
          : h.image(Buffer.from(finalImageBuffer), 'image/png');
        const message = cfg.mergeBalance
          ? [h('at', { id: USERID }), session.text('.pay-estimate', [cfg.price, account.p - cfg.price]), image].join('')
          : image;
        const ids = await session.send(message);
        if (!ids?.some(id => id && id !== '0')) throw new Error('未收到有效消息 ID');
        done();
        begin('结算');
        const result = await ctx.database.set('p_system', { userid: USERID, p: { $gte: cfg.price } },
          row => ({ p: $.subtract(row.p, cfg.price) }));
        if (result?.matched === 0) throw new Error('余额不足或账户不存在');
        done();
        await ctx.database.set('p_setu', { channelid: CHANNELID }, { src: USERID })
          .catch(err => logger.warn('更新退款对象失败：' + err.message));
        if (cfg.mergeBalance) return;
        try {
          const [updated] = await ctx.database.get('p_system', { userid: USERID });
          if (!updated) throw new Error('未找到账户');
          const receipt = await session.send(String(h('at', { id: USERID })) + session.text('.pay-price', [cfg.price, updated.p]));
          if (!receipt?.length) logger.warn('余额通知未收到回执，已扣费，不重复结算');
        } catch (err) {
          logger.warn('已扣费，余额通知失败：' + err.message);
        }
      } catch (err) {
        logger.error(phase + '失败，耗时 ' + (Date.now() - started) + ' ms：' + err.message);
        if (phase === '结算') return '图片已提交，结算异常，请联系管理员核对余额。';
        if (phase === '下载并验证图片') return session.text('.img-not-valid');
        return phase + '失败，未扣除P点，请稍后再试。';
      } finally {
        try {
          if (claimed) await ctx.database.set('p_setu', { channelid: CHANNELID, stage: 'ing', busyToken }, { stage: 'over', busyToken: '' });
        } finally {
          cleanup?.();
        }
      }
      });
    });

  ctx.command('p/p-return [target]')
    .alias('退款', '姐姐，图没啦！')
    .action(async ({ session }, target) => {
      const USERID = session.userId;
      const CHANNELID = session.channelId;

      const channelData = await ctx.database.get('p_setu', { channelid: CHANNELID });
      let targetid = channelData[0]?.src;

      if (target != null) {
        const ats = session.elements.filter((element) => element.type === 'at');
        const match = /\b([1-9]\d{6,})\b/.exec(String(target));
        if (ats.length) {
          targetid = String(ats.map((element) => element.attrs.id));
        } else if (match) {
          targetid = match[1];
        } else {
          return session.text('.no-id');
        }
      }

      if (cfg.outputLogs) logger.success(`${targetid} 申请退款`);
      const targetdata = await ctx.database.get('p_system', { userid: targetid });

      if (cfg.adminUsers.includes(USERID)) {
        const currentP = targetdata[0]?.p || 0;
        await ctx.database.set('p_system', { userid: targetid }, { p: currentP + cfg.price });
        if (cfg.outputLogs) logger.success(`${targetid} 退款成功`);
        return session.text('.return-p', [cfg.price, targetid, currentP + cfg.price]);
      } else {
        const usersdata = await ctx.database.get('p_system', { userid: USERID });
        if (cfg.outputLogs) logger.success(`${targetid} 退款惩罚`);
        const userP = usersdata[0]?.p || 0;
        if (userP >= cfg.punishment) {
          await ctx.database.set('p_system', { userid: USERID }, { p: userP - cfg.punishment });
          return session.text('.punishment1', [USERID, cfg.punishment]);
        } else {
          await ctx.database.set('p_system', { userid: USERID }, { p: 0 });
          return session.text('.punishment2', [USERID]);
        }
      }
    });
};
