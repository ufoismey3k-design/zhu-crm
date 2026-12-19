<?php
declare(strict_types=1);
require __DIR__ . '/config.php';
header('Content-Type: application/json; charset=utf-8');
$u = require_user();

$action = $_GET['action'] ?? 'list';

// Normalize private memo: JSON array of {label,text}, or legacy plain text -> one block
function decode_notes(?string $raw, ?string $legacy = null): array {
    $raw = (string)$raw;
    if ($raw !== '') {
        $d = json_decode($raw, true);
        if (is_array($d) && $d) {
            $out = [];
            foreach ($d as $b) {
                if (!is_array($b)) continue;
                $out[] = [
                    'label' => (string)($b['label'] ?? ''),
                    'text'  => (string)($b['text'] ?? ''),
                    'scope' => in_array($b['scope'] ?? '', ['shared', 'private'], true) ? $b['scope'] : 'private',
                ];
            }
            if ($out) return $out;
        }
    }
    // fall back to legacy plain-text note
    $legacy = (string)($legacy ?? '');
    return [['label' => '备注', 'text' => $legacy]];
}

// GET index: slim full list for client-side instant search. Loaded once in the
// background; contains only fields needed to filter and render a card.
if ($action === 'index') {
    $rows = db()->prepare('SELECT i.card_id, i.uid, i.name, i.org, i.title, i.first_phone,
                                  i.categories, i.starred, i.visibility, i.owner_id, i.full_json,
                                  (SELECT MAX(x.happened_at) FROM interactions x WHERE x.uid=i.uid) AS last_contact
                           FROM contacts_index i WHERE i.owner_id=? ORDER BY i.card_id');
    $rows->execute([(int)$u['id']]);
    $items = [];
    foreach ($rows as $r) {
        $c = json_decode((string)$r['full_json'], true);
        $cats = array_values(array_filter(explode(',', (string)$r['categories']), 'strlen'));
        $items[] = [
            'id'    => (int)($r['card_id'] ?? 0),
            'uid'   => $r['uid'],
            'name'  => $r['name'],
            'org'   => $r['org'],
            'title' => $r['title'],
            'tel'   => $c['phones'] ?? [],
            'categories' => $cats,
            'starred'    => (int)$r['starred'],
            'visibility' => $r['visibility'],
            'has_photo'  => !empty($c['photo']) ? 1 : 0,
            'last_contact' => $r['last_contact'] ?: '',
        ];
    }
    json_out(['items' => $items, 'v' => count($items) . '-' . (int)($u['id'] ?? 0)]);
}

// GET list: read from contacts_index mirror (fast) — Baikal vCards are synced in background.
// Server-side pagination: pass page & pageSize to receive only one slice (tiny payload).
// Backward compatible: no page param => full list (old contract).
if ($action === 'list') {
    $q = trim($_GET['q'] ?? '');
    $cat = trim($_GET['cat'] ?? '');
    $scope = $_GET['scope'] ?? 'all'; // all|shared|mine|starred
    $paged = isset($_GET['page']);
    $page = max(1, (int)($_GET['page'] ?? 1));
    $pageSize = max(1, min(500, (int)($_GET['pageSize'] ?? 50)));

    // Owner display names — small table, load once (mirror doesn't store owner_name)
    $ownerNames = [];
    foreach (db()->query('SELECT id, displayname FROM users') as $usr) {
        $ownerNames[(int)$usr['id']] = $usr['displayname'];
    }

    // Mirror is authoritative for list. Join contact_meta only for owner_id.
    $sortParam = $_GET['sort'] ?? 'card';
    $sortRecent = ($sortParam === 'recent');
    if ($sortRecent) {
        // Sort by most recent interaction; contacts with no interaction sink to the end.
        $sort = 'last_contact DESC, i.card_id ASC';
        $selectExtra = ', (SELECT MAX(x.happened_at) FROM interactions x WHERE x.uid=i.uid) AS last_contact';
    } else {
        $sort = ($sortParam === 'name') ? 'i.name' : 'i.card_id';
        $selectExtra = '';
    }
    // STRICT per-user isolation: only this owner's contacts are ever listed.
    $rows = db()->prepare(
        'SELECT i.full_json, i.name, i.org, i.visibility, i.starred, i.note_meta, i.categories, i.search_blob, i.owner_id' . $selectExtra . '
         FROM contacts_index i
         WHERE i.owner_id = ?
         ORDER BY ' . $sort
    );
    $rows->execute([(int)$u['id']]);
    $rows = $rows->fetchAll();

    $matched = [];  // full contact objects for ALL matches (only slice is json-encoded to client)
    $cats = [];
    foreach ($rows as $r) {
        // Cheap filters from mirror columns BEFORE decoding the big full_json
        if ($scope === 'shared' && $r['visibility'] !== 'shared') continue;
        if ($scope === 'mine' && (int)($r['owner_id'] ?? 0) !== (int)$u['id']) continue;
        if ($scope === 'starred' && !(int)$r['starred']) continue;
        if ($q !== '' && mb_stripos((string)$r['search_blob'], $q) === false) continue;
        if ($cat !== '' && !in_array($cat, explode(',', (string)$r['categories']), true)) continue;

        $c = json_decode((string)$r['full_json'], true);
        if (!is_array($c) || ($c['uid'] ?? '') === '') continue;
        // Overlay fields that live outside the vCard mirror
        $c['visibility'] = $r['visibility'];
        $c['owner_id']   = $r['owner_id'] !== null ? (int)$r['owner_id'] : 0;
        $c['starred']    = (int)$r['starred'];
        $c['note']       = $r['note_meta'] ?? ''; // list contract: note = private CRM memo
        $c['owner_name'] = $ownerNames[$c['owner_id']] ?? '';
        if (array_key_exists('last_contact', $r)) $c['last_contact'] = $r['last_contact'] ?: '';
        // Flag photo presence without shipping base64 — lets the client skip
        // <img> requests for contacts with no photo (huge speedup on mobile).
        $c['has_photo'] = !empty($c['photo']) ? 1 : 0;
        unset($c['photo']); // never ship base64 photos in list payload (detail/get still has it)
        $matched[] = $c;
        foreach ($c['categories'] ?? [] as $x) $cats[$x] = ($cats[$x] ?? 0) + 1;
    }
    arsort($cats);

    $total = count($matched);
    $pages = max(1, (int)ceil($total / $pageSize));
    if ($paged) {
        $start = ($page - 1) * $pageSize;
        $slice = array_slice($matched, $start, $pageSize);
        json_out([
            'contacts' => $slice,
            'categories' => $cats,
            'total' => $total,
            'page' => $page,
            'pages' => $pages,
        ]);
    }
    // legacy full-list contract (no page param)
    json_out(['contacts' => $matched, 'categories' => $cats, 'total' => $total]);
}

// GET starred contacts (all, for the pinned top bar — not paginated)
if ($action === 'starred') {
    $st = db()->prepare('SELECT i.card_id, i.uid, i.name, i.org, i.first_phone, i.full_json
                         FROM contacts_index i JOIN contact_meta m ON m.uid=i.uid
                         WHERE i.owner_id=? AND m.starred=1 ORDER BY i.name LIMIT 100');
    $st->execute([(int)$u['id']]);
    $items = [];
    foreach ($st as $r) {
        $sj = json_decode((string)$r['full_json'], true);
        $items[] = [
            'id'        => (int)($r['card_id'] ?? 0),
            'uid'       => $r['uid'],
            'name'      => $r['name'],
            'org'       => $r['org'],
            'tel'       => $r['first_phone'],
            'has_photo' => !empty($sj['photo']) ? 1 : 0,
        ];
    }
    json_out(['items' => $items]);
}

// GET upcoming birthdays (next 30 days) from vCard BDAY fields
if ($action === 'birthdays') {
    // Return EVERY contact that has a birthday. The client converts lunar ->
    // solar with lunar.js and filters to the next N days. Very few contacts have
    // birthdays, so payload is tiny; this keeps lunar math in one place (JS).
    $st = db()->prepare('SELECT i.card_id, i.uid, i.name, i.full_json, m.bday_type, m.lunar_bday
                         FROM contacts_index i LEFT JOIN contact_meta m ON m.uid=i.uid
                         WHERE i.owner_id=?');
    $st->execute([(int)$u['id']]);
    $items = [];
    foreach ($st as $r) {
        $c = json_decode((string)$r['full_json'], true);
        $solar = trim((string)($c['bday'] ?? ''));
        $type = ($r['bday_type'] ?? 'solar') === 'lunar' ? 'lunar' : 'solar';
        $lunar = trim((string)($r['lunar_bday'] ?? ''));
        if ($type === 'lunar') {
            if ($lunar === '') continue;
        } else {
            if ($solar === '') continue;
        }
        $birthYear = preg_match('/(\d{4})-/', $solar, $ym) ? (int)$ym[1] : null;
        $items[] = [
            'id'    => (int)($r['card_id'] ?? 0),
            'uid'   => $r['uid'],
            'name'  => $r['name'],
            'type'  => $type,
            'solar' => $solar,
            'lunar' => $lunar,
            'birthYear' => $birthYear,
        ];
    }
    json_out(['items' => $items]);
}

// GET uid -> name lookup for a set of uids (tiny payload)
if ($action === 'names') {
    $raw = trim((string)($_GET['uids'] ?? ''));
    $uids = array_values(array_filter(explode(',', $raw), fn($x) => $x !== ''));
    $names = [];
    if ($uids) {
        $in = implode(',', array_fill(0, count($uids), '?'));
        $st = db()->prepare("SELECT uid, name FROM contacts_index WHERE owner_id=? AND uid IN ($in)");
        $st->execute(array_merge([(int)$u['id']], $uids));
        foreach ($st as $r) $names[$r['uid']] = $r['name'];
    }
    json_out(['names' => $names]);
}

// GET quick search — tiny payload for autocomplete (uid/name/org/phone only)
if ($action === 'qs') {
    $q = trim($_GET['q'] ?? '');
    if ($q === '') json_out(['items' => []]);
    $st = db()->prepare('SELECT uid, name, org, first_phone FROM contacts_index
                         WHERE owner_id=? AND (name LIKE ? OR search_blob LIKE ?)
                         ORDER BY (name LIKE ?) DESC, name LIMIT 12');
    $like = '%' . $q . '%';
    $st->execute([(int)$u['id'], $like, $like, $like]);
    $items = [];
    foreach ($st->fetchAll() as $r) {
        $items[] = [
            'uid' => $r['uid'],
            'name' => $r['name'],
            'org' => $r['org'],
            'tel' => $r['first_phone'],
        ];
    }
    json_out(['items' => $items]);
}

// GET sync status — lets the UI show "已同步 / 同步中"
if ($action === 'sync_status') {
    $s = db()->query('SELECT last_run, last_changed, total, status, duration_ms FROM sync_status WHERE id=1')->fetch();
    json_out([
        'ok'           => true,
        'last_run'     => $s['last_run'] ?? null,
        'last_changed' => $s['last_changed'] ?? null,
        'total'        => (int)($s['total'] ?? 0),
        'status'       => $s['status'] ?? 'never',
        'duration_ms'  => (int)($s['duration_ms'] ?? 0),
    ]);
}

// GET one contact with interactions/deals
if ($action === 'get') {
    $uid = $_GET['uid'] ?? '';
    $st = db('baikal')->prepare('SELECT id, carddata, etag FROM cards WHERE id = ?');
    $st->execute([(int)($_GET['id'] ?? 0)]);
    $r = $st->fetch();
    if (!$r) json_out(['error' => 'not found'], 404);
    $c = vcard_to_contact(parse_vcard((string)$r['carddata']), (int)$r['id']);
    // ownership check: this card must belong to the current user
    $os = db()->prepare('SELECT owner_id FROM contacts_index WHERE uid=?');
    $os->execute([$c['uid']]);
    if ((int)$os->fetchColumn() !== (int)$u['id']) json_out(['error' => 'not found'], 404);
    $c['etag'] = (string)($r['etag'] ?? ''); // for optimistic-lock conflict detection on save
    $st = db()->prepare('SELECT * FROM contact_meta WHERE uid = ?');
    $st->execute([$c['uid']]);
    $m = $st->fetch();
    $c['visibility'] = $m['visibility'] ?? 'private';
    $c['starred'] = $m ? (int)$m['starred'] : 0;
    // c['note'] stays as vCard NOTE (syncs to phone); meta note is private
    $c['note_meta'] = $m['note'] ?? '';
    $c['note_blocks'] = decode_notes($m['note_blocks'] ?? null, $m['note'] ?? null);
    $c['bday_type']  = $m['bday_type'] ?? 'solar';
    $c['lunar_bday'] = $m['lunar_bday'] ?? '';

    $st = db()->prepare('SELECT i.*, u.displayname AS author FROM interactions i JOIN users u ON u.id=i.author_id WHERE i.uid=? ORDER BY i.happened_at DESC');
    $st->execute([$c['uid']]);
    $c['interactions'] = $st->fetchAll();

    $st = db()->prepare('SELECT d.*, u.displayname AS author FROM deals d JOIN users u ON u.id=d.author_id WHERE d.uid=? ORDER BY d.created_at DESC');
    $st->execute([$c['uid']]);
    $c['deals'] = $st->fetchAll();

    // Don't ship the base64 photo here — the UI loads it via <img src=photo.php?raw>
    // (cached). Sending it again wastes ~60KB per open and doubles the download.
    $c['has_photo'] = !empty($c['photo']) ? 1 : 0;
    unset($c['photo']);

    json_out(['contact' => $c]);
}

// POST update meta (visibility/star/note)
if ($action === 'meta' && $_SERVER['REQUEST_METHOD'] === 'POST') {
    $in = json_decode(file_get_contents('php://input'), true) ?: $_POST;
    $uid = $in['uid'] ?? '';
    if (!$uid) json_out(['error' => 'uid required'], 400);
    $vis = in_array($in['visibility'] ?? '', ['private', 'shared'], true) ? $in['visibility'] : 'private';
    $star = !empty($in['starred']) ? 1 : 0;
    $note = (string)($in['note'] ?? '');
    // structured memo blocks: sanitize {label,text}[] -> JSON
    $blocks = $in['note_blocks'] ?? null;
    $noteBlocks = null;
    if (is_array($blocks)) {
        $clean = [];
        foreach ($blocks as $b) {
            if (!is_array($b)) continue;
            $label = trim((string)($b['label'] ?? ''));
            $text = (string)($b['text'] ?? '');
            if ($label === '' && trim($text) === '') continue; // skip empty blocks
            $scope = in_array($b['scope'] ?? '', ['shared', 'private'], true) ? $b['scope'] : 'private';
            $clean[] = ['label' => mb_substr($label, 0, 40), 'text' => $text, 'scope' => $scope];
        }
        $noteBlocks = $clean ? json_encode($clean, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) : '';
        // keep legacy note column as a plain-text concatenation for compatibility
        $note = implode("\n", array_map(fn($b) => ($b['label'] ? $b['label'] . '：' : '') . $b['text'], $clean));
    }
    // ownership check: only the owner may edit meta
    $os = db()->prepare('SELECT owner_id FROM contacts_index WHERE uid=?');
    $os->execute([$uid]);
    if ((int)$os->fetchColumn() !== (int)$u['id']) json_out(['error' => 'not found'], 404);
    // Lunar birthday lives in contact_meta (NOT in vCard BDAY) so phone sync is untouched.
    $hasBday = array_key_exists('bday_type', $in);
    $bdayType = in_array($in['bday_type'] ?? '', ['solar', 'lunar'], true) ? $in['bday_type'] : 'solar';
    $lunarBday = trim((string)($in['lunar_bday'] ?? ''));
    if ($lunarBday !== '' && !preg_match('/^\d{1,2}-\d{1,2}$/', $lunarBday)) $lunarBday = '';
    if ($noteBlocks === null && !$hasBday) {
        // partial update (e.g. star toggle only) — keep existing note/note_blocks/bday
        $st = db()->prepare('INSERT INTO contact_meta (uid, owner_id, visibility, starred) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE starred=VALUES(starred)');
        $st->execute([$uid, $u['id'], $vis, $star]);
    } else {
        $cols = 'uid, owner_id, visibility, starred';
        $vals = '?,?,?,?';
        $params = [$uid, $u['id'], $vis, $star];
        $upd = ['visibility=VALUES(visibility)', 'starred=VALUES(starred)'];
        if ($noteBlocks !== null) {
            $cols .= ', note, note_blocks'; $vals .= ',?,?';
            $params[] = $note; $params[] = $noteBlocks;
            $upd[] = 'note=VALUES(note)'; $upd[] = 'note_blocks=VALUES(note_blocks)';
        }
        if ($hasBday) {
            $cols .= ', bday_type, lunar_bday'; $vals .= ',?,?';
            $params[] = $bdayType; $params[] = $lunarBday ?: null;
            $upd[] = 'bday_type=VALUES(bday_type)'; $upd[] = 'lunar_bday=VALUES(lunar_bday)';
        }
        $st = db()->prepare("INSERT INTO contact_meta ($cols) VALUES ($vals) ON DUPLICATE KEY UPDATE " . implode(', ', $upd));
        $st->execute($params);
    }
    mirror_update_meta($uid); // keep list mirror in sync immediately
    // Star is web-only: OPPO/DAVx5 don't carry star state in vCard, so we do
    // NOT write it to the card. It only drives the web 置顶栏.
    json_out(['ok' => true]);
}
