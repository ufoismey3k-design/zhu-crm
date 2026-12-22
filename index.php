<?php
declare(strict_types=1);
require __DIR__ . '/api/config.php';
start_session();
$logged = !empty($_SESSION['uid']);
?>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Zhu CRM · 人脉中枢</title>
<link rel="stylesheet" href="assets/style.css?v=<?= filemtime(__DIR__ . '/assets/style.css') ?>">
<?php $themeCss = __DIR__ . '/theme/theme.css'; if (is_file($themeCss)): ?>
<link rel="stylesheet" href="theme/theme.css?v=<?= filemtime($themeCss) ?>">
<?php endif; ?>
<?php $themeJs = __DIR__ . '/theme/theme.js'; if (is_file($themeJs)): ?>
<script src="theme/theme.js?v=<?= filemtime($themeJs) ?>"></script>
<?php endif; ?>
</head>
<body>
<div class="bg-grid"></div>
<div class="bg-glow"></div>

<!-- ============ LOGIN ============ -->
<section id="loginView" class="login-wrap" <?= $logged ? 'hidden' : '' ?>>
  <div class="login-card">
    <div class="login-emblem">祝</div>
    <h1 class="login-title">ZHU <span>CRM</span></h1>
    <p class="login-sub">人脉中枢 · 关系图谱</p>
    <form id="loginForm" autocomplete="off">
      <label class="field"><span>账号</span><input name="username" id="loginUser" placeholder="username" autocomplete="username"></label>
      <label class="field"><span>密码</span><input name="password" id="loginPass" type="password" placeholder="••••••••" autocomplete="current-password"></label>
      <div class="login-err" id="loginErr"></div>
      <button class="btn-gold" type="submit">进入中枢 <span>→</span></button>
    </form>
    <div class="login-foot">ZHU.GD · PRIVATE NETWORK</div>
  </div>
</section>

<!-- ============ APP ============ -->
<section id="appView" class="app" <?= $logged ? '' : 'hidden' ?>>
  <header class="topbar">
    <div class="brand"><span class="brand-mark">祝</span><span class="brand-text">ZHU<span>CRM</span></span></div>
    <nav class="tabs" id="mainTabs">
      <button class="tab active" data-tab="contacts">通讯录</button>
      <button class="tab" data-tab="shared">共享联系人</button>
      <button class="tab" data-tab="graph">关系图谱</button>
      <button class="tab" data-tab="deals">共同资产</button>
      <button class="tab" data-tab="timeline">动态</button>
      <button class="tab" data-tab="calendar">日历日程</button>
    </nav>
    <div class="user-box"><span id="userName"></span><button id="settingsBtn" class="icon-btn" title="设置">⚙</button><button id="logoutBtn" class="icon-btn" title="退出">⏻</button></div>
  </header>

  <!-- CONTACTS -->
  <main id="tab-contacts" class="tab-panel active">
    <div class="toolbar">
      <div class="search-box"><span class="search-ic">⌕</span><input id="searchInput" placeholder="搜索姓名 / 公司 / 电话…"></div>
      <div class="scope-switch" id="scopeSwitch">
        <button class="scope active" data-scope="all">全部</button>
        <button class="scope" data-scope="shared">公客</button>
        <button class="scope" data-scope="mine">私客</button>
        <button class="scope" data-scope="starred">星标</button>
      </div>
      <div class="result-count" id="resultCount">载入中…</div>
      <button class="btn-add" id="addContactBtn" style="margin-left:auto"><span class="btn-add-plus">+</span> 新建联系人</button>
    </div>
    <div class="cat-bar" id="catBar"></div>
    <div id="birthBar" class="birth-bar"></div>
    <div id="starBar" class="star-bar"></div>
    <div class="contact-grid" id="contactGrid"><div class="loading">正在唤醒人脉网络…</div></div>
    <div class="pager">
      <button class="btn-sm" id="prevPage">← 上一页</button>
      <span id="pageInfo"></span>
      <button class="btn-sm" id="nextPage">下一页 →</button>
      <label class="page-size">每页
        <select id="pageSize"><option>10</option><option>20</option><option value="50" selected>50</option><option>100</option><option>200</option></select>
      </label>
    </div>
  </main>

  <!-- SHARED CONTACTS -->
  <main id="tab-shared" class="tab-panel">
    <div class="toolbar"><div class="result-count" id="sharedCount">载入中…</div><button class="btn-sm" id="sharedRefresh">↻ 刷新</button></div>
    <div id="sharedList"><div class="loading">正在载入共享联系人…</div></div>
  </main>

  <!-- GRAPH -->
  <main id="tab-graph" class="tab-panel">
    <div class="panel-head">
      <div><h2>人物关系图谱</h2><p class="muted">点击两个联系人，定义他们之间的关系，织成你的关系网</p></div>
      <button class="btn-ghost" id="addRelBtn">+ 新增关系</button>
    </div>
    <div id="graphBox" class="graph-box"><div class="loading">正在绘制关系网络…</div></div>
    <div class="rel-section">
      <h3>◈ 关系清单</h3>
      <div id="relTable"></div>
    </div>
  </main>

  <!-- DEALS -->
  <main id="tab-deals" class="tab-panel">
    <div class="panel-head">
      <div><h2>共同资产</h2><p class="muted">合同 / 订单 / 拜访 / 资产 — 家人共享可见</p></div>
      <button class="btn-ghost" id="addDealBtn">+ 新增记录</button>
    </div>
    <div class="deal-list" id="dealList"></div>
  </main>

  <!-- TIMELINE -->
  <main id="tab-timeline" class="tab-panel">
    <div class="panel-head"><div><h2>互动动态</h2><p class="muted">每一次沟通，都是关系的沉淀</p></div></div>
    <div class="timeline" id="timelineList"></div>
  </main>

  <!-- CALENDAR -->
  <main id="tab-calendar" class="tab-panel">
    <div class="panel-head">
      <div><h2>日历与日程</h2><p class="muted">日程与手机日历双向同步；点击日期查看当日安排，悬停日期可快速新建</p></div>
      <button class="btn-ghost" id="addEventBtn">+ 新建日程</button>
    </div>
    <div class="cal-toolbar">
      <button class="btn-sm" id="calPrev">‹ 上月</button>
      <b id="calTitle"></b>
      <button class="btn-sm" id="calNext">下月 ›</button>
      <button class="btn-sm" id="calToday">今天</button>
    </div>
    <div class="cal-layout">
      <div class="cal-month" id="calMonth"></div>
      <aside class="cal-side">
        <h3 id="calDayTitle">当日日程</h3>
        <div id="calDayList"></div>
      </aside>
    </div>
  </main>
</section>

<!-- ============ CONTACT DETAIL DRAWER ============ -->
<div class="drawer-mask" id="drawerMask" hidden></div>
<aside class="drawer" id="drawer" hidden>
  <button class="drawer-close" id="drawerClose">×</button>
  <div id="drawerBody"></div>
</aside>

<!-- ============ MODAL ============ -->
<div class="modal-mask" id="modalMask" hidden>
  <div class="modal" id="modalBox"></div>
</div>

<!-- ============ LIGHTBOX ============ -->
<div class="lightbox-mask" id="lightboxMask" hidden>
  <div class="lightbox-box" id="lightboxBox"></div>
</div>

<!-- ============ TIME PICKER ============ -->
<div class="tp-mask" id="tpMask" hidden>
  <div class="modal modal-timepick" id="tpBox"></div>
</div>

<div class="toast" id="toast"></div>
<script src="https://cdn.jsdelivr.net/npm/vis-network@9.1.9/standalone/umd/vis-network.min.js"></script>
<script src="assets/lunar.js?v=<?= filemtime(__DIR__ . '/assets/lunar.js') ?>"></script>
<script src="assets/app.js?v=<?= filemtime(__DIR__ . '/assets/app.js') ?>"></script>
</body>
</html>
