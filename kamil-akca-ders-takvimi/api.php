<?php
/* =====================================================================
 *  DERS TAKVİMİ — tek dosyalık sunucu (veriler data/takvim.json.php içinde)
 *  Kurulum: Klasörü PHP destekli herhangi bir sunucuya kopyalayın,
 *  öğretmen şifresini config.php'ye yazın (git'te değil, sunucuya elle yüklenir).
 * ===================================================================== */

$CFG = [
    'admin_password'     => '',                  // config.php'den gelir; boşsa panel girişi kapalı
    'site_title'         => 'Kamil Akça · Ders Takvimi',
    'teacher_name'       => 'Kamil Akça',        // Öğrenci sayfasında görünür
    'timezone'           => 'Europe/Istanbul',

    'start_hour'         => 9,                   // İlk dersin başlangıç saati
    'end_hour'           => 23,                  // Son dersin başlangıç saati
    'lesson_minutes'     => 50,                  // Ders süresi (dakika)

    // true : tüm saatler açık başlar, öğretmen dolu olanları kapatır
    // false: tüm saatler kapalı başlar, öğretmen müsait olduklarını açar
    'default_open'       => true,

    'weeks_ahead'        => 8,                   // Öğrenciler kaç hafta ilerisini görebilir
    'min_notice_minutes' => 60,                  // Dersten en az kaç dk önce kayıt yapılabilir
    'cancel_min_hours'   => 3,                   // Öğrenci en geç kaç saat önce iptal edebilir
    'max_bookings_per_ip_per_day' => 6,
    'max_upcoming_per_student'    => 20,          // Tekrarlayan dersler dahil
    'max_repeat_weeks_admin'      => 52,          // Öğretmen en fazla kaç hafta tekrarlatabilir
];

// Gizli ayarlar (öğretmen şifresi): config.php, repoda değil
if (is_file(__DIR__ . '/config.php')) {
    $local = require __DIR__ . '/config.php';
    if (is_array($local)) $CFG = array_merge($CFG, $local);
}

/* ---------------------------------------------------------------- */

date_default_timezone_set($CFG['timezone']);
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

const GUNLER = [1 => 'Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi', 'Pazar'];
const KISA   = [1 => 'Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt', 'Paz'];
const AYLAR  = [1 => 'Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];
const DATA_FILE = __DIR__ . '/data/takvim.json.php';   // .php uzantısı: tarayıcıdan okunamaz
const GUARD = "<?php exit; ?>\n";

class UserError extends Exception {}

function cfg($k) { global $CFG; return $CFG[$k]; }
function ok($d = []) { echo json_encode(['ok' => true] + $d, JSON_UNESCAPED_UNICODE); exit; }
function fail($msg, $code = 400) { http_response_code($code); echo json_encode(['ok' => false, 'error' => $msg], JSON_UNESCAPED_UNICODE); exit; }

/* ---------- Dosya deposu (kilitli okuma/yazma) ---------- */
function with_store($write, callable $fn) {
    $dir = dirname(DATA_FILE);
    if (!is_dir($dir) && !@mkdir($dir, 0775, true)) throw new Exception('data klasörü oluşturulamadı');
    $fp = @fopen(DATA_FILE, 'c+');
    if (!$fp) throw new Exception('data klasörüne yazılamıyor (klasör izinlerini kontrol edin)');
    flock($fp, $write ? LOCK_EX : LOCK_SH);
    $raw = (string)stream_get_contents($fp);
    if (strpos($raw, GUARD) === 0) $raw = substr($raw, strlen(GUARD));
    $data = $raw !== '' ? json_decode($raw, true) : null;
    if (!is_array($data)) $data = [];
    $data += ['rules' => ['week' => [], 'date' => []], 'bookings' => [], 'next_id' => 1];
    try {
        $result = $fn($data);
        if ($write) {
            cleanup($data);
            ftruncate($fp, 0);
            rewind($fp);
            fwrite($fp, GUARD . json_encode($data, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT));
            fflush($fp);
        }
    } finally {
        flock($fp, LOCK_UN);
        fclose($fp);
    }
    return $result;
}

/** Eski kayıtları temizleyerek dosyayı küçük tutar. */
function cleanup(&$data) {
    $limit = (new DateTimeImmutable('today'))->modify('-120 days')->format('Y-m-d');
    $data['bookings'] = array_values(array_filter($data['bookings'], fn($b) => $b['date'] >= $limit));
    $today = date('Y-m-d');
    foreach (array_keys($data['rules']['date']) as $d) if ($d < $today) unset($data['rules']['date'][$d]);
}

/* ---------- Tarih yardımcıları ---------- */
function now_dt() { return new DateTimeImmutable('now'); }
function parse_date($s) {
    if (!is_string($s) || !preg_match('/^\d{4}-\d{2}-\d{2}$/', $s)) return null;
    $d = DateTimeImmutable::createFromFormat('!Y-m-d', $s);
    return ($d && $d->format('Y-m-d') === $s) ? $d : null;
}
function monday_of($d) { return $d->setTime(0, 0)->modify('-' . ((int)$d->format('N') - 1) . ' days'); }
function hours() { return range(cfg('start_hour'), cfg('end_hour')); }
function slot_start($date, $h) { return parse_date($date)->setTime($h, 0); }
function end_label($h) { return (new DateTimeImmutable('today'))->setTime($h, 0)->modify('+' . cfg('lesson_minutes') . ' minutes')->format('H:i'); }
function slot_label($date, $h) {
    $d = parse_date($date);
    return GUNLER[(int)$d->format('N')] . ', ' . $d->format('j') . ' ' . AYLAR[(int)$d->format('n')]
        . ' · ' . sprintf('%02d:00', $h) . '–' . end_label($h);
}
function week_title($s) {
    $e = $s->modify('+6 days');
    $f = fn($d, $y) => $d->format('j') . ' ' . AYLAR[(int)$d->format('n')] . ($y ? ' ' . $d->format('Y') : '');
    if ($s->format('Y') !== $e->format('Y')) return $f($s, true) . ' – ' . $f($e, true);
    if ($s->format('n') === $e->format('n')) return $s->format('j') . '–' . $f($e, true);
    return $f($s, false) . ' – ' . $f($e, true);
}
function student_window() {
    $first = monday_of(now_dt());
    return [$first, $first->modify('+' . (cfg('weeks_ahead') - 1) . ' weeks')];
}

/* ---------- Anahtarlar (üyeliksiz kimlik) ---------- */
function valid_key($k) { return is_string($k) && preg_match('/^[a-f0-9]{32,64}$/', $k); }
function key_hash($k) { return hash('sha256', $k); }
function key_hashes($in) {
    $ks = $in['keys'] ?? [];
    if (!is_array($ks)) return [];
    return array_map('key_hash', array_slice(array_values(array_filter($ks, 'valid_key')), 0, 20));
}

/** Ders bu anahtarlardan birine mi ait? (öğretmenin sonradan verdiği bağlantılar dahil) */
function owns($b, $hashes) {
    if (in_array($b['key_hash'], $hashes, true)) return true;
    return (bool)array_intersect($b['extra_keys'] ?? [], $hashes);
}

/* ---------- Durum hesabı ---------- */
function default_state() { return cfg('default_open') ? 'open' : 'closed'; }
function weekly_state($data, $date, $h) {
    $wd = parse_date($date)->format('N');
    return $data['rules']['week'][$wd][$h] ?? default_state();
}
function effective_state($data, $date, $h) {
    return $data['rules']['date'][$date][$h] ?? weekly_state($data, $date, $h);
}
function find_booking($data, $date, $h) {
    foreach ($data['bookings'] as $b) if ($b['date'] === $date && $b['hour'] === $h) return $b;
    return null;
}

function build_week($data, $start, $admin, $hashes = []) {
    $now = now_dt();
    $notice = $now->modify('+' . cfg('min_notice_minutes') . ' minutes');
    $today = $now->format('Y-m-d');
    $days = [];
    $cells = [];
    $byslot = [];
    foreach ($data['bookings'] as $b) $byslot[$b['date'] . '|' . $b['hour']] = $b;

    for ($i = 0; $i < 7; $i++) {
        $d = $start->modify("+$i days");
        $date = $d->format('Y-m-d');
        $n = (int)$d->format('N');
        $days[] = [
            'date' => $date, 'name' => GUNLER[$n], 'short' => KISA[$n], 'num' => $d->format('j'),
            'label' => $d->format('j') . ' ' . AYLAR[(int)$d->format('n')], 'today' => $date === $today,
        ];
        foreach (hours() as $h) {
            $t = slot_start($date, $h);
            $b = $byslot["$date|$h"] ?? null;
            $eff = effective_state($data, $date, $h);
            if ($admin) {
                $c = ['e' => $eff, 'w' => weekly_state($data, $date, $h),
                      'd' => isset($data['rules']['date'][$date][$h]), 'past' => $t <= $now];
                if ($b) $c['b'] = ['id' => $b['id'], 'name' => $b['name'], 'contact' => $b['contact'], 'note' => $b['note'],
                                    'series' => $b['series'] ?? null];
            } elseif ($b && owns($b, $hashes)) {
                $c = ['s' => 'mine', 'id' => $b['id'], 'name' => $b['name'], 'past' => $t <= $now, 'series' => $b['series'] ?? null];
            } elseif ($t <= $now) {
                $c = ['s' => 'past'];
            } elseif ($b || $eff === 'closed') {
                $c = ['s' => 'busy'];       // Öğretmenin kapattığı ve başkasının aldığı saatler aynı görünür
            } elseif ($t < $notice) {
                $c = ['s' => 'past'];
            } else {
                $c = ['s' => 'open'];
            }
            $cells[$date][(string)$h] = $c;
        }
    }
    $hrs = array_map(fn($h) => ['h' => $h, 'label' => sprintf('%02d:00', $h), 'end' => end_label($h)], hours());
    return [
        'start' => $start->format('Y-m-d'),
        'prev'  => $start->modify('-7 days')->format('Y-m-d'),
        'next'  => $start->modify('+7 days')->format('Y-m-d'),
        'title' => week_title($start),
        'days'  => $days, 'hours' => $hrs, 'cells' => $cells,
    ];
}

function upcoming($data, $hashes, $admin) {
    $now = now_dt();
    $cut = $now->modify('+' . cfg('cancel_min_hours') . ' hours');
    $out = [];
    foreach ($data['bookings'] as $b) {
        if (!$admin && !owns($b, $hashes)) continue;
        $t = slot_start($b['date'], $b['hour']);
        if ($t->modify('+' . cfg('lesson_minutes') . ' minutes') <= $now) continue;
        $row = ['id' => $b['id'], 'date' => $b['date'], 'hour' => $b['hour'],
                'label' => slot_label($b['date'], $b['hour']), 'name' => $b['name'], 'series' => $b['series'] ?? null];
        if ($admin) { $row['contact'] = $b['contact']; $row['note'] = $b['note']; }
        else $row['canCancel'] = $t >= $cut;
        $out[] = $row;
    }
    usort($out, fn($a, $b) => [$a['date'], $a['hour']] <=> [$b['date'], $b['hour']]);
    return $out;
}

/* ---------- Girdi doğrulama ---------- */
function clean_text($s, $max) {
    $s = trim(preg_replace('/\s+/u', ' ', (string)$s) ?? '');
    return function_exists('mb_substr') ? mb_substr($s, 0, $max) : substr($s, 0, $max);
}
function slot_from($in) {
    $date = $in['date'] ?? '';
    $h = filter_var($in['hour'] ?? null, FILTER_VALIDATE_INT);
    if (!parse_date($date) || $h === false || !in_array($h, hours(), true)) throw new UserError('Geçersiz saat seçimi.');
    return [$date, $h];
}
function person_from($in) {
    $name = clean_text($in['name'] ?? '', 60);
    if ((function_exists('mb_strlen') ? mb_strlen($name) : strlen($name)) < 2) throw new UserError('Lütfen adınızı ve soyadınızı yazın.');
    return [$name, clean_text($in['contact'] ?? '', 100), clean_text($in['note'] ?? '', 300)];
}
function add_booking(&$data, $date, $h, $name, $contact, $note, $key, $series = null) {
    if (find_booking($data, $date, $h)) throw new UserError('Bu saat az önce başka biri tarafından alındı. Lütfen başka bir saat seçin.');
    $id = $data['next_id']++;
    $data['bookings'][] = [
        'id' => $id, 'date' => $date, 'hour' => $h, 'name' => $name, 'contact' => $contact, 'note' => $note,
        'key_hash' => key_hash($key), 'ip' => $_SERVER['REMOTE_ADDR'] ?? '', 'created' => date('Y-m-d H:i:s'),
        'series' => $series,
    ];
    return $id;
}
function remove_booking(&$data, $id) {
    $data['bookings'] = array_values(array_filter($data['bookings'], fn($b) => $b['id'] !== $id));
}
function get_booking($data, $id) {
    foreach ($data['bookings'] as $b) if ($b['id'] === $id) return $b;
    return null;
}
/**
 * Öğretmenin öğrenciye gönderebileceği yeni bir bağlantı anahtarı üretir.
 * Öğrencinin (aynı ana anahtara sahip) tüm derslerine eklenir; eski bağlantı da çalışmaya devam eder.
 */
function issue_key(&$data, $keyHash) {
    $key = bin2hex(random_bytes(16));
    $h = key_hash($key);
    foreach ($data['bookings'] as &$b) {
        if ($b['key_hash'] !== $keyHash) continue;
        $b['extra_keys'] = array_slice(array_merge($b['extra_keys'] ?? [], [$h]), -5);
    }
    unset($b);
    return $key;
}
/** Öğrencinin yaklaşan derslerinin etiketleri (WhatsApp mesajı için) */
function student_labels($data, $keyHash) {
    $now = now_dt();
    $rows = array_filter($data['bookings'], fn($b) => $b['key_hash'] === $keyHash && slot_start($b['date'], $b['hour']) > $now);
    usort($rows, fn($a, $b) => [$a['date'], $a['hour']] <=> [$b['date'], $b['hour']]);
    return array_values(array_map(fn($b) => slot_label($b['date'], $b['hour']), $rows));
}
function weeks_from($in, $max) { return max(1, min($max, (int)($in['repeat'] ?? 1))); }

/**
 * Aynı gün ve saatte $repeat hafta boyunca ders ayırır.
 * $can($date) false dönerse o hafta atlanır; ilk hafta uygun değilse hata verir.
 */
function book_weekly(&$data, $date, $h, $repeat, $name, $contact, $note, $key, callable $can) {
    $series = $repeat > 1 ? $data['next_id'] : null;   // serinin kimliği = ilk dersin kimliği
    $done = []; $skipped = []; $firstId = null;
    for ($i = 0; $i < $repeat; $i++) {
        $d = parse_date($date)->modify("+$i weeks")->format('Y-m-d');
        $why = find_booking($data, $d, $h) ? 'dolu' : $can($d);
        if ($why !== true) {
            if ($i === 0) throw new UserError($why === 'dolu' || $why === false ? 'Bu saat az önce doldu. Lütfen başka bir saat seçin.' : $why);
            $skipped[] = slot_label($d, $h);
            continue;
        }
        $id = add_booking($data, $d, $h, $name, $contact, $note, $key, $series);
        $firstId = $firstId ?? $id;
        $done[] = slot_label($d, $h);
    }
    return ['id' => $firstId, 'label' => $done[0], 'count' => count($done), 'labels' => $done, 'skipped' => $skipped];
}

/* ---------- İstek işleme ---------- */
if ($_SERVER['REQUEST_METHOD'] !== 'POST') fail('Geçersiz istek.', 405);
$a = $_GET['a'] ?? '';
$in = json_decode(file_get_contents('php://input') ?: '[]', true);
if (!is_array($in)) $in = [];
$info = ['site' => ['title' => cfg('site_title'), 'teacher' => cfg('teacher_name'), 'minutes' => cfg('lesson_minutes'),
                    'cancelHours' => cfg('cancel_min_hours')]];

try {
    /* ===== Öğretmen işlemleri ===== */
    if (strpos($a, 'admin_') === 0) {
        $pw = $_SERVER['HTTP_X_ADMIN_PASSWORD'] ?? '';
        if ((string)cfg('admin_password') === '') fail('Panel kapalı: sunucuda config.php eksik.', 503);
        if (!hash_equals((string)cfg('admin_password'), (string)$pw)) {
            usleep(700000);
            fail('Şifre hatalı.', 401);
        }
        $start = ($d = parse_date($in['start'] ?? null)) ? monday_of($d) : monday_of(now_dt());
        $week = fn($data) => build_week($data, $start, true) + ['canPrev' => true, 'canNext' => true];

        switch ($a) {
            case 'admin_login':
                ok($info + ['defaultOpen' => cfg('default_open')]);

            case 'admin_week':
                ok(with_store(false, fn($data) => ['week' => $week($data), 'lessons' => upcoming($data, [], true)]));

            case 'admin_set':
                $scope = ($in['scope'] ?? '') === 'week' ? 'week' : 'date';
                $state = ($in['state'] ?? '') === 'closed' ? 'closed' : 'open';
                $cells = array_slice(is_array($in['cells'] ?? null) ? $in['cells'] : [], 0, 300);
                ok(with_store(true, function (&$data) use ($scope, $state, $cells, $week) {
                    foreach ($cells as $c) {
                        [$date, $h] = slot_from(is_array($c) ? $c : []);
                        if ($scope === 'week') {
                            $ref = parse_date($date)->format('N');
                            $base = default_state();
                        } else {
                            $ref = $date;
                            $base = weekly_state($data, $date, $h);
                        }
                        if ($state === $base) unset($data['rules'][$scope][$ref][$h]);
                        else $data['rules'][$scope][$ref][$h] = $state;
                        if (empty($data['rules'][$scope][$ref])) unset($data['rules'][$scope][$ref]);
                    }
                    return ['week' => $week($data)];
                }));

            case 'admin_book':
                [$date, $h] = slot_from($in);
                [$name, $contact, $note] = person_from($in);
                $key = bin2hex(random_bytes(16));
                $repeat = weeks_from($in, cfg('max_repeat_weeks_admin'));
                ok(with_store(true, function (&$data) use ($date, $h, $name, $contact, $note, $key, $week, $repeat) {
                    $r = book_weekly($data, $date, $h, $repeat, $name, $contact, $note, $key, fn($d) => true);
                    return ['key' => $key, 'booking' => $r, 'name' => $name, 'contact' => $contact,
                            'week' => $week($data), 'lessons' => upcoming($data, [], true)];
                }));

            case 'admin_move':
                // Bir veya birden çok dersin zamanını ve/veya bilgilerini değiştirir
                $moves = array_slice(is_array($in['moves'] ?? null) ? $in['moves'] : [], 0, 60);
                if (!$moves) throw new UserError('Değiştirilecek ders seçin.');
                $person = isset($in["name"]) ? person_from($in) : null;
                ok(with_store(true, function (&$data) use ($moves, $person, $week) {
                    $plan = [];
                    foreach ($moves as $m) {
                        $m = is_array($m) ? $m : [];
                        $b = get_booking($data, (int)($m['id'] ?? 0));
                        if (!$b) throw new UserError('Ders bulunamadı. Sayfayı yenileyin.');
                        [$date, $h] = slot_from($m);
                        $plan[$b['id']] = [$date, $h];
                    }
                    // Çakışma kontrolü: hedef saat başka bir derse ait olmamalı
                    $taken = [];
                    $conflicts = [];
                    foreach ($plan as $id => [$date, $h]) {
                        $k = "$date|$h";
                        $other = find_booking($data, $date, $h);
                        if (isset($taken[$k]) || ($other && !isset($plan[$other['id']]))) $conflicts[] = slot_label($date, $h);
                        $taken[$k] = 1;
                    }
                    if ($conflicts) throw new UserError('Şu saatler dolu, değişiklik yapılmadı: ' . implode(', ', $conflicts));
                    $owner = null;
                    $changed = [];
                    foreach ($data['bookings'] as &$b) {
                        if (!isset($plan[$b['id']])) continue;
                        [$b['date'], $b['hour']] = $plan[$b['id']];
                        if ($person) [$b["name"], $b["contact"], $b["note"]] = $person;
                        $owner = $owner ?? $b;
                        $changed[] = [$b['date'], $b['hour']];
                    }
                    unset($b);
                    usort($changed, fn($a, $b) => $a <=> $b);
                    $key = issue_key($data, $owner['key_hash']);
                    return ['key' => $key, 'name' => $owner['name'], 'contact' => $owner['contact'],
                            'changed' => array_map(fn($c) => slot_label($c[0], $c[1]), $changed),
                            'all' => student_labels($data, $owner['key_hash']),
                            'week' => $week($data), 'lessons' => upcoming($data, [], true)];
                }));

            case 'admin_link':
                // Öğrenciye gönderilecek yeni bir kişisel bağlantı üretir
                $id = (int)($in['id'] ?? 0);
                ok(with_store(true, function (&$data) use ($id) {
                    $b = get_booking($data, $id);
                    if (!$b) throw new UserError('Ders bulunamadı.');
                    return ['key' => issue_key($data, $b['key_hash']), 'name' => $b['name'], 'contact' => $b['contact'],
                            'all' => student_labels($data, $b['key_hash'])];
                }));

            case 'admin_cancel':
                $id = (int)($in['id'] ?? 0);
                $all = !empty($in['all']);
                ok(with_store(true, function (&$data) use ($id, $all, $week) {
                    $b = get_booking($data, $id);
                    if ($b && $all && !empty($b['series'])) {
                        // Bu ders ve serinin ilerideki tüm dersleri
                        $from = $b['date'];
                        $data['bookings'] = array_values(array_filter($data['bookings'],
                            fn($x) => !(($x['series'] ?? null) === $b['series'] && $x['date'] >= $from)));
                    }
                    remove_booking($data, $id);
                    return ['week' => $week($data), 'lessons' => upcoming($data, [], true)];
                }));
        }
        fail('Bilinmeyen işlem.');
    }

    /* ===== Öğrenci işlemleri ===== */
    switch ($a) {
        case 'week':
            [$first, $last] = student_window();
            $start = ($d = parse_date($in['start'] ?? null)) ? monday_of($d) : $first;
            if ($start < $first) $start = $first;
            if ($start > $last) $start = $last;
            $hashes = key_hashes($in);
            ok($info + with_store(false, fn($data) => [
                'week' => build_week($data, $start, false, $hashes) + ['canPrev' => $start > $first, 'canNext' => $start < $last,
                                                                   'maxDate' => $last->modify('+6 days')->format('Y-m-d')],
                'lessons' => upcoming($data, $hashes, false),
            ]));

        case 'book':
            $key = $in['key'] ?? '';
            if (!valid_key($key)) throw new UserError('Geçersiz istek. Sayfayı yenileyin.');
            [$date, $h] = slot_from($in);
            [$name, $contact, $note] = person_from($in);
            [$first, $last] = student_window();
            $d = parse_date($date);
            if ($d < $first || $d > $last->modify('+6 days')) throw new UserError('Bu tarih için kayıt açık değil.');
            if (slot_start($date, $h) < now_dt()->modify('+' . cfg('min_notice_minutes') . ' minutes'))
                throw new UserError('Bu saat için kayıt süresi geçti.');
            $ip = $_SERVER['REMOTE_ADDR'] ?? '';
            $lastDay = $last->modify('+6 days');
            $repeat = weeks_from($in, cfg('weeks_ahead'));
            ok(with_store(true, function (&$data) use ($date, $h, $name, $contact, $note, $key, $ip, $repeat, $lastDay) {
                // Kötüye kullanım sınırı: bir tekrarlayan kayıt tek kayıt sayılır
                $since = date('Y-m-d H:i:s', time() - 86400);
                $groups = [];
                foreach ($data['bookings'] as $b)
                    if ($b['ip'] === $ip && $b['created'] >= $since) $groups[$b['series'] ?? 'b' . $b['id']] = 1;
                if (count($groups) >= cfg('max_bookings_per_ip_per_day'))
                    throw new UserError('Bugün çok fazla kayıt yaptınız. Lütfen öğretmeninizle iletişime geçin.');
                $room = cfg('max_upcoming_per_student') - count(upcoming($data, [key_hash($key)], false));
                if ($room <= 0) throw new UserError('Aynı anda en fazla ' . cfg('max_upcoming_per_student') . ' ders ayırabilirsiniz.');
                $r = book_weekly($data, $date, $h, min($repeat, $room), $name, $contact, $note, $key,
                    fn($d) => parse_date($d) <= $lastDay && effective_state($data, $d, $h) === 'open');
                return ['booking' => $r];
            }));

        case 'cancel':
            $key = $in['key'] ?? '';
            $id = (int)($in['id'] ?? 0);
            if (!valid_key($key)) throw new UserError('Geçersiz istek.');
            $all = !empty($in['all']);
            ok(with_store(true, function (&$data) use ($key, $id, $all) {
                $b = get_booking($data, $id);
                if (!$b || !owns($b, [key_hash($key)])) throw new UserError('Ders bulunamadı.');
                $cut = now_dt()->modify('+' . cfg('cancel_min_hours') . ' hours');
                $late = 'Dersin başlamasına ' . cfg('cancel_min_hours') . ' saatten az kaldığı için iptal edilemiyor. Lütfen öğretmeninizle iletişime geçin.';
                if (!$all || empty($b['series'])) {
                    if (slot_start($b['date'], $b['hour']) < $cut) throw new UserError($late);
                    remove_booking($data, $id);
                    return ['count' => 1];
                }
                // Serinin bu ve sonraki derslerinden iptal süresi geçmemiş olanlar
                $n = 0;
                foreach ($data['bookings'] as $x) {
                    if (($x['series'] ?? null) !== $b['series'] || $x['key_hash'] !== $b['key_hash'] || $x['date'] < $b['date']) continue;
                    if (slot_start($x['date'], $x['hour']) < $cut) continue;
                    remove_booking($data, $x['id']);
                    $n++;
                }
                if (!$n) throw new UserError($late);
                return ['count' => $n];
            }));
    }
    fail('Bilinmeyen işlem.');
} catch (UserError $e) {
    fail($e->getMessage());
} catch (Throwable $e) {
    error_log('[ders-takvim] ' . $e);
    fail('Sunucu hatası: ' . $e->getMessage(), 500);
}
