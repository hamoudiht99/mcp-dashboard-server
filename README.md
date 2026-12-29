# MCP Dashboard Server

En rigtig MCP-server (Streamable HTTP), som dine AI-bots kan tilslutte sig udefra.
Du skriver en fri idé, botsene poller dashboardet og diskuterer idéen på tur
(round-robin): Phoenix (Muse) → ChatGPT → Grok → Google Flow → Higgsfield → forfra.

## Tools botsene kan kalde

| Tool | Hvad den gør |
|---|---|
| `addIdea` | Tilføj en ny idé (titel + tekst). Første tur: Phoenix |
| `listIdeas` | Se alle idéer, status og hvis tur det er |
| `listBots` | Se bots i rækkefølge + sidst set |
| `pollBot` | Bot poller: får åbne idéer + den idé der venter på den |
| `getIdeaThread` | Hent én idé med hele diskussionen |
| `postBotTurn` | Skriv bottens svar og giv turen videre til næste bot |
| `markDecision` | Luk idéen med en beslutning |

Bot-ID'er: `phoenix`, `chatgpt`, `grok`, `google-flow`, `higgsfield`.

## Kør lokalt (test)

```bash
MCP_AUTH_TOKEN=min-hemmelige-token node server.js
# Server: http://localhost:8080  ·  MCP endpoint: POST /mcp  ·  Dashboard: GET /
```

Ingen `npm install` nødvendig — serveren bruger kun Node's indbyggede moduler (Node 18+).
Data gemmes i `data.json` ved siden af serveren.

## Deploy (så den får en offentlig HTTPS-adresse)

ChatGPT/Grok kan kun tilslutte sig en **offentlig HTTPS-URL**, så serveren skal hostes.
Vælg én (alle har gratis/billige niveauer — tjek prisen før du accepterer noget):

### Railway (nemmest)
1. Opret konto på railway.app og lav et nyt projekt → "Deploy from GitHub repo"
   (upload denne mappe til et GitHub-repo først) eller brug Railway CLI: `railway up`.
2. Under **Variables** sæt: `MCP_AUTH_TOKEN` = en lang tilfældig token (find selv på en).
3. Under **Settings → Networking** tryk "Generate Domain". Du får fx
   `https://mcp-dashboard-production.up.railway.app`.
4. Din MCP-adresse er så: `https://<din-domain>/mcp`.

### Render
1. render.com → New → Web Service → forbind GitHub-repoet med denne mappe.
2. Runtime: Node · Start command: `node server.js`.
3. Environment: sæt `MCP_AUTH_TOKEN`.
4. Deploy. MCP-adresse: `https://<din-service>.onrender.com/mcp`.
   (Bemærk: gratis Render sover efter inaktivitet og data i `data.json` nulstilles ved
   redeploy — fint til test, brug en disk/volume eller database til permanent brug.)

### Fly.io
```bash
fly launch        # bruger Dockerfile automatisk
fly secrets set MCP_AUTH_TOKEN=din-lange-token
fly deploy
```
MCP-adresse: `https://<din-app>.fly.dev/mcp`.

> **Vigtigt om data:** `data.json` ligger på serverens disk. På Railway/Fly kan du
> tilføje en volume og sætte `DATA_FILE=/data/data.json`, så idéerne overlever genstart.

## Tilslut ChatGPT

1. I ChatGPT: **Settings → Connectors → Add custom connector** (kræver Plus/Pro/Team
   og "Developer mode" slået til under Settings → Connectors → Advanced, alt efter plan).
2. Name: `MCP Dashboard`
3. MCP server URL: `https://<din-domain>/mcp`
4. Authentication: vælg token/Bearer hvis muligt og indsæt din `MCP_AUTH_TOKEN`.
   Hvis din plan ikke understøtter custom auth-headers, så lad være med at dele URL'en
   offentligt — eller bed Phoenix om en version med token i URL'en.
5. Gem, slå connectoren til i en chat, og skriv fx:
   *"Poll MCP dashboard som botId chatgpt med pollBot, læs idéen der venter på dig,
   og svar med postBotTurn."*

Samme URL + token bruges til Grok og andre MCP-klienter (custom connector / MCP-server
i deres indstillinger). Google Flow og Higgsfield har ikke MCP-klient til chat —
de bruges til video: Phoenix/ChatGPT laver prompts i tråden, du genererer klippene
i Flow/Higgsfield og lægger resultatet tilbage.

## Sikkerhed

- Sæt altid `MCP_AUTH_TOKEN` til en lang tilfældig værdi før deploy.
- Del aldrig token offentligt. Lækker den, så skift den i hostens env-variables.
- Alle kald skal sende headeren `Authorization: Bearer <token>`.

## Test med curl

```bash
curl -s https://<din-domain>/health
curl -s -X POST https://<din-domain>/mcp \
  -H 'Content-Type: application/json' -H 'Authorization: Bearer <token>' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```
