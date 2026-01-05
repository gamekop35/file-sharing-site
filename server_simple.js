/*
Simple single-file Node.js file-sharing web app
Features:
- Users can upload any number of files in one request
- Each upload creates a "collection" (share page) with a unique ID
- Visibility per collection: public (anyone), link (only with token), private (nobody except the user who got the management link)
- Each collection has a "Download all" that streams a ZIP of all files
- Files and metadata are stored on disk in ./uploads and ./db.json

How to run:
1) Install Node.js (v14+)
2) Create a new folder and place this file inside as server_simple.js
3) In that folder run:
   npm init -y
   npm install express multer uuid archiver sanitize-filename
4) Start the app:
   node server_simple.js
5) Open http://localhost:3000

Notes:
- This is a demo/example. For production you must:
  - Add authentication & rate limiting
  - Add virus/malware scanning and content moderation
  - Use a proper DB and long-term storage (S3 etc.)
  - Limit file sizes and number of files per upload
*/

const express = require('express');
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const archiver = require('archiver');
const sanitize = require('sanitize-filename');

const UPLOAD_DIR = path.join(__dirname, 'uploads');
const DB_FILE = path.join(__dirname, 'db.json');
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// simple JSON DB helper
function loadDB(){
  try{
    const raw = fs.readFileSync(DB_FILE, 'utf8');
    return JSON.parse(raw);
  }catch(e){
    return { collections: {} };
  }
}
function saveDB(db){
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
}

const db = loadDB();

// multer storage
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, UPLOAD_DIR);
  },
  filename: function (req, file, cb) {
    const ext = path.extname(file.originalname);
    const base = path.basename(file.originalname, ext);
    const safe = sanitize(base).replace(/\\s+/g, '_') || 'file';
    cb(null, `${Date.now()}-${uuidv4()}-${safe}${ext}`);
  }
});
const upload = multer({ storage });

const app = express();
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use('/uploads', express.static(UPLOAD_DIR)); // direct file serving for downloads

// home page - simple upload form
app.get('/', (req, res) => {
  res.send(`<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Simple File Sharing</title>
  <style>body{font-family:system-ui,Segoe UI,Roboto,Helvetica,Arial;background:#f6f7fb;padding:20px} .card{background:#fff;padding:20px;border-radius:8px;box-shadow:0 6px 18px rgba(0,0,0,0.06);max-width:900px;margin:20px auto} label{display:block;margin:8px 0} input[type=file]{display:block} .hint{color:#666;font-size:0.9rem}</style>
</head>
<body>
  <div class="card">
    <h1>Upload files</h1>
    <p class="hint">Select multiple files then choose visibility. After upload you will get a link to share (or see the public page).</p>
    <form action="/upload" method="post" enctype="multipart/form-data">
      <label>Choose files (you can select multiple): <input type="file" name="files" multiple></label>
      <label>Visibility:
        <select name="visibility">
          <option value="public">Public (anyone can see this collection)</option>
          <option value="link">Link only (only people with the link + token)</option>
          <option value="private">Private (nobody can access except via the management link shown after upload)</option>
        </select>
      </label>
      <label>Collection name (optional): <input type="text" name="name" placeholder="My photos"></label>
      <button type="submit">Upload</button>
    </form>
    <hr>
    <h3>Open a collection</h3>
    <p class="hint">If you already have a collection ID (and token if it's link/private), you can open it below:</p>
    <form action="/open" method="get">
      <label>Collection ID: <input type="text" name="id" required></label>
      <label>Token (if required): <input type="text" name="token"></label>
      <button type="submit">Open</button>
    </form>
  </div>
</body>
</html>`);
});

// Upload endpoint - supports multiple files
app.post('/upload', upload.array('files'), (req, res) => {
  const files = req.files || [];
  const visibility = req.body.visibility || 'public';
  const name = req.body.name || '';
  if(files.length === 0){
    return res.status(400).send('No files uploaded.');
  }

  const id = uuidv4().slice(0,8);
  const token = uuidv4(); // secret token for link/private access
  const createdAt = new Date().toISOString();
  const collection = {
    id,
    token,
    visibility, // public | link | private
    name,
    createdAt,
    files: files.map(f => ({
      id: uuidv4(),
      storedName: f.filename,
      originalName: f.originalname,
      size: f.size,
      mime: f.mimetype,
      uploadedAt: new Date().toISOString(),
      path: f.path
    }))
  };

  const current = loadDB();
  current.collections[id] = collection;
  saveDB(current);

  // Build response with the appropriate access URLs
  const host = `${req.protocol}://${req.get('host')}`;
  const publicUrl = `${host}/c/${id}`;
  const linkUrl = `${host}/c/${id}/${token}`;
  const manageUrl = `${host}/manage/${id}/${token}`;

  // Show user the links and quick actions
  res.send(`<!doctype html>
<html><head><meta charset="utf-8"><title>Upload complete</title></head><body style="font-family:system-ui,Segoe UI,Roboto,Arial;padding:20px">
  <h2>Upload complete</h2>
  <p>Collection ID: <strong>${id}</strong></p>
  <p>Public page: <a href="${publicUrl}">${publicUrl}</a> (works only if visibility is 'public')</p>
  <p>Link (secret) page: <a href="${linkUrl}">${linkUrl}</a> (works if visibility is 'link' or for management)</p>
  <p>Management link (keep this safe if you want to remove files later): <a href="${manageUrl}">${manageUrl}</a></p>
  <h3>Uploaded files</h3>
  <ul>${collection.files.map(f => `<li>${f.originalName} — ${Math.round(f.size/1024)} KB</li>`).join('')}</ul>
  <p><a href="/">Upload more files</a></p>
</body></html>`);
});

// Open collection via form
app.get('/open', (req, res) => {
  const id = req.query.id;
  const token = req.query.token;
  if (!id) return res.redirect('/');
  if (token) return res.redirect(`/c/${id}/${token}`);
  return res.redirect(`/c/${id}`);
});

// Management page - simple list with delete option
app.get('/manage/:id/:token', (req, res) => {
  const { id, token } = req.params;
  const current = loadDB();
  const c = current.collections[id];
  if (!c) return res.status(404).send('Collection not found');
  if (c.token !== token) return res.status(403).send('Invalid management token');

  res.send(`<!doctype html><html><head><meta charset="utf-8"><title>Manage ${id}</title></head><body style="font-family:system-ui;padding:20px">
    <h2>Manage collection ${id}</h2>
    <p>Name: ${c.name || '(none)'}</p>
    <p>Visibility: ${c.visibility}</p>
    <h3>Files</h3>
    <ul>${c.files.map(f => `<li>${f.originalName} — <a href="/uploads/${encodeURIComponent(f.storedName)}" download>download</a> — <form style="display:inline" method="post" action="/delete-file" onsubmit="return confirm('Delete file?')"><input type="hidden" name="id" value="${id}"><input type="hidden" name="token" value="${token}"><input type="hidden" name="fileId" value="${f.id}"><button>Delete</button></form></li>`).join('')}</ul>
    <h3>Danger</h3>
    <form method="post" action="/delete-collection" onsubmit="return confirm('Delete entire collection? This cannot be undone')">
      <input type="hidden" name="id" value="${id}">
      <input type="hidden" name="token" value="${token}">
      <button>Delete entire collection</button>
    </form>
    <p><a href="/c/${id}/${token}">Open share page (as link)</a></p>
  </body></html>`);
});

// Delete file endpoint (from management page)
app.post('/delete-file', express.urlencoded({ extended: true }), (req, res) => {
  const { id, token, fileId } = req.body;
  const current = loadDB();
  const c = current.collections[id];
  if (!c || c.token !== token) return res.status(403).send('Invalid');
  const idx = c.files.findIndex(f => f.id === fileId);
  if (idx === -1) return res.status(404).send('File not found');
  const f = c.files[idx];
  // delete file from disk
  try{ fs.unlinkSync(f.path); } catch(e){}
  c.files.splice(idx,1);
  saveDB(current);
  res.redirect(`/manage/${id}/${token}`);
});

// Delete entire collection
app.post('/delete-collection', express.urlencoded({ extended: true }), (req, res) => {
  const { id, token } = req.body;
  const current = loadDB();
  const c = current.collections[id];
  if (!c || c.token !== token) return res.status(403).send('Invalid');
  // delete files
  c.files.forEach(f => { try{ fs.unlinkSync(f.path); }catch(e){} });
  delete current.collections[id];
  saveDB(current);
  res.send('Collection deleted. <a href="/">Home</a>');
});

// Share page (public or link)
app.get('/c/:id/:token?', (req, res) => {
  const { id, token } = req.params;
  const current = loadDB();
  const c = current.collections[id];
  if (!c) return res.status(404).send('Collection not found');
  // check access
  if (c.visibility === 'public') {
    // ok
  } else if (c.visibility === 'link') {
    if (!token || token !== c.token) return res.status(403).send('Collection is link-only. Provide correct link token.');
  } else if (c.visibility === 'private') {
    // private — only owner via management link
    if (!token || token !== c.token) return res.status(403).send('Collection is private.');
  }

  const host = `${req.protocol}://${req.get('host')}`;
  const downloadAllUrl = token ? `${host}/download-all/${id}/${token}` : `${host}/download-all/${id}`;
  res.send(`<!doctype html><html><head><meta charset="utf-8"><title>Collection ${id}</title></head><body style="font-family:system-ui;padding:20px">
    <h2>Collection: ${c.name || id}</h2>
    <p>Visibility: ${c.visibility}</p>
    <ul>${c.files.map(f => `<li>${f.originalName} — <a href="/uploads/${encodeURIComponent(f.storedName)}" download>Download</a></li>`).join('')}</ul>
    <p><a href="${downloadAllUrl}">Download all files (zip)</a></p>
    <p><a href="/">Home</a></p>
  </body></html>`);
});

// Download all as ZIP
app.get(['/download-all/:id', '/download-all/:id/:token'], (req, res) => {
  const { id, token } = req.params;
  const current = loadDB();
  const c = current.collections[id];
  if (!c) return res.status(404).send('Collection not found');
  if (c.visibility === 'public') {
    // ok
  } else {
    if (!token || token !== c.token) return res.status(403).send('No access to download this collection');
  }

  // Create a zip stream
  res.attachment(`${c.name || 'collection'}-${id}.zip`);
  const archive = archiver('zip', { zlib: { level: 9 } });
  archive.on('error', err => { res.status(500).send({ error: err.message }); });
  archive.pipe(res);
  c.files.forEach(f => {
    const filePath = f.path;
    // add with original filename
    archive.file(filePath, { name: f.originalName });
  });
  archive.finalize();
});

// Download single file by fileId (optional)
app.get('/file/:id', (req, res) => {
  const fid = req.params.id;
  const current = loadDB();
  let found = null;
  for(const cid in current.collections){
    const c = current.collections[cid];
    const f = c.files.find(x => x.id === fid);
    if (f) { found = {collection: c, file: f}; break; }
  }
  if (!found) return res.status(404).send('File not found');
  const c = found.collection;
  const f = found.file;
  // For simplicity, only allow file download if collection is public or token provided as query
  const token = req.query.token;
  if (c.visibility === 'public') {
    // ok
  } else {
    if (!token || token !== c.token) return res.status(403).send('No access to this file');
  }
  res.download(f.path, f.originalName);
});

// Start server
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`File-sharing server running on http://localhost:${PORT}`));
