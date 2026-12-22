<?php
declare(strict_types=1);
require __DIR__ . '/config.php';
header('Content-Type: application/json; charset=utf-8');
$u = require_user();
$action = $_GET['action'] ?? 'list';
$method = $_SERVER['REQUEST_METHOD'];
$in = in_array($method, ['POST', 'DELETE'], true)
    ? (json_decode(file_get_contents('php://input'), true) ?: $_POST)
    : $_GET;
// DELETE may also arrive with id in the query string
if ($method === 'DELETE' && !isset($in['id']) && isset($_GET['id'])) $in['id'] = $_GET['id'];

// Per-user Baikal calendar / addressbook, resolved from the logged-in CRM user
$CAL_ID = user_cal_id((int)$u['id'], (string)$u['username']);
$AB_ID  = user_ab_id((int)$u['id'], (string)$u['username']);
$OWNER_ID = (int)$u['id'];

/** iCalendar text folding at 75 octets (RFC 5545). */
function ical_fold(string $line): string {
    $out = ''; $n = strlen($line); $i = 0;
    while ($i < $n) { $out .= ($i ? "\r\n " : '') . substr($line, $i, 75); $i += 75; }
    return $out;
}
function ical_escape(string $s): string {
    return str_replace(['\\', ';', ',', "\r\n", "\n"], ['\\\\', '\\;', '\\,', '\\n', '\\n'], $s);
}
function dt(string $s): string {
    // 2026-12-20 10:00 -> 20261220T100000 (RFC 5545: needs T separator + seconds)
    $s = substr($s, 0, 16);
    return preg_replace('/\D/', '', substr($s, 0, 10)) . 'T' . str_replace(':', '', substr($s, 11, 5)) . '00';
}

/** Build a VCALENDAR with one VEVENT (floating local time + VALARM). */
function build_ical(array $e): string {
    $lines = [
        'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Zhu CRM//ZH', 'CALSCALE:GREGORIAN', 'BEGIN:VEVENT',
        'UID:' . $e['uid'],
        'DTSTAMP:' . gmdate('Ymd\THis\Z'),
    ];
    if (!empty($e['all_day'])) {
        $lines[] = 'DTSTART;VALUE=DATE:' . str_replace('-', '', substr($e['starts_at'], 0, 10));
        $end = date('Y-m-d', strtotime($e['ends_at'] . ' +1 day'));
        $lines[] = 'DTEND;VALUE=DATE:' . str_replace('-', '', $end);
    } else {
        $lines[] = 'DTSTART:' . dt($e['starts_at']);
        $lines[] = 'DTEND:' . dt($e['ends_at']);
    }
    $lines[] = 'SUMMARY:' . ical_escape($e['title']);
    if (!empty($e['rrule'])) $lines[] = 'RRULE:' . $e['rrule'];
    if (!empty($e['location'])) $lines[] = 'LOCATION:' . ical_escape($e['location']);
    if (!empty($e['description'])) $lines[] = 'DESCRIPTION:' . ical_escape($e['description']);
    if (!empty($e['contact_uids'])) {
        $lines[] = 'X-ZHU-CONTACTS:' . implode(',', $e['contact_uids']);
        // standard ATTENDEE so the phone calendar shows linked people
        $nameMap = [];
        $in = implode(',', array_fill(0, count($e['contact_uids']), '?'));
        $ownerId = (int)($e['_owner_id'] ?? 0);
        $ns = db()->prepare("SELECT uid, name FROM contacts_index WHERE uid IN ($in)" . ($ownerId ? ' AND owner_id=' . $ownerId : ''));
        $ns->execute($e['contact_uids']);
        foreach ($ns as $r) $nameMap[$r['uid']] = $r['name'];
        foreach ($e['contact_uids'] as $cu) {
            $label = $nameMap[$cu] ?? $cu;
            $lines[] = 'ATTENDEE;CN=' . ical_escape($label) . ';PARTSTAT=ACCEPTED:mailto:' . rawurlencode($label);
        }
    }
    if (!empty($e['reminder_min'])) {
        $lines[] = 'BEGIN:VALARM';
        $lines[] = 'TRIGGER:-PT' . (int)$e['reminder_min'] . 'M';
        $lines[] = 'ACTION:DISPLAY';
        $lines[] = 'DESCRIPTION:' . ical_escape($e['title']);
        $lines[] = 'END:VALARM';
    }
    $lines[] = 'END:VEVENT'; $lines[] = 'END:VCALENDAR';
    return implode("\r\n", array_map('ical_fold', $lines)) . "\r\n";
}

/** Whether events_index already has the rrule columns (graceful degradation before migration). */
function has_rrule_columns(): bool {
    static $has = null;
    if ($has !== null) return $has;
    try {
        $st = db()->query("SHOW COLUMNS FROM events_index LIKE 'rrule'");
        $has = (bool)$st->fetch();
    } catch (Throwable $e) { $has = false; }
    return $has;
}

/** RRULE (FREQ=DAILY|WEEKLY|MONTHLY[;INTERVAL=n][;BYDAY=MO,WE][;COUNT=n]) — stored as-is + normalized columns. */
function rrule_normalize(string $r): string {
    $r = strtoupper(trim($r));
    if ($r === '') return '';
    $p = [];
    foreach (explode(';', $r) as $kv) {
        if (strpos($kv, '=') === false) continue;
        [$k, $v] = explode('=', $kv, 2);
        $k = trim($k); $v = trim($v);
        if (in_array($k, ['FREQ', 'INTERVAL', 'COUNT', 'BYDAY', 'UNTIL'], true) && $v !== '') $p[$k] = $v;
    }
    if (!isset($p['FREQ']) || !in_array($p['FREQ'], ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'], true)) return '';
    if (isset($p['COUNT'])) $p['COUNT'] = (string)max(1, (int)$p['COUNT']);
    if (isset($p['INTERVAL'])) { $p['INTERVAL'] = (string)max(1, (int)$p['INTERVAL']); if ($p['INTERVAL'] === '1') unset($p['INTERVAL']); }
    $out = ['FREQ=' . $p['FREQ']];
    if (isset($p['INTERVAL'])) $out[] = 'INTERVAL=' . $p['INTERVAL'];
    if (isset($p['COUNT'])) $out[] = 'COUNT=' . $p['COUNT'];
    if (isset($p['UNTIL'])) $out[] = 'UNTIL=' . preg_replace('/[^0-9TZ]/', '', $p['UNTIL']);
    if ($p['FREQ'] === 'WEEKLY' && isset($p['BYDAY'])) {
        $d = array_values(array_unique(array_filter(array_map('trim', explode(',', $p['BYDAY'])), fn($x) => in_array($x, ['MO','TU','WE','TH','FR','SA','SU'], true))));
        if ($d) $out[] = 'BYDAY=' . implode(',', $d);
    }
    return implode(';', $out);
}
function rrule_until(string $r): ?string {
    if (preg_match('/UNTIL=(\d{8})/', $r, $m)) return substr($m[1], 0, 4) . '-' . substr($m[1], 4, 2) . '-' . substr($m[1], 6, 2) . ' 23:59:59';
    return null;
}

/** Expand recurring events into virtual occurrences (same id + _date = occurrence date).
 *  Walks from the visible window backwards to the series start, so a weekly
 *  rule created a year ago doesn't iterate hundreds of skipped weeks. */
function expand_events(array $items, string $from, string $to): array {
    $out = [];
    $dowMap = ['SU' => 0, 'MO' => 1, 'TU' => 2, 'WE' => 3, 'TH' => 4, 'FR' => 5, 'SA' => 6];
    $tFrom = strtotime($from . ' 00:00:00'); $tTo = strtotime($to . ' 23:59:59');
    foreach ($items as $e) {
        $rule = (string)($e['rrule'] ?? '');
        $e['_date'] = substr($e['starts_at'], 0, 10);
        if ($rule === '') { $out[] = $e; continue; }
        $p = [];
        foreach (explode(';', $rule) as $kv) { $x = explode('=', $kv, 2); if (count($x) === 2) $p[$x[0]] = $x[1]; }
        $freq = $p['FREQ'] ?? '';
        if (!in_array($freq, ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'], true)) { $out[] = $e; continue; }
        $interval = max(1, (int)($p['INTERVAL'] ?? 1));
        $count = isset($p['COUNT']) ? (int)$p['COUNT'] : null;
        $byday = isset($p['BYDAY']) ? array_values(array_filter(array_map(fn($d) => $dowMap[$d] ?? -1, explode(',', $p['BYDAY'])), fn($d) => $d >= 0)) : [];
        $s0 = strtotime($e['starts_at']); $dur = max(0, strtotime($e['ends_at']) - $s0);
        $timeOfDay = ((int)date('H', $s0) * 3600 + (int)date('i', $s0) * 60);
        $until = null;
        if (isset($p['UNTIL'])) {
            $until = preg_match('/^\d{8}/', $p['UNTIL'])
                ? strtotime(substr($p['UNTIL'], 0, 8) . ' 23:59:59') : null;
        }
        $startDay = strtotime($e['_date'] . ' 00:00:00');

        // For bounded rules (COUNT/UNTIL) we must count from k=0 — otherwise a
        // window far in the future would mis-report exhausted occurrences.
        // Unbounded rules jump straight to the visible window: O(window) instead
        // of O(age of series).
        $bounded = ($count !== null || $until !== null);
        $k0 = 0;
        if (!$bounded) {
            if ($freq === 'DAILY') {
                $k0 = max(0, (int)floor(($tFrom - $startDay) / 86400 / $interval) - 1);
            } elseif ($freq === 'WEEKLY') {
                $k0 = max(0, (int)floor(($tFrom - $startDay) / (86400 * 7 * $interval)) - 1);
            } elseif ($freq === 'YEARLY') {
                $years = (int)date('Y', $tFrom) - (int)date('Y', $startDay);
                $k0 = max(0, (int)floor($years / $interval) - 1);
            } else {
                $months = ((int)date('Y', $tFrom) - (int)date('Y', $startDay)) * 12
                        + (int)date('m', $tFrom) - (int)date('m', $startDay);
                $k0 = max(0, (int)floor($months / $interval) - 1);
            }
        }

        $n = 0;
        for ($k = $k0; $k < $k0 + 5000; $k++) {
            if ($freq === 'DAILY') $day = strtotime('+' . ($k * $interval) . ' days', $startDay);
            elseif ($freq === 'WEEKLY') $day = strtotime('+' . ($k * 7 * $interval) . ' days', $startDay);
            elseif ($freq === 'YEARLY') {
                $day = strtotime('+' . ($k * $interval) . ' years', $startDay);
                if ((int)date('m', $day) !== (int)date('m', $startDay) || (int)date('j', $day) !== (int)date('j', $startDay)) {
                    if ($day - $dur > $tTo) break;
                    continue; // e.g. Feb 29 in a non-leap year
                }
            }
            else {
                $day = strtotime('+' . ($k * $interval) . ' months', $startDay);
                // skip months where the original day-of-month doesn't exist
                if ((int)date('j', $day) !== (int)date('j', $startDay)) {
                    if ($day - $dur > $tTo) break;
                    continue;
                }
            }
            if ($day > $tTo + 86400 * 2) break;
            if ($day < $startDay) continue;

            if ($freq === 'WEEKLY' && $byday) {
                // Anchor week slots to the series start's week (not to $day's Sunday):
                // otherwise INTERVAL>1 or an off-anchor start day shifts the slots.
                $seriesWeekStart = strtotime('-' . (int)date('w', $startDay) . ' days', $startDay);
                $hits = [];
                foreach ($byday as $dw) $hits[] = strtotime('+' . ($k * $interval * 7 + $dw) . ' days', $seriesWeekStart) + $timeOfDay;
                sort($hits);
                foreach ($hits as $h) {
                    if ($h < $s0) continue;
                    $n++;
                    if ($count !== null && $n > $count) break 2;
                    if ($until !== null && $h > $until) break 2;
                    if ($h + $dur >= $tFrom && $h <= $tTo) {
                        $o = $e; $o['_date'] = date('Y-m-d', $h);
                        $o['_start'] = date('Y-m-d H:i:s', $h); $o['_end'] = date('Y-m-d H:i:s', $h + $dur);
                        $out[] = $o;
                    }
                }
                continue;
            }
            $n++;
            if ($count !== null && $n > $count) break;
            if ($until !== null && $day > $until) break;
            if ($day + $dur >= $tFrom && $day <= $tTo) {
                $o = $e; $o['_date'] = date('Y-m-d', $day);
                $o['_start'] = date('Y-m-d H:i:s', $day); $o['_end'] = date('Y-m-d H:i:s', $day + $dur);
                $out[] = $o;
            }
        }
    }
    usort($out, fn($a, $b) => strcmp($a['_start'] ?? $a['starts_at'], $b['_start'] ?? $b['starts_at']));
    return $out;
}

/** Keep the normalized event_contacts table in sync with an event's contact_uids. */
function sync_event_contacts(int $eventId, int $ownerId, array $uids): void {
    static $hasTable = null;
    if ($hasTable === null) {
        try { $hasTable = (bool)db()->query("SHOW TABLES LIKE 'event_contacts'")->fetch(); }
        catch (Throwable $e) { $hasTable = false; }
    }
    if (!$hasTable) return; // graceful degradation before migration
    $uids = array_values(array_unique(array_filter(array_map('strval', $uids), fn($x) => $x !== '')));
    db()->prepare('DELETE FROM event_contacts WHERE event_id=?')->execute([$eventId]);
    if (!$uids) return;
    $vals = []; $params = [];
    foreach ($uids as $uid) { $vals[] = '(?,?,?)'; $params[] = $eventId; $params[] = $ownerId; $params[] = $uid; }
    db()->prepare('INSERT IGNORE INTO event_contacts (event_id, owner_id, uid) VALUES ' . implode(',', $vals))->execute($params);
}

/** Bump CalDAV sync token so DAVx5 picks up the change. */
function bump_sync(string $uri, int $op, int $calId): void {
    $bak = db('baikal');
    $bak->prepare('UPDATE calendars SET synctoken=synctoken+1 WHERE id=?')->execute([$calId]);
    $bak->prepare('INSERT INTO calendarchanges (uri, synctoken, calendarid, operation) VALUES (?, (SELECT synctoken FROM calendars WHERE id=?), ?, ?)')
        ->execute([$uri, $calId, $calId, $op]);
}

function save_mirror(int $objId, array $e, int $ownerId) {
    $cols = [
        'obj_id' => $objId, 'owner_id' => $ownerId, 'uid' => $e['uid'], 'title' => $e['title'],
        'starts_at' => $e['starts_at'], 'ends_at' => $e['ends_at'],
        'all_day' => !empty($e['all_day']) ? 1 : 0,
        'location' => $e['location'] ?? '', 'description' => $e['description'] ?? '',
        'reminder_min' => (int)($e['reminder_min'] ?? 15),
        'contact_uids' => implode(',', $e['contact_uids'] ?? []),
        'etag' => $e['etag'] ?? '',
    ];
    if (has_rrule_columns()) {
        $cols['rrule'] = $e['rrule'] ?? null;
        $cols['rrule_until'] = rrule_until((string)($e['rrule'] ?? ''));
        $st = db()->prepare('INSERT INTO events_index (obj_id,owner_id,uid,title,starts_at,ends_at,all_day,location,description,reminder_min,contact_uids,etag,rrule,rrule_until)
            VALUES (:obj_id,:owner_id,:uid,:title,:starts_at,:ends_at,:all_day,:location,:description,:reminder_min,:contact_uids,:etag,:rrule,:rrule_until)
            ON DUPLICATE KEY UPDATE obj_id=VALUES(obj_id),owner_id=VALUES(owner_id),title=VALUES(title),starts_at=VALUES(starts_at),ends_at=VALUES(ends_at),
            all_day=VALUES(all_day),location=VALUES(location),description=VALUES(description),reminder_min=VALUES(reminder_min),
            contact_uids=VALUES(contact_uids),etag=VALUES(etag),rrule=VALUES(rrule),rrule_until=VALUES(rrule_until)');
    } else {
        $st = db()->prepare('INSERT INTO events_index (obj_id,owner_id,uid,title,starts_at,ends_at,all_day,location,description,reminder_min,contact_uids,etag)
            VALUES (:obj_id,:owner_id,:uid,:title,:starts_at,:ends_at,:all_day,:location,:description,:reminder_min,:contact_uids,:etag)
            ON DUPLICATE KEY UPDATE obj_id=VALUES(obj_id),owner_id=VALUES(owner_id),title=VALUES(title),starts_at=VALUES(starts_at),ends_at=VALUES(ends_at),
            all_day=VALUES(all_day),location=VALUES(location),description=VALUES(description),reminder_min=VALUES(reminder_min),
            contact_uids=VALUES(contact_uids),etag=VALUES(etag)');
    }
    $st->execute($cols);
    return (int)(db()->lastInsertId() ?: ($e['_id'] ?? 0));
}

// ---- list (by date range) ----
if ($action === 'list' && $method === 'GET') {
    $from = $_GET['from'] ?? date('Y-m-01');
    $to = $_GET['to'] ?? date('Y-m-t', strtotime($from . ' +1 month'));
    $st = db()->prepare('SELECT * FROM events_index WHERE owner_id=? AND ends_at >= ? AND starts_at <= ? ORDER BY starts_at');
    $st->execute([$OWNER_ID, $from . ' 00:00:00', $to . ' 23:59:59']);
    $items = $st->fetchAll();
    // recurring masters whose first occurrence is before the visible range
    if (has_rrule_columns()) {
        $st2 = db()->prepare("SELECT * FROM events_index WHERE owner_id=? AND rrule IS NOT NULL AND rrule <> '' AND starts_at < ? AND (rrule_until IS NULL OR rrule_until >= ?)");
        $st2->execute([$OWNER_ID, $from . ' 00:00:00', $from . ' 00:00:00']);
        $items = array_merge($items, $st2->fetchAll());
        $items = expand_events($items, substr($from, 0, 10), substr($to, 0, 10));
    }
    // resolve linked contact names in one query (only this owner's contacts)
    $uids = [];
    foreach ($items as $it) foreach (explode(',', (string)$it['contact_uids']) as $cu) if ($cu !== '') $uids[] = $cu;
    $names = [];
    if ($uids) {
        $in = implode(',', array_fill(0, count($uids), '?'));
        $ns = db()->prepare("SELECT uid, name FROM contacts_index WHERE owner_id=? AND uid IN ($in)");
        $ns->execute(array_merge([$OWNER_ID], $uids));
        foreach ($ns as $r) $names[$r['uid']] = $r['name'];
    }
    json_out(['items' => $items, 'names' => $names]);
}

// ---- events linked to one contact (for the contact detail's 相关日程 section) ----
if ($action === 'for_contact' && $method === 'GET') {
    $cuid = (string)($_GET['uid'] ?? '');
    if ($cuid === '') json_out(['items' => []]);
    // Normalized join: indexed lookup instead of scanning events_index with LIKE.
    // Falls back to the legacy token match when the migration hasn't run yet.
    static $hasEc = null;
    if ($hasEc === null) {
        try { $hasEc = (bool)db()->query("SHOW TABLES LIKE 'event_contacts'")->fetch(); }
        catch (Throwable $e) { $hasEc = false; }
    }
    if ($hasEc) {
        $st = db()->prepare("SELECT e.id, e.uid, e.title, e.starts_at, e.ends_at, e.all_day, e.location, e.description, e.contact_uids, e.rrule
                             FROM event_contacts ec JOIN events_index e ON e.id=ec.event_id
                             WHERE ec.uid=? AND ec.owner_id=? AND e.owner_id=?
                             ORDER BY e.starts_at DESC LIMIT 50");
        $st->execute([$cuid, $OWNER_ID, $OWNER_ID]);
    } else {
        $st = db()->prepare("SELECT id, uid, title, starts_at, ends_at, all_day, location, description, contact_uids, rrule
                             FROM events_index WHERE owner_id=?
                             AND (contact_uids=? OR contact_uids LIKE ? OR contact_uids LIKE ? OR contact_uids LIKE ?)
                             ORDER BY starts_at DESC LIMIT 50");
        $st->execute([$OWNER_ID, $cuid, $cuid . ',%', '%,' . $cuid . ',%', '%,' . $cuid]);
    }
    $items = $st->fetchAll();
    json_out(['items' => $items]);
}

// ---- get one ----
if ($action === 'get' && $method === 'GET') {
    $st = db()->prepare('SELECT * FROM events_index WHERE id=? AND owner_id=?');
    $st->execute([(int)($_GET['id'] ?? 0), $OWNER_ID]);
    $r = $st->fetch();
    if (!$r) json_out(['error' => 'not found'], 404);
    json_out(['item' => $r]);
}

// ---- create / update ----
if ($method === 'POST' && in_array($action, ['create', 'update'], true)) {
    $title = trim((string)($in['title'] ?? ''));
    $start = (string)($in['starts_at'] ?? '');
    $end = (string)($in['ends_at'] ?? '');
    if ($title === '' || $start === '') json_out(['error' => 'title and starts_at required'], 400);
    if ($end === '') $end = date('Y-m-d H:i:s', strtotime($start . ' +1 hour'));
    $allDay = !empty($in['all_day']) ? 1 : 0;
    if ($allDay) { $start = substr($start, 0, 10) . ' 00:00:00'; $end = substr($end, 0, 10) . ' 23:59:59'; }
    $uid = (string)($in['uid'] ?? '') ?: (bin2hex(random_bytes(16)) . '@zhu-crm');
    $contacts = array_values(array_filter((array)($in['contact_uids'] ?? []), 'strlen'));
    $e = [
        'uid' => $uid, 'title' => mb_substr($title, 0, 200),
        'starts_at' => $start, 'ends_at' => $end, 'all_day' => $allDay,
        'location' => mb_substr((string)($in['location'] ?? ''), 0, 200),
        'description' => (string)($in['description'] ?? ''),
        'reminder_min' => (int)($in['reminder_min'] ?? 15),
        'contact_uids' => $contacts,
        'rrule' => rrule_normalize((string)($in['rrule'] ?? '')),
        '_owner_id' => $OWNER_ID,
    ];
    $raw = build_ical($e);
    $etag = md5($raw);
    $e['etag'] = $etag;
    $uri = $uid . '.ics';
    $bak = db('baikal');

    if ($action === 'update') {
        $st = db()->prepare('SELECT obj_id, uid FROM events_index WHERE id=? AND owner_id=?');
        $st->execute([(int)($in['id'] ?? 0), $OWNER_ID]);
        $old = $st->fetch();
        if (!$old) json_out(['error' => 'event not found'], 404);
        $objId = (int)$old['obj_id'];
        $bak->prepare('UPDATE calendarobjects SET calendardata=?, etag=?, size=?, lastmodified=?, uid=? WHERE id=?')
            ->execute([$raw, $etag, strlen($raw), time(), $uid, $objId]);
        save_mirror($objId, $e, $OWNER_ID);
        sync_event_contacts((int)$in['id'], $OWNER_ID, $contacts);
        bump_sync($uri, 2, $CAL_ID); // 2 = updated
        json_out(['ok' => true, 'id' => (int)$in['id'], 'uid' => $uid]);
    }

    $bak->prepare('INSERT INTO calendarobjects (calendarid, uri, calendardata, lastmodified, etag, size, componenttype, firstoccurence, lastoccurence, uid)
        VALUES (?,?,?,?,?,?,?,?,?,?)')->execute([
        $CAL_ID, $uri, $raw, time(), $etag, strlen($raw), 'VEVENT',
        strtotime($start), strtotime($end), $uid,
    ]);
    $objId = (int)$bak->lastInsertId();
    $mirrorId = save_mirror($objId, $e, $OWNER_ID);
    sync_event_contacts((int)$mirrorId, $OWNER_ID, $contacts);
    bump_sync($uri, 1, $CAL_ID); // 1 = created

    // Events are shown in each contact's dedicated "相关日程" section (for_contact).
    // No auto interaction note — 交流记录 stays purely manual (备注/电话/微信/会面…).
    json_out(['ok' => true, 'id' => $mirrorId, 'uid' => $uid]);
}

// ---- delete ----
if ($method === 'DELETE') {
    $id = (int)($in['id'] ?? 0);
    $st = db()->prepare('SELECT obj_id, uid FROM events_index WHERE id=? AND owner_id=?');
    $st->execute([$id, $OWNER_ID]);
    $r = $st->fetch();
    if (!$r) json_out(['ok' => true]);
    db('baikal')->prepare('DELETE FROM calendarobjects WHERE id=?')->execute([$r['obj_id']]);
    try { db()->prepare('DELETE FROM event_contacts WHERE event_id=?')->execute([$id]); } catch (Throwable $e) {}
    db()->prepare('DELETE FROM events_index WHERE id=?')->execute([$id]);
    bump_sync($r['uid'] . '.ics', 3, $CAL_ID); // 3 = deleted
    json_out(['ok' => true]);
}

json_out(['error' => 'unknown action'], 400);
