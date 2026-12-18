<?php
declare(strict_types=1);
// zhu CRM config — credentials come from environment variables (never commit real passwords)
// Set these in your web server env / .htaccess / php-fpm pool config before deployment.
define('CRM_DB_HOST', getenv('CRM_DB_HOST') ?: '127.0.0.1');
define('CRM_DB_NAME', getenv('CRM_DB_NAME') ?: 'zhu_crm');
define('CRM_DB_USER', getenv('CRM_DB_USER') ?: 'crmuser');
define('CRM_DB_PASS', getenv('CRM_DB_PASS') ?: 'CHANGE_ME_CRM_DB_PASSWORD');

// Baikal DB (read contacts, write CATEGORIES back to vCard)
define('BAIKAL_DB_NAME', getenv('BAIKAL_DB_NAME') ?: 'baikal');
define('BAIKAL_DB_USER', getenv('BAIKAL_DB_USER') ?: 'baikaluser');
define('BAIKAL_DB_PASS', getenv('BAIKAL_DB_PASS') ?: 'CHANGE_ME_BAIKAL_DB_PASSWORD');

define('CRM_SESSION', getenv('CRM_SESSION') ?: 'crmsession');
// email domain used when auto-creating DAV principals for new users
define('DAV_EMAIL_DOMAIN', getenv('DAV_EMAIL_DOMAIN') ?: 'zhu.gd');

// All helper functions live in functions.php — edit that file freely.
// This file holds only server credentials and should never be touched.
require_once __DIR__ . '/functions.php';

