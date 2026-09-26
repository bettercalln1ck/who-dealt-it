# Who Dealt It? 💨

A real-time party game for 2–8 players, each on their own phone. Every round someone dealt it — everyone else
smelled it and knows what it smells like. The culprit can't smell their own, so they bluff. Describe, argue,
vote. Biscuit the dog is always a suspect.

Zero dependencies: Node 22, one server file, one HTML page. Rules and protocol: [docs/spec.md](docs/spec.md).

```bash
npm start          # http://localhost:3000 (phones on the same Wi-Fi: the LAN URL it prints)
npm run public     # same, plus a temporary public link via a Cloudflare quick tunnel (needs cloudflared)
npm test
```

Deploy: `render.yaml` runs it as a free Render web service (New → Blueprint → this repo).
