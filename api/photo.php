<?php
declare(strict_types=1);
require __DIR__ . '/config.php';

const PHOTO_DIR = '/var/www/crm-data/photos/';
const PHOTO_MAX_SIDE = 1024;
const PHOTO_MAX_BYTES = 10 * 1024 * 1024;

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

/**
 * Decode any supported image bytes, fix EXIF rotation, downscale and re-encode.
 * Shared by upload / url-paste / generated avatars so every source behaves the same.
 * Returns ['bytes','mime','ext','type'] or null on failure.
 */
function image_normalize(string $raw): ?array {
    if ($raw === '' || strlen($raw) > PHOTO_MAX_BYTES) return null;
    $tmp = tempnam(sys_get_temp_dir(), 'av_');
    if (!$tmp) return null;
    file_put_contents($tmp, $raw);
    $info = @getimagesize($tmp);
    if (!$info) { @unlink($tmp); return null; }
    $srcType = $info[2];
    if (!in_array($srcType, [IMAGETYPE_JPEG, IMAGETYPE_PNG, IMAGETYPE_WEBP, IMAGETYPE_GIF, IMAGETYPE_BMP], true)) {
        @unlink($tmp); return null;
    }
    switch ($srcType) {
        case IMAGETYPE_JPEG: $src = @imagecreatefromjpeg($tmp); break;
        case IMAGETYPE_PNG:  $src = @imagecreatefrompng($tmp); break;
        case IMAGETYPE_WEBP: $src = @imagecreatefromwebp($tmp); break;
        case IMAGETYPE_GIF:  $src = @imagecreatefromgif($tmp); break;
        case IMAGETYPE_BMP:  $src = @imagecreatefrombmp($tmp); break;
        default: $src = false;
    }
    // EXIF orientation (phone photos often rotated)
    if ($src && $srcType === IMAGETYPE_JPEG && function_exists('exif_read_data')) {
        $exif = @exif_read_data($tmp);
        $orient = (int)($exif['Orientation'] ?? 1);
        if (in_array($orient, [3, 6, 8], true)) {
            $deg = [3 => 180, 6 => 270, 8 => 90][$orient];
            $rot = imagerotate($src, $deg, 0);
            if ($rot) { imagedestroy($src); $src = $rot; }
        }
    }
    @unlink($tmp);
    if (!$src) return null;

    $w = imagesx($src); $h = imagesy($src);
    $scale = min(1, PHOTO_MAX_SIDE / max($w, $h));
    if ($scale < 1) {
        $nw = max(1, (int)round($w * $scale)); $nh = max(1, (int)round($h * $scale));
        $dst = imagecreatetruecolor($nw, $nh);
        if (in_array($srcType, [IMAGETYPE_PNG, IMAGETYPE_GIF], true)) {
            imagealphablending($dst, false); imagesavealpha($dst, true);
            $transparent = imagecolorallocatealpha($dst, 0, 0, 0, 127);
            imagefilledrectangle($dst, 0, 0, $nw, $nh, $transparent);
        }
        imagecopyresampled($dst, $src, 0, 0, 0, 0, $nw, $nh, $w, $h);
        imagedestroy($src); $src = $dst;
    }
    // Encode to JPEG (small, universally supported by phones). Use PNG only if source had transparency.
    $keepAlpha = in_array($srcType, [IMAGETYPE_PNG, IMAGETYPE_GIF], true);
    ob_start();
    if ($keepAlpha) imagepng($src, null, 6); else imagejpeg($src, null, 88);
    $bytes = ob_get_clean();
    imagedestroy($src);
    if (!$bytes) return null;
    return [
        'bytes' => $bytes,
        'mime'  => $keepAlpha ? 'image/png' : 'image/jpeg',
        'ext'   => $keepAlpha ? 'png' : 'jpg',
        'type'  => $keepAlpha ? 'PNG' : 'JPEG',
    ];
}

/** Store normalized image into vCard PHOTO + local file, and refresh the mirror. */
function photo_save(string $uid, array $img): array {
    $card = card_by_uid($uid);
    $wroteVcard = false;
    $vcardError = null;
    if ($card) {
        $vraw = str_replace(["\r\n", "\r"], "\n", (string)$card['carddata']);
        $lines = explode("\n", $vraw);
        $out = []; $skipFold = false;
        foreach ($lines as $ln) {
            if (preg_match('/^PHOTO(;[^:]*)?:/i', $ln)) { $skipFold = true; continue; }
            if ($skipFold && (($ln[0] ?? '') === ' ' || ($ln[0] ?? '') === "\t")) continue;
            $skipFold = false;
            $out[] = $ln;
        }
        $photoLine = 'PHOTO;ENCODING=b;TYPE=' . $img['type'] . ':' . base64_encode($img['bytes']);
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
        $bak = db('baikal');
        try {
            $bak->beginTransaction();
            $bak->prepare('UPDATE cards SET carddata=?, etag=?, lastmodified=?, size=? WHERE id=?')
                ->execute([$newRaw, md5($newRaw), time(), strlen($newRaw), $card['id']]);
            $bak->prepare('UPDATE addressbooks SET synctoken=synctoken+1 WHERE id=?')->execute([$card['addressbookid']]);
            $bak->prepare('INSERT INTO addressbookchanges (uri, synctoken, addressbookid, operation) VALUES (?, (SELECT synctoken FROM addressbooks WHERE id=?), ?, 1)')
                ->execute([$card['uri'], $card['addressbookid'], $card['addressbookid']]);
            $bak->commit();
            $wroteVcard = true;
        } catch (Throwable $e) {
            if ($bak->inTransaction()) $bak->rollBack();
            $vcardError = $e->getMessage();
        }
        // Mirror refresh is best-effort: never turn a successful upload into a 500.
        if ($wroteVcard) {
            try { mirror_refresh_card((int)$card['id']); }
            catch (Throwable $e) { $vcardError = ($vcardError ? $vcardError . '; ' : '') . 'mirror: ' . $e->getMessage(); }
        }
    }
    foreach (['jpg', 'png', 'webp'] as $e) @unlink(PHOTO_DIR . $uid . '.' . $e);
    $dest = PHOTO_DIR . $uid . '.' . $img['ext'];
    @file_put_contents($dest, $img['bytes']);
    @chmod($dest, 0644);
    return ['wrote_vcard' => $wroteVcard, 'vcard_error' => $vcardError, 'size' => strlen($img['bytes'])];
}

/** Reject loopback / private / link-local hosts before any outbound request (SSRF guard). */
function host_is_public(string $host): bool {
    $host = strtolower(rtrim($host, '.'));
    if ($host === '' || $host === 'localhost' || str_ends_with($host, '.localhost')
        || str_ends_with($host, '.local') || str_ends_with($host, '.internal')) return false;
    if (filter_var($host, FILTER_VALIDATE_IP)) {
        return (bool)filter_var($host, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE);
    }
    if (!preg_match('/^[a-z0-9.\-]+$/', $host)) return false;
    $ips = [];
    if (function_exists('dns_get_record')) {
        foreach ([DNS_A, DNS_AAAA] as $t) {
            foreach (@dns_get_record($host, $t) ?: [] as $r) $ips[] = $r['ip'] ?? ($r['ipv6'] ?? '');
        }
    }
    if (!$ips) { $ip = @gethostbyname($host); if ($ip !== $host) $ips[] = $ip; }
    if (!$ips) return false;
    foreach ($ips as $ip) {
        if (!filter_var(trim($ip), FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE)) return false;
    }
    return true;
}

/** Download a public image URL with redirects checked hop by hop. Returns ['raw'] or ['error']. */
function fetch_remote_image(string $url): array {
    for ($hop = 0; $hop < 4; $hop++) {
        $p = parse_url($url);
        if (!$p || !in_array(strtolower($p['scheme'] ?? ''), ['http', 'https'], true))
            return ['error' => '只支持 http/https 网址'];
        if (isset($p['user']) || isset($p['pass'])) return ['error' => '网址格式不正确'];
        $host = $p['host'] ?? '';
        if (!host_is_public($host)) return ['error' => '不允许访问内网或非公开地址'];
        $port = $p['port'] ?? (strtolower($p['scheme']) === 'https' ? 443 : 80);
        if (!in_array($port, [80, 443, 8080, 8443], true)) return ['error' => '不支持的端口'];

        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_HEADER => true,
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_CONNECTTIMEOUT => 8,
            CURLOPT_TIMEOUT => 20,
            CURLOPT_PROTOCOLS => CURLPROTO_HTTP | CURLPROTO_HTTPS,
            CURLOPT_REDIR_PROTOCOLS => CURLPROTO_HTTP | CURLPROTO_HTTPS,
            CURLOPT_SSL_VERIFYPEER => true,
            CURLOPT_SSL_VERIFYHOST => 2,
            CURLOPT_USERAGENT => 'Mozilla/5.0 (ZhuCRM avatar fetch)',
            CURLOPT_MAXFILESIZE => PHOTO_MAX_BYTES,
        ]);
        $resp = curl_exec($ch);
        $err = curl_error($ch);
        $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $hdrSize = (int)curl_getinfo($ch, CURLINFO_HEADER_SIZE);
        curl_close($ch);
        if ($resp === false) return ['error' => '下载失败' . ($err ? '：' . $err : '')];
        $head = substr($resp, 0, $hdrSize);
        $body = substr($resp, $hdrSize);
        if (in_array($code, [301, 302, 303, 307, 308], true) && preg_match('/^Location:\s*(\S+)/mi', $head, $lm)) {
            $loc = trim($lm[1]);
            if (str_starts_with($loc, '/')) $loc = $p['scheme'] . '://' . $host . $loc;
            elseif (!preg_match('#^https?://#i', $loc)) $loc = $p['scheme'] . '://' . $host . '/' . ltrim($loc, '/');
            $url = $loc;
            continue;
        }
        if ($code >= 400) return ['error' => '下载失败 (HTTP ' . $code . ')'];
        if (strlen($body) > PHOTO_MAX_BYTES) return ['error' => '图片过大（>10MB）'];
        return ['raw' => $body];
    }
    return ['error' => '跳转次数过多'];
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
    require_user();
    $uid = preg_replace('/[^a-zA-Z0-9\-]/', '', $_GET['uid'] ?? '');
    if (!$uid) json_out(['error' => 'bad uid'], 400);
    $card = card_by_uid($uid);
    $src = null;
    if ($card && photo_from_card((string)$card['carddata'])) $src = 'vcard';
    else foreach (['jpg', 'png', 'webp'] as $ext) if (file_exists(PHOTO_DIR . $uid . '.' . $ext)) { $src = 'file'; break; }
    json_out(['url' => $src ? '/api/photo.php?action=raw&uid=' . $uid . '&v=' . time() : null, 'source' => $src]);
}

// Preview only: download a pasted URL server-side (no browser CORS), return a data URL.
// The UI then runs it through the crop control and uploads the final blob, like any other source.
if (in_array($_GET['action'] ?? '', ['proxy', 'fetch'], true)) {
    require_user();
    $in = json_decode(file_get_contents('php://input'), true) ?: [];
    $url = trim((string)($in['url'] ?? ''));
    if (!$url || !filter_var($url, FILTER_VALIDATE_URL)) json_out(['error' => '网址格式不正确'], 400);
    $remote = fetch_remote_image($url);
    if (isset($remote['error'])) json_out(['error' => $remote['error']], 400);
    $img = image_normalize($remote['raw']);
    if (!$img) json_out(['error' => '该网址返回的不是有效图片'], 400);
    json_out(['ok' => true, 'data' => 'data:' . $img['mime'] . ';base64,' . base64_encode($img['bytes'])]);
}

// POST upload: multipart uid + file. Compresses, stores a file AND writes into vCard PHOTO.
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    require_user();
    $uid = preg_replace('/[^a-zA-Z0-9\-]/', '', $_POST['uid'] ?? '');
    if (!$uid || empty($_FILES['file'])) json_out(['error' => 'uid and file required'], 400);
    $f = $_FILES['file'];
    if ($f['error'] !== UPLOAD_ERR_OK) {
        $why = [1 => '超过服务器 upload_max_filesize', 2 => '超过表单 MAX_FILE_SIZE', 3 => '文件只上传了一部分', 4 => '没有选择文件', 6 => '服务器缺少临时目录', 7 => '服务器写入失败', 8 => '被扩展中断'];
        json_out(['error' => '上传失败：' . ($why[$f['error']] ?? ('错误码 ' . $f['error']))], 400);
    }
    if (($f['size'] ?? 0) > PHOTO_MAX_BYTES) json_out(['error' => '图片过大（>10MB）'], 400);
    $raw = @file_get_contents($f['tmp_name']);
    $img = $raw === false ? null : image_normalize($raw);
    if (!$img) json_out(['error' => '不是有效的图片，或解码失败（请转 JPG/PNG）'], 400);

    $saved = photo_save($uid, $img);
    json_out([
        'ok' => true,
        'url' => '/api/photo.php?action=raw&uid=' . $uid . '&v=' . time(),
        'wrote_vcard' => $saved['wrote_vcard'],
        'vcard_error' => $saved['vcard_error'],
        'size' => $saved['size'],
        'note' => $saved['wrote_vcard'] ? '头像已写入通讯录，手机同步后可见' : '已保存头像（未找到通讯录卡片）',
    ]);
}

json_out(['error' => 'unknown'], 400);
