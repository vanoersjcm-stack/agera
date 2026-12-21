<?php
// Test webmail on the internal demo mail server (GreenMail, self-signed certificate, any password accepted).
$config['product_name'] = 'Agera test mail';
$config['imap_conn_options'] = ['ssl' => ['verify_peer' => false, 'verify_peer_name' => false, 'allow_self_signed' => true]];
$config['smtp_conn_options'] = ['ssl' => ['verify_peer' => false, 'verify_peer_name' => false, 'allow_self_signed' => true]];
$config['smtp_user'] = '%u';
$config['smtp_pass'] = '%p';
$config['login_autocomplete'] = 2;
$config['support_url'] = '';
$config['skin_logo'] = null;
