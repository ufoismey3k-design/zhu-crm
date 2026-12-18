<?php
declare(strict_types=1);
require __DIR__ . '/config.php';

const FILE_DIR = '/var/www/crm-data/files/';
if (!is_dir(FILE_DIR)) @mkdir(FILE_DIR, 0775, true);

$action = $_GET['action'] ?? '';
$u = require_user();
function owns_uid(string $uid, int $ownerId): bool {
    $st = db()->prepare('SELECT 1 FROM contacts_index WHERE uid=? AND owner_id=?');
    $st->execute([$uid, $ownerId]);
    return (bool)$st->fetchColumn();
}

// GET list for a contact
if ($action === 'list') {
    $uid = preg_replace('/[^a-zA-Z0-9\-]/', '', $_GET['uid'] ?? '');
    if (!$uid) json_out(['error' => 'bad uid'], 400);
    if (!owns_uid($uid, (int)$u['id'])) json_out(['items' => []]);
    $st = db()->prepare('SELECT a.id, a.orig_name, a.mime, a.size, a.kind, a.note, a.created_at, u.displayname AS uploader
                         FROM attachments a LEFT JOIN users u ON u.id=a.uploaded_by
                         WHERE a.uid=? ORDER BY a.created_at DESC');
    $st->execute([$uid]);
    json_out(['items' => $st->fetchAll()]);
}

// GET download (auth required; stream file with original name)
if ($action === 'download') {
    $id = (int)($_GET['id'] ?? 0);
    $st = db()->prepare('SELECT * FROM attachments WHERE id=?');
    $st->execute([$id]);
    $r = $st->fetch();
    if (!$r || !owns_uid((string)$r['uid'], (int)$u['id'])) { http_response_code(404); exit; }
    $f = FILE_DIR . $r['stored_name'];
    if (!file_exists($f)) { http_response_code(404); exit; }
    $mime = $r['mime'] ?: 'application/octet-stream';
    header('Content-Type: ' . $mime);
    header('Content-Disposition: inline; filename*=UTF-8\'\'' . rawurlencode($r['orig_name']));
    header('Content-Length: ' . filesize($f));
    readfile($f);
    exit;
}

// POST upload: multipart uid + file + kind + note
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    $uid = preg_replace('/[^a-zA-Z0-9\-]/', '', $_POST['uid'] ?? '');
    if (!$uid || empty($_FILES['file'])) json_out(['error' => 'uid and file required'], 400);
    if (!owns_uid($uid, (int)$u['id'])) json_out(['error' => 'not found'], 404);
    $f = $_FILES['file'];
    if ($f['error'] !== UPLOAD_ERR_OK) json_out(['error' => 'upload error ' . $f['error']], 400);
    if ($f['size'] > 20 * 1024 * 1024) json_out(['error' => '文件不能超过 20MB'], 400);
    $orig = basename($f['name']);
    $ext = strtolower(pathinfo($orig, PATHINFO_EXTENSION));
    // allow common docs/images; block executables
    $blocked = ['php','phtml','exe','sh','bat','cmd','js','vbs','jsp','asp'];
    if (in_array($ext, $blocked, true)) json_out(['error' => '不允许上传该类型文件'], 400);
    $kind = trim((string)($_POST['kind'] ?? '其他'));
    $allowedKinds = ['合同','报销单','保证书','图片','证件','其他'];
    if (!in_array($kind, $allowedKinds, true)) $kind = '其他';
    $note = mb_substr(trim((string)($_POST['note'] ?? '')), 0, 255);

    $stored = $uid . '_' . bin2hex(random_bytes(6)) . ($ext ? '.' . $ext : '');
    if (!move_uploaded_file($f['tmp_name'], FILE_DIR . $stored)) json_out(['error' => '保存失败'], 500);
    @chmod(FILE_DIR . $stored, 0644);
    $mime = function_exists('mime_content_type') ? (string)mime_content_type(FILE_DIR . $stored) : '';
    $st = db()->prepare('INSERT INTO attachments (uid, orig_name, stored_name, mime, size, kind, note, uploaded_by) VALUES (?,?,?,?,?,?,?,?)');
    $st->execute([$uid, $orig, $stored, $mime, $f['size'], $kind, $note, $u['id']]);
    json_out(['ok' => true, 'id' => db()->lastInsertId()]);
}

// DELETE
if ($_SERVER['REQUEST_METHOD'] === 'DELETE') {
    $in = json_decode(file_get_contents('php://input'), true) ?: $_POST;
    $id = (int)($in['id'] ?? $_GET['id'] ?? 0);
    $st = db()->prepare('SELECT * FROM attachments WHERE id=?');
    $st->execute([$id]);
    $r = $st->fetch();
    if (!$r || !owns_uid((string)$r['uid'], (int)$u['id'])) json_out(['ok' => true]);
    @unlink(FILE_DIR . $r['stored_name']);
    db()->prepare('DELETE FROM attachments WHERE id=?')->execute([$id]);
    json_out(['ok' => true]);
}

json_out(['error' => 'unknown action'], 400);
