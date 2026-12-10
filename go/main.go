// Convert one image to SVG (or EPS / PDF / DXF / SVG for laser) with the Vectorgram.ai API.
// Go 1.21+, standard library only.
//
//	export VECTORGRAM_API_KEY=vectorgram_sk_live_...
//	go run . logo.png          # -> logo.svg
//	go run . photo.jpg pdf     # -> photo.pdf (EPS and PDF from the Pro plan)
//	go run . part.png dxf 200  # -> part.dxf: curves as arcs, 200 mm wide (beta)
//	go run . sign.png cut-svg  # -> sign_cut.svg: SVG for laser (beta)
package main

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

type Job struct {
	ID          string `json:"id"`
	Status      string `json:"status"`
	Progress    int    `json:"progress"`
	DownloadURL string `json:"download_url"`
	ErrorCode   string `json:"error_code"`
}

type APIError struct {
	Status int
	Body   struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}

var (
	api    = envOr("VECTORGRAM_API_BASE", "https://api.vectorgram.ai")
	key    = os.Getenv("VECTORGRAM_API_KEY")
	client = &http.Client{Timeout: 2 * time.Minute}
)

func main() {
	if key == "" || len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, "usage: VECTORGRAM_API_KEY=... go run . IMAGE [svg|eps|pdf|dxf|cut-svg] [WIDTH_MM]")
		os.Exit(2)
	}
	input := os.Args[1]
	format := "svg"
	if len(os.Args) > 2 {
		format = os.Args[2]
	}

	fields := map[string]string{"output_format": format}
	if format == "dxf" || format == "cut-svg" {
		// DXF and SVG for laser (beta): every edge between two colors is cut once.
		fields["cut_contours"] = "boundaries"
		if format == "dxf" {
			fields["dxf_profile"] = "arcs" // DXF 2000, curves as arcs
		}
		if len(os.Args) > 3 {
			fields["dxf_width"] = os.Args[3] // mm; the height keeps the proportions
		}
	}

	job, err := submit(input, fields)
	check(err)
	fmt.Println("submitted", job.ID)

	job, err = wait(job)
	check(err)
	if job.Status != "completed" {
		fmt.Fprintf(os.Stderr, "conversion %s: %s\n", job.Status, job.ErrorCode)
		os.Exit(1)
	}

	output := strings.TrimSuffix(input, filepath.Ext(input)) + "." + format
	if format == "cut-svg" {
		output = strings.TrimSuffix(input, filepath.Ext(input)) + "_cut.svg"
	}
	check(download(job, output))
	fmt.Println("saved", output)
}

// submit sends POST /v1/vectorize and retries the answers worth retrying.
func submit(path string, fields map[string]string) (*Job, error) {
	image, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	idempotencyKey := randomKey() // one key per file, reused by every retry of it

	for attempt := 0; attempt < 10; attempt++ {
		var body bytes.Buffer
		form := multipart.NewWriter(&body)
		part, _ := form.CreateFormFile("file", filepath.Base(path))
		part.Write(image)
		for name, value := range fields {
			form.WriteField(name, value)
		}
		form.Close()

		request, _ := http.NewRequest("POST", api+"/v1/vectorize", &body)
		request.Header.Set("Content-Type", form.FormDataContentType())
		request.Header.Set("Idempotency-Key", idempotencyKey)
		response, err := do(request)
		if err == nil {
			return decode(response)
		}
		apiErr, ok := err.(*APIError)
		busy := ok && (apiErr.Status == 429 || apiErr.Status == 503 ||
			(apiErr.Status == 409 && apiErr.Body.Code == "request_in_progress"))
		if !busy {
			return nil, err
		}
		delay := 5
		if response != nil {
			if seconds, err := strconv.Atoi(response.Header.Get("Retry-After")); err == nil {
				delay = seconds
			}
		}
		fmt.Fprintf(os.Stderr, "busy (%s), retrying in %ds\n", apiErr.Body.Code, delay)
		time.Sleep(time.Duration(delay) * time.Second)
	}
	return nil, fmt.Errorf("the API stayed busy, try again later")
}

// wait polls GET /v1/jobs/{id} until the job is finished.
func wait(job *Job) (*Job, error) {
	for {
		switch job.Status {
		case "completed", "failed", "canceled", "expired":
			return job, nil
		}
		time.Sleep(2 * time.Second)
		request, _ := http.NewRequest("GET", api+"/v1/jobs/"+job.ID, nil)
		response, err := do(request)
		if err != nil {
			return nil, err
		}
		if job, err = decode(response); err != nil {
			return nil, err
		}
	}
}

// download streams the job's download_url (a path on the API host) to a file.
func download(job *Job, target string) error {
	request, _ := http.NewRequest("GET", api+job.DownloadURL, nil)
	response, err := do(request)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	out, err := os.Create(target)
	if err != nil {
		return err
	}
	defer out.Close()
	_, err = io.Copy(out, response.Body)
	return err
}

// do adds the key and turns a non-2xx answer into an *APIError (the response is still returned).
func do(request *http.Request) (*http.Response, error) {
	request.Header.Set("Authorization", "Bearer "+key)
	response, err := client.Do(request)
	if err != nil {
		return nil, err
	}
	if response.StatusCode >= 300 {
		defer response.Body.Close()
		apiErr := &APIError{Status: response.StatusCode}
		json.NewDecoder(response.Body).Decode(apiErr)
		return response, apiErr
	}
	return response, nil
}

func decode(response *http.Response) (*Job, error) {
	defer response.Body.Close()
	var job Job
	return &job, json.NewDecoder(response.Body).Decode(&job)
}

func (e *APIError) Error() string {
	return fmt.Sprintf("%d %s: %s", e.Status, e.Body.Code, e.Body.Message)
}

func randomKey() string {
	b := make([]byte, 16)
	rand.Read(b)
	return hex.EncodeToString(b)
}

func envOr(name, fallback string) string {
	if value := os.Getenv(name); value != "" {
		return value
	}
	return fallback
}

func check(err error) {
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
