<?php
declare(strict_types=1);
/**
 * Shared vCard builder for creating new contacts.
 * Mirrors the field handling in save.php so new cards look identical to edited ones.
 * Requires config.php to be loaded first.
 */

if (!function_exists('vbuild_esc')) {
function vbuild_esc(string $s): string {
    return str_replace(['\\', "\n", "\r", ',', ';'], ['\\\\', '\\n', '', '\\,', '\\;'], $s);
}
function vbuild_line(array &$out, string $key, string $params, string $value): void {
    if ($value === '') return;
    $out[] = $key . $params . ':' . vbuild_esc($value);
}
function vbuild_type(string $t): string {
    return strtoupper(preg_replace('/[^A-Za-z0-9-]/', '', $t) ?: 'OTHER');
}

/** Build a vCard 3.0 string from the same payload shape save.php uses. */
function build_vcard(array $in, string $uid = ''): string {
    $out = ['BEGIN:VCARD', 'VERSION:3.0'];
    $out[] = 'UID:' . ($uid !== '' ? $uid : strtolower(bin2hex(random_bytes(16))));

    $fn = (string)($in['fn'] ?? '');
    $lastName = (string)($in['lastName'] ?? '');
    $firstName = (string)($in['firstName'] ?? '');
    if ($fn === '' && ($lastName !== '' || $firstName !== '')) $fn = trim($firstName . ' ' . $lastName);
    if ($fn !== '') vbuild_line($out, 'FN', '', $fn);
    if ($lastName !== '' || $firstName !== '') {
        $out[] = 'N:' . implode(';', array_map('vbuild_esc', [$lastName, $firstName, '', '', '']));
    }

    $phoneticLast = (string)($in['phoneticLast'] ?? '');
    $phoneticFirst = (string)($in['phoneticFirst'] ?? '');
    if ($phoneticLast !== '') vbuild_line($out, 'X-PHONETIC-LAST-NAME', '', $phoneticLast);
    if ($phoneticFirst !== '') vbuild_line($out, 'X-PHONETIC-FIRST-NAME', '', $phoneticFirst);
    vbuild_line($out, 'NICKNAME', '', (string)($in['nickname'] ?? ''));

    foreach (($in['phones'] ?? []) as $p) {
        $num = trim((string)($p['number'] ?? ''));
        if ($num === '') continue;
        $params = ';TYPE=' . vbuild_type((string)($p['type'] ?? 'CELL'));
        if (!empty($p['pref'])) $params .= ';PREF=1';
        vbuild_line($out, 'TEL', $params, $num);
    }
    foreach (($in['emails'] ?? []) as $e) {
        $addr = trim((string)($e['address'] ?? ''));
        if ($addr === '') continue;
        vbuild_line($out, 'EMAIL', ';TYPE=' . vbuild_type((string)($e['type'] ?? 'INTERNET')), $addr);
    }
    foreach (($in['ims'] ?? []) as $im) {
        $val = trim((string)($im['value'] ?? ''));
        if ($val === '') continue;
        vbuild_line($out, 'IMPP', ';TYPE=' . vbuild_type((string)($im['type'] ?? 'QQ')), $val);
    }
    vbuild_line($out, 'ORG', '', (string)($in['org'] ?? ''));
    vbuild_line($out, 'TITLE', '', (string)($in['title'] ?? ''));
    foreach (($in['addresses'] ?? []) as $a) {
        $parts = [
            (string)($a['poBox'] ?? ''), (string)($a['ext'] ?? ''), (string)($a['street'] ?? ''),
            (string)($a['city'] ?? ''), (string)($a['region'] ?? ''), (string)($a['postal'] ?? ''), (string)($a['country'] ?? ''),
        ];
        if (implode('', $parts) === '') continue;
        $out[] = 'ADR;TYPE=' . vbuild_type((string)($a['type'] ?? 'HOME')) . ':' . implode(';', array_map('vbuild_esc', $parts));
    }
    vbuild_line($out, 'BDAY', '', (string)($in['bday'] ?? ''));
    foreach (($in['related'] ?? []) as $r) {
        $name = trim((string)($r['name'] ?? ''));
        if ($name === '') continue;
        vbuild_line($out, 'RELATED', ';TYPE=' . vbuild_type((string)($r['type'] ?? 'RELATED')), $name);
    }
    vbuild_line($out, 'URL', '', (string)($in['url'] ?? ''));
    vbuild_line($out, 'NOTE', '', (string)($in['note'] ?? ''));

    $cats = $in['categories'] ?? null;
    if (is_array($cats)) {
        $cats = array_values(array_unique(array_filter(array_map('strval', $cats), fn($x) => trim($x) !== '')));
        if ($cats) $out[] = 'CATEGORIES:' . implode(',', array_map('vbuild_esc', $cats));
    }

    $out[] = 'END:VCARD';
    return implode("\r\n", $out) . "\r\n";
}
}
