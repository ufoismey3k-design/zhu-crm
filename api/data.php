<?php
declare(strict_types=1);
require __DIR__ . '/config.php';
header('Content-Type: application/json; charset=utf-8');
$u = require_user();
$action = $_GET['action'] ?? '';
$method = $_SERVER['REQUEST_METHOD'];
$in = in_array($method, ['POST', 'DELETE'], true)
    ? (json_decode(file_get_contents('php://input'), true) ?: $_POST)
    : $_GET;
if ($method === 'DELETE' && !isset($in['id']) && isset($_GET['id'])) $in['id'] = $_GET['id'];

// ---- interactions ----
if ($action === 'interactions' && $method === 'POST') {
    $uid = (string)($in['uid'] ?? '');
    $content = trim((string)($in['content'] ?? ''));
    $kind = in_array($in['kind'] ?? '', ['call','meeting','wechat','email','visit','note'], true) ? $in['kind'] : 'note';
    $when = (string)($in['happened_at'] ?? date('Y-m-d H:i:s'));
    if (!$uid || $content === '') json_out(['error' => 'uid and content required'], 400);
    $oc = db()->prepare('SELECT 1 FROM contacts_index WHERE uid=? AND owner_id=?');
    $oc->execute([$uid, (int)$u['id']]);
    if (!$oc->fetchColumn()) json_out(['error' => 'not found'], 404);
    $st = db()->prepare('INSERT INTO interactions (uid, author_id, kind, content, happened_at) VALUES (?,?,?,?,?)');
    $st->execute([$uid, $u['id'], $kind, $content, $when]);
    json_out(['ok' => true, 'id' => db()->lastInsertId()]);
}
if ($action === 'interactions' && $method === 'DELETE') {
    $id = (int)($in['id'] ?? 0);
    $st = db()->prepare('DELETE FROM interactions WHERE id=? AND author_id=?');
    $st->execute([$id, $u['id']]);
    json_out(['ok' => true]);
}
if ($action === 'timeline') {
    $st = db()->prepare('SELECT i.*, u.displayname AS author FROM interactions i JOIN users u ON u.id=i.author_id JOIN contacts_index ci ON ci.uid=i.uid WHERE ci.owner_id=? ORDER BY i.happened_at DESC LIMIT 200');
    $st->execute([(int)$u['id']]);
    json_out(['items' => $st->fetchAll()]);
}

// ---- relationships ----
if ($action === 'relations' && $method === 'GET') {
    $rows = db()->prepare('SELECT r.*, a.displayname AS author FROM relationships r JOIN users a ON a.id=r.author_id JOIN contacts_index ci ON ci.uid=r.uid_a WHERE ci.owner_id=?');
    $rows->execute([(int)$u['id']]);
    $rows = $rows->fetchAll();
    // resolve names from mirror (only this owner's contacts)
    $names = [];
    $ns = db()->prepare('SELECT uid, name FROM contacts_index WHERE owner_id=?');
    $ns->execute([(int)$u['id']]);
    foreach ($ns as $r) $names[$r['uid']] = $r['name'];
    foreach ($rows as &$r) {
        $r['name_a'] = $names[$r['uid_a']] ?? substr($r['uid_a'], 0, 8);
        $r['name_b'] = $names[$r['uid_b']] ?? substr($r['uid_b'], 0, 8);
    }
    json_out(['relations' => $rows]);
}
if ($action === 'relations' && $method === 'POST') {
    $a = (string)($in['uid_a'] ?? '');
    $b = (string)($in['uid_b'] ?? '');
    $label = trim((string)($in['label'] ?? '关系'));
    if (!$a || !$b || $a === $b) json_out(['error' => 'need two distinct contacts'], 400);
    $oc = db()->prepare('SELECT 1 FROM contacts_index WHERE uid=? AND owner_id=?');
    $oc->execute([$a, (int)$u['id']]);
    $okA = $oc->fetchColumn();
    $oc->execute([$b, (int)$u['id']]);
    if (!$okA || !$oc->fetchColumn()) json_out(['error' => 'not found'], 404);
    $st = db()->prepare('INSERT IGNORE INTO relationships (uid_a, uid_b, label, author_id) VALUES (?,?,?,?)');
    $st->execute([$a, $b, $label, $u['id']]);
    json_out(['ok' => true]);
}
if ($action === 'relations' && $method === 'DELETE') {
    $id = (int)($in['id'] ?? 0);
    db()->prepare('DELETE FROM relationships WHERE id=?')->execute([$id]);
    json_out(['ok' => true]);
}

// ---- deals (contract/order/visit/asset) ----
if ($action === 'deals' && $method === 'GET') {
    $rows = db()->prepare('SELECT d.*, u.displayname AS author FROM deals d JOIN users u ON u.id=d.author_id JOIN contacts_index ci ON ci.uid=d.uid WHERE ci.owner_id=? ORDER BY d.created_at DESC');
    $rows->execute([(int)$u['id']]);
    json_out(['deals' => $rows->fetchAll()]);
}
if ($action === 'deals' && $method === 'POST') {
    $uid = (string)($in['uid'] ?? '');
    $kind = in_array($in['kind'] ?? '', ['contract','order','visit','asset'], true) ? $in['kind'] : 'contract';
    $title = trim((string)($in['title'] ?? ''));
    if ($title === '') json_out(['error' => 'title required'], 400);
    $amount = ($in['amount'] ?? '') !== '' ? (float)$in['amount'] : null;
    $status = (string)($in['status'] ?? '');
    $detail = (string)($in['detail'] ?? '');
    $vis = in_array($in['visibility'] ?? '', ['private','shared'], true) ? $in['visibility'] : 'shared';
    $oc = db()->prepare('SELECT 1 FROM contacts_index WHERE uid=? AND owner_id=?');
    $oc->execute([$uid, (int)$u['id']]);
    if (!$oc->fetchColumn()) json_out(['error' => 'not found'], 404);
    $st = db()->prepare('INSERT INTO deals (uid, author_id, kind, title, amount, status, detail, visibility) VALUES (?,?,?,?,?,?,?,?)');
    $st->execute([$uid, $u['id'], $kind, $title, $amount, $status, $detail, $vis]);
    json_out(['ok' => true, 'id' => db()->lastInsertId()]);
}
if ($action === 'deals' && $method === 'DELETE') {
    $id = (int)($in['id'] ?? 0);
    db()->prepare('DELETE FROM deals WHERE id=? AND author_id=?')->execute([$id, $u['id']]);
    json_out(['ok' => true]);
}
json_out(['error' => 'unknown action'], 400);
