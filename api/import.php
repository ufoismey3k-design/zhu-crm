<?php
declare(strict_types=1);
require __DIR__ . '/config.php';
header('Content-Type: application/json; charset=utf-8');
$u = require_user();
$action = $_GET['action'] ?? 'preview';

/** Split a .vcf into individual vCard blocks (handles folded lines). */
function split_vcards(string $raw): array {
    $raw = str_replace(["\r\n", "\r"], "\n", $raw);
    $blocks = []; $cur = [];
    foreach (explode("\n", $raw) as $ln) {
        if (strtoupper(trim($ln)) === 'BEGIN:VCARD') { $cur = [$ln]; continue; }
        if (!$cur) continue;
        $cur[] = $ln;
        if (strtoupper(trim($ln)) === 'END:VCARD') { $blocks[] = implode("\r\n", $cur) . "\r\n"; $cur = []; }
    }
    return $blocks;
}

/** Quick summary of a vCard block without full parse: FN, UID, first TEL. */
function summarize_card(string $block): array {
    $lines = explode("\r\n", $block);
    $unfold = [];
    foreach ($lines as $ln) {
        if (($ln[0] ?? '') === ' ' || ($ln[0] ?? '') === "\t") { if ($unfold) $unfold[count($unfold)-1] .= substr($ln,1); }
        else $unfold[] = $ln;
    }
    $fn = $uid = $tel = '';
    foreach ($unfold as $ln) {
        $colon = strpos($ln, ':'); if ($colon === false) continue;
        $key = strtoupper(explode(';', substr($ln,0,$colon))[0]);
        $val = trim(substr($ln, $colon+1));
        if ($key === 'FN' && $fn === '') $fn = $val;
        elseif ($key === 'UID' && $uid === '') $uid = $val;
        elseif ($key === 'TEL' && $tel === '') $tel = $val;
    }
    return ['fn' => $fn, 'uid' => $uid, 'tel' => $tel];
}

// PREVIEW: parse uploaded .vcf, flag likely duplicates against the mirror table
if ($action === 'preview' && $_SERVER['REQUEST_METHOD'] === 'POST') {
    if (empty($_FILES['file'])) json_out(['error' => 'no file'], 400);
    $f = $_FILES['file'];
    if ($f['error'] !== UPLOAD_ERR_OK) json_out(['error' => 'upload error ' . $f['error']], 400);
    if ($f['size'] > 20 * 1024 * 1024) json_out(['error' => '文件不能超过 20MB'], 400);
    $raw = file_get_contents($f['tmp_name']);
    $blocks = split_vcards((string)$raw);
    if (!$blocks) json_out(['error' => '没找到 vCard 联系人'], 400);

    // Load existing uid + name+phone fingerprints from mirror
    $exist = [];
    $st = db()->query('SELECT uid, name, first_phone, full_json FROM contacts_index');
    $byUid = []; $byNamePhone = [];
    foreach ($st as $r) {
        $byUid[$r['uid']] = true;
        $byNamePhone[mb_strtolower(trim($r['name'])) . '|' . preg_replace('/\D/', '', $r['first_phone'])] = true;
    }
    $items = [];
    foreach ($blocks as $i => $b) {
        $s = summarize_card($b);
        if ($s['fn'] === '') $s['fn'] = $s['tel'] ?: '(无姓名)';
        $dupeUid = $s['uid'] && isset($byUid[$s['uid']]);
        $fp = mb_strtolower(trim($s['fn'])) . '|' . preg_replace('/\D/', '', $s['tel']);
        $dupeName = $s['tel'] !== '' && isset($byNamePhone[$fp]);
        $items[] = [
            'i' => $i, 'fn' => $s['fn'], 'tel' => $s['tel'], 'uid' => $s['uid'],
            'duplicate' => $dupeUid || $dupeName,
            'reason' => $dupeUid ? 'UID 已存在' : ($dupeName ? '姓名+电话已存在' : ''),
            'card' => $b,
        ];
    }
    json_out(['items' => $items, 'total' => count($items)]);
}

// COMMIT: write selected vCard blocks into Baikal cards table (fresh UID if missing)
if ($action === 'commit' && $_SERVER['REQUEST_METHOD'] === 'POST') {
    $in = json_decode(file_get_contents('php://input'), true) ?: [];
    $cards = $in['cards'] ?? [];
    if (!is_array($cards) || !$cards) json_out(['error' => 'no cards'], 400);
    // pick the first addressbook (our single book)
    $ab = db('baikal')->query('SELECT id FROM addressbooks LIMIT 1')->fetchColumn();
    if (!$ab) json_out(['error' => 'no addressbook'], 500);
    $added = 0; $skipped = 0;
    $bak = db('baikal');
    foreach ($cards as $raw) {
        if (!is_string($raw) || stripos($raw, 'BEGIN:VCARD') === false) { $skipped++; continue; }
        $s = summarize_card($raw);
        // ensure UID
        if (!$s['uid']) {
            $raw = preg_replace('/(BEGIN:VCARD\r?\n)/i', "$1UID:" . strtolower(bin2hex(random_bytes(16))) . "\r\n", $raw, 1);
            $s = summarize_card($raw);
        }
        // skip if UID already present (idempotent)
        $chk = $bak->prepare('SELECT 1 FROM cards WHERE carddata LIKE ?');
        $chk->execute(['%UID:' . $s['uid'] . '%']);
        if ($chk->fetchColumn()) { $skipped++; continue; }
        $uri = $s['uid'] . '.vcf';
        $etag = md5($raw);
        $bak->prepare('INSERT INTO cards (addressbookid, uri, carddata, etag, size, lastmodified) VALUES (?,?,?,?,?,?)')
            ->execute([$ab, $uri, $raw, $etag, strlen($raw), time()]);
        $bak->prepare('UPDATE addressbooks SET synctoken=synctoken+1 WHERE id=?')->execute([$ab]);
        $bak->prepare('INSERT INTO addressbookchanges (uri, synctoken, addressbookid, operation) VALUES (?, (SELECT synctoken FROM addressbooks WHERE id=?), ?, 1)')
            ->execute([$uri, $ab, $ab]);
        $added++;
    }
    // refresh mirror
    @shell_exec('/usr/bin/php /var/www/crm/api/rebuild_index.php --full >/dev/null 2>&1');
    json_out(['ok' => true, 'added' => $added, 'skipped' => $skipped]);
}

json_out(['error' => 'unknown action'], 400);
