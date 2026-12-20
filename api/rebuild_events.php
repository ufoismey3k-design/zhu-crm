<?php
declare(strict_types=1);
/**
 * Rebuild events_index mirror from Baikal calendarobjects (iCalendar).
 * Handles phone-side edits made through DAVx5: title change, ATTENDEE added,
 * time change, reminder change. Incremental by etag; --full forces all.
 * Usage: php rebuild_events.php [--full]
 */
require __DIR__ . '/config.php';

$full = in_array('--full', $argv ?? [], true) || !empty($_GET['full']);
$t0 = microtime(true);
$changed = $added = $updated = $removed = 0;
$crm = db();
$bak = db('baikal');

/** Unfold iCalendar lines (continuation lines start with space/tab). */
function ical_unfold(string $raw): array {
    $raw = str_replace(["\r\n", "\r"], "\n", $raw);
    $out = [];
    foreach (explode("\n", $raw) as $ln) {
        if (($ln[0] ?? '') === ' ' || ($ln[0] ?? '') === "\t") {
            if ($out) $out[count($out) - 1] .= substr($ln, 1);
        } else { $out[] = $ln; }
    }
    return $out;
}

/** Parse a property line into [KEY, params(map), value]. */
function ical_prop(string $ln): ?array {
    $colon = strpos($ln, ':');
    if ($colon === false) return null;
    $left = substr($ln, 0, $colon);
    $val = substr($ln, $colon + 1);
    $parts = explode(';', $left);
    $key = strtoupper(array_shift($parts));
    $params = [];
    foreach ($parts as $p) {
        if (strpos($p, '=') !== false) {
            [$k, $v] = explode('=', $p, 2);
            $params[strtoupper($k)] = trim($v, '"');
        } else {
            // value-only params like "VALUE=DATE" handled above; TYPE bare flags
            $params[strtoupper($p)] = true;
        }
    }
    return [$key, $params, $val];
}

/** iCalendar date-time -> 'YYYY-MM-DD HH:MM:SS'. Handles TZID, Z, VALUE=DATE. */
function ical_dt(array $params, string $val): ?string {
    $val = trim($val);
    if (preg_match('/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z?$/', $val, $m)) {
        return "{$m[1]}-{$m[2]}-{$m[3]} {$m[4]}:{$m[5]}:{$m[6]}";
    }
    if (preg_match('/^(\d{4})(\d{2})(\d{2})$/', $val, $m)) {
        return "{$m[1]}-{$m[2]}-{$m[3]} 00:00:00";
    }
    return null;
}

/** Parse one VEVENT block into a flat event array. */
function parse_event(array $lines, array $nameToUid): array {
    $e = [
        'uid' => '', 'title' => '', 'starts_at' => '', 'ends_at' => '',
        'all_day' => 0, 'location' => '', 'description' => '',
        'reminder_min' => 15, 'contact_uids' => [], 'rrule' => '',
    ];
    $inAlarm = false;
    foreach ($lines as $ln) {
        $p = ical_prop($ln);
        if (!$p) continue;
        [$key, $params, $val] = $p;
        if ($key === 'BEGIN' && strtoupper($val) === 'VALARM') { $inAlarm = true; continue; }
        if ($key === 'END' && strtoupper($val) === 'VALARM') { $inAlarm = false; continue; }
        if ($inAlarm) {
            if ($key === 'TRIGGER') {
                // -PT15M / -PT30M / -P1D / -PT1H
                if (preg_match('/^-PT(\d+)M$/', $val, $m)) $e['reminder_min'] = (int)$m[1];
                elseif (preg_match('/^-PT(\d+)H$/', $val, $m)) $e['reminder_min'] = (int)$m[1] * 60;
                elseif (preg_match('/^-P(\d+)D$/', $val, $m)) $e['reminder_min'] = (int)$m[1] * 1440;
                elseif ($val === 'PT0S' || $val === '0') $e['reminder_min'] = 0;
            }
            continue;
        }
        switch ($key) {
            case 'UID':     $e['uid'] = $val; break;
            case 'SUMMARY': $e['title'] = ical_unescape($val); break;
            case 'LOCATION':$e['location'] = ical_unescape($val); break;
            case 'DESCRIPTION': $e['description'] = ical_unescape($val); break;
            case 'DTSTART':
                $dt = ical_dt($params, $val);
                if ($dt) { $e['starts_at'] = $dt; $e['all_day'] = isset($params['VALUE']) && $params['VALUE'] === 'DATE' ? 1 : 0; }
                break;
            case 'DTEND':
                $dt = ical_dt($params, $val);
                if ($dt) $e['ends_at'] = $dt;
                break;
            case 'RRULE':   $e['rrule'] = strtoupper(trim($val)); break;
            case 'X-ZHU-CONTACTS':
                foreach (explode(',', $val) as $u) if (trim($u) !== '') $e['contact_uids'][trim($u)] = trim($u);
                break;
            case 'ATTENDEE':
                // mailto:姓名 or mailto:uid@zhu — map name back to a contact uid
                $addr = $val;
                if (strpos($addr, ':') !== false) $addr = substr($addr, strpos($addr, ':') + 1);
                $addr = rawurldecode(trim($addr));
                $cn = $params['CN'] ?? '';
                $candidate = $cn !== '' ? (string)$cn : $addr;
                // strip @zhu.crm style suffix if we stored uid as mailto
                $candidate = preg_replace('/@zhu(\.crm|\.gd)?$/i', '', $candidate);
                if (isset($nameToUid[$candidate])) $e['contact_uids'][$nameToUid[$candidate]] = $nameToUid[$candidate];
                break;
        }
    }
    if ($e['ends_at'] === '' && $e['starts_at'] !== '') {
        $e['ends_at'] = date('Y-m-d H:i:s', strtotime($e['starts_at'] . ' +1 hour'));
    }
    $e['contact_uids'] = array_values($e['contact_uids']);
    return $e;
}

function ical_unescape(string $s): string {
    return str_replace(['\\\\', '\\;', '\\,', '\\n'], ['\\', ';', ',', "\n"], $s);
}

/** Keep event_contacts in sync when an iCalendar object is (re)imported. */
function rebuild_sync_event_contacts(int $eventId, int $ownerId, array $uids): void {
    static $hasTable = null;
    if ($hasTable === null) {
        try { $hasTable = (bool)db()->query("SHOW TABLES LIKE 'event_contacts'")->fetch(); }
        catch (Throwable $e) { $hasTable = false; }
    }
    if (!$hasTable) return;
    $uids = array_values(array_unique(array_filter(array_map('strval', $uids), fn($x) => $x !== '')));
    $crm = db();
    $crm->prepare('DELETE FROM event_contacts WHERE event_id=?')->execute([$eventId]);
    if (!$uids) return;
    $vals = []; $params = [];
    foreach ($uids as $uid) { $vals[] = '(?,?,?)'; $params[] = $eventId; $params[] = $ownerId; $params[] = $uid; }
    $crm->prepare('INSERT IGNORE INTO event_contacts (event_id, owner_id, uid) VALUES ' . implode(',', $vals))->execute($params);
}

// name -> uid map from contacts mirror (for ATTENDEE reverse mapping)
$nameToUid = [];
foreach ($crm->query('SELECT uid, name FROM contacts_index') as $r) {
    $n = trim((string)$r['name']);
    if ($n !== '' && !isset($nameToUid[$n])) $nameToUid[$n] = $r['uid'];
}

// existing mirror keyed by uid with etag
$existing = [];
foreach ($crm->query('SELECT id, uid, etag FROM events_index') as $r) $existing[$r['uid']] = $r;

// Map Baikal calendar id -> CRM user id (via calendarinstances.principaluri)
$calOwner = [];
foreach ($bak->query('SELECT calendarid, principaluri FROM calendarinstances') as $ci) {
    $uname = basename((string)$ci['principaluri']);
    $st = $crm->prepare('SELECT id FROM users WHERE username=?');
    $st->execute([$uname]);
    $ownerUid = $st->fetchColumn();
    if ($ownerUid) $calOwner[(int)$ci['calendarid']] = (int)$ownerUid;
}

$objects = $bak->query('SELECT id, calendarid, uri, calendardata, etag FROM calendarobjects WHERE componenttype="VEVENT" OR componenttype IS NULL')->fetchAll();
$seen = [];

$bakUidByObj = [];
foreach ($objects as $row) {
    $lines = ical_unfold((string)$row['calendardata']);
    // split into VEVENT blocks (skip VTIMEZONE etc.)
    $blocks = []; $cur = null;
    foreach ($lines as $ln) {
        $p = ical_prop($ln);
        if ($p && $p[0] === 'BEGIN' && strtoupper($p[2]) === 'VEVENT') { $cur = []; continue; }
        if ($p && $p[0] === 'END' && strtoupper($p[2]) === 'VEVENT') { if ($cur !== null) $blocks[] = $cur; $cur = null; continue; }
        if ($cur !== null) $cur[] = $ln;
    }
    foreach ($blocks as $block) {
        $e = parse_event($block, $nameToUid);
        if ($e['uid'] === '' || $e['title'] === '' || $e['starts_at'] === '') continue;
        $seen[$e['uid']] = true;
        $etag = (string)($row['etag'] ?? '');
        if (!$full && isset($existing[$e['uid']]) && $existing[$e['uid']]['etag'] === $etag) continue; // unchanged

        $cols = [
            'obj_id' => (int)$row['id'], 'owner_id' => $calOwner[(int)$row['calendarid']] ?? 1,
            'uid' => $e['uid'], 'title' => mb_substr($e['title'], 0, 200),
            'starts_at' => $e['starts_at'], 'ends_at' => $e['ends_at'], 'all_day' => $e['all_day'],
            'location' => mb_substr($e['location'], 0, 200), 'description' => $e['description'],
            'reminder_min' => (int)$e['reminder_min'], 'contact_uids' => implode(',', $e['contact_uids']),
            'etag' => $etag,
            'rrule' => $e['rrule'] !== '' ? $e['rrule'] : null,
            'rrule_until' => ($e['rrule'] !== '' && preg_match('/UNTIL=(\d{8})/', $e['rrule'], $rm))
                ? substr($rm[1], 0, 4) . '-' . substr($rm[1], 4, 2) . '-' . substr($rm[1], 6, 2) . ' 23:59:59' : null,
        ];
        static $hasRrule = null;
        if ($hasRrule === null) {
            try { $hasRrule = (bool)$crm->query("SHOW COLUMNS FROM events_index LIKE 'rrule'")->fetch(); }
            catch (Throwable $ex) { $hasRrule = false; }
        }
        if ($hasRrule) {
            $st = $crm->prepare('INSERT INTO events_index (obj_id,owner_id,uid,title,starts_at,ends_at,all_day,location,description,reminder_min,contact_uids,etag,rrule,rrule_until)
                VALUES (:obj_id,:owner_id,:uid,:title,:starts_at,:ends_at,:all_day,:location,:description,:reminder_min,:contact_uids,:etag,:rrule,:rrule_until)
                ON DUPLICATE KEY UPDATE obj_id=VALUES(obj_id),owner_id=VALUES(owner_id),title=VALUES(title),starts_at=VALUES(starts_at),ends_at=VALUES(ends_at),
                all_day=VALUES(all_day),location=VALUES(location),description=VALUES(description),reminder_min=VALUES(reminder_min),
                contact_uids=VALUES(contact_uids),etag=VALUES(etag),rrule=VALUES(rrule),rrule_until=VALUES(rrule_until)');
        } else {
            unset($cols['rrule'], $cols['rrule_until']);
            $st = $crm->prepare('INSERT INTO events_index (obj_id,owner_id,uid,title,starts_at,ends_at,all_day,location,description,reminder_min,contact_uids,etag)
                VALUES (:obj_id,:owner_id,:uid,:title,:starts_at,:ends_at,:all_day,:location,:description,:reminder_min,:contact_uids,:etag)
                ON DUPLICATE KEY UPDATE obj_id=VALUES(obj_id),owner_id=VALUES(owner_id),title=VALUES(title),starts_at=VALUES(starts_at),ends_at=VALUES(ends_at),
                all_day=VALUES(all_day),location=VALUES(location),description=VALUES(description),reminder_min=VALUES(reminder_min),
                contact_uids=VALUES(contact_uids),etag=VALUES(etag)');
        }
        $st->execute($cols);
        $mid = $crm->prepare('SELECT id FROM events_index WHERE uid=?');
        $mid->execute([$e['uid']]);
        $mirrorId = (int)$mid->fetchColumn();
        rebuild_sync_event_contacts($mirrorId, (int)$cols['owner_id'], $e['contact_uids']);
        if (isset($existing[$e['uid']])) $updated++; else $added++;
        $changed++;
    }
}

// remove mirror rows whose calendar object is gone (deleted on phone)
foreach ($existing as $uid => $r) {
    if (!isset($seen[$uid])) {
        try { $crm->prepare('DELETE FROM event_contacts WHERE event_id=?')->execute([(int)$r['id']]); } catch (Throwable $e) {}
        $crm->prepare('DELETE FROM events_index WHERE uid=?')->execute([$uid]);
        $removed++;
    }
}

$ms = round((microtime(true) - $t0) * 1000);
echo json_encode(['ok' => true, 'changed' => $changed, 'added' => $added, 'updated' => $updated, 'removed' => $removed, 'total' => count($seen), 'duration_ms' => $ms]) . "\n";
