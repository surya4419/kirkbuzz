# Krikbuzz Live

Real-time cricket match centre. One Node.js service serves the React build, the `/api` REST endpoints and the `/ws` WebSocket.

(Full README sections are added in the final phase.)

## Deploy to Render (free web service)

1. Push the repository to GitHub.
2. In Render, create a Blueprint from the repo. `render.yaml` defines one free web service.
   - Build: `npm ci --include=dev && npm run build`
   - Start: `npm start` (runs `node server/src/index.js`)
3. Set the variables marked `sync: false` in `render.yaml` in the Render dashboard. Use `.env.example` as the list of names. Never commit real values.
4. Keep the instance awake by pinging `GET /api/health` from an external uptime service every 5 to 10 minutes.
