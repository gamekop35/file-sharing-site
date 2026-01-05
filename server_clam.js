/*
File Sharing App (with ClamAV scanning)
- Requires ClamAV's clamd running on the host
- Uses NodeClam (clamscan) npm wrapper
- Save as server_clam.js
How to run locally with scanning:
1) Install ClamAV and ensure clamd is running.
2) npm init -y
3) npm install express multer uuid archiver sanitize-filename clamscan
4) node server_clam.js
*/

const express = require('express');
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const archiver = require('archiver');
const sanitize = require('sanitize-filename');
const NodeClam = require('clamscan');

const PORT = process.env.PORT || 3000;
const UPLOAD_DIR = path.join(__dirname, 'uploads');
const TEMP_DIR = path.join(__dirname, 'tmp');
const DB_FILE = path.join(__dirname, 'db.json');

if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });
if (!fs.existsSync(TEMP_DIR)) fs.mkdirSync(TEMP_DIR, { recursive: true });

// simple JSON DB helpers
function loadDB(){ try{ return JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); }catch(e){ return { collections: {} }; } }
function saveDB(db){ fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2)); }

// multer - store uploaded files in a temp directory first
const storage = multer.diskStorage({
  destination: function (req, file, cb) { cb(null, TEMP_DIR); },
  filename: function (req, file, cb) {
    const ext = path.extname(file.originalname);
    const base = path.basename(file.originalname, ext);
    const safe = sanitize(base).replace(/\\s+/g, '_') || 'file';
    cb(null, `${Date.now()}-${uuidv4()}-${safe}${ext}`);
  }
});
const upload = multer({ storage, limits: { fileSize: 200 * 1024 * 1024 } }); // 200 MB limit per file (adjust)

// initialize ClamAV integration (NodeClam wrapper)
let clam;
(async () => {
  try{
    const cl = await new NodeClam().init({
      remove_infected: false,
      scan_log: null,
      debug_mode: false,
      clamdscan: {
        socket: false,
        host: '127.0.0.1',
        port: 3310,
        timeout: 60000,
        local_fallback: true,
        path: null
      }
    });
    clam = cl;
    console.log('ClamAV initialized');
  }catch(err){
    console.warn('ClamAV init failed — uploads will not be scanned. Error:', err && err.message);
    clam = null;
  }
})();

const app = express();
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use('/uploads', express.static(UPLOAD_DIR));
app.get('/', (req, res) => {
  res.send(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>File Share (with scanning)</title></head><body style="font-family:system-ui;padding:18px"><h1>Upload files</h1><form action="/upload" method="post" enctype="multipart/form-data"><input type="file" name="files\" multiple required><p>Visibility: <select name="visibility"><option value="public">Public</option><option value="link">Link only</option><option value="private">Private</option></select></p><p>Name: <input name="name"></p><button>Upload</button></form><hr><h3>Open collection</h3><form action="/open" method="get"><input name="id" placeholder="collection id" required><input name="token" placeholder="token (if any)"><button>Open</button></form></body></html>`);
});

// Upload route — saves to TEMP_DIR, scans, then moves clean files to UPLOAD_DIR
app.post('/upload', upload.array('files'), async (req, res) => {
  const files = req.files || [];
  const visibility = req.body.visibility || 'public';
  const name = req.body.name || '';
  if (files.length === 0) return res.status(400).send('No files uploaded');

  // scan files
  const infected = [];
  const cleanFiles = [];
  for (const f of files){
    try{
      if (!clam){
        // scanner not available — mark as 'unknown' and move on (you may want to reject instead)
        cleanFiles.push(f);
        continue;
      }
      const { is_infected, viruses } = await clam.scan_file(f.path);
      const infectedFlag = is_infected || (typeof isInfected !== 'undefined' && isInfected);
      if (infectedFlag){
        infected.push({ file: f.originalname, stored: f.filename, viruses });
        try{ fs.unlinkSync(f.path); }catch(e){}
      } else {
        cleanFiles.push(f);
      }
    }catch(err){
      console.error('Scan error for', f.path, err && err.message);
      try{ fs.unlinkSync(f.path); }catch(e){}
      return res.status(500).send('File scanning failed - try again later');
    }
  }

  if (infected.length > 0){
    return res.status(400).send(`Upload rejected. Infected files detected: ${infected.map(x=>x.file).join(', ')}.`);
  }

  // All clean — move to permanent uploads dir and create collection
  const collectionId = uuidv4().slice(0,8);
  const token = uuidv4();
  const createdAt = new Date().toISOString();
  const storedFiles = cleanFiles.map(f => {
    const destName = `${Date.now()}-${uuidv4()}-${sanitize(f.originalname)}`;
    const destPath = path.join(UPLOAD_DIR, destName);
    fs.renameSync(f.path, destPath);
    return {
      id: uuidv4(),
      storedName: destName,
      originalName: f.originalname,
      size: f.size,
      mime: f.mimetype,
      uploadedAt: new Date().toISOString(),
      path: destPath
    };
  });

  const db = loadDB();
  db.collections[collectionId] = { id: collectionId, token, visibility, name, createdAt, files: storedFiles };
  saveDB(db);

  const host = `${req.protocol}://${req.get('host')}`;
  res.send(`<!doctype html><html><body style="font-family:system-ui;padding:18px"><h2>Upload OK</h2><p>Collection ID: <strong>${collectionId}</strong></p><p>Public: <a href="${host}/c/${collectionId}">${host}/c/${collectionId}</a></p><p>Link: <a href="${host}/c/${collectionId}/${token}">${host}/c/${collectionId}/${token}</a></p><p>Manage: <a href="${host}/manage/${collectionId}/${token}">${host}/manage/${collectionId}/${token}</a></p><p><a href="/">Home</a></p></body></html>`);
});

// Open collection
app.get('/open', (req, res) => { const id = req.query.id; const token = req.query.token; if (!id) return res.redirect('/'); if (token) return res.redirect(`/c/${id}/${token}`); return res.redirect(`/c/${id}`); });

// Manage
app.get('/manage/:id/:token', (req, res) => { const { id, token } = req.params; const db = loadDB(); const c = db.collections[id]; if (!c) return res.status(404).send('Not found'); if (c.token !== token) return res.status(403).send('Bad token'); res.send(`<!doctype html><html><body style="font-family:system-ui;padding:18px"><h2>Manage ${id}</h2><p>Name:${c.name}</p><p>Visibility:${c.visibility}</p><ul>${c.files.map(f => `<li>${f.originalName} — <a href="/uploads/${encodeURIComponent(f.storedName)}" download>download</a> — <form style="display:inline" method="post" action="/delete-file"><input type="hidden" name="id" value="${id}"><input type="hidden" name="token" value="${token}"><input type="hidden" name="fileId" value="${f.id}"><button>Delete</button></form></li>`).join('')}</ul><form method="post" action="/delete-collection"><input type="hidden" name="id" value="${id}"><input type="hidden" name="token" value="${token}"><button>Delete collection</button></form><p><a href="/c/${id}/${token}">Open share page (as link)</a></p></body></html>`); });

// Delete file
app.post('/delete-file', express.urlencoded({ extended: true }), (req, res) => { const { id, token, fileId } = req.body; const db = loadDB(); const c = db.collections[id]; if (!c || c.token !== token) return res.status(403).send('Invalid'); const idx = c.files.findIndex(f => f.id === fileId); if (idx === -1) return res.status(404).send('File not found'); const f = c.files[idx]; try{ fs.unlinkSync(f.path); }catch(e){} c.files.splice(idx,1); saveDB(db); res.redirect(`/manage/${id}/${token}`); });

// Delete collection
app.post('/delete-collection', express.urlencoded({ extended: true }), (req, res) => { const { id, token } = req.body; const db = loadDB(); const c = db.collections[id]; if (!c || c.token !== token) return res.status(403).send('Invalid'); c.files.forEach(f => { try{ fs.unlinkSync(f.path); }catch(e){} }); delete db.collections[id]; saveDB(db); res.send('Deleted. <a href=\"/\">Home</a>'); });

// Share page
app.get('/c/:id/:token?', (req, res) => { const db = loadDB(); const c = db.collections[req.params.id]; if (!c) return res.status(404).send('Not found'); if (c.visibility !== 'public'){ if (!req.params.token || req.params.token !== c.token) return res.status(403).send('Access denied'); } res.send(`<h2>${c.name || c.id}</h2><ul>${c.files.map(f=>`<li>${f.originalName} — <a href=\"/uploads/${encodeURIComponent(f.storedName)}\" download>Download</a></li>`).join('')}</ul><p><a href=\"/download-all/${c.id}${req.params.token?('/'+req.params.token):''}\">Download all</a></p>`); });

// Download all as zip
app.get(['/download-all/:id', '/download-all/:id/:token'], (req, res) => { const db = loadDB(); const c = db.collections[req.params.id]; if (!c) return res.status(404).send('Not found'); if (c.visibility !== 'public'){ if (!req.params.token || req.params.token !== c.token) return res.status(403).send('Access denied'); } res.attachment(`${sanitize(c.name || 'collection')}-${c.id}.zip`); const archive = archiver('zip', { zlib: { level: 9 } }); archive.on('error', err => res.status(500).send({ error: err.message })); archive.pipe(res); c.files.forEach(f => archive.file(f.path, { name: f.originalName })); archive.finalize(); });

// start
app.listen(PORT, () => console.log(`Server listening on http://localhost:${PORT}`));
