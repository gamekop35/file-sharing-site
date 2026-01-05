# File Sharing Site (downloadable package)

This package includes two server files:
- `server_simple.js` — simple Node.js/Express file sharing server (no virus scanning). Easiest to run.
- `server_clam.js` — same app but writes uploads to a temp folder and attempts to scan with ClamAV before accepting. Requires ClamAV/clamd on the host.

Other files:
- `package.json` — dependencies and start scripts
- `.gitignore` — recommended ignores

## How to run locally (quick)
1. Install Node.js (LTS) from https://nodejs.org
2. Extract this folder
3. Open a terminal in the folder and run:
   ```
   npm install
   npm start
   ```
   This runs the simple server at http://localhost:3000

To run the ClamAV-scanning server (if you installed ClamAV and clamd):
```
npm run start:clam
```

## Deploying (so it doesn't run on your PC)
1. Push this repo to GitHub.
2. Sign up at Render (https://render.com) and connect GitHub.
3. Create a new **Web Service** on Render and point it to this repo.
   - Start command: `npm start`
4. Render will install dependencies and run your server — your PC can be turned off.

## Notes & cautions
- This is an example/demo. If you publish it publicly, add:
  - authentication, rate-limiting, file size limits
  - proper DB + cloud storage (S3/GCS)
  - virus scanning and content moderation
- Because the project accepts uploads, hosting it publicly can lead to abuse. Consider parental guidance if you're under 18.
