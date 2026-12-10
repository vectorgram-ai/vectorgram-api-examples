// Convert one image to SVG (or EPS / PDF / DXF / SVG for laser) with the Vectorgram.ai API.
// Java 17+, no dependencies.
//
//   export VECTORGRAM_API_KEY=vectorgram_sk_live_...
//   java java/Convert.java logo.png          # -> logo.svg
//   java java/Convert.java photo.jpg pdf     # -> photo.pdf (EPS and PDF from the Pro plan)
//   java java/Convert.java part.png dxf 200  # -> part.dxf: curves as arcs, 200 mm wide (beta)
//   java java/Convert.java sign.png cut-svg  # -> sign_cut.svg: SVG for laser (beta)
//
// The JSON is read with two small regular expressions to keep this one file; in a real project
// use Jackson or Gson.

import java.io.ByteArrayOutputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Pattern;

public class Convert {

    static final String API = System.getenv().getOrDefault("VECTORGRAM_API_BASE", "https://api.vectorgram.ai");
    static final String KEY = System.getenv("VECTORGRAM_API_KEY");
    static final Set<String> FINISHED = Set.of("completed", "failed", "canceled", "expired");
    static final HttpClient HTTP = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(20)).build();

    public static void main(String[] args) throws Exception {
        if (KEY == null || args.length < 1) {
            System.err.println("usage: VECTORGRAM_API_KEY=... java Convert.java IMAGE [svg|eps|pdf|dxf|cut-svg] [WIDTH_MM]");
            System.exit(2);
        }
        Path input = Path.of(args[0]);
        String format = args.length > 1 ? args[1] : "svg";

        Map<String, String> fields = new LinkedHashMap<>();
        fields.put("output_format", format);
        if (format.equals("dxf") || format.equals("cut-svg")) {
            // DXF and SVG for laser (beta): every edge between two colors is cut once.
            fields.put("cut_contours", "boundaries");
            if (format.equals("dxf")) {
                fields.put("dxf_profile", "arcs"); // DXF 2000, curves as arcs
            }
            if (args.length > 2) {
                fields.put("dxf_width", args[2]); // mm; the height keeps the proportions
            }
        }

        String job = submit(input, fields);
        String id = field(job, "id");
        System.out.println("submitted " + id);

        // 2. Poll until the job is finished.
        while (!FINISHED.contains(field(job, "status"))) {
            Thread.sleep(2000);
            job = send(get("/v1/jobs/" + id), HttpResponse.BodyHandlers.ofString()).body();
        }
        if (!"completed".equals(field(job, "status"))) {
            System.err.println("conversion " + field(job, "status") + ": " + field(job, "error_code"));
            System.exit(1);
        }

        // 3. Download. download_url is a path on the API host.
        String stem = input.getFileName().toString().replaceFirst("\\.[^.]+$", "");
        String name = format.equals("cut-svg") ? stem + "_cut.svg" : stem + "." + format;
        Path output = input.resolveSibling(name);
        send(get(field(job, "download_url")), HttpResponse.BodyHandlers.ofFile(output));
        System.out.println("saved " + output);
    }

    /** 1. POST /v1/vectorize, retrying the answers worth retrying. One Idempotency-Key per file. */
    static String submit(Path input, Map<String, String> fields) throws Exception {
        String boundary = "vectorgram-ai-" + UUID.randomUUID();
        var body = new ByteArrayOutputStream();
        body.write(("--" + boundary + "\r\n"
                + "Content-Disposition: form-data; name=\"file\"; filename=\"" + input.getFileName() + "\"\r\n"
                + "Content-Type: application/octet-stream\r\n\r\n").getBytes(StandardCharsets.UTF_8));
        body.write(Files.readAllBytes(input));
        for (var field : fields.entrySet()) {
            body.write(("\r\n--" + boundary + "\r\n"
                    + "Content-Disposition: form-data; name=\"" + field.getKey() + "\"\r\n\r\n"
                    + field.getValue()).getBytes(StandardCharsets.UTF_8));
        }
        body.write(("\r\n--" + boundary + "--\r\n").getBytes(StandardCharsets.UTF_8));

        String idempotencyKey = UUID.randomUUID().toString();
        for (int attempt = 0; attempt < 10; attempt++) {
            HttpRequest request = HttpRequest.newBuilder(URI.create(API + "/v1/vectorize"))
                    .header("Authorization", "Bearer " + KEY)
                    .header("Idempotency-Key", idempotencyKey)
                    .header("Content-Type", "multipart/form-data; boundary=" + boundary)
                    .POST(HttpRequest.BodyPublishers.ofByteArray(body.toByteArray()))
                    .build();
            HttpResponse<String> response = HTTP.send(request, HttpResponse.BodyHandlers.ofString());
            int status = response.statusCode();
            if (status / 100 == 2) {
                return response.body();
            }
            String code = field(response.body(), "code");
            boolean busy = status == 429 || status == 503
                    || (status == 409 && "request_in_progress".equals(code));
            if (!busy) {
                throw new IllegalStateException(status + " " + code + ": " + field(response.body(), "message"));
            }
            long delay = response.headers().firstValueAsLong("Retry-After").orElse(5);
            System.err.println("busy (" + code + "), retrying in " + delay + "s");
            Thread.sleep(delay * 1000);
        }
        throw new IllegalStateException("the API stayed busy, try again later");
    }

    static HttpRequest get(String path) {
        return HttpRequest.newBuilder(URI.create(API + path))
                .header("Authorization", "Bearer " + KEY)
                .timeout(Duration.ofMinutes(2))
                .GET().build();
    }

    static <T> HttpResponse<T> send(HttpRequest request, HttpResponse.BodyHandler<T> handler) throws Exception {
        HttpResponse<T> response = HTTP.send(request, handler);
        if (response.statusCode() / 100 != 2) {
            throw new IllegalStateException("HTTP " + response.statusCode() + " for " + request.uri());
        }
        return response;
    }

    /** The value of a top-level string field, or null. Enough for the fields used here. */
    static String field(String json, String name) {
        var matcher = Pattern.compile("\"" + name + "\"\\s*:\\s*\"([^\"]*)\"").matcher(json);
        return matcher.find() ? matcher.group(1) : null;
    }
}
