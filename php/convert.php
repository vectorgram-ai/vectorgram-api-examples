<?php
// Convert one image to SVG (or EPS / PDF / DXF / SVG for laser) with the Vectorgram.ai API.
// PHP 8 with the curl extension.
//
//   export VECTORGRAM_API_KEY=vectorgram_sk_live_...
//   php php/convert.php logo.png          # -> logo.svg
//   php php/convert.php photo.jpg pdf     # -> photo.pdf (EPS and PDF from the Pro plan)
//   php php/convert.php part.png dxf 200  # -> part.dxf: curves as arcs, 200 mm wide (beta)
//   php php/convert.php sign.png cut-svg  # -> sign_cut.svg: SVG for laser (beta)

declare(strict_types=1);

const FINISHED = ['completed', 'failed', 'canceled', 'expired'];

$api = getenv('VECTORGRAM_API_BASE') ?: 'https://api.vectorgram.ai';
$key = getenv('VECTORGRAM_API_KEY') ?: exit("set VECTORGRAM_API_KEY\n");
$input = $argv[1] ?? exit("usage: php convert.php IMAGE [svg|eps|pdf|dxf|cut-svg] [WIDTH_MM]\n");
$format = $argv[2] ?? 'svg';
$widthMm = $argv[3] ?? null;

$fields = ['output_format' => $format];
if ($format === 'dxf' || $format === 'cut-svg') {
    // DXF and SVG for laser (beta): every edge between two colors is cut once.
    $fields['cut_contours'] = 'boundaries';
    if ($format === 'dxf') {
        $fields['dxf_profile'] = 'arcs'; // DXF 2000, curves as arcs
    }
    if ($widthMm !== null) {
        $fields['dxf_width'] = $widthMm; // mm; the height keeps the proportions
    }
}

/** One API call. Returns [status, body, headers]. */
function call(string $method, string $url, string $key, array $options = []): array
{
    $headers = [];
    $curl = curl_init($url);
    // array_replace keeps the defaults' order, so CURLOPT_FILE is applied after RETURNTRANSFER.
    curl_setopt_array($curl, array_replace([
        CURLOPT_CUSTOMREQUEST => $method,
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_HTTPHEADER => ["Authorization: Bearer $key"],
        CURLOPT_HEADERFUNCTION => function ($curl, $line) use (&$headers) {
            if (str_contains($line, ':')) {
                [$name, $value] = explode(':', $line, 2);
                $headers[strtolower(trim($name))] = trim($value);
            }
            return strlen($line);
        },
    ], $options));
    $body = curl_exec($curl);
    if ($body === false) {
        throw new RuntimeException(curl_error($curl));
    }
    $status = curl_getinfo($curl, CURLINFO_RESPONSE_CODE);
    return [$status, $body, $headers];
}

function fail(int $status, string $body): never
{
    $error = json_decode($body, true)['error'] ?? ['code' => 'http_error', 'message' => $body];
    fwrite(STDERR, "$status {$error['code']}: {$error['message']}\n");
    exit(1);
}

// 1. Submit, retrying the answers that are worth retrying. One Idempotency-Key per file.
$idempotencyKey = bin2hex(random_bytes(16));
for ($attempt = 0; ; $attempt++) {
    [$status, $body, $headers] = call('POST', "$api/v1/vectorize", $key, [
        CURLOPT_HTTPHEADER => ["Authorization: Bearer $key", "Idempotency-Key: $idempotencyKey"],
        CURLOPT_POSTFIELDS => ['file' => new CURLFile($input)] + $fields,
    ]);
    if ($status === 202 || $status === 200) {
        break;
    }
    $code = json_decode($body, true)['error']['code'] ?? '';
    $busy = $status === 429 || $status === 503 || ($status === 409 && $code === 'request_in_progress');
    if (!$busy || $attempt >= 9) {
        fail($status, $body);
    }
    $delay = (int) ($headers['retry-after'] ?? 5);
    fwrite(STDERR, "busy ($code), retrying in {$delay}s\n");
    sleep($delay);
}
$job = json_decode($body, true);
echo "submitted {$job['id']}\n";

// 2. Poll until the job is finished.
while (!in_array($job['status'], FINISHED, true)) {
    sleep(2);
    [$status, $body] = call('GET', "$api/v1/jobs/{$job['id']}", $key);
    $status === 200 || fail($status, $body);
    $job = json_decode($body, true);
}
if ($job['status'] !== 'completed') {
    fwrite(STDERR, "conversion {$job['status']}: " . ($job['error_code'] ?? 'unknown') . "\n");
    exit(1);
}

// 3. Download. download_url is a path on the API host.
$stem = preg_replace('/\.[^.\/]+$/', '', $input);
$output = $format === 'cut-svg' ? "{$stem}_cut.svg" : "$stem.$format";
$file = fopen($output, 'wb');
[$status] = call('GET', $api . $job['download_url'], $key, [
    CURLOPT_FILE => $file,
    CURLOPT_RETURNTRANSFER => false,
]);
fclose($file);
$status === 200 || fail($status, (string) file_get_contents($output));
echo "saved $output\n";
