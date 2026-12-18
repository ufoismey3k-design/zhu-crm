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
- **标签**、**头像裁剪**（上传后压缩到 1024px 并写入 vCard `PHOTO`，手机同步可见）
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
        └──────────┬───────────────┘
                   │ 读取（快）
        ┌──────────▼───────────────┐
        │  PHP 前端 (api/ + index) │   ← 网页端编辑 / 图谱 / 动态 / 日程
        └──────────────────────────┘
```

- **读**走镜像表（快），**写**同时更新镜像与 Baikal 权威数据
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
   ```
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

## 文档

本仓库只保留可运行的代码，不含个人数据与私人笔记。部署与使用说明以本 README 为准。



## 公共联系人池（共享联系人）

三个人称同一个人的场景：A叫「A妹」、Z叫「A姐」，电话相同。**共享的是网页端知识，不动任何人的手机通讯录**。

- **数据分三层**：私人称呼留在各自 vCard/Baikal（手机照常同步）；公共档案住 CRM 自己的 `shared_persons` 表（不进 Baikal）；共享内容（备注/日程/交流）住 `shared_content`，每条带 `author_id` 署名，追加式不覆盖。
- **身份锚点**：`person_id` + 电话别名（JSON）。分享时按电话找对方地址簿里的疑似卡片，列出候选由用户确认，避免误合并。
- **system 账号**：`users` 表里 role='system' 的行（随机密码、永不登录、无 DAV 凭据）。它是公共档案的名义 owner——当所有真人都退出关联时，档案归属回到 system，状态变 `silent`，由站长在设置→共享管理裁决（指定接任人复活 / 彻底删除）。
- **删除只解除关联**：`unlink` 只把 `shared_links` 标 removed，绝不删任何人的手机联系人。owner 退出后，按 `joined_at` 最早的 active member 顺位接任。
- **沉默复活**：若某人重新加入同一电话的档案，应复活原档案而非新建（当前实现靠 person_id；电话匹配候选在分享时提示）。
- 新增 `api/shared.php`（list/create/candidates/share/users/get/content/unlink/silent/decide）。
## 联系人增删改 / 沉淀池 / 设置分页（近期）

- **网页端联系人管理**：工具栏「+ 新建联系人」直接建卡写入自己的 Baikal 地址簿（并同步手机）；详情页有「合并」和「删除」。
- **合并**：把源联系人并入目标——备注合并（标注来源）、标签并集、交流记录/资产/附件/星标转移到目标；源联系人移入沉淀池。
- **沉淀池（软删除）**：删除不是真删，先存入 `archived_contacts` 表（保留完整 vCard + 删除人/时间/原因）。站长在设置→沉淀池可「恢复」到原所有人通讯录，或「彻底删除」（连备注/日程/记录一起清）。测试数据也可以沉淀进去反复恢复，不必删了重建。
- **设置面板分页**：基本设定 / 密码 / 沉淀池（仅站长）/ 导入导出。导出直接输出原始 vCard（含照片等完整字段）。
- 新增 API：`contacts_crud.php`（create/delete/merge/export）、`archive.php`（list/restore/purge，仅 owner）、`vcard_build.php`（公共 vCard 构造）。
## 多用户 / 安全 / 界面增强（近期）

- **多用户数据隔离**：每个用户独立 Baikal 地址簿/日历（`principals/<用户名>`），CRM 镜像表 `contacts_index`/`events_index` 带 `owner_id`，所有 API 按当前登录用户过滤。config.php 的 `user_ab_id()`/`user_cal_id()` 会为新用户自动建容器。
- **改密码**：设置齿轮里改密码，`auth.php?action=password` 验证原密码后同时更新 CRM 的 bcrypt 密码和 Baikal 的 Digest hash（`md5(user:BaikalDAV:密码)`），网页和手机 DAVx5 密码一起变。改 Baikal `auth_realm` 时需同步改 auth.php 里的 `$realm`。
- **新建日程界面**：快捷模板 chips（会面1h/电话15min/提醒5min/全天）、改开始时间结束自动顺延、全天开关、视觉分组（基本/参与/补充）、编辑态删除按钮。
- **重复日程（RRULE）**：见上文「日历与日程」，`events.php` 与 `rebuild_events.php` 均带 rrule 字段降级处理（无字段时自动跳过）。

> 新部署注意：schema.sql / schema_index.sql 已含 `owner_id` 与 `rrule` 字段；若从旧库升级，需手动 ALTER 补列（见「已知坑」）。

## 状态

- ✅ 联系人、关系图谱、互动动态、共同资产、附件、日历日程（含重复日程）已全部上线
- ✅ 手机 DAVx⁵ 双向同步（联系人 + 日历）已打通
- ⏳ 计划中：周视图、GTask/每日安排同步

## License

MIT（计划与 Natel 保持一致）
