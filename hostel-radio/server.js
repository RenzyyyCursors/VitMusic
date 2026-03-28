const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const { spawn, execFile } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static('public'));
app.use(express.json());

let queue = [];        // { url, title, file, ready }
let currentIndex = 0;
let startTime = null;

// Serve the current track as a real file
app.get('/stream', (req, res) => {
  const track = queue[currentIndex];
  if (!track || !track.ready) return res.status(404).end();
  res.sendFile(track.file);
});

// Add YouTube URL to queue
app.post('/queue', (req, res) => {
  const { url } = req.body;
  if (!url) return res.status(400).json({ error: 'No URL' });

  const entry = { url, title: url, file: null, ready: false };
  queue.push(entry);
  const idx = queue.length - 1;
  io.emit('queueUpdate', queue.map(q => q.title));
  res.json({ ok: true });

  // Get title first
  const info = spawn('yt-dlp', ['--get-title', '--no-playlist', url]);
  info.stdout.on('data', d => {
    entry.title = d.toString().trim();
    io.emit('queueUpdate', queue.map(q => q.title));
  });

  // Download to temp file
  downloadTrack(entry, () => {
    if (idx === currentIndex && !startTime) {
      startTrack(idx); // auto-start if it's the first song
    }
    // Pre-download next song if this was current
    if (idx === currentIndex && queue[idx + 1] && !queue[idx + 1].ready) {
      downloadTrack(queue[idx + 1]);
    }
  });
});

function downloadTrack(entry, cb) {
  const tmpFile = path.join(os.tmpdir(), `hostel-radio-${Date.now()}.mp3`);
  entry.file = tmpFile;

  const ytdlp = spawn('yt-dlp', [
    '-f', 'bestaudio',
    '--no-playlist',
    '-x', '--audio-format', 'mp3',
    '-o', tmpFile.replace('.mp3', '.%(ext)s'),
    entry.url
  ]);

  ytdlp.on('close', (code) => {
    // yt-dlp may save as .mp3 or .webm.mp3 — find the actual file
    const base = tmpFile.replace('.mp3', '');
    const files = fs.readdirSync(os.tmpdir())
      .filter(f => f.startsWith(path.basename(base)));
    if (files.length) {
      entry.file = path.join(os.tmpdir(), files[0]);
      entry.ready = true;
      io.emit('trackReady', queue.indexOf(entry));
    }
    if (cb) cb();
  });
}

function startTrack(index) {
  currentIndex = index;
  startTime = Date.now();
  io.emit('play', {
    title: queue[index]?.title,
    serverTime: startTime
  });
  // Pre-download next
  const next = queue[index + 1];
  if (next && !next.ready && !next.downloading) {
    next.downloading = true;
    downloadTrack(next);
  }
}

app.post('/next', (req, res) => {
  if (currentIndex < queue.length - 1) startTrack(currentIndex + 1);
  res.json({ ok: true });
});

app.post('/prev', (req, res) => {
  if (currentIndex > 0) startTrack(currentIndex - 1);
  res.json({ ok: true });
});

io.on('connection', (socket) => {
  socket.emit('sync', {
    title: queue[currentIndex]?.title,
    elapsed: startTime ? (Date.now() - startTime) / 1000 : 0,
    serverTime: Date.now(),
    queue: queue.map(q => q.title)
  });
});

server.listen(3000, () => console.log('Hostel Radio on :3000'));