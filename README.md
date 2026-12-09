# Gully Gang — Society Showdown

A fresh browser multiplayer arena game replacing the former runner game.

## Game
- 2–8 players per private room
- Six-character invite codes
- Server-authoritative movement, dash cooldown, orb collection, bump steals, match timer and scoring
- 90-second rounds and live leaderboard
- Keyboard and touch controls

## Run locally
```bash
npm install
npm start
``
The multiplayer server listens on `PORT` (default 3001) and exposes `/health`.

Open `index.html` from a static host and enter the backend URL in the game lobby. For local testing use `http://localhost:3001`.

## Deploy backend
This repository includes `render.yaml` for Render. Create a new Web Service from this repository and deploy it. Then open the frontend, paste the deployed backend URL into the Multiplayer Server URL field, and create a room. Set `CLIENT_ORIGIN` on the backend to the exact frontend origin if you want to restrict CORS (comma-separated origins are supported).

The server is authoritative for movement and score changes. Clients only send directional input and dash requests; they cannot submit their own score.
