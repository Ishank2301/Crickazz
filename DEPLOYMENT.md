# Crickazz deployment

## Production scoreboard

On Vercel, deploy the repository root with the Vite preset. The Node function in `api/index.mjs` serves `/api/*`. Connect a dedicated Neon database through Vercel for production and add a private `SCORER_TOKEN`. The server requires `DATABASE_URL` on Vercel. Verify `engine` is `postgresql` in `/api/health`. Use a separate database and token for previews.

## Self-hosted SQLite

Use a single Linux container with a durable, writable volume at `/data`. Node.js 24 runs the TypeScript entry point directly and serves the compiled React frontend from the same origin. Terminate TLS and apply request limits at the gateway. Static hosting cannot run SQLite or protect scorer writes.

```sh
docker build --target node-runner -t crickazz .
docker run --rm -p 127.0.0.1:3000:3000 --env-file .env -e HOST=0.0.0.0 -e PORT=3000 -e DATA_DIR=/data -v crickazz-data:/data crickazz
```

Provide separate secrets and volumes in production, preview and development. Start with the variable names in `.env.example`.

| Variable | Setting |
|---|---|
| SCORER_TOKEN | Required owner secret with at least 32 random characters. All writes and paid calls require a scoped bearer header. Keep it out of frontend variables. |
| DATABASE_URL | Server-only PostgreSQL connection URL with TLS. When supplied, overrides DATA_DIR. |
| DATA_DIR | Writable volume for crickazz.sqlite3. Back up the database before upgrades. |
| PORT and HOST | Defaults to 127.0.0.1 on port 3000 locally. In containers use 0.0.0.0 and the host-assigned port. |
| RAPIDAPI_KEY | Server-side key with Cricbuzz Cricket access. Optional for manual scoring. Only scorers may request a feed import, at most once per minute. |
| GEMINI_API_KEY and GEMINI_TRANSCRIBE_MODEL | Optional audio transcription credentials and compatible model. The endpoint accepts a JSON body up to 3 MiB containing base64 audio and mimeType. |
| VITE_API_BASE_URL | For a split frontend, compile with the full HTTPS service URL ending in /api. This is public configuration. |
| DASHBOARD_ORIGIN | Exact HTTPS frontend origin for split hosting, without a trailing slash. Omit both URL overrides for same-origin deployment. |

## Verify operation

1. Fetch `/api/health` and check for HTTP 200 with database status ok. Missing scorer configuration returns 503.
2. Fetch `/api/matches`. Fresh volumes start empty. Anonymous writes must return 401.
3. Open the dashboard, publish an authorized score, restart the container with the same volume, and verify the score in another browser. Test editing and deletion only on disposable records.
4. To check provider integration, request a feed import from scorer tools. This can consume paid quota. Readiness alone does not confirm provider access.

## 3. Track B: Python Streamlit Application Deployment

The Streamlit track provides an interactive multi-page Python dashboard with full access to the SQLite database, statistical analysis, and an embedded Three.js 3D Hawkeye stadium.

### Local Environment Setup
```bash
# 1. Create and activate virtual environment
python3 -m venv venv
source venv/bin/activate  # On Windows: venv\Scripts\activate

# 2. Install dependencies
pip install -r requirements.txt

# 3. Launch Streamlit
streamlit run main.py
```
Streamlit opens automatically at `http://localhost:8501`.

### Deploying to Streamlit Community Cloud (1-Click)
1. Fork or push this repository to your GitHub account (`Ishank2301/Crickazz`).
2. Visit [share.streamlit.io](https://share.streamlit.io/).
3. Click **"New app"**.
4. Select Repository: `Ishank2301/Crickazz`, Branch: `main`, Main file path: `main.py`.
5. Click **"Deploy!"**.

### Containerized Streamlit with Docker
The repository includes a dedicated `streamlit-runner` target inside `Dockerfile`:

```bash
# Build Streamlit image
docker build --target streamlit-runner -t crickazz-streamlit:latest .

# Run container on port 8501
docker run -d \
  --name crickazz-streamlit \
  -p 8501:8501 \
  --restart unless-stopped \
  crickazz-streamlit:latest

# Verify health status
curl http://localhost:8501/_stcore/health
# Returns: ok
```

### Deploying Streamlit to Cloud Run
```bash
gcloud run deploy crickazz-streamlit \
  --source . \
  --region asia-southeast1 \
  --platform managed \
  --allow-unauthenticated \
  --port 8501
```

---
