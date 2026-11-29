import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { STATE_DIR } from './config.js';

/**
 * Images, PDFs and plain-text files pasted or dropped into the composer.
 *
 * Dropping a file into the terminal types its path, and Claude Code reads it — verified:
 * the path arrives as user text, Claude calls `Read`, and the tool result carries an
 * image block. `Read` takes a PDF by its path the same way. So the panel does the same
 * thing: save the bytes, send the path. No new concept, and the message stays readable
 * instead of carrying megabytes of base64.
 *
 * Files land outside any repo so a pasted screenshot never shows up in `git status`.
 *
 * **Text and PDFs live in the same folder as images, deliberately.** In manual permission
 * mode a session asks once before reading from a directory outside its project, and the
 * panel's permission card handles that. A second directory would be a second prompt for the
 * same gesture, and the seven-day prune already sweeps whatever is in here.
 *
 * **Three acceptors, and the order between them is the decision.** Images and PDFs are
 * recognised by their signature and text by its extension, because text has no signature to
 * sniff — so the questions cannot be asked the same way, and something has to win when they
 * disagree. **Bytes win**, so both signatures are asked before the name is. A signature is a
 * fact about the contents; an extension is a claim the client makes about them, and the
 * client here is a browser reporting what some other program happened to name a file.
 * Saving PNG or PDF bytes as `notes.txt` because the name said so would hand `Read` a lie
 * about what it is opening.
 *
 * The price is the mirror mistake, and it is possible. `%PDF-` is plain ASCII, so a real
 * text file that *begins* with those five bytes is saved as a `.pdf`, held to the PDF cap
 * rather than the text one, and never asked whether it is UTF-8. There is no telling the two
 * apart from the front — an all-ASCII PDF is a perfectly good UTF-8 file — and a guess the
 * other way would save real PDFs as text. It is accepted because it takes a text file that
 * opens on another format's header (a leading blank line makes it text again), and because
 * the failure is loud and survivable — MEASURED on Claude Code v2.1.332: `Read` sends it as
 * a document, the API refuses it, the session says the document could not be processed and
 * was removed, and it carries on (here by reading the bytes from a shell). The GIF and WebP
 * checks read ASCII too (`GIF8`, `RIFF` and
 * `WEBP`), so a text file spelling those in those places is likewise taken for an image;
 * only PNG and JPEG open on a byte no UTF-8 file can.
 */

export const IMAGES_DIR = path.join(STATE_DIR, 'images');

const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
/**
 * The image cap, which is also the body parser's limit on `/api/upload`. It is wider than
 * `Read`'s own whole-file limit — MEASURED on v2.1.332, a 23.8MB PDF is refused with "PDF
 * file exceeds maximum allowed size of 20MB" and then read by passing `pages`.
 */
const MAX_PDF_BYTES = MAX_IMAGE_BYTES;
/**
 * A text file is read straight into a context window, so this cap is about what a session
 * can afford rather than what the disk can hold: a 20MB log dropped by accident is a 20MB
 * `Read`, and by the time anyone notices, the context is spent.
 */
const MAX_TEXT_BYTES = 1024 * 1024;
const KEEP_MS = 7 * 24 * 3600_000;

/** Trust the bytes, not the client's content-type. */
const SIGNATURES = [
  { ext: 'png', test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { ext: 'jpg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { ext: 'gif', test: (b) => b.subarray(0, 6).toString('latin1').startsWith('GIF8') },
  {
    ext: 'webp',
    test: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP',
  },
];

/** At byte 0 and nowhere else. Not in `SIGNATURES`, which is the list of images. */
const PDF_SIGNATURE = Buffer.from('%PDF-', 'latin1');
const isPdf = (buf) => buf.subarray(0, PDF_SIGNATURE.length).equals(PDF_SIGNATURE);

/** The only extensions that get in on their name alone. */
const TEXT_EXTS = new Set(['txt', 'md']);

function sniff(buf) {
  if (!buf || buf.length < 12) return null;
  return SIGNATURES.find((s) => s.test(buf))?.ext ?? null;
}

/** Keep the user's name where it's harmless, drop anything that could escape the dir. */
function safeStem(name) {
  const base = path.basename(String(name || 'image'));
  const stem = base.replace(/\.[^.]*$/, '').replace(/[^\w.-]+/g, '-').replace(/^[-.]+/, '');
  return (stem || 'image').slice(0, 60);
}

/**
 * The extension off the same safe basename `safeStem` reduces, matched against a closed
 * set — so nothing a name can spell ever reaches the filesystem as an extension, only
 * `txt`, `md`, or nothing at all.
 */
function textExt(name) {
  const base = path.basename(String(name || ''));
  const ext = (base.match(/\.([^.]+)$/)?.[1] ?? '').toLowerCase();
  return TEXT_EXTS.has(ext) ? ext : null;
}

/**
 * Strict UTF-8 and no NUL, which are two checks rather than one on purpose.
 *
 * `fatal: true` is the whole of what makes the decoder a gate — without it, invalid bytes
 * come back as replacement characters and every file on earth is "text". And a NUL passes
 * that gate on its own merits, because U+0000 is perfectly valid UTF-8: it is the byte
 * that says this came out of something binary, and the decoder will never object to it.
 */
function assertPlainText(buf) {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    throw new Error('That file is not valid UTF-8 text.');
  }
  if (buf.includes(0)) throw new Error('That file has NUL bytes in it, so it is not plain text.');
}

/**
 * Save an upload and hand back where it landed.
 *
 * The extension on the saved name is load-bearing rather than tidy: `Read` opens the path
 * we hand it, and what it makes of the file it finds there depends on that suffix.
 */
export async function saveUpload(buf, originalName, stamp) {
  if (!buf?.length) throw new Error('Empty upload.');

  const image = sniff(buf);
  // Before the name is asked anything: an all-ASCII PDF called `.txt` passes every text check.
  const pdf = !image && isPdf(buf);
  const ext = image ?? (pdf ? 'pdf' : textExt(originalName));
  if (!ext) throw new Error('That is not a PNG, JPEG, GIF or WebP, a PDF, or a .txt or .md file.');

  if (image) {
    if (buf.length > MAX_IMAGE_BYTES) throw new Error('Image is larger than 25MB.');
  } else if (pdf) {
    if (buf.length > MAX_PDF_BYTES) throw new Error('PDF is larger than 25MB.');
  } else {
    if (buf.length > MAX_TEXT_BYTES) throw new Error('Text file is larger than 1MB.');
    assertPlainText(buf);
  }

  await fsp.mkdir(IMAGES_DIR, { recursive: true });
  const file = path.join(IMAGES_DIR, `${stamp}-${safeStem(originalName)}.${ext}`);
  await fsp.writeFile(file, buf);
  return { path: file, bytes: buf.length, ext, kind: image ? 'image' : pdf ? 'pdf' : 'text' };
}

/** What this was called when it took only images. Kept so no caller breaks on the rename. */
export { saveUpload as saveImage };

/** Housekeeping so a year of pasted screenshots doesn't quietly pile up. */
export async function pruneImages(now) {
  try {
    const names = await fsp.readdir(IMAGES_DIR);
    await Promise.all(
      names.map(async (n) => {
        const f = path.join(IMAGES_DIR, n);
        const st = await fsp.stat(f).catch(() => null);
        if (st && now - st.mtimeMs > KEEP_MS) await fsp.unlink(f).catch(() => {});
      }),
    );
  } catch {
    /* nothing saved yet */
  }
}

/** Only ever serve files we wrote ourselves. */
export function resolveImage(name) {
  const file = path.join(IMAGES_DIR, path.basename(String(name)));
  return fs.existsSync(file) ? file : null;
}
