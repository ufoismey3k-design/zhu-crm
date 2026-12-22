# zhu-crm

> 一套自建的**个人/家庭人脉关系管理系统**，跑在自己的 VPS 上。
> 以 [Baikal](https://www.baikal-server.com/)（CardDAV / CalDAV）为数据底座，配一个自研的 PHP 网页前端 —— 手机通讯录和日历通过 DAVx⁵ 原生双向同步，网页端负责编辑、图谱、动态、附件与日程。

**黑金主题 · 联系人 · 关系图谱 · 互动动态 · 日历日程**【主题功能估计后续会做：手工备注】

---

## 为什么做它

市面上现成的开源 CRM（Monica、Natel、EspoCRM…）要么只做联系人、要么是给公司用的重型销售工具。这个项目想解决的是**家庭/个人**场景：

- 联系人资料要能和手机通讯录**双向同步**（不另起炉灶）
- 要能看清**谁和谁是什么关系**（关系图谱）
- 要记得**聊过什么、上次什么时候联系**（互动动态）
- 要和**日历日程打通**：约了人，自动挂一条跟进
- 要能挂**合同/证件/照片**这类附件
- 中文界面、低门槛、一个网页全部搞定

## 核心功能

### 通讯录
- 我自己一次性导入了很多张 vCard 卡片，数据权威源在 Baikal，网页用镜像表 `contacts_index` 做服务端分页/搜索，翻页秒开
- 完整 vCard 字段编辑：姓名/拼音/多电话/邮件/公司职位/地址/IM/生日/关联人/网站/备注，写回 vCard 同步手机
- **标签**、**头像**（本地上传 / 网址粘贴 / 剪贴板粘贴 / 拖放 / canvas 生成三种风格，统一裁剪后压缩到 1024px 并写入 vCard `PHOTO`，手机同步可见）
- **文件附件**：合同/报销单/保证书/图片/证件，带类型与备注，可下载删除，图片支持 lightbox 大图
- **私人备忘多栏**：标题+内容的多栏笔记（偏好/禁忌/重要事项…），不同步手机
- **etag 冲突检测**：保存带 `expected_etag`，若期间手机改过会提示「用手机版本 / 仍用我的覆盖」，保护手机端改动
- **导入 .vcf 去重预览**：先预览标出可能重复的人（UID / 姓名+电话），勾选后再导入
- 设置面板（⚙）：每页条数、排序、默认查看范围、列表密度、头像形状，即时生效并记忆

### 关系图谱
- 基于 vis-network 的关系网络，关联关系来自 vCard 的 `RELATED` 字段，可新增/删除关系
- 编辑页右侧实时显示该联系人的关系图

### 互动动态
- 记录每次联系（交流类型、时间、备注），按时间线展示
- 日程关联联系人后，会自动给该联系人挂一条跟进记录（meeting 类型）

### 共同资产
- 记录联系人与事件共享的资产信息

### 重要日期与车辆提醒
- 联系人可挂「重要日期」（结婚纪念日 / 合同到期 / 保修截止…），支持每年重复；首页提醒栏显示未来 30 天，日历格同步标记
- 车牌条目可加年检 / 保险到期日；到期同样进首页与日历，点详情页 ⏰ 一键生成重复日程（RRULE + VALARM，提前 1 天）
- 备注里的身份证 / 护照 / 合同号 / 保单号 / 微信号可自动识别为候选，确认后写入自定义字段，原备注不改动
- 通用自定义字段 `contact_fields(uid, key, value, scope)`：以后加字段只改前端，不用再 `ALTER TABLE`

### 日历与日程
- 复用 Baikal 的 CalDAV 日历（`calendars` / `calendarobjects`），写入标准 iCalendar（`VEVENT` + `VALARM` 提醒 + `ATTENDEE` 关联联系人）
- 网页月历网格（有日程的点标记、今日高亮）+ 右侧当日日程列表，上月/下月/今天切换
- **重复日程（RRULE）**：支持 `DAILY / WEEKLY / MONTHLY`，以及 `INTERVAL`、`COUNT`、`UNTIL`、`BYDAY`；列表查询时把重复日程展开成虚拟实例
- 圆形时钟表盘时间选择器（仿 Material 风格）
- 手机 DAVx⁵ ↔ Baikal ↔ 网页镜像表 `events_index` 双向同步：网页写入递增 `synctoken` + `calendarchanges`，手机写入由 cron 每 2 分钟 `rebuild_events.php` 解析回填

## 架构

```
        手机 (DAVx⁵ / Fossify Calendar)
                 │  CardDAV / CalDAV (Digest)
                 ▼
        ┌──────────────────────────┐
        │  Baikal (sabre/dav)      │   ← 权威数据源
        │  cards / calendarobjects │
        └──────────┬───────────────┘
                   │ 同一台 MariaDB
        ┌──────────▼───────────────┐
        │  zhu_crm 镜像表          │
        │  contacts_index          │
        │  events_index            │
        │  event_contacts ← 日程↔联系人规范化关联（双向索引）
        └──────────┬───────────────┘
                   │ 读取（快）
        ┌──────────▼───────────────┐
        │  PHP 前端 (api/ + index) │   ← 网页端编辑 / 图谱 / 动态 / 日程
        └──────────────────────────┘
```

- **读**走镜像表（快），**写**同时更新镜像与 Baikal 权威数据
- 联系人列表的过滤 / 计数 / 分页全部下推 SQL，只解码当前页；后台索引的 last_contact 改为一次性聚合 JOIN
- 日程 ↔ 联系人用 `event_contacts` 关联表双向索引，联系人详情的「相关日程」不再是全表 LIKE 扫描
- **cron 反向同步**：`rebuild_index.php` 每 5 分钟（联系人）、`rebuild_events.php` 每 2 分钟（日程）
- 附件/头像存放在站点外的 `crm-data/`（files/、photos/）

## 目录结构

```
zhu-crm/
├── api/                  PHP 接口
│   ├── auth.php          登录/会话
│   ├── config.php        数据库配置（密码走环境变量）
│   ├── contacts.php      联系人读取（分页/搜索）
│   ├── save.php          联系人保存（vCard 回写）
│   ├── events.php        日程 CRUD + RRULE 展开
│   ├── data.php          互动动态 / 共同资产
│   ├── photo.php         头像压缩写 vCard PHOTO
│   ├── file.php          附件上传/下载
│   ├── import.php        vcf 导入（去重预览）
│   ├── tags.php          标签
│   ├── rebuild_index.php    cron：手机→镜像（联系人）
│   └── rebuild_events.php   cron：手机→镜像（日程）
├── assets/
│   ├── app.js            前端逻辑
│   └── style.css         黑金主题样式
├── sql/                  增量 SQL 迁移
├── deploy/               部署包与 diff
├── schema.sql            主表建表语句
├── schema_index.sql      联系人镜像表
├── schema_rrule.sql      重复日程字段
└── index.php             入口页
```

## 部署

1. 准备 Baikal（CalDAV/CardDAV）与 MariaDB，建两个库：`zhu_crm`、`baikal`
2. 配置数据库凭据（环境变量，或直接改 `api/config.php`）：
   ```bash
   export CRM_DB_PASS='你的密码'
   export BAIKAL_DB_PASS='你的密码'
   ```
3. 建表：
   ```bash
   mysql zhu_crm < schema.sql
   mysql zhu_crm < schema_index.sql
   mysql zhu_crm < sql/2026-12-17_rrule.sql
   mysql zhu_crm < sql/2026-12-22_event_contacts.sql   # 日程-联系人关联表 + 历史回填
   mysql zhu_crm < sql/2026-12-22_contact_dates_fields.sql  # 重要日期/自定义字段/镜像列
   ```
   老库升级只需执行最后三条增量脚本（幂等，可重复执行）。
4. 把 `api/`、`assets/`、`index.php` 放到站点根目录（如 `/var/www/crm`），nginx 指向该目录并配好 PHP-FPM
5. 定时任务：
   ```cron
   */5 * * * * php /var/www/crm/api/rebuild_index.php
   */2 * * * * php /var/www/crm/api/rebuild_events.php
   ```
6. 手机端：DAVx⁵ 添加账户，服务器填你的域名（CardDAV/CalDAV 端点 `/dav.php`），用户名密码用 Baikal 的 DAV 凭据

## 已知坑（踩过，别再踩）

- **DAVx⁵ 日历权限**：国产 ROM（OPPO/ColorOS 等）上必须选 **「允许 / 读+写」**，不能选「仅允许创建」，否则只拉不传、**且没有任何报错**。这是国产 ROM 对 `CalendarProvider` 的改动导致的，不是 DAVx⁵ 的 bug。
- **iCal 时间格式**必须带 T 和秒：`20261220T100000`，写错手机解析失败。
- **DELETE 请求的 body** 要读 `php://input`，并兼容 `$_GET['id']`；`events.php` 的 `list/get` 分支要加 `$method === 'GET'` 判断，否则 DELETE 会先命中 `list`。
- 静态资源用 `?v=filemtime()` 破浏览器缓存。
- 圆形时钟表盘要用独立容器（`#tpMask` / `#tpBox`），不能复用 modalBox（会覆盖日程表单）。
- **重要日期 / 自定义字段要跑迁移**：`contact_meta.important_dates`、`contacts_index.important_dates`、`contact_fields` 三处缺一不可。代码在未迁移时做了优雅降级（不报错，但首页提醒栏和自定义字段不工作），升级后务必执行 `sql/2026-12-22_contact_dates_fields.sql`。
- **车牌到期日写回 NOTE 的前缀**：`save.php` 写 `车牌 X（备注） 年检 YYYY-MM-DD 保险 YYYY-MM-DD`，`contacts.php get` 按行首 `车牌 ` / `年检 ` / `保险 ` 识别并剔除，避免把系统行当用户备注二次写回。改前缀时两边要同步。
- **RRULE 展开有回归测试**：`node tests/expand-events.test.js`（Node 等价实现，11/11）。改 `expand_events()` 时必须同步更新测试里的移植版本，否则测试会失真；WEEKLY BYDAY 的周槽要锚定到系列起始周（`k * INTERVAL` 周），不能锚定到计算出的周日。
- **FREQ=YEARLY** 已在 `rrule_normalize()` / `expand_events()` 白名单里；一键年度提醒靠它，删掉会导致年度日程被当普通日程只出现一次。

## 文档

本仓库只保留可运行的代码，不含个人数据与私人笔记。部署与使用说明以本 README 为准。



## 更新日志

近期功能演进见 [CHANGELOG.md](CHANGELOG.md)。

## 状态

- ✅ 联系人、关系图谱、互动动态、共同资产、附件、日历日程（含重复日程）已全部上线
- ✅ 手机 DAVx⁵ 双向同步（联系人 + 日历）已打通
- ⏳ 计划中：周视图、GTask/每日安排同步

## License

MIT（计划与 Natel 保持一致）
