<?php
declare(strict_types=1);
require __DIR__ . '/config.php';
header('Content-Type: application/json; charset=utf-8');
$u = require_user();
$uid = (int)$u['id'];
$action = $_GET['action'] ?? 'list';
$in = json_decode(file_get_contents('php://input'), true) ?: $_POST;
$method = $_SERVER['REQUEST_METHOD'];

function system_user_id(): int {
    $st = db()->prepare("SELECT id FROM users WHERE username='system' AND role='system'");
    $st->execute();
    return (int)($st->fetchColumn() ?: 0);
}

/** Refresh a person's status + nominal owner after link changes. */
function refresh_person(int $personId): void {
    $st = db()->prepare("SELECT user_id, role FROM shared_links WHERE person_id=? AND status='active' ORDER BY joined_at ASC");
    $st->execute([$personId]);
    $active = $st->fetchAll();
    $sysId = system_user_id();
    if (!$active) {
        db()->prepare("UPDATE shared_persons SET status='silent', owner_id=? WHERE id=?")->execute([$sysId, $personId]);
    } else {
        $owner = null;
        foreach ($active as $a) if ($a['role'] === 'owner') { $owner = (int)$a['user_id']; break; }
        if ($owner === null) { // no owner link — promote earliest member
            $owner = (int)$active[0]['user_id'];
            db()->prepare("UPDATE shared_links SET role='owner' WHERE person_id=? AND user_id=?")->execute([$personId, $owner]);
        }
        db()->prepare("UPDATE shared_persons SET status='active', owner_id=? WHERE id=?")->execute([$owner, $personId]);
    }
}

function person_view(int $personId, int $viewerId): ?array {
    $st = db()->prepare('SELECT p.*, u.displayname AS owner_name FROM shared_persons p LEFT JOIN users u ON u.id=p.owner_id WHERE p.id=?');
    $st->execute([$personId]);
    $p = $st->fetch();
    if (!$p) return null;
    $ls = db()->prepare('SELECT l.user_id, l.role, l.joined_at, u.displayname FROM shared_links l LEFT JOIN users u ON u.id=l.user_id WHERE l.person_id=? AND l.status="active" ORDER BY l.joined_at');
    $ls->execute([$personId]);
    $p['members'] = $ls->fetchAll();
    $cs = db()->prepare('SELECT c.*, u.displayname AS author_name FROM shared_content c LEFT JOIN users u ON u.id=c.author_id WHERE c.person_id=? ORDER BY c.created_at DESC LIMIT 100');
    $cs->execute([$personId]);
    $p['content'] = $cs->fetchAll();
    $mine = db()->prepare('SELECT status FROM shared_links WHERE person_id=? AND user_id=?');
    $mine->execute([$personId, $viewerId]);
    $p['my_status'] = $mine->fetchColumn() ?: 'none';

    // Public memo blocks from every member's own contact, aggregated with署名.
    // Only blocks explicitly marked scope='shared' are visible to all members.
    $notes = [];
    $links = db()->prepare('SELECT l.user_id, l.uid, u.displayname FROM shared_links l LEFT JOIN users u ON u.id=l.user_id WHERE l.person_id=? AND l.status="active" AND l.uid IS NOT NULL');
    $links->execute([$personId]);
    foreach ($links as $link) {
        $ms = db()->prepare('SELECT note_blocks FROM contact_meta WHERE uid=? AND owner_id=?');
        $ms->execute([$link['uid'], $link['user_id']]);
        $raw = $ms->fetchColumn();
        if (!$raw) continue;
        $blocks = json_decode((string)$raw, true) ?: [];
        foreach ($blocks as $b) {
            if (($b['scope'] ?? 'private') !== 'shared') continue;
            if (trim((string)($b['text'] ?? '')) === '') continue;
            $notes[] = [
                'author' => $link['displayname'] ?? '',
                'label'  => $b['label'] ?? '',
                'text'   => $b['text'],
            ];
        }
    }
    $p['shared_notes'] = $notes;
    return $p;
}

// ---- list: public people I'm linked to ----
if ($action === 'list' && $method === 'GET') {
    $st = db()->prepare('SELECT p.id, p.label, p.phones, p.status, p.owner_id, p.created_at, u.displayname AS owner_name
                         FROM shared_persons p JOIN shared_links l ON l.person_id=p.id
                         LEFT JOIN users u ON u.id=p.owner_id
                         WHERE l.user_id=? AND l.status="active" ORDER BY p.created_at DESC');
    $st->execute([$uid]);
    json_out(['items' => $st->fetchAll()]);
}

// ---- create: turn one of my contacts into a shared person ----
if ($action === 'create' && $method === 'POST') {
    $id = (int)($in['card_id'] ?? 0);
    if (!$id) json_out(['error' => 'card_id required'], 400);
    assert_card_owner($id, $uid);
    $st = db('baikal')->prepare('SELECT carddata FROM cards WHERE id=?');
    $st->execute([$id]);
    $card = parse_vcard((string)$st->fetchColumn());
    $name = $card['FN'][0]['value'] ?? '';
    $phones = array_values(array_unique(array_filter(array_map(fn($t) => $t['value'] ?? '', $card['TEL'] ?? []), 'strlen')));
    if (!$phones) json_out(['error' => '这个联系人没有电话，无法建立公共档案（电话是匹配依据）'], 400);
    $label = trim((string)($in['label'] ?? $name));
    if ($label === '') $label = $phones[0];

    db()->beginTransaction();
    try {
        db()->prepare('INSERT INTO shared_persons (label, phones, status, owner_id, created_by) VALUES (?,?,?,?,?)')
            ->execute([$label, json_encode($phones, JSON_UNESCAPED_UNICODE), 'active', $uid, $uid]);
        $pid = (int)db()->lastInsertId();
        db()->prepare('INSERT INTO shared_links (person_id, user_id, role, uid, status) VALUES (?,?,?,?,?)')
            ->execute([$pid, $uid, 'owner', $card['UID'][0]['value'] ?? null, 'active']);
        db()->commit();
    } catch (Throwable $e) {
        db()->rollBack();
        json_out(['error' => '创建失败: ' . $e->getMessage()], 500);
    }
    json_out(['ok' => true, 'id' => $pid, 'label' => $label]);
}

// ---- candidates: find another user's contact cards matching these phones ----
if ($action === 'candidates' && $method === 'GET') {
    $personId = (int)($_GET['person_id'] ?? 0);
    $toUser = (int)($_GET['to_user'] ?? 0);
    $st = db()->prepare('SELECT phones FROM shared_persons WHERE id=?');
    $st->execute([$personId]);
    $phones = json_decode((string)$st->fetchColumn(), true) ?: [];
    if (!$phones || !$toUser) json_out(['items' => []]);
    $target = db()->prepare('SELECT username FROM users WHERE id=?');
    $target->execute([$toUser]);
    $uname = $target->fetchColumn();
    if (!$uname) json_out(['error' => '用户不存在'], 404);
    // fetch all cards in target's addressbook, match by phone
    $cs = db('baikal')->prepare('SELECT c.id, c.carddata FROM cards c JOIN addressbooks a ON a.id=c.addressbookid WHERE a.principaluri=?');
    $cs->execute(['principals/' . $uname]);
    $items = [];
    foreach ($cs as $row) {
        $c = parse_vcard((string)$row['carddata']);
        $nums = array_map(fn($t) => $t['value'] ?? '', $c['TEL'] ?? []);
        $hit = array_intersect($phones, $nums);
        if ($hit) $items[] = ['id' => (int)$row['id'], 'name' => $c['FN'][0]['value'] ?? '', 'matched' => array_values($hit)];
    }
    json_out(['items' => $items]);
}

// ---- share: link another user (and optionally their matched card) ----
if ($action === 'share' && $method === 'POST') {
    $personId = (int)($in['person_id'] ?? 0);
    $toUser = (int)($in['to_user'] ?? 0);
    $cardId = (int)($in['card_id'] ?? 0);
    if (!$personId || !$toUser) json_out(['error' => '参数不完整'], 400);
    // only current owner or system can share
    $st = db()->prepare('SELECT owner_id FROM shared_persons WHERE id=?');
    $st->execute([$personId]);
    $owner = (int)$st->fetchColumn();
    if ($owner !== $uid && $owner !== system_user_id()) json_out(['error' => '只有档案所有人可以分享'], 403);
    $cardUid = null;
    if ($cardId) {
        $cs = db('baikal')->prepare('SELECT carddata FROM cards WHERE id=?');
        $cs->execute([$cardId]);
        $c = parse_vcard((string)$cs->fetchColumn());
        $cardUid = $c['UID'][0]['value'] ?? null;
    }
    try {
        db()->prepare('INSERT INTO shared_links (person_id, user_id, role, uid, status) VALUES (?,?,?,?,?) ON DUPLICATE KEY UPDATE status="active", uid=VALUES(uid)')
            ->execute([$personId, $toUser, 'member', $cardUid, 'active']);
    } catch (Throwable $e) {
        json_out(['error' => '分享失败: ' . $e->getMessage()], 500);
    }
    json_out(['ok' => true, 'person' => person_view($personId, $uid)]);
}

// ---- users list (for share picker) ----
if ($action === 'users' && $method === 'GET') {
    $st = db()->query('SELECT id, displayname FROM users WHERE role != "system" ORDER BY id');
    json_out(['items' => $st->fetchAll()]);
}

// ---- get one ----
if ($action === 'get' && $method === 'GET') {
    $personId = (int)($_GET['person_id'] ?? 0);
    $p = person_view($personId, $uid);
    if (!$p) json_out(['error' => 'not found'], 404);
    // only linked users, or owner, may view
    if ($p['my_status'] !== 'active' && ($u['role'] ?? '') !== 'owner') json_out(['error' => '无权查看'], 403);
    json_out(['person' => $p]);
}

// ---- add署名 content ----
if ($action === 'content' && $method === 'POST') {
    $personId = (int)($in['person_id'] ?? 0);
    $kind = (string)($in['kind'] ?? 'note');
    $content = trim((string)($in['content'] ?? ''));
    if (!$personId || $content === '') json_out(['error' => '内容不能为空'], 400);
    if (!in_array($kind, ['note', 'event', 'interaction'], true)) $kind = 'note';
    $link = db()->prepare('SELECT 1 FROM shared_links WHERE person_id=? AND user_id=? AND status="active"');
    $link->execute([$personId, $uid]);
    if (!$link->fetchColumn() && ($u['role'] ?? '') !== 'owner') json_out(['error' => '无权参与'], 403);
    db()->prepare('INSERT INTO shared_content (person_id, author_id, kind, content) VALUES (?,?,?,?)')
        ->execute([$personId, $uid, $kind, mb_substr($content, 0, 4000)]);
    json_out(['ok' => true, 'person' => person_view($personId, $uid)]);
}

// ---- unlink: remove MY association only (never touches phone contacts) ----
if ($action === 'unlink' && $method === 'POST') {
    $personId = (int)($in['person_id'] ?? 0);
    db()->prepare('UPDATE shared_links SET status="removed", removed_at=NOW() WHERE person_id=? AND user_id=?')
        ->execute([$personId, $uid]);
    refresh_person($personId);
    json_out(['ok' => true]);
}

// ---- owner: silent list ----
if ($action === 'silent' && $method === 'GET') {
    if (($u['role'] ?? '') !== 'owner') json_out(['error' => '仅站长可访问'], 403);
    $st = db()->query('SELECT p.id, p.label, p.phones, p.created_at, u.displayname AS creator FROM shared_persons p LEFT JOIN users u ON u.id=p.created_by WHERE p.status="silent" ORDER BY p.created_at DESC');
    json_out(['items' => $st->fetchAll()]);
}

// ---- owner: decide on a silent person ----
if ($action === 'decide' && $method === 'POST') {
    if (($u['role'] ?? '') !== 'owner') json_out(['error' => '仅站长可访问'], 403);
    $personId = (int)($in['person_id'] ?? 0);
    $decision = (string)($in['decision'] ?? '');
    if ($decision === 'purge') {
        db()->beginTransaction();
        try {
            db()->prepare('DELETE FROM shared_content WHERE person_id=?')->execute([$personId]);
            db()->prepare('DELETE FROM shared_links WHERE person_id=?')->execute([$personId]);
            db()->prepare('DELETE FROM shared_persons WHERE id=?')->execute([$personId]);
            db()->commit();
        } catch (Throwable $e) { db()->rollBack(); json_out(['error' => $e->getMessage()], 500); }
        json_out(['ok' => true, 'message' => '公共档案已彻底删除']);
    }
    if ($decision === 'reactivate') {
        $toUser = (int)($in['to_user'] ?? 0);
        if (!$toUser) json_out(['error' => '请指定接任人'], 400);
        db()->prepare('INSERT INTO shared_links (person_id, user_id, role, status) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE role="owner", status="active"')
            ->execute([$personId, $toUser, 'owner', 'active']);
        refresh_person($personId);
        json_out(['ok' => true, 'message' => '已重新激活']);
    }
    json_out(['error' => '未知决定'], 400);
}

json_out(['error' => 'unknown action'], 400);
