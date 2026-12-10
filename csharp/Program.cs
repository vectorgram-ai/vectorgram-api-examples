// Convert one image to SVG (or EPS / PDF / DXF / SVG for laser) with the Vectorgram.ai API.
// .NET 8, no packages.
//
//   export VECTORGRAM_API_KEY=vectorgram_sk_live_...
//   dotnet run -- ../logo.png          # -> ../logo.svg
//   dotnet run -- ../photo.jpg pdf     # -> ../photo.pdf (EPS and PDF from the Pro plan)
//   dotnet run -- ../part.png dxf 200  # -> ../part.dxf: curves as arcs, 200 mm wide (beta)
//   dotnet run -- ../sign.png cut-svg  # -> ../sign_cut.svg: SVG for laser (beta)
using System.Net;
using System.Net.Http.Headers;
using System.Text.Json;

var api = Environment.GetEnvironmentVariable("VECTORGRAM_API_BASE") ?? "https://api.vectorgram.ai";
var key = Environment.GetEnvironmentVariable("VECTORGRAM_API_KEY");
if (key is null || args.Length < 1)
{
    Console.Error.WriteLine("usage: VECTORGRAM_API_KEY=... dotnet run -- IMAGE [svg|eps|pdf|dxf|cut-svg] [WIDTH_MM]");
    return 2;
}
var input = args[0];
var format = args.Length > 1 ? args[1] : "svg";
var fields = new Dictionary<string, string> { ["output_format"] = format };
if (format is "dxf" or "cut-svg")
{
    // DXF and SVG for laser (beta): every edge between two colors is cut once.
    fields["cut_contours"] = "boundaries";
    if (format == "dxf") fields["dxf_profile"] = "arcs"; // DXF 2000, curves as arcs
    if (args.Length > 2) fields["dxf_width"] = args[2];   // mm; the height keeps the proportions
}
string[] finished = ["completed", "failed", "canceled", "expired"];

using var http = new HttpClient { BaseAddress = new Uri(api), Timeout = TimeSpan.FromMinutes(2) };
http.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", key);

// 1. Submit, retrying the answers that are worth retrying. One Idempotency-Key per file.
var idempotencyKey = Guid.NewGuid().ToString();
var image = await File.ReadAllBytesAsync(input);
JsonElement job = default;
for (var attempt = 0; ; attempt++)
{
    using var form = new MultipartFormDataContent
    {
        { new ByteArrayContent(image), "file", Path.GetFileName(input) },
    };
    foreach (var (name, value) in fields)
    {
        form.Add(new StringContent(value), name);
    }
    using var request = new HttpRequestMessage(HttpMethod.Post, "/v1/vectorize") { Content = form };
    request.Headers.Add("Idempotency-Key", idempotencyKey);
    using var response = await http.SendAsync(request);
    var body = await response.Content.ReadAsStringAsync();
    if (response.IsSuccessStatusCode)
    {
        job = JsonDocument.Parse(body).RootElement.Clone();
        break;
    }
    var code = ErrorCode(body);
    var busy = response.StatusCode is HttpStatusCode.TooManyRequests or HttpStatusCode.ServiceUnavailable
        || (response.StatusCode == HttpStatusCode.Conflict && code == "request_in_progress");
    if (!busy || attempt >= 9)
    {
        Console.Error.WriteLine($"{(int)response.StatusCode} {code}: {body}");
        return 1;
    }
    var delay = response.Headers.RetryAfter?.Delta ?? TimeSpan.FromSeconds(5);
    Console.Error.WriteLine($"busy ({code}), retrying in {delay.TotalSeconds}s");
    await Task.Delay(delay);
}
var id = job.GetProperty("id").GetString();
Console.WriteLine($"submitted {id}");

// 2. Poll until the job is finished.
while (!finished.Contains(job.GetProperty("status").GetString()))
{
    await Task.Delay(TimeSpan.FromSeconds(2));
    using var response = await http.GetAsync($"/v1/jobs/{id}");
    response.EnsureSuccessStatusCode();
    job = JsonDocument.Parse(await response.Content.ReadAsStringAsync()).RootElement.Clone();
}
if (job.GetProperty("status").GetString() != "completed")
{
    var error = job.TryGetProperty("error_code", out var e) ? e.GetString() : "unknown";
    Console.Error.WriteLine($"conversion {job.GetProperty("status").GetString()}: {error}");
    return 1;
}

// 3. Download. download_url is a path on the API host.
var output = format == "cut-svg"
    ? Path.ChangeExtension(input, null) + "_cut.svg"
    : Path.ChangeExtension(input, format);
using (var response = await http.GetAsync(job.GetProperty("download_url").GetString(),
           HttpCompletionOption.ResponseHeadersRead))
{
    response.EnsureSuccessStatusCode();
    await using var file = File.Create(output);
    await response.Content.CopyToAsync(file);
}
Console.WriteLine($"saved {output}");
return 0;

static string? ErrorCode(string body)
{
    try
    {
        return JsonDocument.Parse(body).RootElement.GetProperty("error").GetProperty("code").GetString();
    }
    catch (Exception)
    {
        return null;
    }
}
