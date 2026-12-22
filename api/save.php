<?php
declare(strict_types=1);
require __DIR__ . '/config.php';
header('Content-Type: application/json; charset=utf-8');
$u = require_user();

if ($_SERVER['REQUEST_METHOD'] !== 'POST') json_out(['error' => 'POST only'], 405);
$in = json_decode(file_get_contents('php://input'), true) ?: [];
$id = (int)($in['id'] ?? 0);
if (!$id) json_out(['error' => 'id required'], 400);

$st = db('baikal')->prepare('SELECT carddata, uri, addressbookid, etag FROM cards WHERE id = ?');
$st->execute([$id]);
$row = $st->fetch();
if (!$row) json_out(['error' => 'contact not found'], 404);
assert_card_owner($id, (int)$u['id']);

// Optimistic lock: if the card changed since the editor loaded it (e.g. phone sync), refuse to silently overwrite.
$expectedEtag = (string)($in['expected_etag'] ?? '');
$force = !empty($in['force']);
$currentEtag = (string)($row['etag'] ?? '');
if ($expectedEtag !== '' && !$force && $currentEtag !== $expectedEtag) {
    $c = vcard_to_contact(parse_vcard((string)$row['carddata']), $id);
    json_out([
        'ok' => false,
        'conflict' => true,
        'error' => '这个联系人在你编辑时被手机同步更新了，为避免覆盖，请选择处理方式',
        'server' => ['name' => $c['name'], 'org' => $c['org'], 'title' => $c['title'],
                     'tel' => $c['tel'], 'note' => $c['note'], 'etag' => $currentEtag],
    ], 409);
}

// Normalize stored carddata (some imports kept literal \n instead of real newlines)
$raw = str_replace(['\\r\\n', '\\n', "\\r\n", "\r\n", "\r"], "\n", (string)$row['carddata']);
$lines = explode("\n", $raw);
$unfolded = [];
foreach ($lines as $ln) {
    $ln = rtrim($ln, "\r");
    if (($ln[0] ?? '') === ' ' || ($ln[0] ?? '') === "\t") {
        if (!empty($unfolded)) $unfolded[count($unfolded) - 1] .= substr($ln, 1);
    } elseif ($ln !== '') {
        $unfolded[] = $ln;
    }
}

// Fields we manage — drop old versions, keep everything else (e.g. X-OPPO-GROUP, UID)
$managed = ['VERSION','FN','N','NICKNAME','X-PHONETIC-LAST-NAME','X-PHONETIC-FIRST-NAME','TEL','EMAIL','ORG','TITLE','ADR','IMPP','BDAY','RELATED','URL','NOTE','PHOTO','CATEGORIES'];
$kept = [];
foreach ($unfolded as $ln) {
    if (strtoupper($ln) === 'BEGIN:VCARD' || strtoupper($ln) === 'END:VCARD') continue;
    $colon = strpos($ln, ':');
    if ($colon === false) continue;
    $key = strtoupper(explode(';', substr($ln, 0, $colon))[0]);
    if (in_array($key, $managed, true)) continue;
    $kept[] = $ln;
}

function esc(string $s): string {
    return str_replace(['\\', "\n", "\r", ',', ';'], ['\\\\', '\\n', '', '\\,', '\\;'], $s);
}
function addLine(array &$out, string $key, string $params, string $value): void {
    if ($value === '') return;
    $out[] = $key . $params . ':' . esc($value);
}
function safeType(string $t): string {
    return strtoupper(preg_replace('/[^A-Za-z0-9-]/', '', $t) ?: 'OTHER');
}

$out = ['BEGIN:VCARD', 'VERSION:3.0'];
// UID preserved from kept lines; ensure it exists
$uidFound = false;
foreach ($kept as $ln) if (stripos($ln, 'UID:') === 0) $uidFound = true;
if (!$uidFound) $out[] = 'UID:' . strtolower(bin2hex(random_bytes(16)));
$out = array_merge($out, $kept);

// Name
$fn = (string)($in['fn'] ?? '');
$lastName = (string)($in['lastName'] ?? '');
$firstName = (string)($in['firstName'] ?? '');
if ($fn !== '') addLine($out, 'FN', '', $fn);
if ($lastName !== '' || $firstName !== '') {
    // N is a structured field: escape EACH part, join with literal semicolons
    $out[] = 'N:' . implode(';', array_map('esc', [$lastName, $firstName, '', '', '']));
}
// Phonetic name (X- fields, iOS/Android show as 姓名拼音)
$phoneticLast = (string)($in['phoneticLast'] ?? '');
$phoneticFirst = (string)($in['phoneticFirst'] ?? '');
if ($phoneticLast !== '') addLine($out, 'X-PHONETIC-LAST-NAME', '', $phoneticLast);
if ($phoneticFirst !== '') addLine($out, 'X-PHONETIC-FIRST-NAME', '', $phoneticFirst);

$nickname = (string)($in['nickname'] ?? '');
addLine($out, 'NICKNAME', '', $nickname);

// Phones: [{number, type, pref}]
foreach (($in['phones'] ?? []) as $p) {
    $num = trim((string)($p['number'] ?? ''));
    if ($num === '') continue;
    $type = safeType((string)($p['type'] ?? 'CELL'));
    $params = ';TYPE=' . $type;
    if (!empty($p['pref'])) $params .= ';PREF=1';
    addLine($out, 'TEL', $params, $num);
}
// Emails: [{address, type}]
foreach (($in['emails'] ?? []) as $e) {
    $addr = trim((string)($e['address'] ?? ''));
    if ($addr === '') continue;
    $type = safeType((string)($e['type'] ?? 'INTERNET'));
    addLine($out, 'EMAIL', ';TYPE=' . $type, $addr);
}
// IM: [{value, type}]
foreach (($in['ims'] ?? []) as $im) {
    $val = trim((string)($im['value'] ?? ''));
    if ($val === '') continue;
    $type = safeType((string)($im['type'] ?? 'QQ'));
    addLine($out, 'IMPP', ';TYPE=' . $type, $val);
}
// Org / title
addLine($out, 'ORG', '', (string)($in['org'] ?? ''));
addLine($out, 'TITLE', '', (string)($in['title'] ?? ''));
// Addresses: [{type, poBox, ext, street, city, region, postal, country}]
foreach (($in['addresses'] ?? []) as $a) {
    $parts = [
        (string)($a['poBox'] ?? ''), (string)($a['ext'] ?? ''), (string)($a['street'] ?? ''),
        (string)($a['city'] ?? ''), (string)($a['region'] ?? ''), (string)($a['postal'] ?? ''), (string)($a['country'] ?? ''),
    ];
    if (implode('', $parts) === '') continue;
    $type = safeType((string)($a['type'] ?? 'HOME'));
    // ADR is structured: escape each part separately, join with literal semicolons
    $out[] = 'ADR;TYPE=' . $type . ':' . implode(';', array_map('esc', $parts));
}
// Birthday
addLine($out, 'BDAY', '', (string)($in['bday'] ?? ''));
// Related people: [{name, type}]
foreach (($in['related'] ?? []) as $r) {
    $name = trim((string)($r['name'] ?? ''));
    if ($name === '') continue;
    $type = safeType((string)($r['type'] ?? 'RELATED'));
    addLine($out, 'RELATED', ';TYPE=' . $type, $name);
}
// Website
addLine($out, 'URL', '', (string)($in['url'] ?? ''));
// Note — append license plates so phone contacts show them (structured copy goes to contact_meta)
$noteText = (string)($in['note'] ?? '');
$plateLines = [];
foreach (($in['plates'] ?? []) as $p) {
    if (!is_array($p)) continue;
    $plate = trim((string)($p['plate'] ?? ''));
    if ($plate === '') continue;
    $pnote = trim((string)($p['note'] ?? ''));
    $dues = [];
    if (preg_match('/^\d{4}-\d{2}-\d{2}$/', (string)($p['inspection_due'] ?? ''))) $dues[] = '年检 ' . $p['inspection_due'];
    if (preg_match('/^\d{4}-\d{2}-\d{2}$/', (string)($p['insurance_due'] ?? ''))) $dues[] = '保险 ' . $p['insurance_due'];
    $plateLines[] = '车牌 ' . $plate . ($pnote !== '' ? '（' . $pnote . '）' : '') . ($dues ? ' ' . implode(' ', $dues) : '');
}
if ($plateLines) {
    $noteText = $noteText !== '' ? $noteText . "\n" . implode("\n", $plateLines) : implode("\n", $plateLines);
}
addLine($out, 'NOTE', '', $noteText);
// Photo (base64 data URL or raw base64)
$photo = (string)($in['photo'] ?? '');
if ($photo !== '') {
    if (strpos($photo, 'base64,') !== false) $photo = substr($photo, strpos($photo, 'base64,') + 7);
    $photo = preg_replace('/\s+/', '', $photo);
    if ($photo !== '') {
        $out[] = 'PHOTO;ENCODING=b;TYPE=JPEG:' . $photo;
    }
} elseif (!empty($in['photo_clear'])) {
    // explicit clear — write nothing (PHOTO was in managed list, so old one dropped)
} else {
    // keep existing PHOTO line if present
    foreach ($unfolded as $ln) if (stripos($ln, 'PHOTO') === 0 && strlen($ln) > 10) $out[] = $ln;
}
// Categories (tags) — managed here too so full save keeps them
$cats = $in['categories'] ?? null;
if (is_array($cats)) {
    $cats = array_values(array_unique(array_filter(array_map('strval', $cats), fn($x) => trim($x) !== '')));
    if ($cats) $out[] = 'CATEGORIES:' . implode(',', array_map('esc', $cats));
}

$out[] = 'END:VCARD';
$newRaw = implode("\r\n", $out) . "\r\n";

$etag = md5($newRaw);
$now = time();
db('baikal')->beginTransaction();
try {
    $up = db('baikal')->prepare('UPDATE cards SET carddata=?, etag=?, lastmodified=?, size=? WHERE id=?');
    $up->execute([$newRaw, $etag, $now, strlen($newRaw), $id]);
    $tk = db('baikal')->prepare('UPDATE addressbooks SET synctoken=synctoken+1 WHERE id=?');
    $tk->execute([$row['addressbookid']]);
    $ch = db('baikal')->prepare('INSERT INTO addressbookchanges (uri, synctoken, addressbookid, operation) VALUES (?, (SELECT synctoken FROM addressbooks WHERE id=?), ?, 1)');
    $ch->execute([$row['uri'], $row['addressbookid'], $row['addressbookid']]);
    db('baikal')->commit();
} catch (Throwable $e) {
    db('baikal')->rollBack();
    json_out(['error' => 'db error: ' . $e->getMessage()], 500);
}
$newUid = mirror_refresh_card($id); // refresh list mirror immediately after full save

// Store plates structurally in contact_meta (web-only structured copy; phone has them in NOTE).
if (array_key_exists('plates', $in)) {
    $cleanPlates = [];
    foreach (($in['plates'] ?? []) as $p) {
        if (!is_array($p)) continue;
        $plate = trim((string)($p['plate'] ?? ''));
        if ($plate === '') continue;
        $due = fn($k) => preg_match('/^\d{4}-\d{2}-\d{2}$/', (string)($p[$k] ?? '')) ? (string)$p[$k] : '';
        $cleanPlates[] = [
            'plate'          => mb_substr($plate, 0, 32),
            'note'           => mb_substr(trim((string)($p['note'] ?? '')), 0, 64),
            'inspection_due' => $due('inspection_due'),
            'insurance_due'  => $due('insurance_due'),
        ];
    }
    $platesJson = $cleanPlates ? json_encode($cleanPlates, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) : null;
    $owner = (int)($u['id'] ?? 0);
    $st = db()->prepare('INSERT INTO contact_meta (uid, owner_id, plates) VALUES (?,?,?) ON DUPLICATE KEY UPDATE plates=VALUES(plates)');
    $st->execute([$newUid, $owner, $platesJson]);
}

json_out(['ok' => true, 'etag' => $etag, 'fields' => count($out), 'uid' => $newUid]);
