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
json_out(['error' => 'unknown action'], 400);
