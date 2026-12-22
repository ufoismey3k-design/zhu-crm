<?php
declare(strict_types=1);
// zhu CRM helper functions — safe to edit/upload; contains NO credentials.
// Relies on constants defined in config.php (which requires this file).
function db(string $which = 'crm'): PDO {
    static $pdo = [];
    if (isset($pdo[$which])) return $pdo[$which];
    if ($which === 'crm') {
        $dsn = 'mysql:host=' . CRM_DB_HOST . ';dbname=' . CRM_DB_NAME . ';charset=utf8mb4';
        $p = new PDO($dsn, CRM_DB_USER, CRM_DB_PASS, [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
            PDO::ATTR_EMULATE_PREPARES => false,
        ]);
    } else {
        $dsn = 'mysql:host=' . CRM_DB_HOST . ';dbname=' . BAIKAL_DB_NAME . ';charset=utf8mb4';
        $p = new PDO($dsn, BAIKAL_DB_USER, BAIKAL_DB_PASS, [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
            PDO::ATTR_EMULATE_PREPARES => false,
        ]);
    }
    $pdo[$which] = $p;
    return $p;
}

function json_out($data, int $code = 200): void {
    http_response_code($code);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

function start_session(): void {
    if (session_status() === PHP_SESSION_NONE) {
        session_name(CRM_SESSION);
        session_set_cookie_params(['httponly' => true, 'samesite' => 'Lax', 'secure' => true]);
        session_start();
    }
}

function current_user(): ?array {
    start_session();
    if (empty($_SESSION['uid'])) return null;
    $st = db()->prepare('SELECT id, username, displayname, role FROM users WHERE id = ?');
    $st->execute([$_SESSION['uid']]);
    $u = $st->fetch();
    return $u ?: null;
}

function require_user(): array {
    $u = current_user();
    if (!$u) json_out(['error' => 'unauthorized'], 401);
    return $u;
}

/** Assert a Baikal card (by numeric id) belongs to the given CRM user. Exits 404 if not. */
function assert_card_owner(int $cardId, int $userId): void {
    $bak = db('baikal');
    $st = $bak->prepare('SELECT carddata FROM cards WHERE id=?');
    $st->execute([$cardId]);
    $raw = $st->fetchColumn();
    if ($raw === false) json_out(['error' => 'contact not found'], 404);
    $card = parse_vcard((string)$raw);
    $uid = $card['UID'][0]['value'] ?? '';
    $cs = db()->prepare('SELECT owner_id FROM contacts_index WHERE uid=?');
    $cs->execute([$uid]);
    if ((int)$cs->fetchColumn() !== $userId) json_out(['error' => 'not found'], 404);
}

/** Baikal addressbook id owned by a CRM user (by username -> principals/zhu). Creates one if missing. */
function user_ab_id(int $crmUserId, string $username): int {
    $bak = db('baikal');
    $st = $bak->prepare('SELECT id FROM addressbooks WHERE principaluri=? LIMIT 1');
    $st->execute(['principals/' . $username]);
    $id = $st->fetchColumn();
    if ($id) return (int)$id;
    // lazily create addressbook + principal for a user that has none
    $bak->prepare('INSERT IGNORE INTO principals (uri,email,displayname) VALUES (?,?,?)')
        ->execute(['principals/' . $username, $username . '@' . DAV_EMAIL_DOMAIN, $username]);
    $bak->prepare('INSERT INTO addressbooks (principaluri,displayname,uri,description,synctoken) VALUES (?,?,?,?,1)')
        ->execute(['principals/' . $username, 'Default Address Book', 'default', 'Default Address Book for ' . $username]);
    return (int)$bak->lastInsertId();
}

/** Baikal calendar id owned by a CRM user. Creates one if missing. */
function user_cal_id(int $crmUserId, string $username): int {
    $bak = db('baikal');
    $st = $bak->prepare('SELECT c.id FROM calendars c JOIN calendarinstances ci ON ci.calendarid=c.id WHERE ci.principaluri=? LIMIT 1');
    $st->execute(['principals/' . $username]);
    $id = $st->fetchColumn();
    if ($id) return (int)$id;
    $bak->prepare('INSERT INTO calendars (synctoken,components) VALUES (1,"VEVENT,VTODO,VJOURNAL")')->execute();
    $cid = (int)$bak->lastInsertId();
    $bak->prepare('INSERT INTO calendarinstances (calendarid,principaluri,access,displayname,uri,description,calendarorder,timezone,transparent,share_invitestatus) VALUES (?,?,1,"Default calendar","default","Default calendar",0,"Asia/Shanghai",0,2)')
        ->execute([$cid, 'principals/' . $username]);
    return $cid;
}

// Unfold vCard folded lines and parse into [key => [params, values]]
function parse_vcard(string $raw): array {
    $raw = str_replace(["\r\n", "\r"], "\n", $raw);
    $lines = explode("\n", $raw);
    $unfolded = [];
    foreach ($lines as $ln) {
        if (($ln[0] ?? '') === ' ' || ($ln[0] ?? '') === "\t") {
            if (!empty($unfolded)) $unfolded[count($unfolded) - 1] .= substr($ln, 1);
        } else {
            $unfolded[] = $ln;
        }
    }
    $card = [];
    foreach ($unfolded as $ln) {
        if ($ln === '' || strtoupper($ln) === 'BEGIN:VCARD' || strtoupper($ln) === 'END:VCARD') continue;
        $colon = strpos($ln, ':');
        if ($colon === false) continue;
        $left = substr($ln, 0, $colon);
        $val = substr($ln, $colon + 1);
        $parts = explode(';', $left);
        $key = strtoupper(array_shift($parts));
        $params = [];
        foreach ($parts as $p) {
            if (strpos($p, '=') !== false) {
                [$pk, $pv] = explode('=', $p, 2);
                $params[strtoupper($pk)] = $pv;
            } else {
                $params[strtoupper($p)] = true;
            }
        }
        $card[$key][] = ['params' => $params, 'value' => $val];
    }
    return $card;
}

function vcard_unescape(string $s): string {
    return str_replace(['\\n', '\\N', '\\,', '\\;', '\\\\'], ["\n", "\n", ',', ';', '\\'], $s);
}

function vcard_escape(string $s): string {
    return str_replace(['\\', "\n", ',', ';'], ['\\\\', '\\n', '\\,', '\\;'], $s);
}

/**
 * Content fingerprint of a raw vCard, normalized against cosmetic churn.
 * DAVx5 may reformat a card (line order, CRLF, blank lines) without changing
 * its meaning — Baikal's etag is md5(raw bytes), so it changes anyway. This
 * fingerprint sorts meaningful lines so we can tell "real change" from
 * "reformat" and avoid spurious sync/overwrites of starred/meta.
 */
function vcard_fingerprint(string $raw): string {
    $raw = str_replace(["\r\n", "\r"], "\n", $raw);
    $lines = [];
    foreach (explode("\n", $raw) as $ln) {
        $ln = rtrim($ln, " \t");
        if ($ln === '') continue;
        $up = strtoupper($ln);
        if ($up === 'BEGIN:VCARD' || $up === 'END:VCARD') continue;
        $lines[] = $ln;
    }
    sort($lines, SORT_STRING);
    return md5(implode("\n", $lines));
}

// Map parsed vCard to a friendly array
function vcard_to_contact(array $card, int $id): array {
    $get = function (string $key) use ($card): string {
        return isset($card[$key][0]) ? vcard_unescape($card[$key][0]['value']) : '';
    };
    $uid = $get('UID');
    $tels = [];
    foreach ($card['TEL'] ?? [] as $t) {
        $tels[] = [
            'number' => vcard_unescape($t['value']),
            'type' => isset($t['params']['TYPE']) && is_string($t['params']['TYPE']) ? $t['params']['TYPE'] : '电话',
            'pref' => isset($t['params']['PREF']),
        ];
    }
    $emails = [];
    foreach ($card['EMAIL'] ?? [] as $e) $emails[] = vcard_unescape($e['value']);
    $cats = [];
    foreach ($card['CATEGORIES'] ?? [] as $c) {
        foreach (explode(',', $c['value']) as $cat) {
            $cat = trim(vcard_unescape($cat));
            if ($cat !== '') $cats[] = $cat;
        }
    }
    $org = $get('ORG');
    $title = $get('TITLE');
    $adr = '';
    // Structured phones with type
    $phones = [];
    foreach ($card['TEL'] ?? [] as $t) {
        $tt = isset($t['params']['TYPE']) && is_string($t['params']['TYPE']) ? strtoupper($t['params']['TYPE']) : 'CELL';
        $phones[] = ['number' => vcard_unescape($t['value']), 'type' => $tt, 'pref' => isset($t['params']['PREF'])];
    }
    // Emails with type
    $emailList = [];
    foreach ($card['EMAIL'] ?? [] as $e) {
        $et = isset($e['params']['TYPE']) && is_string($e['params']['TYPE']) ? strtoupper($e['params']['TYPE']) : 'INTERNET';
        $emailList[] = ['address' => vcard_unescape($e['value']), 'type' => $et];
    }
    // Addresses
    $addresses = [];
    foreach ($card['ADR'] ?? [] as $a) {
        $ap = array_pad(explode(';', $a['value']), 7, '');
        $at = isset($a['params']['TYPE']) && is_string($a['params']['TYPE']) ? strtoupper($a['params']['TYPE']) : 'HOME';
        $addresses[] = ['type' => $at, 'poBox' => $ap[0], 'ext' => $ap[1], 'street' => $ap[2], 'city' => $ap[3], 'region' => $ap[4], 'postal' => $ap[5], 'country' => $ap[6]];
        if ($adr === '') $adr = trim(implode(' ', array_slice($ap, 2, 4)));
    }
    // IM profiles
    $ims = [];
    foreach ($card['IMPP'] ?? [] as $im) {
        $it = isset($im['params']['TYPE']) && is_string($im['params']['TYPE']) ? strtoupper($im['params']['TYPE']) : 'QQ';
        $ims[] = ['value' => vcard_unescape($im['value']), 'type' => $it];
    }
    // Related people
    $related = [];
    foreach ($card['RELATED'] ?? [] as $rl) {
        $rt = isset($rl['params']['TYPE']) && is_string($rl['params']['TYPE']) ? strtoupper($rl['params']['TYPE']) : 'RELATED';
        $related[] = ['name' => vcard_unescape($rl['value']), 'type' => $rt];
    }
    // Name parts: N = last;first;middle;prefix;suffix
    $lastName = $firstName = '';
    if (isset($card['N'][0])) {
        $np = array_pad(explode(';', $card['N'][0]['value']), 5, '');
        $lastName = vcard_unescape($np[0]);
        $firstName = vcard_unescape($np[1]);
    }
    return [
        'id' => $id,
        'uid' => $uid,
        'name' => $get('FN'),
        'lastName' => $lastName,
        'firstName' => $firstName,
        'phoneticLast' => $get('X-PHONETIC-LAST-NAME'),
        'phoneticFirst' => $get('X-PHONETIC-FIRST-NAME'),
        'nickname' => $get('NICKNAME'),
        'org' => $org,
        'title' => $title,
        'tel' => $tels,
        'phones' => $phones,
        'email' => $emails,
        'emails' => $emailList,
        'address' => $adr,
        'addresses' => $addresses,
        'ims' => $ims,
        'related' => $related,
        'bday' => $get('BDAY'),
        'url' => $get('URL'),
        'note' => $get('NOTE'),
        'categories' => $cats,
        'photo' => isset($card['PHOTO'][0]) ? $card['PHOTO'][0]['value'] : null,
    ];
}

// ---- Mirror helpers -------------------------------------------------------
// After a web write we refresh the single affected mirror row right away, so
// the next list load is instant AND up-to-date. The 5-min cron remains the
// safety net for changes made from the phone (CardDAV) side.

/** Refresh only CRM-meta columns of one mirror row (visibility/star/note). */
function mirror_update_meta(string $uid): void {
    // important_dates may not exist before migration — degrade gracefully.
    try { $hasDates = (bool)db()->query("SHOW COLUMNS FROM contact_meta LIKE 'important_dates'")->fetch(); }
    catch (Throwable $e) { $hasDates = false; }
    $sel = $hasDates ? 'SELECT visibility, starred, note, important_dates FROM contact_meta WHERE uid=?' : 'SELECT visibility, starred, note FROM contact_meta WHERE uid=?';
    $st = db()->prepare($sel);
    $st->execute([$uid]);
    $m = $st->fetch();
    if ($hasDates) {
        db()->prepare('UPDATE contacts_index SET visibility=?, starred=?, note_meta=?, important_dates=? WHERE uid=?')
            ->execute([$m['visibility'] ?? 'private', $m ? (int)$m['starred'] : 0, $m['note'] ?? null, $m['important_dates'] ?? null, $uid]);
    } else {
        db()->prepare('UPDATE contacts_index SET visibility=?, starred=?, note_meta=? WHERE uid=?')
            ->execute([$m['visibility'] ?? 'private', $m ? (int)$m['starred'] : 0, $m['note'] ?? null, $uid]);
    }
}

/** Re-parse one Baikal card and upsert its full mirror row. Returns uid or ''. */
function mirror_refresh_card(int $cardId): string {
    try { $hasDates = (bool)db()->query("SHOW COLUMNS FROM contact_meta LIKE 'important_dates'")->fetch(); }
    catch (Throwable $e) { $hasDates = false; }
    $st = db('baikal')->prepare('SELECT id, addressbookid, carddata, etag, lastmodified FROM cards WHERE id=?');
    $st->execute([$cardId]);
    $row = $st->fetch();
    if (!$row) return '';
    // owner from the card's addressbook principal
    $ownerId = 1;
    $abs = db('baikal')->prepare('SELECT principaluri FROM addressbooks WHERE id=?');
    $abs->execute([(int)$row['addressbookid']]);
    $pu = $abs->fetchColumn();
    if ($pu) {
        $us = db()->prepare('SELECT id FROM users WHERE username=?');
        $us->execute([basename((string)$pu)]);
        $ownerId = (int)($us->fetchColumn() ?: 1);
    }
    $parsed = parse_vcard((string)$row['carddata']);
    $c = vcard_to_contact($parsed, $cardId);
    $uid = $c['uid'];
    if ($uid === '') return '';

    // Star is web-only (OPPO/DAVx5 don't transmit star state in vCard).
    // Do NOT overwrite contact_meta.starred from the card here.

    $mm = db()->prepare('SELECT visibility, starred, note' . ($hasDates ? ', important_dates' : '') . ' FROM contact_meta WHERE uid=?');
    $mm->execute([$uid]);
    $m = $mm->fetch();

    $searchParts = array_merge(
        [$c['name'], $c['org'], $c['title']],
        array_column($c['tel'], 'number'),
        $c['email'],
        $c['categories']
    );
    $searchBlob = implode(' ', array_filter(array_map('strval', $searchParts), fn($x) => trim($x) !== ''));
    $vals = [
        $cardId, $c['name'], mb_substr($c['name'], 0, 1), $c['org'], $c['title'],
        $c['tel'][0]['number'] ?? '', $searchBlob, implode(',', $c['categories']),
        $m['visibility'] ?? 'private', $m ? (int)$m['starred'] : 0, $m['note'] ?? null,
        json_encode($c, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
        (string)($row['etag'] ?? ''), (int)($row['lastmodified'] ?? 0),
        vcard_fingerprint((string)$row['carddata']),
    ];
    $exists = db()->prepare('SELECT 1 FROM contacts_index WHERE uid=?');
    $exists->execute([$uid]);
    try { $hasIdxDates = (bool)db()->query("SHOW COLUMNS FROM contacts_index LIKE 'important_dates'")->fetch(); }
    catch (Throwable $e) { $hasIdxDates = false; }
    if ($exists->fetchColumn()) {
        if ($hasIdxDates) {
            db()->prepare('UPDATE contacts_index SET card_id=?, name=?, name_initial=?, org=?, title=?, first_phone=?, search_blob=?, categories=?, visibility=?, starred=?, note_meta=?, important_dates=?, full_json=?, card_etag=?, card_mtime=?, content_fp=?, synced_at=NOW() WHERE uid=?')
                ->execute([...$vals, $m['important_dates'] ?? null, $uid]);
        } else {
            db()->prepare('UPDATE contacts_index SET card_id=?, name=?, name_initial=?, org=?, title=?, first_phone=?, search_blob=?, categories=?, visibility=?, starred=?, note_meta=?, full_json=?, card_etag=?, card_mtime=?, content_fp=?, synced_at=NOW() WHERE uid=?')
                ->execute([...$vals, $uid]);
        }
    } else {
        if ($hasIdxDates) {
            db()->prepare('INSERT INTO contacts_index (uid, card_id, owner_id, name, name_initial, org, title, first_phone, search_blob, categories, visibility, starred, note_meta, important_dates, full_json, card_etag, card_mtime, content_fp) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
                ->execute([$uid, $cardId, $ownerId, ...array_slice($vals, 1, 11), $m['important_dates'] ?? null, ...array_slice($vals, 12)]);
        } else {
            db()->prepare('INSERT INTO contacts_index (uid, card_id, owner_id, name, name_initial, org, title, first_phone, search_blob, categories, visibility, starred, note_meta, full_json, card_etag, card_mtime, content_fp) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
                ->execute([$uid, $cardId, $ownerId, ...array_slice($vals, 1)]);
        }
    }
    return $uid;
}

/** Read star state from a parsed vCard (OPPO/DAVx5 X-OPPO-STARRED, plus common variants). */
function vcard_starred(array $card): int {
    foreach (['X-OPPO-STARRED', 'X-APPLE-STARRED', 'STARRED', 'FAVORITE'] as $k) {
        if (!empty($card[$k][0]['value'])) {
            $v = strtolower(trim((string)$card[$k][0]['value']));
            if (in_array($v, ['1', 'true', 'yes'], true)) return 1;
        }
    }
    return 0;
}

/**
 * Write/remove the star flag in a Baikal card's raw vCard and bump its synctoken,
 * so DAVx5 pushes the change to the phone. Card is located by uid.
 * Returns true on success.
 */
function set_vcard_star_by_uid(string $uid, int $starred): bool {
    if ($uid === '') return false;
    $bak = db('baikal');
    $st = $bak->prepare('SELECT id, carddata, addressbookid, uri FROM cards WHERE carddata LIKE ?');
    // match the UID line precisely enough; uid is a hex/uuid string
    $st->execute(['%' . $uid . '%']);
    $found = null;
    foreach ($st as $row) {
        $c = parse_vcard((string)$row['carddata']);
        if (($c['UID'][0]['value'] ?? '') === $uid) { $found = $row; break; }
    }
    if (!$found) return false;

    $orig = (string)$found['carddata'];
    // Preserve the card's original line ending — don't reformat the whole vCard,
    // that causes cosmetic churn and may make DAVx5/the phone drop custom fields.
    $eol = (strpos($orig, "\r\n") !== false) ? "\r\n" : "\n";
    $raw = str_replace(["\r\n", "\r"], "\n", $orig);
    $lines = explode("\n", $raw);
    $out = [];
    $hasStar = false;
    foreach ($lines as $ln) {
        $key = strtoupper(explode(';', explode(':', $ln, 2)[0])[0]);
        if ($key === 'X-OPPO-STARRED') {
            if ($starred) { $out[] = 'X-OPPO-STARRED:1'; $hasStar = true; }
            continue; // drop old star line (add fresh below or omit)
        }
        if (strtoupper(trim($ln)) === 'END:VCARD') {
            if ($starred && !$hasStar) $out[] = 'X-OPPO-STARRED:1';
        }
        $out[] = $ln;
    }
    $newRaw = implode($eol, $out) . $eol;
    $etag = md5($newRaw);
    $bak->prepare('UPDATE cards SET carddata=?, etag=?, lastmodified=?, size=? WHERE id=?')
        ->execute([$newRaw, $etag, time(), strlen($newRaw), $found['id']]);
    $ab = (int)$found['addressbookid'];
    $bak->prepare('UPDATE addressbooks SET synctoken=synctoken+1 WHERE id=?')->execute([$ab]);
    $bak->prepare('INSERT INTO addressbookchanges (uri, synctoken, addressbookid, operation) VALUES (?, (SELECT synctoken FROM addressbooks WHERE id=?), ?, 2)')
        ->execute([$found['uri'], $ab, $ab]);
    return true;
}
