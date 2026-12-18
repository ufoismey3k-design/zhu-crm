<?php
declare(strict_types=1);
require __DIR__ . '/config.php';

const PHOTO_DIR = '/var/www/crm-data/photos/';
const PHOTO_MAX_SIDE = 1024;

if (!is_dir(PHOTO_DIR)) @mkdir(PHOTO_DIR, 0775, true);

/** Read the first PHOTO property from a card's raw vCard text. */
function photo_from_card(string $raw): ?array {
    $raw = str_replace(["\r\n", "\r"], "\n", $raw);
    $lines = explode("\n", $raw);
    // unfold
    $u = [];
    foreach ($lines as $ln) {
        if (($ln[0] ?? '') === ' ' || ($ln[0] ?? '') === "\t") {
            if ($u) $u[count($u) - 1] .= substr($ln, 1);
        } else { $u[] = $ln; }
    }
    foreach ($u as $ln) {
        if (!preg_match('/^PHOTO(;[^:]*)?:(.*)$/i', $ln, $mm)) continue;
        $params = strtoupper($mm[1]);
        $val = trim($mm[2]);
        $mime = 'image/jpeg';
        if (preg_match('/TYPE=([A-Z0-9\/-]+)/', $params, $tm)) {
            $t = strtolower($tm[1]);
            $map = ['jpeg'=>'image/jpeg','jpg'=>'image/jpeg','png'=>'image/png','gif'=>'image/gif','webp'=>'image/webp'];
            if (isset($map[$t])) $mime = $map[$t];
            elseif (str_starts_with($t, 'image/')) $mime = $t;
        }
        // data URI form (vCard 4 / some servers)
        if (preg_match('/^data:(image\/[\w.+-]+);base64,(.*)$/i', $val, $dm)) {
            return ['mime' => $dm[1], 'data' => base64_decode(preg_replace('/\s+/', '', $dm[2]), true) ?: null];
        }
        // strip whitespace then base64 (ENCODING=b)
        $b64 = preg_replace('/\s+/', '', $val);
        $data = base64_decode($b64, true);
        if ($data !== false && $data !== '') return ['mime' => $mime, 'data' => $data];
    }
    return null;
}

/** Find a Baikal card by vCard UID — resolve card_id via the mirror table, then fetch exactly one row. */
function card_by_uid(string $uid): ?array {
    // ownership: current user must own this contact
    $me = current_user();
    $os = db()->prepare('SELECT card_id FROM contacts_index WHERE uid=? AND owner_id=?');
    $os->execute([$uid, $me ? (int)$me['id'] : -1]);
    if (!$os->fetchColumn()) return null;
    $st = db()->prepare('SELECT card_id FROM contacts_index WHERE uid=?');
    $st->execute([$uid]);
    $cid = $st->fetchColumn();
    if (!$cid) return null;
    $bs = db('baikal')->prepare('SELECT id, uri, addressbookid, carddata FROM cards WHERE id=?');
    $bs->execute([(int)$cid]);
    return $bs->fetch() ?: null;
}

/** Emit raw image bytes with the right content type. */
function emit_image(?array $photo, string $uid): void {
    if ($photo && !empty($photo['data'])) {
        header('Content-Type: ' . $photo['mime']);
        header('Cache-Control: public, max-age=86400');
        echo $photo['data'];
        exit;
    }
    foreach (['jpg', 'png', 'webp'] as $ext) {
        $f = PHOTO_DIR . preg_replace('/[^a-zA-Z0-9\-]/', '', $uid) . '.' . $ext;
        if (file_exists($f)) {
            $types = ['jpg' => 'image/jpeg', 'png' => 'image/png', 'webp' => 'image/webp'];
            header('Content-Type: ' . $types[$ext]);
            header('Cache-Control: public, max-age=86400');
            readfile($f);
            exit;
        }
    }
    http_response_code(404);
    exit;
}

// raw image needs no login (<img> tags can't carry custom auth headers; uid is an unguessable UUID)
if (($_GET['action'] ?? '') === 'raw') {
    $uid = preg_replace('/[^a-zA-Z0-9\-]/', '', $_GET['uid'] ?? '');
    if (!$uid) { http_response_code(400); exit; }
    $card = card_by_uid($uid);
    emit_image($card ? photo_from_card((string)$card['carddata']) : null, $uid);
}

header('Content-Type: application/json; charset=utf-8');

// GET photo info (for the UI to know if a photo exists / its source)
if (($_GET['action'] ?? '') === 'get') {
    $uid = preg_replace('/[^a-zA-Z0-9\-]/', '', $_GET['uid'] ?? '');
    if (!$uid) json_out(['error' => 'bad uid'], 400);
    $card = card_by_uid($uid);
    $src = null;
    if ($card && photo_from_card((string)$card['carddata'])) $src = 'vcard';
    else foreach (['jpg', 'png', 'webp'] as $ext) if (file_exists(PHOTO_DIR . $uid . '.' . $ext)) { $src = 'file'; break; }
    json_out(['url' => $src ? '/api/photo.php?action=raw&uid=' . $uid . '&v=' . time() : null, 'source' => $src]);
}

// Server-side fetch from a URL: download image, compress, write vCard PHOTO (avoids browser CORS)
if (($_GET['action'] ?? '') === 'fetch') {
    $u = require_user();
    $in = json_decode(file_get_contents('php://input'), true) ?: [];
    $uid = preg_replace('/[^a-zA-Z0-9\-]/', '', $in['uid'] ?? '');
    $url = trim((string)($in['url'] ?? ''));
    if (!$uid || !$url) json_out(['error' => 'uid and url required'], 400);
    if (!preg_match('#^https?://#i', $url)) json_out(['error' => '只支持 http/https 网址'], 400);
    if (!filter_var($url, FILTER_VALIDATE_URL)) json_out(['error' => '网址格式不正确'], 400);

    // download with size cap (10 MB)
    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_FOLLOWLOCATION => true,
        CURLOPT_MAXREDIRS => 3,
        CURLOPT_CONNECTTIMEOUT => 8,
        CURLOPT_TIMEOUT => 20,
        CURLOPT_SSL_VERIFYPEER => false,
        CURLOPT_USERAGENT => 'Mozilla/5.0 (ZhuCRM avatar fetch)',
        CURLOPT_MAXFILESIZE => 10 * 1024 * 1024,
    ]);
    $raw = curl_exec($ch);
    $err = curl_error($ch);
    $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    if ($raw === false || $code >= 400) json_out(['error' => '下载失败' . ($err ? '：' . $err : ' (HTTP ' . $code . ')')], 400);
    if (strlen($raw) > 10 * 1024 * 1024) json_out(['error' => '图片过大（>10MB）'], 400);

    $tmp = tempnam(sys_get_temp_dir(), 'av_');
    file_put_contents($tmp, $raw);
    $info = @getimagesize($tmp);
    if (!$info) { @unlink($tmp); json_out(['error' => '该网址返回的不是图片'], 400); }
    $srcType = $info[2];
    if (!in_array($srcType, [IMAGETYPE_JPEG, IMAGETYPE_PNG, IMAGETYPE_WEBP, IMAGETYPE_GIF, IMAGETYPE_BMP], true)) {
        @unlink($tmp); json_out(['error' => '不支持的图片格式（请转 JPG/PNG）'], 400);
    }
    switch ($srcType) {
        case IMAGETYPE_JPEG: $src = @imagecreatefromjpeg($tmp); break;
        case IMAGETYPE_PNG:  $src = @imagecreatefrompng($tmp); break;
        case IMAGETYPE_WEBP: $src = @imagecreatefromwebp($tmp); break;
        case IMAGETYPE_GIF:  $src = @imagecreatefromgif($tmp); break;
        case IMAGETYPE_BMP:  $src = @imagecreatefrombmp($tmp); break;
        default: $src = false;
    }
    @unlink($tmp);
    if (!$src) json_out(['error' => '图片解码失败'], 400);

    // EXIF orientation
    // (re-read exif from raw bytes for JPEG)
    if ($srcType === IMAGETYPE_JPEG && function_exists('exif_read_data')) {
        $tmp2 = tempnam(sys_get_temp_dir(), 'av_'); file_put_contents($tmp2, $raw);
        $exif = @exif_read_data($tmp2); @unlink($tmp2);
        $orient = (int)($exif['Orientation'] ?? 1);
        if (in_array($orient, [3, 6, 8], true)) {
            $deg = [3 => 180, 6 => 270, 8 => 90][$orient];
            $rot = imagerotate($src, $deg, 0);
            if ($rot) { imagedestroy($src); $src = $rot; }
        }
    }

    $w = imagesx($src); $h = imagesy($src);
    $scale = min(1, PHOTO_MAX_SIDE / max($w, $h));
    if ($scale < 1) {
        $nw = max(1, (int)round($w * $scale)); $nh = max(1, (int)round($h * $scale));
        $dst = imagecreatetruecolor($nw, $nh);
        imagecopyresampled($dst, $src, 0, 0, 0, 0, $nw, $nh, $w, $h);
        imagedestroy($src); $src = $dst;
    }
    ob_start(); imagejpeg($src, null, 88); $bytes = ob_get_clean(); imagedestroy($src);
    if (!$bytes) json_out(['error' => '图片编码失败'], 500);

    // write vCard PHOTO + mirror refresh
    $wroteVcard = false;
    $card = card_by_uid($uid);
    if ($card) {
        $b64 = base64_encode($bytes);
        $vraw = str_replace(["\r\n", "\r"], "\n", (string)$card['carddata']);
        $lines = explode("\n", $vraw);
        $out = []; $skipFold = false;
        foreach ($lines as $ln) {
            if (preg_match('/^PHOTO(;[^:]*)?:/i', $ln)) { $skipFold = true; continue; }
            if ($skipFold && (($ln[0] ?? '') === ' ' || ($ln[0] ?? '') === "\t")) continue;
            $skipFold = false;
            $out[] = $ln;
        }
        $photoLine = 'PHOTO;ENCODING=b;TYPE=JPEG:' . $b64;
        $final = [];
        foreach ($out as $ln) {
            if (strtoupper(trim($ln)) === 'END:VCARD') {
                $final[] = substr($photoLine, 0, 74);
                $rest = substr($photoLine, 74);
                while ($rest !== '') { $final[] = ' ' . substr($rest, 0, 74); $rest = substr($rest, 74); }
            }
            $final[] = $ln;
        }
        $newRaw = implode("\r\n", array_values(array_filter($final, fn($x) => $x !== ''))) . "\r\n";
        $etag = md5($newRaw);
        $bak = db('baikal');
        $bak->beginTransaction();
        try {
            $bak->prepare('UPDATE cards SET carddata=?, etag=?, lastmodified=?, size=? WHERE id=?')
                ->execute([$newRaw, $etag, time(), strlen($newRaw), $card['id']]);
            $bak->prepare('UPDATE addressbooks SET synctoken=synctoken+1 WHERE id=?')->execute([$card['addressbookid']]);
            $bak->prepare('INSERT INTO addressbookchanges (uri, synctoken, addressbookid, operation) VALUES (?, (SELECT synctoken FROM addressbooks WHERE id=?), ?, 1)')
                ->execute([$card['uri'], $card['addressbookid'], $card['addressbookid']]);
            $bak->commit();
            $wroteVcard = true;
            mirror_refresh_card((int)$card['id']);
        } catch (Throwable $e) { $bak->rollBack(); }
    }
    foreach (['jpg', 'png', 'webp'] as $e) @unlink(PHOTO_DIR . $uid . '.' . $e);
    $dest = PHOTO_DIR . $uid . '.jpg';
    @file_put_contents($dest, $bytes); @chmod($dest, 0644);

    json_out([
        'ok' => true,
        'url' => '/api/photo.php?action=raw&uid=' . $uid . '&v=' . time(),
        'wrote_vcard' => $wroteVcard,
        'note' => $wroteVcard ? '头像已从网址更新，手机同步后可见' : '已保存头像',
    ]);
}

// POST upload: multipart uid + file. Compresses, stores a file AND writes into vCard PHOTO so the phone syncs it.
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    $u = require_user();
    $uid = preg_replace('/[^a-zA-Z0-9\-]/', '', $_POST['uid'] ?? '');
    if (!$uid || empty($_FILES['file'])) json_out(['error' => 'uid and file required'], 400);
    $f = $_FILES['file'];
    if ($f['error'] !== UPLOAD_ERR_OK) json_out(['error' => 'upload error ' . $f['error']], 400);

    $info = @getimagesize($f['tmp_name']);
    if (!$info) json_out(['error' => '不是有效的图片'], 400);
    $srcType = $info[2];
    if (!in_array($srcType, [IMAGETYPE_JPEG, IMAGETYPE_PNG, IMAGETYPE_WEBP, IMAGETYPE_GIF, IMAGETYPE_BMP], true))
        json_out(['error' => '不支持的图片格式（请转 JPG/PNG）'], 400);

    // Load into GD
    switch ($srcType) {
        case IMAGETYPE_JPEG: $src = @imagecreatefromjpeg($f['tmp_name']); break;
        case IMAGETYPE_PNG:  $src = @imagecreatefrompng($f['tmp_name']); break;
        case IMAGETYPE_WEBP: $src = @imagecreatefromwebp($f['tmp_name']); break;
        case IMAGETYPE_GIF:  $src = @imagecreatefromgif($f['tmp_name']); break;
        case IMAGETYPE_BMP:  $src = @imagecreatefrombmp($f['tmp_name']); break;
        default: $src = false;
    }
    if (!$src) json_out(['error' => '图片解码失败'], 400);

    // EXIF orientation (phone photos often rotated)
    if (function_exists('exif_read_data') && $srcType === IMAGETYPE_JPEG) {
        $exif = @exif_read_data($f['tmp_name']);
        $orient = (int)($exif['Orientation'] ?? 1);
        if (in_array($orient, [3, 6, 8], true)) {
            $deg = [3 => 180, 6 => 270, 8 => 90][$orient];
            $rot = imagerotate($src, $deg, 0);
            if ($rot) { imagedestroy($src); $src = $rot; }
        }
    }

    $w = imagesx($src); $h = imagesy($src);
    $scale = min(1, PHOTO_MAX_SIDE / max($w, $h));
    if ($scale < 1) {
        $nw = max(1, (int)round($w * $scale)); $nh = max(1, (int)round($h * $scale));
        $dst = imagecreatetruecolor($nw, $nh);
        // preserve transparency for PNG/GIF
        if (in_array($srcType, [IMAGETYPE_PNG, IMAGETYPE_GIF], true)) {
            imagealphablending($dst, false); imagesavealpha($dst, true);
            $transparent = imagecolorallocatealpha($dst, 0, 0, 0, 127);
            imagefilledrectangle($dst, 0, 0, $nw, $nh, $transparent);
        }
        imagecopyresampled($dst, $src, 0, 0, 0, 0, $nw, $nh, $w, $h);
        imagedestroy($src); $src = $dst;
    }

    // Encode to JPEG (small, universally supported by phones). Use PNG only if source had transparency.
    ob_start();
    $keepAlpha = in_array($srcType, [IMAGETYPE_PNG, IMAGETYPE_GIF], true);
    if ($keepAlpha) imagepng($src, null, 6); else imagejpeg($src, null, 88);
    $bytes = ob_get_clean();
    imagedestroy($src);
    if (!$bytes) json_out(['error' => '图片编码失败'], 500);
    $mime = $keepAlpha ? 'image/png' : 'image/jpeg';
    $ext  = $keepAlpha ? 'png' : 'jpg';
    $b64  = base64_encode($bytes);

    // Write vCard PHOTO (authoritative source, syncs to phone)
    $card = card_by_uid($uid);
    $wroteVcard = false;
    if ($card) {
        $raw = str_replace(["\r\n", "\r"], "\n", (string)$card['carddata']);
        $lines = explode("\n", $raw);
        $out = []; $skipFold = false;
        foreach ($lines as $ln) {
            if (preg_match('/^PHOTO(;[^:]*)?:/i', $ln)) { $skipFold = true; continue; }
            if ($skipFold && (($ln[0] ?? '') === ' ' || ($ln[0] ?? '') === "\t")) continue;
            $skipFold = false;
            $out[] = $ln;
        }
        $photoLine = 'PHOTO;ENCODING=b;TYPE=' . ($keepAlpha ? 'PNG' : 'JPEG') . ':' . $b64;
        $final = [];
        foreach ($out as $ln) {
            if (strtoupper(trim($ln)) === 'END:VCARD') {
                // fold line at 75 chars per vCard spec (some servers are strict)
                $final[] = substr($photoLine, 0, 74);
                $rest = substr($photoLine, 74);
                while ($rest !== '') { $final[] = ' ' . substr($rest, 0, 74); $rest = substr($rest, 74); }
            }
            $final[] = $ln;
        }
        $newRaw = implode("\r\n", array_values(array_filter($final, fn($x) => $x !== ''))) . "\r\n";
        $etag = md5($newRaw);
        $bak = db('baikal');
        $bak->beginTransaction();
        try {
            $bak->prepare('UPDATE cards SET carddata=?, etag=?, lastmodified=?, size=? WHERE id=?')
                ->execute([$newRaw, $etag, time(), strlen($newRaw), $card['id']]);
            $bak->prepare('UPDATE addressbooks SET synctoken=synctoken+1 WHERE id=?')->execute([$card['addressbookid']]);
            $bak->prepare('INSERT INTO addressbookchanges (uri, synctoken, addressbookid, operation) VALUES (?, (SELECT synctoken FROM addressbooks WHERE id=?), ?, 1)')
                ->execute([$card['uri'], $card['addressbookid'], $card['addressbookid']]);
            $bak->commit();
            $wroteVcard = true;
            mirror_refresh_card((int)$card['id']);
        } catch (Throwable $e) {
            $bak->rollBack();
        }
    }

    // Also keep an independent file (fast fallback + non-vCard uses)
    foreach (['jpg', 'png', 'webp'] as $e) @unlink(PHOTO_DIR . $uid . '.' . $e);
    $dest = PHOTO_DIR . $uid . '.' . $ext;
    @file_put_contents($dest, $bytes);
    @chmod($dest, 0644);

    json_out([
        'ok' => true,
        'url' => '/api/photo.php?action=raw&uid=' . $uid . '&v=' . time(),
        'wrote_vcard' => $wroteVcard,
        'size' => strlen($bytes),
        'note' => $wroteVcard ? '头像已写入通讯录，手机同步后可见' : '已保存头像（未找到通讯录卡片）',
    ]);
}

json_out(['error' => 'unknown'], 400);
