<?php
declare(strict_types=1);
require __DIR__ . '/config.php';
header('Content-Type: application/json; charset=utf-8');
$u = require_user();

// Update CATEGORIES of a contact via CardDAV PUT so Baikal keeps etag/synctoken consistent.
// Body: { id, uid, uri, categories: [...] }
if ($_SERVER['REQUEST_METHOD'] !== 'POST') json_out(['error' => 'POST only'], 405);
$in = json_decode(file_get_contents('php://input'), true) ?: [];
$id = (int)($in['id'] ?? 0);
$categories = $in['categories'] ?? [];
if (!is_array($categories)) $categories = [];
$categories = array_values(array_unique(array_filter(array_map('strval', $categories), fn($x) => trim($x) !== '')));

$st = db('baikal')->prepare('SELECT carddata, uri FROM cards WHERE id = ?');
$st->execute([$id]);
$r = $st->fetch();
if (!$r) json_out(['error' => 'contact not found'], 404);

$raw = str_replace(["\r\n", "\r"], "\n", (string)$r['carddata']);
$lines = explode("\n", $raw);
$out = [];
$inCategories = false;
foreach ($lines as $ln) {
    if (preg_match('/^CATEGORIES(?:;[^:]*)?:/i', $ln)) {
        if ($inCategories) continue; // drop continuation lines of old CATEGORIES
        $inCategories = true;
        continue;
    }
    if ($inCategories) {
        if (preg_match('/^[ \t]/', $ln)) continue; // folded continuation of CATEGORIES
        $inCategories = false;
    }
    $out[] = $ln;
}
// Insert CATEGORIES before END:VCARD
$catLine = 'CATEGORIES:' . implode(',', array_map('vcard_escape', $categories));
$final = [];
foreach ($out as $ln) {
    if (strtoupper(trim($ln)) === 'END:VCARD') {
        if ($categories) $final[] = $catLine;
    }
    $final[] = $ln;
}
$newRaw = implode("\r\n", $final);

// Write directly to DB with fresh etag + lastmodified + synctoken bump
$etag = md5($newRaw);
$now = time();
db('baikal')->beginTransaction();
try {
    $up = db('baikal')->prepare('UPDATE cards SET carddata=?, etag=?, lastmodified=?, size=? WHERE id=?');
    $up->execute([$newRaw, $etag, $now, strlen($newRaw), $id]);
    $ab = db('baikal')->prepare('SELECT addressbookid, uri FROM cards WHERE id=?');
    $ab->execute([$id]);
    $cr = $ab->fetch();
    $tk = db('baikal')->prepare('UPDATE addressbooks SET synctoken=synctoken+1 WHERE id=?');
    $tk->execute([$cr['addressbookid']]);
    $ch = db('baikal')->prepare('INSERT INTO addressbookchanges (uri, synctoken, addressbookid, operation) VALUES (?, (SELECT synctoken FROM addressbooks WHERE id=?), ?, 1)');
    $ch->execute([$cr['uri'], $cr['addressbookid'], $cr['addressbookid']]);
    db('baikal')->commit();
} catch (Throwable $e) {
    db('baikal')->rollBack();
    json_out(['error' => 'db error: ' . $e->getMessage()], 500);
}
mirror_refresh_card($id); // refresh list mirror immediately after tag change
json_out(['ok' => true, 'categories' => $categories, 'etag' => $etag]);
