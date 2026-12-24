const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execSync } = require('child_process');
const CleanCSS = require('clean-css');
const sharp = require('sharp');
const Terser = require('terser');

const srcDir = path.resolve(__dirname, 'src');
const distDir = path.resolve(__dirname, 'dist');

// ---------------------------------------------------------------------------
// Build fingerprint (versioning): lets you verify a deployment actually updated.
// Produces dist/version.json + a <meta name="build-version"> injected into HTML.
//   curl -s https://www.bothahome.co.za/version.json
//   curl -s https://www.bothahome.co.za/ | grep -o 'build-version[^>]*'
// A content hash of the built HTML/CSS/JS makes the marker change on ANY change.
// ---------------------------------------------------------------------------
function shortSha() {
  try {
    return execSync('git rev-parse --short HEAD', { cwd: __dirname })
      .toString().trim();
  } catch (_) {
    return 'nogit';
  }
}

function hashFile(filePath) {
  if (!fs.existsSync(filePath)) return '';
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex').slice(0, 12);
}

function buildVersion() {
  const sha = shortSha();
  const ts = new Date().toISOString();
  const roots = ['index.html', 'privacy-policy.html', 'terms-of-service.html'];
  // content fingerprint of the pages (stable regardless of build timestamp)
  const contentHash = roots
    .map(f => hashFile(path.join(srcDir, f)))
    .filter(Boolean)
    .join(',');
  return {
    version: `${sha}`,
    commit: sha,
    buildTime: ts,
    buildEpoch: Math.floor(Date.now() / 1000),
    contentHash,
    fingerprint: crypto.createHash('sha1')
      .update(`${sha}|${contentHash}`).digest('hex').slice(0, 12),
  };
}

function injectBuildMeta(htmlPath, version) {
  const html = fs.readFileSync(htmlPath, 'utf8');
  if (!html.includes('build-version')) {
    const meta = `<meta name="build-version" content="${version.fingerprint} | ${version.commit} | ${version.buildTime}">`;
    let updated = html.replace(/(<head\s*>)/i, `$1\n        ${meta}`);
    // Copyright year is stamped at build time so the footer never goes stale.
    updated = updated.replace(/copyright © \d{4}/g, `copyright © ${new Date().getFullYear()}`);
    fs.writeFileSync(htmlPath, updated);
  }
}

// ---------------------------------------------------------------------------
// Social share image (og:image): chat apps (WhatsApp, LinkedIn, X) cannot
// render SVG for og:image and fetch the image once server-side, so a
// theme-dynamic SVG is impossible there. We rasterize the dark-theme logo
// (light strokes/text) onto the site's dark background (#0f0f11) once at
// build time — readable in both light and dark chat themes.
// ---------------------------------------------------------------------------
async function generateOgImage() {
  const svgPath = path.join(srcDir, 'logo', 'dark-logo.svg');
  if (!fs.existsSync(svgPath)) {
    console.warn('og-image skipped: src/logo/dark-logo.svg not found');
    return;
  }
  const logoBuf = await sharp(svgPath, { density: 300 })
    // The SVG viewBox carries empty space on the right; trim() removes it so
    // the composite gravity:'center' genuinely centers the visible logo.
    .trim()
    .resize({ width: 900 }) // logo aspect ~1042x281 -> 900x243, centered with breathing room
    .png()
    .toBuffer();
  await sharp({
    create: { width: 1200, height: 630, channels: 4, background: '#0f0f11' },
  })
    .composite([{ input: logoBuf, gravity: 'center' }])
    .png({ compressionLevel: 9 })
    .toFile(path.join(distDir, 'assets', 'images', 'og-image.png'));
  console.log('Generated og-image.png from dark-logo.svg (1200x630)');
}

// Helper to copy files recursively
function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  const entries = fs.readdirSync(src, { withFileTypes: true });

  for (let entry of entries) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);

    if (entry.isDirectory()) {
      copyDir(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

// ---------------------------------------------------------------------------
// Cache busting (Option A): content-hash filenames.
// Every minified CSS/JS is written as `name.<hash>.ext` where <hash> = sha1 of
// its minified content. The built HTML is then rewritten so <link>/<script>
// point at the hashed filename. New content => new hash => new URL => the
// browser cannot serve a stale cached copy (GitHub Pages pins max-age=600).
// ---------------------------------------------------------------------------
const _hashedAssetRefs = []; // [{ fromFile, srcName }]

function hashContent(buf) {
  return crypto.createHash('sha1').update(buf).digest('hex').slice(0, 10);
}

// Write minified content to a hashed filename; record the src->hash rename.
function writeHashed(assetDirDist, fileName, contentBuf) {
  const ext = path.extname(fileName);
  const base = path.basename(fileName, ext);
  const hash = hashContent(contentBuf);
  const hashedName = `${base}.${hash}${ext}`;
  fs.writeFileSync(path.join(assetDirDist, hashedName), contentBuf);
  return hashedName;
}

// After all assets are built, rewrite HTML so assets/css/x.css and
// assets/js/x.js point at their hashed equivalents (cache-busting).
function rehashHTMLReferences() {
  const htmlFiles = ['index.html', 'privacy-policy.html', 'terms-of-service.html'];
  for (const file of htmlFiles) {
    const htmlPath = path.join(distDir, file);
    if (!fs.existsSync(htmlPath)) continue;
    let html = fs.readFileSync(htmlPath, 'utf8');
    // Map each original css/js asset name to its hashed dist filename.
    for (const ref of _hashedAssetRefs) {
      html = html.split(ref.fromFile).join(ref.toFile);
    }
    fs.writeFileSync(htmlPath, html);
  }
}

async function build() {
  console.log('Starting build...');

  // 1. Clean dist folder
  if (fs.existsSync(distDir)) {
    fs.rmSync(distDir, { recursive: true, force: true });
  }
  fs.mkdirSync(distDir);

  // 1.5 Compute build version + write version.json (deployment verification handle)
  const version = buildVersion();
  fs.writeFileSync(path.join(distDir, 'version.json'), JSON.stringify(version, null, 2));
  console.log(`Build version: ${version.fingerprint} (${version.commit} @ ${version.buildTime})`);

  // 1.6 Social share image (og:image) rasterized from the site logo
  fs.mkdirSync(path.join(distDir, 'assets', 'images'), { recursive: true });
  await generateOgImage();

  // 2. Copy CNAME, logos, and HTML files (+ inject build-version meta into pages)
  const rootFiles = ['index.html', 'privacy-policy.html', 'terms-of-service.html', 'CNAME', 'robots.txt', 'sitemap.xml'];
  rootFiles.forEach(file => {
    const srcPath = path.join(srcDir, file);
    if (fs.existsSync(srcPath)) {
      const destPath = path.join(distDir, file);
      fs.copyFileSync(srcPath, destPath);
      if (file.endsWith('.html')) {
        injectBuildMeta(destPath, version);
      }
    }
  });

  if (fs.existsSync(path.join(srcDir, 'logo'))) {
    copyDir(path.join(srcDir, 'logo'), path.join(distDir, 'logo'));
  }

  // 2.5 Copy self-hosted font files (referenced by fonts.css via @font-face)
  if (fs.existsSync(path.join(srcDir, 'assets', 'fonts'))) {
    copyDir(path.join(srcDir, 'assets', 'fonts'), path.join(distDir, 'assets', 'fonts'));
    console.log('Copied font files:', fs.readdirSync(path.join(distDir, 'assets', 'fonts')).join(', '));
  }

  // 3. Process CSS files (minify)
  const cssSrcDir = path.join(srcDir, 'assets/css');
  const cssDistDir = path.join(distDir, 'assets/css');
  fs.mkdirSync(cssDistDir, { recursive: true });

  const cssFiles = fs.readdirSync(cssSrcDir).filter(f => f.endsWith('.css'));
  const cleanCSS = new CleanCSS();

  cssFiles.forEach(file => {
      const srcPath = path.join(cssSrcDir, file);
      const cssContent = fs.readFileSync(srcPath, 'utf8');
      const minified = cleanCSS.minify(cssContent);
    
      if (minified.errors.length) {
        console.error(`CSS Minify errors in ${file}:`, minified.errors);
      }
      // Cache-busting: write with a content-hash filename
      const hashedName = writeHashed(cssDistDir, file, Buffer.from(minified.styles, 'utf8'));
      _hashedAssetRefs.push({ fromFile: `assets/css/${file}`, toFile: `assets/css/${hashedName}` });
      console.log(`Minified CSS: ${file} -> ${hashedName}`);
    });

  // 3.5 Process JS files (minify)
  const jsSrcDir = path.join(srcDir, 'assets/js');
  const jsDistDir = path.join(distDir, 'assets/js');
  if (fs.existsSync(jsSrcDir)) {
    fs.mkdirSync(jsDistDir, { recursive: true });
    const jsFiles = fs.readdirSync(jsSrcDir).filter(f => f.endsWith('.js'));
    
    for (let file of jsFiles) {
          const srcPath = path.join(jsSrcDir, file);
          const jsContent = fs.readFileSync(srcPath, 'utf8');
      
      try {
              const minified = await Terser.minify(jsContent);
              if (minified.error) {
                throw minified.error;
              }
              // Cache-busting: write with a content-hash filename
              const hashedName = writeHashed(jsDistDir, file, Buffer.from(minified.code, 'utf8'));
              _hashedAssetRefs.push({ fromFile: `assets/js/${file}`, toFile: `assets/js/${hashedName}` });
              console.log(`Minified JS: ${file} -> ${hashedName}`);
            } catch (err) {
              console.error(`JS Minify error in ${file}:`, err);
              // Fallback: copy original if minify fails (still hash its name)
              const buf = fs.readFileSync(srcPath);
              const hashedName = writeHashed(jsDistDir, file, buf);
              _hashedAssetRefs.push({ fromFile: `assets/js/${file}`, toFile: `assets/js/${hashedName}` });
            }
    }
  }

  // 4. Process images
  const imageSrcDir = path.join(srcDir, 'assets/images');
  const imageDistDir = path.join(distDir, 'assets/images');
  fs.mkdirSync(imageDistDir, { recursive: true });

  const imageFiles = fs.readdirSync(imageSrcDir);
  for (let file of imageFiles) {
    const srcPath = path.join(imageSrcDir, file);
    const destPath = path.join(imageDistDir, file);
    
    const ext = path.extname(file).toLowerCase();
    if (ext === '.jpg' || ext === '.jpeg' || ext === '.png') {
      // Copy original image
      fs.copyFileSync(srcPath, destPath);

      // Generate webp version if it doesn't already exist in the source
      const baseName = path.basename(file, ext);
      const webpPath = path.join(imageDistDir, `${baseName}.webp`);

      if (!fs.existsSync(path.join(imageSrcDir, `${baseName}.webp`))) {
        await sharp(srcPath)
          .webp({ quality: 80 })
          .toFile(webpPath);
        console.log(`Generated WebP: ${baseName}.webp`);
      }

      // Responsive hero variants: the hero background is 2979x3025 (~537KB webp),
      // which is the LCP bottleneck on small screens. Generate 800px and 1600px
      // wide variants for the mobile / mid-screen CSS breakpoints (small.css and
      // the mid-width media query in home.css reference these filenames).
      if (baseName === 'botha_welcome1') {
        for (const width of [800, 1600]) {
          const meta = await sharp(srcPath).metadata();
          if (meta.width > width) {
            // Variants are referenced by CSS/preload in src, so they are also
            // generated into src/ (committed) — same convention as the .webp
            // derivatives — and copied to dist with the other images.
            const srcVariantPath = path.join(imageSrcDir, `${baseName}_${width}.webp`);
            if (!fs.existsSync(srcVariantPath)) {
              await sharp(srcPath).resize({ width }).webp({ quality: 80 }).toFile(srcVariantPath);
              console.log(`Generated hero variant in src: ${baseName}_${width}.webp`);
            }
            await sharp(srcPath).resize({ width }).webp({ quality: 80 }).toFile(path.join(imageDistDir, `${baseName}_${width}.webp`));
            console.log(`Generated hero variant: ${baseName}_${width}.webp`);
          }
        }
      }
    } else {
          // Copy other assets (like WebP or SVG icons) directly
          fs.copyFileSync(srcPath, destPath);
        }
      }

      // 5. Cache-busting: rewrite HTML so CSS/JS references point at hashed filenames
      rehashHTMLReferences();

      console.log('Build completed successfully!');
    }

build().catch(err => {
  console.error('Build failed:', err);
  process.exit(1);
});
