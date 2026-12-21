<?php
declare(strict_types=1);
require __DIR__ . '/config.php';
header('Content-Type: application/json; charset=utf-8');
$u = require_user();

$action = $_GET['action'] ?? 'list';

// Canonical plate form: uppercase, drop separators (· • . spaces -)
function normalize_plate(string $s): string {
    $s = strtoupper(trim($s));
    return str_replace(['·', '•', '．', '.', ' ', '　', '-'], '', $s);
}

// Detect Chinese license plates written inline in NOTE text (bare form common).
// Pattern: province char + issuing letter + optional separator + 5~6 alnum seq.
// Guards: not a full province name (北京/上海...), seq must contain a digit.
function detect_plates_in_text(string $text): array {
    $prov = '京津冀晋蒙辽吉黑沪苏浙皖闽赣鲁豫鄂湘粤桂琼渝川贵云藏陕甘青宁新';
    // Negative lookbehind avoids matching the tail of a full province name or a longer token.
    $re = '/(?<![A-Za-z0-9北上天重内黑辽吉宁新西甘青川贵云陕西湖])([' . $prov . '])([A-Z])([·•．.\s]?)([0-9A-Z]{5,6})(?![A-Za-z0-9])/u';
    if (!preg_match_all($re, $text, $ms, PREG_SET_ORDER)) return [];
    $out = [];
    foreach ($ms as $m) {
        $seq = $m[4];
        if (!preg_match('/[0-9]/', $seq)) continue; // pure letters -> not a plate
        $plate = normalize_plate($m[1] . $m[2] . $seq);
        if (!in_array($plate, $out, true)) $out[] = $plate;
    }
    return $out;
}

// Normalize license plates: JSON array of {plate,note}
function decode_plates(?string $raw): array {
    $d = json_decode((string)$raw, true);
    if (!is_array($d)) return [];
    $out = [];
    foreach ($d as $p) {
        if (!is_array($p)) continue;
        $plate = trim((string)($p['plate'] ?? ''));
        if ($plate === '') continue;
        $out[] = ['plate' => mb_substr(normalize_plate($plate), 0, 32), 'note' => mb_substr((string)($p['note'] ?? ''), 0, 64)];
    }
    return $out;
}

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
    // Aggregate last_contact once (a correlated subquery per row costs N index
    // lookups on every background index build).
    $rows = db()->prepare('SELECT i.card_id, i.uid, i.name, i.org, i.title, i.first_phone,
                                  i.categories, i.starred, i.visibility, i.owner_id, i.full_json,
                                  lc.last_contact
                           FROM contacts_index i
                           LEFT JOIN (SELECT uid, MAX(happened_at) AS last_contact FROM interactions GROUP BY uid) lc
                             ON lc.uid=i.uid
                           WHERE i.owner_id=? ORDER BY i.card_id');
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
// Filtering, counting and pagination all happen in SQL: only the visible page's
// full_json is decoded/shipped, so a 1600-contact list stays constant-time.
// Backward compatible: no page param => full list (old contract).
if ($action === 'list') {
    $q = trim($_GET['q'] ?? '');
    $cat = trim($_GET['cat'] ?? '');
    $scope = $_GET['scope'] ?? 'all'; // all|shared|mine|starred
    $paged = isset($_GET['page']);
    $page = max(1, (int)($_GET['page'] ?? 1));
    $pageSize = max(1, min(500, (int)($_GET['pageSize'] ?? 50)));
    $ownerId = (int)$u['id'];

    // Owner display names — small table, load once (mirror doesn't store owner_name)
    $ownerNames = [];
    foreach (db()->query('SELECT id, displayname FROM users') as $usr) {
        $ownerNames[(int)$usr['id']] = $usr['displayname'];
    }

    $sortParam = $_GET['sort'] ?? 'card';
    $sortRecent = ($sortParam === 'recent');
    if ($sortRecent) {
        $sort = 'last_contact DESC, i.card_id ASC';
        $selectExtra = ', (SELECT MAX(x.happened_at) FROM interactions x WHERE x.uid=i.uid) AS last_contact';
    } else {
        $sort = ($sortParam === 'name') ? 'i.name' : 'i.card_id';
        $selectExtra = '';
    }

    // Build WHERE once; same clauses drive COUNT, category counts and the page slice.
    $where = ['i.owner_id=?'];
    $params = [$ownerId];
    if ($scope === 'shared') $where[] = "i.visibility='shared'";
    // 'mine' is identical to owner_id=? (strict per-user isolation) — no extra clause.
    if ($scope === 'starred') $where[] = 'i.starred=1';
    if ($q !== '') {
        $where[] = "i.search_blob LIKE ? ESCAPE '\\'";
        $escQ = str_replace(['\\', '%', '_'], ['\\\\', '\\%', '\\_'], $q);
        $params[] = '%' . $escQ . '%';
    }
    if ($cat !== '') { $where[] = 'FIND_IN_SET(?, i.categories)'; $params[] = $cat; }
    $whereSql = implode(' AND ', $where);

    $countSt = db()->prepare("SELECT COUNT(*) FROM contacts_index i WHERE $whereSql");
    $countSt->execute($params);
    $total = (int)$countSt->fetchColumn();

    // Category counts within the current filter (minus the category filter itself,
    // so switching categories still shows the real distribution).
    $catWhere = ['i.owner_id=?'];
    $catParams = [$ownerId];
    if ($scope === 'shared') $catWhere[] = "i.visibility='shared'";
    if ($scope === 'starred') $catWhere[] = 'i.starred=1';
    if ($q !== '') { $catWhere[] = "i.search_blob LIKE ? ESCAPE '\\'"; $catParams[] = '%' . $escQ . '%'; }
    $cats = [];
    $catSql = implode(' AND ', $catWhere);
    $catSt = db()->prepare("SELECT i.categories FROM contacts_index i WHERE $catSql");
    $catSt->execute($catParams);
    foreach ($catSt as $r) {
        foreach (explode(',', (string)$r['categories']) as $x) {
            if ($x !== '') $cats[$x] = ($cats[$x] ?? 0) + 1;
        }
    }
    arsort($cats);

    $pages = max(1, (int)ceil($total / $pageSize));
    // LIMIT/OFFSET are ints derived from intval'd inputs — safe to inline.
    // Native PDO MySQL prepares can't bind them as strings.
    $limitSql = $paged ? ' LIMIT ' . $pageSize . ' OFFSET ' . ($page - 1) * $pageSize : '';
    $rows = db()->prepare(
        'SELECT i.full_json, i.name, i.org, i.visibility, i.starred, i.note_meta, i.categories, i.owner_id' . $selectExtra . '
         FROM contacts_index i WHERE ' . $whereSql . ' ORDER BY ' . $sort . $limitSql
    );
    $rows->execute($params);

    $matched = [];
    foreach ($rows as $r) {
        $c = json_decode((string)$r['full_json'], true);
        if (!is_array($c) || ($c['uid'] ?? '') === '') continue;
        $c['visibility'] = $r['visibility'];
        $c['owner_id']   = $r['owner_id'] !== null ? (int)$r['owner_id'] : 0;
        $c['starred']    = (int)$r['starred'];
        $c['note']       = $r['note_meta'] ?? '';
        $c['owner_name'] = $ownerNames[$c['owner_id']] ?? '';
        if (array_key_exists('last_contact', $r)) $c['last_contact'] = $r['last_contact'] ?: '';
        $c['has_photo'] = !empty($c['photo']) ? 1 : 0;
        unset($c['photo']); // never ship base64 photos in list payload
        $matched[] = $c;
    }

    if ($paged) {
        json_out([
            'contacts' => $matched,
            'categories' => $cats,
            'total' => $total,
            'page' => $page,
            'pages' => $pages,
        ]);
    }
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

// GET find contact id by uid (tiny payload) — lets the calendar jump to a
// contact's detail page without loading the whole list.
if ($action === 'find') {
    $uid = (string)($_GET['uid'] ?? '');
    $st = db()->prepare('SELECT card_id AS id FROM contacts_index WHERE uid=? AND owner_id=?');
    $st->execute([$uid, (int)$u['id']]);
    $id = $st->fetchColumn();
    json_out(['id' => $id ? (int)$id : 0]);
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
    $c['plates'] = decode_plates($m['plates'] ?? null);
    $noteRaw = (string)($c['note'] ?? '');
    // vCard NOTE carries plates for phone sync; strip those system-written lines
    // so the editor shows only the real memo (avoids re-appending on next save).
    $lines = preg_split('/\r?\n/', $noteRaw);
    $kept = array_values(array_filter($lines, fn($ln) => strpos(trim($ln), '车牌 ') !== 0));
    $noteUserPart = implode("\n", $kept);
    // Reverse-sync: detect bare plates typed into NOTE (e.g. on the phone) and
    // merge them into the structured plate list. Original note text is preserved.
    $known = array_map(fn($p) => normalize_plate($p['plate']), $c['plates']);
    foreach (detect_plates_in_text($noteUserPart) as $detected) {
        if (!in_array($detected, $known, true)) {
            $c['plates'][] = ['plate' => $detected, 'note' => '备注识别'];
            $known[] = $detected;
        }
    }
    $c['note'] = $noteUserPart; // editor sees pure memo; original note text is never overwritten on save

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
