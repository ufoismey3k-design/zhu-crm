<?php
declare(strict_types=1);
require __DIR__ . '/config.php';
header('Content-Type: application/json; charset=utf-8');
$action = $_GET['action'] ?? '';

if ($action === 'login' && $_SERVER['REQUEST_METHOD'] === 'POST') {
    $in = json_decode(file_get_contents('php://input'), true) ?: $_POST;
    $username = trim((string)($in['username'] ?? ''));
    $password = (string)($in['password'] ?? '');
    $st = db()->prepare('SELECT * FROM users WHERE username = ?');
    $st->execute([$username]);
    $user = $st->fetch();
    if (!$user || !password_verify($password, $user['password_hash'])) {
        json_out(['error' => '账号或密码不对'], 401);
    }
    start_session();
    session_regenerate_id(true);
    $_SESSION['uid'] = (int)$user['id'];
    json_out(['ok' => true, 'user' => ['id' => (int)$user['id'], 'username' => $user['username'], 'displayname' => $user['displayname'], 'role' => $user['role']]]);
}

if ($action === 'logout') {
    start_session();
    $_SESSION = [];
    session_destroy();
    json_out(['ok' => true]);
}

if ($action === 'me') {
    $u = current_user();
    json_out($u ?: ['error' => 'unauthorized'], $u ? 200 : 401);
}

// Change password: verify old password, then update BOTH CRM login password
// and Baikal DAV digest (md5 user:realm:pass) so web + DAVx5 stay in sync.
if ($action === 'password' && $_SERVER['REQUEST_METHOD'] === 'POST') {
    $u = require_user();
    $in = json_decode(file_get_contents('php://input'), true) ?: $_POST;
    $old = (string)($in['old_password'] ?? '');
    $new = (string)($in['new_password'] ?? '');
    if ($old === '' || $new === '') json_out(['error' => '请填写原密码和新密码'], 400);
    if (mb_strlen($new) < 6) json_out(['error' => '新密码至少 6 位'], 400);

    $st = db()->prepare('SELECT id, username, password_hash FROM users WHERE id=?');
    $st->execute([(int)$u['id']]);
    $row = $st->fetch();
    if (!$row || !password_verify($old, $row['password_hash'])) {
        json_out(['error' => '原密码不正确'], 403);
    }
    if (password_verify($new, $row['password_hash'])) {
        json_out(['error' => '新密码不能和原密码相同'], 400);
    }

    // 1) update CRM password (bcrypt)
    $hash = password_hash($new, PASSWORD_DEFAULT);
    db()->prepare('UPDATE users SET password_hash=? WHERE id=?')->execute([$hash, (int)$u['id']]);

    // 2) keep Baikal DAV digest in sync (md5(username:BaikalDAV:password))
    $realm = 'BaikalDAV';
    $digesta1 = md5($row['username'] . ':' . $realm . ':' . $new);
    db('baikal')->prepare('UPDATE users SET digesta1=? WHERE username=?')
        ->execute([$digesta1, $row['username']]);

    json_out(['ok' => true, 'message' => '密码已修改，网页和手机同步密码已一并更新']);
}

json_out(['error' => 'unknown action'], 400);
