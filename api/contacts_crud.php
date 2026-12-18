<?php
declare(strict_types=1);
require __DIR__ . '/config.php';
require __DIR__ . '/vcard_build.php';
header('Content-Type: application/json; charset=utf-8');
$u = require_user();
$action = $_GET['action'] ?? '';
$in = json_decode(file_get_contents('php://input'), true) ?: $_POST;
$method = $_SERVER['REQUEST_METHOD'];

/** Insert a card into the user's own Baikal addressbook + bump synctoken. */
function insert_card(string $raw, int $ownerId, string $username): array {
    $bak = db('baikal');
    $ab = user_ab_id($ownerId, $username);
    $card = parse_vcard($raw);
    $uid = $card['UID'][0]['value'] ?? '';
    if ($uid === '') return [0, ''];
    $uri = $uid . '.vcf';
    $etag = md5($raw);
    $bak->beginTransaction();
    try {
        $bak->prepare('INSERT INTO cards (addressbookid, uri, carddata, etag, size, lastmodified) VALUES (?,?,?,?,?,?)')
            ->execute([$ab, $uri, $raw, $etag, strlen($raw), time()]);
        $cardId = (int)$bak->lastInsertId();
        $bak->prepare('UPDATE addressbooks SET synctoken=synctoken+1 WHERE id=?')->execute([$ab]);
        $bak->prepare('INSERT INTO addressbookchanges (uri, synctoken, addressbookid, operation) VALUES (?, (SELECT synctoken FROM addressbooks WHERE id=?), ?, 1)')
            ->execute([$uri, $ab, $ab]);
        $bak->commit();
    } catch (Throwable $e) {
        $bak->rollBack();
        throw $e;
    }
    return [$cardId, $uid];
}

/** Remove a card from Baikal and keep a copy in the archive (soft delete). */
function archive_card(int $cardId, int $ownerId, int $deletedBy, string $reason): bool {
    $bak = db('baikal');
    $st = $bak->prepare('SELECT carddata, uri, addressbookid FROM cards WHERE id=?');
    $st->execute([$cardId]);
    $row = $st->fetch();
    if (!$row) return false;
    $card = parse_vcard((string)$row['carddata']);
    $uid = $card['UID'][0]['value'] ?? '';
    $name = $card['FN'][0]['value'] ?? '';

    $bak->beginTransaction();
    try {
        db()->prepare('INSERT INTO archived_contacts (uid, carddata, name, owner_id, deleted_by, reason) VALUES (?,?,?,?,?,?)')
            ->execute([$uid, $row['carddata'], $name, $ownerId, $deletedBy, $reason]);
        $bak->prepare('DELETE FROM cards WHERE id=?')->execute([$cardId]);
        $bak->prepare('UPDATE addressbooks SET synctoken=synctoken+1 WHERE id=?')->execute([$row['addressbookid']]);
        $bak->prepare('INSERT INTO addressbookchanges (uri, synctoken, addressbookid, operation) VALUES (?, (SELECT synctoken FROM addressbooks WHERE id=?), ?, 2)')
            ->execute([$row['uri'], $row['addressbookid'], $row['addressbookid']]);
        $bak->commit();
    } catch (Throwable $e) {
        $bak->rollBack();
        throw $e;
    }
    // clean CRM-side mirror + meta for this uid
    db()->prepare('DELETE FROM contacts_index WHERE uid=?')->execute([$uid]);
    db()->prepare('DELETE FROM contact_meta WHERE uid=?')->execute([$uid]);
    return true;
}

// ---- export: raw vCards of the current user ----
if ($action === 'export' && $method === 'GET') {
    $st = db('baikal')->prepare('SELECT c.carddata FROM cards c JOIN addressbooks a ON a.id=c.addressbookid
                                 WHERE a.principaluri=? ORDER BY c.id');
    $st->execute(['principals/' . $u['username']]);
    $blocks = [];
    foreach ($st as $r) {
        $raw = trim((string)$r['carddata']);
        if ($raw !== '') $blocks[] = $raw;
    }
    header('Content-Type: text/vcard; charset=utf-8');
    header('Content-Disposition: attachment; filename="zhu-crm-contacts-' . date('Y-m-d') . '.vcf"');
    echo implode("\r\n", $blocks) . "\r\n";
    exit;
}

// ---- create ----
if ($action === 'create' && $method === 'POST') {
    $fn = trim((string)($in['fn'] ?? ''));
    if ($fn === '') json_out(['error' => '请填写姓名'], 400);
    $raw = build_vcard($in);
    try {
        [$cardId, $uid] = insert_card($raw, (int)$u['id'], (string)$u['username']);
    } catch (Throwable $e) {
        json_out(['error' => '创建失败: ' . $e->getMessage()], 500);
    }
    if (!$cardId) json_out(['error' => '生成 vCard 失败'], 500);
    mirror_refresh_card($cardId);
    json_out(['ok' => true, 'id' => $cardId, 'uid' => $uid]);
}

// ---- delete (soft: archive) ----
if ($action === 'delete' && $method === 'POST') {
    $id = (int)($in['id'] ?? 0);
    if (!$id) json_out(['error' => 'id required'], 400);
    assert_card_owner($id, (int)$u['id']);
    try {
        $ok = archive_card($id, (int)$u['id'], (int)$u['id'], (string)($in['reason'] ?? 'manual'));
    } catch (Throwable $e) {
        json_out(['error' => '删除失败: ' . $e->getMessage()], 500);
    }
    if (!$ok) json_out(['error' => 'contact not found'], 404);
    json_out(['ok' => true, 'message' => '已移入沉淀联系人池']);
}

// ---- merge: merge source into target, then archive source ----
if ($action === 'merge' && $method === 'POST') {
    $targetId = (int)($in['target_id'] ?? 0);
    $sourceId = (int)($in['source_id'] ?? 0);
    if (!$targetId || !$sourceId || $targetId === $sourceId) json_out(['error' => '请选择两个不同的联系人'], 400);
    assert_card_owner($targetId, (int)$u['id']);
    assert_card_owner($sourceId, (int)$u['id']);

    $bak = db('baikal');
    $gt = $bak->prepare('SELECT carddata, uri, addressbookid FROM cards WHERE id=?');
    $gt->execute([$targetId]); $target = $gt->fetch();
    $gs = $bak->prepare('SELECT carddata, uri, addressbookid FROM cards WHERE id=?');
    $gs->execute([$sourceId]); $source = $gs->fetch();
    if (!$target || !$source) json_out(['error' => 'contact not found'], 404);

    $tc = parse_vcard((string)$target['carddata']);
    $sc = parse_vcard((string)$source['carddata']);
    $tName = $tc['FN'][0]['value'] ?? '';
    $sName = $sc['FN'][0]['value'] ?? '';

    // Merge note: append source note if non-empty and different
    $tNote = $tc['NOTE'][0]['value'] ?? '';
    $sNote = $sc['NOTE'][0]['value'] ?? '';
    if ($sNote !== '' && strpos($tNote, $sNote) === false) {
        $tNote = $tNote === '' ? $sNote : $tNote . "\n— 合并自「" . $sName . "」—\n" . $sNote;
    }
    // Merge categories
    $tCats = array_map(fn($x) => $x['value'] ?? '', $tc['CATEGORIES'] ?? []);
    $sCats = array_map(fn($x) => $x['value'] ?? '', $sc['CATEGORIES'] ?? []);
    $allCats = array_values(array_unique(array_filter(array_merge($tCats, $sCats), 'strlen')));

    // Rebuild target vCard: drop old NOTE/CATEGORIES, then add merged versions before END:VCARD
    $raw = str_replace(["\r\n", "\r"], "\n", (string)$target['carddata']);
    $lines = explode("\n", $raw);
    $unfolded = [];
    foreach ($lines as $ln) {
        $ln = rtrim($ln, "\r");
        if (($ln[0] ?? '') === ' ' || ($ln[0] ?? '') === "\t") {
            if (!empty($unfolded)) $unfolded[count($unfolded) - 1] .= substr($ln, 1);
        } elseif ($ln !== '') $unfolded[] = $ln;
    }
    $final = [];
    foreach ($unfolded as $ln) {
        $key = strtoupper(explode(';', explode(':', $ln, 2)[0])[0]);
        if (in_array($key, ['NOTE', 'CATEGORIES'], true)) continue; // drop all old ones
        if (strtoupper(trim($ln)) === 'END:VCARD') {
            if ($tNote !== '') $final[] = 'NOTE:' . str_replace(["\n", "\r"], '\\n', $tNote);
            if ($allCats) $final[] = 'CATEGORIES:' . implode(',', array_map(fn($x) => str_replace(',', '\\,', $x), $allCats));
        }
        $final[] = $ln;
    }
    $newRaw = implode("\r\n", $final) . "\r\n";
    $newEtag = md5($newRaw);
    $bak->prepare('UPDATE cards SET carddata=?, etag=?, lastmodified=?, size=? WHERE id=?')
        ->execute([$newRaw, $newEtag, time(), strlen($newRaw), $targetId]);

    // Move source's CRM-side data to target
    $tUid = $tc['UID'][0]['value'] ?? '';
    $sUid = $sc['UID'][0]['value'] ?? '';
    if ($sUid !== '' && $tUid !== '') {
        foreach (['interactions', 'deals', 'relationships'] as $tbl) {
            if ($tbl === 'relationships') {
                db()->prepare("UPDATE relationships SET uid_a=? WHERE uid_a=?")->execute([$tUid, $sUid]);
                db()->prepare("UPDATE relationships SET uid_b=? WHERE uid_b=?")->execute([$tUid, $sUid]);
            } else {
                db()->prepare("UPDATE $tbl SET uid=? WHERE uid=?")->execute([$tUid, $sUid]);
            }
        }
        db()->prepare('UPDATE attachments SET uid=? WHERE uid=?')->execute([$tUid, $sUid]);
        // starred: if either starred, target becomes starred
        $st = db()->prepare('SELECT starred FROM contact_meta WHERE uid=?'); $st->execute([$sUid]); $sStar = (int)$st->fetchColumn();
        if ($sStar) {
            db()->prepare('INSERT INTO contact_meta (uid, owner_id, visibility, starred) VALUES (?,?,?,1) ON DUPLICATE KEY UPDATE starred=1')
                ->execute([$tUid, (int)$u['id'], 'private']);
        }
    }

    // archive source (removes card + mirror)
    try {
        archive_card($sourceId, (int)$u['id'], (int)$u['id'], 'merge:' . $tUid);
    } catch (Throwable $e) {
        json_out(['error' => '合并失败: ' . $e->getMessage()], 500);
    }
    mirror_refresh_card($targetId);
    json_out(['ok' => true, 'target_id' => $targetId, 'target_uid' => $tUid, 'merged_name' => $sName]);
}

json_out(['error' => 'unknown action'], 400);
