# Convert one image to SVG (or EPS / PDF / DXF / SVG for laser) with the Vectorgram.ai API.
# Ruby 3, standard library only.
#
#   export VECTORGRAM_API_KEY=vectorgram_sk_live_...
#   ruby ruby/convert.rb logo.png          # -> logo.svg
#   ruby ruby/convert.rb photo.jpg pdf     # -> photo.pdf (EPS and PDF from the Pro plan)
#   ruby ruby/convert.rb part.png dxf 200  # -> part.dxf: curves as arcs, 200 mm wide (beta)
#   ruby ruby/convert.rb sign.png cut-svg  # -> sign_cut.svg: SVG for laser (beta)
require "json"
require "net/http"
require "securerandom"
require "uri"

API = URI(ENV.fetch("VECTORGRAM_API_BASE", "https://api.vectorgram.ai"))
KEY = ENV.fetch("VECTORGRAM_API_KEY") { abort "set VECTORGRAM_API_KEY" }
FINISHED = %w[completed failed canceled expired].freeze

input = ARGV[0] or abort "usage: ruby convert.rb IMAGE [svg|eps|pdf|dxf|cut-svg] [WIDTH_MM]"
format = ARGV[1] || "svg"

fields = [["output_format", format]]
if %w[dxf cut-svg].include?(format)
  # DXF and SVG for laser (beta): every edge between two colors is cut once.
  fields << ["cut_contours", "boundaries"]
  fields << ["dxf_profile", "arcs"] if format == "dxf" # DXF 2000, curves as arcs
  fields << ["dxf_width", ARGV[2]] if ARGV[2]           # mm; the height keeps the proportions
end

class ApiError < StandardError
  attr_reader :status, :code, :retry_after

  def initialize(response)
    error = JSON.parse(response.body)["error"] rescue { "code" => "http_error", "message" => response.body }
    @status = response.code.to_i
    @code = error["code"]
    @retry_after = (response["Retry-After"] || 5).to_i
    super("#{@status} #{@code}: #{error['message']}")
  end
end

def request(http, req)
  req["Authorization"] = "Bearer #{KEY}"
  response = http.request(req)
  raise ApiError, response unless response.is_a?(Net::HTTPSuccess)
  response
end

Net::HTTP.start(API.host, API.port, use_ssl: API.scheme == "https", read_timeout: 120) do |http|
  # 1. Submit, retrying the answers that are worth retrying. One Idempotency-Key per file.
  idempotency_key = SecureRandom.uuid
  job = nil
  10.times do
    submit = Net::HTTP::Post.new("/v1/vectorize")
    submit["Idempotency-Key"] = idempotency_key
    File.open(input, "rb") do |image|
      submit.set_form([["file", image, { filename: File.basename(input) }], *fields],
                      "multipart/form-data")
      job = JSON.parse(request(http, submit).body)
    end
    break
  rescue ApiError => e
    busy = [429, 503].include?(e.status) || (e.status == 409 && e.code == "request_in_progress")
    raise unless busy
    warn "busy (#{e.code}), retrying in #{e.retry_after}s"
    sleep e.retry_after
  end
  abort "the API stayed busy, try again later" unless job
  puts "submitted #{job['id']}"

  # 2. Poll until the job is finished.
  until FINISHED.include?(job["status"])
    sleep 2
    job = JSON.parse(request(http, Net::HTTP::Get.new("/v1/jobs/#{job['id']}")).body)
  end
  abort "conversion #{job['status']}: #{job['error_code'] || 'unknown'}" unless job["status"] == "completed"

  # 3. Download. download_url is a path on the API host.
  stem = input.sub(/\.[^.\/]+\z/, "")
  output = format == "cut-svg" ? "#{stem}_cut.svg" : "#{stem}.#{format}"
  File.binwrite(output, request(http, Net::HTTP::Get.new(job["download_url"])).body)
  puts "saved #{output}"
end
