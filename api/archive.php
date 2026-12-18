<?php
declare(strict_types=1);
require __DIR__ . '/config.php';
require __DIR__ . '/vcard_build.php';
header('Content-Type: application/json; charset=utf-8');
$u = require_user();
if (($u['role'] ?? '') !== 'owner') json_out(['error' => '仅站长可访问'], 403);

$action = $_GET['action'] ?? 'list';
$in = json_decode(file_get_contents('php://input'), true) ?: $_POST;
$method = $_SERVER['REQUEST_METHOD'];

// list archived contacts
if ($action === 'list' && $method === 'GET') {
    $rows = db()->query('SELECT a.id, a.uid, a.name, a.owner_id, a.deleted_at, a.reason,
                         u.displayname AS deleted_by_name, o.displayname AS owner_name
                         FROM archived_contacts a
                         LEFT JOIN users u ON u.id=a.deleted_by
                         LEFT JOIN users o ON o.id=a.owner_id
                         ORDER BY a.deleted_at DESC LIMIT 500')->fetchAll();
    json_out(['items' => $rows]);
}

// restore: put the card back into its owner's addressbook
if ($action === 'restore' && $method === 'POST') {
    $id = (int)($in['id'] ?? 0);
    $st = db()->prepare('SELECT * FROM archived_contacts WHERE id=?');
    $st->execute([$id]);
    $a = $st->fetch();
    if (!$a) json_out(['error' => 'not found'], 404);
    $raw = (string)$a['carddata'];
    $newOwner = (int)($in['owner_id'] ?? $a['owner_id']);
    $ownerRow = db()->prepare('SELECT username FROM users WHERE id=?');
    $ownerRow->execute([$newOwner]);
    $uname = $ownerRow->fetchColumn();
    if (!$uname) json_out(['error' => '目标用户不存在'], 400);
    // check uid not already active
    $card = parse_vcard($raw);
    $uid = $card['UID'][0]['value'] ?? '';
    $dup = db()->prepare('SELECT card_id FROM contacts_index WHERE uid=?');
    $dup->execute([$uid]);
    if ($dup->fetchColumn()) json_out(['error' => '该联系人已存在于通讯录'], 409);
    try {
        $bak = db('baikal');
        $ab = user_ab_id($newOwner, (string)$uname);
        $uri = $uid . '.vcf';
        $etag = md5($raw);
        $bak->prepare('INSERT INTO cards (addressbookid, uri, carddata, etag, size, lastmodified) VALUES (?,?,?,?,?,?)')
            ->execute([$ab, $uri, $raw, $etag, strlen($raw), time()]);
        $cardId = (int)$bak->lastInsertId();
        $bak->prepare('UPDATE addressbooks SET synctoken=synctoken+1 WHERE id=?')->execute([$ab]);
        $bak->prepare('INSERT INTO addressbookchanges (uri, synctoken, addressbookid, operation) VALUES (?, (SELECT synctoken FROM addressbooks WHERE id=?), ?, 1)')
            ->execute([$uri, $ab, $ab]);
        db()->prepare('DELETE FROM archived_contacts WHERE id=?')->execute([$id]);
        mirror_refresh_card($cardId);
    } catch (Throwable $e) {
        json_out(['error' => '恢复失败: ' . $e->getMessage()], 500);
    }
    json_out(['ok' => true, 'id' => $cardId, 'uid' => $uid]);
}

// permanent delete: erase archive entry (and optionally its CRM meta)
if ($action === 'purge' && $method === 'POST') {
    $id = (int)($in['id'] ?? 0);
    $st = db()->prepare('SELECT uid FROM archived_contacts WHERE id=?');
    $st->execute([$id]);
    $uid = $st->fetchColumn();
    if ($uid === false) json_out(['ok' => true]);
    db()->prepare('DELETE FROM archived_contacts WHERE id=?')->execute([$id]);
    db()->prepare('DELETE FROM contact_meta WHERE uid=?')->execute([$uid]);
    db()->prepare('DELETE FROM interactions WHERE uid=?')->execute([$uid]);
    db()->prepare('DELETE FROM deals WHERE uid=?')->execute([$uid]);
    json_out(['ok' => true]);
}

json_out(['error' => 'unknown action'], 400);
