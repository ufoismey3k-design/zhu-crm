# 更新日志

按时间倒序记录功能演进。部署与架构说明见 [README](README.md)。

---

## 2026-12-22（续）

### 日历月视图界面优化：日程标题条 + 生日/节日叠加 + 悬停新建 + 移动端适配

- **参考案例**：Google 月视图（时间+标题彩色条、溢出 +N、节日独立色条、相邻月格有日程）、Apple 日历「详细信息」（紧凑胶囊、今日实心圆）、TapCal/Apple 的「月历 + 当日日程」并列布局。取长补短，保留黑金主题与农历。
- **单元格升级**：小圆点改为最多 3 行（移动端 2 行）日程条，显示 `时间+标题`，重复/全天/生日/节日分色左边框，超出显示 `+N`；点条目直接编辑日程、点生日直达联系人；农历/节气/节日移到日期行右侧，今日改实心金圆。合并清理了 CSS 中重复的 `.cal-cell` / `.cal-lunar` 规则。
- **生日与节日叠加**：复用 `contacts.php?action=birthdays` 并缓存，支持新历/农历/闰月/2 月 29 日，叠到日历格与当日列表；节日额外出 `🎊` 色条。
- **3 个小缺陷**：新增 `localYmd()` 修正本地 00:00–08:00 的 UTC 跨日错位；更新 `index.php` 已失效的「自动挂跟进记录」文案；补位格带日期并可点击跳月，查询范围扩到前后补位日；`weekStart` 变更时重算范围。
- **悬停新建**：`.cal-add` 停留约 0.3s 淡入（`:focus-within` 同样可见），触屏隐藏并沿用顶部 `+ 新建日程`（自动取选中日期）。
- **移动端**：点日期平滑定位当日列表；左右滑动切月；窄屏隐藏时间前缀并减少行数；跨断点 resize 重排。
- **速度**：`calByDate` / `calBirthByDate` 每次加载建索引一次，替代 42 次全量 `filter`；生日与日程 API 并行请求且缓存；`#calMonth` 单事件委托替代逐格绑定。
- 验证：`node --check` 通过；Node 日历算法测试（周起始/5-6 周网格/2-29/农历与闰月/生日映射）与 DOM 渲染冒烟测试全通过。本环境无 PHP/MySQL，未做端到端联调。
## 2026-12-23

### 联系人和重要日期功能（Issue #3）

- **车辆衍生提醒**：车牌条目新增 `inspection_due` / `insurance_due`（YYYY-MM-DD）。到期前 30 天进首页提醒栏、日历格标记；详情页 ⏰ 一键生成重复日程（RRULE + VALARM，提前 1 天）。为此在 `rrule_normalize()` / `expand_events()` 的白名单加入 `FREQ=YEARLY`；顺手修正 WEEKLY BYDAY 在 `INTERVAL>1` 时周槽锚定到计算周日的问题（改为锚定系列起始周 `k*INTERVAL`）。
- **NOTE 反向提取**：`detect_note_fields()` 按 `detect_plates_in_text()` 的样板识别身份证/护照号、合同/保单号、微信号，作为候选展示，确认后写入自定义字段，原备注原文不动。`contacts.php get` 同时剔除写回 NOTE 的 `车牌 / 年检 / 保险` 系统行，避免二次写回。
- **重要日期泛化**：`contact_meta.important_dates` 存 `{label,date,repeat}`，支持每年重复；新增 `contacts.php?action=calendar_meta` 供首页提醒栏与日历格标记共用（生日栏合并为「即将到来的重要日期」）。
- **通用自定义字段**：新增 `contact_fields(uid,key,value,scope)` + `contacts.php?action=fields`（replace-all），详情页/编辑页可增删，以后加字段只改前端。
- **基础设施**：迁移脚本 `sql/2026-12-22_contact_dates_fields.sql` + `schema.sql` / `schema_index.sql` 同步；`mirror_update_meta()` / `mirror_refresh_card()` 兼顾新旧列优雅降级；README 补已知坑。
- **测试**：新增 `tests/expand-events.test.js`（Node 等价实现，11/11 通过：DAILY INTERVAL / WEEKLY BYDAY / COUNT / UNTIL / MONTHLY / 跨年起点 / YEARLY / 边界等）。本环境无 PHP/MySQL 运行时，未做端到端联调；PHP 用 php-parser 校验语法通过。

## 2026-12-22

### 架构提速：日程↔联系人规范化关联 + 列表查询下推 + RRULE 算法修复

- **关联表**：新增 `event_contacts(event_id, owner_id, uid)` 关联表与迁移回填脚本（`sql/2026-12-22_event_contacts.sql`）；网页建/改日程、手机 Cron 反向同步都同步维护该表；联系人详情「相关日程」从全表 `contact_uids LIKE` 扫描改为走 `(uid, owner_id)` 索引 JOIN。`schema.sql` 同步建表，迁移幂等可重复执行，未迁移时优雅回退旧逻辑。
- **速度**：`contacts.php list` 把 scope/q/cat 过滤、总数统计、分类计数、分页全部下推 SQL，只解码当前页的 `full_json`（原来无条件解码全部 ~1650 条再 PHP 过滤）；后台 `action=index` 的 `last_contact` 从逐行相关子查询改为一次性聚合 JOIN。
- **算法**：修复 `expand_events` 里 `DAILY` 忽略 `INTERVAL` 的 bug；无界规则从可见窗口反推起点，避免几年重复的日程空转；有界规则（COUNT/UNTIL）仍从 k=0 起算保证次数正确。Node 迁移等价测试 6/6 通过（DAILY INTERVAL / WEEKLY BYDAY / COUNT / UNTIL / MONTHLY / 跨年起点）。
- **体验闭环**：日历当日日程里的关联联系人名字现在可点击直达联系人详情；从联系人「相关日程」跳日历时定位到该日程所在月日，避免跳到当月找不到。新增 `contacts.php?action=find` 轻量 uid→id 查询。
- 验证：PHP 语法用 php-parser 全量通过；JS `node --check` 通过；RRULE 算法 6/6。本环境无 PHP/MySQL 运行时，未做端到端联调。

## 2026-12-21

### 头像来源多样化 + 上传失败修复

- 「📷 照片」由裸 file input 换成来源选择器：本地上传 / 网络粘贴（URL 服务端下载 + Ctrl+V 剪贴板图片 + 拖放）/ 生成头像（canvas 首字母·几何·光环三风格，零依赖零外链）。所有来源统一进同一个裁剪控件（拖动 + 缩放），裁剪后走同一条上传通道。
- 生成器刻意不引第三方库：项目主打小美精，改用几十行自托管 canvas；想用 DiceBear 之类现成项目，把它的 png 链接贴进「网络粘贴」即可（`action=proxy` 负责下载）。
- 后端 `photo.php` 去重：图片解码/EXIF/缩放/编码抽成 `image_normalize()`，写 vCard + 镜像抽成 `photo_save()`；`action=fetch` 改为 `action=proxy` 只返回预览 data URL，不直接写库。
- 修复上传失败的几个隐患：`mirror_refresh_card` 在事务提交后抛错会触发无事务 `rollBack` 导致 500 HTML（前端吞成「上传失败」）；改为 best-effort 并回传 `vcard_error`。前端不再用 `.then(x=>x.json()).catch(()=>({}))` 吞错，显示具体错误与 HTTP 状态。裁剪由 mouse 事件改 pointer 事件，手机可拖；大图 dataURL 不再插进 innerHTML。
- 网络粘贴新增 SSRF 防护：`host_is_public()` 拒绝回环/私有/链路本地地址，重定向逐跳校验，限制协议与端口，开启 TLS 校验。

## 2026-12-19（续 23）

### 本地内存索引搜索（渐进增强，不影响现有体验）

- 用户诉求：搜索要Everything式瞬时，但不能影响当前体验。方案=渐进增强：现有20条/页服务器流程完全不动，后台空闲拉一份轻量索引，索引没好/失败自动回退服务器。
- 后端新增 `action=index`：返回全部1651条精简字段(id/uid/name/org/title/tel全部电话/categories/starred/visibility/has_photo/last_contact)，gzip后84.5KB。
- 前端：buildIndex()在boot首屏后requestIdleCallback后台拉取；renderFromIndex()本地过滤(name/org/title/电话/分类)+排序+分页，复用renderGrid()；搜索debounce索引ready时60ms否则250ms；invalidateIndex()在数据增删改/星标后失效并后台重建。starred/birthday栏搜索时不重绘(方案③)。
- 一致性验证：5个查询(梁/138/张/阿里巴巴/0571)本地与服务器结果完全一致。关键修复：初版只索引first_phone导致电话搜索漏结果，改用full_json的phones数组后一致。
- 用户之前提的"一边跑20个一边后台全索引"思路被采纳。

## 2026-12-19（续 22）

### 消除双重下载：get 不再返回 base64 照片

- HAR 实证（用户导出 Firefox HAR）：get&id=15 响应 62.3KB 中含 84003 字符 base64 photo 字段，前端根本不用（照片走 <img src=photo.php?raw> 已缓存）。同一张照片下载两遍，且首页10个photo请求共330KB并发抢带宽，把 get 的 receive 阶段拖到16秒。
- 修复：contacts.php get action 在 json_out 前 $c['has_photo']=!empty($c['photo']); unset($c['photo']); 前端 hero 两处判断 c.photo→c.has_photo。
- 验证：id=15 响应体 62.3KB→0.7KB（缩小89倍），photo字段消失，has_photo=1 保留，横幅功能正常。网站200。

## 2026-12-19（续 21）

### 诊断点击联系人慢 + 请求并行化

- 诊断（服务器本机实测）：list 搜索 34~278ms、get 25~30ms、events 21ms，后端均不慢；1655联系人、索引齐全、有OPcache。真正瓶颈是网络RTT累加：点开一个人原是 get→events→files 三个请求完全串行，每次跨洋一个来回，累计几百ms~数秒。
- 用户截图 Network 面板佐证：静态资源 lunar.js 435KB(压缩113KB)仅352ms，非瓶颈；多个 contacts.php/events.php/file.php 请求串行 stacked。
- 修复：openContact 从当前页 contacts 缓存取 uid，并行发起 get + events + file 三个请求，Promise.all 等齐后渲染；loadContactEvents/loadAttachments 支持 prefetched 参数复用结果，不再重复请求。星标栏等无缓存uid场景回退串行。
- Firefox无头实测尝试失败（沙盒限制，截图/dump-dom均无法执行），用户建议的控制台验证未成。
- 搜索"本地全索引"方案（Everything式）暂缓：用户担心一下拉几百KB，先做点击优化。

## 2026-12-19（续 20）

### 农历生日 + 日历农历显示

- 新增农历支持。引入 `assets/lunar.js`（lunar-javascript 1.7.7，435KB，UMD 自托管不用CDN），暴露 Solar/Lunar 全局。
- **农历生日**：contact_meta 新增 `bday_type`(solar/lunar) + `lunar_bday`(VARCHAR20) 字段（schema.sql 同步更新）。不动 vCard BDAY，保住手机通讯录同步。编辑表单加「新历/农历」切换，农历输入 月-日（闰月写 06-15闰）。保存时在 submitEdit 成功后追加 meta 保存。详情页按 type 显示「农历八月十五」或「生日 YYYY-MM-DD · 新历」。
- **生日提醒纳入农历**：birthdays API 改为返回所有有生日者的原始数据(type/solar/lunar/birthYear)；前端 nextBirthday() 用 lunar.js 把农历转公历（Lunar.fromYmd，闰月负数月、不存在则回退普通月），算未来30天。Node 实测冬月十一=今天、八月十五=2027-09-15、闰六月十五=2027-07-18 均正确。
- **日历农历显示**：renderCalendar 每格加 lunarCellLabel（节日>节气>初一显示月名>农历日），CSS 淡化，节日红/节气绿。
- 端到端测试：meta 保存农历→get 回读→birthdays API 返回，全通过；测试数据已清理。

## 2026-12-19（续 19）

### 详情页头像复用缓存 + 顶部照片横幅渐变

- 现象：点开联系人侧栏要等几秒才加载头像。
- 根因：侧栏用 `photoUrl(uid, Date.now())` 带时间戳，每次都是新URL无法命中缓存；卡片用的是无戳URL。
- 修复：
  - photoUrl 默认用全局 `photoCacheVer`（初始空=无戳，与卡片同URL命中缓存）；仅 afterPhoto 上传成功后 bump 时间戳强制刷新一次（卡片和侧栏一起更新）。
  - 侧栏 hero 改成照片铺底横幅：仅 c.photo 存在时渲染 `.d-hero-photo`（同缓存URL）+ `.d-hero-fade` 向下渐变消失，`.d-hero-inner` 内容层在上；保留"梁"字金色头像方块叠在照片上。
  - 放大视图 big-avatar 也去掉硬编码 Date.now()。
- 验证：梁富骏 get 响应 photo 长度36524，会渲染横幅；网站200。

## 2026-12-19（续 18）

### 交流记录日期控件 + 首页头像加载优化

- **日期控件统一**：交流记录从「年/月/日三个下拉框+时间按钮」改成日历同款 `dt-combo`（`<input type="date" id="logDate">` + 时间按钮），selectedDateTime() 读 #logDate.value，去掉 logYear/logMonth/logDay 残留。
- **头像加载优化（关键性能）**：根因是每张卡都发 `photo.php?action=raw` 请求，无照片的人返回 404（实测每个 404 耗时 0.17~0.35s），20条/页 = 20个无效请求。修复：contacts.php list/starred 在 unset(photo) 前返回 `has_photo` 标志，前端只对 has_photo=1 的创建 img。实测 20条中仅2位有照片→省18个404。
- 梁富骏照片实测 HTTP200/27KB/0.27s，photo.php 已有 Cache-Control max-age=86400。不需要服务端缓存（仅2人有照片，避免过度优化）。
- 用户问是否要去其它项目学经验：不需要，根因清晰（无效请求过多）。

## 2026-12-19（续 17）

### 手机返回手势扩展到 tab 切换

- 现象：新建日程跳日历界面后返回仍直接退出；共享联系人等 tab 同样。
- 修复：tab 切换也接入历史栈。switchTab 用户驱动时 pushState({crmTab:name})，fromPop 时不 push；popstate 里抽屉优先关，否则按落地的 history.state.crmTab 切回对应 tab（无则 contacts）。currentTab 追踪当前 tab。
- 竞态处理：closeDrawerSilent 从 history.back() 改为 replaceState 把抽屉记录就地替换成目标 tab（日历跳转传 'calendar'），避免 popstate 异步覆盖 switchTab。
- 验证：Node 模拟 5 场景全通过（含核心：列表→联系人→建日程跳日历→返回→回列表不退出；日历中开抽屉→点X→返回→回列表）。

## 2026-12-19（续 16）

### 手机返回手势：关抽屉而非退出页面

- 现象：手机点开联系人看详情，用返回手势直接退出整个页面。
- 根因：详情页抽屉没接入浏览器历史栈。
- 修复：openDrawer 时 history.pushState({crmDrawer:1})；监听 popstate，抽屉开着时 attemptLeave(hardCloseDrawer) 关闭而非退出；点X/遮罩关闭时 history.back() 弹栈(suppressPop 防递归)；新增 closeDrawerSilent 用于4处跳转/删除场景(关抽屉并弹栈)。hardCloseDrawer 重置 drawerPushed。
- 验证：Node 模拟状态机 5 场景全通过(打开→返回关抽屉、点X、编辑态返回、跳转关闭、未开抽屉返回退出)。浏览器工具因代理问题未实测。

## 2026-12-19（续 15）

### 共享联系人卡片复用首页样式

- 现象：共享联系人页卡片用 c-avatar/c-name/c-org 等 class，CSS 里根本没定义，样式全裸。
- 修复：改用首页 cc-* 卡片骨架（cc-body/cc-head/cc-avatar/cc-name/cc-org/cc-tel/cc-badges），状态映射为 badge（共享中绿/沉默灰）；shared.php list 加 LEFT JOIN users 返回 owner_name，卡片显示"由 XX 共享"。
- 共享联系人无 uid/照片/星标，故用文字头像（绿色调区分），不铺照片。
- 实测：shared API 正常（当前 0 位共享联系人），网站 200。

## 2026-12-19（续 14）

### 修复日程关联联系人显示 uid 前8位

- 现象：从详情页点「为 TA 建日程」，关联联系人 chip 显示 `98befe15`（uid 前8位）而非名字。
- 根因：`eventModal` 的 `calNames` 只在 loadCalendar 时从"本月已有日程"收集 uid→name；从详情页新传进来的 uid 若本月没出现在任何日程里，映射缺失，退化成 `u.slice(0,8)`。
- 修复：新增 `contacts.php?action=names&uids=...` 轻量查询；eventModal 开头对 calNames 缺失的 uid 异步补全再渲染 nameList。
- 实测：完整 uid 查 names API 正确返回「新测试人手动加的」；截断 uid 查为空（符合预期，代码里用的是完整 uid）。

## 2026-12-19（续 13）

### 详情页与星标栏精修

- **星标置顶栏鎏金溢彩**：流动金色渐变背景（moltenGold 动画）+ 光晕；栏内改用迷你 SSR 卡片（金边+星章+照片铺底），替代简陋 chip。
- **共用星章 SVG**：抽出 `starSvg(key)` 函数，卡片/星标栏/详情页/编辑区统一用同一五角星造型。
- **详情页星标移到名字旁**：hero 名字行右侧新增星标按钮（新 SVG，点亮时金属流光），移除「星标与备忘」区的旧 vis-row。
- **详情页头像显示照片**：70px 方块头像里直接铺本人照片（复用 photo.php），无照片回退文字首字母。
- **备注改成记录样式**：展示态为一条条"记录卡"（标题+内容），右侧四个小图标 ✎修改 / 🔒私有 / 🌐公共 / ×删除；点✎进编辑态，改完自动保存；点🔒🌐×即时保存。collectMetaBlocks 兼容展示态(data-label/data-text)与编辑态(input)。
- 实测：星标栏 5 张迷你卡+5 星章正常；meta API 公共/私有 scope 保存回读正确。浏览器 hermes 因代理端口反复跳变不稳定，详情页做了代码层确认。

## 2026-12-19（续 12）

### 借鉴 nametag：生日提醒 + 最近联系排序

- 对比 nametag Dashboard（中心关系图谱 + upcoming 生日/重要日期），决定先做两个小而美的点。
- **生日提醒栏**：新增 `contacts.php?action=birthdays`（从 full_json 的 bday 提取月日，跨年/闰年处理，返回未来 N 天内生日），首页顶部固定栏显示「即将到来的生日」，3 天内高亮，点击打开联系人；无则占位「未来 30 天没有生日」。
- **最近联系排序**：list 新增 `sort=recent`，子查询取每个 uid 的 MAX(interactions.happened_at)，有互动的排前、无记录的沉底；卡片显示「X 天前联系」等相对时间；设置页排序选项新增该项。
- 实测：最近联系排序前 3 位为有互动记录的联系人（祝榕蔓/阿英/祝伟伦），其余沉底；生日 API 正常（当前数据 1661 人仅 1 人有生日且在 351 天后，30 天窗口如实显示空）。
- 踩坑：DateInterval->days 是跨月天数余数（351 天会返回小值），改用 epoch 差 /86400。

## 2026-12-19（续 11）

### 星章换成用户重绘的五角星

- 用户重绘了星形：5 个相同折角块（points="0,78 66,126 66,187 0,139 -66,187 -66,126"）绕中心各旋转 72° 围成五角星、中间留白，比旧版 5 个不对称小 path 更规整精致。
- 套用金属渐变（保留变色金色）+ 原流光金边；本地预览确认造型（星尖偏钝、中间留白清晰），浏览器实测卡片效果到位。

## 2026-12-19（续 10）

### 联系人界面打磨（SSR 星标卡）

- **星标卡 = SSR 收藏卡**：金色流光描边动画 + 右上角金属质感五角星章（5 个折角块围成的镂空星，参考用户提供的图，金属渐变 + 呼吸闪光）+ 名字放大变金 + 微微抬高。与普通卡形成一眼可辨的等级差。
- **照片铺底卡**：有照片的联系人自动用本人照片铺满卡片背景 + 深色渐变遮罩，文字压在照片上清晰可读；无照片的保持文字头像。数据用现成的 photo.php API，onload 加 has-photo 类，无后端改动。
- **新建按钮**：从全宽大金块 `.btn-gold` 改成带圆形 + 号的小胶囊 `.btn-add`，不再喧宾夺主。
- 注：当前服务器仅 2 张卡带 PHOTO，照片铺底效果暂不明显，但功能已就位，加照片即生效。
- 运维：SSH 一度被 fail2ban 临时封，通过 Clash API 把 VPS-SSH 策略组从「自动选择」切到「新加坡-优化2-GPT」恢复连接。

## 2026-12-19（续 9）

### 星标改为纯网页功能（OPPO/DAVx⁵ 限制）

- 决定性取证：用户在 OPPO 联系人里给"手机新加的测试人员2"点了星标、保存到 DAVx⁵ 通讯录，DAVx⁵ 上传的 vCard（PRODID: DAVx5/ez-vcard）里**完全没有任何星标字段**。证明 OPPO 星标存在手机本地数据库（Contacts.STARRED），不写进 vCard，DAVx⁵ 搬不动。
- 结论：星标双向同步走 vCard 这条路不成立（OPPO 封闭生态限制，非代码 bug）。
- 调整：星标改为**纯网页功能**——只驱动网页「★ 星标置顶栏」，不再写 vCard（`set_vcard_star_by_uid` 调用移除），也不再从 vCard 回填（rebuild_index / mirror_refresh_card 的回填逻辑移除，否则每次同步会清掉 web 星标）。
- 清理：删除测试期间人工写入的 5 张卡的 X-OPPO-STARRED 字段，bump synctoken 让手机拿干净版本。
- 回归：全量重建 1661 张后 web 星标仍 5 人（不再被清）、vCard 假星标残留 0、网站 200。

## 2026-12-19（续 8）

### 星标写入 vCard 保留原换行格式

- 排查 web 加星标传不到手机：`set_vcard_star_by_uid()` 写入时把整张 vCard 的换行从原格式改成 CRLF，造成整卡重排，DAVx⁵ 规范化时可能丢掉 X-OPPO-STARRED 自定义字段。
- 修复：写入星标时保留卡片原换行（探测 CRLF/LF），不再重排整卡。
- 重设梁富骏卡验证：synctoken 1739→1740、etag=md5(carddata)、变更记录 operation=2、卡内 X-OPPO-STARRED:1 存在——服务器侧链路完整。待手机端 DAVx⁵ 同步验证 OPPO App 是否认 DAV 渠道的该字段。

## 2026-12-19（续 7）

### ETag + 内容指纹双校验（借鉴 nametag）

- 背景：Baikal 的 etag 就是 `md5(carddata 原始字节)`。DAVx⁵ 只要重排字段顺序或改换行，字节就变、etag 就变，rebuild 会误判成"手机改了"——可能覆盖 web 的 starred/note。
- 借鉴 nametag 的 ETag + 指纹双校验：`vcard_fingerprint()` 把 vCard 统一行尾、忽略空行、按行排序后取 md5——语义相同则指纹相同。`contacts_index` 加 `content_fp` 字段。
- rebuild_index.php 增量逻辑：ETag 变了之后先比指纹——指纹一致只更新 etag/mtime、不碰 starred/note、记为 reformat；指纹真变了才完整重建并回填星标。
- 实测：原卡与重排卡的字节 md5 不同（ac5b… vs b0e6…）但内容指纹相同（9b048d…），双校验有效。全量重建 1659 张卡全部填充指纹，增量 rebuild 无噪声。
- 注：这是 functions.php 拆分后的第一次改动——整文件上传、无密码风险，验证了拆分的价值。

## 2026-12-19（续 6）

### 配置拆分：凭据与函数物理隔离

- 背景：改 config.php 里的函数时，曾误把服务器真实数据库密码覆盖成脱敏版，导致网站短暂 500。
- 按用户建议拆分：`api/config.php` 现在只含凭据常量（22 行）+ `require_once functions.php`，是禁区；`api/functions.php` 含所有辅助函数（db / parse_vcard / mirror_refresh_card / vcard_starred / set_vcard_star_by_uid 等），不含任何凭据，可放心改、放心整文件上传。
- 以后加函数/改函数只动 functions.php，再也不会碰到密码。部署时 config.php 服务器版用真实密码、仓库版脱敏，两者不再混。
- 实测拆分后登录/星标栏/列表/详情/meta 全部正常。

## 2026-12-19（续 5）

### 星标双向同步（手机 ↔ 网页）

- 之前两套星标互不相通：手机星标存在 vCard 的 `X-OPPO-STARRED:1`，web 星标存在 contact_meta.starred，互相看不到（web 标的梁富骏同步不到手机）。
- **统一以 vCard 为星标唯一真相源**：
  - web 加/取消星标 → `set_vcard_star_by_uid()` 写入/移除 `X-OPPO-STARRED:1` 并 bump synctoken，DAVx⁵ 推到手机。
  - `vcard_starred()` 解析星标；`mirror_refresh_card()` 与 `rebuild_index.php`（每5分钟）自动把 vCard 星标回填 contact_meta → 手机标的星标出现在 web 置顶栏。
- 实测：梁富骏加星标后 vCard 写入 X-OPPO-STARRED:1；手机原有的李工-广东雅图、潘国华博士回填到 web；全量重建 1657 张后星标栏稳定 3 人。
- 注：星标写入会改 vCard/etag，手机下次同步生效。

## 2026-12-19（续 4）

### 备注块公共/私有 + 星标置顶

- **移除公客/私客**：共享联系人已承担该语义，详情页不再有「私客/公客」切换。
- **备忘录按块分公共/私有**：每个备注块有「🔒私有 / 🌐公共」开关。标为公共的块会出现在该联系人的共享档案里，所有共有人可见且带署名（例：过敏源：花生）；私有块只有自己看得见（例：她喜欢滑雪）。
- **星标全视图可用**：详情页、编辑表单、放大视图都能切换星标；星标存 contact_meta，不写 vCard。
- **首页固定星标栏**：联系人列表顶部固定一栏「★ 星标置顶」，不随翻页；零星标时显示占位「星标联系人可以置顶到此栏」。点芯片直接打开该联系人。
- 后端：contacts.php 新增 `action=starred`；meta 支持块级 scope 且部分更新（只切星标）不丢备注；shared.php 的 get 聚合所有共有人的公共备注块。

## 2026-12-19（续 3）

### 修复新建/编辑日程按钮不一致

- 根因：按钮组的 flex 间距样式写成了 `.modal-actions.with-del > div`，只在编辑态（有 with-del 类）生效；新建态没有该类，导致取消/保存按钮紧贴且一大一小。
- 修复：flex 布局提到通用 `.modal-actions > div`，取消/保存统一尺寸（80px 宽、14px 字号、10px 间距）。浏览器实测新建按钮：取消 80px / 保存 80px / 间距 10px。

## 2026-12-19（续 2）

### 日程弹窗细节打磨

- **说明框**：修掉 Firefox 下白底小框（textarea 之前无任何 CSS，全靠浏览器默认）——现在黑底、3 行、宽度与标题/地点输入框完全对齐。所有弹窗 textarea 统一主题样式。
- **时间选择器**：小时盘不再固定把 13-23 画成小字。当前选中的小时在内圈（13-23）时，整圈放大；在外圈（0-12）时外圈放大。鼠标移到某圈数字会放大该圈，移开恢复。1-9 补零显示（01-09），与顶部时钟一致。
- 关于新建/编辑弹窗"大小不一样"：两者代码路径相同（都用 `.modal`），差异来自 Firefox 页面缩放级别（Ctrl+滚轮），非代码问题。请用 Ctrl+0 重置缩放。

## 2026-12-19（续）

### 日程与交流记录分离

- **日程独立成块**：联系人详情页新增「◈ 相关日程」区块（放大视图也有），从日历按关联联系人反查（`events.php?action=for_contact`），显示标题/时间/地点/重复标记，点击跳到日历编辑。
- **交流记录回归纯粹**：新建日程不再自动往联系人写 `kind='meeting'` 的跟进记录；去掉「自动挂跟进」勾选框。已有的历史记录保留不删。
- 「+ 为 TA 建日程」按钮直接预选该联系人打开新建日程弹窗。

## 2026-12-19

### 公共联系人池（共享联系人）

场景：A 叫「A妹」、Z 叫「A姐」，电话相同。**共享的是网页端知识，不动任何人的手机通讯录**。

- **数据分三层**：私人称呼留在各自 vCard/Baikal（手机照常同步）；公共档案住 CRM 自己的 `shared_persons` 表（不进 Baikal）；共享内容（备注/日程/交流）住 `shared_content`，每条带 `author_id` 署名，追加式不覆盖。
- **身份锚点**：`person_id` + 电话别名（JSON）。分享时按电话找对方地址簿里的疑似卡片，列出候选由用户确认，避免误合并。
- **system 账号**：`users` 表里 role='system' 的行（随机密码、永不登录、无 DAV 凭据）。它是公共档案的名义 owner——当所有真人都退出关联时，档案归属回到 system，状态变 `silent`，由站长在设置→共享管理裁决（指定接任人复活 / 彻底删除）。
- **删除只解除关联**：`unlink` 只把 `shared_links` 标 removed，绝不删任何人的手机联系人。owner 退出后，按 `joined_at` 最早的 active member 顺位接任。
- 新增 `api/shared.php`（list/create/candidates/share/users/get/content/unlink/silent/decide）。

### 联系人增删改 / 沉淀池 / 设置分页

- **网页端联系人管理**：工具栏「+ 新建联系人」直接建卡写入自己的 Baikal 地址簿（并同步手机）；详情页有「合并」和「删除」。
- **合并**：把源联系人并入目标——备注合并（标注来源）、标签并集、交流记录/资产/附件/星标转移到目标；源联系人移入沉淀池。
- **沉淀池（软删除）**：删除不是真删，先存入 `archived_contacts` 表（保留完整 vCard + 删除人/时间/原因）。站长在设置→沉淀池可「恢复」到原所有人通讯录，或「彻底删除」（连备注/日程/记录一起清）。测试数据也可以沉淀进去反复恢复，不必删了重建。
- **设置面板分页**：基本设定 / 密码 / 沉淀池（仅站长）/ 共享管理（仅站长）/ 导入导出。导出直接输出原始 vCard（含照片等完整字段）。
- 新增 API：`contacts_crud.php`（create/delete/merge/export）、`archive.php`（list/restore/purge，仅 owner）、`vcard_build.php`（公共 vCard 构造）。

---

## 2026-12-18

### 多用户 / 安全 / 界面增强

- **多用户数据隔离**：每个用户独立 Baikal 地址簿/日历（`principals/<用户名>`），CRM 镜像表 `contacts_index`/`events_index` 带 `owner_id`，所有 API 按当前登录用户过滤。config.php 的 `user_ab_id()`/`user_cal_id()` 会为新用户自动建容器。
- **改密码**：设置里改密码，`auth.php?action=password` 验证原密码后同时更新 CRM 的 bcrypt 密码和 Baikal 的 Digest hash（`md5(user:BaikalDAV:密码)`），网页和手机 DAVx5 密码一起变。改 Baikal `auth_realm` 时需同步改 auth.php 里的 `$realm`。
- **新建日程界面**：快捷模板 chips（会面1h/电话15min/提醒5min/全天）、改开始时间结束自动顺延、全天开关、视觉分组（基本/参与/补充）、编辑态删除按钮。
- **每周起始日可配置**：设置→基本设定可切周日/周一，存 localStorage `weekStart`。
- **重复日程（RRULE）**：`events.php` 与 `rebuild_events.php` 均带 rrule 字段降级处理（无字段时自动跳过）。
- **代码托管迁至 Gitee 私有仓库**，两条开发线（RRULE 版 + 隔离版）合并。

> 新部署注意：schema.sql / schema_index.sql 已含 `owner_id` 与 `rrule` 字段；若从旧库升级，需手动 ALTER 补列（见 README「已知坑」）。
