<?php
declare(strict_types=1);
/**
 * Rebuild contacts_index mirror from Baikal cards.
 * Incremental: skips cards whose etag matches the mirror.
 * Usage: php rebuild_index.php [--full]
 *        curl .../api/rebuild_index.php?token=xxx  (web-triggered)
 */
require __DIR__ . '/config.php';

$full = in_array('--full', $argv ?? [], true) || !empty($_GET['full']);
$t0 = microtime(true);

$changed = 0; $added = 0; $updated = 0; $removed = 0;

$crm = db();
$bak = db('baikal');

// Load CRM meta
$metas = [];
foreach ($crm->query('SELECT * FROM contact_meta') as $m) $metas[$m['uid']] = $m;

// Fetch all cards with etag (uid is parsed from carddata)
$cards = $bak->query('SELECT id, carddata, etag, lastmodified FROM cards ORDER BY id')->fetchAll();

// existing etags + content fingerprints from mirror
$existing = [];
foreach ($crm->query('SELECT uid, card_id, card_etag, content_fp FROM contacts_index') as $r) {
    $existing[$r['uid']] = $r;
}

$seen = [];
$reformat = 0; // cards whose etag changed but content fingerprint did not
foreach ($cards as $row) {
    $card = parse_vcard((string)$row['carddata']);
    $c = vcard_to_contact($card, (int)$row['id']);
    $uid = $c['uid'];
    if ($uid === '') continue;
    $seen[$uid] = true;

    $etag = (string)($row['etag'] ?? '');
    if (!$full && isset($existing[$uid]) && $existing[$uid]['card_etag'] === $etag) {
        continue; // unchanged card
    }

    // ETag = md5(raw bytes), so a DAVx5 reformat (line order / CRLF) bumps it
    // even when nothing meaningful changed. Compare a normalized content
    // fingerprint: if identical, just refresh etag and leave starred/meta alone.
    $fp = vcard_fingerprint((string)$row['carddata']);
    if (!$full && isset($existing[$uid]) && !empty($existing[$uid]['content_fp']) && $existing[$uid]['content_fp'] === $fp) {
        $crm->prepare('UPDATE contacts_index SET card_etag=?, card_mtime=?, synced_at=NOW() WHERE uid=?')
            ->execute([$etag, (int)($row['lastmodified'] ?? 0), $uid]);
        $reformat++;
        continue;
    }

    $m = $metas[$uid] ?? null;
    $visibility = $m['visibility'] ?? 'private';
    $starred = $m ? (int)$m['starred'] : 0;
    $noteMeta = $m['note'] ?? null;

    // Star is authoritative in the vCard (X-OPPO-STARRED). When the phone
    // toggles a star, the card's etag changes and we reach here — sync it
    // back into contact_meta so the web 置顶栏 follows the phone.
    $vstar = vcard_starred($card);
    if ($vstar !== $starred) {
        $ownerStmt = $crm->prepare('SELECT owner_id FROM contacts_index WHERE uid=?');
        $ownerStmt->execute([$uid]);
        $cardOwner = (int)($ownerStmt->fetchColumn() ?: ($m['owner_id'] ?? 1));
        $crm->prepare('INSERT INTO contact_meta (uid, owner_id, starred) VALUES (?,?,?) ON DUPLICATE KEY UPDATE starred=VALUES(starred)')
            ->execute([$uid, $cardOwner, $vstar]);
        $starred = $vstar;
        if ($m) $metas[$uid]['starred'] = $vstar;
    }

    $firstPhone = $c['tel'][0]['number'] ?? '';
    $searchParts = array_merge(
        [$c['name'], $c['org'], $c['title']],
        array_column($c['tel'], 'number'),
        $c['email'],
        $c['categories']
    );
    $searchBlob = implode(' ', array_filter(array_map('strval', $searchParts), fn($x) => trim($x) !== ''));
    $cats = implode(',', $c['categories']);

    $st = $crm->prepare('INSERT INTO contacts_index
        (uid, card_id, name, name_initial, org, title, first_phone, search_blob, categories, visibility, starred, note_meta, full_json, card_etag, card_mtime, content_fp)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON DUPLICATE KEY UPDATE card_id=VALUES(card_id), name=VALUES(name), name_initial=VALUES(name_initial),
          org=VALUES(org), title=VALUES(title), first_phone=VALUES(first_phone), search_blob=VALUES(search_blob),
          categories=VALUES(categories), visibility=VALUES(visibility), starred=VALUES(starred),
          note_meta=VALUES(note_meta), full_json=VALUES(full_json), card_etag=VALUES(card_etag), card_mtime=VALUES(card_mtime),
          content_fp=VALUES(content_fp)');
    $st->execute([
        $uid, (int)$row['id'], $c['name'], mb_substr($c['name'], 0, 1), $c['org'], $c['title'],
        $firstPhone, $searchBlob, $cats, $visibility, $starred, $noteMeta,
        json_encode($c, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
        $etag, (int)($row['lastmodified'] ?? 0), $fp,
    ]);
    if (isset($existing[$uid])) $updated++; else $added++;
    $changed++;
}

// Remove stale mirror rows (card deleted in Baikal)
foreach ($existing as $uid => $r) {
    if (!isset($seen[$uid])) {
        $crm->prepare('DELETE FROM contacts_index WHERE uid=?')->execute([$uid]);
        $removed++;
    }
}

$duration = (int)round((microtime(true) - $t0) * 1000);
$total = count($seen);
$crm->prepare('UPDATE sync_status SET last_run=NOW(), last_changed=?, last_added=?, last_updated=?, last_removed=?, total=?, status=?, duration_ms=? WHERE id=1')
    ->execute([$changed ? date('Y-m-d H:i:s') : null, $added, $updated, $removed, $total, $changed ? 'ok' : 'nochange', $duration]);

$result = ['ok' => true, 'added' => $added, 'updated' => $updated, 'removed' => $removed, 'total' => $total, 'changed' => $changed, 'reformat' => $reformat, 'duration_ms' => $duration];
if (PHP_SAPI === 'cli') {
    // Only log when something meaningful changed (cron runs every 5min — keep log clean)
    if ($changed > 0 || $reformat > 0) echo date('Y-m-d H:i:s') . ' ' . json_encode($result, JSON_UNESCAPED_UNICODE) . "\n";
} else {
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode($result, JSON_UNESCAPED_UNICODE);
}
